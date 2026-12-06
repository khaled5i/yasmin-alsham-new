import { NextRequest, NextResponse } from 'next/server'
import { getStaffServiceClient, requireActiveStaff } from '@/lib/server/api-auth'
import { canUseAssistant } from '@/lib/assistant/chat'

/**
 * ربط تطبيق الفقاعة (android/assistantbubble) بحساب المدير بلا كتابة كلمة السر مرتين:
 * صفحة المساعد داخل التطبيق (المدير مسجّل دخوله فيها) تطلب هنا رمز دخول لمرة واحدة، وتسلّمه للتطبيق
 * عبر window.YasminBubble؛ التطبيق يبدّله عند Supabase (/auth/v1/verify) بجلسة مستقلة خاصة به،
 * فلا تتعارض مع جلسة الصفحة. generateLink لا يرسل بريدًا، والرمز صالح لمرة واحدة ولمدة قصيرة.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

export async function POST(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response
  if (!canUseAssistant(auth.staff.role)) return reply({ error: 'المساعد متاح للمدير الأكبر فقط.' }, 403)
  const db = getStaffServiceClient()
  if (!db) return reply({ error: 'خطأ في إعدادات الخادم' }, 500)

  const { data: user, error: userError } = await db.auth.admin.getUserById(auth.staff.userId)
  const email = user?.user?.email
  if (userError || !email) return reply({ error: 'تعذر قراءة الحساب.' }, 500)

  const { data, error } = await db.auth.admin.generateLink({ type: 'magiclink', email })
  const tokenHash = data?.properties?.hashed_token
  if (error || !tokenHash) {
    console.error('assistant device link:', error?.message)
    return reply({ error: 'تعذر ربط الجوال.' }, 500)
  }
  return reply({ email, tokenHash })
}
