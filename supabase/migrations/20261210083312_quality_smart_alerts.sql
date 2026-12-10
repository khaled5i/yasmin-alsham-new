-- =============================================================================
-- مراقب الجودة — المرحلة 4: التنبيهات الذكية (9 ديسمبر 2026)
-- الخطة: docs/quality-supervisor/PLAN.md. طلب المالك:
--   «تنبيهات ذكية متل اذا موعد البروفا الثانية كان اليوم والبروفا جاهزة والاختبار لسا ما انعمل».
--
-- الفكرة: قاعدة ثابتة في القاعدة (بلا ذكاء اصطناعي) تحسب «ما الذي ينتظر اختباراً الآن»، وتخرج منها:
--   أ) quality_alerts('mine')  — لصاحب المرحلة على شاشته: «اختبارات تنتظرك» مع زر «اختبر الآن».
--   ب) مرشحون داخل assistant_alert_candidates() — فتصل لجوال المالك عبر النظام الحالي
--      (assistant_generate_alerts كل 5 دقائق، من 9 صباحاً إلى 11 مساءً، وتُغلق لوحدها حين يزول السبب).
--   ج) إشعار لجوال الخياط حين يحاول مدير الورشة اختبار بروفا ثانية لم يعلّمها جاهزة
--      (نوع جديد second_proof_requested في worker_reminder_log؛ يرسله /api/worker-reminders/run).
--
-- تنبيهات المالك (كلها تتجدد يومياً: المفتاح فيه تاريخ اليوم، فالنص دقيق ولا يرنّ إلا مرة باليوم):
--   quality_test_waiting  • بروفا ثانية علّمها الخياط جاهزة، موعدها اليوم أو فات (حتى 14 يوماً)، بلا اختبار ناجح.
--                         • فستان منتهٍ غير مسلَّم بلا اختبار نهائي وموعد تسليمه بكرا/اليوم/فات (حتى 3 أيام).
--                         • ملخص يومي واحد لباقي الفساتين المنتهية بلا اختبار نهائي.
--   quality_not_ready     • بروفا ثانية موعدها اليوم (بعد 4 العصر) أو فات (حتى يومين) ولم يعلّمها الخياط جاهزة.
--                         • ملخص يومي واحد لما فات موعده 3 إلى 21 يوماً.
--   quality_behavior      • اختبار قصير كل أرقامه مطابقة حرفياً لمقاس الطلب (اليوم).
--                         • 3 اختبارات أو أكثر لنفس الشخص خلال 10 دقائق (اليوم).
--                         • محاولة اختبار بروفا ثانية قبل تعليم الخياط (اليوم).
--
-- مفاتيح إطفاء بلا نشر (quality_settings):
--   alerts_enabled        false = لا تنبيهات جودة في أي مكان.
--   alerts_owner_enabled  false = لا تُرسل لجوال المالك (تبقى على شاشة صاحب المرحلة).
--
-- الأمان: الدوال الداخلية مغلقة على authenticated. quality_alerts('mine') يرجع فقط مراحل الداخل
-- (staff_can('quality.test_<stage>'))، و('all') للمدير الأكبر فقط (quality.monitor).
-- خطأ في مرشحي الجودة لا يكسر تنبيهات المساعد الأخرى (quality_alert_candidates_safe يبتلعه).
--
-- لا تغيير على الصلاحيات ولا الكتالوج. تطبيق جوال المالك (الفقاعة) يعرض الأنواع الجديدة بعد تحديثه.
--
-- التراجع:
--   أعد تعريف public.assistant_alert_candidates() من هجرة 20261207101300 (بلا آخر union all)، ثم:
--   drop function if exists public.quality_alerts(text);
--   drop function if exists public.quality_alert_candidates_safe();
--   drop function if exists public.quality_alert_candidates();
--   drop function if exists public.quality_waiting_tests();
--   drop function if exists public.quality_ago_ar(integer);
--   delete from public.worker_reminder_log where kind = 'second_proof_requested';
--   alter table public.worker_reminder_log drop constraint worker_reminder_log_kind;
--   alter table public.worker_reminder_log add constraint worker_reminder_log_kind
--     check (kind = any (array['new_alteration','second_proof_day','open_alterations','dress_due']));
--   delete from public.quality_settings where key in ('alerts_enabled','alerts_owner_enabled');
-- =============================================================================

