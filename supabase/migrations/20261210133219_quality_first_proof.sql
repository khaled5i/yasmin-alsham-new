-- =============================================================================
-- مراقب الجودة — البروفا الأولى (حسام) مثل البروفا الثانية والفستان النهائي (10 ديسمبر 2026)
-- طلب المالك: «بدي نحط تعديلات مشابهة على حساب حسام، يلي هو مسؤول عن البروفة الأولى».
--
-- ما تغيّر لأرمان (البروفا الثانية + النهائي) ويُمدّ هنا للبروفا الأولى:
--   1) أسئلة الجودة: تعديل «بروفا أولى» يُسجَّل بعد اختبار بروفا أولى «ناجح» يفتح سؤالاً لمن اختبرها.
--      (آخر 60 يوماً: 102 من 202 اختبار بروفا أولى ناجح تلاها تعديل بروفا أولى.
--       الذكاء يفرز ويغلق ما هو ضبط طبيعي على الجسم أو طلب جديد من الزبونة.)
--   2) رسالة التعريف بنظام الأسئلة تظهر أيضاً لمن يملك اختبار البروفا الأولى.
--   3) تنبيهات جوال المالك: بروفا أولى موعدها اليوم (بعد 4 العصر) أو فات حتى يومين بلا اختبار ناجح،
--      وملخص يومي لما فات موعده 3–21 يوماً. نفس نوع «اختبارات لم تُعمل».
--   4) الاختبار القصير بالأرقام: لا يتغيّر هنا. يُفعَّل للبروفا الأولى بعد نشر الواجهة الجديدة فقط
--      (الواجهة القديمة ترسل الاختبار القديم فيُرفض):
--        update public.quality_settings
--        set value = '["first_proof", "second_proof", "final_dress"]'::jsonb
--        where key = 'quick_test_stages';
--
-- لا يُمدّ قفل «لا اختبار قبل أن يعلّمها الخياط جاهزة»: البروفا الأولى يقصّها ويخيطها ويختبرها
-- نفس الشخص، فلا يوجد خياط يعلّمها.
--
-- التراجع:
--   update public.quality_settings set value = '["second_proof", "final_dress"]'::jsonb where key = 'quick_test_stages';
--   أعد تعريف quality_cases_on_alteration و quality_my_cases من 20261210092027_quality_cases.sql،
--   و quality_alert_candidates_base من 20261210083312_quality_smart_alerts.sql (باسم _base)،
--   ثم (بعد حذف أسئلة البروفا الأولى إن وُجدت):
--   alter table public.quality_cases drop constraint quality_cases_stage_check,
--     add constraint quality_cases_stage_check check (stage in ('second_proof', 'final_dress'));
-- =============================================================================

begin;
set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1) quality_cases تقبل البروفا الأولى
-- -----------------------------------------------------------------------------
alter table public.quality_cases drop constraint if exists quality_cases_stage_check;
alter table public.quality_cases
  add constraint quality_cases_stage_check check (stage in ('first_proof', 'second_proof', 'final_dress'));

-- -----------------------------------------------------------------------------
-- 2) فتح السؤال: تعديل بروفا أولى ↔ اختبار البروفا الأولى
-- -----------------------------------------------------------------------------
create or replace function public.quality_cases_on_alteration()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_stage text;
  v_from timestamptz;
  v_attempt record;
