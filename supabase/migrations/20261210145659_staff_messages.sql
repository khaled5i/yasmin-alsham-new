-- =============================================================================
-- «الرسائل» — مراسلة داخلية بين كل حسابات الموقع (10 ديسمبر 2026)
-- طلب المالك: نظام رسائل أبعث منه لأي حساب، أنا أو الذكاء الاصطناعي بطلب مني، والطرف الثاني يرد
-- ويتسجل رده عندي؛ واجهة فيها سجل المحادثة كاملاً، صور، وتسجيل صوت يتحوّل لنص ويبقى الصوت مرفقاً.
--
-- الجداول:
--   staff_threads          محادثة. kind: direct (شخصان) | group (مجموعة باسم).
--                          bot_key: محادثة بلا إنسان مرسل (تنبيه من النظام/وكيل) = 'system' أو 'agent:<key>'.
--   staff_thread_members   الأعضاء + آخر قراءة (علامة «شافها») + الأرشفة لكل عضو.
--   staff_messages         الرسائل. sender_kind: user | assistant | agent | system.
--                          المساعد يرسل بالنيابة عن صاحب الطلب (requested_by)، في نفس محادثته مع المستلم.
--                          attachments: [{kind:'image'|'audio', path, mime, size, width?, height?, duration_ms?, transcript?}]
--                          translations: {"hi": "...", "ar": "..."} — ترجمة النص للغة المستلم.
--                          broadcast_id: رسالة جماعية أُرسلت لكل واحد بمحادثته الخاصة (الردود خاصة).
--                          important: «تنويه» يظهر ملء الشاشة للمستلم حتى يضغط «تم الاطلاع» (staff_message_acks).
--   staff_message_acks     من ضغط «تم الاطلاع» ومتى.
--   staff_message_prefs    لغة واجهة كل موظف (لترجمة الرسالة ونص الإشعار على جواله).
--   الحاوية staff-messages  الصور والتسجيلات (خاصة؛ الرفع برابط موقّع، والعرض بروابط موقّعة لساعة).
--
-- الأمان: كل الجداول RLS بلا سياسات (لا قراءة ولا كتابة من المتصفح). كل شيء عبر /api/staff-messages/
-- بمفتاح الخدمة بعد التحقق من الحساب، وجسر المساعد على كمبيوتر المالك يكتب بمفتاح الخدمة. الدوال
-- مغلقة على authenticated. لا تغيير على أي جدول موجود.
--
-- التراجع:
--   drop function if exists public.staff_message_threads(uuid, boolean, integer);
--   drop function if exists public.staff_message_unread(uuid);
--   drop function if exists public.staff_message_direct_thread(uuid, uuid);
--   drop function if exists public.staff_message_bot_thread(text, uuid);
--   drop table if exists public.staff_message_acks, public.staff_message_prefs, public.staff_messages,
--     public.staff_thread_members, public.staff_threads;
--   delete from storage.objects where bucket_id = 'staff-messages';
--   delete from storage.buckets where id = 'staff-messages';
-- =============================================================================

begin;
set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1) الجداول
-- -----------------------------------------------------------------------------
create table if not exists public.staff_threads (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  created_by uuid references public.users(id) on delete set null,
  kind text not null default 'direct' check (kind in ('direct', 'group')),
  title text check (title is null or char_length(title) <= 80),
  bot_key text check (bot_key is null or bot_key ~ '^(system|agent:[a-z0-9_]{1,40})$'),
  last_message_at timestamptz not null default now(),
  last_preview text,
  last_sender_kind text,
  last_sender_id uuid
);

create index if not exists staff_threads_last_idx on public.staff_threads (last_message_at desc);

