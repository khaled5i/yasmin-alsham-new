// «افتحلي…»: المساعد يفتح للمدير طلبًا أو تعديلًا أو صفحة على الشاشة (أداة open_on_screen).
//
// الفتح عرض فقط، لا يغيّر شيئًا في النظام، فلا يحتاج ضغطة «تنفيذ». أي تغيير بعد الفتح يبقى عبر propose_action.
// المسار: خادم الأدوات يتحقق هنا (resolveScreen) ويكتب الأمر في ملف ⇒ الجسر يحفظه في meta.screen للرد
// ⇒ الزر العائم ينفّذه مرة واحدة عند وصول الرد (لا عند إعادة فتح محادثة قديمة).
// الصفحات قائمة مغلقة؛ المتصفح لا يقبل إلا مسارًا من هذه القائمة (sanitizeScreen).
//
// يُحمَّل من الجسر (بلا مسارات @/) ومن مسار الـ API والواجهة، فلا يستورد شيئًا من المشروع.

import type { SupabaseClient } from '@supabase/supabase-js'

export type AssistantScreenCommand =
  | { kind: 'order'; id: string; number: string }
  | { kind: 'alteration'; id: string; number: string; href: string }
  | { kind: 'page'; href: string; label: string }

interface ScreenPage { path: string; label: string }

export const SCREEN_PAGES = {
  home: { path: '/dashboard', label: 'الرئيسية' },
  orders: { path: '/dashboard/orders', label: 'الطلبات' },
  add_order: { path: '/dashboard/add-order', label: 'إضافة طلب' },
  completed_orders: { path: '/dashboard/completed-orders', label: 'الطلبات المكتملة' },
  delivered_orders: { path: '/dashboard/delivered-orders', label: 'الطلبات المسلَّمة' },
  alterations: { path: '/dashboard/alterations', label: 'التعديلات' },
  appointments: { path: '/dashboard/appointments', label: 'المواعيد' },
  order_schedule: { path: '/dashboard/order-schedule', label: 'جدول الطلبات' },
  workers: { path: '/dashboard/workers', label: 'إدارة العمال' },
  worker_monitoring: { path: '/dashboard/worker-monitoring', label: 'متابعة العمال' },
  accounting: { path: '/dashboard/accounting', label: 'المحاسبة' },
  fabrics_accounting: { path: '/dashboard/accounting/fabrics', label: 'محاسبة الأقمشة' },
  organization_reports: { path: '/dashboard/accounting/tailoring/organization-reports', label: 'تقارير كامل المؤسسة' },
  fabrics: { path: '/dashboard/fabrics', label: 'الأقمشة' },
  reports: { path: '/dashboard/reports', label: 'التقارير' },
  daily_report: { path: '/dashboard/daily-report', label: 'التقرير اليومي' },
  whatsapp_stats: { path: '/dashboard/whatsapp-stats', label: 'إحصائيات واتساب' },
} as const satisfies Record<string, ScreenPage>

export type ScreenPageKey = keyof typeof SCREEN_PAGES

/** فلاتر صفحة الطلبات كما تقرؤها من الرابط (src/app/dashboard/orders/page.tsx). */
export const ORDERS_STATUS_FILTERS = {
  pending: 'جديدة لم تبدأ',
  in_progress: 'قيد الخياطة',
  urgent: 'المستعجلة',
  pre_booking: 'الحجز المسبق',
  has_alterations: 'عليها تعديل',
  needs_review: 'تحتاج مراجعة',
  incomplete_progress: 'غير مكتملة التقدم',
} as const
const DATE_TYPES = { delivery: 'موعد التسليم', proof: 'موعد البروفا' } as const

export const SCREEN_HELP = `open_on_screen يفتح للمدير على شاشته فورًا (عرض فقط، لا يغيّر شيئًا ولا يحتاج «تنفيذ»). واحد من:
- طلب: { order_number } ⇒ تنفتح نافذة الطلب.
- تعديل: { alteration_number } ⇒ تنفتح صفحة التعديل.
- صفحة: { page } واحدة من: ${Object.entries(SCREEN_PAGES).map(([key, page]) => `${key} (${page.label})`).join('، ')}.
  مع page = orders يمكن إضافة فلتر: date (YYYY-MM-DD) مع date_type (delivery موعد التسليم، proof البروفا)، أو status (${Object.entries(ORDERS_STATUS_FILTERS).map(([key, label]) => `${key} ${label}`).join('، ')})، أو search (اسم أو جوال أو رقم).
أمر فتح واحد في الرد؛ الأخير يغلب.`

type Result<T> = { ok: true; value: T } | { ok: false; error: string }
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error })
const str = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim().slice(0, max) : '')
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))

export const alterationHref = (id: string) => `/dashboard/alterations/add?editId=${encodeURIComponent(id)}`

