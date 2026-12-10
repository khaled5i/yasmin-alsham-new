/**
 * «مين أنت؟» على تابلت الورشة المشترك — جهة المتصفح.
 *
 * الجهاز المسجَّل يحمل رمزه في localStorage (DEVICE_STORAGE_KEY) مع نسخة من إعداداته وأسماء أعضائه
 * لتظهر الشاشة فوراً قبل أي اتصال. الأجهزة الأخرى (الجوالات) لا تحمل الرمز، فلا يتغير عندها شيء.
 *
 * «من الداخل الآن؟» يُحفظ في sessionStorage (IDENTITY_SESSION_KEY) مع وقت آخر لمسة:
 *   • تبويب جديد أو فتح جديد للموقع ⇒ لا سجل ⇒ تظهر الشاشة.
 *   • إعادة تحميل الصفحة أثناء العمل ⇒ السجل حديث ⇒ لا تظهر (حتى لا يُسأل وسط الشغل).
 *   • رجوع بعد غياب أطول من مهلة الخلفية ⇒ السجل قديم ⇒ تظهر.
 */

export const DEVICE_STORAGE_KEY = 'yasmin-workshop-device-v1'
export const IDENTITY_SESSION_KEY = 'yasmin-workshop-identity-v1'
/** يُطلق لطلب القفل الآن (زر «بدّل»، أو لوحة المالك بعد تسجيل الجهاز). */
export const WORKSHOP_LOCK_EVENT = 'yasmin-workshop-lock'
/** يُطلق بعد تسجيل هذا الجهاز أو إلغائه من لوحة المالك. */
export const WORKSHOP_DEVICE_CHANGE_EVENT = 'yasmin-workshop-device-change'

export interface WorkshopMemberCard {
  id: string
  name: string
  hasPin: boolean
}

/** workshop = تابلت الورشة، reception = إيباد الاستقبال (نفس الشاشة بعنوان مختلف). */
export type SharedDeviceKind = 'workshop' | 'reception'

export interface StoredWorkshopDevice {
  token: string
  id: string
  name: string
  /** غائب في الأجهزة المحفوظة قبل 10 ديسمبر 2026 ⇒ ورشة. */
  kind?: SharedDeviceKind
  requirePin: boolean
  idleMinutes: number
  backgroundMinutes: number
  members: WorkshopMemberCard[]
}

export interface WorkshopIdentityRecord {
  userId: string
  name: string
  lastActiveAt: number
}

interface DevicePayload {
  id: string
  name: string
  kind?: string
  require_pin: boolean
  idle_lock_minutes: number
  background_lock_minutes: number
  members: { id: string; name: string; has_pin: boolean }[]
}

export function readStoredDevice(): StoredWorkshopDevice | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(DEVICE_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as StoredWorkshopDevice
    if (!parsed?.token || !parsed.id || !Array.isArray(parsed.members)) return null
    return parsed
  } catch {
    return null
  }
}

export function writeStoredDevice(device: StoredWorkshopDevice): void {
  try {
    window.localStorage.setItem(DEVICE_STORAGE_KEY, JSON.stringify(device))
  } catch { /* التخزين ممتلئ أو ممنوع: الشاشة تعمل من الذاكرة حتى الإغلاق */ }
}

export function clearStoredDevice(): void {
  try {
    window.localStorage.removeItem(DEVICE_STORAGE_KEY)
    window.sessionStorage.removeItem(IDENTITY_SESSION_KEY)
  } catch { /* ignore */ }
}

/** هل هذا الجهاز تابلت ورشة مشترك؟ (لإخفاء ما لا يصلح لجهاز مشترك مثل اشتراك الإشعارات) */
export function isWorkshopSharedDevice(): boolean {
  return readStoredDevice() !== null
}

export function mergeDevicePayload(token: string, payload: DevicePayload): StoredWorkshopDevice {
  return {
    token,
    id: payload.id,
    name: payload.name,
    kind: payload.kind === 'reception' ? 'reception' : 'workshop',
    requirePin: payload.require_pin === true,
    idleMinutes: Number(payload.idle_lock_minutes) || 5,
    backgroundMinutes: Number(payload.background_lock_minutes) || 2,
    members: (payload.members ?? []).map(member => ({
      id: member.id,
      name: member.name,
      hasPin: member.has_pin === true,
    })),
  }
}

