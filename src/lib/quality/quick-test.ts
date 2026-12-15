/**
 * الاختبار القصير بالأرقام (المرحلة 3 من docs/quality-supervisor/PLAN.md).
 *
 * المختبِر يكتب الرقم الذي قاسه، والخادم هو من يقارنه بمقاس الطلب ويحسب النتيجة
 * (trigger prepare_order_quality_review_attempt، هجرة quality_quick_test). ما في هذا الملف
 * للعرض فقط: أي مقاسات تُطلب، وكيف تُقرأ الأرقام المكتوبة، وبنود «النظرة» الثابتة.
 * قواعد المقاس المطلوب هنا مرآة لقواعد الـtrigger: غيّرهما معاً.
 */
import type { OrderQualityReviewStage, SmartTestExpect } from '@/types/order-quality-review'

/** المقاسات التي يُكتب رقمها في الاختبار القصير، بترتيب العرض. */
export const QUICK_MEASURE_KEYS = ['L_front', 'ch', 'w', 'hi', 'K', 'S'] as const
export type QuickMeasureKey = typeof QUICK_MEASURE_KEYS[number]

export const QUICK_MEASURE_LABELS: Record<QuickMeasureKey, { ar: string; en: string }> = {
  L_front: { ar: 'طول الأمام', en: 'Front Length' },
  ch: { ar: 'الصدر', en: 'Chest' },
  w: { ar: 'الخصر', en: 'Waist' },
  hi: { ar: 'الأرداف', en: 'Hips' },
  K: { ar: 'طول الكم', en: 'Sleeve Length' },
  S: { ar: 'الزند', en: 'Forearm' },
}

/** هامش السماح الافتراضي بالإنش؛ القيمة الفعلية تأتي من القاعدة (quality_settings). */
export const DEFAULT_MEASURE_TOLERANCE_IN = 0.5

const MAX_MEASURE = 300

export interface QuickMeasureRow {
  key: QuickMeasureKey
  labelAr: string
  labelEn: string
  expected: number
}

/** مقاس الطلب كرقم، أو null إن كان غائباً أو غير معقول (خطأ إدخال قديم). */
function readExpected(value: unknown): number | null {
  let numeric: number | null = null
  if (typeof value === 'number') numeric = value
  else if (typeof value === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(value)) numeric = Number(value.trim())
  if (numeric === null || !Number.isFinite(numeric) || numeric <= 0 || numeric > MAX_MEASURE) return null
  return numeric
}

/** المقاسات المطلوبة لهذا الطلب: المهمة منها والمسجَّلة فعلاً برقم معقول. */
export function getQuickMeasureRows(measurements: Record<string, unknown> | null): QuickMeasureRow[] {
  if (!measurements) return []
  const rows: QuickMeasureRow[] = []
  for (const key of QUICK_MEASURE_KEYS) {
    const expected = readExpected(measurements[key])
    if (expected === null) continue
    rows.push({ key, labelAr: QUICK_MEASURE_LABELS[key].ar, labelEn: QUICK_MEASURE_LABELS[key].en, expected })
  }
  return rows
}

/**
 * الرقم الذي كتبه المختبِر: يقبل الأرقام العربية والهندية والفاصلة بدل النقطة.
 * يرجع null إن كان فارغاً أو ليس رقماً معقولاً.
 */
export function parseMeasuredInput(raw: string | undefined | null): number | null {
  if (!raw) return null
  const normalized = raw
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[०-९]/g, digit => String(digit.charCodeAt(0) - 0x0966))
    .replace(/[٫,،]/g, '.')
    .trim()
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null
  const value = Number(normalized)
  if (!Number.isFinite(value) || value <= 0 || value > MAX_MEASURE) return null
  return value
}

/** نفس مقارنة الخادم (بتقريب يلغي كسور الفاصلة العائمة). */
export function isWithinTolerance(measured: number, expected: number, tolerance: number): boolean {
  return Math.round(Math.abs(measured - expected) * 1000) / 1000 <= tolerance
}

/** الاختبار الذكي: نفس قاعدة الخادم (النسخة 3): رقم ± الهامش، أو مدى بلا هامش. */
export function isWithinSmartExpect(measured: number, expect: SmartTestExpect, tolerance: number): boolean {
  if (expect.kind === 'exact') return isWithinTolerance(measured, expect.value, tolerance)
  return (expect.min === null || measured >= expect.min) && (expect.max === null || measured <= expect.max)
}

/** المتوقع للعرض: «59» أو «≤ 39.5» أو «≥ 40» أو «40 – 41». */
export function formatSmartExpect(expect: SmartTestExpect): string {
  if (expect.kind === 'exact') return String(expect.value)
  if (expect.min === null) return `≤ ${expect.max}`
  if (expect.max === null) return `≥ ${expect.min}`
  return `${expect.min} – ${expect.max}`
}

/** الفرق للعرض: «+1.5» أو «−0.5» أو «0». */
export function formatMeasureDiff(measured: number, expected: number): string {
  const diff = Math.round((measured - expected) * 100) / 100
  if (diff === 0) return '0'
  return diff > 0 ? `+${diff}` : `−${Math.abs(diff)}`
}

export interface QuickCheckItem {
  key: string
  ar: string
  en: string
}

/** بنود «النظرة» الثابتة. الخادم يشترط 3 بنود على الأقل وجواباً لكل بند. */
export function getQuickChecklist(stage: OrderQualityReviewStage): QuickCheckItem[] {
  const items: QuickCheckItem[] = [
    {
      key: 'design',
      ar: 'الفستان مثل صورتي التصميم (أمام وخلف)، والقبة وفتحة الصدر مثل الصورة',
      en: 'The dress matches both design pictures (front and back), and the neckline matches the picture',
    },
    {
      key: 'symmetry',
      ar: 'الجهتان متساويتان: الكتفان، الأكمام، الذيل',
      en: 'Both sides are equal: shoulders, sleeves, hem',
    },
    {
      key: 'extras',
      ar: 'الإكسسوارات والحشوات حسب الطلب',
      en: 'Accessories and padding are as ordered',
    },
  ]
  if (stage === 'final_dress') {
    items.push({
      key: 'finish',
      ar: 'البطانة والخياطة نظيفة: لا خيوط زائدة ولا شدّ',
      en: 'Lining and stitching are clean: no loose threads, no pulling',
    })
  }
  return items
}

/**
 * المراحل التي يمكن أن تستعمل الاختبار القصير (القرار الفعلي من القاعدة: quick_test_stages).
 * البروفا الأولى أُضيفت 10 ديسمبر 2026 (حسام)؛ تبقى بالاختبار القديم حتى تُضاف للإعداد.
 */
export function isQuickTestStage(stage: OrderQualityReviewStage | null): boolean {
  return stage === 'first_proof' || stage === 'second_proof' || stage === 'final_dress'
}
