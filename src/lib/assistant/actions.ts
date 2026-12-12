// إجراءات المساعد الذكي على الطلبات (المرحلة 2).
//
// المساعد لا يكتب في القاعدة. يستدعي أداة propose_action، فنتحقق هنا من الطلب والعامل والتواريخ (resolveAction)
// ونحفظ الاقتراح؛ وعند ضغط المدير «تنفيذ» يُعاد التحقق ويُنفَّذ على الخادم (executeAction).
// القائمة مغلقة عمدًا: لا شيء يمس حالة الطلب (التسليم يولّد فواتير وإشعارات)؛ تُوسَّع نوعًا نوعًا.
// الرواتب (payroll_*) تُنفَّذ بجلسة المدير نفسه وبنفس دوال القاعدة التي تستعملها صفحة الرواتب، فتبقى فحوصها كما هي.
// whatsapp_message و save_note لا تغيّران طلبًا: الأولى يرسلها المدير بنفسه، والثانية تُحفظ في assistant_notes.
// whatsapp_reply ترسل من رقم المحل الرسمي (Cloud API) بعد ضغطة المدير، وفقط ضمن نافذة الـ24 ساعة.
// قواعد القاعدة نفسها (مثل «القصّاص قبل الخياط») تبقى مطبّقة عبر triggers جدول orders.
//
// يُحمَّل من الجسر (بلا مسارات @/) ومن مسار الـ API، فيستورد من المشروع بمسارات نسبية فقط.

import type { SupabaseClient } from '@supabase/supabase-js'
import { sendWhatsAppText, WHATSAPP_MESSAGES_TABLE, WHATSAPP_WINDOW_MS } from '../whatsapp/cloud'

export const ASSISTANT_ACTION_KINDS = [
  'assign_cutter', 'assign_tailor', 'set_dates', 'add_admin_note', 'set_urgent', 'whatsapp_message', 'whatsapp_reply', 'save_note',
  'payroll_payment', 'payroll_debt', 'payroll_settle',
] as const
/** إجراءات الرواتب: دوالها في القاعدة تشترط auth.uid() مديرًا، فتُنفَّذ بعميل يحمل جلسة المدير لا بعميل الخدمة. */
export const PAYROLL_ACTION_KINDS: readonly string[] = ['payroll_payment', 'payroll_debt', 'payroll_settle']
/** أنواع لا تغيّر طلبًا: رسالة واتساب يرسلها المدير بنفسه، وملاحظة دائمة للمساعد. */
export const ASSISTANT_NOTES_TABLE = 'assistant_notes'
export const ASSISTANT_NOTE_MAX_LENGTH = 500
export type AssistantActionKind = (typeof ASSISTANT_ACTION_KINDS)[number]

// نفس DUE_DATE_BACKDATE_DAYS في src/lib/date-utils.ts (لا نستورد من المشروع هنا): موعد الورشة = موعد العميلة − يومين.
// صفحة «تعديل الطلب» تعرض customer_due_date وصفحة «تفاصيل الطلب» تعرض due_date، فتغيير أحدهما وحده
// يُظهر تاريخين مختلفين (الطلب 2166: العميلة 30/3 والورشة بقي 23/2).
const DUE_DATE_BACKDATE_DAYS = 2