export function readIdentity(): WorkshopIdentityRecord | null {
  try {
    const raw = window.sessionStorage.getItem(IDENTITY_SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as WorkshopIdentityRecord
    if (!parsed?.userId || typeof parsed.lastActiveAt !== 'number') return null
    return parsed
  } catch {
    return null
  }
}

export function writeIdentity(record: WorkshopIdentityRecord): void {
  try {
    window.sessionStorage.setItem(IDENTITY_SESSION_KEY, JSON.stringify(record))
  } catch { /* ignore */ }
}

export function clearIdentity(): void {
  try {
    window.sessionStorage.removeItem(IDENTITY_SESSION_KEY)
  } catch { /* ignore */ }
}

// ── لغة كل شخص على هذا الجهاز ────────────────────────────────────────────────
// لغة لوحة التحكم محفوظة للجهاز كله (dashboard-language). على التابلت المشترك نحفظ هنا آخر لغة
// استعملها كل واحد، ونرجّعها له عند اختيار اسمه.
const MEMBER_LANGUAGES_KEY = 'yasmin-workshop-languages-v1'
export type WorkshopLanguage = 'ar' | 'en' | 'hi'

function isWorkshopLanguage(value: unknown): value is WorkshopLanguage {
  return value === 'ar' || value === 'en' || value === 'hi'
}

function readMemberLanguages(): Record<string, WorkshopLanguage> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(MEMBER_LANGUAGES_KEY) || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function readMemberLanguage(userId: string): WorkshopLanguage | null {
  const value = readMemberLanguages()[userId]
  return isWorkshopLanguage(value) ? value : null
}

export function writeMemberLanguage(userId: string, language: unknown): void {
  if (!isWorkshopLanguage(language)) return
  try {
    const all = readMemberLanguages()
    if (all[userId] === language) return
    all[userId] = language
    window.localStorage.setItem(MEMBER_LANGUAGES_KEY, JSON.stringify(all))
  } catch { /* ignore */ }
}

// ── التبديل الجاري ───────────────────────────────────────────────────────────
// أثناء التبديل يخرج الحساب السابق من هذا الجهاز (SIGNED_OUT) قبل دخول التالي. AuthProvider
// يحوّل عادةً إلى /login عند هذا الحدث؛ هذه العلامة تخبره أن الخروج مقصود.
let switching = false
export function beginWorkshopIdentitySwitch(): void { switching = true }
export function endWorkshopIdentitySwitch(): void { switching = false }
export function isWorkshopIdentitySwitching(): boolean { return switching }

export type WorkshopLockReason = 'open' | 'idle' | 'background' | 'manual' | 'signed_out'

export function requestWorkshopLock(reason: WorkshopLockReason = 'manual'): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(WORKSHOP_LOCK_EVENT, { detail: reason }))
}

// ── الاتصال بالخادم ──────────────────────────────────────────────────────────
async function post(path: string, body: Record<string, unknown>, keepalive = false) {
  const response = await fetch(path, {
    method: 'POST',
    cache: 'no-store',
    keepalive,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => null)
  return { status: response.status, data: data as Record<string, any> | null }
}

export type DeviceStatusResult =
  | { state: 'ok'; device: StoredWorkshopDevice }
  | { state: 'revoked' }
  | { state: 'unreachable' }

/** يحدّث إعدادات الجهاز وأسماء الأعضاء. 404 = الجهاز أُلغي من لوحة المالك. */
export async function fetchDeviceStatus(
  token: string,
  options: { opened?: boolean; currentUserId?: string | null } = {}
): Promise<DeviceStatusResult> {
  try {
    const { status, data } = await post('/api/workshop-device/status/', {
      token,
      opened: options.opened === true,
      current_user_id: options.currentUserId ?? null,
    })
    if (status === 404) return { state: 'revoked' }
    if (status !== 200 || !data?.ok || !data.device) return { state: 'unreachable' }
    return { state: 'ok', device: mergeDevicePayload(token, data.device) }
  } catch {
    return { state: 'unreachable' }
  }
}

export interface SwitchUser {
  id: string
  email: string
  full_name: string
  role: 'admin' | 'worker' | 'client'
  is_active: boolean
  created_at: string
  updated_at: string
}

export type SwitchResult =
  | { ok: true; tokenHash: string | null; user: SwitchUser; cardName: string }
  | { ok: false; code: 'pin_wrong'; attemptsLeft: number | null }
  | { ok: false; code: 'pin_locked'; lockedUntil: string | null }
  | { ok: false; code: 'pin_not_set' | 'not_member' | 'device_unknown' | 'session_failed' | 'server' | 'network' }

export async function requestIdentitySwitch(input: {
  token: string
  userId: string
  pin?: string
  needSession: boolean
  previousUserId: string | null
  reason: WorkshopLockReason
}): Promise<SwitchResult> {
  let status: number
  let data: Record<string, any> | null
  try {
    ({ status, data } = await post('/api/workshop-device/switch/', {
      token: input.token,
      user_id: input.userId,
      pin: input.pin,
      need_session: input.needSession,
      previous_user_id: input.previousUserId,
      reason: input.reason,
    }))
  } catch {
    return { ok: false, code: 'network' }
  }

  if (status === 200 && data?.ok && data.user) {
    return { ok: true, tokenHash: data.token_hash ?? null, user: data.user as SwitchUser, cardName: data.card_name ?? '' }
  }
  const code = data?.code
  if (code === 'pin_wrong') return { ok: false, code, attemptsLeft: data?.attempts_left ?? null }
  if (code === 'pin_locked') return { ok: false, code, lockedUntil: data?.locked_until ?? null }
  if (code === 'pin_not_set' || code === 'not_member' || code === 'device_unknown' || code === 'session_failed') {
    return { ok: false, code }
  }
  return { ok: false, code: 'server' }
}

/** يبلّغ الخادم بأن الشاشة أُقفلت. لا ينتظره أحد ولا يُظهر خطأً. */
export function reportWorkshopLock(input: {
  token: string
  event: 'locked_idle' | 'locked_background' | 'locked_manual'
  userId: string | null
  awaySeconds?: number
}): void {
  void post('/api/workshop-device/event/', {
    token: input.token,
    event: input.event,
    user_id: input.userId,
    away_seconds: input.awaySeconds,
  }, true).catch(() => undefined)
}
