import { NextResponse, type NextRequest } from 'next/server'
import { getStaffServiceClient } from '@/lib/server/api-auth'
import {
  PIN_LOCK_MINUTES,
  PIN_MAX_ATTEMPTS,
  findActiveDevice,
  isEligibleMember,
  isUuid,
  logIdentityEvent,
  memberCardName,
  touchDevice,
} from '@/lib/server/workshop-device'

export const dynamic = 'force-dynamic'

/**
 * POST /api/workshop-device/switch
 * «أنا فلان» من تابلت الورشة.
 *
 * الطلب: { token, user_id, pin?, need_session, previous_user_id?, reason? }
 *   need_session = false: نفس الشخص رجع بعد قفل والجلسة الحالية جلسته ⇒ تحقق وتسجيل فقط.
 *   need_session = true : يُصدر الخادم جلسة لذلك المستخدم دون كلمة مروره:
 *       auth.admin.generateLink({ type: 'magiclink' }) ⇒ رمز لمرة واحدة (لا يُرسل بريد)،
 *       والمتصفح يحوّله لجلسة بـ supabase.auth.verifyOtp({ token_hash, type: 'magiclink' }).
 *       جُرّب على القاعدة الحية (8 ديسمبر 2026): نحو 0.65 ثانية للخطوتين، وجلسات المستخدم
 *       الأخرى (جواله) لا تتأثر.
 *
 * الشروط: جهاز فعّال، المستخدم عضو فيه، عامل فعّال (والمدير الأكبر على إيباد الاستقبال فقط)،
 * والرقم السري إن كان الجهاز يطلبه.
 * الرقم: 5 محاولات خاطئة متتالية ⇒ قفل 5 دقائق (workshop_pin_check في القاعدة، ذرّي).
 * كل نتيجة تُسجَّل في workshop_identity_log.
 */
export async function POST(request: NextRequest) {
  const admin = getStaffServiceClient()
  if (!admin) return NextResponse.json({ ok: false, code: 'server' }, { status: 500 })

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: false, code: 'bad_request' }, { status: 400 })
  }

  const userId = body.user_id
  if (!isUuid(userId)) return NextResponse.json({ ok: false, code: 'bad_request' }, { status: 400 })
  const userAgent = request.headers.get('user-agent')
  const reason = typeof body.reason === 'string' ? body.reason.slice(0, 40) : null

  try {
    const device = await findActiveDevice(admin, body.token)
    if (!device) return NextResponse.json({ ok: false, code: 'device_unknown' }, { status: 404 })

    const base = { device_id: device.id, user_agent: userAgent }
    const member = device.members.find(m => m.user_id === userId)
    if (!member || !isEligibleMember(member, device.kind)) {
      await logIdentityEvent(admin, {
        ...base,
        user_id: member ? userId : null,
        event: 'rejected',
        detail: member ? `member_not_allowed:${device.kind}:${member.role}` : `not_member:${userId}`,
      })
      return NextResponse.json({ ok: false, code: 'not_member' }, { status: 403 })
    }

    if (device.require_pin) {
      const { data: check, error: pinError } = await admin.rpc('workshop_pin_check', {
        p_user_id: userId,
        p_pin: typeof body.pin === 'string' ? body.pin : '',
        p_max_attempts: PIN_MAX_ATTEMPTS,
        p_lock_minutes: PIN_LOCK_MINUTES,
      })
      if (pinError) {
        console.error('workshop-device/switch: pin check failed', pinError.message)
        return NextResponse.json({ ok: false, code: 'server' }, { status: 500 })
      }
      const result = (check ?? {}) as { status?: string; attempts_left?: number; locked_until?: string }

      if (result.status === 'no_pin') {
        await logIdentityEvent(admin, { ...base, user_id: userId, event: 'rejected', detail: 'pin_not_set' })
        return NextResponse.json({ ok: false, code: 'pin_not_set' }, { status: 409 })
      }
      if (result.status === 'locked') {
        await logIdentityEvent(admin, { ...base, user_id: userId, event: 'rejected', detail: 'pin_locked' })
        return NextResponse.json({ ok: false, code: 'pin_locked', locked_until: result.locked_until }, { status: 423 })
      }
      if (result.status === 'locked_now') {
        await logIdentityEvent(admin, { ...base, user_id: userId, event: 'pin_failed', detail: 'attempts_left=0' })
        await logIdentityEvent(admin, {
          ...base,
          user_id: userId,
          event: 'pin_locked',
          detail: `${PIN_MAX_ATTEMPTS} wrong attempts; locked ${PIN_LOCK_MINUTES} min`,
        })
        return NextResponse.json({ ok: false, code: 'pin_locked', locked_until: result.locked_until }, { status: 423 })
      }
      if (result.status !== 'ok') {
        await logIdentityEvent(admin, {
          ...base,
          user_id: userId,
          event: 'pin_failed',
          detail: `attempts_left=${result.attempts_left ?? '?'}`,
        })
        return NextResponse.json(
          { ok: false, code: 'pin_wrong', attempts_left: result.attempts_left ?? null },
          { status: 401 }
        )
      }
    }

    const needSession = body.need_session !== false
    let tokenHash: string | null = null

    if (needSession) {
      if (!member.email) {
        await logIdentityEvent(admin, { ...base, user_id: userId, event: 'rejected', detail: 'no_email' })
        return NextResponse.json({ ok: false, code: 'session_failed' }, { status: 500 })
      }
      const { data: link, error: linkError } = await admin.auth.admin.generateLink({
        type: 'magiclink',
        email: member.email,
      })
      // الرمز يجب أن يكون لهذا المستخدم بعينه: users.email قد يخالف بريد Auth لو اختلّت المزامنة.
      if (linkError || !link?.properties?.hashed_token || link.user?.id !== userId) {
        console.error('workshop-device/switch: generateLink failed', linkError?.message ?? 'user mismatch')
        await logIdentityEvent(admin, { ...base, user_id: userId, event: 'rejected', detail: 'session_issue_failed' })
        return NextResponse.json({ ok: false, code: 'session_failed' }, { status: 500 })
      }
      tokenHash = link.properties.hashed_token
    }

    const previous = isUuid(body.previous_user_id) ? body.previous_user_id : null
    const previousIsMember = !!previous && device.members.some(m => m.user_id === previous)

    await Promise.all([
      logIdentityEvent(admin, {
        ...base,
        user_id: userId,
        previous_user_id: previousIsMember ? previous : null,
        event: needSession ? 'select' : 'unlock',
        detail: [
          reason ? `after=${reason}` : null,
          previous && !previousIsMember ? 'previous_not_member' : null,
          device.require_pin ? 'pin_ok' : 'no_pin_required',
        ].filter(Boolean).join('; '),
      }),
      touchDevice(admin, device.id),
    ])

    return NextResponse.json(
      {
        ok: true,
        token_hash: tokenHash,
        user: {
          id: member.user_id,
          email: member.email,
          full_name: member.full_name,
          role: member.role,
          is_active: member.is_active,
          created_at: member.created_at,
          updated_at: member.updated_at,
        },
        card_name: memberCardName(member),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (error) {
    console.error('workshop-device/switch:', error)
    return NextResponse.json({ ok: false, code: 'server' }, { status: 500 })
  }
}