/** وصف الأنواع ومعاملاتها كما يراها Opus في تعريف الأداة. */
export const ASSISTANT_ACTIONS_HELP = `الأنواع المتاحة (الخمسة الأولى على طلب تفصيل واحد يُحدَّد بـ order_number):
- assign_cutter: إسناد القصّاص. params: { order_number, worker_name } — القصّاص يجب أن يكون مدير ورشة.
- assign_tailor: إسناد الخياط. params: { order_number, worker_name } — يجب أن يكون للطلب قصّاص أولًا.
- set_dates: تغيير مواعيد. params: { order_number, due_date?, customer_due_date?, proof_delivery_date?, second_proof_date? } بصيغة YYYY-MM-DD (واحد على الأقل). customer_due_date موعد العميلة، وهو «موعد التسليم» في كلام المدير وفي صفحة تعديل الطلب: لا تسأله «العميلة أم الورشة؟». due_date موعد الورشة ويُحسب منه تلقائيًا (قبله بـ ${DUE_DATE_BACKDATE_DAYS} يوم)، فلا ترسله مع موعد العميلة ولا وحده.
- add_admin_note: إضافة ملاحظة إدارية للطلب (تُلحق بالملاحظات السابقة). params: { order_number, note }
- set_urgent: تعليم الطلب مستعجلًا أو إزالة العلامة. params: { order_number, urgent: true|false }
- whatsapp_message: تجهيز رسالة واتساب يرسلها المدير بنفسه (لا تُرسل تلقائيًا؛ يفتح له واتساب على الرسالة). params: { order_number?, phone?, message } — رقم الطلب يكفي ويؤخذ جوال العميلة منه (يعمل حتى على الطلب المسلَّم)، أو أعط phone. الرسالة باللهجة المحلية المهذبة، باسم «ياسمين الشام»، بلا روابط.
- whatsapp_reply: رد على عميلة راسلت واتساب المحل، يُرسل من رقم المحل نفسه بعد ضغطة المدير «أرسل» (لا يفتح واتساب). params: { phone, message } — phone رقمها كما في whatsapp_inbox/whatsapp_conversation. يعمل فقط إن كانت آخر رسالة منها خلال 24 ساعة (replyWindowOpen)؛ بعدها استعمل whatsapp_message. اقرأ المحادثة أولًا، ورد على ما سألته بالضبط، وبنفس أسلوب whatsapp_message.
- save_note: حفظ ملاحظة دائمة يتذكرها المساعد في كل المحادثات (عندما يقول المدير «تذكر» أو «دايمًا» أو «انتبه»). params: { note } — جملة واحدة واضحة كما قصدها المدير.

رواتب عمال التفصيل (نفس أزرار صفحة «الرواتب» ← العامل). worker_name كما في النظام (كثير منها بالإنجليزية: «عمران» = omran)؛ إن لم يطابق تأتيك قائمة الأسماء فاختر منها. month بصيغة YYYY-MM (افتراضيًا الشهر الحالي)، date بصيغة YYYY-MM-DD داخل نفس الشهر (افتراضيًا اليوم، أو آخر يوم إن كان الشهر ماضيًا). المبالغ بالريال.
- payroll_payment: «دفعة» أو «سلفة» نقدية للعامل من راتب الشهر (في النظام هما نفس الشيء: لا تسأل «سلفة ولا دفعة؟»). params: { worker_name, amount, month?, date?, note?, deduction?, deduction_note? } — مسموح أن تتجاوز المستحق (يصير الباقي بالسالب ويظهر على البطاقة). deduction خصم من الراتب (غياب، غلطة…) ويلزمه deduction_note، ولا يتجاوز المستحق. إذا راتب الشهر الماضي مو مسدد كامل يرجعلك سؤال: اسأل المدير «على أي شهر؟» ولا تفترض، ثم أرسل month صريح حسب جوابه.
- payroll_debt: «إضافة دين» مستقل على العامل لا علاقة له براتب الشهر (قرض، مبلغ أخذه ليسدّده لاحقًا). params: { worker_name, amount, month?, date?, note? }
- payroll_settle: «تسوية دين من الراتب»: يُخصم من مستحق الشهر لسداد دينه المستقل، بلا دفع نقدي. params: { worker_name, amount, month?, date?, note? } — لا يتجاوز المستحق المتاح ولا الدين.
إن لم يذكر المدير المبلغ أو العامل فاسأله؛ غير ذلك اقترح مباشرة (الشهر والتاريخ لهما افتراض).`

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
const shiftDays = (date: string, days: number) => {
  const shifted = new Date(`${date}T00:00:00Z`)
  shifted.setUTCDate(shifted.getUTCDate() + days)
  return shifted.toISOString().slice(0, 10)
}

