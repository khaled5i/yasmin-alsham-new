-- =============================================================================
-- مراقب الجودة — المرحلة 2: قياس الاختبار + أرقام صفحة «مراقبة الجودة» (8 ديسمبر 2026)
-- الخطة: docs/quality-supervisor/PLAN.md (القسم 3-ب و3-ز).
--
-- المشكلة: الاختبار يسجّل وقت الحفظ فقط. لا نعرف متى فُتح، كم أخذ، هل تُرك بلا حفظ،
-- ولا هل عُملت الاختبارات دفعة واحدة. بلا هذا لا يمكن التفريق بين فحص فستان و«تمشية».
--
-- 1) quality_settings        مفاتيح تشغيل نظام مراقبة الجودة (تُطفأ بلا نشر جديد).
-- 2) quality_test_sessions   صف لكل فتح اختبار: من، أي جهاز، متى فُتح، متى حُفظ أو تُرك،
--                            وخطه الزمني (وقت كل خطوة، أول إدخال في كل بند، عدد مرات تغييره).
--                            وقت الفتح والحفظ من ساعة القاعدة لا من المتصفح.
-- 3) quality_test_session_open / quality_test_session_update   يستدعيهما المتصفح.
-- 4) trigger على order_quality_review_attempts يُقفل الجلسة المفتوحة عند حفظ الاختبار ويربطها به
--    (في القاعدة، فلا يتخطاه المتصفح). فشله لا يمنع حفظ الاختبار.
-- 5) صلاحية quality.monitor (للمدير الأكبر فقط) + quality_monitor_overview(): كل أرقام
--    صفحة /dashboard/quality-monitor من استعلام ثابت واحد (لا ذكاء اصطناعي).
--
-- لا يتغيّر شيء في الاختبار نفسه ولا في نتيجته: هذه المرحلة تقيس فقط.
--
-- الوصول: RLS مفعّل بلا سياسات على الجدولين؛ القراءة والكتابة عبر الدوال فقط.
--
-- مرآة الكتالوج: src/lib/staff-permissions.ts — الفحص: node scripts/check-staff-permissions-sync.cjs
-- الترتيب: تُطبَّق قبل نشر الكود (الكود يتحمّل غيابها: الاختبار يعمل والقياس يُتخطّى بصمت).
--
-- التراجع:
--   drop trigger if exists close_quality_test_session on public.order_quality_review_attempts;
--   drop function if exists private.close_quality_test_session();
--   drop function if exists public.quality_monitor_overview(integer);
--   drop function if exists public.quality_test_session_update(uuid, jsonb, boolean);
--   drop function if exists public.quality_test_session_open(uuid, text, uuid, text, integer);
--   drop table if exists public.quality_test_sessions;
--   drop table if exists public.quality_settings;
--   delete from public.staff_permission_catalog where key = 'quality.monitor';
-- =============================================================================

begin;
set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1) الكتالوج: صفحة المراقبة للمدير الأكبر فقط
-- -----------------------------------------------------------------------------
insert into public.staff_permission_catalog (key, owner_only, default_worker_types) values
  ('quality.monitor', true, '{}')
on conflict (key) do update
  set owner_only = excluded.owner_only,
      default_worker_types = excluded.default_worker_types;

-- -----------------------------------------------------------------------------
-- 2) مفاتيح التشغيل
-- -----------------------------------------------------------------------------
create table if not exists public.quality_settings (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{1,60}$'),
  value jsonb not null,
  note text,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.users(id) on delete set null
);

comment on table public.quality_settings is
  'مفاتيح تشغيل وحدود نظام مراقبة الجودة. للخادم والدوال فقط (لا تُقرأ من المتصفح مباشرة).';

insert into public.quality_settings (key, value, note) values
  ('sessions_enabled', 'true'::jsonb, 'قياس كل فتح اختبار (المدة والخط الزمني). false يوقف التسجيل بلا نشر.')
on conflict (key) do nothing;

