-- (17 ديسمبر 2026، طلب المالك)
-- 1) أوراق الاختبار الذكي تتحضّر من قبل: كل 3 ساعات (7 الصبح لـ10 الليل بتوقيت الرياض) تنطلب ورقة لكل
--    اختبار موعده اليوم أو بكرا (أو فات موعده ولسا ما نجح، متل لوحة الاختبارات) وما إله ورقة صالحة.
--    الجسر على كمبيوتر المالك بيكتبها لما يكون شغّال. على 16 ديسمبر الكمبيوتر كان طافي والأوراق انتظرت 18 ساعة.
-- 2) تنبيه بالفقاعة: «كمبيوتر المساعد طافي و N ورقة ناطرة» (آخر نبضة للجسر أقدم من 10 دقائق،
--    وفي ورقة ناطرة من أكتر من 15 دقيقة). بيختفي وحده لما يشتغل الكمبيوتر.
-- 3) «اختبار تجريبي» للمدير الأكبر: نفس الاختبار بالكامل والخادم بيحسب النتيجة بنفس القاعدة،
--    بس كل شي بيترجع (savepoint) وما بينحفظ شي: لا محاولة ولا حالة الطلب ولا جلسة ولا حالة جودة.

-- ============================== 1) تحضير الأوراق ==============================
create or replace function public.quality_prepare_upcoming_plans()
 returns integer
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_today date := (now() at time zone 'Asia/Riyadh')::date;
  v_count integer := 0;
begin
  if coalesce((select s.value = 'true'::jsonb from public.quality_settings s where s.key = 'smart_test_enabled'), false) is not true then
    return 0;
  end if;

  with base as (
    select o.id, o.status,
           o.proof_delivery_date,
           coalesce(o.has_second_proof, false) as has_second_proof,
           coalesce(o.second_proof_completed, false) as second_proof_completed,
           coalesce(o.second_proof_date, o.due_date - 1) as second_proof_day,
           coalesce(o.customer_due_date, o.due_date) as delivery_day,
           coalesce(o.first_proof_review_status, 'pending') as fp,
           coalesce(o.second_proof_review_status, 'pending') as sp,
           coalesce(o.final_review_status, 'pending') as fd
    from public.orders o
    where o.deleted_at is null
      and not coalesce(o.is_pre_booking, false)
      and o.status not in ('cancelled', 'delivered')
  ),
  wanted as (
    select b.id as order_id, 'first_proof'::text as stage
    from base b
    where b.status in ('pending', 'in_progress') and b.fp <> 'passed'
      and b.proof_delivery_date between v_today - 10 and v_today + 1
      and not b.second_proof_completed
    union
    select b.id, 'second_proof'
    from base b
    where b.has_second_proof and b.status in ('pending', 'in_progress') and b.sp <> 'passed'
      and b.second_proof_day between v_today - 10 and v_today + 1
    union
    select b.id, 'final_dress'
    from base b
    where b.fd <> 'passed'
      and b.delivery_day between v_today - 10 and v_today + 1
      and (b.delivery_day >= v_today or b.status = 'completed')
  ),
  missing as (
    select w.order_id, w.stage
    from wanted w
    where (public.quality_test_config() -> 'quick_stages') ? w.stage
      -- ورقة جاهزة ما انسجّل بعدها تعديل (نفس شرط quality_request_test_plan)
      and not exists (
        select 1 from public.quality_test_plans p
        where p.order_id = w.order_id and p.stage = w.stage and p.status = 'ready'
          and p.source_at >= coalesce((select max(a.created_at) from public.alterations a where a.original_order_id = w.order_id), '-infinity'::timestamptz)
      )
      and not exists (
        select 1 from public.quality_test_plans p
        where p.order_id = w.order_id and p.stage = w.stage and p.status = 'pending'
      )
      -- فشلت اليوم (مثلاً ما في مقاسات) ⇒ ما منعيدها كل 3 ساعات
      and not exists (
        select 1 from public.quality_test_plans p
        where p.order_id = w.order_id and p.stage = w.stage and p.status = 'failed'
          and coalesce(p.ai_error, '') <> 'superseded'
          and p.requested_at > now() - interval '20 hours'
      )
  ),
  ins as (
    insert into public.quality_test_plans (order_id, stage, requested_by)
    select m.order_id, m.stage, null from missing m
    on conflict do nothing
    returning 1
  )
  select count(*) into v_count from ins;

  return v_count;
end;
$function$;

revoke all on function public.quality_prepare_upcoming_plans() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'quality-prepare-plans') then
    perform cron.unschedule('quality-prepare-plans');
  end if;
  -- UTC ⇒ الرياض: 07، 10، 13، 16، 19، 22
  perform cron.schedule('quality-prepare-plans', '0 4,7,10,13,16,19 * * *', 'select public.quality_prepare_upcoming_plans()');
end $$;

-- ============================== 2) تنبيه الكمبيوتر الطافي ==============================
create or replace function public.quality_alert_candidates()
 returns table(alert_key text, alert_type text, title text, body text, since timestamp with time zone, phone text, customer_name text, order_id uuid, order_number text)
 language sql
 stable security definer
 set search_path to ''