/**
 * موعد الورشة يتبع موعد العميلة دائمًا كما في صفحة «تعديل الطلب». يُطبَّق عند الاقتراح وعند التنفيذ
 * (اقتراحات محفوظة قبل هذا الإصلاح فيها موعد العميلة وحده).
 */
function withWorkshopDate<T extends Partial<Record<DateField, unknown>>>(dates: T): T {
  return isDate(dates.customer_due_date) ? { ...dates, due_date: shiftDays(dates.customer_due_date, -DUE_DATE_BACKDATE_DAYS) } : dates
}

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

/** جوال سعودي/دولي ⇒ أرقام بصيغة wa.me (بلا + ولا أصفار بادئة). */
export function whatsappNumber(raw: unknown): string | null {
  let digits = str(raw, 30).replace(/\D/g, '')
  if (digits.startsWith('00')) digits = digits.slice(2)
  if (/^05\d{8}$/.test(digits)) digits = `966${digits.slice(1)}`
  else if (/^5\d{8}$/.test(digits)) digits = `966${digits}`
  return /^\d{10,15}$/.test(digits) ? digits : null
}

/** رابط فتح واتساب على الرسالة (لبطاقة whatsapp_message). */
export function whatsappLink(params: Record<string, unknown>): string | null {
  const phone = whatsappNumber(params.phone)
  const message = str(params.message, 1500)
  return phone && message ? `https://wa.me/${phone}?text=${encodeURIComponent(message)}` : null
}

async function resolveWhatsApp(client: SupabaseClient, input: Record<string, unknown>): Promise<ActionResult<ResolvedAction>> {
  const message = str(input.message, 1500)
  if (message.length < 5) return fail('نص الرسالة مطلوب (message).')
  let phone = whatsappNumber(input.phone)
  let label = ''
  const number = str(input.order_number, 40)
  if (number) {
    const { data, error } = await client.from('orders').select('order_number, client_name, client_phone').eq('order_number', number).limit(2)
    if (error) return fail(`تعذر قراءة الطلب: ${error.message}`)
    if (data?.length !== 1) return fail(data?.length ? `يوجد أكثر من طلب برقم ${number}.` : `لا يوجد طلب برقم ${number}.`)
    phone = phone ?? whatsappNumber(data[0].client_phone)
    if (!phone) return fail(`الطلب ${number} بلا رقم جوال صالح.`)
    label = `${str(data[0].client_name, 40) || 'العميلة'} (الطلب ${number})`
  }
  if (!phone) return fail('رقم جوال صالح مطلوب (phone) أو رقم طلب (order_number).')
  return { ok: true, value: {
    kind: 'whatsapp_message',
    params: { phone, message, order_number: number || null },
    summary: `رسالة واتساب إلى ${label || `+${phone}`}:\n${message}`,
  } }
}

interface LastIncoming { phone_number_id: string; customer_wa_id: string; customer_name: string | null; sent_at: string }

/** آخر رسالة واردة من العميلة على واتساب المحل: منها رقم المحل الذي يُرد منه، وبداية نافذة الـ24 ساعة. */
async function lastIncomingWhatsApp(client: SupabaseClient, phone: string): Promise<ActionResult<LastIncoming>> {
  const { data, error } = await client.from(WHATSAPP_MESSAGES_TABLE)
    .select('phone_number_id, customer_wa_id, customer_name, sent_at')
    // 'backup' (نسخة الجوال الاحتياطية) و'device' (إشعارات جوال المحل): ما بتفتح نافذة رد من رقم المحل.
    .eq('customer_wa_id', phone).eq('direction', 'in').not('phone_number_id', 'in', '(backup,device)')
    .order('sent_at', { ascending: false }).limit(1)
  if (error) {
    return fail(/whatsapp_messages/.test(error.message) ? 'واتساب المحل غير مربوط بعد (هجرة 20261206125456).' : `تعذر قراءة رسائل واتساب: ${error.message}`)
  }
  const last = data?.[0] as LastIncoming | undefined
  if (!last) return fail(`لا توجد رسالة من +${phone} على واتساب المحل؛ استعمل whatsapp_message ليرسلها المدير بنفسه.`)
  if (Date.now() - Date.parse(last.sent_at) >= WHATSAPP_WINDOW_MS) {
    return fail('مرّ أكثر من 24 ساعة على آخر رسالة من العميلة، وواتساب لا يسمح برد حر من رقم المحل بعدها. استعمل whatsapp_message.')
  }
  return { ok: true, value: last }
}

