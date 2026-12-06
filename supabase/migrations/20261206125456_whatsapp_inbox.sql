-- =============================================================================
-- واتساب المحل الرسمي (WhatsApp Cloud API) — صندوق الرسائل للمساعد الذكي
--
-- whatsapp_messages: كل رسالة على رقم المحل، واردة وصادرة.
--   الواردة من العميلات تصل من Meta إلى /api/whatsapp/webhook/ (حقل messages).
--   الصادرة من تطبيق واتساب بزنس على الجوال تصل كنسخة (حقل smb_message_echoes، ربط coexistence).
--   الصادرة من المساعد تُكتب بعد أن يضغط المدير «أرسل» (origin = 'assistant').
--   حالات التسليم (sent/delivered/read/failed) تحدّث delivery_status.
-- المساعد يقرؤها بأداتي whatsapp_inbox و whatsapp_conversation (src/lib/assistant/whatsapp-tools.ts).
--
-- الوصول: الخادم (service role) والجسر فقط؛ RLS مفعّل بلا سياسات (رسائل العميلات بيانات شخصية).
-- أسماء الأعمدة تتجنب token/hash/secret عمدًا حتى لا تحجبها assistant_readonly_query.
--
-- التراجع:
--   drop table if exists public.whatsapp_messages;
-- =============================================================================

create table if not exists public.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  -- معرّف Meta للرسالة (wamid…): يمنع تكرار الحفظ لما تعيد Meta إرسال الحدث.
  wa_message_id text not null unique,
  -- رقم المحل: معرّفه عند Meta، ورقمه كما يظهر.
  phone_number_id text not null,
  business_number text,
  -- رقم العميلة بصيغة دولية بلا + (مثل 9665XXXXXXXX)، واسمها في واتساب.
  customer_wa_id text not null,
  customer_name text,
  direction text not null check (direction in ('in', 'out')),
  -- customer: من العميلة. phone_app: أرسلها موظف من تطبيق الجوال. assistant: أرسلها المدير من المساعد.
  origin text not null check (origin in ('customer', 'phone_app', 'assistant')),
  message_type text not null,
  -- النص، أو تعليق الصورة/الملف، أو وصف قصير لما لا نص له («[رسالة صوتية]»).
  body text,
  -- للوسائط: { id, mime_type, filename, voice } — الملف نفسه لا يُنزَّل بعد.
  media jsonb,
  reply_to_wa_message_id text,
  sent_at timestamptz not null,
  -- للصادرة: sent / delivered / read / failed.
  delivery_status text,
  status_updated_at timestamptz,
  error_text text,
  sent_by uuid,
  -- الحدث كما وصل من Meta (للتشخيص فقط).
  payload jsonb,
  created_at timestamptz not null default now()
);

create index if not exists whatsapp_messages_customer_idx on public.whatsapp_messages (customer_wa_id, sent_at desc);
create index if not exists whatsapp_messages_sent_at_idx on public.whatsapp_messages (sent_at desc);

alter table public.whatsapp_messages enable row level security;
revoke all on public.whatsapp_messages from anon, authenticated;

comment on table public.whatsapp_messages is 'رسائل واتساب المحل (Cloud API) الواردة والصادرة؛ يقرؤها المساعد الذكي';
