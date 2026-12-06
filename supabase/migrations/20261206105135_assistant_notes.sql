-- =============================================================================
-- المساعد الذكي — الملاحظات الدائمة للمدير الأكبر
--
-- assistant_notes: جمل يريد المدير أن يتذكرها المساعد في كل المحادثات («دايمًا انتبه إنه…»).
--   تُضاف من بطاقة «حفظ ملاحظة دائمة» في المحادثة (بعد ضغط «تنفيذ») أو من لوحة «ملاحظاتي» في المساعد،
--   ويقرؤها الجسر (scripts/ai-bridge/assistant-chat.mjs) مع كل رسالة. الحذف ناعم (deleted_at).
--
-- الوصول: الخادم (service role) والجسر فقط؛ RLS مفعّل بلا سياسات (قد تحوي رأي المدير في العمال).
--
-- التراجع:
--   drop table if exists public.assistant_notes;
-- =============================================================================

create table if not exists public.assistant_notes (
  id uuid primary key default gen_random_uuid(),
  content text not null check (char_length(content) between 1 and 500),
  created_by uuid,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists assistant_notes_active_idx on public.assistant_notes (created_at) where deleted_at is null;

alter table public.assistant_notes enable row level security;
revoke all on public.assistant_notes from anon, authenticated;

comment on table public.assistant_notes is 'ملاحظات دائمة يتذكرها المساعد الذكي في كل المحادثات (المدير الأكبر)';
