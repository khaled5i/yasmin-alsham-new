-- «مين عم يستخدم الإيباد؟» على إيبادَي الاستقبال (10 ديسمبر 2026).
--
-- نفس شاشة «مين أنت؟» التي على تابلت الورشة (20261208132921_workshop_shared_device_identity.sql)،
-- لكن لإيبادات الاستقبال. يستعملها المدير ابو خالد (مدير أكبر) ووليد وعبد الرحمن (مدراء عامّون)،
-- وكل اختيار يبدّل الجلسة فعلياً لحساب صاحبه.
--
-- الفرق الوحيد في القاعدة: نوع الجهاز.
--   workshop  (الافتراضي، كل الأجهزة الحالية): الأعضاء عمال فعّالون فقط، كما كان.
--   reception : يُسمح أيضاً بحساب المدير الأكبر (role = admin) الفعّال. طلب المالك صراحة؛ الإيباد
--               كان أصلاً داخلاً بحساب المدير الأكبر طوال الوقت، فالشاشة لا توسّع من يستطيع الدخول به.
-- الخادم (src/lib/server/workshop-device.ts → isEligibleMember) يفرض هذا عند كل طلب.
--
-- التراجع:
--   alter table public.workshop_devices drop column if exists kind;

begin;
set local lock_timeout = '5s';

alter table public.workshop_devices
  add column if not exists kind text not null default 'workshop'
  check (kind in ('workshop', 'reception'));

comment on column public.workshop_devices.kind is
  'workshop = تابلت ورشة (عمال فقط). reception = إيباد استقبال (عمال + المدير الأكبر).';

comment on table public.workshop_device_members is
  'من يظهر على شاشة «مين أنت؟» في كل جهاز. الخادم يرفض أي عضو موقوف، والمدير الأكبر لا يُقبل إلا على جهاز استقبال.';

commit;
