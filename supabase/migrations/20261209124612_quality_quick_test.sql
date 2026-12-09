-- =============================================================================
-- مراقب الجودة — المرحلة 3: الاختبار القصير بالأرقام + قفل البروفا الثانية (9 ديسمبر 2026)
-- الخطة: docs/quality-supervisor/PLAN.md (القسم 3-ج). طلب المالك (9 ديسمبر):
--   «اختبار البروفا الثانية ما يصير إلا لما العامل يضغط انو انتهت البروفا».
--
-- المشكلة: الاختبار الحالي كبسات «مطابق/غير مطابق» على 14 مقاساً، والمقاس لا يُسقط الاختبار أصلاً،
-- فيُمشّى بثوانٍ. وآخر 14 يوماً: 14 اختبار بروفا ثانية حُفظت قبل أن يعلّمها الخياط جاهزة.
--
-- 1) إعدادات جديدة في quality_settings (تتغيّر بلا نشر):
--      quick_test_stages            المراحل التي تستعمل الاختبار القصير (البروفا الثانية والنهائي).
--      quick_test_required          false الآن حتى لا ينكسر الكود المنشور القديم؛ تُقلب true بعد النشر.
--      measure_tolerance_in         هامش السماح بالإنش (المقاسات كلها بالإنش) = 0.5.
--      second_proof_requires_ready  اختبار البروفا الثانية لا يُحفظ قبل أن يعلّمها الخياط جاهزة.
-- 2) أعمدة جديدة على order_quality_review_attempts للاختبار القصير (النسخة 2).
-- 3) trigger التحضير يُستبدل: النسخة 1 كما هي حرفياً، والنسخة 2 يحسب الخادم نتيجتها:
--      • المختبِر يرسل الرقم الذي قاسه فقط؛ الخادم يقرأ مقاس الطلب ويقارن بالهامش.
--      • فاشل إذا: رقم خارج الهامش بلا «مقصود»، أو تعديل سابق «لم يتم»، أو بند نظرة «لا».
--      • «مقصود» أو أي فشل يوجب ملاحظة مكتوبة أو صوتية.
--      • إشارة signals.all_exact: كل الأرقام مطابقة حرفياً لمقاس الطلب (نسخ محتمل).
-- 4) قفل البروفا الثانية داخل نفس الـtrigger (يسري على النسختين، وعلى الكود القديم المنشور):
--      الرسالة تبدأ بالمفتاح ثم نص عربي حتى يقرأها الكود القديم كما هي.
-- 5) quality_test_precheck(): تسألها الواجهة قبل بدء أي اختبار (هل مسموح؟ أي نسخة؟ الهامش؟)
--    وتسجّل في quality_test_blocks كل محاولة اختبار بروفا ثانية قبل تعليم الخياط.
-- 6) quality_monitor_extras(): أرقام الاختبار القصير والمحاولات الممنوعة لصفحة «مراقبة الجودة».
--
-- لا تغيير على الصلاحيات ولا على الكتالوج.
-- الترتيب: تُطبَّق قبل نشر الكود. الكود القديم يبقى يعمل (نسخة 1) إلى أن تُقلب quick_test_required.
-- بعد النشر والتأكد:  update public.quality_settings set value = 'true' where key = 'quick_test_required';
--
-- التراجع: أعد تعريف private.prepare_order_quality_review_attempt من هجرة 20260906120000، ثم:
--   drop function if exists public.quality_monitor_extras(integer);
--   drop function if exists public.quality_test_precheck(uuid, text, uuid, boolean);
--   drop function if exists public.quality_test_config();
--   drop table if exists public.quality_test_blocks;
--   alter table public.order_quality_review_attempts
--     drop column if exists test_version, drop column if exists measured_values,
--     drop column if exists checklist_results, drop column if exists photos,
--     drop column if exists fail_reasons, drop column if exists signals;
--   delete from public.quality_settings where key in
--     ('quick_test_stages','quick_test_required','measure_tolerance_in','second_proof_requires_ready');
-- =============================================================================

