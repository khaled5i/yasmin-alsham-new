-- طلبات انسلمت وكان عليها «باقي» بالسيستم، بس فعلياً اندفعت كاملة برا السيستم
-- (قبل ما تصير الدفعات تتسجل، أو تسليم صامت). صاحب المحل أكد 2026-12-13 إن
-- كل طلب انسلّم اندفع.
--
-- ما منلمس paid_amount: الواردات بتنحسب منه (simple-accounting-service)، فرفعه
-- بيخلق دخل وهمي بأشهر قديمة. بدلها علامة paid_off_system: الباقي = 0 والحالة
-- «مدفوع»، والدخل والصندوق ما بيتغيروا أبداً.

alter table public.orders
  add column if not exists paid_off_system boolean not null default false;

comment on column public.orders.paid_off_system is
  'انسلم واندفع كامل برا السيستم: الباقي يُعرض صفر، ولا يُحتسب دخل إضافي (paid_amount كما هو).';

-- نسخة احتياطية قبل التعديل (للتراجع عند الحاجة)
create table if not exists private.orders_paid_off_system_backup_20261213 as
select id, remaining_amount, payment_status, delivered_with_outstanding_balance, updated_at
from public.orders
where deleted_at is null
  and status = 'delivered'
  and coalesce(price, 0) - coalesce(paid_amount, 0) > 0.005;

alter table private.orders_paid_off_system_backup_20261213 enable row level security;

-- updated_at يبقى كما هو حتى ما تطلع الطلبات القديمة كأنها «تعدّلت اليوم»
alter table public.orders disable trigger trigger_update_orders_updated_at;

update public.orders o
set paid_off_system = true,
    remaining_amount = 0,
    payment_status = 'paid',
    delivered_with_outstanding_balance = false
from private.orders_paid_off_system_backup_20261213 b
where o.id = b.id;

alter table public.orders enable trigger trigger_update_orders_updated_at;
