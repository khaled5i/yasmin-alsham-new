-- =============================================================================
-- «الاختبار الذكي» (15 ديسمبر 2026)
--
-- طلب المالك: الاختبارات تكون ذكية، الذكاء الاصطناعي يطرحها بقواعد وضوابط.
-- لكل فستان «ورقة اختبار» يكتبها Opus على جسر الكمبيوتر (scripts/ai-bridge/quality-plans.mjs):
-- نقاط القياس الخاصة به، من وين يبدأ القياس، المتوقع ومصدره (الورقة ← التعديلات)، سؤال جاهز
-- إذا طلع الرقم برا المتوقع، وهل «مقصود» مسموح. النجاح يحسبه الخادم هنا بقاعدة ثابتة.
--
-- ما تغيّر:
--   1) جدول quality_test_plans (pending ⇒ ready/failed) + قراءة لمن يرى الطلب.
--   2) quality_request_test_plan(order, stage): يرجع آخر ورقة صالحة أو يطلب ورقة جديدة.
--      الورقة تصير قديمة إذا انسجّل تعديل بعدها.
--   3) order_quality_review_attempts: test_version 3 + test_plan_id.
--   4) prepare_order_quality_review_attempt: فرع النسخة 3 (الباقي حرفياً من 20261214095608).
--   5) إعداد smart_test_enabled (true).
-- بلا جسر أو بلا ورقة ⇒ الاختبار القصير (النسخة 2) كما هو.
--
-- التراجع:
--   أعد تعريف prepare_order_quality_review_attempt من 20261214095608_quality_tester_panel.sql، ثم:
--   update public.quality_settings set value = 'false'::jsonb where key = 'smart_test_enabled';
--   (الأعمدة والجدول تبقى بلا ضرر، أو: alter table … drop column test_plan_id; drop table quality_test_plans;)
-- =============================================================================

begin;

-- 1) الجدول
create table if not exists public.quality_test_plans (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  stage text not null check (stage in ('first_proof', 'second_proof', 'final_dress')),
  status text not null default 'pending' check (status in ('pending', 'ready', 'failed')),
  plan jsonb,
  model text,
  rules_version integer,
  source_at timestamptz,
  requested_by uuid,
  requested_at timestamptz not null default now(),
  ready_at timestamptz,
  ai_attempts integer not null default 0,
  ai_claimed_at timestamptz,
  ai_error text
);

comment on table public.quality_test_plans is
  'ورقة الاختبار الذكية لكل فستان ومرحلة (Opus على الجسر). source_at = آخر تعديل كان مسجّلاً وقت كتابتها.';

create index if not exists quality_test_plans_order_stage_idx
  on public.quality_test_plans (order_id, stage, requested_at desc);
create unique index if not exists quality_test_plans_one_pending_idx
  on public.quality_test_plans (order_id, stage) where status = 'pending';
create index if not exists quality_test_plans_pending_idx
  on public.quality_test_plans (requested_at) where status = 'pending';

alter table public.quality_test_plans enable row level security;

drop policy if exists quality_test_plans_read on public.quality_test_plans;
create policy quality_test_plans_read on public.quality_test_plans
  for select to authenticated
  using (exists (select 1 from public.orders o where o.id = quality_test_plans.order_id));

grant select on public.quality_test_plans to authenticated;

-- 2) الإعداد
insert into public.quality_settings (key, value)
values ('smart_test_enabled', 'true'::jsonb)
on conflict (key) do nothing;

-- 3) المحاولات
alter table public.order_quality_review_attempts
  add column if not exists test_plan_id uuid references public.quality_test_plans(id) on delete set null;

alter table public.order_quality_review_attempts
  drop constraint if exists order_quality_review_attempts_test_version_check;
alter table public.order_quality_review_attempts
  add constraint order_quality_review_attempts_test_version_check check (test_version = any (array[1, 2, 3]));

-- 4) طلب الورقة
create or replace function public.quality_request_test_plan(p_order_id uuid, p_stage text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $f$
declare
  v_latest_alteration timestamptz;
  v_row public.quality_test_plans%rowtype;
begin
  if (select auth.uid()) is null then
    raise exception 'authentication_required';
  end if;
  if p_stage not in ('first_proof', 'second_proof', 'final_dress') then
    return null;
  end if;
  if not (public.staff_can('quality.tester') or public.staff_can('quality.test_' || p_stage)) then
    raise exception 'quality_test_stage_not_allowed';
  end if;
  if coalesce((select s.value = 'true'::jsonb from public.quality_settings s where s.key = 'smart_test_enabled'), false) is not true then
    return null;
  end if;
  if not exists (select 1 from public.orders o where o.id = p_order_id) then
    raise exception 'order_not_found_or_not_accessible';
  end if;

  select max(a.created_at) into v_latest_alteration
  from public.alterations a
  where a.original_order_id = p_order_id;

  -- آخر ورقة جاهزة ما انسجّل بعدها تعديل
  select * into v_row
  from public.quality_test_plans p
  where p.order_id = p_order_id and p.stage = p_stage and p.status = 'ready'
    and (v_latest_alteration is null or p.source_at >= v_latest_alteration)
  order by p.ready_at desc nulls last
  limit 1;
  if found then
    return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'plan', v_row.plan,
      'model', v_row.model, 'rules_version', v_row.rules_version, 'ready_at', v_row.ready_at);
  end if;

  select * into v_row
  from public.quality_test_plans p
  where p.order_id = p_order_id and p.stage = p_stage and p.status = 'pending'
  limit 1;
  if not found then
    -- آخر محاولة فشلت قبل أقل من 10 دقائق ⇒ لا نعيد الطلب فوراً.
    if exists (
      select 1 from public.quality_test_plans p
      where p.order_id = p_order_id and p.stage = p_stage and p.status = 'failed'
        and p.requested_at > now() - interval '10 minutes'
        and coalesce(p.ai_error, '') <> 'superseded'
    ) then
      return jsonb_build_object('status', 'failed');
    end if;
    insert into public.quality_test_plans (order_id, stage, requested_by)
    values (p_order_id, p_stage, (select auth.uid()))
    on conflict do nothing
    returning * into v_row;
    if v_row.id is null then
      select * into v_row from public.quality_test_plans p
      where p.order_id = p_order_id and p.stage = p_stage and p.status = 'pending' limit 1;
    end if;
  end if;
  return jsonb_build_object('id', v_row.id, 'status', 'pending', 'requested_at', v_row.requested_at);