create table if not exists public.staff_thread_members (
  thread_id uuid not null references public.staff_threads(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  last_read_at timestamptz,
  archived_at timestamptz,
  primary key (thread_id, user_id)
);

create index if not exists staff_thread_members_user_idx on public.staff_thread_members (user_id);

create table if not exists public.staff_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.staff_threads(id) on delete cascade,
  created_at timestamptz not null default now(),
  sender_id uuid references public.users(id) on delete set null,
  sender_kind text not null default 'user' check (sender_kind in ('user', 'assistant', 'agent', 'system')),
  requested_by uuid references public.users(id) on delete set null,
  agent_key text,
  body text check (body is null or char_length(body) <= 8000),
  source_lang text,
  translations jsonb not null default '{}'::jsonb,
  attachments jsonb not null default '[]'::jsonb check (jsonb_typeof(attachments) = 'array'),
  important boolean not null default false,
  broadcast_id uuid,
  reply_to uuid references public.staff_messages(id) on delete set null,
  order_id uuid references public.orders(id) on delete set null,
  order_number text,
  -- مصدر الرسالة للمراجعة: رسالة المساعد التي طلبها المالك (assistant_messages.id)
  source_ref text,
  constraint staff_messages_not_empty check (
    nullif(btrim(coalesce(body, '')), '') is not null or jsonb_array_length(attachments) > 0
  )
);

create index if not exists staff_messages_thread_idx on public.staff_messages (thread_id, created_at desc);
create index if not exists staff_messages_important_idx on public.staff_messages (thread_id) where important;

create table if not exists public.staff_message_acks (
  message_id uuid not null references public.staff_messages(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  acked_at timestamptz not null default now(),
  primary key (message_id, user_id)
);

create table if not exists public.staff_message_prefs (
  user_id uuid primary key references public.users(id) on delete cascade,
  language text not null default 'ar' check (language in ('ar', 'en', 'hi', 'ur', 'bn')),
  updated_at timestamptz not null default now()
);

alter table public.staff_threads enable row level security;
alter table public.staff_thread_members enable row level security;
alter table public.staff_messages enable row level security;
alter table public.staff_message_acks enable row level security;
alter table public.staff_message_prefs enable row level security;
revoke all on table public.staff_threads, public.staff_thread_members, public.staff_messages,
  public.staff_message_acks, public.staff_message_prefs from anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2) إيجاد/إنشاء محادثة ثنائية بلا تكرار (قفل على الزوج حتى لا تُنشأ محادثتان معاً)
-- -----------------------------------------------------------------------------
create or replace function public.staff_message_direct_thread(p_a uuid, p_b uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_low uuid := least(p_a, p_b);
  v_high uuid := greatest(p_a, p_b);
  v_id uuid;
begin
  if p_a is null or p_b is null or p_a = p_b then
    raise exception 'staff_message_direct_thread: two different users required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('staff-dm:' || v_low::text || ':' || v_high::text, 0));

  select t.id into v_id
  from public.staff_threads t
  where t.kind = 'direct' and t.bot_key is null
    and exists (select 1 from public.staff_thread_members m where m.thread_id = t.id and m.user_id = v_low)
    and exists (select 1 from public.staff_thread_members m where m.thread_id = t.id and m.user_id = v_high)
    and (select count(*) from public.staff_thread_members m where m.thread_id = t.id) = 2
  order by t.created_at
  limit 1;

  if v_id is null then
    insert into public.staff_threads (created_by, kind) values (p_a, 'direct') returning id into v_id;
    insert into public.staff_thread_members (thread_id, user_id) values (v_id, p_a), (v_id, p_b);
  end if;
  return v_id;
end;
$$;

-- محادثة «من النظام/وكيل» لشخص واحد (بلا مرسل إنسان)
create or replace function public.staff_message_bot_thread(p_bot text, p_user uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('staff-bot:' || p_bot || ':' || p_user::text, 0));
  select t.id into v_id
  from public.staff_threads t
  join public.staff_thread_members m on m.thread_id = t.id and m.user_id = p_user
  where t.kind = 'direct' and t.bot_key = p_bot
  order by t.created_at
  limit 1;
  if v_id is null then
    insert into public.staff_threads (kind, bot_key) values ('direct', p_bot) returning id into v_id;
    insert into public.staff_thread_members (thread_id, user_id) values (v_id, p_user);
  end if;
  return v_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3) قائمة المحادثات مع عدد غير المقروء (p_all = كل محادثات الموقع، للمدير الأكبر)
