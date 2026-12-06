// إجراءات المساعد الذكي على الطلبات (المرحلة 2).
//
// المساعد لا يكتب في القاعدة. يستدعي أداة propose_action، فنتحقق هنا من الطلب والعامل والتواريخ (resolveAction)
// ونحفظ الاقتراح؛ وعند ضغط المدير «تنفيذ» يُعاد التحقق ويُنفَّذ على الخادم (executeAction).
// القائمة مغلقة عمدًا: لا شيء يمس المال أو حالة الطلب (التسليم يولّد فواتير وإشعارات)؛ تُوسَّع نوعًا نوعًا.
// قواعد القاعدة نفسها (مثل «القصّاص قبل الخياط») تبقى مطبّقة عبر triggers جدول orders.
//
// يُحمَّل من الجسر (بلا مسارات @/) ومن مسار الـ API، فلا يستورد شيئًا من المشروع.

import type { SupabaseClient } from '@supabase/supabase-js'

export const ASSISTANT_ACTION_KINDS = ['assign_cutter', 'assign_tailor', 'set_dates', 'add_admin_note', 'set_urgent'] as const
export type AssistantActionKind = (typeof ASSISTANT_ACTION_KINDS)[number]

/** وصف الأنواع ومعاملاتها كما يراها Opus في تعريف الأداة. */
export const ASSISTANT_ACTIONS_HELP = `الأنواع المتاحة (كلها على طلب تفصيل واحد يُحدَّد بـ order_number):
- assign_cutter: إسناد القصّاص. params: { order_number, worker_name } — القصّاص يجب أن يكون مدير ورشة.
- assign_tailor: إسناد الخياط. params: { order_number, worker_name } — يجب أن يكون للطلب قصّاص أولًا.
- set_dates: تغيير مواعيد. params: { order_number, due_date?, customer_due_date?, proof_delivery_date?, second_proof_date? } بصيغة YYYY-MM-DD (واحد على الأقل). due_date موعد الورشة، customer_due_date موعد العميلة.
- add_admin_note: إضافة ملاحظة إدارية للطلب (تُلحق بالملاحظات السابقة). params: { order_number, note }
- set_urgent: تعليم الطلب مستعجلًا أو إزالة العلامة. params: { order_number, urgent: true|false }`

const DATE_FIELDS = ['due_date', 'customer_due_date', 'proof_delivery_date', 'second_proof_date'] as const
type DateField = (typeof DATE_FIELDS)[number]
const DATE_LABELS: Record<DateField, string> = {
  due_date: 'موعد الورشة',
  customer_due_date: 'موعد العميلة',
  proof_delivery_date: 'موعد البروفا',
  second_proof_date: 'موعد البروفا الثانية',
}

export interface ResolvedAction {
  kind: AssistantActionKind
  /** معاملات جاهزة للتنفيذ: معرّف الطلب والعامل، لا الأسماء. */
  params: Record<string, unknown>
  /** ما يراه المدير على بطاقة التأكيد. */
  summary: string
}

export type ActionResult<T> = { ok: true; value: T } | { ok: false; error: string }
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error })

const isKind = (value: unknown): value is AssistantActionKind =>
  typeof value === 'string' && (ASSISTANT_ACTION_KINDS as readonly string[]).includes(value)
const isDate = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
const str = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim().slice(0, max) : '')

interface OrderRef {
  id: string
  order_number: string
  client_name: string | null
  status: string
  worker_id: string | null
  cutter_id: string | null
}

async function findOrder(client: SupabaseClient, orderNumber: unknown): Promise<ActionResult<OrderRef>> {
  const number = str(orderNumber, 40)
  if (!number) return fail('رقم الطلب مطلوب (order_number).')
  const { data, error } = await client.from('orders')
    .select('id, order_number, client_name, status, worker_id, cutter_id').eq('order_number', number).limit(2)
  if (error) return fail(`تعذر قراءة الطلب: ${error.message}`)
  if (!data?.length) return fail(`لا يوجد طلب برقم ${number}.`)
  if (data.length > 1) return fail(`يوجد أكثر من طلب برقم ${number}.`)
  const order = data[0] as OrderRef
  if (order.status === 'delivered' || order.status === 'cancelled') {
    return fail(`الطلب ${number} ${order.status === 'delivered' ? 'مسلَّم' : 'ملغى'}؛ لا يُعدَّل من المساعد.`)
  }
  return { ok: true, value: order }
}