begin;
set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1) الإعدادات + نوع إشعار الخياط الجديد
-- -----------------------------------------------------------------------------
insert into public.quality_settings (key, value, note) values
  ('alerts_enabled', 'true'::jsonb,
   'false = إطفاء كل تنبيهات الجودة (شاشة صاحب المرحلة وجوال المالك).'),
  ('alerts_owner_enabled', 'true'::jsonb,
   'false = تنبيهات الجودة لا تُرسل لجوال المالك (تبقى على شاشة صاحب المرحلة).')
on conflict (key) do nothing;

alter table public.worker_reminder_log drop constraint if exists worker_reminder_log_kind;
alter table public.worker_reminder_log add constraint worker_reminder_log_kind
  check (kind = any (array[
    'new_alteration', 'second_proof_day', 'open_alterations', 'dress_due', 'second_proof_requested'
  ]));

-- «اليوم / مبارح / من يومين / من 5 أيام» لنصوص التنبيهات.
create or replace function public.quality_ago_ar(p_days integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_days is null then ''
    when p_days <= 0 then 'اليوم'
    when p_days = 1 then 'مبارح'
    when p_days = 2 then 'من يومين'
    when p_days <= 10 then 'من ' || p_days || ' أيام'
    else 'من ' || p_days || ' يوم'
  end;
$$;

revoke all on function public.quality_ago_ar(integer) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2) ما الذي ينتظر اختباراً الآن؟ (نفس قواعد «بانتظار الاختبار» في quality_monitor_overview)
--    kind: first_proof | second_proof_ready | second_proof_not_ready | final_dress
--    days_late = اليوم − الموعد (سالب = الموعد لم يأتِ بعد).
-- -----------------------------------------------------------------------------
create or replace function public.quality_waiting_tests()
returns table (
  kind text,
  stage text,
  order_id uuid,
  order_number text,
  client_name text,
  client_phone text,
  due date,
  days_late integer,
  since timestamptz,
  review_status text,
  marked_late boolean,
  tailor text,
  tailor_user_id uuid
)
language sql
stable
security definer
set search_path = ''
as $$
  with t as (select (now() at time zone 'Asia/Riyadh')::date as today),
  o as (
    select o.id, o.order_number, nullif(btrim(o.client_name), '') as client_name, o.client_phone,
           o.status, o.worker_id, o.cut_at, o.proof_delivery_date,
           coalesce(o.has_second_proof, false) as has_second_proof,
           coalesce(o.second_proof_completed, false) as second_proof_completed,
           o.second_proof_completed_at,
           coalesce(o.second_proof_marked_late, false) as second_proof_marked_late,
           coalesce(o.second_proof_date, o.due_date - 1) as second_proof_day,
           coalesce(o.customer_due_date, o.due_date) as delivery_day,
           coalesce(o.worker_completed_at, o.admin_completed_at) as finished_at,
           o.first_proof_review_status, o.second_proof_review_status, o.final_review_status
    from public.orders o
    where o.deleted_at is null and not coalesce(o.is_pre_booking, false)
  ),
  waiting as (
    -- البروفا الأولى: طلب مفتوح قبل القص وموعد بروفته اليوم أو فات (آخر 21 يوماً)
    select 'first_proof'::text as kind, 'first_proof'::text as stage, o.id, o.order_number, o.client_name,
           o.client_phone, o.proof_delivery_date as due,
           (o.proof_delivery_date::timestamp at time zone 'Asia/Riyadh') as since,
           o.first_proof_review_status as review_status, false as marked_late, o.worker_id
    from o cross join t
    where o.status in ('pending', 'in_progress')
      and o.cut_at is null
      and o.proof_delivery_date between t.today - 21 and t.today
      and o.first_proof_review_status is distinct from 'passed'

    union all
    -- البروفا الثانية: علّمها الخياط جاهزة ولا يوجد اختبار ناجح
    select 'second_proof_ready', 'second_proof', o.id, o.order_number, o.client_name,
           o.client_phone, o.second_proof_day,
           coalesce(o.second_proof_completed_at, o.second_proof_day::timestamp at time zone 'Asia/Riyadh'),
           o.second_proof_review_status, false, o.worker_id
    from o cross join t
    where o.status in ('pending', 'in_progress')
      and o.has_second_proof
      and o.second_proof_completed
      and o.second_proof_review_status is distinct from 'passed'

    union all
    -- البروفا الثانية: موعدها اليوم أو فات (آخر 21 يوماً) والخياط لم يعلّمها جاهزة
    select 'second_proof_not_ready', 'second_proof', o.id, o.order_number, o.client_name,
           o.client_phone, o.second_proof_day,
           (o.second_proof_day::timestamp at time zone 'Asia/Riyadh'),
           o.second_proof_review_status, o.second_proof_marked_late, o.worker_id
    from o cross join t
    where o.status in ('pending', 'in_progress')
      and o.has_second_proof
      and not o.second_proof_completed
      and o.second_proof_review_status is distinct from 'passed'
      and o.second_proof_day between t.today - 21 and t.today

    union all
    -- الفستان النهائي: أنهاه الخياط خلال 30 يوماً، لم يُسلَّم، ولا اختبار نهائي ناجح
    select 'final_dress', 'final_dress', o.id, o.order_number, o.client_name,
           o.client_phone, o.delivery_day,
           o.finished_at,
           o.final_review_status, false, o.worker_id
    from o
    where o.status = 'completed'
      and o.final_review_status is distinct from 'passed'
      and o.finished_at > now() - interval '30 days'
  )
  select w.kind, w.stage, w.id, w.order_number, w.client_name, w.client_phone,
         w.due, (t.today - w.due)::integer, w.since, w.review_status, w.marked_late,
         nullif(btrim(tu.full_name), ''), tw.user_id
  from waiting w
  cross join t
  left join public.workers tw on tw.id = w.worker_id
  left join public.users tu on tu.id = tw.user_id;
