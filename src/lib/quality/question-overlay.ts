/**
 * إيقاف مؤقت لشاشة «عندك سؤال» الكاملة (QualityQuestionOverlay).
 * نافذة اختبار الجودة تطلبه وهي مفتوحة: سؤال يقفز فوق اختبار جارٍ يقطع القياس ويفسد مدة الاختبار.
 * عدّاد لا علامة: أكثر من نافذة قد تطلبه معاً.
 */
const listeners = new Set<() => void>()
let holds = 0

/** يوقف الشاشة حتى تُستدعى الدالة المرجَعة (مرة واحدة). */
export function holdQuestionOverlay(): () => void {
  holds += 1
  listeners.forEach(listener => listener())
  let released = false
  return () => {
    if (released) return
    released = true
    holds = Math.max(0, holds - 1)
    listeners.forEach(listener => listener())
  }
}

export function subscribeQuestionOverlayHold(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const isQuestionOverlayHeld = (): boolean => holds > 0
