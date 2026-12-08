-- تتبع مراحل الطلب عند العامل + تذكيرات جوال العامل (8 ديسمبر 2026).
--
-- قرارات المالك:
--   • البروفا الأولى ينهيها غير العامل: علامة انتهائها = نجاح اختبار الجودة أو إرسال رسالة البروفا للزبونة.
--     نسجّل هنا وقت إرسال رسالة البروفا (الأولى/الثانية) وموعد الزبونة المكتوب فيها.
--   • تعديلات البروفا الأولى بلا علامة انتهاء (الانتقال للمرحلة التالية يكفي).
--   • تعديلات البروفا الثانية وكل تعديل بعد إنهاء الفستان: زر «انتهى التعديل» عند العامل.
--     حالة التعديل (status) لا تتغير أبداً — وقت انتهاء مستقل worker_done_at.
--   • البروفا الثانية التي عُلّمت متأخرة (بعد أن ظهر تعديل عليها) تُعلَّم second_proof_marked_late.
--
-- 1) alterations.worker_done_at / worker_done_by / worker_done_late
-- 2) orders.second_proof_marked_late + أوقات رسائل البروفا والموعد + وقت رسالة «جاهز للاستلام»
-- 3) worker_set_alteration_done: الدالة الوحيدة التي يكتب بها العامل انتهاء التعديل
--    (سياسات alterations تسمح للعامل فقط بما عليه worker_id، وكل التعديلات الحالية بلا worker_id).
-- 4) worker_reminder_log: «أُرسل هذا التذكير» — يمنع تكرار إشعار الجوال. للخادم فقط.
--
-- التراجع:
--   drop function public.worker_set_alteration_done(uuid, boolean, boolean);
--   drop trigger orders_ready_whatsapp_sent_at on public.orders; drop function public.orders_stamp_ready_whatsapp_sent_at();
--   drop table public.worker_reminder_log;
--   alter table public.alterations drop column worker_done_tracked, drop column worker_done_late, drop column worker_done_by, drop column worker_done_at;
--   alter table public.orders drop column ready_whatsapp_sent_at, drop column second_proof_customer_appointment,
--     drop column second_proof_customer_notified_at, drop column first_proof_customer_appointment,
--     drop column first_proof_customer_notified_at, drop column second_proof_marked_late;

begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1) انتهاء التعديل عند العامل
-- ---------------------------------------------------------------------------
alter table public.alterations
  add column if not exists worker_done_at timestamptz,
  add column if not exists worker_done_by uuid references public.users(id) on delete set null,
  add column if not exists worker_done_late boolean not null default false,
  -- التعديلات الموجودة قبل اليوم (كلها بلا وقت انتهاء) لا تُحسب مفتوحة عند العامل:
  -- الأعمدة القديمة تأخذ false، وكل تعديل جديد بعد الهجرة true (الافتراضي يتغير بعد الإضافة).
  add column if not exists worker_done_tracked boolean not null default false;
alter table public.alterations alter column worker_done_tracked set default true;

comment on column public.alterations.worker_done_tracked is
  'true = تعديل أُضيف بعد تشغيل زر «انتهى التعديل» فيُتابَع عند العامل. القديم false.';
comment on column public.alterations.worker_done_at is
  'وقت ضغط العامل «انتهى التعديل». مستقل عن status الذي لا يتغير.';
comment on column public.alterations.worker_done_late is
  'عُلّم بعد أن ظهر دليل على انتهائه (تعديل أحدث على نفس الطلب) لا في وقته الحقيقي.';

create index if not exists alterations_open_worker_done_idx
  on public.alterations (original_order_id)
  where worker_done_at is null and worker_done_tracked and status <> 'cancelled';

-- ---------------------------------------------------------------------------
-- 2) أعمدة الطلب
-- ---------------------------------------------------------------------------
alter table public.orders
  add column if not exists second_proof_marked_late boolean not null default false,
  add column if not exists first_proof_customer_notified_at timestamptz,
  add column if not exists first_proof_customer_appointment timestamptz,
  add column if not exists second_proof_customer_notified_at timestamptz,
  add column if not exists second_proof_customer_appointment timestamptz,
  add column if not exists ready_whatsapp_sent_at timestamptz;

