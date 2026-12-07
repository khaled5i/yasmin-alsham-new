// أدوات المساعد الذكي الثابتة — أرقام محسوبة بنفس قواعد صفحات النظام بدل استعلام حر يكتبه Opus.
//
// لماذا: الاستعلام الحر قد ينسى قاعدة (الخصم، الدفعات المضافة، المختلط، المرتجعات) فيطلع رقم يخالف صفحة التقارير.
// هنا كل أداة تقرأ وتحسب كما تفعل الصفحة المقابلة، والاستعلام الحر يبقى للأسئلة غير المتوقعة فقط.
//
// يُحمَّل من الجسر (scripts/ai-bridge/assistant-mcp.mjs، بلا مسارات @/) ومن مسارات الـ API؛
// لذلك يستورد ملفات المشروع بمسارات نسبية فقط، ولا يُنشئ عميلًا.
//
// مصدر كل قاعدة:
//   salesSummary   ← تقارير كامل المؤسسة (dashboard/accounting/tailoring/organization-reports):
//                    التفصيل = حركات الطلبات (getDeliveredOrdersIncome) + الواردات اليدوية بلا طلب،
//                    الأقمشة = income فرع fabrics (المختلط يُقسم، المرتجع سالب)، النساء = حركات غير المصروفات.
//                    أي تغيير في تلك القواعد يجب أن يُنقل إلى هنا.
//   ordersOverview ← التقرير اليومي (collectDailyFacts).

import type { SupabaseClient } from '@supabase/supabase-js'
import { computePaymentBreakdown, type OrderPaymentInput } from '../payment-breakdown'
import { collectDailyFacts, riyadhNow, shiftDate, type DailyReportFacts } from './daily-report'

export type ToolResult<T> = { ok: true; value: T } | { ok: false; error: string }
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error })

const PAGE = 1000
const MAX_ROWS = 20_000
const isDate = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
const text = (value: unknown, max = 80) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const money = (value: number) => Math.round(value * 100) / 100

/** يوم الرياض لقيمة تاريخ/وقت (تاريخ مجرد = نفس اليوم). */
export function riyadhDay(value: string | null | undefined): string | null {
  if (!value) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return null
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(parsed)
}

/** يقرأ كل الصفوف على دفعات (حد PostgREST الافتراضي 1000). */
async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    const page = (data ?? []) as T[]
    rows.push(...page)
    if (page.length < PAGE) break
  }
  return rows
}

async function workerNames(client: SupabaseClient): Promise<Map<string, string>> {
  const { data: workers, error } = await client.from('workers').select('id, user_id, worker_type')
  if (error) throw new Error(error.message)
  const ids = (workers ?? []).map(row => row.user_id).filter(Boolean)
  const { data: users, error: usersError } = ids.length ? await client.from('users').select('id, full_name').in('id', ids) : { data: [], error: null }
  if (usersError) throw new Error(usersError.message)
  const byUser = new Map((users ?? []).map(row => [row.id as string, text(row.full_name, 40)]))
  return new Map((workers ?? []).map(row => [row.id as string, (row.user_id && byUser.get(row.user_id)) || 'عامل']))
}

// ---------------------------------------------------------------- المبيعات

interface Bucket { total: number; cash: number; network: number; operations: number }
const bucket = (): Bucket => ({ total: 0, cash: 0, network: 0, operations: 0 })

export interface SalesSummary {
  from: string
  to: string
  departments: { tailoring: Bucket; fabrics: Bucket & { refunds: number }; women: Bucket }
  total: Bucket
  /** يوم بيوم إن كانت الفترة 62 يومًا أو أقل. */
  byDay?: { date: string; tailoring: number; fabrics: number; women: number; total: number }[]
  notes: string[]
}

type Department = 'tailoring' | 'fabrics' | 'women'
interface Entry { department: Department; day: string; method: 'cash' | 'network'; amount: number; operation: string; refund?: boolean }

interface OrderIncomeRow extends OrderPaymentInput {
  id: string
  order_received_date: string | null
  delivery_date: string | null
  updated_at: string | null
  created_at: string | null
}

