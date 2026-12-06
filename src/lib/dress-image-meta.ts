// معلومات صغيرة عن صورة الفستان المولّدة تُحمل داخل اسم ملفها في Storage (بلا أعمدة ولا هجرات):
//   <uuid>[-c<لحظة قراءة التصميم بالميلي ثانية>][-nf].jpg
//   c  = متى قُرئت الرسمة والملخص للتوليد ← لمعرفة أن التصميم تغيّر بعد الصورة.
//   nf = لا توجد صورة قماش (no fabric photo) ← القماش في الصورة تقريبي من الوصف.
// الصور القديمة بلا لاحقة تبقى صالحة: لا معلومات عنها فقط.
// ملف مشترك بلا أي استيراد: يقرؤه الخادم، والواجهة، وجسر كمبيوتر المالك (scripts/ai-bridge).

export interface DressImageMeta {
  /** لحظة التقاط التصميم (ميلي ثانية)، أو null للصور القديمة. */
  capturedAt: number | null
  /** لم تُرفق صورة قماش: القماش مرسوم من الكلام فقط. */
  approxFabric: boolean
}

// آخر مقطع في الـ UUID طوله 12 خانة، فلا يمكن أن يطابق «c + 13 رقمًا».
const NAME_META = /(?:-c(\d{13}))?(-nf)?\.jpe?g(?:[?#]|$)/i
const DAY_MS = 24 * 60 * 60_000

/** وقت التقاط مقبول فقط إن كان قريبًا من الآن (ساعة الجهاز قد تكون خاطئة). */
export function validCapturedAt(value: unknown, now = Date.now()): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > now - DAY_MS && value < now + 10 * 60_000 ? value : null
}

/** اللاحقة التي تُضاف بعد الـ UUID وقبل ‎.jpg عند رفع الصورة. */
export function dressImageNameSuffix(meta: { capturedAt?: number | null; approxFabric?: boolean } | null | undefined): string {
  if (!meta) return ''
  const captured = typeof meta.capturedAt === 'number' && /^\d{13}$/.test(String(meta.capturedAt)) ? `-c${meta.capturedAt}` : ''
  return `${captured}${meta.approxFabric ? '-nf' : ''}`
}

export function dressImageMeta(url: string | null | undefined): DressImageMeta {
  const match = typeof url === 'string' && !url.startsWith('data:') ? NAME_META.exec(url) : null
  return { capturedAt: match?.[1] ? Number(match[1]) : null, approxFabric: Boolean(match?.[2]) }
}

interface Stamped { timestamp?: number | null }
interface StampedComment { annotations?: Stamped[] | null; drawings?: Stamped[] | null }

/**
 * آخر تعديل على التصميم الأصلي: أحدث خط مرسوم أو تعليق على الرسمة (المحفوظة والظاهرة الآن) أو تسجيل ملخص.
 * لا يُحسب وقت حفظ التعليق نفسه لأنه يتجدد مع كل حفظ للطلب بلا تغيير فعلي.
 */
export function latestDesignEdit(parts: {
  comments?: StampedComment[] | null
  annotations?: Stamped[] | null
  drawings?: Stamped[] | null
  notes?: Stamped[] | null
}): number {
  let latest = 0
  const scan = (items: Stamped[] | null | undefined) => {
    for (const item of items ?? []) {
      if (typeof item?.timestamp === 'number' && item.timestamp > latest) latest = item.timestamp
    }
  }
  for (const comment of parts.comments ?? []) {
    scan(comment?.annotations)
    scan(comment?.drawings)
  }
  scan(parts.annotations)
  scan(parts.drawings)
  scan(parts.notes)
  return latest
}