begin;
set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1) الإعدادات
-- -----------------------------------------------------------------------------
insert into public.quality_settings (key, value, note) values
  ('quick_test_stages', '["second_proof", "final_dress"]'::jsonb,
   'المراحل التي تستعمل الاختبار القصير بالأرقام (النسخة 2). [] يرجّع الكل للاختبار القديم.'),
  ('quick_test_required', 'false'::jsonb,
   'true = يُرفض حفظ الاختبار القديم في مراحل الاختبار القصير. تُقلب بعد نشر الواجهة الجديدة.'),
  ('measure_tolerance_in', '0.5'::jsonb,
   'هامش السماح بين الرقم المقاس ومقاس الطلب، بالإنش.'),
  ('second_proof_requires_ready', 'true'::jsonb,
   'اختبار البروفا الثانية لا يُحفظ قبل أن يعلّمها الخياط «جاهزة».')
on conflict (key) do nothing;

-- إعدادات الاختبار غير الحساسة: تقرؤها الواجهة والـtrigger (الجدول نفسه مغلق).
create or replace function public.quality_test_config()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'quick_stages', coalesce((
      select s.value from public.quality_settings s
      where s.key = 'quick_test_stages' and jsonb_typeof(s.value) = 'array'), '[]'::jsonb),
    'quick_required', coalesce((
      select s.value = 'true'::jsonb from public.quality_settings s
      where s.key = 'quick_test_required'), false),
    'tolerance', coalesce((
      select (s.value #>> '{}')::numeric from public.quality_settings s
      where s.key = 'measure_tolerance_in' and jsonb_typeof(s.value) = 'number'), 0.5),
    'second_proof_requires_ready', coalesce((
      select s.value <> 'false'::jsonb from public.quality_settings s
      where s.key = 'second_proof_requires_ready'), true)
  );
$$;

revoke all on function public.quality_test_config() from public, anon;
grant execute on function public.quality_test_config() to authenticated;

-- -----------------------------------------------------------------------------
-- 2) أعمدة الاختبار القصير
-- -----------------------------------------------------------------------------
alter table public.order_quality_review_attempts
  add column if not exists test_version smallint not null default 1,
  -- [{key, expected, measured, diff, within, intended}] — يبنيها الخادم من مقاس الطلب
  add column if not exists measured_values jsonb,
  -- [{key, label_ar, label_en, ok}]
  add column if not exists checklist_results jsonb,
  -- مسارات صور الاختبار في Storage خاص (تُستعمل لاحقاً)
  add column if not exists photos jsonb not null default '[]'::jsonb,
  -- أسباب الفشل كما حسبها الخادم: measure:<key> · alteration:<id> · check:<key> · design · alterations
  add column if not exists fail_reasons jsonb not null default '[]'::jsonb,
  -- إشارات للمراقبة يحسبها الخادم: {measured, exact, all_exact, out_of_tolerance, intended, tolerance}
  add column if not exists signals jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'order_quality_review_attempts_test_version_check'
      and conrelid = 'public.order_quality_review_attempts'::regclass
  ) then
    alter table public.order_quality_review_attempts
      add constraint order_quality_review_attempts_test_version_check check (test_version in (1, 2));
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3) محاولات اختبار مُنعت (اليوم: بروفا ثانية قبل أن يعلّمها الخياط جاهزة)
-- -----------------------------------------------------------------------------
create table if not exists public.quality_test_blocks (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  stage text not null check (stage in ('first_proof', 'second_proof', 'final_dress', 'post_delivery')),
  user_id uuid not null references public.users(id) on delete cascade,
  device_id uuid references public.workshop_devices(id) on delete set null,
  reason text not null check (char_length(reason) between 1 and 80),
  created_at timestamptz not null default now()
);

create index if not exists quality_test_blocks_created_idx
  on public.quality_test_blocks (created_at desc);
create index if not exists quality_test_blocks_lookup_idx
  on public.quality_test_blocks (user_id, order_id, stage, created_at desc);

comment on table public.quality_test_blocks is
  'محاولات بدء اختبار منعها النظام (مثل بروفا ثانية قبل أن يعلّمها الخياط جاهزة). تُقرأ من quality_monitor_extras فقط.';

