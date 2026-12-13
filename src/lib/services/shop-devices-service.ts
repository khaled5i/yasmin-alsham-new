import { supabase } from '@/lib/supabase'
import { getAuthHeader } from '@/lib/client-auth'

// «أجهزة المحل»: كل تابلت/جوال عليه تطبيق «ياسمين الشام» (android/yasmin) والمهام اللي شغالة عليه.
// الدوال بقاعدة البيانات (هجرة 20261213133213_shop_devices) للمدير الأكبر فقط.

export const SHOP_DEVICE_TASKS = [
  { key: 'tailoring_print', title: 'طباعة التفصيل', detail: 'فواتير الاستقبال ودرج الكاش', minAndroidSdk: 24 },
  { key: 'alteration_print', title: 'طباعة التعديلات والمشغل النسائي', detail: 'أوراق التعديلات وفواتير النسائي', minAndroidSdk: 24 },
  { key: 'attendance', title: 'إرسال الحضور', detail: 'جهازا البصمة بالورشة ⇒ الموقع', minAndroidSdk: 24 },
  { key: 'whatsapp', title: 'جسر واتساب', detail: 'رسائل وفويسات واتساب المحل ⇒ الموقع', minAndroidSdk: 26 },
  { key: 'bubble', title: 'فقاعة المساعد', detail: 'المساعد فوق التطبيقات + بطاقة الزبونة عند الرنين', minAndroidSdk: 26 },
] as const

export type ShopDeviceTaskKey = (typeof SHOP_DEVICE_TASKS)[number]['key']

export interface ShopDeviceTaskReport {
  on: boolean
  configured: boolean
  running: boolean
  ok: boolean
  line: string
}

export interface ShopDeviceReport {
  tasks: Partial<Record<ShopDeviceTaskKey, ShopDeviceTaskReport>>
  update: string
  updateReady: string | null
  permissions: { battery?: boolean; installUpdates?: boolean; notifications?: boolean }
  oldApps: string[]
  log: string[]
}

export interface ShopDevice {
  id: string
  name: string
  linked: boolean
  pairingPending: boolean
  pairingExpiresAt: string | null
  tasks: Partial<Record<ShopDeviceTaskKey, boolean>>
  report: ShopDeviceReport
  pendingCommands: number
  appVersionCode: number | null
  appVersionName: string | null
  deviceModel: string | null
  androidVersion: string | null
  lastSeenAt: string | null
  pairedAt: string | null
  createdAt: string
}

export interface ShopDevicePairing {
  device: ShopDevice
  pairingCode: string
}

export interface ShopAppDownload {
  url: string
  versionCode: number
  versionName: string
  size: number
  publishedAt: string
  expiresAt: string
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)

function normalizeReport(value: unknown): ShopDeviceReport {
  const row = record(value)
  const tasks: ShopDeviceReport['tasks'] = {}
  const rawTasks = record(row.tasks)
  for (const task of SHOP_DEVICE_TASKS) {
    const item = record(rawTasks[task.key])
    if (!Object.keys(item).length) continue
    tasks[task.key] = {
      on: item.on === true,
      configured: item.configured === true,
      running: item.running === true,
      ok: item.ok === true,
      line: typeof item.line === 'string' ? item.line : '',
    }
  }
  const permissions = record(row.permissions)
  return {
    tasks,
    update: typeof row.update === 'string' ? row.update : '',
    updateReady: text(row.updateReady),
    permissions: {
      battery: typeof permissions.battery === 'boolean' ? permissions.battery : undefined,
      installUpdates: typeof permissions.installUpdates === 'boolean' ? permissions.installUpdates : undefined,
      notifications: typeof permissions.notifications === 'boolean' ? permissions.notifications : undefined,
    },
    oldApps: Array.isArray(row.oldApps) ? row.oldApps.filter((item): item is string => typeof item === 'string') : [],
    log: Array.isArray(row.log) ? row.log.filter((item): item is string => typeof item === 'string') : [],
  }
}

function normalizeDevice(value: unknown): ShopDevice | null {
  const row = record(value)
  if (typeof row.id !== 'string' || typeof row.name !== 'string') return null
  const tasks: ShopDevice['tasks'] = {}
  const rawTasks = record(row.tasks)
  for (const task of SHOP_DEVICE_TASKS) {
    if (typeof rawTasks[task.key] === 'boolean') tasks[task.key] = rawTasks[task.key] as boolean
  }
  return {
    id: row.id,
    name: row.name,
    linked: row.linked === true,
    pairingPending: row.pairing_pending === true,
    pairingExpiresAt: text(row.pairing_expires_at),
    tasks,
    report: normalizeReport(row.report),
    pendingCommands: Number(row.pending_commands) || 0,
    appVersionCode: typeof row.app_version_code === 'number' ? row.app_version_code : null,
    appVersionName: text(row.app_version_name),
    deviceModel: text(row.device_model),
    androidVersion: text(row.android_version),
    lastSeenAt: text(row.last_seen_at),
    pairedAt: text(row.paired_at),
    createdAt: typeof row.created_at === 'string' ? row.created_at : '',
  }
}

