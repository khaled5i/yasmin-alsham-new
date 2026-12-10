import { NextResponse, type NextRequest } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { requireActiveStaff, getStaffServiceClient } from '@/lib/server/api-auth'
import {
  MAX_DEVICE_MEMBERS,
  hashDeviceToken,
  isEligibleMember,
  isUuid,
  listDevices,
  logIdentityEvent,
  memberCardName,
  newDeviceToken,
  parseDeviceKind,
  type DeviceKind,
} from '@/lib/server/workshop-device'

export const dynamic = 'force-dynamic'

/**
 * أجهزة الورشة المشتركة («مين أنت؟») — للمدير الأكبر فقط، مثل /api/admins:
 * تسجيل جهاز يعني أن من يمسكه يدخل باسم أعضائه بلا كلمة مرور، فلا يُمنح بصلاحية قابلة للتوزيع.
 *
 * GET    → الأجهزة الفعّالة وأعضاؤها، العمال المرشحون، حالة الأرقام السرية، آخر أحداث السجل
 * POST   → تسجيل الجهاز الحالي: { name, kind?, members: [{ user_id, display_name? }], require_pin? }
 *          kind: 'workshop' (الافتراضي، عمال فقط) أو 'reception' (إيباد الاستقبال: عمال + المدير الأكبر).
 *          الرد يحمل الرمز مرة واحدة فقط ليُحفظ على الجهاز؛ القاعدة تحفظ بصمته.
 * PATCH  → تعديل: { id, name?, members?, require_pin?, idle_lock_minutes?, background_lock_minutes? }
 * DELETE → إلغاء جهاز (?id=): يُطفأ فيرجع جهازاً عادياً عند أول اتصال. السجل يبقى.
 */

async function requireOwner(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth
  if (auth.staff.role !== 'admin') {
    return {
      ok: false as const,
      response: NextResponse.json({ error: 'غير مصرح - للمدير الأكبر فقط' }, { status: 403 }),
    }
  }
  return auth
}

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })

interface MemberInput { user_id: string; display_name: string | null }

function parseMembers(value: unknown): MemberInput[] | null {
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  const members: MemberInput[] = []
  for (const item of value) {
    const userId = (item as { user_id?: unknown })?.user_id
    if (!isUuid(userId) || seen.has(userId)) return null
    seen.add(userId)
    const display = String((item as { display_name?: unknown })?.display_name ?? '').trim().slice(0, 40)
    members.push({ user_id: userId, display_name: display || null })
  }
  if (members.length < 1 || members.length > MAX_DEVICE_MEMBERS) return null
  return members
}

/** تابلت الورشة: عمال فعّالون فقط. إيباد الاستقبال: والمدير الأكبر أيضاً. يرجع رسالة الخطأ أو null. */
async function validateMembers(admin: SupabaseClient, members: MemberInput[], kind: DeviceKind): Promise<string | null> {
  const { data, error } = await admin
    .from('users')
    .select('id, role, is_active')
    .in('id', members.map(m => m.user_id))
  if (error) return 'تعذّر التحقق من الأعضاء'
  const valid = new Set(
    (data ?? [])
      .filter(u => isEligibleMember({ role: String(u.role ?? ''), is_active: u.is_active === true }, kind))
      .map(u => String(u.id))
  )
  if (members.some(m => !valid.has(m.user_id))) {
    return kind === 'reception'
      ? 'الأعضاء يجب أن يكونوا حسابات فعّالة (عمال أو المدير الأكبر)'
      : 'الأعضاء يجب أن يكونوا عمالاً فعّالين (لا يُضاف المدير الأكبر لتابلت الورشة)'
  }
  return null
}

function clampMinutes(value: unknown): number | null {
  const n = Math.round(Number(value))
  return Number.isFinite(n) && n >= 1 && n <= 120 ? n : null
}

async function replaceMembers(admin: SupabaseClient, deviceId: string, members: MemberInput[]) {
  const { error: deleteError } = await admin.from('workshop_device_members').delete().eq('device_id', deviceId)
  if (deleteError) throw new Error(deleteError.message)
  const { error: insertError } = await admin.from('workshop_device_members').insert(
    members.map((member, index) => ({
      device_id: deviceId,
      user_id: member.user_id,
      display_name: member.display_name,
      sort_order: index,
    }))
  )
  if (insertError) throw new Error(insertError.message)
}