interface WorkerRef { id: string; name: string; type: string }

async function findWorker(client: SupabaseClient, workerName: unknown, role: 'cutter' | 'tailor'): Promise<ActionResult<WorkerRef>> {
  const wanted = str(workerName, 60).toLowerCase()
  if (!wanted) return fail('اسم العامل مطلوب (worker_name).')
  const { data: workers, error } = await client.from('workers').select('id, user_id, worker_type, is_available')
  if (error) return fail(`تعذر قراءة العمال: ${error.message}`)
  const ids = (workers ?? []).map(worker => worker.user_id).filter(Boolean)
  const { data: users, error: usersError } = await client.from('users').select('id, full_name, is_active').in('id', ids)
  if (usersError) return fail(`تعذر قراءة العمال: ${usersError.message}`)
  const userById = new Map((users ?? []).map(user => [user.id as string, user]))
  const candidates: WorkerRef[] = (workers ?? []).flatMap(worker => {
    const user = userById.get(worker.user_id)
    if (!user?.is_active || !worker.is_available) return []
    if (role === 'cutter' && worker.worker_type !== 'workshop_manager') return []
    return [{ id: worker.id as string, name: String(user.full_name ?? '').trim(), type: String(worker.worker_type ?? '') }]
  })
  const exact = candidates.filter(worker => worker.name.toLowerCase() === wanted)
  const matches = exact.length ? exact : candidates.filter(worker => worker.name.toLowerCase().includes(wanted))
  if (matches.length === 1) return { ok: true, value: matches[0] }
  const names = (matches.length ? matches : candidates).map(worker => worker.name).slice(0, 20).join('، ')
  return fail(matches.length
    ? `أكثر من عامل يطابق «${str(workerName, 60)}»: ${names}. حدّد الاسم كاملًا.`
    : `لا يوجد ${role === 'cutter' ? 'قصّاص (مدير ورشة)' : 'عامل'} متاح باسم «${str(workerName, 60)}». المتاحون: ${names || 'لا أحد'}.`)
}

const orderLabel = (order: OrderRef) => `الطلب ${order.order_number}${order.client_name ? ` (${order.client_name.trim().slice(0, 40)})` : ''}`

/** يتحقق من اقتراح المساعد ويحوّله إلى إجراء جاهز للتنفيذ. لا يكتب شيئًا. */
export async function resolveAction(client: SupabaseClient, kind: unknown, rawParams: unknown): Promise<ActionResult<ResolvedAction>> {
  if (!isKind(kind)) return fail(`نوع إجراء غير معروف. ${ASSISTANT_ACTIONS_HELP}`)
  const input = (rawParams && typeof rawParams === 'object' ? rawParams : {}) as Record<string, unknown>
  const found = await findOrder(client, input.order_number)
  if (!found.ok) return found
  const order = found.value
  const base = { order_id: order.id, order_number: order.order_number }

  if (kind === 'assign_cutter' || kind === 'assign_tailor') {
    const role = kind === 'assign_cutter' ? 'cutter' : 'tailor'
    const worker = await findWorker(client, input.worker_name, role)
    if (!worker.ok) return worker
    if (role === 'tailor' && !order.cutter_id) return fail(`${orderLabel(order)} بلا قصّاص؛ يجب إسناد القصّاص قبل الخياط.`)
    if ((role === 'cutter' ? order.cutter_id : order.worker_id) === worker.value.id) {
      return fail(`${orderLabel(order)} مسند أصلًا إلى ${worker.value.name}.`)
    }
    return { ok: true, value: {
      kind, params: { ...base, worker_id: worker.value.id, worker_name: worker.value.name },
      summary: `إسناد ${orderLabel(order)} إلى ${role === 'cutter' ? 'القصّاص' : 'الخياط'} ${worker.value.name}`,
    } }
  }

  if (kind === 'set_dates') {
    const dates: Partial<Record<DateField, string>> = {}
    for (const field of DATE_FIELDS) {
      const value = input[field]
      if (value === undefined || value === null || value === '') continue
      if (!isDate(value)) return fail(`${DATE_LABELS[field]}: تاريخ غير صحيح «${str(value, 30)}»؛ الصيغة YYYY-MM-DD.`)
      const days = (Date.parse(`${value}T00:00:00Z`) - Date.now()) / 86_400_000
      if (days < -31 || days > 730) return fail(`${DATE_LABELS[field]}: التاريخ ${value} خارج المدى المعقول.`)
      dates[field] = value
    }
    const fields = Object.keys(dates) as DateField[]
    if (!fields.length) return fail('حدّد موعدًا واحدًا على الأقل لتغييره.')
    return { ok: true, value: {
      kind, params: { ...base, dates },
      summary: `تغيير مواعيد ${orderLabel(order)}: ${fields.map(field => `${DATE_LABELS[field]} ${dates[field]}`).join('، ')}`,
    } }
  }

  if (kind === 'add_admin_note') {
    const note = str(input.note, 600)
    if (note.length < 2) return fail('نص الملاحظة مطلوب (note).')
    return { ok: true, value: { kind, params: { ...base, note }, summary: `إضافة ملاحظة إدارية على ${orderLabel(order)}: «${note}»` } }
  }

  // set_urgent
  if (typeof input.urgent !== 'boolean') return fail('urgent يجب أن تكون true أو false.')
  return { ok: true, value: {
    kind, params: { ...base, urgent: input.urgent },
    summary: input.urgent ? `تعليم ${orderLabel(order)} مستعجلًا` : `إزالة علامة «مستعجل» عن ${orderLabel(order)}`,
  } }
}