alter table public.quality_test_blocks enable row level security;
revoke all on public.quality_test_blocks from anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4) الفحص قبل بدء الاختبار: تستدعيه الواجهة. يرجع:
--    {allowed, reason?, tailor?, quick, quick_required, tolerance}
--    p_log = false عند مجرد عرض نتيجة سابقة (لا يُسجَّل منع).
-- -----------------------------------------------------------------------------
create or replace function public.quality_test_precheck(
  p_order_id uuid,
  p_stage text,
  p_device_id uuid default null,
  p_log boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  cfg jsonb := public.quality_test_config();
  v_second_proof_completed boolean;
  v_second_proof_status text;
  v_worker_id uuid;
  v_tailor text;
  v_device uuid;
  v_base jsonb;
begin
  if v_user is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if p_stage is null or p_stage not in ('first_proof', 'second_proof', 'final_dress', 'post_delivery') then
    raise exception 'invalid_stage' using errcode = '22023';
  end if;

  select o.second_proof_completed, o.second_proof_review_status, o.worker_id
    into v_second_proof_completed, v_second_proof_status, v_worker_id
  from public.orders o
  where o.id = p_order_id;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  v_base := jsonb_build_object(
    'quick', (cfg -> 'quick_stages') ? p_stage,
    'quick_required', cfg -> 'quick_required',
    'tolerance', cfg -> 'tolerance'
  );

  if not public.staff_can('quality.test_' || p_stage) then
    return v_base || jsonb_build_object('allowed', false, 'reason', 'quality_test_stage_not_allowed');
  end if;

  if p_stage = 'second_proof'
     and coalesce((cfg ->> 'second_proof_requires_ready')::boolean, true)
     and not coalesce(v_second_proof_completed, false)
     and v_second_proof_status is distinct from 'passed' then
    select nullif(btrim(u.full_name), '') into v_tailor
    from public.workers w
    join public.users u on u.id = w.user_id
    where w.id = v_worker_id;

    if coalesce(p_log, true) and not exists (
      select 1 from public.quality_test_blocks b
      where b.user_id = v_user and b.order_id = p_order_id and b.stage = p_stage
        and b.reason = 'second_proof_not_marked_ready'
        and b.created_at > now() - interval '30 minutes'
    ) then
      select d.id into v_device
      from public.workshop_devices d
      where d.id = p_device_id and d.is_active;

      insert into public.quality_test_blocks (order_id, stage, user_id, device_id, reason)
      values (p_order_id, p_stage, v_user, v_device, 'second_proof_not_marked_ready');
    end if;

    return v_base || jsonb_build_object(
      'allowed', false, 'reason', 'second_proof_not_marked_ready', 'tailor', v_tailor);
  end if;

  return v_base || jsonb_build_object('allowed', true);
end;
$$;

revoke all on function public.quality_test_precheck(uuid, text, uuid, boolean) from public, anon;
grant execute on function public.quality_test_precheck(uuid, text, uuid, boolean) to authenticated;

-- -----------------------------------------------------------------------------
-- 5) تحضير المحاولة قبل الحفظ.
--    النسخة 1: السلوك السابق حرفياً (هجرة 20260906120000).
--    النسخة 2: الخادم يحسب النتيجة من مقاس الطلب، لا من المتصفح.
--    للنسختين: قفل البروفا الثانية حتى يعلّمها الخياط جاهزة.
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
  order by attempts.attempt_number desc
  limit 1;

  if latest_status = 'passed' then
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
-- 6) إضافات صفحة «مراقبة الجودة»: الاختبار القصير والمحاولات الممنوعة. للمدير الأكبر فقط.
--    «أرقام منسوخة» = اختبار قصير كل أرقامه (3 فأكثر) مطابقة حرفياً لمقاس الطلب.
-- -----------------------------------------------------------------------------
create or replace function public.quality_monitor_extras(p_days integer default 14)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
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
      where a.created_at >= v_from and a.test_version = 2),
    'all_exact', (
      select count(*) from public.order_quality_review_attempts a
      where a.created_at >= v_from and a.test_version = 2 and (a.signals -> 'all_exact') = 'true'::jsonb),
    'with_intended', (
      select count(*) from public.order_quality_review_attempts a
      where a.created_at >= v_from and a.test_version = 2
        and coalesce((a.signals ->> 'intended')::integer, 0) > 0),
    'blocked', (
      select count(*) from public.quality_test_blocks b where b.created_at >= v_from),
    'attempts', coalesce((
      select jsonb_object_agg(a.id::text, jsonb_build_object(
        'all_exact', (a.signals -> 'all_exact') = 'true'::jsonb,
        'intended', coalesce((a.signals ->> 'intended')::integer, 0),
        'fail_reasons', a.fail_reasons,
        'measured_values', a.measured_values))
      from public.order_quality_review_attempts a
      where a.created_at >= v_from and a.test_version = 2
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
$$;

revoke all on function public.quality_monitor_extras(integer) from public, anon;
grant execute on function public.quality_monitor_extras(integer) to authenticated;

commit;