$$;

revoke all on function public.quality_waiting_tests() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3) مرشحو تنبيهات الجودة لجوال المالك (نفس أعمدة assistant_alert_candidates)
-- -----------------------------------------------------------------------------
create or replace function public.quality_alert_candidates()
returns table (
  alert_key text,
  alert_type text,
  title text,
  body text,
  since timestamptz,
  phone text,
  customer_name text,
  order_id uuid,
  order_number text
)
language sql
stable
security definer
set search_path = ''
as $$
  with cfg as (
    select
      (now() at time zone 'Asia/Riyadh')::date as today,
      extract(hour from now() at time zone 'Asia/Riyadh')::integer as hour,
      ((now() at time zone 'Asia/Riyadh')::date::timestamp at time zone 'Asia/Riyadh') as day_start,
      coalesce((select s.value <> 'false'::jsonb from public.quality_settings s where s.key = 'alerts_enabled'), true)
        and coalesce((select s.value <> 'false'::jsonb from public.quality_settings s where s.key = 'alerts_owner_enabled'), true)
        as enabled
  ),
  w as (
    select q.* from public.quality_waiting_tests() q cross join cfg where cfg.enabled
  ),
  final_backlog as (
    select w.order_number, w.since from w where w.kind = 'final_dress' and not (w.days_late between -1 and 3)
  ),
  not_ready_backlog as (
    select w.order_number, w.due from w where w.kind = 'second_proof_not_ready' and w.days_late between 3 and 21
  ),
  attempts_today as (
    select a.id, a.order_id, a.stage, a.reviewed_by, a.created_at, a.test_version, a.signals
    from public.order_quality_review_attempts a
    cross join cfg
    where cfg.enabled and a.created_at >= cfg.day_start
  ),
  batches as (
    select a.reviewed_by, min(a.created_at) as first_at
    from attempts_today a
    where (
      select count(*) from attempts_today b
      where b.reviewed_by = a.reviewed_by
        and b.created_at between a.created_at - interval '10 minutes' and a.created_at
    ) >= 3
    group by a.reviewed_by
  )

  -- (1) بروفا ثانية جاهزة، موعدها اليوم أو فات، ولا اختبار — مثال المالك حرفياً
  select 'q:sp_wait:' || w.order_id || ':' || cfg.today,
         'quality_test_waiting',
         'بروفا ثانية جاهزة وما انعمل اختبارها · الطلب ' || coalesce(w.order_number, '—'),
         case when w.days_late = 0 then 'موعدها اليوم' else 'موعدها كان ' || public.quality_ago_ar(w.days_late) end
           || ' · الخياط علّمها جاهزة'
           || case when w.review_status = 'failed' then ' · آخر اختبار فشل وما انعاد' else '' end
           || coalesce(' · ' || w.client_name, ''),
         w.since, w.client_phone, w.client_name, w.order_id, w.order_number
  from w cross join cfg
  where w.kind = 'second_proof_ready' and w.days_late between 0 and 14

  union all
  -- (2) فستان منتهٍ بلا اختبار نهائي وموعد تسليمه قريب أو فات
  select 'q:final_wait:' || w.order_id || ':' || cfg.today,
         'quality_test_waiting',
         'فستان منتهي بلا اختبار نهائي · الطلب ' || coalesce(w.order_number, '—'),
         case when w.days_late = -1 then 'موعد التسليم بكرا'
              when w.days_late = 0 then 'موعد التسليم اليوم'
              else 'موعد التسليم كان ' || public.quality_ago_ar(w.days_late) end
           || case when w.review_status = 'failed' then ' · آخر اختبار فشل وما انعاد' else '' end
           || coalesce(' · ' || w.client_name, ''),
         w.since, w.client_phone, w.client_name, w.order_id, w.order_number
  from w cross join cfg
  where w.kind = 'final_dress' and w.days_late between -1 and 3

  union all
  -- (3) ملخص يومي: باقي الفساتين المنتهية بلا اختبار نهائي
  select 'q:final_backlog:' || cfg.today,
         'quality_test_waiting',
         'فساتين منتهية بلا اختبار نهائي: ' || (select count(*) from final_backlog),
         left('الطلبات: ' || (
           select string_agg(x.order_number, '، ')
           from (select fb.order_number from final_backlog fb where fb.order_number is not null order by fb.since limit 12) x
         ) || case when (select count(*) from final_backlog) > 12 then ' …' else '' end, 900),
         cfg.day_start, null::text, null::text, null::uuid, null::text
  from cfg
  where (select count(*) from final_backlog) > 0

  union all
  -- (4) بروفا ثانية موعدها اليوم (بعد 4 العصر) أو فات حتى يومين، والخياط لم يعلّمها جاهزة
  select 'q:sp_late:' || w.order_id || ':' || cfg.today,
         'quality_not_ready',
         'بروفا ثانية ما تعلّمت جاهزة · الطلب ' || coalesce(w.order_number, '—'),
         case when w.days_late = 0 then 'موعدها اليوم' else 'موعدها كان ' || public.quality_ago_ar(w.days_late) end
           || coalesce(' · الخياط ' || w.tailor, ' · بلا خياط')
           || case when w.marked_late then ' · الخياط قال إنها متأخرة' else '' end
           || coalesce(' · ' || w.client_name, ''),
         w.since, w.client_phone, w.client_name, w.order_id, w.order_number
  from w cross join cfg
  where w.kind = 'second_proof_not_ready'
    and w.days_late between 0 and 2
    and (w.days_late > 0 or cfg.hour >= 16)

  union all
  -- (5) ملخص يومي: بروفات ثانية فات موعدها 3 أيام أو أكثر ولم تُعلَّم جاهزة
  select 'q:sp_late_backlog:' || cfg.today,
         'quality_not_ready',
         'بروفات ثانية فات موعدها وما تعلّمت جاهزة: ' || (select count(*) from not_ready_backlog),
         left('الطلبات: ' || (
           select string_agg(x.order_number, '، ')
           from (select nb.order_number from not_ready_backlog nb where nb.order_number is not null order by nb.due limit 12) x
         ) || case when (select count(*) from not_ready_backlog) > 12 then ' …' else '' end, 900),
         cfg.day_start, null::text, null::text, null::uuid, null::text
  from cfg
  where (select count(*) from not_ready_backlog) > 0

  union all
  -- (6) اختبار قصير كل أرقامه مطابقة حرفياً لمقاس الطلب
  select 'q:copy:' || a.id,
         'quality_behavior',
         coalesce(nullif(btrim(u.full_name), ''), 'مختبِر') || ': أرقام الاختبار نفس مقاس الطلب حرفياً',
         case a.stage when 'second_proof' then 'البروفا الثانية' when 'final_dress' then 'الفستان النهائي'
                      when 'first_proof' then 'البروفا الأولى' else 'بعد التسليم' end
           || ' · الطلب ' || coalesce(o.order_number, '—')
           || coalesce(' · ' || nullif(btrim(o.client_name), ''), '')
           || ' · القياس الحقيقي يختلف غالباً بربع أو نصف إنش',
         a.created_at, null::text, nullif(btrim(o.client_name), ''), a.order_id, o.order_number
  from attempts_today a
  join public.orders o on o.id = a.order_id
  left join public.users u on u.id = a.reviewed_by
  where a.test_version = 2 and (a.signals -> 'all_exact') = 'true'::jsonb

  union all
  -- (7) دفعة: 3 اختبارات أو أكثر لنفس الشخص خلال 10 دقائق
  select 'q:batch:' || b.reviewed_by || ':' || cfg.today,
         'quality_behavior',
         coalesce(nullif(btrim(u.full_name), ''), 'مختبِر') || ' حفظ 3 اختبارات أو أكثر خلال 10 دقائق',
         'قياس فستان واحد يأخذ دقائق. التفاصيل في صفحة «مراقبة الجودة».',
         b.first_at, null::text, null::text, null::uuid, null::text
  from batches b
  cross join cfg
  left join public.users u on u.id = b.reviewed_by

  union all
  -- (8) محاولة اختبار بروفا ثانية قبل أن يعلّمها الخياط جاهزة
  select 'q:blocked:' || bl.id,
         'quality_behavior',
         coalesce(nullif(btrim(u.full_name), ''), 'مختبِر') || ' حاول يختبر بروفا ثانية قبل ما يعلّمها الخياط · الطلب '
           || coalesce(o.order_number, '—'),
         'النظام منع الاختبار وطلب منه أن يطلب من الخياط تعليمها'
           || case when coalesce(o.second_proof_completed, false) then ' · الخياط علّمها بعدها' else ' · لسا ما تعلّمت' end
           || coalesce(' · ' || nullif(btrim(o.client_name), ''), ''),
         bl.created_at, null::text, nullif(btrim(o.client_name), ''), bl.order_id, o.order_number
  from public.quality_test_blocks bl
  cross join cfg
  join public.orders o on o.id = bl.order_id
  left join public.users u on u.id = bl.user_id
  where cfg.enabled and bl.created_at >= cfg.day_start;
