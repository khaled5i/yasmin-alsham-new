-- =============================================================================
-- المساعد الذكي — المرحلة 2: محادثة المساعد (الزر العائم) للمدير الأكبر
--
-- assistant_messages : رسائل المحادثة. رسالة المستخدم تدخل بحالة pending، والجسر على كمبيوتر المالك
--                      (scripts/ai-bridge/assistant-chat.mjs) يستلمها ويشغّل Opus ثم يضيف رد المساعد.
-- assistant_actions  : إجراءات يقترحها المساعد (إسناد خياط، تغيير موعد…). لا يُنفَّذ شيء حتى يضغط
--                      المدير «تنفيذ»؛ التنفيذ على الخادم بعد التحقق من حسابه، ويُحفظ ما كان قبل التغيير.
-- assistant_readonly_query : قراءة فقط لأسئلة المساعد عن بيانات النظام (SELECT واحد داخل معاملة للقراءة فقط).
--
-- الوصول: الخادم (service role) والجسر فقط. RLS مفعّل بلا سياسات، وصلاحيات anon/authenticated مسحوبة.
--
-- التراجع:
--   drop function if exists public.assistant_readonly_query(text, integer);
--   drop table if exists public.assistant_actions;
--   drop table if exists public.assistant_messages;
-- =============================================================================

create table if not exists public.assistant_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null,
  user_id uuid not null,
  role text not null check (role in ('user', 'assistant')),
  content text not null default '',
  -- رسالة المستخدم: pending ← processing ← done/failed. رد المساعد يُدرج done مباشرة.
  status text not null default 'done' check (status in ('pending', 'processing', 'done', 'failed')),
  reply_to uuid references public.assistant_messages(id) on delete cascade,
  error text,
  model text,
  meta jsonb not null default '{}'::jsonb,
  bridge_host text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create index if not exists assistant_messages_pending_idx
  on public.assistant_messages (created_at) where status = 'pending';
create index if not exists assistant_messages_conversation_idx
  on public.assistant_messages (user_id, conversation_id, created_at);

create table if not exists public.assistant_actions (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.assistant_messages(id) on delete cascade,
  user_id uuid not null,
  kind text not null,
  params jsonb not null default '{}'::jsonb,
  summary text not null,
  status text not null default 'proposed' check (status in ('proposed', 'executed', 'rejected', 'failed')),
  before jsonb,
  result text,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid
);

create index if not exists assistant_actions_message_idx on public.assistant_actions (message_id);

alter table public.assistant_messages enable row level security;
alter table public.assistant_actions enable row level security;
revoke all on public.assistant_messages from anon, authenticated;
revoke all on public.assistant_actions from anon, authenticated;

-- قراءة فقط: استعلام SELECT واحد يُنفَّذ كاستعلام فرعي داخل معاملة للقراءة فقط، بحد أقصى للصفوف.
-- - الاستعلام الفرعي يمنع تعدد الأوامر وأوامر SET و CTE المعدِّلة للبيانات (لا تُقبل إلا في أعلى مستوى).
-- - transaction_read_only يمنع أي كتابة حتى عبر دالة تُستدعى داخل الاستعلام.
-- - المخططات الداخلية (auth, vault, private, storage…) ودوال الملفات مرفوضة.
create or replace function public.assistant_readonly_query(p_sql text, p_max_rows integer default 200)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
set statement_timeout = '10s'
as $$
declare
  cleaned text := regexp_replace(btrim(coalesce(p_sql, '')), ';\s*$', '');
  result jsonb;
begin
  if cleaned = '' or length(cleaned) > 8000 then
    raise exception 'الاستعلام فارغ أو أطول من المسموح';
  end if;
  if position(';' in cleaned) > 0 then
    raise exception 'استعلام واحد فقط بلا فاصلة منقوطة';
  end if;
  if cleaned !~* '^\s*(select|with)\M' then
    raise exception 'يُسمح باستعلامات SELECT فقط';
  end if;
  if cleaned ~* '\m(auth|vault|private|storage|pgsodium|net|cron|extensions|supabase_functions|supabase_migrations|realtime|graphql|pg_catalog)\M\s*"?\s*\.'
     or cleaned ~* 'u&\s*"'
     or cleaned ~* '\m(pg_read_file|pg_read_binary_file|pg_ls_dir|pg_stat_file|lo_import|lo_export|lo_get|dblink|dblink_exec|pg_sleep|set_config|pg_terminate_backend|pg_cancel_backend|http_get|http_post)\M' then
    raise exception 'الاستعلام يستعمل مخططًا أو دالة غير مسموحة';
  end if;

  perform set_config('transaction_read_only', 'on', true);
  execute format(
    'select coalesce(jsonb_agg(to_jsonb(q)), ''[]''::jsonb) from (select * from (%s) assistant_inner limit %s) q',
    cleaned, least(greatest(coalesce(p_max_rows, 200), 1), 500)
  ) into result;
  return result;
end;
$$;

revoke all on function public.assistant_readonly_query(text, integer) from public, anon, authenticated;
grant execute on function public.assistant_readonly_query(text, integer) to service_role;

comment on table public.assistant_messages is 'محادثة المساعد الذكي: رسائل المستخدم وردود Opus عبر جسر كمبيوتر المالك';
comment on table public.assistant_actions is 'إجراءات اقترحها المساعد الذكي؛ تُنفَّذ فقط بتأكيد المدير';