/** رسالة عربية من خطأ القاعدة (رسائل triggers ثنائية اللغة «عربي / English»). */
const dbMessage = (message: string) => message.split(' / ')[0].trim().slice(0, 300)

/**
 * ينفّذ إجراءً محفوظًا بعد تأكيد المدير. يعيد قراءة الطلب أولًا (قد يكون تغيّر منذ الاقتراح)،
 * ويرجع ما كان قبل التغيير ليُحفظ في السجل.
 */
export async function executeAction(
  client: SupabaseClient,
  kind: string,
  params: Record<string, unknown>,
): Promise<ActionResult<{ message: string; before: Record<string, unknown> }>> {
  if (!isKind(kind)) return fail('نوع إجراء غير معروف.')
  const orderId = str(params.order_id, 40)
  const columns = 'id, order_number, status, worker_id, cutter_id, due_date, customer_due_date, proof_delivery_date, second_proof_date, admin_notes, is_urgent'
  const { data: order, error } = await client.from('orders').select(columns).eq('id', orderId).maybeSingle()
  if (error) return fail(`تعذر قراءة الطلب: ${error.message}`)
  if (!order) return fail('الطلب لم يعد موجودًا.')
  if (order.status === 'delivered' || order.status === 'cancelled') return fail('الطلب مسلَّم أو ملغى؛ لم يُنفَّذ شيء.')

  let patch: Record<string, unknown>
  let message: string
  if (kind === 'assign_cutter' || kind === 'assign_tailor') {
    const workerId = str(params.worker_id, 40)
    if (!workerId) return fail('الإجراء بلا عامل.')
    patch = kind === 'assign_cutter' ? { cutter_id: workerId } : { worker_id: workerId }
    message = `أُسند الطلب ${order.order_number} إلى ${str(params.worker_name, 60)}.`
  } else if (kind === 'set_dates') {
    const dates = (params.dates && typeof params.dates === 'object' ? params.dates : {}) as Record<string, unknown>
    patch = {}
    for (const field of DATE_FIELDS) if (isDate(dates[field])) patch[field] = dates[field]
    if (!Object.keys(patch).length) return fail('الإجراء بلا تواريخ صالحة.')
    message = `تغيّرت مواعيد الطلب ${order.order_number}.`
  } else if (kind === 'add_admin_note') {
    const note = str(params.note, 600)
    if (!note) return fail('الإجراء بلا نص.')
    const previous = typeof order.admin_notes === 'string' ? order.admin_notes.trim() : ''
    patch = { admin_notes: previous ? `${previous}\n${note}` : note }
    message = `أُضيفت الملاحظة إلى الطلب ${order.order_number}.`
  } else {
    if (typeof params.urgent !== 'boolean') return fail('الإجراء بلا قيمة.')
    patch = { is_urgent: params.urgent }
    message = params.urgent ? `عُلّم الطلب ${order.order_number} مستعجلًا.` : `أُزيلت علامة «مستعجل» عن الطلب ${order.order_number}.`
  }

  const before: Record<string, unknown> = {}
  for (const key of Object.keys(patch)) before[key] = (order as Record<string, unknown>)[key] ?? null
  const { error: updateError } = await client.from('orders').update(patch).eq('id', order.id)
  if (updateError) return fail(dbMessage(updateError.message))
  return { ok: true, value: { message, before } }
}