$$;

revoke all on function public.quality_alert_candidates() from public, anon, authenticated;

-- خطأ في مرشحي الجودة لا يكسر تنبيهات المساعد الأخرى (واتساب، طلب بلا خياط).
create or replace function public.quality_alert_candidates_safe()
returns table (
  alert_key text,
  alert_type text,
  title text,
  body text,
  since timestamptz,
  phone text,
  customer_name text,
  order_id uuid,
  order_number text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return query select * from public.quality_alert_candidates();
exception when others then
  raise warning 'quality_alert_candidates failed: %', sqlerrm;
  return;
end;
$$;

revoke all on function public.quality_alert_candidates_safe() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4) مرشحو المساعد: كما كانت حرفياً (هجرة 20261207101300) + مرشحو الجودة في الآخر
-- -----------------------------------------------------------------------------
create or replace function public.assistant_alert_candidates()
returns table (
  alert_key text,
  alert_type text,
  title text,
  body text,
  since timestamptz,
  phone text,
  customer_name text,
  order_id uuid,
  order_number text
)
language sql
stable
security definer
set search_path = ''
as $$
  with riyadh as (select (now() at time zone 'Asia/Riyadh')::date as today),
  wa as (
    select m.customer_wa_id,
           max(m.sent_at) filter (where m.direction = 'out') as last_out
    from public.whatsapp_messages m
    where m.sent_at > now() - interval '4 days'
    group by m.customer_wa_id
  ),
  waiting as (
    select w.customer_wa_id,
           min(m.sent_at) as first_in,
           (array_agg(m.body order by m.sent_at desc))[1] as last_body,
           (array_agg(m.customer_name order by m.sent_at desc))[1] as name,
           count(*) as messages
    from wa w
    join public.whatsapp_messages m on m.customer_wa_id = w.customer_wa_id and m.direction = 'in'
      and m.sent_at > coalesce(w.last_out, '-infinity'::timestamptz)
    group by w.customer_wa_id
  )
  select 'wa:' || w.customer_wa_id || ':' || floor(extract(epoch from w.first_in))::bigint,
         'whatsapp_waiting',
         coalesce(nullif(trim(w.name), ''), '+' || w.customer_wa_id) || ' ناطرة رد على واتساب',
         left(coalesce(nullif(trim(w.last_body), ''), 'رسالة بلا نص (صورة أو صوت)'), 300)
           || case when w.messages > 1 then ' (' || w.messages || ' رسائل)' else '' end,
         w.first_in, w.customer_wa_id, nullif(trim(w.name), ''), null::uuid, null::text
  from waiting w
  where w.first_in < now() - interval '3 hours' and w.first_in > now() - interval '3 days'

  union all

  select 'no_tailor:' || o.id || ':' || t.target,
         'no_tailor',
         'الطلب ' || o.order_number || ' ما إله خياط',
         case when t.target = r.today then 'اليوم موعد ' else 'بكرا موعد ' end
           || case when t.target = o.proof_delivery_date then 'البروفا' else 'التسليم' end
           || coalesce(' · ' || nullif(trim(o.client_name), ''), '')
           || case when o.cutter_id is null then ' · ولسا ما انقص' else '' end,
         (t.target::timestamp at time zone 'Asia/Riyadh'),
         o.client_phone, nullif(trim(o.client_name), ''), o.id, o.order_number
  from public.orders o
  cross join riyadh r
  cross join lateral (
    select least(
      case when o.proof_delivery_date between r.today and r.today + 1 then o.proof_delivery_date end,
      case when o.customer_due_date between r.today and r.today + 1 then o.customer_due_date end
    ) as target
  ) t
  where o.deleted_at is null
    and o.status in ('pending', 'in_progress')
    and o.worker_id is null
    and not coalesce(o.is_pre_booking, false)
    and t.target is not null

  union all

  -- مراقب الجودة: اختبارات تنتظر، بروفات لم تُعلَّم جاهزة، وإشارات «تمشية»
  select q.alert_key, q.alert_type, q.title, q.body, q.since, q.phone, q.customer_name, q.order_id, q.order_number
  from public.quality_alert_candidates_safe() q
