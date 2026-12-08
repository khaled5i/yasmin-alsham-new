-- =============================================================================
-- المساعد الذكي — تذكيرات مجدولة وتنبيهات تلقائية على جوال المدير (فقاعة المساعد)
--
-- assistant_reminders صفّان من نوعين:
--   kind = 'reminder': «ذكّرني بعد ساعة دق لأم فيصل». يحفظه الجسر (scripts/ai-bridge/assistant-chat.mjs)
--     من أداة المساعد schedule_reminder، لصاحب الرسالة (user_id). الجوال يجدول منبّهًا محليًا (AlarmManager)
--     ويرن في موعده بشاشة كاملة، ثم يبلّغ هنا: fired / done / snooze / cancel.
--     repeat: none | daily | weekly | monthly — بعد كل رنة ينتقل due_at للموعد التالي.
--   kind = 'alert': تنبيه يحسبه pg_cron كل 5 دقائق (assistant_generate_alerts) بلا سؤال:
--     whatsapp_waiting: زبونة كتبت على واتساب المحل وما انرد عليها من أكثر من 3 ساعات.
--     no_tailor: طلب بروفته أو تسليمه اليوم/بكرا وما إله خياط.
--     user_id = null (لكل المدراء). يبقى active ما دام السبب قائمًا، ويصير resolved لحاله عند زواله.
--     التنبيهات الجديدة تُضاف بين 9 الصبح و11 الليل (الرياض) فقط؛ الإغلاق في أي وقت.
--
-- الوصول: RLS بلا سياسات. الجوال يقرأ ويبلّغ عبر دالتين SECURITY DEFINER تشترطان is_admin():
--   assistant_reminders_sync()  و  assistant_reminder_mark(id, action, minutes)
-- (لا تمر عبر الموقع، فلا تحتاج نشرًا على Vercel). الجسر يكتب بمفتاح الخدمة.
--
-- التراجع:
--   select cron.unschedule('assistant-alerts');
--   drop function if exists public.assistant_generate_alerts();
--   drop function if exists public.assistant_alert_candidates();
--   drop function if exists public.assistant_reminder_mark(uuid, text, integer);
--   drop function if exists public.assistant_reminders_sync();
--   drop table if exists public.assistant_reminders;
-- =============================================================================

create table if not exists public.assistant_reminders (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'reminder' check (kind in ('reminder', 'alert')),
  user_id uuid,
  alert_type text,
  alert_key text unique,
  title text not null check (char_length(title) between 1 and 200),
  body text check (body is null or char_length(body) <= 1000),
  due_at timestamptz not null,
  repeat text not null default 'none' check (repeat in ('none', 'daily', 'weekly', 'monthly')),
  phone text,
  customer_name text,
  order_id uuid,
  order_number text,
  status text not null default 'scheduled' check (status in ('scheduled', 'fired', 'done', 'cancelled', 'active', 'resolved')),
  snooze_count integer not null default 0,
  source_message_id uuid,
  created_at timestamptz not null default now(),
  fired_at timestamptz,
  done_at timestamptz,
  resolved_at timestamptz,
  constraint assistant_reminders_kind_owner check ((kind = 'reminder') = (user_id is not null)),
  constraint assistant_reminders_kind_key check ((kind = 'alert') = (alert_key is not null))
);

create index if not exists assistant_reminders_due_idx on public.assistant_reminders (user_id, due_at) where status = 'scheduled';
create index if not exists assistant_reminders_active_alerts_idx on public.assistant_reminders (alert_type) where status = 'active';

alter table public.assistant_reminders enable row level security;
revoke all on public.assistant_reminders from anon, authenticated;

comment on table public.assistant_reminders is 'تذكيرات المساعد المجدولة (reminder) وتنبيهاته التلقائية (alert) لفقاعة جوال المدير';

