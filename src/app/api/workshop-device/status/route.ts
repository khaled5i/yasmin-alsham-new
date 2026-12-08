import { NextResponse, type NextRequest } from 'next/server'
import { getStaffServiceClient } from '@/lib/server/api-auth'
import {
  devicePublicPayload,
  findActiveDevice,
  isUuid,
  logIdentityEvent,
  touchDevice,
} from '@/lib/server/workshop-device'

export const dynamic = 'force-dynamic'

/**
 * POST /api/workshop-device/status
 * الجهاز يسأل: «هل ما زلت تابلت ورشة؟ ومن يظهر على الشاشة؟». بلا جلسة: الدليل هو رمز الجهاز.
 * الرد لا يحمل إلا الأسماء وإعدادات القفل. رمز غير معروف أو جهاز ملغى ⇒ 404، فيمسح الجهاز رمزه
 * ويرجع جهازاً عادياً.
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

  try {
    const device = await findActiveDevice(admin, body.token)
    if (!device) return NextResponse.json({ ok: false, code: 'device_unknown' }, { status: 404 })

    const [payload] = await Promise.all([
      devicePublicPayload(admin, device),
      touchDevice(admin, device.id),
      body.opened === true
        ? logIdentityEvent(admin, {
            device_id: device.id,
            event: 'opened',
            user_id: isUuid(body.current_user_id) && device.members.some(m => m.user_id === body.current_user_id)
              ? body.current_user_id
              : null,
            user_agent: request.headers.get('user-agent'),
          })
        : Promise.resolve(),
    ])

    return NextResponse.json({ ok: true, device: payload }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('workshop-device/status:', error)
    return NextResponse.json({ ok: false, code: 'server' }, { status: 500 })
  }
}