$$;

-- -----------------------------------------------------------------------------
-- 5) ما تعرضه الواجهة:
--    quality_alerts('mine') — لصاحب المرحلة: الاختبارات التي تنتظره هو، مرتبة بالأهم.
--    quality_alerts('all')  — للمدير الأكبر: التنبيهات كما تُرسل لجواله الآن.
-- -----------------------------------------------------------------------------
create or replace function public.quality_alerts(p_scope text default 'mine')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_enabled boolean := coalesce((
    select s.value <> 'false'::jsonb from public.quality_settings s where s.key = 'alerts_enabled'), true);
  v_owner_enabled boolean := coalesce((
    select s.value <> 'false'::jsonb from public.quality_settings s where s.key = 'alerts_owner_enabled'), true);
  result jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;

  if p_scope = 'all' then
    if not public.staff_can('quality.monitor') then
      raise exception 'quality_monitor_not_allowed' using errcode = '42501';
    end if;
    select jsonb_build_object(
      'enabled', v_enabled,
      'owner_enabled', v_owner_enabled,
      'candidates', coalesce((
        select jsonb_agg(jsonb_build_object(
          'key', c.alert_key, 'type', c.alert_type, 'title', c.title, 'body', c.body, 'since', c.since,
          'order_id', c.order_id, 'order_number', c.order_number
        ) order by c.alert_type, c.since)
        from public.quality_alert_candidates() c
      ), '[]'::jsonb)
    ) into result;
    return result;
  end if;

  if not v_enabled then
    return jsonb_build_object('enabled', false, 'items', '[]'::jsonb);
  end if;

  select jsonb_build_object(
    'enabled', true,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', w.kind || ':' || w.order_id,
        'kind', w.kind, 'stage', w.stage,
        'order_id', w.order_id, 'order_number', w.order_number, 'client_name', w.client_name,
        'due', w.due, 'days_late', w.days_late, 'since', w.since,
        'review_status', w.review_status, 'marked_late', w.marked_late, 'tailor', w.tailor
      ) order by
        case w.kind
          when 'second_proof_ready' then case when w.days_late >= 0 then 0 else 3 end
          when 'final_dress' then case when w.days_late >= -1 then 1 else 5 end
          when 'first_proof' then 2
          else 4
        end,
        w.due nulls last, w.since)
      from public.quality_waiting_tests() w
      where public.staff_can('quality.test_' || w.stage)
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

revoke all on function public.quality_alerts(text) from public, anon;
grant execute on function public.quality_alerts(text) to authenticated;

commit;
