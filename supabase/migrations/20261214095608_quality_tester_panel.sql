-- =============================================================================
-- لوحة المختبِر + الفحص الثاني المستقل (14 ديسمبر 2026)
--
-- طلب المالك: شخص واحد يقوم بالاختبارات الثلاثة (البروفا الأولى، الثانية، الفستان النهائي)
-- بديلاً عن حسام وأرمان، من «لوحة اختبارات» خاصة به: كل يوم الساعة 4 يرى ما يُسلَّم غداً
-- مقسوماً لثلاثة أقسام، ويبحث عن أي طلب. حسام وأرمان يبقيان كما هما الآن.
-- المختبِر: حساب «وليد» (abokhaled@، المدير العام أبو خالد) — اختيار المالك.
--
-- قرارات المالك:
--   • إن نجّح حسام أو أرمان الطلب قبله، يقدر يعمل «فحصاً ثانياً» مستقلاً: يُحفظ لوحده
--     (independent = true) ولا يغيّر حالة الطلب ولا قفل المرحلة ولا أسئلة الجودة.
--   • قفل البروفا الثانية (تعليم الخياط «جاهزة») يبقى عليه أيضاً.
--
-- ما تغيّر:
--   1) عمود order_quality_review_attempts.independent.
--   2) صلاحية quality.tester (اللوحة + الفحص المستقل)، ومنحها مع المراحل الثلاث لوليد.
--   3) prepare_order_quality_review_attempt: السلسلة الأصلية تتجاهل الفحوص المستقلة.
--   4) quality_cases_on_alteration: السؤال لصاحب الاختبار الأصلي فقط.
--   5) sync_order_quality_review_status: الفحص المستقل لا يلمس الطلب.
--   6) quality_tester_board(p_day, p_query): أقسام اليوم المختار + البحث.
--
-- مرآة الكتالوج: src/lib/staff-permissions.ts (node scripts/check-staff-permissions-sync.cjs)
-- الترتيب: الهجرة قبل نشر الكود (الكود يقرأ العمود independent).
--
-- التراجع:
--   أعد تعريف prepare_order_quality_review_attempt من 20261209124612_quality_quick_test.sql،
--   و quality_cases_on_alteration من 20261210133219_quality_first_proof.sql،
--   و sync_order_quality_review_status من 20260906120000، ثم:
--   drop function if exists public.quality_tester_board(date, text);
--   delete from public.staff_permission_catalog where key = 'quality.tester';
--   update public.staff_permissions set overrides = overrides - 'quality.tester';
--   alter table public.order_quality_review_attempts drop column independent;
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1) العمود
-- -----------------------------------------------------------------------------
alter table public.order_quality_review_attempts
  add column if not exists independent boolean not null default false;

comment on column public.order_quality_review_attempts.independent is
  'فحص ثانٍ مستقل من لوحة المختبِر بعد نجاح الاختبار الأصلي: لا يغيّر حالة الطلب ولا قفل المرحلة.';

-- -----------------------------------------------------------------------------
-- 2) الصلاحية وتوزيعها
-- -----------------------------------------------------------------------------
insert into public.staff_permission_catalog (key, owner_only, default_worker_types) values
  ('quality.tester', false, '{}')
on conflict (key) do update
  set owner_only = excluded.owner_only,
      default_worker_types = excluded.default_worker_types;

-- وليد (المدير العام): اللوحة + المراحل الثلاث صراحةً، فلا تضيع لو تغيّر نوع حسابه.
insert into public.staff_permissions (user_id, overrides, updated_at)
select u.id, jsonb_build_object(
    'quality.tester', true,
    'quality.test_first_proof', true,
    'quality.test_second_proof', true,
    'quality.test_final_dress', true), now()
from public.users u
where u.id = 'a2d946e6-4a2d-4489-8cfb-6cd4fae5beb2'::uuid
on conflict (user_id) do update
  set overrides = public.staff_permissions.overrides || excluded.overrides,
      updated_at = excluded.updated_at;

