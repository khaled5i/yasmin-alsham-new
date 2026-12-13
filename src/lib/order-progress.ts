/**
 * شريط مراحل الطلب (نافذة تفاصيل الطلب الحديثة) — 8 ديسمبر 2026.
 *
 * المراحل: الاستلام ← البروفا الأولى ← القص ← البروفا الثانية (إن وُجدت) ← إنهاء الفستان ← التسليم.
 * (قرار المدير: البروفا الأولى تسبق القص؛ بعد انتهائها وانتهاء تعديلاتها يبدأ قص الفستان.)
 * علامة انتهاء كل مرحلة (قرار المدير):
 *   • القص: cut_at.
 *   • البروفا الأولى (يقوم بها غير الخياط): أول وقت من اختبار الجودة أو إرسال رسالة البروفا للزبونة.
 *   • البروفا الثانية: ضغطة العامل «البروفا الثانية جاهزة»، أو اختبارها، أو رسالتها.
 *   • الإنهاء: worker_completed_at (أو admin_completed_at / حالة مكتمل).
 *   • التسليم: delivery_notified_at ثم delivery_date عند حالة «تم التسليم».
 * مرحلة بلا وقت مسجّل لكن مرحلة بعدها انتهت ⇒ «انتهت بلا توقيت» (لا نخترع تاريخاً).
 */
import { extractDateKey, shiftDate, toLocalDateKey } from '@/lib/date-utils'

export type ProgressStepKey = 'received' | 'cut' | 'first_proof' | 'second_proof' | 'finished' | 'delivered'
export type ProgressStepState = 'done' | 'current' | 'upcoming'

export interface ProgressStep {
  key: ProgressStepKey
  state: ProgressStepState
  /** وقت الانتهاء الفعلي (timestamptz أو تاريخ) — null إن انتهت بلا توقيت أو لم تنتهِ */
  doneAt: string | null
  /** مفتاح يوم الانتهاء YYYY-MM-DD */
  doneKey: string | null
  /** الموعد المخطط YYYY-MM-DD إن وُجد */
  plannedKey: string | null
  /** أيام من اليوم إلى الموعد (سالب = فات) — للمرحلة غير المنتهية فقط */
  daysToPlanned: number | null
  /** انتهت بعد موعدها المخطط بكم يوم (0 = بموعدها أو قبله) */
  lateByDays: number | null
}

export interface OrderProgressInput {
  status?: string | null
  is_pre_booking?: boolean | null
  created_at?: string | null
  order_received_date?: string | null
  cut_at?: string | null
  cutter_id?: string | null
  proof_delivery_date?: string | null
  has_second_proof?: boolean | null
  second_proof_date?: string | null
  due_date?: string | null
  /** موعد الزبونة الحقيقي (موعد الورشة قبله بيومين) — للحكم على «متأخر» عند الإدارة */
  customer_due_date?: string | null
  first_proof_reviewed_at?: string | null
  first_proof_customer_notified_at?: string | null
  second_proof_completed_at?: string | null
  second_proof_reviewed_at?: string | null
  second_proof_customer_notified_at?: string | null
  worker_completed_at?: string | null
  admin_completed_at?: string | null
  delivery_notified_at?: string | null
  delivery_date?: string | null
}

export interface OrderProgress {
  steps: ProgressStep[]
  /** فهرس آخر مرحلة منتهية (-1 = لا شيء) */
  lastDoneIndex: number
  /** المرحلة الحالية (أول مرحلة لم تنتهِ) أو null إذا انتهى كل شيء */
  current: ProgressStep | null
  /** أيام من اليوم إلى موعد الزبونة (سالب = فات) — null إن لم يُسجَّل */
  customerDaysLeft: number | null
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

/** مفتاح اليوم لقيمة تاريخ فقط أو توقيت كامل (بتوقيت الجهاز). */
export function dayKeyOf(value: string | null | undefined): string | null {
  if (!value) return null
  if (DATE_ONLY.test(value)) return value
  const parsed = new Date(value)
  if (!Number.isNaN(parsed.getTime())) return toLocalDateKey(parsed)
  const key = extractDateKey(value)
  return DATE_ONLY.test(key) ? key : null
}

function daysBetweenKeys(fromKey: string, toKey: string): number {
  const [fy, fm, fd] = fromKey.split('-').map(Number)
  const [ty, tm, td] = toKey.split('-').map(Number)
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000)
}

