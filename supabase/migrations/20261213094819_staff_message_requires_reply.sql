-- «الرسائل»: تنويه «لازم يرد» (طلب المالك 2026-12-13).
-- المالك يختار لكل تنويه: هل يكفي «تم الاطلاع»، أم لازم الموظف يكتب رداً (مثل «فهمت») قبل ما تنسكر الشاشة.
-- الخادم (/api/staff-messages, action=ack) يرفض «تم الاطلاع» على هالتنويه بلا رد مكتوب.
-- إضافة فقط: عمود بقيمة افتراضية false، وstaff_message_unread ترجع العمود مع التنويهات.

begin;

alter table public.staff_messages
  add column if not exists requires_reply boolean not null default false;

comment on column public.staff_messages.requires_reply is
  'تنويه «لازم يرد»: شاشة التنويه لا تنسكر قبل ما يكتب المستلم رداً (يدخل المحادثة كرد على التنويه).';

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
           s.requires_reply, s.sender_kind, s.order_number,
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

revoke all on function public.staff_message_unread(uuid) from public, anon, authenticated;

commit;
