-- «مين أنت؟» لأجهزة حساب المدير الأكبر (10 ديسمبر 2026).
--
-- المشكلة (المالك): حساب المدير الأكبر مفتوح على أجهزة كثيرة، ولا يُعرف من وراء كل جهاز.
-- الحل: كل جهاز داخل بحساب admin — غير تابلت الورشة وإيبادات الاستقبال (أجهزة workshop_devices) —
-- يُسأل «مين أنت؟» بخمسة خيارات: وليد، عبد الرحمن، المشغل النسائي، المدير ابو خالد، خالد.
--   • السؤال يطلع مرتين بيومين مختلفين (بتوقيت الرياض).
--   • تطابقت الإجابتان ⇒ يُعتمد الجهاز لصاحبها، ومن بعدها كل دخول بحساب admin على هذا الجهاز
--     يتحوّل تلقائياً لحساب صاحبه.
--   • ما تطابقتا ⇒ تُمسح الإجابتان ويُعاد السؤال مرتين من جديد (من اليوم التالي).
--
-- الجهاز يحمل مفتاحاً عشوائياً في localStorage، وهنا بصمته (sha256) فقط.
-- الوصول: RLS بلا سياسات وكل الصلاحيات مسحوبة من anon و authenticated — الخادم وحده
-- (src/app/api/admin-identity/) يقرأ ويكتب بمفتاح الخدمة، بعد التحقق أن المتصل مدير أكبر.
--
-- التراجع:
--   drop function if exists public.admin_identity_answer(text, uuid, uuid, text);
--   drop table if exists public.admin_identity_log;
--   drop table if exists public.admin_identity_devices;

begin;
set local lock_timeout = '5s';

