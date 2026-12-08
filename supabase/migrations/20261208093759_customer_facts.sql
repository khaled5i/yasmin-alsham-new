-- ملف الزبونة: قاعدة معرفة دائمة عن كل زبونة (المساعد الذكي).
--
-- الطلبات والتعديلات والمشتريات والرسائل والمكالمات تُقرأ من جداولها مباشرة (src/lib/assistant/customers.ts).
-- هذا الجدول لما لا يوجد في أي جدول آخر: ما يقوله المدير عن الزبونة، وما يفهمه المساعد من مكالمة أو محادثة
-- واتساب معها (ذوقها، مناسبة قادمة، ملاحظة على مقاسها، طريقة التعامل معها، وعد وعدناها به، اسم تُعرف به…).
--
-- الهوية: phone_key = آخر 9 أرقام للجوال السعودي (5xxxxxxxx) أو الأرقام كما هي لغيره؛ نفس phoneKey في calls.ts.
-- الكتابة من جسر المساعد فقط (مفتاح الخدمة) بعد انتهاء الرد؛ الحذف ناعم (deleted_at).
-- لا صلاحية لـ anon ولا authenticated: القراءة عبر أدوات المساعد فقط.

create table if not exists public.customer_facts (
  id uuid primary key default gen_random_uuid(),
  phone_key text not null check (phone_key ~ '^[0-9]{7,15}$'),
  -- اسم الزبونة وقت الحفظ (للعرض فقط؛ الهوية هي الرقم)
  customer_name text,
  category text not null default 'other'
    check (category in ('name', 'taste', 'fit', 'occasion', 'dealing', 'payment', 'family', 'promise', 'complaint', 'other')),
  fact text not null check (char_length(fact) between 6 and 400),
  -- owner = قالها المدير، call = من مكالمة، whatsapp = من واتساب، order = من طلباتها
  source text not null default 'owner' check (source in ('owner', 'call', 'whatsapp', 'order')),
  -- رسالة المدير (أو المكالمة) في assistant_messages التي حُفظت المعلومة أثناء الرد عليها
  source_message_id uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists customer_facts_phone_idx on public.customer_facts (phone_key, created_at) where deleted_at is null;
-- نفس المعلومة لا تُحفظ مرتين لنفس الزبونة
create unique index if not exists customer_facts_unique_active_idx on public.customer_facts (phone_key, md5(fact)) where deleted_at is null;

alter table public.customer_facts enable row level security;
revoke all on public.customer_facts from anon, authenticated;

comment on table public.customer_facts is 'ملف الزبونة: معلومات ثابتة عن كل زبونة يحفظها المساعد الذكي (من المدير، المكالمات، واتساب)';
