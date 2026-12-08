-- «مين أنت؟» على تابلت الورشة المشترك — المرحلة 1 من docs/quality-supervisor/PLAN.md (8 ديسمبر 2026).
--
-- المشكلة: تابلت الورشة داخل بحساب واحد (arman) ويستعمله ثلاثة، فكل اختبار جودة يُسجَّل باسمه
-- مهما كان من أجراه. الحل: الجهاز يُسجَّل مرة واحدة كـ«تابلت ورشة»، وعند كل فتح أو رجوع بعد غياب
-- تظهر شاشة «مين أنت؟»، والاختيار يبدّل جلسة Supabase فعلياً إلى حساب المختار.
--
-- قرار المالك (8 ديسمبر 2026): الاسم فقط بلا رقم سري. الرقم السري مبني كاملاً لكنه مطفأ
-- (workshop_devices.require_pin = false) ويُشغَّل لكل جهاز من إدارة العمال.
--
-- 1) workshop_devices         الأجهزة المشتركة. يُحفظ على الجهاز رمز عشوائي، وهنا بصمته (sha256) فقط.
-- 2) workshop_device_members  من يظهر على شاشة كل جهاز وترتيبه واسمه المعروض.
-- 3) staff_pins               بصمة الرقم السري (bcrypt) وعدّاد المحاولات والقفل.
-- 4) workshop_identity_log    كل اختيار وتبديل وقفل وخطأ رقم وتسجيل/إلغاء جهاز.
-- 5) workshop_pin_set / workshop_pin_check: الرقم لا يُقارَن إلا داخل القاعدة، والعدّ والقفل ذرّيان.
--
-- الوصول: RLS مفعّل بلا أي سياسة، وكل الصلاحيات مسحوبة من anon و authenticated.
-- لا يقرأ المتصفح هذه الجداول أبداً؛ القراءة والكتابة من مسارات الخادم بمفتاح الخدمة
-- (src/app/api/workshop-device/*). أسماء الأعمدة token_hash و pin_hash محجوبة أصلاً في
-- assistant_readonly_query (نمط token|hash).
--
-- التراجع:
--   drop function if exists public.workshop_pin_check(uuid, text, integer, integer);
--   drop function if exists public.workshop_pin_set(uuid, text, uuid);
--   drop table if exists public.workshop_identity_log;
--   drop table if exists public.staff_pins;
--   drop table if exists public.workshop_device_members;
--   drop table if exists public.workshop_devices;

begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1) الأجهزة المشتركة
-- ---------------------------------------------------------------------------
create table if not exists public.workshop_devices (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  -- sha256 (hex) للرمز العشوائي المحفوظ في localStorage على الجهاز. الرمز نفسه لا يُحفظ هنا.
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  is_active boolean not null default true,
  -- قرار المالك: الاسم فقط. يُشغَّل من إدارة العمال متى أراد.
  require_pin boolean not null default false,
  -- قفل بعد هذه الدقائق بلا لمس
  idle_lock_minutes integer not null default 5 check (idle_lock_minutes between 1 and 120),
  -- قفل عند الرجوع بعد أن بقي الموقع بالخلفية أو الشاشة مطفأة هذه الدقائق
  background_lock_minutes integer not null default 2 check (background_lock_minutes between 1 and 120),
  registered_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);

comment on table public.workshop_devices is
  'أجهزة الورشة المشتركة التي تعرض شاشة «مين أنت؟». للخادم فقط (لا تُقرأ من المتصفح).';
comment on column public.workshop_devices.token_hash is
  'بصمة sha256 لرمز الجهاز. من يملك الرمز يستطيع الدخول باسم أي عضو في الجهاز، فلا يُحفظ إلا مبصوماً.';

-- ---------------------------------------------------------------------------
-- 2) أعضاء كل جهاز
-- ---------------------------------------------------------------------------
create table if not exists public.workshop_device_members (
  device_id uuid not null references public.workshop_devices(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  sort_order integer not null default 0,
  -- الاسم على البطاقة (مثلاً «أرمان» بدل arman). فارغ = users.full_name.
  display_name text check (display_name is null or char_length(btrim(display_name)) between 1 and 40),
  created_at timestamptz not null default now(),
  primary key (device_id, user_id)
);

create index if not exists workshop_device_members_user_idx on public.workshop_device_members (user_id);

comment on table public.workshop_device_members is
  'من يظهر على شاشة «مين أنت؟» في كل جهاز. الخادم يرفض أي عضو ليس عاملاً فعّالاً (لا مدير أكبر).';

-- ---------------------------------------------------------------------------
-- 3) الأرقام السرية (4 أرقام)
-- ---------------------------------------------------------------------------
create table if not exists public.staff_pins (
  user_id uuid primary key references public.users(id) on delete cascade,
  pin_hash text not null,
  failed_attempts integer not null default 0 check (failed_attempts >= 0),
  locked_until timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.users(id) on delete set null
);

comment on table public.staff_pins is
  'بصمة الرقم السري لشاشة «مين أنت؟» وعدّاد المحاولات الخاطئة. للخادم فقط.';

-- ---------------------------------------------------------------------------
-- 4) سجل الهوية
-- ---------------------------------------------------------------------------
create table if not exists public.workshop_identity_log (
  id bigint generated always as identity primary key,
  device_id uuid references public.workshop_devices(id) on delete set null,
  -- صاحب الحدث: من اختير، أو من كان داخلاً وقت القفل، أو من ضُبط رقمه
  user_id uuid references public.users(id) on delete set null,
  -- من كان داخلاً قبل الاختيار (كما أبلغ به الجهاز)
  previous_user_id uuid references public.users(id) on delete set null,
  event text not null check (event in (
    'device_registered', 'device_updated', 'device_revoked',
    'opened',            -- فُتح الموقع على الجهاز وظهرت الشاشة
    'select',            -- اختار اسماً وصدرت له جلسة (دخول أو تبديل)
    'unlock',            -- نفس الشخص رجع بعد قفل (بلا جلسة جديدة)
    'pin_failed', 'pin_locked',
    'locked_idle', 'locked_background', 'locked_manual',
    'rejected',          -- طلب مرفوض: ليس عضواً، حساب موقوف، بلا رقم مضبوط…
    'pin_set', 'pin_cleared'
  )),
  detail text check (detail is null or char_length(detail) <= 300),
  -- من نفّذ إجراءً إدارياً (تسجيل جهاز، ضبط رقم)
  actor_id uuid references public.users(id) on delete set null,
  user_agent text check (user_agent is null or char_length(user_agent) <= 300),
  created_at timestamptz not null default now()
);

create index if not exists workshop_identity_log_created_idx on public.workshop_identity_log (created_at desc);
create index if not exists workshop_identity_log_device_idx on public.workshop_identity_log (device_id, created_at desc);
create index if not exists workshop_identity_log_user_idx on public.workshop_identity_log (user_id, created_at desc);

comment on table public.workshop_identity_log is
  'كل ما يحدث على شاشة «مين أنت؟»: اختيار، تبديل، قفل، خطأ رقم، تسجيل جهاز. للخادم فقط.';

-- ---------------------------------------------------------------------------
-- RLS: مفعّل بلا سياسات ⇒ لا قراءة ولا كتابة إلا بمفتاح الخدمة
-- ---------------------------------------------------------------------------
alter table public.workshop_devices enable row level security;
alter table public.workshop_device_members enable row level security;
alter table public.staff_pins enable row level security;
alter table public.workshop_identity_log enable row level security;

revoke all on public.workshop_devices from anon, authenticated;
revoke all on public.workshop_device_members from anon, authenticated;
revoke all on public.staff_pins from anon, authenticated;
revoke all on public.workshop_identity_log from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5) الرقم السري: الضبط والتحقق داخل القاعدة
-- ---------------------------------------------------------------------------
create or replace function public.workshop_pin_set(p_user_id uuid, p_pin text, p_by uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_pin is null or p_pin !~ '^[0-9]{4}$' then
    raise exception 'pin must be exactly 4 digits' using errcode = '22023';
  end if;

  insert into public.staff_pins (user_id, pin_hash, failed_attempts, locked_until, updated_at, updated_by)
  values (p_user_id, extensions.crypt(p_pin, extensions.gen_salt('bf', 8)), 0, null, now(), p_by)
  on conflict (user_id) do update
    set pin_hash = excluded.pin_hash,
        failed_attempts = 0,
        locked_until = null,
        updated_at = now(),
        updated_by = excluded.updated_by;
end;
$$;

-- يرجع: ok | no_pin | wrong | locked_now (هذه المحاولة أقفلته) | locked (مقفول من قبل)
-- القفل: p_max_attempts محاولات خاطئة متتالية ⇒ قفل p_lock_minutes دقيقة. الصف يُقفل (for update)
-- فلا تتجاوز المحاولات المتوازية العدّ.
create or replace function public.workshop_pin_check(
  p_user_id uuid,
  p_pin text,
  p_max_attempts integer default 5,
  p_lock_minutes integer default 5
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.staff_pins%rowtype;
  v_attempts integer;
  v_locked_until timestamptz;
begin
  select * into v_row from public.staff_pins where user_id = p_user_id for update;
  if not found then
    return jsonb_build_object('status', 'no_pin');
  end if;

  if v_row.locked_until is not null and v_row.locked_until > now() then
    return jsonb_build_object('status', 'locked', 'locked_until', v_row.locked_until);
  end if;

  if p_pin is not null and p_pin ~ '^[0-9]{4}$'
     and v_row.pin_hash = extensions.crypt(p_pin, v_row.pin_hash) then
    update public.staff_pins
       set failed_attempts = 0, locked_until = null
     where user_id = p_user_id;
    return jsonb_build_object('status', 'ok');
  end if;

  -- قفل سابق انتهى ⇒ العدّ يبدأ من جديد
  v_attempts := case when v_row.locked_until is not null then 1 else v_row.failed_attempts + 1 end;

  if v_attempts >= greatest(coalesce(p_max_attempts, 5), 1) then
    v_locked_until := now() + make_interval(mins => greatest(coalesce(p_lock_minutes, 5), 1));
    update public.staff_pins
       set failed_attempts = 0, locked_until = v_locked_until
     where user_id = p_user_id;
    return jsonb_build_object('status', 'locked_now', 'locked_until', v_locked_until);
  end if;

  update public.staff_pins
     set failed_attempts = v_attempts, locked_until = null
   where user_id = p_user_id;
  return jsonb_build_object(
    'status', 'wrong',
    'attempts_left', greatest(coalesce(p_max_attempts, 5), 1) - v_attempts
  );
end;
$$;

revoke all on function public.workshop_pin_set(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.workshop_pin_check(uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.workshop_pin_set(uuid, text, uuid) to service_role;
grant execute on function public.workshop_pin_check(uuid, text, integer, integer) to service_role;

commit;
