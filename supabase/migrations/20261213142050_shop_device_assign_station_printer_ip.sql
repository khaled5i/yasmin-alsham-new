-- ربط محطة طباعة بجهاز من «أجهزة المحل»: الأمر يحمل كمان آخر عنوان طابعة بلّغت عنه المحطة،
-- حتى ما يضطر حدا يكتبه يدويًا على التابلت الجديد (الافتراضي بالتطبيق هو عنوان طابعة التفصيل).
-- (منطبقة على القاعدة الحية بنفس الاسم والرقم.)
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
  v_printer_ip text;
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

  select s.printer_ip into v_printer_ip
  from private.print_station_devices as s
  where s.id = p_station_id;

  if p_branch = 'tailoring' then
    v_result := private.rotate_tailoring_print_station_secret_impl(p_station_id);
  else
    v_result := private.rotate_alterations_print_station_secret_impl(p_station_id);
  end if;

  perform private.shop_device_push_command(p_device_id, jsonb_build_object(
    'type', 'pair_station',
    'task', v_task,
    'code', v_result->>'pairing_code',
    'station_name', v_result->'station'->>'name',
    'printer_ip', nullif(v_printer_ip, '')
  ));

  update private.shop_devices as d
  set tasks = d.tasks || jsonb_build_object(v_task, true),
      updated_at = clock_timestamp()
  where d.id = p_device_id
  returning * into v_device;

  return jsonb_build_object('device', private.shop_device_json(v_device), 'station', v_result->'station');
end;
$$;

revoke all on function public.shop_device_assign_print_station(uuid, text, uuid) from public, anon;
grant execute on function public.shop_device_assign_print_station(uuid, text, uuid) to authenticated;
