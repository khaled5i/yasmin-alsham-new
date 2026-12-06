// فقاعة المساعد على جوال المدير (android/assistantbubble):
//   1. «مين عم يتصل؟»: عند رنين الجوال يبحث التطبيق عن الرقم في الطلبات والتعديلات (lookupCaller)
//      ويعرض اسم الزبونة وطلباتها فوق شاشة الاتصال مع زر «افتح طلبها».
//   2. تسجيلات المكالمات: مسجّل سامسونج يحفظ المكالمة ⇒ التطبيق يرفعها إلى التخزين الخاص (ASSISTANT_CALLS_BUCKET)
//      ⇒ رسالة pending في assistant_messages فيها meta.call ⇒ جسر المساعد على كمبيوتر المالك يفرّغها (Soniox)
//      ويطلب من Opus تلخيص ما تريده الزبونة واقتراح الخطوات (propose_action / open_on_screen). الصوت يُحذف بعد التفريغ.
//
// يُحمَّل من الجسر (بلا مسارات @/) ومن مسارات الـ API، فلا يستورد شيئًا من المشروع.

import type { SupabaseClient } from '@supabase/supabase-js'

export const ASSISTANT_CALLS_BUCKET = 'assistant-calls'
/** حدّ حجم تسجيل المكالمة (m4a من سامسونج ≈ 0.5–1 ميغابايت للدقيقة). */
export const ASSISTANT_CALL_MAX_BYTES = 60 * 1024 * 1024
export const ASSISTANT_CALL_MIN_SECONDS = 8
export const ASSISTANT_CALL_MAX_SECONDS = 2 * 60 * 60

export type CallDirection = 'in' | 'out'

export interface AssistantCallMeta {
  /** مسار الملف في ASSISTANT_CALLS_BUCKET: <user_id>/<uuid>.<ext> */
  path: string
  phone: string
  direction: CallDirection
  startedAt: string
  durationSec: number
  customerName?: string | null
  orderNumbers?: string[]
  transcript?: string
  transcriptError?: string
}

export interface CallerOrder {
  id: string
  number: string
  status: string
  statusLabel: string
  dueDate: string | null
  proofDate: string | null
  remaining: number | null
}

export interface CallerAlteration {
  id: string
  number: string
  dueDate: string | null
  remaining: number | null
}

export interface CallerInfo {
  phone: string
  name: string | null
  orders: CallerOrder[]
  alterations: CallerAlteration[]
}

const ORDER_STATUS_LABELS: Record<string, string> = {
  pending: 'جديد', in_progress: 'قيد الخياطة', completed: 'جاهز ولم يُستلم', delivered: 'مسلَّم', cancelled: 'ملغى',
}

/**
 * مفتاح المطابقة: آخر 9 أرقام لجوال سعودي (5xxxxxxxx) مهما كانت كتابته: 05…، 9665…، +9665…، 009665…
 * غير ذلك: الأرقام كما هي (7 أرقام على الأقل). يرجع '' إن لم يصلح للبحث.
 */
export function phoneKey(raw: unknown): string {
  const digits = String(raw ?? '').replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, '')
  const saudi = digits.match(/(?:^|966|0)(5\d{8})$/)
  if (saudi) return saudi[1]
  return digits.length >= 7 && digits.length <= 15 ? digits : ''
}

/** 05xxxxxxxx للعرض. */
export function displayPhone(raw: unknown): string {
  const key = phoneKey(raw)
  return /^5\d{8}$/.test(key) ? `0${key}` : key
}

const num = (value: unknown) => (value === null || value === undefined || value === '' ? null : Number(value))