async function tailoringEntries(client: SupabaseClient): Promise<Entry[]> {
  const columns = 'id, price, paid_amount, deposit_amount, payment_method, pre_delivery_cash_amount, pre_delivery_network_amount, '
    + 'remaining_payment_method, remaining_cash_amount, remaining_network_amount, order_received_date, delivery_date, updated_at, created_at'
  const [orders, payments, manual] = await Promise.all([
    fetchAll<OrderIncomeRow>((from, to) => client.from('orders').select(columns).eq('branch', 'tailoring').neq('status', 'cancelled').order('created_at').range(from, to)),
    fetchAll<{ id: string; order_id: string; method: string; amount: number | string; occurred_at: string }>((from, to) =>
      client.from('order_additional_payments').select('id, order_id, method, amount, occurred_at').eq('branch', 'tailoring').order('occurred_at').range(from, to)),
    fetchAll<{ id: string; amount: number | string; payment_method: string | null; created_at: string | null; date: string | null; order_id: string | null }>((from, to) =>
      client.from('income').select('id, amount, payment_method, created_at, date, order_id').eq('branch', 'tailoring').is('order_id', null).order('date').range(from, to)),
  ])
  const byOrder = new Map<string, typeof payments>()
  for (const payment of payments) byOrder.set(payment.order_id, [...(byOrder.get(payment.order_id) ?? []), payment])

  const entries: Entry[] = []
  const push = (operation: string, method: 'cash' | 'network', amount: number, at: string | null | undefined) => {
    const day = riyadhDay(at ?? null)
    if (amount < 0.005 || !day) return
    entries.push({ department: 'tailoring', day, method, amount: money(amount), operation })
  }
  for (const order of orders) {
    const breakdown = computePaymentBreakdown(order)
    const extra = byOrder.get(order.id) ?? []
    let extraCash = 0
    let extraNetwork = 0
    for (const payment of extra) {
      if (payment.method === 'cash') extraCash += Number(payment.amount) || 0
      else extraNetwork += Number(payment.amount) || 0
    }
    const received = order.order_received_date || order.created_at
    const delivered = order.delivery_date || order.updated_at || order.created_at
    push(`${order.id}-deposit-cash`, 'cash', Math.max(0, breakdown.preDeliveryCash - extraCash), received)
    push(`${order.id}-deposit-network`, 'network', Math.max(0, breakdown.preDeliveryNetwork - extraNetwork), received)
    for (const payment of extra) push(`${order.id}-payment-${payment.id}`, payment.method === 'cash' ? 'cash' : 'network', Number(payment.amount) || 0, payment.occurred_at)
    push(`${order.id}-delivery-cash`, 'cash', breakdown.remainingCash, delivered)
    push(`${order.id}-delivery-network`, 'network', breakdown.remainingNetwork, delivered)
  }
  for (const item of manual) {
    const day = riyadhDay(item.created_at || item.date)
    if (!day) continue
    entries.push({ department: 'tailoring', day, method: item.payment_method === 'network' ? 'network' : 'cash', amount: Number(item.amount) || 0, operation: `manual-${item.id}` })
  }
  return entries
}

async function fabricEntries(client: SupabaseClient, from: string, to: string): Promise<Entry[]> {
  const rows = await fetchAll<{ id: string; amount: number | string; payment_method: string | null; cash_amount: number | string | null; network_amount: number | string | null; date: string | null }>((start, end) =>
    client.from('income').select('id, amount, payment_method, cash_amount, network_amount, date').eq('branch', 'fabrics').gte('date', from).lte('date', to).order('date').range(start, end))
  const entries: Entry[] = []
  for (const row of rows) {
    const day = String(row.date ?? '').slice(0, 10)
    const amount = Number(row.amount) || 0
    const operation = `fabrics-${row.id}`
    if (row.payment_method === 'mixed') {
      const network = Math.max(0, Number(row.network_amount) || 0)
      const cash = Math.max(0, Number(row.cash_amount) || 0)
      if (network > 0) entries.push({ department: 'fabrics', day, method: 'network', amount: network, operation })
      if (cash > 0) entries.push({ department: 'fabrics', day, method: 'cash', amount: cash, operation })
      continue
    }
    entries.push({ department: 'fabrics', day, method: row.payment_method === 'network' ? 'network' : 'cash', amount, operation, refund: amount < 0 })
  }
  return entries
}