async function resolveWhatsAppReply(client: SupabaseClient, input: Record<string, unknown>): Promise<ActionResult<ResolvedAction>> {
  const message = str(input.message, 1500)
  if (message.length < 2) return fail('نص الرد مطلوب (message).')
  const phone = whatsappNumber(input.phone)
  if (!phone) return fail('رقم جوال العميلة مطلوب (phone).')
  const last = await lastIncomingWhatsApp(client, phone)
  if (!last.ok) return last
  const name = str(last.value.customer_name, 40)
  return { ok: true, value: {
    kind: 'whatsapp_reply',
    params: { phone, message },
    summary: `رد من واتساب المحل إلى ${name ? `${name} (+${phone})` : `+${phone}`}:\n${message}`,
  } }
}

/** يرسل رد whatsapp_reply بعد ضغطة المدير ويحفظه في المحادثة. */
async function executeWhatsAppReply(client: SupabaseClient, params: Record<string, unknown>): Promise<ActionResult<{ message: string; before: Record<string, unknown> }>> {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN
  if (!accessToken) return fail('إرسال واتساب غير مفعّل على الخادم (WHATSAPP_ACCESS_TOKEN).')
  const phone = whatsappNumber(params.phone)
  const message = str(params.message, 1500)
  if (!phone || !message) return fail('الإجراء بلا رقم أو نص.')
  // النافذة قد تكون أُغلقت بين الاقتراح والضغطة.
  const last = await lastIncomingWhatsApp(client, phone)
  if (!last.ok) return last
  const sent = await sendWhatsAppText({
    phoneNumberId: last.value.phone_number_id, to: phone, body: message, accessToken, graphVersion: process.env.WHATSAPP_GRAPH_VERSION,
  })
  if (!sent.ok) return fail(sent.error)
  const { error } = await client.from(WHATSAPP_MESSAGES_TABLE).insert({
    wa_message_id: sent.waMessageId,
    phone_number_id: last.value.phone_number_id,
    customer_wa_id: phone,
    customer_name: last.value.customer_name,
    direction: 'out',
    origin: 'assistant',
    message_type: 'text',
    body: message,
    sent_at: new Date().toISOString(),
    delivery_status: 'sent',
    sent_by: str(params.created_by, 40) || null,
  })
  // الرسالة وصلت فعلًا؛ فشل الحفظ لا يجعل الإجراء فاشلًا (حدث الحالة من Meta قد يكون سبقنا بنفس المعرّف).
  if (error && !/duplicate key/i.test(error.message)) console.error('assistant whatsapp_reply: saving the sent message failed:', error.message)
  return { ok: true, value: { message: 'أُرسل الرد من واتساب المحل.', before: {} } }
}

// ───────────── رواتب العمال ─────────────

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر']
const riyadhToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const riyal = (value: number) => `${Math.round(value * 100) / 100} ريال`
const monthLabel = (year: number, month: number) => `${AR_MONTHS[month - 1]} ${year}`
const PAYROLL_KIND_LABEL: Record<string, string> = { payroll_payment: 'دفعة', payroll_debt: 'دين مستقل', payroll_settle: 'تسوية دين من الراتب' }

