-- «تجاوز» و«ما بينطبق» في الاختبار القصير والذكي (17 ديسمبر 2026، قرار المالك بعد محادثة وليد).
--
-- تجاوز: رقم خارج الهامش والمختبِر قرّر يمرّقه على مسؤوليته (مثلاً وقت التسليم والزبونة راضية).
--   مسموح لأي رقم مختلف (حتى حيث منعت الورقة «مقصود»)، بسبب مكتوب إجباري (3 أحرف على الأقل).
--   لا يُسقط الاختبار، ويُعدّ لحاله في الإشارات وصفحة المراقبة (مو «طلب الزبونة»).
-- ما بينطبق: نقطة ما إلها معنى بهالفستان (مثلاً الإبط مع كتافات). تنختار قبل المقارنة، بسبب إجباري،
--   وما بتنقاس ولا بتنحسب. لازم يضل نص النقاط على الأقل مقاس فعلاً.
-- كل تجاوز و«ما بينطبق» ينكتب سطر بنص الملاحظات مع الاختبار.
--
-- كمان: صفحة المراقبة (quality_monitor_extras) كانت تعدّ النسخة 2 بس؛ صارت تعدّ 2 و3 (الذكي).

create or replace function private.prepare_order_quality_review_attempt()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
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
  -- تجاوز / ما بينطبق
  v_label text;
  v_note text;
  v_override boolean;
  v_override_count integer := 0;
  v_na_count integer := 0;
  v_total integer := 0;
  v_lines text[] := array[]::text[];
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
        v_label := coalesce(nullif(v_plan_item ->> 'label_ar', ''), v_key);
        v_total := v_total + 1;

        v_item := null;
        select element into v_item
        from jsonb_array_elements(new.measured_values) element
        where element ->> 'key' = v_key
        limit 1;
        if v_item is null then
          raise exception 'measured_values_required';
        end if;

        -- «ما بينطبق»: النقطة ما إلها معنى بهالفستان. سبب إجباري، وما بتنقاس ولا بتنحسب.
        if coalesce((v_item -> 'not_applicable') = 'true'::jsonb, false) then
          v_note := btrim(coalesce(v_item ->> 'reason', ''));
          if char_length(v_note) < 3 then
            raise exception 'quality_reason_required';
          end if;
          v_note := left(v_note, 300);
          v_na_count := v_na_count + 1;
          v_lines := v_lines || ('ما بينطبق «' || v_label || '»: ' || v_note);
          v_values := v_values || jsonb_build_object(
            'key', v_key, 'kind', v_kind, 'expected', v_expected, 'min', v_min, 'max', v_max,
            'measured', null, 'diff', null, 'within', false, 'intended', false,
            'override', false, 'not_applicable', true, 'reason', v_note,
            'label_ar', v_plan_item ->> 'label_ar', 'label_en', v_plan_item ->> 'label_en',
            'source_ar', v_plan_item ->> 'source_ar');
          continue;
        end if;

        if jsonb_typeof(v_item -> 'measured') is distinct from 'number' then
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
        -- «تجاوز»: قرار المختبِر على مسؤوليته، بسبب مكتوب. مسموح حتى حيث مُنع «مقصود».
        v_override := (not v_within) and (not v_intended) and coalesce((v_item -> 'override') = 'true'::jsonb, false);
        v_note := null;
        if v_override then
          v_note := btrim(coalesce(v_item ->> 'reason', ''));
          if char_length(v_note) < 3 then
            raise exception 'quality_reason_required';
          end if;
          v_note := left(v_note, 300);
          v_override_count := v_override_count + 1;
          v_lines := v_lines || ('تجاوز «' || v_label || '»: قاس ' || v_measured::text || ' والمتوقع '
            || case
                 when v_kind = 'exact' then v_expected::text
                 when v_min is null then '≤ ' || v_max::text
                 when v_max is null then '≥ ' || v_min::text
                 else v_min::text || ' – ' || v_max::text
               end
            || '. السبب: ' || v_note);
        end if;

        v_count := v_count + 1;
        if v_kind = 'exact' and v_measured = v_expected then v_exact := v_exact + 1; end if;
        if not v_within then v_out := v_out + 1; end if;
        if v_intended then v_intended_count := v_intended_count + 1; end if;
        if not v_within and not v_intended and not v_override then
          v_reasons := v_reasons || to_jsonb('measure:' || v_key);
        end if;

        v_values := v_values || jsonb_build_object(
          'key', v_key, 'kind', v_kind, 'expected', v_expected, 'min', v_min, 'max', v_max,
          'measured', v_measured,
          'diff', case when v_expected is not null then v_measured - v_expected end,
          'within', v_within, 'intended', v_intended,
          'override', v_override, 'not_applicable', false, 'reason', v_note,
          'label_ar', v_plan_item ->> 'label_ar', 'label_en', v_plan_item ->> 'label_en',
          'source_ar', v_plan_item ->> 'source_ar');
        v_checks := v_checks || jsonb_build_object(
          'key', v_key,
          'label_ar', v_label,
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

      v_label := case v_key
        when 'L_front' then 'طول الأمام' when 'ch' then 'الصدر' when 'w' then 'الخصر'
        when 'hi' then 'الأرداف' when 'K' then 'طول الكم' else 'الزند' end;
      v_total := v_total + 1;

      v_item := null;
      select element into v_item
      from jsonb_array_elements(new.measured_values) element
      where element ->> 'key' = v_key
      limit 1;
      if v_item is null then
        raise exception 'measured_values_required';
      end if;

      if coalesce((v_item -> 'not_applicable') = 'true'::jsonb, false) then
        v_note := btrim(coalesce(v_item ->> 'reason', ''));
        if char_length(v_note) < 3 then
          raise exception 'quality_reason_required';
        end if;
        v_note := left(v_note, 300);
        v_na_count := v_na_count + 1;
        v_lines := v_lines || ('ما بينطبق «' || v_label || '»: ' || v_note);
        v_values := v_values || jsonb_build_object(
          'key', v_key, 'expected', v_expected, 'measured', null, 'diff', null,
          'within', false, 'intended', false, 'override', false, 'not_applicable', true, 'reason', v_note);
        continue;
      end if;

      if jsonb_typeof(v_item -> 'measured') is distinct from 'number' then
        raise exception 'measured_values_required';
      end if;
      v_measured := (v_item ->> 'measured')::numeric;
      if v_measured <= 0 or v_measured > 300 then
        raise exception 'measured_values_required';
      end if;

      v_within := abs(v_measured - v_expected) <= v_tolerance;
      -- coalesce: المفتاح الغائب يعطي null، و(not null) كان يُسقط سبب الفشل بصمت.
      v_intended := (not v_within) and coalesce((v_item -> 'intended') = 'true'::jsonb, false);
      v_override := (not v_within) and (not v_intended) and coalesce((v_item -> 'override') = 'true'::jsonb, false);
      v_note := null;
      if v_override then
        v_note := btrim(coalesce(v_item ->> 'reason', ''));
        if char_length(v_note) < 3 then
          raise exception 'quality_reason_required';
        end if;
        v_note := left(v_note, 300);
        v_override_count := v_override_count + 1;
        v_lines := v_lines || ('تجاوز «' || v_label || '»: قاس ' || v_measured::text
          || ' ومقاس الطلب ' || v_expected::text || '. السبب: ' || v_note);
      end if;

      v_count := v_count + 1;
      if v_measured = v_expected then v_exact := v_exact + 1; end if;
      if not v_within then v_out := v_out + 1; end if;
      if v_intended then v_intended_count := v_intended_count + 1; end if;
      if not v_within and not v_intended and not v_override then
        v_reasons := v_reasons || to_jsonb('measure:' || v_key);
      end if;

      v_values := v_values || jsonb_build_object(
        'key', v_key, 'expected', v_expected, 'measured', v_measured,
        'diff', v_measured - v_expected, 'within', v_within, 'intended', v_intended,
        'override', v_override, 'not_applicable', false, 'reason', v_note);
      v_checks := v_checks || jsonb_build_object(
        'key', v_key,
        'label_ar', v_label,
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
    -- «ما بينطبق» مو طريقة لتفضية الاختبار: نص النقاط على الأقل لازم تنقاس فعلاً.
    if v_na_count > 0 and v_count * 2 < v_total then
      raise exception 'too_many_not_applicable';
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

    -- أي فشل أو رقم «مقصود» يوجب تفسيراً مكتوباً أو صوتياً. (التجاوز وما بينطبق سببهم مكتوب مع النقطة.)
    if (jsonb_array_length(v_reasons) > 0 or v_intended_count > 0)
       and new.discrepancy_text is null
       and jsonb_array_length(new.voice_notes) = 0 then
      raise exception 'design_discrepancy_details_required';
    end if;

    if array_length(v_lines, 1) > 0 then
      new.discrepancy_text := concat_ws(E'\n', new.discrepancy_text, array_to_string(v_lines, E'\n'));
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
      'override', v_override_count,
      'not_applicable', v_na_count,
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
$function$;

create or replace function public.quality_monitor_extras(p_days integer default 14)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_days integer := greatest(1, least(coalesce(p_days, 14), 120));
  v_today date := (now() at time zone 'Asia/Riyadh')::date;
  v_from timestamptz;
  result jsonb;
begin
  if not public.staff_can('quality.monitor') then
    raise exception 'quality_monitor_not_allowed' using errcode = '42501';
  end if;

  v_from := ((v_today - (v_days - 1))::timestamp at time zone 'Asia/Riyadh');

  select jsonb_build_object(
    'tolerance', public.quality_test_config() -> 'tolerance',
    'quick_required', public.quality_test_config() -> 'quick_required',
    'quick_attempts', (
      select count(*) from public.order_quality_review_attempts a
      where a.created_at >= v_from and a.test_version in (2, 3)),
    'all_exact', (
      select count(*) from public.order_quality_review_attempts a
      where a.created_at >= v_from and a.test_version in (2, 3) and (a.signals -> 'all_exact') = 'true'::jsonb),
    'with_intended', (
      select count(*) from public.order_quality_review_attempts a
      where a.created_at >= v_from and a.test_version in (2, 3)
        and coalesce((a.signals ->> 'intended')::integer, 0) > 0),
    'with_override', (
      select count(*) from public.order_quality_review_attempts a
      where a.created_at >= v_from and a.test_version in (2, 3)
        and coalesce((a.signals ->> 'override')::integer, 0) > 0),
    'with_not_applicable', (
      select count(*) from public.order_quality_review_attempts a
      where a.created_at >= v_from and a.test_version in (2, 3)
        and coalesce((a.signals ->> 'not_applicable')::integer, 0) > 0),
    'blocked', (
      select count(*) from public.quality_test_blocks b where b.created_at >= v_from),
    'attempts', coalesce((
      select jsonb_object_agg(a.id::text, jsonb_build_object(
        'all_exact', (a.signals -> 'all_exact') = 'true'::jsonb,
        'intended', coalesce((a.signals ->> 'intended')::integer, 0),
        'override', coalesce((a.signals ->> 'override')::integer, 0),
        'not_applicable', coalesce((a.signals ->> 'not_applicable')::integer, 0),
        'smart', a.test_version = 3,
        'fail_reasons', a.fail_reasons,
        'measured_values', a.measured_values))
      from public.order_quality_review_attempts a
      where a.created_at >= v_from and a.test_version in (2, 3)
    ), '{}'::jsonb),
    'blocks', coalesce((
      select jsonb_agg(z.row order by z.created_at desc)
      from (
        select b.created_at, jsonb_build_object(
          'id', b.id, 'order_id', b.order_id, 'order_number', o.order_number, 'client_name', o.client_name,
          'stage', b.stage, 'reason', b.reason,
          'name', coalesce(nullif(btrim(u.full_name), ''), '—'),
          'tailor', (select nullif(btrim(tu.full_name), '') from public.workers tw
                     join public.users tu on tu.id = tw.user_id where tw.id = o.worker_id),
          'created_at', b.created_at,
          'now_ready', coalesce(o.second_proof_completed, false)
        ) as row
        from public.quality_test_blocks b
        join public.orders o on o.id = b.order_id
        left join public.users u on u.id = b.user_id
        where b.created_at >= v_from
        order by b.created_at desc
        limit 40
      ) z
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$function$;
