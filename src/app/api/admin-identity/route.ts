import { NextResponse, type NextRequest } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getStaffServiceClient, requireActiveStaff } from '@/lib/server/api-auth'
import { hashDeviceToken, isPlausibleDeviceToken, isUuid } from '@/lib/server/workshop-device'
import { ADMIN_IDENTITY_OPTIONS, adminIdentityOptionName } from '@/lib/admin-identity'

export const dynamic = 'force-dynamic'

/**
 * «مين أنت؟» لأجهزة حساب المدير الأكبر (طلب المالك 10 ديسمبر 2026؛ التفاصيل في src/lib/admin-identity.ts)
 *
 * القاعدة (تعديل المالك نفس اليوم): الجهاز يتحوّل لحساب المختار من أول إجابة، والإجابة الثانية بيوم
 * آخر للتأكيد فقط. تطابقتا ⇒ معتمد نهائياً. اختلفتا ⇒ تُمسحان؛ والجهاز إن كان على حساب ليس admin
 * يخرج منه (لا نُصدر جلسة admin لغير admin)، ويُسأل من جديد مرتين من اليوم التالي.
 *
 * POST { action: 'status', device_key }          → ask (step 1|2) | switch (owner) | none
 *        المتصل: admin، أو صاحب الإجابة الأولى على هذا الجهاز (ليُسأل السؤال الثاني من حسابه).
 * POST { action: 'answer', device_key, user_id } → admin_identity_answer في القاعدة (ذرّي)
 *        → provisional | confirmed | mismatch (sign_out) | none
 * POST { action: 'switch', device_key }          → للمتصل admin فقط: رمز دخول لمرة واحدة لصاحب الجهاز
 *        (المعتمد، أو صاحب الإجابة الأولى). generateLink magiclink بلا بريد ⇒ verifyOtp في المتصفح.
 * GET                                            → الأجهزة وإجاباتها وآخر السجل (لإدارة العمال)
 * DELETE ?id=                                    → مسح جهاز ⇒ يُسأل من جديد مرتين
 *
 * إصدار جلسة لحساب آخر مسموح فقط لمتصل admin (يملك كل شيء أصلاً)، وفقط لصاحب هذا الجهاز.
 */

const fail = (code: string, status = 400) => NextResponse.json({ ok: false, code }, { status })
const noStore = { headers: { 'Cache-Control': 'no-store' } }

async function requireAdmin(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth
  if (auth.staff.role !== 'admin') {
    return { ok: false as const, response: fail('not_admin', 403) }
  }
  return auth
}

const riyadhDay = (value: string | Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date(value))

interface DeviceRow {
  id: string
  pending_user_id: string | null
  last_answer_at: string | null
  confirmed_user_id: string | null
}

async function findDevice(admin: SupabaseClient, key: string): Promise<DeviceRow | null> {
  const { data, error } = await admin
    .from('admin_identity_devices')
    .select('id, pending_user_id, last_answer_at, confirmed_user_id')
    .eq('device_hash', hashDeviceToken(key))
    .maybeSingle()
  if (error) throw new Error(error.message)
  return (data as DeviceRow | null) ?? null
}

const ownerOf = (id: string) => ({ id, name: adminIdentityOptionName(id) ?? '' })

/** صاحب الجهاز الحالي: المعتمد، وإلا صاحب الإجابة الأولى. */
const deviceOwnerId = (device: DeviceRow | null) => device?.confirmed_user_id ?? device?.pending_user_id ?? null

function statusOf(device: DeviceRow | null, callerId: string, callerIsAdmin: boolean) {
  const none = { state: 'none' as const }
  if (device?.confirmed_user_id) {
    return callerIsAdmin && device.confirmed_user_id !== callerId
      ? { state: 'switch' as const, owner: ownerOf(device.confirmed_user_id) }
      : none
  }
  const canAsk = !device?.last_answer_at || riyadhDay(new Date()) > riyadhDay(device.last_answer_at)
  if (device?.pending_user_id) {
    if (canAsk && (callerIsAdmin || device.pending_user_id === callerId)) return { state: 'ask' as const, step: 2 }
    if (callerIsAdmin && device.pending_user_id !== callerId) {
      return { state: 'switch' as const, owner: ownerOf(device.pending_user_id) }
    }
    return none
  }
  return callerIsAdmin && canAsk ? { state: 'ask' as const, step: 1 } : none
}