async function womenEntries(client: SupabaseClient, from: string, to: string): Promise<Entry[]> {
  // هامش يوم من الجهتين ثم الفلترة بيوم الرياض.
  const rows = await fetchAll<{ id: string; amount: number | string; payment_method: string | null; occurred_at: string | null; transaction_kind: string | null; source: string | null }>((start, end) =>
    client.from('women_workshop_transactions').select('id, amount, payment_method, occurred_at, transaction_kind, source')
      .gte('occurred_at', `${shiftDate(from, -1)}T00:00:00Z`).lt('occurred_at', `${shiftDate(to, 2)}T00:00:00Z`).order('occurred_at').range(start, end))
  return rows
    .filter(row => row.transaction_kind !== 'expense' && row.source !== 'manual_expense')
    .flatMap(row => {
      const day = riyadhDay(row.occurred_at)
      return day ? [{ department: 'women' as const, day, method: row.payment_method === 'card' ? 'network' as const : 'cash' as const, amount: Number(row.amount) || 0, operation: `women-${row.id}` }] : []
    })
}

/** مبيعات (واردات) الفترة من..إلى (شاملة، بتوقيت الرياض) لكل قسم، كما في «تقارير كامل المؤسسة». */
export async function salesSummary(client: SupabaseClient, input: { from?: unknown; to?: unknown }): Promise<ToolResult<SalesSummary>> {
  const today = riyadhNow().date
  const from = isDate(input.from) ? input.from : today
  const to = isDate(input.to) ? input.to : from
  if (to < from) return fail('تاريخ النهاية قبل البداية.')
  if (Date.parse(to) - Date.parse(from) > 800 * 86_400_000) return fail('الفترة أطول من سنتين؛ قسّمها.')

  const [tailoring, fabrics, women] = await Promise.all([tailoringEntries(client), fabricEntries(client, from, to), womenEntries(client, from, to)])
  const inRange = [...tailoring, ...fabrics, ...women].filter(entry => entry.day >= from && entry.day <= to)

  const departments = { tailoring: bucket(), fabrics: { ...bucket(), refunds: 0 }, women: bucket() }
  const total = bucket()
  const operations: Record<Department | 'all', Set<string>> = { tailoring: new Set(), fabrics: new Set(), women: new Set(), all: new Set() }
  const days = new Map<string, { tailoring: number; fabrics: number; women: number }>()
  for (const entry of inRange) {
    for (const target of [departments[entry.department], total]) {
      target.total += entry.amount
      target[entry.method] += entry.amount
    }
    if (entry.refund) departments.fabrics.refunds += entry.amount
    else { operations[entry.department].add(entry.operation); operations.all.add(entry.operation) }
    const day = days.get(entry.day) ?? { tailoring: 0, fabrics: 0, women: 0 }
    day[entry.department] += entry.amount
    days.set(entry.day, day)
  }
  const round = <B extends Bucket>(value: B, key: Department | 'all'): B => ({ ...value, total: money(value.total), cash: money(value.cash), network: money(value.network), operations: operations[key].size })

  const spanDays = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1
  return { ok: true, value: {
    from, to,
    departments: {
      tailoring: round(departments.tailoring, 'tailoring'),
      fabrics: { ...round(departments.fabrics, 'fabrics'), refunds: money(departments.fabrics.refunds) },
      women: round(departments.women, 'women'),
    },
    total: round(total, 'all'),
    byDay: spanDays <= 62
      ? [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({
        date, tailoring: money(value.tailoring), fabrics: money(value.fabrics), women: money(value.women), total: money(value.tailoring + value.fabrics + value.women),
      }))
      : undefined,
    notes: [
      'التفصيل = ما قُبض فعلًا: العربون بتاريخ استلام الطلب، الدفعات المضافة بتاريخها، والمتبقي بتاريخ التسليم، مع الواردات اليدوية. ليس قيمة الطلبات الجديدة.',
      'الأقمشة: المبيعة المختلطة مقسومة كاش/شبكة، والمرتجعات (refunds) سالبة ومطروحة من الإجمالي.',
      'operations = عدد العمليات (المرتجعات لا تُعد).',
    ],
  } }
}

// ---------------------------------------------------------------- الطلبات

/** قائمة الجاهز غير المستلم كاملة تقريبًا للمساعد (التقرير اليومي يعرض أول 10 فقط)، حتى لا يحسب «جاهز من متى» بنفسه. */
const OVERVIEW_READY_LIMIT = 150

export async function ordersOverview(client: SupabaseClient): Promise<ToolResult<DailyReportFacts>> {
  return { ok: true, value: await collectDailyFacts(client, riyadhNow().date, { readyListLimit: OVERVIEW_READY_LIMIT }) }
}

const STATUS_AR: Record<string, string> = {
  pending: 'جديد', in_progress: 'قيد الخياطة', completed: 'مكتمل (لم يُستلم)', delivered: 'مسلَّم', cancelled: 'ملغى',
}