-- -----------------------------------------------------------------------------
create or replace function public.staff_message_threads(p_user uuid, p_all boolean default false, p_limit integer default 200)
returns table (
  thread_id uuid,
  kind text,
  title text,
  bot_key text,
  created_by uuid,
  last_message_at timestamptz,
  last_preview text,
  last_sender_kind text,
  last_sender_id uuid,
  is_member boolean,
  archived boolean,
  unread integer,
  members jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select m.thread_id, m.last_read_at, m.archived_at
    from public.staff_thread_members m
    where m.user_id = p_user
  ),
  picked as (
    select t.*, mine.thread_id is not null as is_member, mine.last_read_at, mine.archived_at
    from public.staff_threads t
    left join mine on mine.thread_id = t.id
    where mine.thread_id is not null or p_all
    order by t.last_message_at desc
    limit greatest(1, least(coalesce(p_limit, 200), 500))
  )
  select
    p.id, p.kind, p.title, p.bot_key, p.created_by, p.last_message_at, p.last_preview,
    p.last_sender_kind, p.last_sender_id, p.is_member, p.archived_at is not null,
    case when not p.is_member then 0 else (
      select count(*)::integer from public.staff_messages s
      where s.thread_id = p.id
        and s.sender_id is distinct from p_user
        and (p.last_read_at is null or s.created_at > p.last_read_at)
    ) end,
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', u.id, 'name', coalesce(nullif(btrim(u.full_name), ''), split_part(u.email, '@', 1)),
        'role', u.role, 'last_read_at', m.last_read_at
      ) order by u.full_name)
      from public.staff_thread_members m
      join public.users u on u.id = m.user_id
      where m.thread_id = p.id
    ), '[]'::jsonb)
  from picked p
  order by p.last_message_at desc;
$$;

-- -----------------------------------------------------------------------------
-- 4) الملخص الخفيف للاستطلاع (كل 30 ثانية من كل صفحات اللوحة)
--    unread: كل غير المقروء · latest: آخر رسالة غير مقروءة · important: تنويهات لم يضغط «تم الاطلاع»
-- -----------------------------------------------------------------------------
create or replace function public.staff_message_unread(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select m.thread_id, m.last_read_at
    from public.staff_thread_members m
    where m.user_id = p_user
  ),
  unread as (
    select s.*
    from public.staff_messages s
    join mine on mine.thread_id = s.thread_id
    where s.sender_id is distinct from p_user
      and (mine.last_read_at is null or s.created_at > mine.last_read_at)
  ),
  important as (
    select s.*
    from public.staff_messages s
    join mine on mine.thread_id = s.thread_id
    where s.important
      and s.sender_id is distinct from p_user
      and s.created_at > now() - interval '30 days'
      and not exists (select 1 from public.staff_message_acks a where a.message_id = s.id and a.user_id = p_user)
  ),
  shaped as (
    select s.id, s.thread_id, s.created_at, s.body, s.translations, s.attachments, s.important,
           s.sender_kind, s.order_number,
           case
             when s.sender_kind = 'assistant' then 'المساعد الذكي'
             when s.sender_kind in ('system', 'agent') then 'النظام'
             else coalesce(nullif(btrim(u.full_name), ''), split_part(u.email, '@', 1), '')
           end as sender_name,
           coalesce(nullif(btrim(r.full_name), ''), split_part(r.email, '@', 1)) as requested_by_name
    from public.staff_messages s
    left join public.users u on u.id = s.sender_id
    left join public.users r on r.id = s.requested_by
    where s.id in (select id from unread union select id from important)
  )
  select jsonb_build_object(
    'unread', (select count(*) from unread),
    'threads', (select count(distinct thread_id) from unread),
    'latest', (
      select to_jsonb(x) from (
        select sh.* from shaped sh where sh.id in (select id from unread) order by sh.created_at desc limit 1
      ) x
    ),
    'important', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.created_at) from (
        select sh.* from shaped sh where sh.id in (select id from important) order by sh.created_at limit 10
      ) x
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.staff_message_direct_thread(uuid, uuid) from public, anon, authenticated;
revoke all on function public.staff_message_bot_thread(text, uuid) from public, anon, authenticated;
revoke all on function public.staff_message_threads(uuid, boolean, integer) from public, anon, authenticated;
revoke all on function public.staff_message_unread(uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 5) حاوية الصور والتسجيلات (خاصة، بلا سياسات على storage.objects ⇒ مفتاح الخدمة والروابط الموقّعة فقط)
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'staff-messages',
  'staff-messages',
  false,
  26214400, -- 25 ميغابايت (STAFF_MESSAGE_MAX_BYTES)
  array['image/*', 'audio/*', 'video/webm', 'application/octet-stream']
)
on conflict (id) do nothing;

commit;