/** عامل للرواتب: أي عامل حسابه نشط (حتى لو «غير متاح» للإسناد). */
async function findPayrollWorker(client: SupabaseClient, workerName: unknown): Promise<ActionResult<{ id: string; name: string }>> {
  const wanted = str(workerName, 60).toLowerCase()
  if (!wanted) return fail('اسم العامل مطلوب (worker_name).')
  const { data: workers, error } = await client.from('workers').select('id, user_id')
  if (error) return fail(`تعذر قراءة العمال: ${error.message}`)
  const { data: users, error: usersError } = await client.from('users').select('id, full_name, is_active')
    .in('id', (workers ?? []).map(worker => worker.user_id).filter(Boolean))
  if (usersError) return fail(`تعذر قراءة العمال: ${usersError.message}`)
  const userById = new Map((users ?? []).map(user => [user.id as string, user]))
  const candidates = (workers ?? []).flatMap(worker => {
    const user = userById.get(worker.user_id)
    return user?.is_active ? [{ id: String(worker.id), name: String(user.full_name ?? '').trim() }] : []
  })
  const exact = candidates.filter(worker => worker.name.toLowerCase() === wanted)
  const matches = exact.length ? exact : candidates.filter(worker => worker.name.toLowerCase().includes(wanted))
  if (matches.length === 1) return { ok: true, value: matches[0] }
  const names = (matches.length ? matches : candidates).map(worker => worker.name).sort().join('، ')
  return fail(matches.length
    ? `أكثر من عامل يطابق «${str(workerName, 60)}»: ${names}. حدّد الاسم كاملًا.`
    : `لا يوجد عامل باسم «${str(workerName, 60)}» (الأسماء في النظام قد تكون بالإنجليزية). العمال: ${names || 'لا أحد'}.`)
}

interface PayrollMonthRow { remaining_due: number; net_due: number; total_paid: number; is_locked: boolean }

async function readPayrollMonth(client: SupabaseClient, workerId: string, year: number, month: number): Promise<ActionResult<PayrollMonthRow | null>> {
  const { data, error } = await client.from('worker_payroll_months')
    .select('remaining_due, net_due, total_paid, is_locked')
    .eq('worker_id', workerId).eq('payroll_year', year).eq('payroll_month', month).eq('branch', 'tailoring').maybeSingle()
  if (error) return fail(`تعذر قراءة راتب العامل: ${error.message}`)
  return { ok: true, value: data ? {
    remaining_due: Number(data.remaining_due ?? 0), net_due: Number(data.net_due ?? 0),
    total_paid: Number(data.total_paid ?? 0), is_locked: data.is_locked === true,
  } : null }
}

const money = (value: unknown, max = 100_000) => {
  if (value === undefined || value === null || value === '') return 0
  const number = Number(typeof value === 'string' ? value.replace(/[,،\s]/g, '').replace(/ريال|ر\.?س/g, '') : value)
  return Number.isFinite(number) && number >= 0 && number <= max ? Math.round(number * 100) / 100 : NaN
}

