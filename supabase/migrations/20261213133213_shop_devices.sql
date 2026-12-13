-- =============================================================================
-- «أجهزة المحل»: تطبيق أندرويد واحد «ياسمين الشام» (android/yasmin) بدل تطبيقات
-- الطباعة والحضور وجسر واتساب والفقاعة (13 ديسمبر 2026).
--
-- • المدير الأكبر يضيف جهازاً من الموقع ⇒ رمز ربط (8 أحرف، 30 دقيقة) يُكتب بالتطبيق.
-- • التطبيق يتصل كل دقيقة (shop_device_sync): يرسل حالته، ويستلم المهام المطلوبة
--   منه وأوامر لمرة واحدة (ربط محطة طباعة، فحص تحديث).
-- • «ربط محطة طباعة» من الموقع: يولّد رمز إقران جديداً للمحطة الموجودة (نفس
--   rotate_*_print_station_secret ⇒ التطبيق القديم يتوقف فوراً) ويرسله للجهاز،
--   فلا يُنسخ الرمز ولا يمر عبر المتصفح.
--
-- كل شيء في المخطط private (غير مكشوف عبر REST)، والوصول عبر دوال SECURITY DEFINER:
--   للمدير الأكبر: shop_devices_list / shop_device_create / shop_device_new_pairing_code /
--                  shop_device_rename / shop_device_set_task / shop_device_delete /
--                  shop_device_request_update / shop_device_assign_print_station
--   للتطبيق (anon):  shop_device_pair / shop_device_sync / shop_device_set_task_self
-- =============================================================================

begin;

create table if not exists private.shop_devices (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  secret_hash bytea,
  pairing_code_hash bytea,
  pairing_expires_at timestamptz,
  tasks jsonb not null default '{}'::jsonb,
  report jsonb not null default '{}'::jsonb,
  commands jsonb not null default '[]'::jsonb,
  app_version_code integer,
  app_version_name text,
  device_model text,
  android_version text,
  last_seen_at timestamptz,
  paired_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);

create unique index if not exists shop_devices_pairing_code_hash_key
  on private.shop_devices (pairing_code_hash)
  where pairing_code_hash is not null;

-- محاولات ربط فاشلة: سقف عام يمنع تخمين الرموز.
create table if not exists private.shop_device_pair_failures (
  id bigint generated always as identity primary key,
  failed_at timestamptz not null default clock_timestamp()
);
create index if not exists shop_device_pair_failures_failed_at_idx
  on private.shop_device_pair_failures (failed_at);

alter table private.shop_devices enable row level security;
alter table private.shop_device_pair_failures enable row level security;
revoke all on private.shop_devices from public, anon, authenticated;
revoke all on private.shop_device_pair_failures from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- مساعدات
-- -----------------------------------------------------------------------------

create or replace function private.shop_device_task_keys()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['tailoring_print', 'alteration_print', 'attendance', 'whatsapp', 'bubble']::text[];
$$;

-- رمز ربط: 8 أحرف بلا الأحرف المتشابهة (0/O، 1/I/L).
create or replace function private.shop_device_new_code()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_alphabet constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  v_bytes bytea := extensions.gen_random_bytes(8);
  v_code text := '';
  i integer;
begin
  for i in 0..7 loop
    v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, i) % 31) + 1, 1);
  end loop;
  return v_code;
end;
$$;

create or replace function private.shop_device_normalize_code(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
$$;

-- صف الجهاز بعد التحقق من سرّه، أو خطأ عام.
create or replace function private.require_shop_device(p_device_id uuid, p_secret text)
returns private.shop_devices
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_device private.shop_devices%rowtype;
begin
  if p_device_id is null or p_secret is null or char_length(p_secret) < 32 or char_length(p_secret) > 256 then
    raise exception using errcode = '28000', message = 'shop_device_unauthorized';
  end if;
  select * into v_device
  from private.shop_devices as d
  where d.id = p_device_id
    and d.secret_hash is not null
    and d.secret_hash = private.hash_print_station_secret(p_secret)
  for update;
  if not found then
    raise exception using errcode = '28000', message = 'shop_device_unauthorized';
  end if;
  return v_device;
end;
$$;

create or replace function private.shop_device_json(p_device private.shop_devices)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_device.id,
    'name', p_device.name,
    'linked', p_device.secret_hash is not null,
    'pairing_pending', p_device.pairing_code_hash is not null and p_device.pairing_expires_at > clock_timestamp(),
    'pairing_expires_at', p_device.pairing_expires_at,
    'tasks', p_device.tasks,
    'report', p_device.report,
    'pending_commands', jsonb_array_length(p_device.commands),
    'app_version_code', p_device.app_version_code,
    'app_version_name', p_device.app_version_name,
    'device_model', p_device.device_model,
    'android_version', p_device.android_version,
    'last_seen_at', p_device.last_seen_at,
    'paired_at', p_device.paired_at,
    'created_at', p_device.created_at
  );
