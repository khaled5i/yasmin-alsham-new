import { NextResponse, type NextRequest } from 'next/server'
import { requireActiveStaff, getStaffServiceClient } from '@/lib/server/api-auth'
import { isUuid, logIdentityEvent } from '@/lib/server/workshop-device'

export const dynamic = 'force-dynamic'

/**
 * الأرقام السرية لشاشة «مين أنت؟» — للمدير الأكبر فقط.
 *
 * POST   { user_id, pin }  → ضبط أو تغيير الرقم (4 أرقام). يفك القفل ويصفّر المحاولات.
 * DELETE ?user_id=         → حذف الرقم.
 *
 * الرقم لا يُحفظ ولا يُقرأ نصاً: يُبصم داخل القاعدة (workshop_pin_set) ولا يرجع في أي رد.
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

  const userId = body.user_id
  const pin = typeof body.pin === 'string' ? body.pin : ''
  if (!isUuid(userId)) return fail('معرّف العامل مفقود')
  if (!/^[0-9]{4}$/.test(pin)) return fail('الرقم السري 4 أرقام بالضبط')

  const { data: target, error: targetError } = await admin
    .from('users')
    .select('id, role, is_active')
    .eq('id', userId)
    .maybeSingle()
  if (targetError || !target || target.role !== 'worker' || !target.is_active) {
    return fail('العامل غير موجود أو غير فعّال', 404)
  }

  const { error } = await admin.rpc('workshop_pin_set', { p_user_id: userId, p_pin: pin, p_by: auth.staff.userId })
  if (error) {
    console.error('workshop-device/pins POST:', error.message)
    return fail('فشل حفظ الرقم السري', 500)
  }

  await logIdentityEvent(admin, { user_id: userId, event: 'pin_set', actor_id: auth.staff.userId })
  return NextResponse.json({ success: true })
}

export async function DELETE(request: NextRequest) {
  const auth = await requireOwner(request)
  if (!auth.ok) return auth.response
  const admin = getStaffServiceClient()
  if (!admin) return fail('خطأ في إعدادات الخادم', 500)

  const userId = new URL(request.url).searchParams.get('user_id')?.trim()
  if (!isUuid(userId)) return fail('معرّف العامل مفقود')

  const { data, error } = await admin.from('staff_pins').delete().eq('user_id', userId).select('user_id')
  if (error) {
    console.error('workshop-device/pins DELETE:', error.message)
    return fail('فشل حذف الرقم السري', 500)
  }
  if (data && data.length > 0) {
    await logIdentityEvent(admin, { user_id: userId, event: 'pin_cleared', actor_id: auth.staff.userId })
  }
  return NextResponse.json({ success: true })
}