comment on column public.orders.second_proof_marked_late is
  'العامل علّم «البروفا الثانية جاهزة» بعد أن أُضيف تعديل بروفا ثانية (أي متأخراً عن وقتها الحقيقي).';
comment on column public.orders.ready_whatsapp_sent_at is
  'وقت أول إرسال لرسالة «جاهز للاستلام» (admin_confirmed من false إلى true) — يملؤه trigger.';

-- وقت رسالة «جاهز للاستلام»: كل مسارات الإرسال (صفحة الطلبات، المكتملة، الجودة، الإشعارات)
-- تقلب admin_confirmed إلى true، فنختم الوقت هنا بدل تعديل كل مسار.
create or replace function public.orders_stamp_ready_whatsapp_sent_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.admin_confirmed is true and coalesce(old.admin_confirmed, false) is false then
    new.ready_whatsapp_sent_at := coalesce(new.ready_whatsapp_sent_at, now());
  end if;
  return new;
end;
$$;

drop trigger if exists orders_ready_whatsapp_sent_at on public.orders;
create trigger orders_ready_whatsapp_sent_at
  before update of admin_confirmed on public.orders
  for each row execute function public.orders_stamp_ready_whatsapp_sent_at();

-- ---------------------------------------------------------------------------
-- 3) العامل يعلّم انتهاء التعديل (أو يتراجع)
-- ---------------------------------------------------------------------------
create or replace function public.worker_set_alteration_done(
  p_alteration_id uuid,
  p_done boolean,
  p_late boolean default false
)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_order_worker uuid;
  v_alteration_worker uuid;
  v_status text;
  v_done_at timestamptz;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  select o.worker_id, a.worker_id, a.status
    into v_order_worker, v_alteration_worker, v_status
  from public.alterations a
  left join public.orders o on o.id = a.original_order_id
  where a.id = p_alteration_id;

  if not found then
    raise exception 'alteration not found' using errcode = 'P0002';
  end if;
  if v_status = 'cancelled' then
    raise exception 'alteration cancelled' using errcode = '22023';
  end if;

  -- عامل الطلب (أو عامل التعديل إن وُجد)، أو من يملك تعديل التعديلات، أو المدير الأكبر
  if not (
    exists (
      select 1 from public.workers w
      where w.user_id = v_uid and w.id in (v_order_worker, v_alteration_worker)
    )
    or exists (select 1 from public.users u where u.id = v_uid and u.role = 'admin')
    or public.staff_can('alterations.edit')
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  update public.alterations
     set worker_done_at = case when p_done then coalesce(worker_done_at, now()) else null end,
         worker_done_by = case when p_done then coalesce(worker_done_by, v_uid) else null end,
         worker_done_late = case when p_done then (worker_done_late or coalesce(p_late, false)) else false end,
         updated_at = now()
   where id = p_alteration_id
   returning worker_done_at into v_done_at;

  return v_done_at;
end;
$$;

revoke all on function public.worker_set_alteration_done(uuid, boolean, boolean) from public, anon;
grant execute on function public.worker_set_alteration_done(uuid, boolean, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 4) سجل تذكيرات جوال العامل — يكتبه الخادم (service_role) فقط
-- ---------------------------------------------------------------------------
create table if not exists public.worker_reminder_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  kind text not null,
  ref_key text not null,
  sent_count integer not null default 0,
  created_at timestamptz not null default now(),
  constraint worker_reminder_log_once unique (user_id, kind, ref_key),
  constraint worker_reminder_log_kind check (kind in (
    'new_alteration', 'second_proof_day', 'open_alterations', 'dress_due'
  ))
);
create index if not exists worker_reminder_log_created_idx on public.worker_reminder_log (created_at);
alter table public.worker_reminder_log enable row level security;
revoke all on table public.worker_reminder_log from public, anon, authenticated;
grant select, insert, update, delete on table public.worker_reminder_log to service_role;

commit;
