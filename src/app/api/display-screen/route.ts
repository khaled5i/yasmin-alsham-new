import { NextRequest, NextResponse } from 'next/server'
import { requireStaffPermission } from '@/lib/server/api-auth'
import { displayScreenConfigured, isDisplayableImage, sendToDisplayScreen } from '@/lib/server/display-screen'

export const dynamic = 'force-dynamic'

const noStore = { 'Cache-Control': 'no-store' }

/** «اعرض عالشاشة» / «إخفاء عن الشاشة»: يبعت صورة فستان مولّدة لتلفزيون المحل (انظر display-screen.ts). */
export async function POST(request: NextRequest) {
  const auth = await requireStaffPermission(request, 'orders.create')
  if (!auth.ok) return auth.response
  if (!displayScreenConfigured()) {
    return NextResponse.json({ error: 'شاشة العرض غير مهيأة على الخادم' }, { status: 503, headers: noStore })
  }
  const body = await request.json().catch(() => null) as { action?: unknown; url?: unknown } | null
  const action = body?.action
  if (action !== 'show' && action !== 'hide') {
    return NextResponse.json({ error: 'طلب غير صالح' }, { status: 400, headers: noStore })
  }
  if (action === 'show' && !isDisplayableImage(body?.url)) {
    return NextResponse.json({ error: 'هذه الصورة لا تُعرض على الشاشة' }, { status: 400, headers: noStore })
  }
  try {
    await sendToDisplayScreen(action, action === 'show' ? body!.url as string : undefined)
  } catch (error) {
    console.error('display-screen: send failed', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'تعذّر الإرسال إلى الشاشة' }, { status: 502, headers: noStore })
  }
  return NextResponse.json({ ok: true }, { headers: noStore })
}
