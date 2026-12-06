import { NextRequest, NextResponse } from 'next/server'
import { getStaffServiceClient, requireActiveStaff } from '@/lib/server/api-auth'
import { canUseAssistant } from '@/lib/assistant/chat'
import { collectDailyFacts, riyadhNow } from '@/lib/assistant/daily-report'
import { buildBriefing, workloadForecast } from '@/lib/assistant/tools'

/**
 * ما يظهر أول ما يفتح المدير المساعد (محادثة فارغة): أهم ما يحتاج انتباهه الآن، من الأرقام مباشرة (بلا Opus)،
 * فيعمل حتى لو كان كمبيوتر المساعد مطفأ. كل بند معه سؤال جاهز يرسله المدير بضغطة.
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
    const [facts, workload] = await Promise.all([collectDailyFacts(db, riyadhNow().date), workloadForecast(db)])
    if (!workload.ok) throw new Error(workload.error)
    return reply({ items: buildBriefing(facts, workload.value) })
  } catch (error) {
    console.error('assistant briefing:', (error as Error).message)
    return reply({ items: [] })
  }
}
