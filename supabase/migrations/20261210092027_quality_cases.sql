-- =============================================================================
-- مراقب الجودة — المرحلة 5: المساءلة «أسئلة الجودة» (10 ديسمبر 2026)
-- الخطة: docs/quality-supervisor/PLAN.md (القسم 3-هـ). طلب المالك:
--   «رسائل مراقبة من الذكاء الاصطناعي … ونظام المراقبة والأسئلة».
--
-- الفكرة: الاستقبال يسجّل تعديلاً (بروفا ثانية أو بعد التسليم) على فستان آخر اختبار له في المرحلة
-- المقابلة «ناجح» ⇒ يُفتح سؤال في quality_cases باسم من أجرى ذلك الاختبار:
--   تعديل «بروفا ثانية»  ↔ اختبار البروفا الثانية.
--   تعديل «بعد التسليم»  ↔ اختبار الفستان النهائي.
--
-- دورة السؤال (status):
--   triage       ينتظر فرز الذكاء (الجسر على كمبيوتر المالك يقرأ التعديل والاختبار والمقاسات).
--   open         وصل للمختبِر وينتظر جوابه (بطاقة «عندك سؤال» على شاشته).
--   answered     أجاب، وينتظر قرار المالك (الذكاء يترجم الجواب ويقيّمه).
--   needs_owner  يحتاج نظر المالك: الذكاء غير واثق، أو المختبِر ضغط «ليست مسؤوليتي».
--   closed       انتهى: not_tester (ليس من الاختبار) / accepted / rejected / discuss / dismissed.
--
-- يعمل والجسر مطفأ: quality_cases_tick (كل 10 دقائق) يحوّل ما لم يُفرز خلال cases_template_after_hours
-- إلى سؤال بقالب ثابت (النص في الواجهة). القرار النهائي بشري دائماً (المالك).
--
-- التنبيهات لجوال المالك (نوع quality_behavior الموجود): سؤال بلا جواب بعد cases_escalate_after_hours،
-- وملخص يومي واحد «أسئلة تنتظر قرارك».
--
-- مفاتيح (quality_settings):
--   cases_enabled               false عند التطبيق: لا يُفتح أي سؤال حتى تُنشر الواجهة ويُفعَّل.
--   cases_ai_enabled            false = بلا فرز ذكاء، كل سؤال بالقالب الثابت فوراً.
--   cases_from                  لا يُسأل إلا عن اختبار أُجري من هذا التاريخ (قبل 9 ديسمبر الأسماء غير موثوقة).
--   cases_template_after_hours  مهلة الفرز قبل القالب الثابت (6).
--   cases_escalate_after_hours  مهلة الجواب قبل تنبيه المالك (24).
--   cases_intro_enabled         رسالة التعريف تظهر للمختبِر مرة واحدة.
--
-- الأمان: الجدولان RLS بلا سياسات (لا قراءة ولا كتابة من المتصفح). المختبِر يقرأ أسئلته هو فقط ويجيب
-- عبر RPC؛ نظرة المالك وقراره عبر RPC بصلاحية quality.monitor؛ الجسر يكتب بمفتاح الخدمة.
-- trigger التعديلات يبتلع أي خطأ: حفظ التعديل لا يتعطل أبداً بسبب الأسئلة.
--
-- التراجع:
--   select cron.unschedule('quality-cases-tick');
--   drop trigger if exists trigger_quality_case_on_alteration on public.alterations;
--   drop function if exists public.quality_alert_candidates();
--   alter function public.quality_alert_candidates_base() rename to quality_alert_candidates;
--   drop function if exists public.quality_case_alert_candidates();
--   drop function if exists public.quality_case_decide(uuid, text, text);
--   drop function if exists public.quality_cases_overview(integer);
--   drop function if exists public.quality_intro_ack();
--   drop function if exists public.quality_case_answer(uuid, text, boolean);
--   drop function if exists public.quality_my_cases();
--   drop function if exists public.quality_cases_tick();
--   drop function if exists public.quality_cases_on_alteration();
--   drop function if exists public.quality_alteration_text(uuid);
--   drop table if exists public.quality_notice_acks;
--   drop table if exists public.quality_cases;
--   delete from public.quality_settings where key like 'cases\_%';
-- =============================================================================