async function resolvePayroll(client: SupabaseClient, kind: AssistantActionKind, input: Record<string, unknown>): Promise<ActionResult<ResolvedAction>> {
  const worker = await findPayrollWorker(client, input.worker_name)
  if (!worker.ok) return worker

  const amount = money(input.amount)
  const deduction = kind === 'payroll_payment' ? money(input.deduction) : 0
  if (Number.isNaN(amount) || Number.isNaN(deduction)) return fail('مبلغ غير صحيح (رقم موجب بالريال، حتى 100000).')
  if (kind === 'payroll_payment' ? amount + deduction <= 0 : amount <= 0) return fail('المبلغ مطلوب (amount).')
  const deductionNote = str(input.deduction_note, 300)
  if (deduction > 0 && deductionNote.length < 2) return fail('الخصم يحتاج سببًا (deduction_note).')

  const today = riyadhToday()
  const monthText = str(input.month, 7) || today.slice(0, 7)
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthText)) return fail(`الشهر «${monthText}» غير صحيح؛ الصيغة YYYY-MM.`)
  if (monthText > today.slice(0, 7)) return fail('لا تُسجَّل رواتب على شهر لم يبدأ بعد.')
  const [year, month] = monthText.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
  const date = input.date ? str(input.date, 10) : (monthText === today.slice(0, 7) ? today : lastDay)
  if (!isDate(date) || date.slice(0, 7) !== monthText) return fail(`التاريخ «${date}» يجب أن يكون داخل ${monthLabel(year, month)} (YYYY-MM-DD).`)
  if (date > today) return fail('التاريخ في المستقبل.')

  const row = await readPayrollMonth(client, worker.value.id, year, month)
  if (!row.ok) return row
  if (row.value?.is_locked) return fail(`رواتب ${monthLabel(year, month)} مقفلة؛ تُفتح أولًا من صفحة الرواتب.`)
  const remaining = row.value?.remaining_due ?? 0
  if (deduction > remaining + 0.009) return fail(`الخصم ${riyal(deduction)} أكبر من مستحق العامل المتبقي (${riyal(remaining)}).`)
  if (kind === 'payroll_settle' && amount > remaining + 0.009) return fail(`التسوية ${riyal(amount)} أكبر من مستحق العامل المتبقي (${riyal(remaining)}).`)

  // حماية: دفعة على الشهر الحالي وراتب الشهر الماضي مو مسدد كامل ⇒ لازم المدير يحدد الشهر
  let previousWarning = ''
  if (kind === 'payroll_payment' && monthText === today.slice(0, 7)) {
    const prevYear = month === 1 ? year - 1 : year
    const prevMonth = month === 1 ? 12 : month - 1
    const prevRow = await readPayrollMonth(client, worker.value.id, prevYear, prevMonth)
    const prevRemaining = prevRow.ok ? prevRow.value?.remaining_due ?? 0 : 0
    if (prevRemaining > 0.009) {
      const prevKey = `${prevYear}-${String(prevMonth).padStart(2, '0')}`
      if (!str(input.month, 7)) {
        return fail(`راتب ${monthLabel(prevYear, prevMonth)} لـ ${worker.value.name} مو مسدد كامل (باقي له ${riyal(prevRemaining)}). اسأل المدير قبل الاقتراح: هالدفعة تنحسب على ${monthLabel(prevYear, prevMonth)} ولا على ${monthLabel(year, month)}؟ بعد جوابه أعد الاقتراح مع month صريح (${prevKey} أو ${monthText}).`)
      }
      previousWarning = `⚠ راتب ${monthLabel(prevYear, prevMonth)} مو مسدد كامل (باقي له ${riyal(prevRemaining)}) — هالدفعة رح تنحسب على ${monthLabel(year, month)}.`
    }
  }

  // دفعة على شهر ماضٍ بلا تاريخ صريح: تُسجَّل بآخر يوم فيه، فنحفظ تاريخ الدفع الحقيقي بالملاحظة
  const note = kind === 'payroll_payment' && !input.date && monthText !== today.slice(0, 7)
    ? [str(input.note, 300) || 'دفعة عبر المساعد', `دُفعت بتاريخ ${today}`].join(' — ')
    : str(input.note, 300)
  const lines = [`${PAYROLL_KIND_LABEL[kind]} لـ ${worker.value.name} عن ${monthLabel(year, month)} بتاريخ ${date}`]
  if (previousWarning) lines.push(previousWarning)
  if (kind === 'payroll_payment') {
    if (amount > 0) lines.push(`دفعة نقدية: ${riyal(amount)}`)
    if (deduction > 0) lines.push(`خصم من الراتب: ${riyal(deduction)} (${deductionNote})`)
    const after = remaining - amount - deduction
    lines.push(`المتبقي له بهالشهر: ${riyal(remaining)} ← ${after < -0.009 ? `${riyal(-after)} عليه (دفعة فوق المستحق)` : riyal(after)}`)
  } else if (kind === 'payroll_debt') {
    lines.push(`مبلغ الدين: ${riyal(amount)} (منفصل عن راتب الشهر)`)
  } else {
    lines.push(`يُخصم من مستحق الشهر لسداد دينه: ${riyal(amount)} (بلا دفع نقدي)`, `المتبقي له بهالشهر: ${riyal(remaining)} ← ${riyal(remaining - amount)}`)
  }
  if (note) lines.push(`ملاحظة: ${note}`)

  return { ok: true, value: {
    kind,
    params: {
      worker_id: worker.value.id, worker_name: worker.value.name, year, month, date, amount, deduction,
      note: note || null, deduction_note: deductionNote || null,
      // نفس معرّف الطلب عند أي إعادة ⇒ الدفعة لا تُسجَّل مرتين (record_tailoring_payroll_disbursement).
      request_id: crypto.randomUUID(),
    },
    summary: lines.join('\n'),
  } }
}

