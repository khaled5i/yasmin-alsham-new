-- =============================================================================
-- واتساب المحل: جهات الاتصال المحفوظة على جوال المحل + سجل مزامنة الربط (coexistence)
--
-- لما يرتبط رقم المحل (تطبيق واتساب بزنس) بالـ Cloud API، عندنا 24 ساعة بس لنطلب من Meta مرة وحدة:
--   1) جهات الاتصال  ← أحداث smb_app_state_sync ← whatsapp_contacts (الاسم كما حفظه المحل على الجوال).
--   2) المحادثات القديمة (لحد 6 أشهر) ← أحداث history ← whatsapp_messages (نفس جدول الرسائل الحية).
-- الطلب يتم بـ scripts/whatsapp/sync-coexistence.mjs. إذا فات الوقت لازم فك الربط وإعادته.
--
-- whatsapp_sync_log: كل خطوة (طلب المزامنة و request_id، تقدّم كل دفعة history، رفض مشاركة المحادثات
-- من التطبيق برمز 2593109) حتى نعرف إذا اكتملت.
--
-- الوصول: الخادم (service role) والجسر فقط؛ RLS مفعّل بلا سياسات (بيانات شخصية).
-- أسماء الأعمدة تتجنب token/hash/secret عمدًا حتى لا تحجبها assistant_readonly_query.
--
-- التراجع:
--   drop table if exists public.whatsapp_sync_log;
--   drop table if exists public.whatsapp_contacts;
-- =============================================================================

create table if not exists public.whatsapp_contacts (
  -- رقم العميلة بصيغة دولية بلا + (مثل 9665XXXXXXXX)؛ أو 'user:<BSUID>' لمن ليس لها رقم ظاهر (اسم مستخدم فقط).
  customer_wa_id text primary key,
  -- معرّف Meta الثابت للمستخدم (BSUID).
  wa_user_id text,
  phone_number_id text not null,
  -- الاسم كما حفظه المحل على الجوال.
  full_name text,
  first_name text,
  -- true لما يحذفها المحل من جهات اتصال الجوال.
  removed boolean not null default false,
  synced_at timestamptz not null,
  payload jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists whatsapp_contacts_user_idx on public.whatsapp_contacts (wa_user_id);

create table if not exists public.whatsapp_sync_log (
  id uuid primary key default gen_random_uuid(),
  phone_number_id text not null,
  -- request: طلبنا من Meta (sync_type + request_id). history: دفعة محادثات وصلت. contacts: دفعة جهات اتصال.
  -- history_error: المحل أطفأ مشاركة المحادثات أو خطأ آخر.
  kind text not null check (kind in ('request', 'history', 'contacts', 'history_error')),
  sync_type text,
  request_id text,
  phase int,
  chunk_order int,
  progress int,
  item_count int,
  error_code int,
  error_text text,
  created_at timestamptz not null default now()
);

create index if not exists whatsapp_sync_log_created_idx on public.whatsapp_sync_log (created_at desc);

alter table public.whatsapp_contacts enable row level security;
alter table public.whatsapp_sync_log enable row level security;
revoke all on public.whatsapp_contacts from anon, authenticated;
revoke all on public.whatsapp_sync_log from anon, authenticated;

comment on table public.whatsapp_contacts is 'جهات اتصال جوال المحل من مزامنة ربط واتساب بزنس (smb_app_state_sync)';
comment on table public.whatsapp_sync_log is 'سجل مزامنة ربط واتساب بزنس: طلبات المزامنة وتقدّم دفعات المحادثات القديمة';