create table if not exists public.admin_identity_devices (
  id uuid primary key default gen_random_uuid(),
  device_hash text not null unique check (device_hash ~ '^[0-9a-f]{64}$'),
  -- الإجابة الأولى بانتظار التأكيد
  pending_user_id uuid references public.users(id) on delete set null,
  pending_at timestamptz,
  -- آخر إجابة (أولى أو ثانية): السؤال التالي لا يطلع إلا بيوم أحدث منها بتوقيت الرياض
  last_answer_at timestamptz,
  -- صاحب الجهاز بعد تطابق الإجابتين
  confirmed_user_id uuid references public.users(id) on delete set null,
  confirmed_at timestamptz,
  mismatch_count integer not null default 0 check (mismatch_count >= 0),
  -- حساب الأدمن الذي كان داخلاً آخر مرة على الجهاز
  last_signed_in_user_id uuid references public.users(id) on delete set null,
  user_agent text check (user_agent is null or char_length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_seen_at timestamptz
);

comment on table public.admin_identity_devices is
  'أجهزة داخلة بحساب المدير الأكبر وسؤال «مين أنت؟» عليها: إجابتان بيومين مختلفين متطابقتان ⇒ الجهاز لصاحبه. للخادم فقط.';

create table if not exists public.admin_identity_log (
  id bigint generated always as identity primary key,
  device_id uuid references public.admin_identity_devices(id) on delete cascade,
  event text not null check (event in (
    'first',     -- الإجابة الأولى
    'match',     -- الثانية طابقت الأولى ⇒ اعتُمد الجهاز
    'mismatch',  -- الثانية خالفت الأولى ⇒ يُعاد السؤال مرتين
    'switch',    -- دخل بحساب admin فتحوّل لحساب صاحب الجهاز
    'reset'      -- المالك مسح الجهاز من إدارة العمال ⇒ يُسأل من جديد
  )),
  -- الاسم المختار في هذه الإجابة، أو صاحب الجهاز عند التحويل
  chosen_user_id uuid references public.users(id) on delete set null,
  -- الإجابة السابقة (عند match / mismatch)
  previous_user_id uuid references public.users(id) on delete set null,
  -- حساب الأدمن الداخل وقتها، أو من مسح الجهاز
  signed_in_user_id uuid references public.users(id) on delete set null,
  user_agent text check (user_agent is null or char_length(user_agent) <= 300),
  created_at timestamptz not null default now()
);

create index if not exists admin_identity_log_device_idx on public.admin_identity_log (device_id, created_at desc);
create index if not exists admin_identity_log_created_idx on public.admin_identity_log (created_at desc);

comment on table public.admin_identity_log is
  'كل إجابة على «مين أنت؟» في أجهزة المدير الأكبر، وكل تحويل وكل مسح. للخادم فقط.';

alter table public.admin_identity_devices enable row level security;
alter table public.admin_identity_log enable row level security;
revoke all on public.admin_identity_devices from anon, authenticated;
revoke all on public.admin_identity_log from anon, authenticated;

-- إجابة واحدة، ذرّية (الصف مقفول for update فلا تتسابق إجابتان من تبويبين).
-- يرجع: { state: 'confirmed', user_id } | { state: 'wait', step: 1 | 'mismatch' | 'same_day' }
create or replace function public.admin_identity_answer(
  p_device_hash text,
  p_user_id uuid,
  p_signed_in_user_id uuid,
  p_user_agent text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.admin_identity_devices%rowtype;
  v_today date := (now() at time zone 'Asia/Riyadh')::date;
  v_ua text := left(p_user_agent, 300);
begin
  if p_device_hash is null or p_device_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'bad device hash' using errcode = '22023';
  end if;
  if not exists (select 1 from public.users where id = p_user_id and is_active) then
    raise exception 'unknown user' using errcode = '22023';
  end if;

  insert into public.admin_identity_devices (device_hash, user_agent, last_signed_in_user_id, last_seen_at)
  values (p_device_hash, v_ua, p_signed_in_user_id, now())
  on conflict (device_hash) do nothing;

  select * into v_row from public.admin_identity_devices where device_hash = p_device_hash for update;

  if v_row.confirmed_user_id is not null then
    return jsonb_build_object('state', 'confirmed', 'user_id', v_row.confirmed_user_id);
  end if;

  -- إجابة واحدة باليوم: الثانية لازم تكون بيوم مختلف
  if v_row.last_answer_at is not null
     and (v_row.last_answer_at at time zone 'Asia/Riyadh')::date >= v_today then
    return jsonb_build_object('state', 'wait', 'step', 'same_day');
  end if;

  if v_row.pending_user_id is null then
    update public.admin_identity_devices
       set pending_user_id = p_user_id, pending_at = now(), last_answer_at = now(),
           last_signed_in_user_id = p_signed_in_user_id, user_agent = coalesce(v_ua, user_agent),
           updated_at = now(), last_seen_at = now()
     where id = v_row.id;
    insert into public.admin_identity_log (device_id, event, chosen_user_id, signed_in_user_id, user_agent)
    values (v_row.id, 'first', p_user_id, p_signed_in_user_id, v_ua);
    return jsonb_build_object('state', 'wait', 'step', 1);
  end if;

  if v_row.pending_user_id = p_user_id then
    update public.admin_identity_devices
       set confirmed_user_id = p_user_id, confirmed_at = now(),
           pending_user_id = null, pending_at = null, last_answer_at = now(),
           last_signed_in_user_id = p_signed_in_user_id, user_agent = coalesce(v_ua, user_agent),
           updated_at = now(), last_seen_at = now()
     where id = v_row.id;
    insert into public.admin_identity_log (device_id, event, chosen_user_id, previous_user_id, signed_in_user_id, user_agent)
    values (v_row.id, 'match', p_user_id, v_row.pending_user_id, p_signed_in_user_id, v_ua);
    return jsonb_build_object('state', 'confirmed', 'user_id', p_user_id);
  end if;

  update public.admin_identity_devices
     set pending_user_id = null, pending_at = null, last_answer_at = now(),
         mismatch_count = mismatch_count + 1,
         last_signed_in_user_id = p_signed_in_user_id, user_agent = coalesce(v_ua, user_agent),
         updated_at = now(), last_seen_at = now()
   where id = v_row.id;
  insert into public.admin_identity_log (device_id, event, chosen_user_id, previous_user_id, signed_in_user_id, user_agent)
  values (v_row.id, 'mismatch', p_user_id, v_row.pending_user_id, p_signed_in_user_id, v_ua);
  return jsonb_build_object('state', 'wait', 'step', 'mismatch');
end;
$$;

revoke all on function public.admin_identity_answer(text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_identity_answer(text, uuid, uuid, text) to service_role;

commit;