-- -----------------------------------------------------------------------------
-- الجوال: ما يجب جدولته (تذكيرات الأيام الثلاثة القادمة + الفائتة غير المرنونة) والتنبيهات القائمة.
-- -----------------------------------------------------------------------------
create or replace function public.assistant_reminders_sync()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'المساعد متاح للمدير الأكبر فقط' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'now', now(),
    'reminders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'title', r.title, 'body', r.body, 'dueAt', r.due_at, 'repeat', r.repeat,
        'phone', r.phone, 'customerName', r.customer_name, 'orderId', r.order_id, 'orderNumber', r.order_number
      ) order by r.due_at)
      from public.assistant_reminders r
      where r.kind = 'reminder' and r.user_id = auth.uid() and r.status = 'scheduled'
        and r.due_at < now() + interval '3 days'
    ), '[]'::jsonb),
    'alerts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'type', a.alert_type, 'title', a.title, 'body', a.body, 'since', a.due_at, 'createdAt', a.created_at,
        'phone', a.phone, 'customerName', a.customer_name, 'orderId', a.order_id, 'orderNumber', a.order_number
      ) order by a.due_at)
      from public.assistant_reminders a
      where a.kind = 'alert' and a.status = 'active'
    ), '[]'::jsonb)
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- الجوال يبلّغ: fired (رنّ؛ المتكرر ينتقل لموعده التالي) | done | snooze (p_minutes) | cancel
-- -----------------------------------------------------------------------------
create or replace function public.assistant_reminder_mark(p_id uuid, p_action text, p_minutes integer default 10)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.assistant_reminders%rowtype;
  step interval;
  next_due timestamptz;
  minutes integer := greatest(1, least(coalesce(p_minutes, 10), 1440));
begin
  if not public.is_admin() then
    raise exception 'المساعد متاح للمدير الأكبر فقط' using errcode = '42501';
  end if;
  select * into r from public.assistant_reminders
  where id = p_id and kind = 'reminder' and user_id = auth.uid()
  for update;
  if not found then
    raise exception 'التذكير غير موجود' using errcode = 'P0002';
  end if;

  if p_action = 'fired' then
    -- مكرر بلا أثر: رنة ثانية لنفس الموعد (إعادة محاولة من الجوال) لا تقدّم المتكرر مرتين.
    if r.status = 'scheduled' and r.due_at <= now() + interval '1 minute' then
      if r.repeat = 'none' then
        update public.assistant_reminders set status = 'fired', fired_at = now() where id = r.id;
      else
        step := case r.repeat when 'daily' then interval '1 day' when 'weekly' then interval '7 days' else interval '1 month' end;
        next_due := r.due_at;
        loop
          next_due := next_due + step;
          exit when next_due > now();
        end loop;
        update public.assistant_reminders set due_at = next_due, fired_at = now() where id = r.id;
      end if;
    end if;
  elsif p_action = 'done' then
    update public.assistant_reminders
    set status = case when r.repeat = 'none' then 'done' else r.status end, done_at = now()
    where id = r.id;
  elsif p_action = 'snooze' then
    if r.repeat = 'none' then
      update public.assistant_reminders
      set status = 'scheduled', due_at = now() + make_interval(mins => minutes), snooze_count = r.snooze_count + 1
      where id = r.id;
    else
      -- المتكرر يبقى على موعده القادم؛ التأجيل نسخة لمرة واحدة.
      insert into public.assistant_reminders (kind, user_id, title, body, due_at, phone, customer_name, order_id, order_number, snooze_count, source_message_id)
      values ('reminder', r.user_id, r.title, r.body, now() + make_interval(mins => minutes), r.phone, r.customer_name, r.order_id, r.order_number, 1, r.source_message_id);
    end if;
  elsif p_action = 'cancel' then
    update public.assistant_reminders set status = 'cancelled' where id = r.id;
  else
    raise exception 'إجراء غير معروف: %', p_action using errcode = '22023';
  end if;

  select * into r from public.assistant_reminders where id = p_id;
  return jsonb_build_object('id', r.id, 'status', r.status, 'dueAt', r.due_at);
end;
$$;

revoke all on function public.assistant_reminders_sync() from public, anon;
revoke all on function public.assistant_reminder_mark(uuid, text, integer) from public, anon;
grant execute on function public.assistant_reminders_sync() to authenticated;
grant execute on function public.assistant_reminder_mark(uuid, text, integer) to authenticated;