export async function GET(request: NextRequest) {
  const auth = await requireOwner(request)
  if (!auth.ok) return auth.response
  const admin = getStaffServiceClient()
  if (!admin) return fail('خطأ في إعدادات الخادم', 500)

  try {
    const [devices, usersRes, workersRes, pinsRes, logRes] = await Promise.all([
      listDevices(admin),
      admin.from('users').select('id, full_name, role, is_active'),
      admin.from('workers').select('user_id, worker_type'),
      admin.from('staff_pins').select('user_id, locked_until, updated_at'),
      admin
        .from('workshop_identity_log')
        .select('id, device_id, user_id, previous_user_id, event, detail, actor_id, created_at')
        .order('created_at', { ascending: false })
        .limit(40),
    ])
    const firstError = usersRes.error || workersRes.error || pinsRes.error || logRes.error
    if (firstError) throw new Error(firstError.message)

    const users = usersRes.data ?? []
    const nameOf = new Map(users.map(u => [String(u.id), String(u.full_name ?? '').trim()]))
    const typeOf = new Map((workersRes.data ?? []).map(w => [String(w.user_id), String(w.worker_type ?? '')]))
    const pinOf = new Map((pinsRes.data ?? []).map(p => [String(p.user_id), p]))
    const deviceName = new Map(devices.map(d => [d.id, d.name]))
    // الاسم كما يظهر على البطاقة إن كان للمستخدم اسم معروض في أي جهاز
    const cardName = new Map<string, string>()
    for (const device of devices) for (const m of device.members) cardName.set(m.user_id, memberCardName(m))
    const label = (id: string | null) => (id ? cardName.get(id) || nameOf.get(id) || null : null)

    return NextResponse.json({
      devices: devices.map(device => ({
        id: device.id,
        name: device.name,
        kind: device.kind,
        require_pin: device.require_pin,
        idle_lock_minutes: device.idle_lock_minutes,
        background_lock_minutes: device.background_lock_minutes,
        created_at: device.created_at,
        last_seen_at: device.last_seen_at,
        members: device.members.map(m => ({
          user_id: m.user_id,
          full_name: m.full_name,
          display_name: m.display_name,
          eligible: isEligibleMember(m, device.kind),
        })),
      })),
      // العمال الفعّالون والمدير الأكبر؛ اللوحة تُخفي المدير الأكبر عند تسجيل تابلت ورشة
      candidates: users
        .filter(u => (u.role === 'worker' || u.role === 'admin') && u.is_active)
        .map(u => {
          const id = String(u.id)
          const pin = pinOf.get(id)
          return {
            user_id: id,
            full_name: String(u.full_name ?? '').trim(),
            role: String(u.role),
            worker_type: typeOf.get(id) ?? null,
            has_pin: !!pin,
            pin_locked_until: pin?.locked_until && new Date(pin.locked_until) > new Date() ? pin.locked_until : null,
          }
        })
        .sort((a, b) => a.full_name.localeCompare(b.full_name, 'ar')),
      log: (logRes.data ?? []).map(row => ({
        id: row.id,
        event: row.event,
        detail: row.detail,
        created_at: row.created_at,
        device_name: row.device_id ? deviceName.get(row.device_id) ?? null : null,
        user_name: label(row.user_id),
        previous_user_name: label(row.previous_user_id),
        actor_name: label(row.actor_id),
      })),
    })
  } catch (error) {
    console.error('workshop-device/devices GET:', error)
    // 42P01 / PGRST205: الهجرة لم تُطبَّق بعد
    const message = error instanceof Error ? error.message : ''
    if (/workshop_|staff_pins|schema cache/i.test(message)) {
      return fail('جداول «مين أنت؟» غير موجودة بعد: يجب تطبيق الهجرة أولاً', 503)
    }
    return fail('تعذّر تحميل أجهزة الورشة', 500)
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireOwner(request)
  if (!auth.ok) return auth.response
  const admin = getStaffServiceClient()
  if (!admin) return fail('خطأ في إعدادات الخادم', 500)

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return fail('بيانات غير صالحة')
  }

  const name = String(body.name ?? '').trim().slice(0, 60)
  const kind = parseDeviceKind(body.kind)
  const members = parseMembers(body.members)
  if (!name) return fail('اكتب اسماً للجهاز')
  if (!members) return fail(`اختر من عضو واحد إلى ${MAX_DEVICE_MEMBERS} أعضاء`)
  const memberError = await validateMembers(admin, members, kind)
  if (memberError) return fail(memberError)

  const token = newDeviceToken()
  try {
    const { data: device, error } = await admin
      .from('workshop_devices')
      .insert({
        name,
        kind,
        token_hash: hashDeviceToken(token),
        require_pin: body.require_pin === true,
        registered_by: auth.staff.userId,
      })
      .select('id, name, kind, require_pin, idle_lock_minutes, background_lock_minutes')
      .single()
    if (error || !device) throw new Error(error?.message || 'insert failed')

    try {
      await replaceMembers(admin, device.id, members)
    } catch (memberInsertError) {
      await admin.from('workshop_devices').delete().eq('id', device.id)
      throw memberInsertError
    }

    await logIdentityEvent(admin, {
      device_id: device.id,
      event: 'device_registered',
      actor_id: auth.staff.userId,
      detail: `${name}; kind=${kind}; members=${members.length}; require_pin=${body.require_pin === true}`,
      user_agent: request.headers.get('user-agent'),
    })

    return NextResponse.json({ device, token })
  } catch (error) {
    console.error('workshop-device/devices POST:', error)
    return fail('فشل تسجيل الجهاز', 500)
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await requireOwner(request)
  if (!auth.ok) return auth.response
  const admin = getStaffServiceClient()
  if (!admin) return fail('خطأ في إعدادات الخادم', 500)

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return fail('بيانات غير صالحة')
  }
  if (!isUuid(body.id)) return fail('معرّف الجهاز مفقود')

  const updates: Record<string, unknown> = {}
  const changed: string[] = []
  if (body.name !== undefined) {
    const name = String(body.name ?? '').trim().slice(0, 60)
    if (!name) return fail('اكتب اسماً للجهاز')
    updates.name = name
    changed.push('name')
  }
  if (body.require_pin !== undefined) {
    updates.require_pin = body.require_pin === true
    changed.push(`require_pin=${updates.require_pin}`)
  }
  if (body.idle_lock_minutes !== undefined) {
    const minutes = clampMinutes(body.idle_lock_minutes)
    if (minutes === null) return fail('دقائق القفل بين 1 و120')
    updates.idle_lock_minutes = minutes
    changed.push(`idle=${minutes}`)
  }
  if (body.background_lock_minutes !== undefined) {
    const minutes = clampMinutes(body.background_lock_minutes)
    if (minutes === null) return fail('دقائق القفل بين 1 و120')
    updates.background_lock_minutes = minutes
    changed.push(`background=${minutes}`)
  }

  let members: MemberInput[] | null = null
  if (body.members !== undefined) {
    members = parseMembers(body.members)
    if (!members) return fail(`اختر من عضو واحد إلى ${MAX_DEVICE_MEMBERS} أعضاء`)
    const { data: current, error: kindError } = await admin
      .from('workshop_devices')
      .select('kind')
      .eq('id', body.id)
      .eq('is_active', true)
      .maybeSingle()
    if (kindError) return fail('تعذّر التحقق من الجهاز', 500)
    if (!current) return fail('الجهاز غير موجود أو ملغى', 404)
    const memberError = await validateMembers(admin, members, parseDeviceKind(current.kind))
    if (memberError) return fail(memberError)
    changed.push(`members=${members.length}`)
  }
  if (changed.length === 0) return fail('لا توجد بيانات للتحديث')

  try {
    const { data: device, error } = await admin
      .from('workshop_devices')
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('id', body.id)
      .eq('is_active', true)
      .select('id')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!device) return fail('الجهاز غير موجود أو ملغى', 404)

    if (members) await replaceMembers(admin, device.id, members)

    await logIdentityEvent(admin, {
      device_id: device.id,
      event: 'device_updated',
      actor_id: auth.staff.userId,
      detail: changed.join('; '),
    })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('workshop-device/devices PATCH:', error)
    return fail('فشل تحديث الجهاز', 500)
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireOwner(request)
  if (!auth.ok) return auth.response
  const admin = getStaffServiceClient()
  if (!admin) return fail('خطأ في إعدادات الخادم', 500)

  const id = new URL(request.url).searchParams.get('id')?.trim()
  if (!isUuid(id)) return fail('معرّف الجهاز مفقود')

  try {
    const now = new Date().toISOString()
    const { data: device, error } = await admin
      .from('workshop_devices')
      .update({ is_active: false, revoked_at: now, updated_at: now })
      .eq('id', id)
      .eq('is_active', true)
      .select('id, name')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!device) return fail('الجهاز غير موجود أو ملغى من قبل', 404)

    await logIdentityEvent(admin, {
      device_id: device.id,
      event: 'device_revoked',
      actor_id: auth.staff.userId,
      detail: device.name,
    })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('workshop-device/devices DELETE:', error)
    return fail('فشل إلغاء الجهاز', 500)
  }
}
