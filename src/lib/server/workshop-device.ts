/**
 * «مين أنت؟» على تابلت الورشة المشترك — جهة الخادم.
 *
 * الجهاز يحمل رمزاً عشوائياً (256 بت) في localStorage، والقاعدة تحفظ بصمته فقط.
 * من يملك الرمز يستطيع الدخول باسم أي عضو في ذلك الجهاز، لذلك:
 *   • الأعضاء عمال فعّالون فقط (لا مدير أكبر) على تابلت الورشة. إيباد الاستقبال (kind = 'reception')
 *     يقبل أيضاً المدير الأكبر الفعّال — طلب المالك 10 ديسمبر 2026. يُعاد الفحص عند كل طلب.
 *   • الجداول لا تُقرأ من المتصفح (RLS بلا سياسات)، وكل شيء يمر من هنا بمفتاح الخدمة.
 *   • كل طلب يُسجَّل في workshop_identity_log.
 *
 * الهجرة: supabase/migrations/…_workshop_shared_device_identity.sql
 */

import { createHash, randomBytes } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

export const PIN_MAX_ATTEMPTS = 5
export const PIN_LOCK_MINUTES = 5
export const MAX_DEVICE_MEMBERS = 8

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type IdentityEvent =
  | 'device_registered' | 'device_updated' | 'device_revoked'
  | 'opened' | 'select' | 'unlock'
  | 'pin_failed' | 'pin_locked'
  | 'locked_idle' | 'locked_background' | 'locked_manual'
  | 'rejected' | 'pin_set' | 'pin_cleared'

export interface DeviceMember {
  user_id: string
  sort_order: number
  display_name: string | null
  full_name: string
  email: string
  role: string
  is_active: boolean
  created_at: string
  updated_at: string
}

export type DeviceKind = 'workshop' | 'reception'

export function parseDeviceKind(value: unknown): DeviceKind {
  return value === 'reception' ? 'reception' : 'workshop'
}

export interface WorkshopDevice {
  id: string
  name: string
  kind: DeviceKind
  is_active: boolean
  require_pin: boolean
  idle_lock_minutes: number
  background_lock_minutes: number
  created_at: string
  last_seen_at: string | null
  members: DeviceMember[]
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}

/** رمز جديد للجهاز: 32 بايت عشوائية (43 حرفاً base64url). يُعاد للمتصفح مرة واحدة فقط. */
export function newDeviceToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashDeviceToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export function isPlausibleDeviceToken(token: unknown): token is string {
  return typeof token === 'string' && TOKEN_PATTERN.test(token)
}

const DEVICE_SELECT = `
  id, name, kind, is_active, require_pin, idle_lock_minutes, background_lock_minutes, created_at, last_seen_at,
  workshop_device_members (
    user_id, sort_order, display_name,
    users!workshop_device_members_user_id_fkey ( full_name, email, role, is_active, created_at, updated_at )
  )
`

type RawMember = {
  user_id: string
  sort_order: number | null
  display_name: string | null
  users: Record<string, unknown> | Record<string, unknown>[] | null
}

function toDevice(row: Record<string, unknown>): WorkshopDevice {
  const rawMembers = (row.workshop_device_members as RawMember[] | null) ?? []
  const members: DeviceMember[] = rawMembers
    .map(member => {
      const profile = Array.isArray(member.users) ? member.users[0] : member.users
      if (!profile) return null
      return {
        user_id: member.user_id,
        sort_order: member.sort_order ?? 0,
        display_name: member.display_name?.trim() || null,
        full_name: String(profile.full_name ?? '').trim(),
        email: String(profile.email ?? ''),
        role: String(profile.role ?? ''),
        is_active: profile.is_active === true,
        created_at: String(profile.created_at ?? ''),
        updated_at: String(profile.updated_at ?? ''),
      }
    })
    .filter((member): member is DeviceMember => member !== null)
    .sort((a, b) => a.sort_order - b.sort_order || a.full_name.localeCompare(b.full_name))

  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    kind: parseDeviceKind(row.kind),
    is_active: row.is_active === true,
    require_pin: row.require_pin === true,
    idle_lock_minutes: Number(row.idle_lock_minutes) || 5,
    background_lock_minutes: Number(row.background_lock_minutes) || 2,
    created_at: String(row.created_at ?? ''),
    last_seen_at: (row.last_seen_at as string | null) ?? null,
    members,
  }
}

