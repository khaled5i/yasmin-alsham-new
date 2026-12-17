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
  /** null في الاختبار الذكي حين يكون المتوقع مدى (تعديل بلا رقم). */
  expected: number | null
  /** null حين تكون النقطة «ما بينطبق». */
  measured: number | null
  diff: number | null
  within: boolean
  /** خارج الهامش لكنه «مقصود» (طلب الزبونة أو تعديل) فلا يُسقط الاختبار. */
  intended: boolean
  /** خارج الهامش والمختبِر «تجاوزه» على مسؤوليته بسبب مكتوب (reason). */
  override?: boolean
  /** النقطة ما إلها معنى بهالفستان، ما انقاست؛ السبب في reason. */
  not_applicable?: boolean
  reason?: string | null
  /** الاختبار الذكي (النسخة 3) */
  kind?: 'exact' | 'range'
  min?: number | null
  max?: number | null
  label_ar?: string | null
  label_en?: string | null
  source_ar?: string | null
}

/** متوقع نقطة في ورقة الاختبار الذكية: رقم ± الهامش، أو مدى في اتجاه تعديل بلا رقم. */
export type SmartTestExpect =
  | { kind: 'exact'; value: number }
  | { kind: 'range'; min: number | null; max: number | null }

export interface SmartTestPlanItem {
  key: string
  label_ar: string
  label_en: string
  how_ar: string
  how_en: string
  expect: SmartTestExpect
  source_ar: string
  allow_intended: boolean
  if_out_ar: string
  if_out_en: string
}

/** ورقة الاختبار الذكية (quality_test_plans.plan) كما كتبها Opus وتحقق منها الجسر. */
export interface SmartTestPlan {
  summary_ar: string
  items: SmartTestPlanItem[]
  checks: { key: string; ar: string; en: string }[]
  notes_ar: string[]
  gaps_ar: string[]
}

export interface SmartTestPlanState {
  id?: string
  status: 'pending' | 'ready' | 'failed'
  plan?: SmartTestPlan
  model?: string | null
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
  override?: number
  not_applicable?: number
  tolerance?: number
  smart?: boolean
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
  test_version: 1 | 2 | 3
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
  /** نتيجة اختبار تجريبي (ما انحفظت). */
  trial?: boolean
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
  /** اختبار تجريبي للمدير الأكبر: الخادم يحسب النتيجة ويرجّع كل شي (quality_trial_review). */
  trial?: boolean
}

/** ما يرسله المتصفح في الاختبار القصير: الأرقام والأجوبة فقط؛ النتيجة يحسبها الخادم. */
export interface SubmitQuickQualityReviewInput {
  orderId: string
  stage: OrderQualityReviewStage
  /** measured = null مع not_applicable. override/not_applicable يلزمهم reason (3 أحرف على الأقل). */
  measuredValues: Array<{
    key: string
    measured: number | null
    intended: boolean
    override?: boolean
    not_applicable?: boolean
    reason?: string
  }>
  /** الاختبار الذكي: رقم ورقة الاختبار (النسخة 3). بدونه النسخة 2. */
  testPlanId?: string
  checklistResults: OrderQualityChecklistResult[]
  reviewedAlterations: OrderQualityReviewedAlteration[]
  discrepancyText?: string
  voiceNotes?: OrderQualityReviewVoiceNote[]
  /** فحص ثانٍ مستقل (لوحة الاختبارات). */
  independent?: boolean
  /** اختبار تجريبي للمدير الأكبر: ما بينحفظ شي. */
  trial?: boolean
}
