-- =============================================================================
-- المساعد الذكي — سجل المحادثات (مثل تطبيقات الذكاء الاصطناعي)
--
-- الرسائل نفسها في assistant_messages (مجمّعة بـ conversation_id) ولا تتغير. هذا الجدول يحفظ فقط ما يختاره
-- المدير لكل محادثة في قائمة «المحادثات»: اسم يكتبه بنفسه، تثبيتها أعلى القائمة، أو حذفها من القائمة.
-- «حذف» يخفيها من السجل فقط (hidden_at)؛ رسائلها تبقى في assistant_messages للمراجعة (assistant-review.mjs).
-- بلا سطر هنا: الاسم = أول رسالة في المحادثة، غير مثبتة، ظاهرة.
--
-- الوصول: الخادم (service role) فقط؛ RLS مفعّل بلا سياسات، مثل باقي جداول المساعد.
--
-- التراجع:
--   drop table if exists public.assistant_conversations;
-- =============================================================================

create table if not exists public.assistant_conversations (
  conversation_id uuid primary key,
  user_id uuid not null,
  title text check (title is null or char_length(title) between 1 and 120),
  pinned_at timestamptz,
  hidden_at timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists assistant_conversations_user_idx on public.assistant_conversations (user_id);

alter table public.assistant_conversations enable row level security;
revoke all on public.assistant_conversations from anon, authenticated;

comment on table public.assistant_conversations is 'سجل محادثات المساعد الذكي: اسم المحادثة وتثبيتها وإخفاؤها من القائمة (الرسائل في assistant_messages)';