async function executePayroll(userClient: SupabaseClient, kind: AssistantActionKind, params: Record<string, unknown>): Promise<ActionResult<{ message: string; before: Record<string, unknown> }>> {
  const workerId = str(params.worker_id, 40)
  const workerName = str(params.worker_name, 60)
  const year = Number(params.year)
  const month = Number(params.month)
  const date = str(params.date, 10)
  const amount = money(params.amount)
  const deduction = money(params.deduction)
  const note = str(params.note, 300) || null
  if (!workerId || !Number.isInteger(year) || !Number.isInteger(month) || !isDate(date) || Number.isNaN(amount) || Number.isNaN(deduction)) {
    return fail('الإجراء بلا بيانات صالحة.')
  }
  const before = await readPayrollMonth(userClient, workerId, year, month)
  const beforeRemaining = before.ok ? before.value?.remaining_due ?? null : null

  let result
  if (kind === 'payroll_payment') {
    result = await userClient.rpc('record_tailoring_payroll_disbursement', {
      p_worker_id: workerId, p_year: year, p_month: month, p_operation_date: date, p_request_id: str(params.request_id, 40),
      p_payment: amount, p_deduction: deduction, p_note: note ?? 'دفعة عبر المساعد', p_deduction_note: str(params.deduction_note, 300) || null,
    })
  } else if (kind === 'payroll_debt') {
    result = await userClient.rpc('register_worker_payroll_adjustment', {
      p_branch: 'tailoring', p_worker_id: workerId, p_worker_name: workerName, p_year: year, p_month: month,
      p_operation_type: 'deduction', p_operation_date: date, p_amount: amount, p_reference: null, p_note: note, p_payment_account: 'cash',
    })
  } else {
    result = await userClient.rpc('settle_worker_debt_from_salary', {
      p_branch: 'tailoring', p_worker_id: workerId, p_worker_name: workerName, p_year: year, p_month: month,
      p_amount: amount, p_payment_date: date, p_note: note,
    })
  }
  if (result.error) return fail(dbMessage(result.error.message))

  const after = await readPayrollMonth(userClient, workerId, year, month)
  const afterRemaining = after.ok ? after.value?.remaining_due ?? null : null
  const tail = afterRemaining === null ? '' : afterRemaining < -0.009
    ? ` صار عليه ${riyal(-afterRemaining)} من ${AR_MONTHS[month - 1]}.`
    : ` المتبقي له عن ${AR_MONTHS[month - 1]}: ${riyal(afterRemaining)}.`
  const what = kind === 'payroll_payment'
    ? [amount > 0 ? `دفعة ${riyal(amount)}` : '', deduction > 0 ? `خصم ${riyal(deduction)}` : ''].filter(Boolean).join(' و')
    : kind === 'payroll_debt' ? `دين ${riyal(amount)}` : `تسوية دين ${riyal(amount)}`
  return { ok: true, value: { message: `سُجّل${kind === 'payroll_settle' ? 'ت' : ''} ${what} لـ ${workerName}.${tail}`, before: { remaining_due: beforeRemaining } } }
}