const ERRORS: Record<string, string> = {
  shop_device_not_found: 'الجهاز مش موجود (يمكن انحذف).',
  shop_device_not_linked: 'الجهاز لسا مش مربوط: اكتب رمز الربط بالتطبيق على الجهاز أولًا.',
  shop_device_invalid_task: 'مهمة غير معروفة.',
  shop_device_invalid_name: 'الاسم لازم يكون بين حرف و60 حرف.',
  station_not_found: 'محطة الطباعة مش موجودة.',
}

function friendly(error: { message?: string } | null, fallback: string): Error {
  const message = error?.message ?? ''
  for (const [key, value] of Object.entries(ERRORS)) if (message.includes(key)) return new Error(value)
  if (message.includes('admin') || message.includes('permission')) return new Error('هالصفحة للمدير الأكبر فقط.')
  return new Error(fallback)
}

function pairingResult(data: unknown, fallback: string): ShopDevicePairing {
  const row = record(data)
  const device = normalizeDevice(row.device)
  const pairingCode = row.pairing_code
  if (!device || typeof pairingCode !== 'string') throw new Error(fallback)
  return { device, pairingCode }
}

export async function listShopDevices(): Promise<ShopDevice[]> {
  const { data, error } = await supabase.rpc('shop_devices_list')
  if (error) throw friendly(error, 'تعذر تحميل الأجهزة.')
  return (Array.isArray(data) ? data : []).map(normalizeDevice).filter((item): item is ShopDevice => !!item)
}

export async function createShopDevice(name: string): Promise<ShopDevicePairing> {
  const { data, error } = await supabase.rpc('shop_device_create', { p_name: name.trim() })
  if (error) throw friendly(error, 'تعذرت إضافة الجهاز.')
  return pairingResult(data, 'تعذرت إضافة الجهاز.')
}

export async function newShopDevicePairingCode(deviceId: string): Promise<ShopDevicePairing> {
  const { data, error } = await supabase.rpc('shop_device_new_pairing_code', { p_device_id: deviceId })
  if (error) throw friendly(error, 'تعذر عمل رمز جديد.')
  return pairingResult(data, 'تعذر عمل رمز جديد.')
}

export async function renameShopDevice(deviceId: string, name: string): Promise<void> {
  const { error } = await supabase.rpc('shop_device_rename', { p_device_id: deviceId, p_name: name.trim() })
  if (error) throw friendly(error, 'تعذر تغيير الاسم.')
}

export async function setShopDeviceTask(deviceId: string, task: ShopDeviceTaskKey, enabled: boolean): Promise<void> {
  const { error } = await supabase.rpc('shop_device_set_task', { p_device_id: deviceId, p_task: task, p_enabled: enabled })
  if (error) throw friendly(error, 'تعذر تغيير المهمة.')
}

export async function deleteShopDevice(deviceId: string): Promise<void> {
  const { error } = await supabase.rpc('shop_device_delete', { p_device_id: deviceId })
  if (error) throw friendly(error, 'تعذر حذف الجهاز.')
}

export async function requestShopDeviceUpdate(deviceId: string): Promise<void> {
  const { error } = await supabase.rpc('shop_device_request_update', { p_device_id: deviceId })
  if (error) throw friendly(error, 'تعذر إرسال طلب التحديث.')
}

export async function assignShopDevicePrintStation(
  deviceId: string,
  branch: 'tailoring' | 'alterations',
  stationId: string
): Promise<void> {
  const { error } = await supabase.rpc('shop_device_assign_print_station', {
    p_device_id: deviceId,
    p_branch: branch,
    p_station_id: stationId,
  })
  if (error) throw friendly(error, 'تعذر ربط محطة الطباعة.')
}

export async function getShopAppDownload(): Promise<ShopAppDownload> {
  const response = await fetch('/api/app-updates/download', { headers: await getAuthHeader(), cache: 'no-store' })
  const body = record(await response.json().catch(() => ({})))
  if (!response.ok || typeof body.url !== 'string') {
    throw new Error(typeof body.error === 'string' ? body.error : 'تعذر تجهيز رابط التنزيل.')
  }
  return {
    url: body.url,
    versionCode: Number(body.versionCode) || 0,
    versionName: String(body.versionName ?? ''),
    size: Number(body.size) || 0,
    publishedAt: String(body.publishedAt ?? ''),
    expiresAt: String(body.expiresAt ?? ''),
  }
}