/** الجهاز الفعّال صاحب هذا الرمز مع أعضائه، أو null. استعلام واحد. */
export async function findActiveDevice(admin: SupabaseClient, token: unknown): Promise<WorkshopDevice | null> {
  if (!isPlausibleDeviceToken(token)) return null
  const { data, error } = await admin
    .from('workshop_devices')
    .select(DEVICE_SELECT)
    .eq('token_hash', hashDeviceToken(token))
    .eq('is_active', true)
    .maybeSingle()
  if (error) {
    console.error('workshop-device: device lookup failed', error.message)
    throw new Error('device-lookup-failed')
  }
  return data ? toDevice(data as Record<string, unknown>) : null
}

export async function listDevices(admin: SupabaseClient): Promise<WorkshopDevice[]> {
  const { data, error } = await admin
    .from('workshop_devices')
    .select(DEVICE_SELECT)
    .eq('is_active', true)
    .order('created_at', { ascending: true })
  if (error) throw new Error(error.message)
  return (data ?? []).map(row => toDevice(row as Record<string, unknown>))
}

/**
 * من يصلح للظهور على الشاشة: عامل فعّال. المدير الأكبر الفعّال يُقبل على إيباد الاستقبال فقط،
 * ولا يُقبل على تابلت الورشة أبداً.
 */
export function isEligibleMember(member: Pick<DeviceMember, 'role' | 'is_active'>, kind: DeviceKind): boolean {
  if (!member.is_active) return false
  return member.role === 'worker' || (kind === 'reception' && member.role === 'admin')
}

export function memberCardName(member: Pick<DeviceMember, 'display_name' | 'full_name'>): string {
  return member.display_name || member.full_name || '—'
}

/** ما يُرسل للجهاز ليرسم الشاشة: لا بريد ولا أي شيء غير الاسم وهل له رقم. */
export async function devicePublicPayload(admin: SupabaseClient, device: WorkshopDevice) {
  const eligible = device.members.filter(member => isEligibleMember(member, device.kind))
  let withPin = new Set<string>()
  if (device.require_pin && eligible.length > 0) {
    const { data } = await admin.from('staff_pins').select('user_id').in('user_id', eligible.map(m => m.user_id))
    withPin = new Set((data ?? []).map(row => String(row.user_id)))
  }
  return {
    id: device.id,
    name: device.name,
    kind: device.kind,
    require_pin: device.require_pin,
    idle_lock_minutes: device.idle_lock_minutes,
    background_lock_minutes: device.background_lock_minutes,
    members: eligible.map(member => ({
      id: member.user_id,
      name: memberCardName(member),
      has_pin: withPin.has(member.user_id),
    })),
  }
}

export interface IdentityLogRow {
  device_id?: string | null
  user_id?: string | null
  previous_user_id?: string | null
  event: IdentityEvent
  detail?: string | null
  actor_id?: string | null
  user_agent?: string | null
}

/** لا يرمي: فشل التسجيل لا يوقف الدخول، لكنه يُكتب في سجل الخادم. */
export async function logIdentityEvent(admin: SupabaseClient, row: IdentityLogRow): Promise<void> {
  const { error } = await admin.from('workshop_identity_log').insert({
    device_id: row.device_id ?? null,
    user_id: row.user_id ?? null,
    previous_user_id: row.previous_user_id ?? null,
    event: row.event,
    detail: row.detail ? row.detail.slice(0, 300) : null,
    actor_id: row.actor_id ?? null,
    user_agent: row.user_agent ? row.user_agent.slice(0, 300) : null,
  })
  if (error) console.error('workshop-device: identity log insert failed', row.event, error.message)
}

export async function touchDevice(admin: SupabaseClient, deviceId: string): Promise<void> {
  const { error } = await admin
    .from('workshop_devices')
    .update({ last_seen_at: new Date().toISOString() })
    .eq('id', deviceId)
  if (error) console.error('workshop-device: last_seen update failed', error.message)
}