begin;
set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1) الإعدادات
-- -----------------------------------------------------------------------------
insert into public.quality_settings (key, value, note) values
  ('cases_enabled', 'false'::jsonb,
   'true = تعديل بعد اختبار ناجح يفتح سؤالاً للمختبِر. يُفعَّل بعد نشر الواجهة.'),
  ('cases_ai_enabled', 'true'::jsonb,
   'false = بلا فرز ذكاء: كل سؤال يخرج بالقالب الثابت فوراً.'),
  ('cases_from', '"2026-12-09"'::jsonb,
   'لا يُسأل إلا عن اختبار أُجري من هذا التاريخ (قبله كل الاختبارات مسجّلة بحساب واحد).'),
  ('cases_template_after_hours', '6'::jsonb,
   'ساعات انتظار فرز الذكاء قبل أن يخرج السؤال بالقالب الثابت.'),
  ('cases_escalate_after_hours', '24'::jsonb,
   'ساعات بلا جواب قبل تنبيه المالك على جواله.'),
  ('cases_intro_enabled', 'true'::jsonb,
   'true = رسالة التعريف بنظام الأسئلة تظهر للمختبِر مرة واحدة.')
on conflict (key) do nothing;

-- -----------------------------------------------------------------------------
-- 2) الجداول
-- -----------------------------------------------------------------------------
create table if not exists public.quality_cases (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  order_id uuid not null references public.orders(id) on delete cascade,
  alteration_id uuid not null unique references public.alterations(id) on delete cascade,
  -- مرحلة الاختبار المسؤول عنه
  stage text not null check (stage in ('second_proof', 'final_dress')),
  attempt_id uuid references public.order_quality_review_attempts(id) on delete set null,
  tester_id uuid references public.users(id) on delete set null,
  tested_at timestamptz,
  status text not null default 'triage'
    check (status in ('triage', 'open', 'answered', 'needs_owner', 'closed')),
  closed_reason text check (closed_reason in ('not_tester', 'accepted', 'rejected', 'discuss', 'dismissed')),
  -- الفرز: مخرج الذكاء كما تحقق منه الجسر (lines, responsible, confidence, summary_ar, model, version)
  triage jsonb,
  triage_source text check (triage_source in ('ai', 'template', 'owner')),
  triaged_at timestamptz,
  responsible text,
  confidence numeric(3, 2),
  -- نص السؤال من الذكاء. فارغ = الواجهة تعرض القالب الثابت.
  question_ar text,
  question_en text,
  question_hi text,
  opened_at timestamptz,
  -- جواب المختبِر
  answer_text text,
  answer_kind text check (answer_kind in ('answer', 'not_mine')),
  answered_at timestamptz,
  -- تقييم الذكاء للجواب (answer_ar, kind, consistent, why_ar, cause_ar, model, version)
  evaluation jsonb,
  evaluated_at timestamptz,
  -- قرار المالك
  owner_decision text check (owner_decision in ('accepted', 'rejected', 'discuss', 'ask', 'dismiss')),
  owner_note text,
  decided_at timestamptz,
  decided_by uuid references public.users(id) on delete set null,
  -- طابور الجسر
  ai_claimed_at timestamptz,
  ai_attempts smallint not null default 0,
  ai_error text
);

create index if not exists quality_cases_tester_open_idx on public.quality_cases (tester_id) where status = 'open';
create index if not exists quality_cases_status_idx on public.quality_cases (status, created_at);
create index if not exists quality_cases_order_idx on public.quality_cases (order_id);

alter table public.quality_cases enable row level security;
revoke all on table public.quality_cases from anon, authenticated;

-- من رأى أي رسالة تعريف (مرة واحدة لكل شخص ورسالة)
create table if not exists public.quality_notice_acks (
  user_id uuid not null references public.users(id) on delete cascade,
  notice text not null,
  seen_at timestamptz not null default now(),
  primary key (user_id, notice)
);