-- -----------------------------------------------------------------------------
-- 3) تحضير المحاولة: سلسلة الاختبار الأصلية تتجاهل الفحوص المستقلة، والفحص المستقل
--    مسموح بعد النجاح. باقي الدالة حرفياً من 20261209124612_quality_quick_test.sql.
-- -----------------------------------------------------------------------------
create or replace function private.prepare_order_quality_review_attempt()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  order_has_second_proof boolean;
  order_second_proof_completed boolean;
  order_measurements jsonb;
  latest_status text;
  latest_created_at timestamptz;
  has_invalid_check boolean;
  has_newer_alteration boolean;
  needs_failure_details boolean;
  cfg jsonb;
  v_tolerance numeric;
  v_keys constant text[] := array['L_front', 'ch', 'w', 'hi', 'K', 'S'];
  v_key text;
  v_raw jsonb;
  v_item jsonb;
  v_expected numeric;
  v_measured numeric;
  v_within boolean;
  v_intended boolean;
  v_values jsonb := '[]'::jsonb;
  v_checks jsonb := '[]'::jsonb;
  v_reasons jsonb := '[]'::jsonb;
  v_count integer := 0;
  v_exact integer := 0;
  v_out integer := 0;
  v_intended_count integer := 0;
  v_alterations_total integer := 0;
  v_alterations_not_done integer := 0;
  v_check_total integer := 0;
  v_check_failed integer := 0;
