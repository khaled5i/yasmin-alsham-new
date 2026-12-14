import type { DesignSummaryNote } from '@/types/design-comments'

export type OrderQualityReviewStage = 'first_proof' | 'second_proof' | 'final_dress' | 'post_delivery'

export type OrderQualityReviewStatus = 'pending' | 'passed' | 'failed'

export interface OrderQualityMeasurementCheck {
  key: string
  label_ar: string
  label_en: string
  expected_value: string
  matched: boolean
}

export type OrderQualityReviewVoiceNote = DesignSummaryNote

/** لقطة عن تعديل عُرض داخل الاختبار للتأكد من تطبيقه، تُحفظ مع المحاولة. */
export interface OrderQualityReviewedAlteration {
  id: string
  alteration_number: string
  alteration_type: 'first_proof' | 'second_proof' | 'after_delivery'
  text: string
  /** الاختبار القصير (النسخة 2): جواب «تم / لم يتم» لهذا التعديل. */
  done?: boolean
}

/** رقم مقاس في الاختبار القصير، كما بناه الخادم من مقاس الطلب. */
export interface OrderQualityMeasuredValue {
  key: string
  expected: number
  measured: number
  diff: number
  within: boolean
  /** خارج الهامش لكنه «مقصود» (طلب الزبونة أو تعديل) فلا يُسقط الاختبار. */
  intended: boolean
}

/** بند «نظرة» في الاختبار القصير. */
export interface OrderQualityChecklistResult {
  key: string
  label_ar?: string
  label_en?: string
  ok: boolean
}

/** إشارات يحسبها الخادم لصفحة المراقبة. */
export interface OrderQualityReviewSignals {
  measured?: number
  exact?: number
  all_exact?: boolean
  out_of_tolerance?: number
  intended?: number
  tolerance?: number
}

export interface OrderQualityReview {
  id: string
  order_id: string
  stage: OrderQualityReviewStage
  attempt_number: number
  status: Exclude<OrderQualityReviewStatus, 'pending'>
  measurement_checks: OrderQualityMeasurementCheck[]
  design_matches: boolean
  /** null عندما لا توجد تعديلات سابقة يجب التأكد من تطبيقها في هذه المرحلة. */
  previous_alterations_applied: boolean | null
  reviewed_alterations: OrderQualityReviewedAlteration[]
  discrepancy_text: string | null
  voice_notes: OrderQualityReviewVoiceNote[]
  reviewed_by: string
  reviewer?: {
    full_name: string | null
  } | null
  created_at: string
  /** 1 = الاختبار القديم (كبسات)، 2 = الاختبار القصير بالأرقام. */
  test_version: 1 | 2
  measured_values: OrderQualityMeasuredValue[] | null
  checklist_results: OrderQualityChecklistResult[] | null
  /** أسباب الفشل كما حسبها الخادم: measure:<key> · alteration:<id> · check:<key> · design · alterations */
  fail_reasons: string[]
  signals: OrderQualityReviewSignals | null
  /**
   * فحص ثانٍ مستقل من «لوحة الاختبارات» بعد نجاح الاختبار الأصلي:
   * يُحفظ لوحده ولا يغيّر حالة الطلب ولا قفل المرحلة.
   */
  independent: boolean
}

/** جواب الفحص قبل بدء الاختبار (quality_test_precheck). */
export interface QualityTestPrecheck {
  allowed: boolean
  reason?: string | null
  /** اسم الخياط المسؤول عن الطلب، لرسالة «اطلب منه تعليم البروفا الثانية». */
  tailor?: string | null
  /** هذه المرحلة تستعمل الاختبار القصير بالأرقام. */
  quick: boolean
  quick_required?: boolean
  /** هامش السماح بالإنش. */
  tolerance: number
}

export interface SubmitOrderQualityReviewInput {
  orderId: string
  stage: OrderQualityReviewStage
  measurementChecks: OrderQualityMeasurementCheck[]
  designMatches: boolean
  previousAlterationsApplied?: boolean | null
  reviewedAlterations?: OrderQualityReviewedAlteration[]
  discrepancyText?: string
  voiceNotes?: OrderQualityReviewVoiceNote[]
  /** فحص ثانٍ مستقل (لوحة الاختبارات). */
  independent?: boolean
}

/** ما يرسله المتصفح في الاختبار القصير: الأرقام والأجوبة فقط؛ النتيجة يحسبها الخادم. */
export interface SubmitQuickQualityReviewInput {
  orderId: string
  stage: OrderQualityReviewStage
  measuredValues: Array<{ key: string; measured: number; intended: boolean }>
  checklistResults: OrderQualityChecklistResult[]
  reviewedAlterations: OrderQualityReviewedAlteration[]
  discrepancyText?: string
  voiceNotes?: OrderQualityReviewVoiceNote[]
  /** فحص ثانٍ مستقل (لوحة الاختبارات). */
  independent?: boolean
}