alter table public.quality_notice_acks enable row level security;
revoke all on table public.quality_notice_acks from anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3) نص التعديل كما كتبه الاستقبال (الملاحظات + تفريغ التسجيلات)
-- -----------------------------------------------------------------------------
create or replace function public.quality_alteration_text(p_alteration_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select nullif(btrim(concat_ws(E'\n',
    nullif(btrim(a.notes), ''),
    nullif(btrim(a.description), ''),
    (
      select string_agg(nullif(btrim(e.item ->> 'transcription'), ''), E'\n')
      from jsonb_array_elements(
        case when jsonb_typeof(a.voice_transcriptions) = 'array' then a.voice_transcriptions else '[]'::jsonb end
      ) as e(item)
    )
  )), '')
  from public.alterations a
  where a.id = p_alteration_id;
$$;

revoke all on function public.quality_alteration_text(uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4) فتح السؤال: تعديل جديد على فستان آخر اختبار له في المرحلة المقابلة «ناجح»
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
       or coalesce(new.alteration_type, '') not in ('second_proof', 'after_delivery')
       or coalesce(new.status, '') = 'cancelled' then
      return new;
    end if;

    v_stage := case new.alteration_type when 'second_proof' then 'second_proof' else 'final_dress' end;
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

drop trigger if exists trigger_quality_case_on_alteration on public.alterations;
create trigger trigger_quality_case_on_alteration
  after insert on public.alterations
  for each row execute function public.quality_cases_on_alteration();

-- -----------------------------------------------------------------------------
-- 5) الجسر مطفأ أو تأخر: السؤال يخرج بالقالب الثابت (pg_cron كل 10 دقائق)
-- -----------------------------------------------------------------------------
create or replace function public.quality_cases_tick()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ai boolean := coalesce((select s.value <> 'false'::jsonb from public.quality_settings s where s.key = 'cases_ai_enabled'), true);
  v_hours numeric := coalesce((select (s.value #>> '{}')::numeric from public.quality_settings s where s.key = 'cases_template_after_hours'), 6);
  v_count integer;
begin
  if coalesce((select s.value = 'true'::jsonb from public.quality_settings s where s.key = 'cases_enabled'), false) is not true then
    return 0;
  end if;

  update public.quality_cases c
  set status = 'open', triage_source = 'template', opened_at = now(), updated_at = now()
  where c.status = 'triage'
    and (not v_ai or c.created_at < now() - make_interval(secs => (v_hours * 3600)::double precision));

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.quality_cases_tick() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6) المختبِر: أسئلته المفتوحة، الجواب، ورسالة التعريف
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
      and (public.staff_can('quality.test_second_proof') or public.staff_can('quality.test_final_dress'))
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

create or replace function public.quality_case_answer(p_case_id uuid, p_answer text, p_not_mine boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_text text := btrim(coalesce(p_answer, ''));
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if char_length(v_text) < 5 then
    raise exception 'answer_too_short';
  end if;

  update public.quality_cases c
  set answer_text = left(v_text, 2000),
      answer_kind = case when p_not_mine then 'not_mine' else 'answer' end,
      answered_at = now(),
      status = case when p_not_mine then 'needs_owner' else 'answered' end,
      evaluation = null, evaluated_at = null,
      ai_claimed_at = null, ai_attempts = 0, ai_error = null,
      updated_at = now()
  where c.id = p_case_id and c.tester_id = v_uid and c.status = 'open'
  returning c.id into v_id;

  if v_id is null then
    raise exception 'case_not_open';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.quality_case_answer(uuid, text, boolean) from public, anon;
grant execute on function public.quality_case_answer(uuid, text, boolean) to authenticated;

create or replace function public.quality_intro_ack()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  insert into public.quality_notice_acks (user_id, notice)
  values ((select auth.uid()), 'cases_intro')
  on conflict do nothing;
end;
$$;

revoke all on function public.quality_intro_ack() from public, anon;
grant execute on function public.quality_intro_ack() to authenticated;

-- -----------------------------------------------------------------------------
-- 7) المالك: نظرة على الأسئلة، والقرار
-- -----------------------------------------------------------------------------
create or replace function public.quality_cases_overview(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_days integer := least(greatest(coalesce(p_days, 30), 1), 365);
  v_since timestamptz := now() - make_interval(days => v_days);
  v_escalate numeric := coalesce((select (s.value #>> '{}')::numeric from public.quality_settings s where s.key = 'cases_escalate_after_hours'), 24);
  result jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if not public.staff_can('quality.monitor') then
    raise exception 'quality_monitor_not_allowed' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'enabled', coalesce((select s.value = 'true'::jsonb from public.quality_settings s where s.key = 'cases_enabled'), false),
    'ai_enabled', coalesce((select s.value <> 'false'::jsonb from public.quality_settings s where s.key = 'cases_ai_enabled'), true),
    'counts', (
      select jsonb_build_object(
        'total', count(*),
        'triage', count(*) filter (where c.status = 'triage'),
        'open', count(*) filter (where c.status = 'open'),
        'late', count(*) filter (where c.status = 'open'
          and c.opened_at < now() - make_interval(secs => (v_escalate * 3600)::double precision)),
        'answered', count(*) filter (where c.status = 'answered'),
        'needs_owner', count(*) filter (where c.status = 'needs_owner'),
        'not_tester', count(*) filter (where c.status = 'closed' and c.closed_reason = 'not_tester'),
        'accepted', count(*) filter (where c.status = 'closed' and c.closed_reason = 'accepted'),
        'rejected', count(*) filter (where c.status = 'closed' and c.closed_reason = 'rejected'),
        'discuss', count(*) filter (where c.status = 'closed' and c.closed_reason = 'discuss'),
        'dismissed', count(*) filter (where c.status = 'closed' and c.closed_reason = 'dismissed')
      )
      from public.quality_cases c
      where c.created_at >= v_since
    ),
    'avg_answer_hours', (
      select round((avg(extract(epoch from (c.answered_at - c.opened_at))) / 3600)::numeric, 1)
      from public.quality_cases c
      where c.created_at >= v_since and c.answered_at is not null and c.opened_at is not null
    ),
    'items', coalesce((
      select jsonb_agg(x.item order by x.rank, x.created_at desc)
      from (
        select c.created_at,
          case c.status when 'needs_owner' then 0 when 'answered' then 1 when 'open' then 2 when 'triage' then 3 else 4 end as rank,
          jsonb_build_object(
            'id', c.id,
            'status', c.status,
            'closed_reason', c.closed_reason,
            'created_at', c.created_at,
            'order_id', c.order_id,
            'order_number', o.order_number,
            'client_name', nullif(btrim(o.client_name), ''),
            'stage', c.stage,
            'tester', nullif(btrim(u.full_name), ''),
            'tested_at', c.tested_at,
            'alteration_number', al.alteration_number,
            'alteration_type', al.alteration_type,
            'alteration_at', al.created_at,
            'alteration_text', public.quality_alteration_text(c.alteration_id),
            'error_type', al.error_type,
            'taken_by', nullif(btrim(al.taken_by), ''),
            'triage_source', c.triage_source,
            'responsible', c.responsible,
            'confidence', c.confidence,
            'triage', c.triage,
            'question_ar', c.question_ar,
            'opened_at', c.opened_at,
            'answer_text', c.answer_text,
            'answer_kind', c.answer_kind,
            'answered_at', c.answered_at,
            'evaluation', c.evaluation,
            'owner_decision', c.owner_decision,
            'owner_note', c.owner_note,
            'decided_at', c.decided_at,
            'ai_error', c.ai_error
          ) as item
        from public.quality_cases c
        join public.orders o on o.id = c.order_id
        join public.alterations al on al.id = c.alteration_id
        left join public.users u on u.id = c.tester_id
        where c.created_at >= v_since
        order by 2, c.created_at desc
        limit 150
      ) x
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

revoke all on function public.quality_cases_overview(integer) from public, anon;
grant execute on function public.quality_cases_overview(integer) to authenticated;

-- القرار: accepted / rejected / discuss على جواب موجود؛ ask = أرسل السؤال للمختبِر؛ dismiss = أغلق بلا سؤال.
create or replace function public.quality_case_decide(p_case_id uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 1000), '');
  v_case public.quality_cases%rowtype;
begin
  if v_uid is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if not public.staff_can('quality.monitor') then
    raise exception 'quality_monitor_not_allowed' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('accepted', 'rejected', 'discuss', 'ask', 'dismiss') then
    raise exception 'invalid_decision';
  end if;

  select * into v_case from public.quality_cases c where c.id = p_case_id for update;
  if not found then
    raise exception 'case_not_found';
  end if;

  if p_decision = 'ask' then
    -- لم يُسأل المختبِر بعد (الذكاء غير واثق، أو أغلقها «ليس من الاختبار» والمالك يرى غير ذلك)
    if v_case.answer_text is not null or v_case.status = 'open' or v_case.tester_id is null then
      raise exception 'case_not_askable';
    end if;
    update public.quality_cases c
    set status = 'open', closed_reason = null, opened_at = now(),
        triage_source = coalesce(c.triage_source, 'owner'),
        owner_decision = 'ask', owner_note = coalesce(v_note, c.owner_note),
        decided_at = now(), decided_by = v_uid, updated_at = now()
    where c.id = p_case_id;
  elsif p_decision = 'dismiss' then
    update public.quality_cases c
    set status = 'closed', closed_reason = 'dismissed',
        owner_decision = 'dismiss', owner_note = coalesce(v_note, c.owner_note),
        decided_at = now(), decided_by = v_uid, updated_at = now()
    where c.id = p_case_id;
  else
    if v_case.answer_text is null then
      raise exception 'case_not_answered';
    end if;
    update public.quality_cases c
    set status = 'closed', closed_reason = p_decision,
        owner_decision = p_decision, owner_note = coalesce(v_note, c.owner_note),
        decided_at = now(), decided_by = v_uid, updated_at = now()
    where c.id = p_case_id;
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.quality_case_decide(uuid, text, text) from public, anon;
grant execute on function public.quality_case_decide(uuid, text, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 8) تنبيهات المالك: سؤال بلا جواب، وأسئلة تنتظر قراره
--    quality_alert_candidates القديمة تصير quality_alert_candidates_base، والجديدة = هي + تنبيهات الأسئلة.
--    (من ينادونها بالاسم — quality_alert_candidates_safe و quality_alerts — يأخذون الجديدة بلا تعديل.)
-- -----------------------------------------------------------------------------
create or replace function public.quality_case_alert_candidates()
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
      ((now() at time zone 'Asia/Riyadh')::date::timestamp at time zone 'Asia/Riyadh') as day_start,
      coalesce((select (s.value #>> '{}')::numeric from public.quality_settings s where s.key = 'cases_escalate_after_hours'), 24) as hours,
      coalesce((select s.value = 'true'::jsonb from public.quality_settings s where s.key = 'cases_enabled'), false)
        and coalesce((select s.value <> 'false'::jsonb from public.quality_settings s where s.key = 'alerts_enabled'), true)
        and coalesce((select s.value <> 'false'::jsonb from public.quality_settings s where s.key = 'alerts_owner_enabled'), true)
        as enabled
  ),
  waiting as (
    select count(*) as total from public.quality_cases c cross join cfg
    where cfg.enabled and c.status in ('answered', 'needs_owner')
  )

  select 'q:case_late:' || c.id || ':' || cfg.today,
         'quality_behavior',
         coalesce(nullif(btrim(u.full_name), ''), 'المختبِر') || ' ما جاوب على سؤال الجودة · الطلب ' || coalesce(o.order_number, '—'),
         'وصله السؤال ' || public.quality_ago_ar((cfg.today - (c.opened_at at time zone 'Asia/Riyadh')::date)::integer)
           || coalesce(' · ' || nullif(btrim(o.client_name), ''), ''),
         c.opened_at, null::text, nullif(btrim(o.client_name), ''), c.order_id, o.order_number
  from public.quality_cases c
  cross join cfg
  join public.orders o on o.id = c.order_id
  left join public.users u on u.id = c.tester_id
  where cfg.enabled
    and c.status = 'open'
    and c.opened_at < now() - make_interval(secs => (cfg.hours * 3600)::double precision)

  union all
  select 'q:case_wait:' || cfg.today,
         'quality_behavior',
         'أسئلة جودة تنتظر قرارك: ' || w.total,
         'الأجوبة وتقييمها في صفحة «مراقبة الجودة»، قسم الأسئلة.',
         cfg.day_start, null::text, null::text, null::uuid, null::text
  from cfg cross join waiting w
  where w.total > 0;
$$;

revoke all on function public.quality_case_alert_candidates() from public, anon, authenticated;

do $rename$
begin
  if to_regprocedure('public.quality_alert_candidates_base()') is null then
    alter function public.quality_alert_candidates() rename to quality_alert_candidates_base;
  end if;
end
$rename$;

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
  select b.alert_key, b.alert_type, b.title, b.body, b.since, b.phone, b.customer_name, b.order_id, b.order_number
  from public.quality_alert_candidates_base() b
  union all
  select k.alert_key, k.alert_type, k.title, k.body, k.since, k.phone, k.customer_name, k.order_id, k.order_number
  from public.quality_case_alert_candidates() k;
$$;

revoke all on function public.quality_alert_candidates() from public, anon, authenticated;
revoke all on function public.quality_alert_candidates_base() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 9) المؤقّت: القالب الثابت لما لم يُفرز
-- -----------------------------------------------------------------------------
do $cron$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'quality-cases-tick';
  perform cron.schedule('quality-cases-tick', '*/10 * * * *', 'select public.quality_cases_tick()');
end
$cron$;

commit;
