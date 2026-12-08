import { NextResponse, type NextRequest } from 'next/server'
import { getStaffServiceClient } from '@/lib/server/api-auth'
import { findActiveDevice, isUuid, logIdentityEvent, type IdentityEvent } from '@/lib/server/workshop-device'

export const dynamic = 'force-dynamic'

const LOCK_EVENTS: IdentityEvent[] = ['locked_idle', 'locked_background', 'locked_manual']

/**
 * POST /api/workshop-device/event
 * الجهاز يبلّغ أن الشاشة أُقفلت (خمول، رجوع من الخلفية، زر «بدّل») ومن كان داخلاً.
 * يُقبل فقط من جهاز مسجَّل ولأحداث القفل الثلاثة.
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

  const event = body.event as IdentityEvent
  if (!LOCK_EVENTS.includes(event)) {
    return NextResponse.json({ ok: false, code: 'bad_request' }, { status: 400 })
  }

  try {
    const device = await findActiveDevice(admin, body.token)
    if (!device) return NextResponse.json({ ok: false, code: 'device_unknown' }, { status: 404 })

    const userId = isUuid(body.user_id) && device.members.some(m => m.user_id === body.user_id)
      ? body.user_id
      : null
    const awaySeconds = Number(body.away_seconds)

    await logIdentityEvent(admin, {
      device_id: device.id,
      user_id: userId,
      event,
      detail: Number.isFinite(awaySeconds) && awaySeconds > 0 ? `away_seconds=${Math.round(awaySeconds)}` : null,
      user_agent: request.headers.get('user-agent'),
    })
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('workshop-device/event:', error)
    return NextResponse.json({ ok: false, code: 'server' }, { status: 500 })
  }
}