alter table public.quality_settings enable row level security;
revoke all on public.quality_settings from anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3) جلسات الاختبار
-- -----------------------------------------------------------------------------
create table if not exists public.quality_test_sessions (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  stage text not null check (stage in ('first_proof', 'second_proof', 'final_dress', 'post_delivery')),
  user_id uuid not null references public.users(id) on delete cascade,
  -- تابلت الورشة المشترك إن فُتح الاختبار منه (null = جوال أو جهاز غير مسجَّل)
  device_id uuid references public.workshop_devices(id) on delete set null,
  test_version smallint not null default 1,
  opened_at timestamptz not null default now(),
  last_event_at timestamptz,
  closed_at timestamptz,
  outcome text not null default 'open' check (outcome in ('open', 'saved', 'abandoned')),
  attempt_id uuid references public.order_quality_review_attempts(id) on delete set null,
  -- من ساعة القاعدة: closed_at − opened_at
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  -- من المتصفح (للاستئناس فقط): الوقت والصفحة ظاهرة، وعدد مرات الخروج منها
  active_ms integer check (active_ms is null or active_ms >= 0),
  hidden_count integer not null default 0 check (hidden_count >= 0),
  -- [{k: اسم الخطوة, in: ms من الفتح, out: ms}]
  steps jsonb not null default '[]'::jsonb check (jsonb_typeof(steps) = 'array'),
  -- {مفتاح البند: {first: ms أول إدخال, n: عدد مرات التغيير}}
  fields jsonb not null default '{}'::jsonb check (jsonb_typeof(fields) = 'object'),
  user_agent text check (user_agent is null or char_length(user_agent) <= 300)
);

create unique index if not exists quality_test_sessions_attempt_idx
  on public.quality_test_sessions (attempt_id) where attempt_id is not null;
create index if not exists quality_test_sessions_user_idx
  on public.quality_test_sessions (user_id, opened_at desc);
create index if not exists quality_test_sessions_order_idx
  on public.quality_test_sessions (order_id, stage, opened_at desc);
create index if not exists quality_test_sessions_opened_idx
  on public.quality_test_sessions (opened_at desc);

comment on table public.quality_test_sessions is
  'صف لكل فتح اختبار جودة: من فتحه ومتى، كم أخذ، حُفظ أم تُرك، وخطه الزمني. يُقرأ من quality_monitor_overview فقط.';