as $function$
  select b.alert_key, b.alert_type, b.title, b.body, b.since, b.phone, b.customer_name, b.order_id, b.order_number
  from public.quality_alert_candidates_base() b
  union all
  select k.alert_key, k.alert_type, k.title, k.body, k.since, k.phone, k.customer_name, k.order_id, k.order_number
  from public.quality_case_alert_candidates() k
  union all
  -- الجسر طافي وفي أوراق اختبار ذكي ناطرة (17 ديسمبر 2026)
  select 'q:bridge_off:' || to_char(now() at time zone 'Asia/Riyadh', 'YYYY-MM-DD'),
         'quality_test_waiting',
         'كمبيوتر المساعد طافي و' || x.n || ' ' || case when x.n = 1 then 'ورقة اختبار ذكي ناطرة' else 'أوراق اختبار ذكي ناطرة' end,
         left('شغّل الكمبيوتر (برنامج الجسر) لتتحضّر الأوراق قبل ما يوصل المختبِر، وإلا بيشتغل بالاختبار العادي.'
           || coalesce(' الطلبات: ' || x.orders, ''), 900),
         x.since, null::text, null::text, null::uuid, null::text
  from (
    select count(*)::integer as n, min(p.requested_at) as since,
           string_agg(distinct o.order_number, '، ') as orders
    from public.quality_test_plans p
    join public.orders o on o.id = p.order_id
    where p.status = 'pending' and p.requested_at < now() - interval '15 minutes'
  ) x
  where x.n > 0
    and coalesce((select s.value <> 'false'::jsonb from public.quality_settings s where s.key = 'alerts_enabled'), true)
    and coalesce((select s.value <> 'false'::jsonb from public.quality_settings s where s.key = 'alerts_owner_enabled'), true)
    and coalesce((select b.last_seen from public.ai_bridge_status b where b.id = 'main'), '-infinity'::timestamptz)
        < now() - interval '10 minutes';
$function$;

-- ============================== 3) الاختبار التجريبي ==============================
-- القاعدة نفسها (prepare_order_quality_review_attempt) بتحسب النتيجة. بالتجربة بس منتجاوز قيود
-- «متى» (المرحلة نجحت من قبل، الخياط ما علّم البروفا الثانية جاهزة) لأن المالك بدو يجرّب على أي طلب.
-- العلامة app.quality_trial ما بيقدر يحطّها غير quality_trial_review، وبتنقبل بس للمدير الأكبر.
do $$
declare
  v_def text;
begin
  v_def := pg_get_functiondef('private.prepare_order_quality_review_attempt'::regproc);

  v_def := replace(v_def,
    $a$  v_lines text[] := array[]::text[];
begin$a$,
    $a$  v_lines text[] := array[]::text[];
  v_trial boolean := false;
begin$a$);

  v_def := replace(v_def,
    $a$  if new.stage = 'second_proof' and not coalesce(order_has_second_proof, false) then$a$,
    $a$  v_trial := coalesce(current_setting('app.quality_trial', true), '') = 'on' and public.is_admin();

  if new.stage = 'second_proof' and not coalesce(order_has_second_proof, false) then$a$);

  v_def := replace(v_def,
    $a$  if latest_status = 'passed' and not new.independent then$a$,
    $a$  if latest_status = 'passed' and not new.independent and not v_trial then$a$);

  v_def := replace(v_def,
    $a$     and not coalesce(order_second_proof_completed, false) then$a$,
    $a$     and not coalesce(order_second_proof_completed, false)
     and not v_trial then$a$);

  if v_def not like '%v_trial boolean := false;%'
     or v_def not like '%and not new.independent and not v_trial then%'
     or v_def not like '%and not v_trial then%raise exception ''second_proof_not_marked_ready%' then
    raise exception 'trial patch did not apply';
  end if;

  execute v_def;
end $$;

create or replace function public.quality_trial_review(p_row jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_row public.order_quality_review_attempts%rowtype;
  v_result jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'authentication_required';
  end if;
  if not public.is_admin() then
    raise exception 'quality_trial_not_allowed';
  end if;
  if jsonb_typeof(p_row) is distinct from 'object' then
    raise exception 'invalid_trial_row';
  end if;

  begin
    perform set_config('app.quality_trial', 'on', true);
    insert into public.order_quality_review_attempts (
      order_id, stage, test_version, test_plan_id, measurement_checks, design_matches,
      previous_alterations_applied, measured_values, checklist_results, reviewed_alterations,
      discrepancy_text, voice_notes, independent)
    values (
      (p_row ->> 'order_id')::uuid,
      p_row ->> 'stage',
      nullif(p_row ->> 'test_version', '')::integer,
      nullif(p_row ->> 'test_plan_id', '')::uuid,
      coalesce(p_row -> 'measurement_checks', '[]'::jsonb),
      coalesce((p_row ->> 'design_matches')::boolean, true),
      (p_row ->> 'previous_alterations_applied')::boolean,
      p_row -> 'measured_values',
      p_row -> 'checklist_results',
      coalesce(p_row -> 'reviewed_alterations', '[]'::jsonb),
      p_row ->> 'discrepancy_text',
      '[]'::jsonb,
      false)
    returning * into v_row;
    v_result := to_jsonb(v_row) || jsonb_build_object('trial', true);
    -- يرجّع كل شي: المحاولة وحالة الطلب وجلسة الاختبار (الـ savepoint تبع هالبلوك).
    raise exception using errcode = 'QT001', message = 'quality_trial_rollback';
  exception when sqlstate 'QT001' then
    null;
  end;
  perform set_config('app.quality_trial', '', true);
  return v_result;
end;
$function$;

revoke all on function public.quality_trial_review(jsonb) from public, anon;
grant execute on function public.quality_trial_review(jsonb) to authenticated;