/** يتحقق من اقتراح المساعد ويحوّله إلى إجراء جاهز للتنفيذ. لا يكتب شيئًا. */
export async function resolveAction(client: SupabaseClient, kind: unknown, rawParams: unknown): Promise<ActionResult<ResolvedAction>> {
  if (!isKind(kind)) return fail(`نوع إجراء غير معروف. ${ASSISTANT_ACTIONS_HELP}`)
  const input = (rawParams && typeof rawParams === 'object' ? rawParams : {}) as Record<string, unknown>
  if (kind === 'whatsapp_message') return resolveWhatsApp(client, input)
  if (kind === 'whatsapp_reply') return resolveWhatsAppReply(client, input)
  if (PAYROLL_ACTION_KINDS.includes(kind)) return resolvePayroll(client, kind, input)
  if (kind === 'save_note') {
    const note = str(input.note, ASSISTANT_NOTE_MAX_LENGTH).replace(/\s+/g, ' ')
    if (note.length < 4) return fail('نص الملاحظة مطلوب (note).')
    return { ok: true, value: { kind, params: { note }, summary: `حفظ ملاحظة دائمة للمساعد: «${note}»` } }
  }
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
    const given: Partial<Record<DateField, string>> = {}
    for (const field of DATE_FIELDS) {
      const value = input[field]
      if (value === undefined || value === null || value === '') continue
      if (!isDate(value)) return fail(`${DATE_LABELS[field]}: تاريخ غير صحيح «${str(value, 30)}»؛ الصيغة YYYY-MM-DD.`)
      const days = (Date.parse(`${value}T00:00:00Z`) - Date.now()) / 86_400_000
      if (days < -31 || days > 730) return fail(`${DATE_LABELS[field]}: التاريخ ${value} خارج المدى المعقول.`)
      given[field] = value
    }
    // موعد الورشة وحده كان يترك موعد العميلة كما هو، فتختلف صفحة التفاصيل عن صفحة التعديل.
    if (given.due_date && !given.customer_due_date) {
      return fail(`موعد الورشة لا يتغيّر وحده: يُحسب من موعد العميلة (قبله بـ ${DUE_DATE_BACKDATE_DAYS} يوم). اسأل المدير عن موعد العميلة الجديد وأرسله في customer_due_date.`)
    }
    const dates = withWorkshopDate(given)
    const fields = DATE_FIELDS.filter(field => dates[field])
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
 * userClient: عميل بجلسة المدير نفسه، لإجراءات الرواتب فقط (دوالها تتحقق من auth.uid()).
 */
export async function executeAction(
  client: SupabaseClient,
  kind: string,
  params: Record<string, unknown>,
  userClient?: SupabaseClient | null,
): Promise<ActionResult<{ message: string; before: Record<string, unknown> }>> {
  if (!isKind(kind)) return fail('نوع إجراء غير معروف.')
  if (PAYROLL_ACTION_KINDS.includes(kind)) {
    return userClient ? executePayroll(userClient, kind, params) : fail('تسجيل الرواتب يحتاج جلسة المدير.')
  }
  // الرسالة يرسلها المدير من واتساب نفسه؛ هنا يُسجَّل فقط أنه فتحها.
  if (kind === 'whatsapp_message') return { ok: true, value: { message: 'فُتح واتساب على الرسالة.', before: {} } }
  if (kind === 'whatsapp_reply') return executeWhatsAppReply(client, params)
  if (kind === 'save_note') {
    const note = str(params.note, ASSISTANT_NOTE_MAX_LENGTH)
    if (!note) return fail('الإجراء بلا نص.')
    const { error: noteError } = await client.from(ASSISTANT_NOTES_TABLE).insert({ content: note, created_by: str(params.created_by, 40) || null })
    if (noteError) return fail(/assistant_notes/.test(noteError.message) ? 'الملاحظات الدائمة غير مفعّلة بعد (هجرة 20261206105135).' : dbMessage(noteError.message))
    return { ok: true, value: { message: 'حُفظت الملاحظة؛ سيتذكرها المساعد في كل المحادثات.', before: {} } }
  }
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
    // الربط هنا أيضًا: اقتراحات محفوظة قبل هذا الإصلاح فيها موعد العميلة وحده.
    const dates = withWorkshopDate((params.dates && typeof params.dates === 'object' ? params.dates : {}) as Record<string, unknown>)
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