$$;

-- يضيف أمراً لمرة واحدة (يستبدل أمراً سابقاً من نفس النوع والمهمة).
create or replace function private.shop_device_push_command(p_device_id uuid, p_command jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_command jsonb := p_command
    || jsonb_build_object(
      'id', gen_random_uuid(),
      'created_at', clock_timestamp(),
      'expires_at', clock_timestamp() + interval '2 hours'
    );
begin
  update private.shop_devices as d
  set commands = coalesce((
        select jsonb_agg(c)
        from jsonb_array_elements(d.commands) as c
        where not (
          c->>'type' = p_command->>'type'
          and coalesce(c->>'task', '') = coalesce(p_command->>'task', '')
        )
          and (c->>'expires_at')::timestamptz > clock_timestamp()
      ), '[]'::jsonb) || jsonb_build_array(v_command),
      updated_at = clock_timestamp()
  where d.id = p_device_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'shop_device_not_found';
  end if;
end;
$$;

revoke all on function private.shop_device_task_keys() from public, anon, authenticated;
revoke all on function private.shop_device_new_code() from public, anon, authenticated;
revoke all on function private.shop_device_normalize_code(text) from public, anon, authenticated;
revoke all on function private.require_shop_device(uuid, text) from public, anon, authenticated;
revoke all on function private.shop_device_json(private.shop_devices) from public, anon, authenticated;
revoke all on function private.shop_device_push_command(uuid, jsonb) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- للمدير الأكبر (من الموقع)
-- -----------------------------------------------------------------------------

create or replace function public.shop_devices_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_active_admin();
  return coalesce((
    select jsonb_agg(private.shop_device_json(d) order by d.created_at)
    from private.shop_devices as d
  ), '[]'::jsonb);
end;
$$;

create or replace function public.shop_device_create(p_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin uuid := private.require_active_admin();
  v_code text;
  v_device private.shop_devices%rowtype;
begin
  if p_name is null or char_length(btrim(p_name)) not between 1 and 60 then
    raise exception using errcode = '22023', message = 'shop_device_invalid_name';
  end if;
  loop
    v_code := private.shop_device_new_code();
    exit when not exists (
      select 1 from private.shop_devices as d
      where d.pairing_code_hash = private.hash_print_station_secret(v_code)
    );
  end loop;
  insert into private.shop_devices (name, pairing_code_hash, pairing_expires_at, created_by)
  values (btrim(p_name), private.hash_print_station_secret(v_code), clock_timestamp() + interval '30 minutes', v_admin)
  returning * into v_device;
  return jsonb_build_object('device', private.shop_device_json(v_device), 'pairing_code', v_code);
end;
$$;

-- رمز جديد لجهاز موجود (تطبيق انمسح وانركّب من جديد، أو جهاز بديل). يفك ربط الجهاز الحالي فوراً.
create or replace function public.shop_device_new_pairing_code(p_device_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_code text;
  v_device private.shop_devices%rowtype;
begin
  perform private.require_active_admin();
  loop
    v_code := private.shop_device_new_code();
    exit when not exists (
      select 1 from private.shop_devices as d
      where d.pairing_code_hash = private.hash_print_station_secret(v_code)
    );
  end loop;
  update private.shop_devices as d
  set secret_hash = null,
      pairing_code_hash = private.hash_print_station_secret(v_code),
      pairing_expires_at = clock_timestamp() + interval '30 minutes',
      commands = '[]'::jsonb,
      updated_at = clock_timestamp()
  where d.id = p_device_id
  returning * into v_device;
  if not found then
    raise exception using errcode = 'P0002', message = 'shop_device_not_found';
  end if;
  return jsonb_build_object('device', private.shop_device_json(v_device), 'pairing_code', v_code);
end;
$$;

create or replace function public.shop_device_rename(p_device_id uuid, p_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_device private.shop_devices%rowtype;
begin
  perform private.require_active_admin();
  if p_name is null or char_length(btrim(p_name)) not between 1 and 60 then
    raise exception using errcode = '22023', message = 'shop_device_invalid_name';
  end if;
  update private.shop_devices as d
  set name = btrim(p_name), updated_at = clock_timestamp()
  where d.id = p_device_id
  returning * into v_device;
  if not found then
    raise exception using errcode = 'P0002', message = 'shop_device_not_found';
  end if;
  return private.shop_device_json(v_device);
end;
$$;

create or replace function public.shop_device_set_task(p_device_id uuid, p_task text, p_enabled boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_device private.shop_devices%rowtype;
begin
  perform private.require_active_admin();
  if p_task is null or not (p_task = any (private.shop_device_task_keys())) or p_enabled is null then
    raise exception using errcode = '22023', message = 'shop_device_invalid_task';
  end if;
  update private.shop_devices as d
  set tasks = d.tasks || jsonb_build_object(p_task, p_enabled),
      updated_at = clock_timestamp()
  where d.id = p_device_id
  returning * into v_device;
  if not found then
    raise exception using errcode = 'P0002', message = 'shop_device_not_found';
  end if;
  return private.shop_device_json(v_device);
end;
$$;

create or replace function public.shop_device_delete(p_device_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.require_active_admin();
  delete from private.shop_devices as d where d.id = p_device_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'shop_device_not_found';
  end if;
end;
$$;

create or replace function public.shop_device_request_update(p_device_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.require_active_admin();
  perform private.shop_device_push_command(p_device_id, jsonb_build_object('type', 'check_update'));
end;
$$;

-- يربط مهمة الطباعة على الجهاز بمحطة موجودة: رمز إقران جديد للمحطة (القديم يتوقف فوراً)
-- يُرسل للجهاز كأمر لمرة واحدة، ومعه تشغيل المهمة.
create or replace function public.shop_device_assign_print_station(
  p_device_id uuid,
  p_branch text,
  p_station_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_task text;
  v_device private.shop_devices%rowtype;
begin
  perform private.require_active_admin();
  if p_branch = 'tailoring' then
    v_task := 'tailoring_print';
  elsif p_branch = 'alterations' then
    v_task := 'alteration_print';
  else
    raise exception using errcode = '22023', message = 'shop_device_invalid_branch';
  end if;
  if not exists (select 1 from private.shop_devices as d where d.id = p_device_id and d.secret_hash is not null) then
    raise exception using errcode = 'P0002', message = 'shop_device_not_linked';
  end if;

  if p_branch = 'tailoring' then
    v_result := private.rotate_tailoring_print_station_secret_impl(p_station_id);
  else
    v_result := private.rotate_alterations_print_station_secret_impl(p_station_id);
  end if;

  perform private.shop_device_push_command(p_device_id, jsonb_build_object(
    'type', 'pair_station',
    'task', v_task,
    'code', v_result->>'pairing_code',
    'station_name', v_result->'station'->>'name'
  ));

  update private.shop_devices as d
  set tasks = d.tasks || jsonb_build_object(v_task, true),
      updated_at = clock_timestamp()
  where d.id = p_device_id
  returning * into v_device;

  return jsonb_build_object('device', private.shop_device_json(v_device), 'station', v_result->'station');
end;
$$;

-- -----------------------------------------------------------------------------
-- للتطبيق على الجهاز (مفتاح anon + سر الجهاز)
-- -----------------------------------------------------------------------------

create or replace function public.shop_device_pair(p_code text, p_info jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_code text := private.shop_device_normalize_code(p_code);
  v_secret text;
  v_device private.shop_devices%rowtype;
begin
  delete from private.shop_device_pair_failures as f where f.failed_at < clock_timestamp() - interval '1 day';
  if (select count(*) from private.shop_device_pair_failures as f
      where f.failed_at > clock_timestamp() - interval '10 minutes') >= 30 then
    return jsonb_build_object('error', 'rate_limited');
  end if;

  -- فشل الرمز يُرجَع كنتيجة لا كاستثناء: الاستثناء كان يلغي تسجيل المحاولة الفاشلة نفسها.
  if char_length(v_code) <> 8 then
    insert into private.shop_device_pair_failures default values;
    return jsonb_build_object('error', 'invalid_code');
  end if;

  v_secret := pg_catalog.encode(extensions.gen_random_bytes(32), 'hex');
  update private.shop_devices as d
  set secret_hash = private.hash_print_station_secret(v_secret),
      pairing_code_hash = null,
      pairing_expires_at = null,
      paired_at = clock_timestamp(),
      last_seen_at = clock_timestamp(),
      device_model = left(coalesce(p_info->>'model', ''), 80),
      android_version = left(coalesce(p_info->>'android', ''), 20),
      app_version_code = case when (p_info->>'versionCode') ~ '^\d{1,9}$' then (p_info->>'versionCode')::integer end,
      app_version_name = left(coalesce(p_info->>'versionName', ''), 30),
      updated_at = clock_timestamp()
  where d.pairing_code_hash = private.hash_print_station_secret(v_code)
    and d.pairing_expires_at > clock_timestamp()
  returning * into v_device;

  if not found then
    insert into private.shop_device_pair_failures default values;
    return jsonb_build_object('error', 'invalid_code');
  end if;

  return jsonb_build_object(
    'device_id', v_device.id,
    'secret', v_secret,
    'name', v_device.name,
    'tasks', v_device.tasks
  );
end;
$$;

-- كل دقيقة: الحالة ⇒ الموقع، والمهام والأوامر ⇒ الجهاز.
-- p_report.acked = معرّفات الأوامر اللي نفّذها الجهاز (تنحذف قبل الرد)، فأمر ضاع رده بيرجع.
create or replace function public.shop_device_sync(p_device_id uuid, p_secret text, p_report jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_device private.shop_devices%rowtype := private.require_shop_device(p_device_id, p_secret);
  v_report jsonb := coalesce(p_report, '{}'::jsonb);
  v_acked jsonb := case when jsonb_typeof(v_report->'acked') = 'array' then v_report->'acked' else '[]'::jsonb end;
begin
  if pg_column_size(v_report) > 32768 then
    v_report := jsonb_build_object('error', 'report_too_large');
  end if;

  update private.shop_devices as d
  set report = v_report - 'acked',
      last_seen_at = clock_timestamp(),
      app_version_code = case when (v_report->>'versionCode') ~ '^\d{1,9}$' then (v_report->>'versionCode')::integer else d.app_version_code end,
      app_version_name = coalesce(left(v_report->>'versionName', 30), d.app_version_name),
      device_model = coalesce(left(v_report->>'model', 80), d.device_model),
      android_version = coalesce(left(v_report->>'android', 20), d.android_version),
      commands = coalesce((
        select jsonb_agg(c)
        from jsonb_array_elements(d.commands) as c
        where not (v_acked ? (c->>'id'))
          and (c->>'expires_at')::timestamptz > clock_timestamp()
      ), '[]'::jsonb)
  where d.id = v_device.id
  returning * into v_device;

  return jsonb_build_object(
    'name', v_device.name,
    'tasks', v_device.tasks,
    'commands', v_device.commands,
    'server_time', clock_timestamp()
  );
end;
$$;

-- تشغيل/إطفاء مهمة من شاشة التطبيق نفسه (الموقع يبقى المرجع).
create or replace function public.shop_device_set_task_self(
  p_device_id uuid,
  p_secret text,
  p_task text,
  p_enabled boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_device private.shop_devices%rowtype := private.require_shop_device(p_device_id, p_secret);
begin
  if p_task is null or not (p_task = any (private.shop_device_task_keys())) or p_enabled is null then
    raise exception using errcode = '22023', message = 'shop_device_invalid_task';
  end if;
  update private.shop_devices as d
  set tasks = d.tasks || jsonb_build_object(p_task, p_enabled),
      updated_at = clock_timestamp()
  where d.id = v_device.id
  returning * into v_device;
  return jsonb_build_object('tasks', v_device.tasks);
end;
$$;

-- -----------------------------------------------------------------------------
-- الصلاحيات
-- -----------------------------------------------------------------------------

revoke all on function public.shop_devices_list() from public, anon;
revoke all on function public.shop_device_create(text) from public, anon;
revoke all on function public.shop_device_new_pairing_code(uuid) from public, anon;
revoke all on function public.shop_device_rename(uuid, text) from public, anon;
revoke all on function public.shop_device_set_task(uuid, text, boolean) from public, anon;
revoke all on function public.shop_device_delete(uuid) from public, anon;
revoke all on function public.shop_device_request_update(uuid) from public, anon;
revoke all on function public.shop_device_assign_print_station(uuid, text, uuid) from public, anon;
grant execute on function public.shop_devices_list() to authenticated;
grant execute on function public.shop_device_create(text) to authenticated;
grant execute on function public.shop_device_new_pairing_code(uuid) to authenticated;
grant execute on function public.shop_device_rename(uuid, text) to authenticated;
grant execute on function public.shop_device_set_task(uuid, text, boolean) to authenticated;
grant execute on function public.shop_device_delete(uuid) to authenticated;
grant execute on function public.shop_device_request_update(uuid) to authenticated;
grant execute on function public.shop_device_assign_print_station(uuid, text, uuid) to authenticated;

revoke all on function public.shop_device_pair(text, jsonb) from public;
revoke all on function public.shop_device_sync(uuid, text, jsonb) from public;
revoke all on function public.shop_device_set_task_self(uuid, text, text, boolean) from public;
grant execute on function public.shop_device_pair(text, jsonb) to anon, authenticated;
grant execute on function public.shop_device_sync(uuid, text, jsonb) to anon, authenticated;
grant execute on function public.shop_device_set_task_self(uuid, text, text, boolean) to anon, authenticated;

commit;