begin
  if (select auth.uid()) is null then
    raise exception 'authentication_required';
  end if;

  select orders.has_second_proof, orders.second_proof_completed, orders.measurements
    into order_has_second_proof, order_second_proof_completed, order_measurements
  from public.orders orders
  where orders.id = new.order_id;

  if not found then
    raise exception 'order_not_found_or_not_accessible';
  end if;

  if new.stage = 'second_proof' and not coalesce(order_has_second_proof, false) then
    raise exception 'second_proof_not_enabled_for_order';
  end if;

  -- الاختبار الرابع لا يُفتح إلا بوجود تعديل فعلي بعد التسليم.
  if new.stage = 'post_delivery' and not exists (
    select 1
    from public.alterations alteration
    where alteration.original_order_id = new.order_id
      and alteration.alteration_type = 'after_delivery'
      and alteration.status <> 'cancelled'
  ) then
    raise exception 'post_delivery_alterations_required';
  end if;

  select attempts.status, attempts.created_at
    into latest_status, latest_created_at
  from public.order_quality_review_attempts attempts
  where attempts.order_id = new.order_id
    and attempts.stage = new.stage
    and not attempts.independent
  order by attempts.attempt_number desc
  limit 1;

  -- الفحص الثاني المستقل (لوحة المختبِر): بعد نجاح اختبار المرحلة الأصلي فقط، ولمن يملك
  -- quality.tester. لا اختبار ناجح قبله ⇒ يصير هو الاختبار الأصلي (independent = false).
  new.independent := coalesce(new.independent, false);
  if new.independent then
    if not public.staff_can('quality.tester') then
      raise exception 'independent_check_not_allowed';
    end if;
    if latest_status is distinct from 'passed' then
      new.independent := false;
    elsif exists (
      select 1
      from public.order_quality_review_attempts attempts
      where attempts.order_id = new.order_id
        and attempts.stage = new.stage
        and attempts.independent
        and attempts.status = 'passed'
        and attempts.created_at > latest_created_at
    ) then
      raise exception 'independent_check_already_passed';
    end if;
  end if;

  if latest_status = 'passed' and not new.independent then
    if new.stage <> 'post_delivery' then
      raise exception 'passed_review_cannot_be_retested';
    end if;

    -- ما بعد التسليم يتكرر: كل تعديل جديد بعد آخر مراجعة ناجحة يفتح اختباراً جديداً.
    select exists (
      select 1
      from public.alterations alteration
      where alteration.original_order_id = new.order_id
        and alteration.alteration_type = 'after_delivery'
        and alteration.status <> 'cancelled'
        and alteration.created_at > latest_created_at
    ) into has_newer_alteration;

    if not has_newer_alteration then
      raise exception 'passed_review_cannot_be_retested';
    end if;
  end if;

  cfg := public.quality_test_config();
  new.test_version := coalesce(new.test_version, 1);

  -- قفل البروفا الثانية: لا اختبار قبل أن يضغط الخياط «البروفا الثانية جاهزة».
  if new.stage = 'second_proof'
     and coalesce((cfg ->> 'second_proof_requires_ready')::boolean, true)
     and not coalesce(order_second_proof_completed, false) then
    raise exception 'second_proof_not_marked_ready: الخياط لم يعلّم البروفا الثانية كمنتهية. اطلب منه أن يضغط «البروفا الثانية جاهزة» من صفحته أولاً، ولا تتساهل في ذلك في المرات القادمة.';
  end if;

  if new.test_version = 2 and not ((cfg -> 'quick_stages') ? new.stage) then
    raise exception 'quick_test_not_enabled_for_stage';
  end if;

  if new.test_version <> 2
     and coalesce((cfg ->> 'quick_required')::boolean, false)
     and (cfg -> 'quick_stages') ? new.stage then
    raise exception 'quality_test_outdated: هذا الاختبار تغيّر. حدّث الصفحة ثم أعد الاختبار.';
  end if;

  if jsonb_typeof(coalesce(new.reviewed_alterations, '[]'::jsonb)) is distinct from 'array' then
    raise exception 'invalid_reviewed_alterations';
  end if;
  new.reviewed_alterations := coalesce(new.reviewed_alterations, '[]'::jsonb);
  new.voice_notes := coalesce(new.voice_notes, '[]'::jsonb);
  new.discrepancy_text := nullif(btrim(new.discrepancy_text), '');
  new.photos := case when jsonb_typeof(new.photos) = 'array' then new.photos else '[]'::jsonb end;

  if new.test_version = 2 then
    -- =========================== النسخة 2: الاختبار القصير ===========================
    v_tolerance := coalesce((cfg ->> 'tolerance')::numeric, 0.5);

    if jsonb_typeof(new.measured_values) is distinct from 'array' then
      raise exception 'measured_values_required';
    end if;

    -- (أ) الأرقام: لكل مقاس مهم مسجَّل في الطلب يجب أن يصل رقم مقاس فعلاً.
    foreach v_key in array v_keys loop
      v_raw := order_measurements -> v_key;
      v_expected := case
        when jsonb_typeof(v_raw) = 'number' then (v_raw #>> '{}')::numeric
        when jsonb_typeof(v_raw) = 'string' and (v_raw #>> '{}') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$'
          then btrim(v_raw #>> '{}')::numeric
        else null
      end;
      -- مقاس غير مسجَّل أو غير معقول (خطأ إدخال) لا يُطلب ولا يُقارن.
      continue when v_expected is null or v_expected <= 0 or v_expected > 300;

      v_item := null;
      select element into v_item
      from jsonb_array_elements(new.measured_values) element
      where element ->> 'key' = v_key
      limit 1;

      if v_item is null or jsonb_typeof(v_item -> 'measured') is distinct from 'number' then
        raise exception 'measured_values_required';
      end if;
      v_measured := (v_item ->> 'measured')::numeric;
      if v_measured <= 0 or v_measured > 300 then
        raise exception 'measured_values_required';
      end if;

      v_within := abs(v_measured - v_expected) <= v_tolerance;
      -- coalesce: المفتاح الغائب يعطي null، و(not null) كان يُسقط سبب الفشل بصمت.
      v_intended := (not v_within) and coalesce((v_item -> 'intended') = 'true'::jsonb, false);

      v_count := v_count + 1;
      if v_measured = v_expected then v_exact := v_exact + 1; end if;
      if not v_within then v_out := v_out + 1; end if;
      if v_intended then v_intended_count := v_intended_count + 1; end if;
      if not v_within and not v_intended then
        v_reasons := v_reasons || to_jsonb('measure:' || v_key);
      end if;

      v_values := v_values || jsonb_build_object(
        'key', v_key, 'expected', v_expected, 'measured', v_measured,
        'diff', v_measured - v_expected, 'within', v_within, 'intended', v_intended);
      v_checks := v_checks || jsonb_build_object(
        'key', v_key,
        'label_ar', case v_key
          when 'L_front' then 'طول الأمام' when 'ch' then 'الصدر' when 'w' then 'الخصر'
          when 'hi' then 'الأرداف' when 'K' then 'طول الكم' else 'الزند' end,
        'label_en', case v_key
          when 'L_front' then 'Front Length' when 'ch' then 'Chest' when 'w' then 'Waist'
          when 'hi' then 'Hips' when 'K' then 'Sleeve Length' else 'Forearm' end,
        'expected_value', v_expected::text,
        'matched', v_within);
    end loop;

    if v_count = 0 then
      raise exception 'order_measurements_required';
    end if;

    -- (ب) التعديلات السابقة: كل تعديل بند لوحده «تم / لم يتم».
    for v_item in select element from jsonb_array_elements(new.reviewed_alterations) element loop
      if coalesce(v_item ->> 'id', '') = '' or jsonb_typeof(v_item -> 'done') is distinct from 'boolean' then
        raise exception 'alteration_results_required';
      end if;
      v_alterations_total := v_alterations_total + 1;
      if (v_item -> 'done') = 'false'::jsonb then
        v_alterations_not_done := v_alterations_not_done + 1;
        v_reasons := v_reasons || to_jsonb('alteration:' || (v_item ->> 'id'));
      end if;
    end loop;

    -- (ج) النظرة: 3 بنود على الأقل، كل بند نعم/لا.
    if jsonb_typeof(new.checklist_results) is distinct from 'array'
       or jsonb_array_length(new.checklist_results) < 3 then
      raise exception 'checklist_results_required';
    end if;
    for v_item in select element from jsonb_array_elements(new.checklist_results) element loop
      if coalesce(v_item ->> 'key', '') = '' or jsonb_typeof(v_item -> 'ok') is distinct from 'boolean' then
        raise exception 'checklist_results_required';
      end if;
      v_check_total := v_check_total + 1;
      if (v_item -> 'ok') = 'false'::jsonb then
        v_check_failed := v_check_failed + 1;
        v_reasons := v_reasons || to_jsonb('check:' || (v_item ->> 'key'));
      end if;
    end loop;

    -- أي فشل أو رقم «مقصود» يوجب تفسيراً مكتوباً أو صوتياً.
    if (jsonb_array_length(v_reasons) > 0 or v_intended_count > 0)
       and new.discrepancy_text is null
       and jsonb_array_length(new.voice_notes) = 0 then
      raise exception 'design_discrepancy_details_required';
    end if;

    new.measured_values := v_values;
    new.measurement_checks := v_checks;
    new.design_matches := (v_check_failed = 0);
    new.previous_alterations_applied := case
      when v_alterations_total = 0 then null
      else v_alterations_not_done = 0
    end;
    new.fail_reasons := v_reasons;
    new.signals := jsonb_build_object(
      'measured', v_count,
      'exact', v_exact,
      'all_exact', v_count >= 3 and v_exact = v_count,
      'out_of_tolerance', v_out,
      'intended', v_intended_count,
      'tolerance', v_tolerance);
    new.status := case when jsonb_array_length(v_reasons) = 0 then 'passed' else 'failed' end;
  else
    -- =========================== النسخة 1: كما كانت ===========================
    if jsonb_typeof(new.measurement_checks) is distinct from 'array'
      or jsonb_array_length(new.measurement_checks) = 0 then
      raise exception 'measurement_checks_required';
    end if;

    select exists (
      select 1
      from jsonb_array_elements(new.measurement_checks) check_item
      where jsonb_typeof(check_item -> 'matched') is distinct from 'boolean'
        or coalesce(check_item ->> 'key', '') = ''
        or coalesce(check_item ->> 'expected_value', '') = ''
    ) into has_invalid_check;

    if has_invalid_check then
      raise exception 'invalid_measurement_check';
    end if;

    -- سؤال «هل طُبّقت التعديلات السابقة؟» إلزامي متى عُرضت تعديلات في الاختبار.
    if jsonb_array_length(new.reviewed_alterations) > 0
      and new.previous_alterations_applied is null then
      raise exception 'previous_alterations_answer_required';
    end if;

    needs_failure_details := new.design_matches is false
      or new.previous_alterations_applied is false;

    if needs_failure_details
      and new.discrepancy_text is null
      and jsonb_array_length(new.voice_notes) = 0 then
      raise exception 'design_discrepancy_details_required';
    end if;

    new.measured_values := null;
    new.checklist_results := null;
    new.signals := '{}'::jsonb;
    new.fail_reasons := (
      case when new.design_matches is false then '["design"]'::jsonb else '[]'::jsonb end
      || case when new.previous_alterations_applied is false then '["alterations"]'::jsonb else '[]'::jsonb end
    );
    new.status := case
      when new.design_matches and coalesce(new.previous_alterations_applied, true) then 'passed'
      else 'failed'
    end;
  end if;

  new.attempt_number := coalesce((
    select max(attempts.attempt_number)
    from public.order_quality_review_attempts attempts
    where attempts.order_id = new.order_id
      and attempts.stage = new.stage
  ), 0) + 1;
  new.reviewed_by := (select auth.uid());
  new.created_at := now();

  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4) أسئلة الجودة تبقى على صاحب الاختبار الأصلي (من 20261210133219، سطر واحد زائد).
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
      and not a.independent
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
-- 5) الفحص المستقل لا يلمس حالة الطلب (باقي الدالة كما في 20260906120000)
-- -----------------------------------------------------------------------------
create or replace function private.sync_order_quality_review_status()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(new.independent, false) then
    return new;
  end if;

  if new.stage = 'first_proof' then
    update public.orders
    set first_proof_review_status = new.status,
        first_proof_reviewed_at = new.created_at
    where id = new.order_id;
  elsif new.stage = 'second_proof' then
    update public.orders
    set second_proof_review_status = new.status,
        second_proof_reviewed_at = new.created_at
    where id = new.order_id;
  elsif new.stage = 'post_delivery' then
    update public.orders
    set post_delivery_review_status = new.status,
        post_delivery_reviewed_at = new.created_at
    where id = new.order_id;
  else
    update public.orders
    set final_review_status = new.status,
        final_reviewed_at = new.created_at
    where id = new.order_id;
  end if;

  if not found then
    raise exception 'order_review_status_sync_failed';
  end if;

  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6) لوحة المختبِر