export async function POST(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response
  const admin = getStaffServiceClient()
  if (!admin) return fail('server', 500)

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return fail('bad_request')
  }
  const key = body.device_key
  if (!isPlausibleDeviceToken(key)) return fail('bad_request')
  const callerId = auth.staff.userId
  const callerIsAdmin = auth.staff.role === 'admin'
  const userAgent = request.headers.get('user-agent')?.slice(0, 300) ?? null

  try {
    const device = await findDevice(admin, key)
    // غير الـ admin لا يرى ولا يجيب إلا على جهاز هو صاحب إجابته الأولى أو المعتمد له
    const related = !!device && (device.pending_user_id === callerId || device.confirmed_user_id === callerId)
    if (!callerIsAdmin && !related) {
      return body.action === 'status'
        ? NextResponse.json({ ok: true, state: 'none' }, noStore)
        : fail('not_allowed', 403)
    }

    if (body.action === 'status') {
      if (device) {
        await admin
          .from('admin_identity_devices')
          .update({ last_seen_at: new Date().toISOString(), last_signed_in_user_id: callerId })
          .eq('id', device.id)
      }
      return NextResponse.json({ ok: true, ...statusOf(device, callerId, callerIsAdmin), options: ADMIN_IDENTITY_OPTIONS }, noStore)
    }

    if (body.action === 'answer') {
      const userId = body.user_id
      if (!isUuid(userId) || !ADMIN_IDENTITY_OPTIONS.some(option => option.id === userId)) {
        return fail('bad_option')
      }
      const { data, error } = await admin.rpc('admin_identity_answer', {
        p_device_hash: hashDeviceToken(key),
        p_user_id: userId,
        p_signed_in_user_id: callerId,
        p_user_agent: userAgent,
      })
      if (error) {
        console.error('admin-identity/answer:', error.message)
        return fail('server', 500)
      }
      const result = (data ?? {}) as { state?: string; step?: number | string; user_id?: string }
      if (result.state === 'confirmed' && result.user_id) {
        return NextResponse.json({
          ok: true,
          state: 'confirmed',
          owner: ownerOf(result.user_id),
          needs_switch: callerIsAdmin && result.user_id !== callerId,
        }, noStore)
      }
      if (result.step === 1) {
        return NextResponse.json({
          ok: true,
          state: 'provisional',
          owner: ownerOf(userId),
          needs_switch: callerIsAdmin && userId !== callerId,
        }, noStore)
      }
      if (result.step === 'mismatch') {
        return NextResponse.json({ ok: true, state: 'mismatch', sign_out: !callerIsAdmin }, noStore)
      }
      return NextResponse.json({ ok: true, state: 'none' }, noStore)
    }

    if (body.action === 'switch') {
      if (!callerIsAdmin) return fail('not_admin', 403)
      const ownerId = deviceOwnerId(device)
      if (!device || !ownerId) return fail('no_owner', 409)
      if (ownerId === callerId) return fail('same_user', 409)

      const { data: owner, error: ownerError } = await admin
        .from('users')
        .select('id, email, full_name, role, is_active, created_at, updated_at')
        .eq('id', ownerId)
        .maybeSingle()
      if (ownerError || !owner?.is_active || !owner.email || (owner.role !== 'admin' && owner.role !== 'worker')) {
        return fail('owner_unavailable', 409)
      }

      const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: 'magiclink', email: owner.email })
      if (linkError || !link?.properties?.hashed_token || link.user?.id !== ownerId) {
        console.error('admin-identity/switch: generateLink failed', linkError?.message ?? 'user mismatch')
        return fail('session_failed', 500)
      }

      await admin.from('admin_identity_log').insert({
        device_id: device.id,
        event: 'switch',
        chosen_user_id: ownerId,
        signed_in_user_id: callerId,
        user_agent: userAgent,
      })

      return NextResponse.json({ ok: true, token_hash: link.properties.hashed_token, user: owner }, noStore)
    }

    return fail('bad_request')
  } catch (error) {
    console.error('admin-identity:', error)
    return fail('server', 500)
  }
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (!auth.ok) return auth.response
  const admin = getStaffServiceClient()
  if (!admin) return fail('server', 500)

  const [devices, log, users] = await Promise.all([
    admin
      .from('admin_identity_devices')
      .select('id, pending_user_id, pending_at, last_answer_at, confirmed_user_id, confirmed_at, mismatch_count, last_signed_in_user_id, user_agent, created_at, last_seen_at')
      .order('created_at', { ascending: true }),
    admin
      .from('admin_identity_log')
      .select('id, device_id, event, chosen_user_id, previous_user_id, signed_in_user_id, created_at')
      .order('created_at', { ascending: false })
      .limit(100),
    admin.from('users').select('id, full_name').eq('role', 'admin'),
  ])
  if (devices.error || log.error) return fail('server', 500)

  const names: Record<string, string> = {}
  for (const row of users.data ?? []) names[String(row.id)] = String(row.full_name ?? '').trim()
  for (const option of ADMIN_IDENTITY_OPTIONS) names[option.id] = option.name

  return NextResponse.json({
    ok: true,
    devices: devices.data ?? [],
    log: log.data ?? [],
    names,
    today: riyadhDay(new Date()),
  }, noStore)
}

export async function DELETE(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (!auth.ok) return auth.response
  const admin = getStaffServiceClient()
  if (!admin) return fail('server', 500)

  const id = request.nextUrl.searchParams.get('id')
  if (!isUuid(id)) return fail('bad_request')

  const { data, error } = await admin
    .from('admin_identity_devices')
    .update({
      pending_user_id: null,
      pending_at: null,
      last_answer_at: null,
      confirmed_user_id: null,
      confirmed_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select('id')
    .maybeSingle()
  if (error) return fail('server', 500)
  if (!data) return fail('not_found', 404)

  await admin.from('admin_identity_log').insert({
    device_id: id,
    event: 'reset',
    signed_in_user_id: auth.staff.userId,
    user_agent: request.headers.get('user-agent')?.slice(0, 300) ?? null,
  })
  return NextResponse.json({ ok: true }, noStore)
}