end;
$f$;

revoke all on function public.quality_request_test_plan(uuid, text) from public, anon;
grant execute on function public.quality_request_test_plan(uuid, text) to authenticated;

-- 5) تحضير المحاولة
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
  -- النسخة 3 (الاختبار الذكي)
  v_plan_row record;
  v_plan_item jsonb;
  v_kind text;
  v_min numeric;
  v_max numeric;
  v_allow boolean;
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

  if new.test_version in (2, 3) and not ((cfg -> 'quick_stages') ? new.stage) then
    raise exception 'quick_test_not_enabled_for_stage';
  end if;

  if new.test_version not in (2, 3)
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

  if new.test_version in (2, 3) then
    -- ============== النسخة 2: الاختبار القصير · النسخة 3: الاختبار الذكي ==============
    v_tolerance := coalesce((cfg ->> 'tolerance')::numeric, 0.5);

    if jsonb_typeof(new.measured_values) is distinct from 'array' then
      raise exception 'measured_values_required';
    end if;

    if new.test_version = 3 then
      -- (أ-3) الأرقام حسب ورقة الاختبار الذكية: نقاطها، ومتوقعها (رقم ± الهامش أو مدى)،
      -- وهل يُقبل «مقصود». الموديل كتب الورقة؛ النجاح يُحسب هنا بقاعدة ثابتة.
      select plans.status, plans.plan, plans.order_id, plans.stage
        into v_plan_row
      from public.quality_test_plans plans
      where plans.id = new.test_plan_id;
      if not found or v_plan_row.order_id <> new.order_id or v_plan_row.stage <> new.stage
         or v_plan_row.status <> 'ready' or jsonb_typeof(v_plan_row.plan -> 'items') is distinct from 'array' then
        raise exception 'smart_test_plan_invalid';
      end if;

      for v_plan_item in select element from jsonb_array_elements(v_plan_row.plan -> 'items') element loop
        v_key := v_plan_item ->> 'key';
        v_kind := v_plan_item #>> '{expect,kind}';
        v_expected := case when jsonb_typeof(v_plan_item #> '{expect,value}') = 'number' then (v_plan_item #>> '{expect,value}')::numeric end;
        v_min := case when jsonb_typeof(v_plan_item #> '{expect,min}') = 'number' then (v_plan_item #>> '{expect,min}')::numeric end;
        v_max := case when jsonb_typeof(v_plan_item #> '{expect,max}') = 'number' then (v_plan_item #>> '{expect,max}')::numeric end;
        v_allow := coalesce((v_plan_item -> 'allow_intended') = 'true'::jsonb, false);
        if coalesce(v_key, '') = '' or (v_kind = 'exact' and v_expected is null)
           or (v_kind = 'range' and v_min is null and v_max is null)
           or v_kind not in ('exact', 'range') then
          raise exception 'smart_test_plan_invalid';
        end if;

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

        v_within := case v_kind
          when 'exact' then abs(v_measured - v_expected) <= v_tolerance
          else (v_min is null or v_measured >= v_min) and (v_max is null or v_measured <= v_max)
        end;
        -- «مقصود» لا يُقبل حيث منعته الورقة (فرق عكس اتجاه تعديل مسجّل).
        v_intended := (not v_within) and v_allow and coalesce((v_item -> 'intended') = 'true'::jsonb, false);

        v_count := v_count + 1;
        if v_kind = 'exact' and v_measured = v_expected then v_exact := v_exact + 1; end if;
        if not v_within then v_out := v_out + 1; end if;
        if v_intended then v_intended_count := v_intended_count + 1; end if;
        if not v_within and not v_intended then
          v_reasons := v_reasons || to_jsonb('measure:' || v_key);
        end if;

        v_values := v_values || jsonb_build_object(
          'key', v_key, 'kind', v_kind, 'expected', v_expected, 'min', v_min, 'max', v_max,
          'measured', v_measured,
          'diff', case when v_expected is not null then v_measured - v_expected end,
          'within', v_within, 'intended', v_intended,
          'label_ar', v_plan_item ->> 'label_ar', 'label_en', v_plan_item ->> 'label_en',
          'source_ar', v_plan_item ->> 'source_ar');
        v_checks := v_checks || jsonb_build_object(
          'key', v_key,
          'label_ar', coalesce(nullif(v_plan_item ->> 'label_ar', ''), v_key),
          'label_en', coalesce(nullif(v_plan_item ->> 'label_en', ''), v_key),
          'expected_value', case
            when v_kind = 'exact' then v_expected::text
            when v_min is null then '≤ ' || v_max::text
            when v_max is null then '≥ ' || v_min::text
            else v_min::text || ' – ' || v_max::text
          end,
          'matched', v_within);
      end loop;
    else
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
    end if;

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
      'tolerance', v_tolerance,
      'smart', new.test_version = 3);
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

commit;
