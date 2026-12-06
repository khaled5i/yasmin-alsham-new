import { NextRequest, NextResponse } from 'next/server'
import { getStaffServiceClient, requireActiveStaff, staffHasPermission } from '@/lib/server/api-auth'
import { collectDailyFacts, DAILY_REPORTS_TABLE, riyadhNow } from '@/lib/assistant/daily-report'

/**
 * التقرير اليومي للمساعد الذكي (صلاحية «التقارير»).
 *
 * GET  ?date=yyyy-mm-dd (اختياري) ⇒ تقرير ذلك اليوم، وإلا أحدث تقرير؛ مع آخر التواريخ المتاحة وهل كمبيوتر المساعد متصل.
 * POST ⇒ «تحديث»: يحسب أرقام اليوم الآن على الخادم ويحفظها بحالة pending؛ الجسر على كمبيوتر المالك يكتب الملخص.
 *        الأرقام لا تعتمد على الكمبيوتر، فتظهر فورًا حتى لو كان مطفأ (يتأخر الملخص فقط).
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const DATE = /^\d{4}-\d{2}-\d{2}$/
const COLUMNS = 'report_date, status, facts, summary, error, created_at, finished_at'
/** الجسر يرسل نبضة كل 30 ثانية. */
const BRIDGE_ONLINE_MS = 90_000

async function authorize(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return { response: auth.response }
  if (!(await staffHasPermission(auth.staff.userId, auth.staff.role, 'reports.view'))) {
    return { response: reply({ error: 'لا تملك صلاحية التقارير.' }, 403) }
  }
  const db = getStaffServiceClient()
  if (!db) return { response: reply({ error: 'خطأ في إعدادات الخادم' }, 500) }
  return { db, userId: auth.staff.userId }
}

const tableError = (message: string) =>
  /assistant_daily_reports/.test(message) ? 'جدول التقرير اليومي غير مفعّل بعد (هجرة 20261205120000).' : 'تعذر تحميل التقرير.'

/** هل Opus جاهز على كمبيوتر المالك الآن (لكتابة الملخص)؟ */
async function assistantOnline(db: NonNullable<ReturnType<typeof getStaffServiceClient>>): Promise<boolean> {
  const { data } = await db.from('ai_bridge_status').select('last_seen, info').eq('id', 'main').maybeSingle()
  if (!data?.last_seen) return false
  const engines = (data.info as { promptEngines?: unknown } | null)?.promptEngines
  return Date.now() - new Date(data.last_seen).getTime() < BRIDGE_ONLINE_MS && Array.isArray(engines) && engines.includes('claude')
}

export async function GET(request: NextRequest) {
  const access = await authorize(request)
  if (!access.db) return access.response
  const { db } = access

  const date = request.nextUrl.searchParams.get('date') ?? ''
  if (date && !DATE.test(date)) return reply({ error: 'تاريخ غير صحيح.' }, 400)

  let query = db.from(DAILY_REPORTS_TABLE).select(COLUMNS).order('report_date', { ascending: false }).limit(1)
  if (date) query = query.eq('report_date', date)
  const [report, dates, online] = await Promise.all([
    query.maybeSingle(),
    db.from(DAILY_REPORTS_TABLE).select('report_date').order('report_date', { ascending: false }).limit(30),
    assistantOnline(db),
  ])
  if (report.error) {
    console.error('daily-report:', report.error.message)
    return reply({ error: tableError(report.error.message) }, 500)
  }
  return reply({
    report: report.data ?? null,
    dates: (dates.data ?? []).map(row => row.report_date),
    today: riyadhNow().date,
    assistantOnline: online,
  })
}

export async function POST(request: NextRequest) {
  const access = await authorize(request)
  if (!access.db) return access.response
  const { db, userId } = access

  const { date } = riyadhNow()
  try {
    const facts = await collectDailyFacts(db, date)
    const { data, error } = await db.from(DAILY_REPORTS_TABLE)
      .upsert({
        report_date: date, status: 'pending', facts, summary: null, model: null, error: null,
        requested_by: userId, started_at: null, finished_at: null,
      }, { onConflict: 'report_date' })
      .select(COLUMNS)
      .single()
    if (error) {
      console.error('daily-report refresh:', error.message)
      return reply({ error: tableError(error.message) }, 500)
    }
    return reply({ report: data, today: date, assistantOnline: await assistantOnline(db) })
  } catch (error) {
    console.error('daily-report refresh:', (error as Error).message)
    return reply({ error: 'تعذر حساب أرقام اليوم.' }, 500)
  }
}