/** يبني رابط صفحة الطلبات بفلترها؛ يرجع خطأ مفهومًا لـ Opus إن كان الفلتر غير صالح. */
function ordersHref(args: Record<string, unknown>): Result<{ href: string; label: string }> {
  const query = new URLSearchParams()
  const parts: string[] = []
  const date = str(args.date, 10)
  if (date) {
    if (!isDate(date)) return fail('date بصيغة YYYY-MM-DD.')
    const type = str(args.date_type, 20) || 'delivery'
    if (!(type in DATE_TYPES)) return fail('date_type: delivery أو proof.')
    query.set('date', date)
    query.set('type', type)
    parts.push(`${DATE_TYPES[type as keyof typeof DATE_TYPES]} ${date}`)
  }
  const status = str(args.status, 30)
  if (status) {
    if (!(status in ORDERS_STATUS_FILTERS)) return fail(`status غير معروف. المتاح: ${Object.keys(ORDERS_STATUS_FILTERS).join('، ')}.`)
    query.set('status', status)
    parts.push(ORDERS_STATUS_FILTERS[status as keyof typeof ORDERS_STATUS_FILTERS])
  }
  const search = str(args.search, 60).replace(/[\r\n]+/g, ' ')
  if (search) {
    query.set('q', search)
    parts.push(`بحث «${search}»`)
  }
  const qs = query.toString()
  return { ok: true, value: { href: `${SCREEN_PAGES.orders.path}${qs ? `?${qs}` : ''}`, label: `الطلبات${parts.length ? ` (${parts.join('، ')})` : ''}` } }
}

/** يتحقق من أمر الفتح ويحوّله إلى معرّفات ورابط. */
export async function resolveScreen(db: SupabaseClient, raw: unknown): Promise<Result<AssistantScreenCommand>> {
  const args = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const orderNumber = str(args.order_number, 20).replace(/^#/, '')
  const alterationNumber = str(args.alteration_number, 20).replace(/^#/, '')
  const page = str(args.page, 40)
  if ([orderNumber, alterationNumber, page].filter(Boolean).length !== 1) return fail('أعط واحدًا فقط: order_number أو alteration_number أو page.')

  if (orderNumber) {
    const { data, error } = await db.from('orders').select('id, order_number').eq('order_number', orderNumber).limit(2)
    if (error) return fail(`تعذر البحث عن الطلب: ${error.message}`)
    if (!data?.length) return fail(`لا يوجد طلب برقم ${orderNumber}. إن كان عندك اسم العميلة فابحث بـ customer_profile.`)
    return { ok: true, value: { kind: 'order', id: String(data[0].id), number: String(data[0].order_number) } }
  }

  if (alterationNumber) {
    const { data, error } = await db.from('alterations').select('id, alteration_number').eq('alteration_number', alterationNumber).limit(2)
    if (error) return fail(`تعذر البحث عن التعديل: ${error.message}`)
    if (!data?.length) return fail(`لا يوجد تعديل برقم ${alterationNumber}.`)
    const id = String(data[0].id)
    return { ok: true, value: { kind: 'alteration', id, number: String(data[0].alteration_number), href: alterationHref(id) } }
  }

  if (!(page in SCREEN_PAGES)) return fail(`صفحة غير معروفة. المتاح: ${Object.keys(SCREEN_PAGES).join('، ')}.`)
  if (page === 'orders') {
    const built = ordersHref(args)
    if (!built.ok) return built
    return { ok: true, value: { kind: 'page', ...built.value } }
  }
  if (args.date || args.status || args.search) return fail('الفلاتر (date/status/search) لصفحة orders فقط.')
  const target = SCREEN_PAGES[page as ScreenPageKey]
  return { ok: true, value: { kind: 'page', href: target.path, label: target.label } }
}

/** ما يقوله زر الفتح وما يظهر تحت الرد. */
export function screenLabel(command: AssistantScreenCommand): string {
  if (command.kind === 'order') return `الطلب ${command.number}`
  if (command.kind === 'alteration') return `التعديل ${command.number}`
  return command.label
}

const ALLOWED_PATHS = new Set<string>(Object.values(SCREEN_PAGES).map(page => page.path))

/** يقرأ meta.screen من القاعدة قبل إرساله للمتصفح: لا مسار خارج القائمة ولا رابط خارجي. */
export function sanitizeScreen(raw: unknown): AssistantScreenCommand | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const value = raw as Record<string, unknown>
  const id = str(value.id, 64)
  const number = str(value.number, 20)
  if (value.kind === 'order' && id && number) return { kind: 'order', id, number }
  if (value.kind === 'alteration' && id && number) return { kind: 'alteration', id, number, href: alterationHref(id) }
  if (value.kind === 'page' && typeof value.href === 'string') {
    let url: URL
    try { url = new URL(value.href, 'https://local.invalid') } catch { return undefined }
    if (url.origin !== 'https://local.invalid' || !ALLOWED_PATHS.has(url.pathname.replace(/\/$/, '') || '/dashboard')) return undefined
    return { kind: 'page', href: `${url.pathname}${url.search}`, label: str(value.label, 120) || 'الصفحة' }
  }
  return undefined
}