export async function orderDetails(client: SupabaseClient, input: { order_number?: unknown }): Promise<ToolResult<Record<string, unknown>>> {
  const number = text(String(input.order_number ?? ''), 20).replace(/^#/, '')
  if (!number) return fail('رقم الطلب مطلوب.')
  const columns = 'id, order_number, client_name, client_phone, description, fabric, status, price, paid_amount, remaining_amount, payment_status, '
    + 'due_date, customer_due_date, proof_delivery_date, has_second_proof, second_proof_date, second_proof_completed, delivery_date, order_received_date, created_at, '
    + 'worker_id, cutter_id, cut_at, worker_completed_at, admin_completed_at, is_urgent, is_pre_booking, is_printed, alteration_count, taken_by, notes, admin_notes, has_shak_work, shak_completed, deleted_at'
  const { data: order, error } = await client.from('orders').select(columns).eq('order_number', number).maybeSingle()
  if (error) return fail(error.message)
  if (!order) return fail(`لا يوجد طلب برقم ${number}.`)
  const row = order as unknown as Record<string, unknown>
  const [names, alterations, payments] = await Promise.all([
    workerNames(client),
    client.from('alterations').select('alteration_number, alteration_type, description, error_type, created_at, alteration_due_date').eq('original_order_id', row.id as string).order('created_at'),
    client.from('order_additional_payments').select('method, amount, occurred_at').eq('order_id', row.id as string).order('occurred_at'),
  ])
  return { ok: true, value: {
    ...row,
    status_ar: row.deleted_at ? 'محذوف — في سلة المحذوفات' : STATUS_AR[String(row.status)] ?? row.status,
    tailor: row.worker_id ? names.get(row.worker_id as string) ?? 'عامل' : null,
    cutter: row.cutter_id ? names.get(row.cutter_id as string) ?? 'عامل' : null,
    alterations: alterations.data ?? [],
    additional_payments: payments.data ?? [],
  } }
}

/** أرقام جوال بصيغ مختلفة لنفس الرقم السعودي: آخر 9 أرقام. */
const phoneTail = (value: string) => value.replace(/\D/g, '').slice(-9)

export async function customerProfile(client: SupabaseClient, input: { phone?: unknown; name?: unknown }): Promise<ToolResult<Record<string, unknown>>> {
  const phone = phoneTail(String(input.phone ?? ''))
  const name = text(input.name, 60).replace(/[%,()]/g, ' ').trim()
  if (phone.length < 7 && name.length < 2) return fail('أعطني رقم الجوال أو اسم العميلة.')
  const orderColumns = 'order_number, client_name, client_phone, status, price, paid_amount, remaining_amount, due_date, customer_due_date, delivery_date, created_at, deleted_at'
  const ordersQuery = client.from('orders').select(orderColumns).order('created_at', { ascending: false }).limit(60)
  const altQuery = client.from('alterations').select('alteration_number, client_name, client_phone, alteration_type, error_type, price, created_at').order('created_at', { ascending: false }).limit(60)
  const fabricQuery = client.from('income').select('date, amount, buyer_name, buyer_phone, customer_name, fabric_items, quantity_meters').eq('branch', 'fabrics').order('date', { ascending: false }).limit(60)
  const [orders, alterations, fabrics] = await Promise.all(phone.length >= 7
    ? [ordersQuery.ilike('client_phone', `%${phone}%`), altQuery.ilike('client_phone', `%${phone}%`), fabricQuery.ilike('buyer_phone', `%${phone}%`)]
    : [ordersQuery.ilike('client_name', `%${name}%`), altQuery.ilike('client_name', `%${name}%`), fabricQuery.or(`buyer_name.ilike.%${name}%,customer_name.ilike.%${name}%`)])
  for (const result of [orders, alterations]) if (result.error) return fail(result.error.message)
  const orderRows = (orders.data ?? []) as unknown as Record<string, unknown>[]
  const distinctPeople = new Set(orderRows.map(row => phoneTail(String(row.client_phone ?? '')) || String(row.client_name ?? '')))
  return { ok: true, value: {
    matchedBy: phone.length >= 7 ? 'phone' : 'name',
    warning: distinctPeople.size > 1 ? `البحث بالاسم طابق ${distinctPeople.size} عميلات مختلفات (أرقام مختلفة)؛ لا تجمعهن كعميلة واحدة.` : undefined,
    orders: orderRows.map(row => ({ ...row, status_ar: (row as { deleted_at?: string | null }).deleted_at ? 'محذوف — في سلة المحذوفات' : STATUS_AR[String(row.status)] ?? row.status })),
    ordersCount: orderRows.length,
    openRemaining: money(orderRows.filter(row => row.status !== 'cancelled' && row.status !== 'delivered').reduce((sum, row) => sum + Math.max(0, Number(row.remaining_amount) || 0), 0)),
    alterations: alterations.data ?? [],
    fabricPurchases: fabrics.error ? [] : fabrics.data ?? [],
  } }
}

// ---------------------------------------------------------------- ضغط الخياطين (تنبيه قبل التأخير)

export interface WorkloadRow {
  tailor: string
  /** طلبات مفتوحة عليه */
  open: number
  late: number
  dueNext7: number
  dueNext14: number
  /** متوسط ما ينهيه في الأسبوع (آخر 4 أسابيع) */
  weeklyRate: number
  /** متوسط الأيام من القص (cut_at) إلى إكمال الخياط (worker_completed_at) لما أكمله في آخر 90 يومًا؛ null = لا بيانات */
  avgCutToDoneDays: number | null
  /** عدد الطلبات التي حُسب منها المتوسط (أقل من 5 = لا يُعتمد عليه) */
  cutToDoneSample: number
  /** dueNext7 أكبر بوضوح من معدله */
  atRisk: boolean
}

/** الفترة التي يُحسب منها متوسط القص←الإكمال. */
const SPEED_WINDOW_DAYS = 90

export async function workloadForecast(client: SupabaseClient): Promise<ToolResult<{ date: string; tailors: WorkloadRow[]; unassignedDueNext7: number; notes: string[] }>> {
  const today = riyadhNow().date
  const since = `${shiftDate(today, -28)}T00:00:00+03:00`
  const speedSince = `${shiftDate(today, -SPEED_WINDOW_DAYS)}T00:00:00+03:00`
  const [names, open, done] = await Promise.all([
    workerNames(client),
    fetchAll<{ worker_id: string | null; due_date: string | null }>((from, to) =>
      client.from('orders').select('worker_id, due_date').in('status', ['pending', 'in_progress']).is('deleted_at', null).range(from, to)),
    fetchAll<{ worker_id: string | null; cut_at: string | null; worker_completed_at: string }>((from, to) =>
      client.from('orders').select('worker_id, cut_at, worker_completed_at').not('worker_id', 'is', null)
        .gte('worker_completed_at', speedSince).order('worker_completed_at').range(from, to)),
  ])
  const finished = new Map<string, number>()
  const speed = new Map<string, { days: number; count: number }>()
  const sinceMs = Date.parse(since)
  for (const row of done) {
    if (!row.worker_id) continue
    const completed = Date.parse(row.worker_completed_at)
    if (completed >= sinceMs) finished.set(row.worker_id, (finished.get(row.worker_id) ?? 0) + 1)
    const cut = row.cut_at ? Date.parse(row.cut_at) : NaN
    if (Number.isNaN(cut) || completed < cut) continue
    const entry = speed.get(row.worker_id) ?? { days: 0, count: 0 }
    entry.days += (completed - cut) / 86_400_000
    entry.count++
    speed.set(row.worker_id, entry)
  }
  const emptyRow = (id: string): WorkloadRow => ({
    tailor: names.get(id) ?? 'عامل', open: 0, late: 0, dueNext7: 0, dueNext14: 0, weeklyRate: 0, avgCutToDoneDays: null, cutToDoneSample: 0, atRisk: false,
  })
  const rows = new Map<string, WorkloadRow>()
  let unassignedDueNext7 = 0
  for (const order of open) {
    if (!order.due_date) continue
    const days = Math.round((Date.parse(`${order.due_date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
    if (!order.worker_id) { if (days >= 0 && days < 7) unassignedDueNext7++; continue }
    const row = rows.get(order.worker_id) ?? emptyRow(order.worker_id)
    row.open++
    if (days < 0) row.late++
    else if (days < 7) row.dueNext7++
    if (days >= 0 && days < 14) row.dueNext14++
    rows.set(order.worker_id, row)
  }
  // خياط بلا طلبات مفتوحة الآن لكنه أنجز مؤخرًا يظهر أيضًا: هو مرشح للتوزيع.
  for (const id of speed.keys()) if (!rows.has(id)) rows.set(id, emptyRow(id))
  for (const id of finished.keys()) if (!rows.has(id)) rows.set(id, emptyRow(id))
  const tailors = [...rows.entries()].map(([id, row]) => {
    const weeklyRate = Math.round(((finished.get(id) ?? 0) / 4) * 10) / 10
    const pace = speed.get(id)
    // الحمل المستحق هذا الأسبوع مع المتأخر أكبر من معدله بـ 30%، وعلى الأقل 3 طلبات.
    const load = row.dueNext7 + row.late
    return {
      ...row,
      weeklyRate,
      avgCutToDoneDays: pace?.count ? Math.round((pace.days / pace.count) * 10) / 10 : null,
      cutToDoneSample: pace?.count ?? 0,
      atRisk: load >= 3 && load > weeklyRate * 1.3,
    }
  }).sort((a, b) => Number(b.atRisk) - Number(a.atRisk) || (b.dueNext7 + b.late) - (a.dueNext7 + a.late))
  return { ok: true, value: { date: today, tailors, unassignedDueNext7, notes: [
    'weeklyRate = عدد ما أكمله في الأسبوع (آخر 4 أسابيع): يقيس الكمية لا السرعة.',
    `avgCutToDoneDays = متوسط الأيام من القص إلى إكمال الخياط (آخر ${SPEED_WINDOW_DAYS} يومًا): الأقل أسرع. cutToDoneSample أقل من 5 = عينة صغيرة لا يُبنى عليها حكم.`,
    'لا تصف خياطًا بالأسرع أو الأفضل إلا بمقارنة الرقمين معًا مع ذكرهما.',
  ] } }
}

// ---------------------------------------------------------------- ملخص الافتتاح (ما يظهر عند فتح المساعد)

export interface AssistantBriefingItem {
  tone: 'alert' | 'info'
  text: string
  /** سؤال جاهز يُرسل عند الضغط */
  ask: string
}

/** بنود قصيرة من الأرقام فقط (بلا Opus)، الأهم أولًا. */
export function buildBriefing(facts: DailyReportFacts, workload: { tailors: WorkloadRow[]; unassignedDueNext7: number }): AssistantBriefingItem[] {
  const items: AssistantBriefingItem[] = []
  if (facts.late.pastCustomerDate) items.push({ tone: 'alert', text: `${facts.late.pastCustomerDate} طلب تجاوز موعد العميلة نفسه`, ask: 'شو الطلبات اللي تجاوزت موعد العميلة؟ ومين خياطها؟' })
  if (facts.late.total) items.push({ tone: 'alert', text: `${facts.late.total} طلب متأخر عن موعد الورشة${facts.late.unassigned ? ` (${facts.late.unassigned} بلا خياط)` : ''}`, ask: 'اعرضلي الطلبات المتأخرة عن موعد الورشة مرتبة حسب التأخير.' })
  const atRisk = workload.tailors.filter(row => row.atRisk)
  if (atRisk.length) {
    const names = atRisk.slice(0, 3).map(row => `${row.tailor} (${row.dueNext7 + row.late} مقابل ${row.weeklyRate} بالأسبوع)`).join('، ')
    items.push({ tone: 'alert', text: `ضغط هالأسبوع أكبر من المعتاد: ${names}`, ask: 'مين من الخياطين عليه ضغط هالأسبوع أكتر من معدله؟ واقترح توزيع.' })
  }
  if (workload.unassignedDueNext7) items.push({ tone: 'alert', text: `${workload.unassignedDueNext7} طلب موعده خلال أسبوع وبلا خياط`, ask: 'شو الطلبات اللي موعدها خلال أسبوع وبلا خياط؟' })
  if (facts.dueToday.total) items.push({ tone: 'info', text: `${facts.dueToday.total} طلب موعده بالورشة اليوم`, ask: 'شو الطلبات اللي موعدها بالورشة اليوم؟' })
  if (facts.proofsToday.length) items.push({ tone: 'info', text: `${facts.proofsToday.length} بروفا اليوم`, ask: 'مين عندها بروفا اليوم؟' })
  if (facts.storeOrders.total) items.push({ tone: 'info', text: `${facts.storeOrders.total} طلب متجر مدفوع ينتظر التجهيز`, ask: 'شو طلبات المتجر المدفوعة اللي لسا ما تجهزت؟' })
  if (facts.ready.over7Days) items.push({ tone: 'info', text: `${facts.ready.over7Days} طلب جاهز من أكتر من أسبوع وما استلمته العميلة`, ask: 'شو الطلبات الجاهزة من أكتر من أسبوع وما انستلمت؟ وكم المتبقي عليها؟' })
  return items.slice(0, 6)
}
