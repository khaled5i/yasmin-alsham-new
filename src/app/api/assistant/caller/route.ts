import { NextRequest, NextResponse } from 'next/server'
import { getStaffServiceClient, requireActiveStaff } from '@/lib/server/api-auth'
import { canUseAssistant } from '@/lib/assistant/chat'
import { lookupCaller } from '@/lib/assistant/calls'

/**
 * فقاعة المساعد على الجوال: GET ?phone=<رقم المتصل> ⇒ اسم الزبونة وطلباتها وتعديلاتها (lookupCaller).
 * يُستدعى عند رنين الجوال أو بدء مكالمة صادرة. للمدير الأكبر فقط، قراءة فقط.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

export async function GET(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response
  if (!canUseAssistant(auth.staff.role)) return reply({ error: 'المساعد متاح للمدير الأكبر فقط.' }, 403)
  const db = getStaffServiceClient()
  if (!db) return reply({ error: 'خطأ في إعدادات الخادم' }, 500)

  try {
    const caller = await lookupCaller(db, request.nextUrl.searchParams.get('phone'))
    if (!caller) return reply({ error: 'رقم غير صالح.' }, 400)
    return reply({ caller })
  } catch (error) {
    console.error('assistant caller:', (error as Error).message)
    return reply({ error: 'تعذر البحث عن الرقم.' }, 500)
  }
}