/** أبكر وقت من عدة أوقات (مقارنة زمنية حقيقية). */
function earliest(...values: Array<string | null | undefined>): string | null {
  let best: string | null = null
  let bestTime = Infinity
  for (const value of values) {
    if (!value) continue
    const time = new Date(DATE_ONLY.test(value) ? `${value}T12:00:00` : value).getTime()
    if (Number.isNaN(time)) continue
    if (time < bestTime) { best = value; bestTime = time }
  }
  return best
}

export function buildOrderProgress(order: OrderProgressInput, todayKey: string = toLocalDateKey(new Date())): OrderProgress {
  const status = order.status ?? 'pending'
  const finishedByStatus = status === 'completed' || status === 'delivered'
  const delivered = status === 'delivered'

  const secondProofPlanned = order.has_second_proof && order.due_date
    ? (order.second_proof_date || shiftDate(order.due_date, -1))
    : null

  type Draft = { key: ProgressStepKey; doneAt: string | null; done: boolean; planned: string | null | undefined }
  const drafts: Draft[] = [
    { key: 'received', doneAt: order.order_received_date || order.created_at || null, done: true, planned: null },
  ]

  const firstProofAt = earliest(order.first_proof_reviewed_at, order.first_proof_customer_notified_at)
  if (order.proof_delivery_date || firstProofAt) {
    drafts.push({ key: 'first_proof', doneAt: firstProofAt, done: Boolean(firstProofAt), planned: order.proof_delivery_date })
  }
  drafts.push({ key: 'cut', doneAt: order.cut_at ?? null, done: Boolean(order.cut_at), planned: null })
  if (order.has_second_proof) {
    const secondProofAt = earliest(order.second_proof_completed_at, order.second_proof_reviewed_at, order.second_proof_customer_notified_at)
    drafts.push({ key: 'second_proof', doneAt: secondProofAt, done: Boolean(secondProofAt), planned: secondProofPlanned })
  }

  const finishedAt = order.worker_completed_at || order.admin_completed_at || null
  drafts.push({ key: 'finished', doneAt: finishedAt, done: finishedByStatus || Boolean(finishedAt), planned: null })

  const deliveredAt = delivered ? (order.delivery_notified_at || order.delivery_date || null) : null
  drafts.push({ key: 'delivered', doneAt: deliveredAt, done: delivered, planned: order.due_date })

  // مرحلة لاحقة انتهت ⇒ كل ما قبلها انتهى (حتى لو لم يُسجّل وقتها)
  let lastDoneIndex = -1
  drafts.forEach((draft, index) => { if (draft.done) lastDoneIndex = index })
  drafts.forEach((draft, index) => { if (index < lastDoneIndex) draft.done = true })

  const currentIndex = drafts.findIndex(draft => !draft.done)

  const steps: ProgressStep[] = drafts.map((draft, index) => {
    const plannedKey = dayKeyOf(draft.planned)
    const doneKey = draft.done ? dayKeyOf(draft.doneAt) : null
    const state: ProgressStepState = draft.done ? 'done' : index === currentIndex ? 'current' : 'upcoming'
    return {
      key: draft.key,
      state,
      doneAt: draft.done ? draft.doneAt : null,
      doneKey,
      plannedKey,
      daysToPlanned: !draft.done && plannedKey ? daysBetweenKeys(todayKey, plannedKey) : null,
      lateByDays: draft.done && doneKey && plannedKey ? Math.max(0, daysBetweenKeys(plannedKey, doneKey)) : null,
    }
  })

  const customerKey = dayKeyOf(order.customer_due_date)
  return {
    steps,
    lastDoneIndex: steps.reduce((acc, step, index) => (step.state === 'done' ? index : acc), -1),
    current: currentIndex >= 0 ? steps[currentIndex] : null,
    customerDaysLeft: customerKey ? daysBetweenKeys(todayKey, customerKey) : null,
  }
}