--    p_query فارغ ⇒ أقسام يوم p_day (الافتراضي غداً بتوقيت الرياض):
--      البروفا الأولى  = proof_delivery_date في ذلك اليوم، والطلب مفتوح.
--      البروفا الثانية = coalesce(second_proof_date, due_date - 1) في ذلك اليوم، والطلب مفتوح.
--      الفستان النهائي = coalesce(customer_due_date, due_date) في ذلك اليوم، ولم يُسلَّم.
--    (نفس تواريخ quality_waiting_tests.)
--    p_query ⇒ بحث برقم الطلب أو الاسم أو الهاتف (15 طلباً)، وكل مراحل الطلب.
--    لكل صف: الاختبار الأصلي (الحالة، من، متى) وآخر فحص مستقل.
-- -----------------------------------------------------------------------------
create or replace function public.quality_tester_board(p_day date default null, p_query text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Riyadh')::date;
  v_day date := coalesce(p_day, (now() at time zone 'Asia/Riyadh')::date + 1);
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_like text;
  v_digits text;
  result jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if not public.staff_can('quality.tester') then
    raise exception 'quality_tester_not_allowed' using errcode = '42501';
  end if;
  if v_day < v_today - 60 or v_day > v_today + 60 then
    raise exception 'invalid_day' using errcode = '22023';
  end if;
  if v_query is not null and length(v_query) > 60 then
    v_query := left(v_query, 60);
  end if;

  v_like := '%' || replace(replace(replace(coalesce(v_query, ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_digits := regexp_replace(coalesce(v_query, ''), '\D', '', 'g');

  with base as (
    select o.id, o.order_number, nullif(btrim(o.client_name), '') as client_name, o.client_phone,
           o.status, o.worker_id, o.proof_delivery_date,
           coalesce(o.has_second_proof, false) as has_second_proof,
           coalesce(o.second_proof_completed, false) as second_proof_completed,
           coalesce(o.second_proof_date, o.due_date - 1) as second_proof_day,
           coalesce(o.customer_due_date, o.due_date) as delivery_day,
           o.first_proof_review_status, o.second_proof_review_status, o.final_review_status,
           coalesce(o.admin_confirmed, false) as admin_confirmed,
           o.created_at
    from public.orders o
    where o.deleted_at is null
      and not coalesce(o.is_pre_booking, false)
      and o.status <> 'cancelled'
  ),
  found_orders as (
    select b.*
    from base b
    where v_query is not null
      and (
        coalesce(b.order_number, '') ilike v_like
        or coalesce(b.client_name, '') ilike v_like
        or (length(v_digits) >= 4 and regexp_replace(coalesce(b.client_phone, ''), '\D', '', 'g') like '%' || v_digits || '%')
      )
    order by (coalesce(b.order_number, '') = v_query) desc, b.created_at desc
    limit 15
  ),
  picked as (
    select 'first_proof'::text as stage, 1 as sort, b.*, b.proof_delivery_date as due, true as ready,
           b.first_proof_review_status as review_status
    from base b
    where v_query is null and b.proof_delivery_date = v_day and b.status in ('pending', 'in_progress')
    union all
    select 'second_proof', 2, b.*, b.second_proof_day, b.second_proof_completed, b.second_proof_review_status
    from base b
    where v_query is null and b.has_second_proof and b.second_proof_day = v_day
      and b.status in ('pending', 'in_progress')
    union all
    select 'final_dress', 3, b.*, b.delivery_day, b.status in ('completed', 'delivered'), b.final_review_status
    from base b
    where v_query is null and b.delivery_day = v_day and b.status <> 'delivered'
    union all
    select 'first_proof', 1, f.*, f.proof_delivery_date, true, f.first_proof_review_status
    from found_orders f
    union all
    select 'second_proof', 2, f.*, f.second_proof_day, f.second_proof_completed, f.second_proof_review_status
    from found_orders f
    where f.has_second_proof
    union all
    select 'final_dress', 3, f.*, f.delivery_day, f.status in ('completed', 'delivered'), f.final_review_status
    from found_orders f
  )
  select jsonb_build_object(
    'today', v_today,
    'day', v_day,
    'query', v_query,
    'items', coalesce(jsonb_agg(jsonb_build_object(
      'key', p.stage || ':' || p.id,
      'stage', p.stage,
      'order_id', p.id,
      'order_number', p.order_number,
      'client_name', p.client_name,
      'order_status', p.status,
      'due', p.due,
      'ready', p.ready,
      'has_second_proof', p.has_second_proof,
      'admin_confirmed', p.admin_confirmed,
      'tailor', nullif(btrim(tu.full_name), ''),
      'review_status', coalesce(p.review_status, 'pending'),
      'main_by', m.name,
      'main_by_me', m.reviewed_by = (select auth.uid()),
      'main_at', m.created_at,
      'main_attempts', coalesce(m.attempts, 0),
      'check_status', c.status,
      'check_by', c.name,
      'check_at', c.created_at
    ) order by p.sort, p.due nulls last, p.order_number), '[]'::jsonb)
  ) into result
  from picked p
  left join public.workers tw on tw.id = p.worker_id
  left join public.users tu on tu.id = tw.user_id
  left join lateral (
    select a.reviewed_by, a.created_at, nullif(btrim(u.full_name), '') as name,
           (select count(*) from public.order_quality_review_attempts x
             where x.order_id = p.id and x.stage = p.stage and not x.independent) as attempts
    from public.order_quality_review_attempts a
    left join public.users u on u.id = a.reviewed_by
    where a.order_id = p.id and a.stage = p.stage and not a.independent
    order by a.attempt_number desc
    limit 1
  ) m on true
  left join lateral (
    select a.status, a.created_at, nullif(btrim(u.full_name), '') as name
    from public.order_quality_review_attempts a
    left join public.users u on u.id = a.reviewed_by
    where a.order_id = p.id and a.stage = p.stage and a.independent
    order by a.attempt_number desc
    limit 1
  ) c on true;

  return result;
end;
$$;

revoke all on function public.quality_tester_board(date, text) from public, anon;
grant execute on function public.quality_tester_board(date, text) to authenticated;

commit;