-- -----------------------------------------------------------------------------
-- التنبيهات: ما ينطبق الآن. المفتاح ثابت ما دام السبب نفسه (أول رسالة بلا رد / الطلب وموعده).
-- -----------------------------------------------------------------------------
create or replace function public.assistant_alert_candidates()
returns table (
  alert_key text, alert_type text, title text, body text, since timestamptz,
  phone text, customer_name text, order_id uuid, order_number text
)
language sql
stable
security definer
set search_path = ''
as $$
  with riyadh as (select (now() at time zone 'Asia/Riyadh')::date as today),
  wa as (
    select m.customer_wa_id,
           max(m.sent_at) filter (where m.direction = 'out') as last_out
    from public.whatsapp_messages m
    where m.sent_at > now() - interval '4 days'
    group by m.customer_wa_id
  ),
  waiting as (
    select w.customer_wa_id,
           min(m.sent_at) as first_in,
           (array_agg(m.body order by m.sent_at desc))[1] as last_body,
           (array_agg(m.customer_name order by m.sent_at desc))[1] as name,
           count(*) as messages
    from wa w
    join public.whatsapp_messages m on m.customer_wa_id = w.customer_wa_id and m.direction = 'in'
      and m.sent_at > coalesce(w.last_out, '-infinity'::timestamptz)
    group by w.customer_wa_id
  )
  select 'wa:' || w.customer_wa_id || ':' || floor(extract(epoch from w.first_in))::bigint,
         'whatsapp_waiting',
         coalesce(nullif(trim(w.name), ''), '+' || w.customer_wa_id) || ' ناطرة رد على واتساب',
         left(coalesce(nullif(trim(w.last_body), ''), 'رسالة بلا نص (صورة أو صوت)'), 300)
           || case when w.messages > 1 then ' (' || w.messages || ' رسائل)' else '' end,
         w.first_in, w.customer_wa_id, nullif(trim(w.name), ''), null::uuid, null::text
  from waiting w
  where w.first_in < now() - interval '3 hours' and w.first_in > now() - interval '3 days'

  union all

  select 'no_tailor:' || o.id || ':' || t.target,
         'no_tailor',
         'الطلب ' || o.order_number || ' ما إله خياط',
         case when t.target = r.today then 'اليوم موعد ' else 'بكرا موعد ' end
           || case when t.target = o.proof_delivery_date then 'البروفا' else 'التسليم' end
           || coalesce(' · ' || nullif(trim(o.client_name), ''), '')
           || case when o.cutter_id is null then ' · ولسا ما انقص' else '' end,
         (t.target::timestamp at time zone 'Asia/Riyadh'),
         o.client_phone, nullif(trim(o.client_name), ''), o.id, o.order_number
  from public.orders o
  cross join riyadh r
  cross join lateral (
    select least(
      case when o.proof_delivery_date between r.today and r.today + 1 then o.proof_delivery_date end,
      case when o.customer_due_date between r.today and r.today + 1 then o.customer_due_date end
    ) as target
  ) t
  where o.deleted_at is null
    and o.status in ('pending', 'in_progress')
    and o.worker_id is null
    and not coalesce(o.is_pre_booking, false)
    and t.target is not null
$$;

create or replace function public.assistant_generate_alerts()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  hour integer := extract(hour from now() at time zone 'Asia/Riyadh');
begin
  -- زال السبب (انرد عليها، صار إله خياط، مضى موعده) ⇒ يُغلق في أي ساعة.
  update public.assistant_reminders a
  set status = 'resolved', resolved_at = now()
  where a.kind = 'alert' and a.status = 'active'
    and not exists (select 1 from public.assistant_alert_candidates() c where c.alert_key = a.alert_key);

  if hour < 9 or hour >= 23 then
    return;
  end if;

  insert into public.assistant_reminders (kind, alert_type, alert_key, title, body, due_at, phone, customer_name, order_id, order_number, status)
  select 'alert', c.alert_type, c.alert_key, c.title, c.body, c.since, c.phone, c.customer_name, c.order_id, c.order_number, 'active'
  from public.assistant_alert_candidates() c
  on conflict (alert_key) do update
    set status = 'active', resolved_at = null
    where public.assistant_reminders.status = 'resolved';
end;
$$;

revoke all on function public.assistant_alert_candidates() from public, anon, authenticated;
revoke all on function public.assistant_generate_alerts() from public, anon, authenticated;

select cron.schedule('assistant-alerts', '*/5 * * * *', 'select public.assistant_generate_alerts()');