/** من صاحبة الرقم؟ آخر طلباتها (المفتوحة أولًا) وتعديلاتها في آخر 90 يومًا. */
export async function lookupCaller(db: SupabaseClient, rawPhone: unknown): Promise<CallerInfo | null> {
  const key = phoneKey(rawPhone)
  if (!key) return null
  const since = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10)
  const [orders, alterations] = await Promise.all([
    db.from('orders')
      .select('id, order_number, client_name, status, due_date, proof_delivery_date, second_proof_date, remaining_amount, created_at')
      .ilike('client_phone', `%${key}`).order('created_at', { ascending: false }).limit(12),
    db.from('alterations')
      .select('id, alteration_number, client_name, alteration_due_date, remaining_amount, order_received_date, created_at')
      .ilike('client_phone', `%${key}`).gte('order_received_date', since).order('created_at', { ascending: false }).limit(3),
  ])
  if (orders.error) throw new Error(orders.error.message)
  if (alterations.error) throw new Error(alterations.error.message)

  const orderRows = orders.data ?? []
  const open = orderRows.filter(row => row.status !== 'delivered' && row.status !== 'cancelled')
  const recent = orderRows.filter(row => row.status === 'delivered').slice(0, Math.max(0, 3 - open.length))
  const today = new Date().toISOString().slice(0, 10)
  const nextProof = (row: { proof_delivery_date?: string | null; second_proof_date?: string | null }) =>
    [row.proof_delivery_date, row.second_proof_date].filter((date): date is string => !!date && date >= today).sort()[0] ?? null

  const name = [...orderRows, ...(alterations.data ?? [])]
    .map(row => String((row as { client_name?: unknown }).client_name ?? '').trim()).find(Boolean) ?? null
  if (!orderRows.length && !(alterations.data ?? []).length) return { phone: displayPhone(key), name: null, orders: [], alterations: [] }

  return {
    phone: displayPhone(key),
    name,
    orders: [...open, ...recent].slice(0, 5).map(row => ({
      id: String(row.id),
      number: String(row.order_number),
      status: String(row.status),
      statusLabel: ORDER_STATUS_LABELS[String(row.status)] ?? String(row.status),
      dueDate: row.due_date ?? null,
      proofDate: nextProof(row),
      remaining: num(row.remaining_amount),
    })),
    alterations: (alterations.data ?? []).map(row => ({
      id: String(row.id),
      number: String(row.alteration_number),
      dueDate: row.alteration_due_date ?? null,
      remaining: num(row.remaining_amount),
    })),
  }
}

const duration = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`

/** ما يظهر في المحادثة مكان رسالة المدير. */
export function callLabel(call: Pick<AssistantCallMeta, 'direction' | 'phone' | 'customerName' | 'durationSec'>): string {
  const who = call.customerName ? `${call.customerName} (${displayPhone(call.phone)})` : displayPhone(call.phone) || 'رقم مخفي'
  return `📞 مكالمة ${call.direction === 'out' ? 'صادرة إلى' : 'واردة من'} ${who} · ${duration(call.durationSec)}`
}

/** السؤال الذي يصل إلى Opus بعد تفريغ المكالمة. */
export function buildCallQuestion(call: AssistantCallMeta, transcript: string): string {
  const who = call.customerName ? `الزبونة «${call.customerName}»` : 'رقم غير مسجّل في النظام (قد تكون زبونة جديدة)'
  const orders = call.orderNumbers?.length ? ` طلباتها: ${call.orderNumbers.join('، ')}.` : ''
  return `هذا تفريغ آلي لمكالمة هاتفية ${call.direction === 'out' ? 'اتصلتُ فيها أنا' : 'وردتني'} مع ${who}، رقمها ${displayPhone(call.phone)}، المدة ${duration(call.durationSec)}، الوقت ${call.startedAt}.${orders}
المتحدثون مرقّمون آليًا: واحد منهم أنا (صاحب المحل) والآخر الطرف الثاني؛ استنتج من الكلام من هو من. التفريغ قد يخطئ في بعض الكلمات.

المطلوب:
1. بسطرين أو ثلاثة: شو بدها بالضبط، وشو اتفقنا عليه (مواعيد، مبالغ، تعديلات، قماش).
2. اربطها بطلبها أو تعديلها من النظام إن وُجد (تحقق بالأدوات لا بالتخمين)، واذكر أي تعارض مع المسجّل (موعد مختلف، مبلغ مختلف).
3. إن كان في شي لازم ينعمل بالنظام (تغيير موعد بروفا أو تسليم، تسجيل دفعة، ملاحظة على الطلب، رسالة واتساب) اقترحه بـ propose_action ليظهر بزر «تنفيذ»؛ لا تنفّذ شيئًا بنفسك.
4. إن كانت تسأل عن طلب معيّن افتحه بـ open_on_screen حتى يظهر زر «افتح الطلب».
5. إن ما في شي مهم بالمكالمة (خطأ رقم، مكالمة شخصية) قل ذلك بسطر واحد ولا تقترح شيئًا.

نص المكالمة:
${transcript}`
}

interface SonioxToken { text?: string; speaker?: string | number | null }

/** يحوّل كلمات Soniox (مع رقم المتحدث) إلى أسطر «المتحدث 1: …». */
export function formatCallTranscript(tokens: SonioxToken[], fallback = ''): string {
  const lines: string[] = []
  let speaker: string | null = null
  let line = ''
  for (const token of tokens) {
    const text = String(token.text ?? '')
    if (!text || /^<.*>$/.test(text.trim())) continue
    const who: string | null = token.speaker === null || token.speaker === undefined ? speaker : String(token.speaker)
    if (who !== speaker && line.trim()) {
      lines.push(`${speaker ? `المتحدث ${speaker}` : 'متحدث'}: ${line.trim()}`)
      line = ''
    }
    speaker = who
    line += text
  }
  if (line.trim()) lines.push(`${speaker ? `المتحدث ${speaker}` : 'متحدث'}: ${line.trim()}`)
  return lines.length ? lines.join('\n') : fallback.trim()
}