begin
  begin
    if coalesce((select s.value = 'true'::jsonb from public.quality_settings s where s.key = 'cases_enabled'), false) is not true then
      return new;
    end if;
    if new.original_order_id is null
       or coalesce(new.alteration_type, '') not in ('first_proof', 'second_proof', 'after_delivery')
       or coalesce(new.status, '') = 'cancelled' then
      return new;
    end if;

    v_stage := case new.alteration_type
      when 'first_proof' then 'first_proof'
      when 'second_proof' then 'second_proof'
      else 'final_dress'
    end;
    v_from := coalesce(
      (select ((s.value #>> '{}')::date)::timestamp at time zone 'Asia/Riyadh'
       from public.quality_settings s where s.key = 'cases_from'),
      now()
    );

    -- آخر اختبار في المرحلة؛ لا سؤال إلا إذا كان ناجحاً ومن تاريخ التشغيل
    select a.id, a.reviewed_by, a.created_at, a.status
    into v_attempt
    from public.order_quality_review_attempts a
    where a.order_id = new.original_order_id and a.stage = v_stage
    order by a.created_at desc
    limit 1;

    if not found or v_attempt.status <> 'passed' or v_attempt.created_at < v_from or v_attempt.reviewed_by is null then
      return new;
    end if;

    insert into public.quality_cases (order_id, alteration_id, stage, attempt_id, tester_id, tested_at)
    values (new.original_order_id, new.id, v_stage, v_attempt.id, v_attempt.reviewed_by, v_attempt.created_at)
    on conflict (alteration_id) do nothing;
  exception when others then
    raise warning 'quality_cases_on_alteration failed: %', sqlerrm;
  end;
  return new;
end;
$$;

revoke all on function public.quality_cases_on_alteration() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3) أسئلة المختبِر: رسالة التعريف لمن يملك أي مرحلة تُسأل عنها
-- -----------------------------------------------------------------------------
create or replace function public.quality_my_cases()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_enabled boolean := coalesce((select s.value = 'true'::jsonb from public.quality_settings s where s.key = 'cases_enabled'), false);
  v_intro boolean := coalesce((select s.value <> 'false'::jsonb from public.quality_settings s where s.key = 'cases_intro_enabled'), true);
  result jsonb;
begin
  if v_uid is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if not v_enabled then
    return jsonb_build_object('enabled', false, 'intro_pending', false, 'items', '[]'::jsonb);
  end if;

  select jsonb_build_object(
    'enabled', true,
    'intro_pending', v_intro
      and (public.staff_can('quality.test_first_proof')
        or public.staff_can('quality.test_second_proof')
        or public.staff_can('quality.test_final_dress'))
      and not exists (select 1 from public.quality_notice_acks k where k.user_id = v_uid and k.notice = 'cases_intro'),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'order_id', c.order_id,
        'order_number', o.order_number,
        'client_name', nullif(btrim(o.client_name), ''),
        'stage', c.stage,
        'tested_at', c.tested_at,
        'alteration_type', al.alteration_type,
        'alteration_at', al.created_at,
        'alteration_text', public.quality_alteration_text(c.alteration_id),
        'alteration_text_hi', (
          select nullif(btrim(t.translated_text), '') from public.alteration_translations t
          where t.alteration_id = c.alteration_id and t.target_language = 'hi'
          order by t.updated_at desc nulls last limit 1
        ),
        'question_ar', c.question_ar,
        'question_en', c.question_en,
        'question_hi', c.question_hi,
        'opened_at', c.opened_at
      ) order by c.opened_at)
      from public.quality_cases c
      join public.orders o on o.id = c.order_id
      join public.alterations al on al.id = c.alteration_id
      where c.tester_id = v_uid and c.status = 'open'
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

revoke all on function public.quality_my_cases() from public, anon;
grant execute on function public.quality_my_cases() to authenticated;

-- -----------------------------------------------------------------------------
-- 4) تنبيهات جوال المالك: نفس الدالة الحية + (1ب) و(3ب) للبروفا الأولى
-- -----------------------------------------------------------------------------
create or replace function public.quality_alert_candidates_base()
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
  first_backlog as (
    select w.order_number, w.due from w where w.kind = 'first_proof' and w.days_late between 3 and 21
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
  -- (1ب) بروفا أولى موعدها اليوم (بعد 4 العصر) أو فات حتى يومين، ولا اختبار ناجح
  select 'q:fp_wait:' || w.order_id || ':' || cfg.today,
         'quality_test_waiting',
         'بروفا أولى وما انعمل اختبارها · الطلب ' || coalesce(w.order_number, '—'),
         case when w.days_late = 0 then 'موعدها اليوم' else 'موعدها كان ' || public.quality_ago_ar(w.days_late) end
           || case when w.review_status = 'failed' then ' · آخر اختبار فشل وما انعاد' else '' end
           || coalesce(' · ' || w.client_name, ''),
         w.since, w.client_phone, w.client_name, w.order_id, w.order_number
  from w cross join cfg
  where w.kind = 'first_proof'
    and w.days_late between 0 and 2
    and (w.days_late > 0 or cfg.hour >= 16)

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
  -- (3ب) ملخص يومي: بروفات أولى فات موعدها 3 أيام أو أكثر بلا اختبار ناجح (قبل القص)
  select 'q:fp_backlog:' || cfg.today,
         'quality_test_waiting',
         'بروفات أولى فات موعدها بلا اختبار: ' || (select count(*) from first_backlog),
         left('الطلبات: ' || (
           select string_agg(x.order_number, '، ')
           from (select fb.order_number from first_backlog fb where fb.order_number is not null order by fb.due limit 12) x
         ) || case when (select count(*) from first_backlog) > 12 then ' …' else '' end, 900),
         cfg.day_start, null::text, null::text, null::uuid, null::text
  from cfg
  where (select count(*) from first_backlog) > 0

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

revoke all on function public.quality_alert_candidates_base() from public, anon, authenticated;

commit;