alter table public.quality_test_sessions enable row level security;
revoke all on public.quality_test_sessions from anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4) فتح جلسة: يستدعيها المتصفح عند بدء الاختبار. ترجع null إن كان القياس مطفأ
--    أو المستخدم ليس صاحب المرحلة (يعرض النتيجة فقط).
-- -----------------------------------------------------------------------------
create or replace function public.quality_test_session_open(
  p_order_id uuid,
  p_stage text,
  p_device_id uuid default null,
  p_user_agent text default null,
  p_test_version integer default 1
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_device uuid;
  v_id uuid;
begin
  if v_user is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if p_stage is null or p_stage not in ('first_proof', 'second_proof', 'final_dress', 'post_delivery') then
    raise exception 'invalid_stage' using errcode = '22023';
  end if;

  if coalesce((select s.value = 'false'::jsonb from public.quality_settings s where s.key = 'sessions_enabled'), false) then
    return null;
  end if;
  if not public.staff_can('quality.test_' || p_stage) then
    return null;
  end if;
  if not exists (select 1 from public.orders o where o.id = p_order_id) then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  -- جلسة سابقة لنفس الشخص بقيت مفتوحة (أغلق التبويب، بدّل الاسم…) ⇒ متروكة عند آخر حركة لها
  update public.quality_test_sessions s
     set outcome = 'abandoned',
         closed_at = coalesce(s.last_event_at, s.opened_at),
         duration_ms = least(2147483647, greatest(0,
           extract(epoch from (coalesce(s.last_event_at, s.opened_at) - s.opened_at)) * 1000))::integer
   where s.user_id = v_user and s.outcome = 'open';

  select d.id into v_device
  from public.workshop_devices d
  where d.id = p_device_id and d.is_active;

  insert into public.quality_test_sessions (order_id, stage, user_id, device_id, test_version, user_agent)
  values (p_order_id, p_stage, v_user, v_device,
          greatest(1, least(coalesce(p_test_version, 1), 99))::smallint,
          nullif(left(btrim(coalesce(p_user_agent, '')), 300), ''))
  returning id into v_id;

  return v_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- تحديث الخط الزمني للجلسة المفتوحة، أو إغلاقها «متروكة» (p_abandon).
-- الجلسة المحفوظة أو المتروكة لا تتغيّر بعدها.
-- -----------------------------------------------------------------------------
create or replace function public.quality_test_session_update(
  p_session_id uuid,
  p_timeline jsonb,
  p_abandon boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_timeline jsonb := coalesce(p_timeline, '{}'::jsonb);
begin
  if v_user is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if jsonb_typeof(v_timeline) <> 'object' or octet_length(v_timeline::text) > 20000 then
    raise exception 'invalid_timeline' using errcode = '22023';
  end if;

  update public.quality_test_sessions s
     set steps = case when jsonb_typeof(v_timeline -> 'steps') = 'array' then v_timeline -> 'steps' else s.steps end,
         fields = case when jsonb_typeof(v_timeline -> 'fields') = 'object' then v_timeline -> 'fields' else s.fields end,
         active_ms = case when jsonb_typeof(v_timeline -> 'active_ms') = 'number'
           then least(86400000, greatest(0, (v_timeline ->> 'active_ms')::numeric))::integer else s.active_ms end,
         hidden_count = case when jsonb_typeof(v_timeline -> 'hidden_count') = 'number'
           then least(10000, greatest(0, (v_timeline ->> 'hidden_count')::numeric))::integer else s.hidden_count end,
         last_event_at = now(),
         outcome = case when coalesce(p_abandon, false) then 'abandoned' else s.outcome end,
         closed_at = case when coalesce(p_abandon, false) then now() else s.closed_at end,
         duration_ms = case when coalesce(p_abandon, false)
           then least(2147483647, greatest(0, extract(epoch from (now() - s.opened_at)) * 1000))::integer
           else s.duration_ms end
   where s.id = p_session_id and s.user_id = v_user and s.outcome = 'open';
end;
$$;

revoke all on function public.quality_test_session_open(uuid, text, uuid, text, integer) from public, anon;
revoke all on function public.quality_test_session_update(uuid, jsonb, boolean) from public, anon;
grant execute on function public.quality_test_session_open(uuid, text, uuid, text, integer) to authenticated;
grant execute on function public.quality_test_session_update(uuid, jsonb, boolean) to authenticated;

-- -----------------------------------------------------------------------------
-- 5) حفظ اختبار ⇒ إقفال جلسته المفتوحة وربطها به (ساعة القاعدة)
-- -----------------------------------------------------------------------------
create or replace function private.close_quality_test_session()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    update public.quality_test_sessions s
       set outcome = 'saved',
           attempt_id = new.id,
           closed_at = new.created_at,
           duration_ms = least(2147483647, greatest(0,
             extract(epoch from (new.created_at - s.opened_at)) * 1000))::integer
     where s.id = (
       select x.id
       from public.quality_test_sessions x
       where x.order_id = new.order_id
         and x.stage = new.stage
         and x.user_id = new.reviewed_by
         and x.outcome = 'open'
         and x.opened_at > new.created_at - interval '12 hours'
       order by x.opened_at desc
       limit 1
     );
  exception when others then
    -- القياس لا يمنع حفظ اختبار أبداً
    raise warning 'close_quality_test_session failed: %', sqlerrm;
  end;
  return new;
end;
$$;

revoke all on function private.close_quality_test_session() from public, anon, authenticated;

drop trigger if exists close_quality_test_session on public.order_quality_review_attempts;
create trigger close_quality_test_session
  after insert on public.order_quality_review_attempts
  for each row execute function private.close_quality_test_session();

-- -----------------------------------------------------------------------------
-- 6) أرقام صفحة «مراقبة الجودة» — استعلام ثابت واحد، للمدير الأكبر فقط.
--
-- التعريفات (حتى يطابقها أي استعلام يدوي):
--   • «وصل للمرحلة» في نافذة أيام:
--       البروفا الأولى:   proof_delivery_date داخل النافذة.
--       البروفا الثانية:  has_second_proof وموعدها (second_proof_date وإلا due_date − 1) داخل النافذة.
--       الفستان النهائي:  يوم إنهاء الخياط (worker_completed_at وإلا admin_completed_at، بتوقيت الرياض) داخل النافذة.
--     بلا الطلبات المحذوفة والملغاة والحجوزات المسبقة. «مُختبَر» = حالة مراجعة المرحلة ليست pending.
--   • «بانتظار الاختبار الآن»:
--       الأولى:   طلب مفتوح لم يُقص، موعد بروفته اليوم أو فات (آخر 21 يوماً)، بلا اختبار ناجح.
--       الثانية:  طلب مفتوح له بروفا ثانية، علّمها الخياط جاهزة أو موعدها اليوم أو فات، بلا اختبار ناجح.
--       النهائي:  طلب «مكتمل» لم يُسلَّم، أنهاه الخياط خلال آخر 30 يوماً، بلا اختبار ناجح.
--   • «متلاحق»: حُفظ بأقل من 3 دقائق بعد اختبار نفس الشخص السابق.
--   • «ضمن دفعة»: ثالث اختبار أو أكثر لنفس الشخص خلال 10 دقائق.
--   • «قبل جاهزية الفستان»: اختبار بروفا ثانية حُفظ قبل أن يعلّمها الخياط جاهزة.
--   • «إعادة سريعة»: اختبار حُفظ بأقل من 5 دقائق بعد اختبار فاشل لنفس الطلب والمرحلة.
--   • «متروك»: جلسة أُغلقت بلا حفظ، أو بقيت مفتوحة أكثر من 30 دقيقة.
-- -----------------------------------------------------------------------------
create or replace function public.quality_monitor_overview(p_days integer default 14)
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

  with att_all as (
    select a.id, a.order_id, a.stage, a.status, a.attempt_number, a.reviewed_by, a.created_at,
           lag(a.created_at) over (partition by a.reviewed_by order by a.created_at) as prev_by_user_at,
           lag(a.created_at) over (partition by a.order_id, a.stage order by a.attempt_number) as prev_same_at,
           lag(a.status) over (partition by a.order_id, a.stage order by a.attempt_number) as prev_same_status,
           count(*) over (partition by a.reviewed_by order by a.created_at
                          range between interval '10 minutes' preceding and current row) as in_10min
    from public.order_quality_review_attempts a
    where a.created_at >= v_from - interval '1 day'
  ),
  att as (
    select x.id, x.order_id, x.stage, x.status, x.attempt_number, x.reviewed_by, x.created_at, x.in_10min,
           coalesce(nullif(btrim(u.full_name), ''), '—') as reviewer_name,
           o.order_number, o.client_name,
           s.id as session_id, s.duration_ms, s.active_ms, s.hidden_count, s.device_id, s.steps, s.fields,
           extract(epoch from (x.created_at - x.prev_by_user_at))::bigint as gap_seconds,
           case when x.prev_same_status = 'failed'
             then extract(epoch from (x.created_at - x.prev_same_at))::bigint end as retry_after_fail_seconds,
           (x.stage = 'second_proof'
             and (o.second_proof_completed_at is null or x.created_at < o.second_proof_completed_at)) as before_ready
    from att_all x
    join public.orders o on o.id = x.order_id
    left join public.users u on u.id = x.reviewed_by
    left join public.quality_test_sessions s on s.attempt_id = x.id
    where x.created_at >= v_from
  ),
  dropped as (
    select s.id, s.order_id, s.stage, s.user_id, s.opened_at, s.outcome,
           coalesce(s.duration_ms,
             (extract(epoch from (coalesce(s.last_event_at, s.opened_at) - s.opened_at)) * 1000)::bigint) as duration_ms
    from public.quality_test_sessions s
    where s.opened_at >= v_from
      and (s.outcome = 'abandoned' or (s.outcome = 'open' and s.opened_at < now() - interval '30 minutes'))
  ),
  windows as (
    select * from (values
      ('current'::text, v_today - 6, v_today),
      ('previous'::text, v_today - 13, v_today - 7)
    ) as w(win, d1, d2)
  ),
  coverage as (
    select w.win, 'first_proof'::text as stage, 1 as sort,
           count(o.id) as reached,
           count(o.id) filter (where o.first_proof_review_status <> 'pending') as tested,
           count(o.id) filter (where o.first_proof_review_status = 'passed') as passed
    from windows w
    left join public.orders o
      on o.deleted_at is null and not o.is_pre_booking and o.status <> 'cancelled'
     and o.proof_delivery_date between w.d1 and w.d2
    group by w.win
    union all
    select w.win, 'second_proof', 2,
           count(o.id),
           count(o.id) filter (where o.second_proof_review_status <> 'pending'),
           count(o.id) filter (where o.second_proof_review_status = 'passed')
    from windows w
    left join public.orders o
      on o.deleted_at is null and not o.is_pre_booking and o.status <> 'cancelled'
     and o.has_second_proof
     and coalesce(o.second_proof_date, o.due_date - 1) between w.d1 and w.d2
    group by w.win
    union all
    select w.win, 'final_dress', 3,
           count(o.id),
           count(o.id) filter (where o.final_review_status <> 'pending'),
           count(o.id) filter (where o.final_review_status = 'passed')
    from windows w
    left join public.orders o
      on o.deleted_at is null and not o.is_pre_booking and o.status <> 'cancelled'
     and (coalesce(o.worker_completed_at, o.admin_completed_at) at time zone 'Asia/Riyadh')::date between w.d1 and w.d2
    group by w.win
  ),
  queue as (
    select o.id as order_id, o.order_number, o.client_name, 'first_proof'::text as stage, 1 as sort,
           o.proof_delivery_date as due, false as ready,
           o.first_proof_review_status as review_status, o.worker_id
    from public.orders o
    where o.deleted_at is null and not o.is_pre_booking
      and o.status in ('pending', 'in_progress')
      and o.cut_at is null
      and o.proof_delivery_date between v_today - 21 and v_today
      and o.first_proof_review_status <> 'passed'
    union all
    select o.id, o.order_number, o.client_name, 'second_proof', 2,
           coalesce(o.second_proof_date, o.due_date - 1), o.second_proof_completed,
           o.second_proof_review_status, o.worker_id
    from public.orders o
    where o.deleted_at is null and not o.is_pre_booking
      and o.status in ('pending', 'in_progress')
      and o.has_second_proof
      and o.second_proof_review_status <> 'passed'
      and (o.second_proof_completed or coalesce(o.second_proof_date, o.due_date - 1) <= v_today)
    union all
    select o.id, o.order_number, o.client_name, 'final_dress', 3,
           o.due_date, true,
           o.final_review_status, o.worker_id
    from public.orders o
    where o.deleted_at is null and not o.is_pre_booking
      and o.status = 'completed'
      and o.final_review_status <> 'passed'
      and coalesce(o.worker_completed_at, o.admin_completed_at) > now() - interval '30 days'
  )
  select jsonb_build_object(
    'generated_at', now(),
    'today', v_today,
    'days', v_days,
    'sessions_enabled', not coalesce((select s.value = 'false'::jsonb from public.quality_settings s where s.key = 'sessions_enabled'), false),
    'sessions_since', (select min(s.opened_at) from public.quality_test_sessions s),
    'queue', coalesce((
      select jsonb_agg(jsonb_build_object(
        'order_id', q.order_id, 'order_number', q.order_number, 'client_name', q.client_name,
        'stage', q.stage, 'due', q.due, 'days_late', (v_today - q.due), 'ready', q.ready,
        'review_status', q.review_status,
        'tailor', (select nullif(btrim(tu.full_name), '') from public.workers tw join public.users tu on tu.id = tw.user_id where tw.id = q.worker_id)
      ) order by q.sort, q.due nulls last)
      from queue q
    ), '[]'::jsonb),
    'today_done', coalesce((
      select jsonb_object_agg(t.stage, t.counts)
      from (
        select a.stage, jsonb_build_object(
          'total', count(*),
          'passed', count(*) filter (where a.status = 'passed'),
          'failed', count(*) filter (where a.status = 'failed')) as counts
        from att a
        where (a.created_at at time zone 'Asia/Riyadh')::date = v_today
        group by a.stage
      ) t
    ), '{}'::jsonb),
    'coverage', coalesce((
      select jsonb_agg(jsonb_build_object(
        'window', c.win, 'stage', c.stage, 'reached', c.reached, 'tested', c.tested, 'passed', c.passed
      ) order by c.sort, c.win)
      from coverage c
    ), '[]'::jsonb),
    'totals', (
      select jsonb_build_object(
        'attempts', count(*),
        'passed', count(*) filter (where a.status = 'passed'),
        'failed', count(*) filter (where a.status = 'failed'),
        'with_session', count(*) filter (where a.session_id is not null),
        'median_duration_ms', percentile_cont(0.5) within group (order by a.duration_ms) filter (where a.duration_ms is not null),
        'under_30s', count(*) filter (where a.duration_ms < 30000),
        'from_30s_to_1m', count(*) filter (where a.duration_ms >= 30000 and a.duration_ms < 60000),
        'from_1m_to_3m', count(*) filter (where a.duration_ms >= 60000 and a.duration_ms < 180000),
        'from_3m_to_10m', count(*) filter (where a.duration_ms >= 180000 and a.duration_ms < 600000),
        'over_10m', count(*) filter (where a.duration_ms >= 600000),
        'back_to_back', count(*) filter (where a.gap_seconds < 180),
        'in_batch', count(*) filter (where a.in_10min >= 3),
        'before_ready', count(*) filter (where a.before_ready),
        'quick_retry', count(*) filter (where a.retry_after_fail_seconds < 300),
        'left_page', count(*) filter (where a.hidden_count > 0),
        'abandoned', (select count(*) from dropped)
      )
      from att a
    ),
    'people', coalesce((
      select jsonb_agg(p.row order by p.attempts desc)
      from (
        select count(*) as attempts, jsonb_build_object(
          'user_id', a.reviewed_by,
          'name', max(a.reviewer_name),
          'attempts', count(*),
          'passed', count(*) filter (where a.status = 'passed'),
          'failed', count(*) filter (where a.status = 'failed'),
          'first_proof', count(*) filter (where a.stage = 'first_proof'),
          'second_proof', count(*) filter (where a.stage = 'second_proof'),
          'final_dress', count(*) filter (where a.stage = 'final_dress'),
          'post_delivery', count(*) filter (where a.stage = 'post_delivery'),
          'with_session', count(*) filter (where a.session_id is not null),
          'median_duration_ms', percentile_cont(0.5) within group (order by a.duration_ms) filter (where a.duration_ms is not null),
          'under_1m', count(*) filter (where a.duration_ms < 60000),
          'back_to_back', count(*) filter (where a.gap_seconds < 180),
          'in_batch', count(*) filter (where a.in_10min >= 3),
          'before_ready', count(*) filter (where a.before_ready),
          'quick_retry', count(*) filter (where a.retry_after_fail_seconds < 300),
          'abandoned', (select count(*) from dropped d where d.user_id = a.reviewed_by)
        ) as row
        from att a
        group by a.reviewed_by
      ) p
    ), '[]'::jsonb),
    'recent', coalesce((
      select jsonb_agg(r.row order by r.created_at desc)
      from (
        select a.created_at, jsonb_build_object(
          'id', a.id, 'order_id', a.order_id, 'order_number', a.order_number, 'client_name', a.client_name,
          'stage', a.stage, 'status', a.status, 'attempt_number', a.attempt_number,
          'reviewer', a.reviewer_name, 'created_at', a.created_at,
          'has_session', a.session_id is not null,
          'duration_ms', a.duration_ms, 'active_ms', a.active_ms, 'hidden_count', a.hidden_count,
          'on_tablet', a.device_id is not null,
          'gap_seconds', a.gap_seconds, 'in_batch', a.in_10min >= 3,
          'before_ready', a.before_ready, 'retry_after_fail_seconds', a.retry_after_fail_seconds,
          'steps', a.steps, 'fields', a.fields
        ) as row
        from att a
        order by a.created_at desc
        limit 80
      ) r
    ), '[]'::jsonb),
    'abandoned', coalesce((
      select jsonb_agg(z.row order by z.opened_at desc)
      from (
        select d.opened_at, jsonb_build_object(
          'id', d.id, 'order_id', d.order_id, 'order_number', o.order_number, 'client_name', o.client_name,
          'stage', d.stage, 'name', coalesce(nullif(btrim(u.full_name), ''), '—'),
          'opened_at', d.opened_at, 'duration_ms', d.duration_ms, 'still_open', d.outcome = 'open'
        ) as row
        from dropped d
        join public.orders o on o.id = d.order_id
        left join public.users u on u.id = d.user_id
        order by d.opened_at desc
        limit 40
      ) z
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

revoke all on function public.quality_monitor_overview(integer) from public, anon;
grant execute on function public.quality_monitor_overview(integer) to authenticated;

commit;
