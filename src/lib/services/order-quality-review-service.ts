import { ensureValidSession, isSupabaseConfigured, supabase } from '@/lib/supabase'
import { readStoredDevice } from '@/lib/workshop-device-client'
import { DEFAULT_MEASURE_TOLERANCE_IN } from '@/lib/quality/quick-test'
import type {
  OrderQualityReview,
  OrderQualityReviewStage,
  QualityTestPrecheck,
  SmartTestPlan,
  SmartTestPlanState,
  SubmitOrderQualityReviewInput,
  SubmitQuickQualityReviewInput,
} from '@/types/order-quality-review'

const REVIEW_SELECT = `
  id,
  order_id,
  stage,
  attempt_number,
  status,
  measurement_checks,
  design_matches,
  previous_alterations_applied,
  reviewed_alterations,
  discrepancy_text,
  voice_notes,
  reviewed_by,
  created_at,
  reviewer:users!order_quality_review_attempts_reviewed_by_fkey(full_name)
`

/** أعمدة الاختبار القصير (هجرة quality_quick_test) + الفحص المستقل (هجرة quality_tester_panel). */
const QUICK_COLUMNS = `,
  test_version,
  measured_values,
  checklist_results,
  fail_reasons,
  signals,
  independent
`

/**
 * هل أعمدة الاختبار القصير موجودة في القاعدة؟ null = لم نعرف بعد.
 * الكود يتحمّل غياب الهجرة: يقرأ بالأعمدة القديمة ويبقى على الاختبار القديم.
 */
let quickColumnsAvailable: boolean | null = null

function isMissingColumnError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code
  return code === '42703' || code === 'PGRST204'
}

function reviewSelect(): string {
  return quickColumnsAvailable === false ? REVIEW_SELECT : REVIEW_SELECT + QUICK_COLUMNS
}

function normalizeReview(data: unknown): OrderQualityReview {
  const review = data as Omit<OrderQualityReview, 'reviewer'> & {
    reviewer?: OrderQualityReview['reviewer'] | Array<NonNullable<OrderQualityReview['reviewer']>>
  }
  return {
    ...review,
    // الأعمدة أُضيفت في migration 20260906120000؛ نضمن القيم الافتراضية للسجلات الأقدم.
    previous_alterations_applied: review.previous_alterations_applied ?? null,
    reviewed_alterations: Array.isArray(review.reviewed_alterations) ? review.reviewed_alterations : [],
    // أعمدة الاختبار القصير (هجرة quality_quick_test): غائبة عن السجلات والقواعد الأقدم.
    // 3 = الاختبار الذكي (كان ينقرأ 1 بالغلط فيطلع ملخصه كالاختبار القديم).
    test_version: review.test_version === 2 || review.test_version === 3 ? review.test_version : 1,
    measured_values: Array.isArray(review.measured_values) ? review.measured_values : null,
    checklist_results: Array.isArray(review.checklist_results) ? review.checklist_results : null,
    fail_reasons: Array.isArray(review.fail_reasons) ? review.fail_reasons : [],
    signals: review.signals && typeof review.signals === 'object' ? review.signals : null,
    independent: review.independent === true,
    reviewer: Array.isArray(review.reviewer) ? (review.reviewer[0] || null) : (review.reviewer || null),
  }
}

function getErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) return error.message
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message?: unknown }).message || fallback)
  }
  return fallback
}

/**
 * اختبار تجريبي للمدير الأكبر: نفس صف الاختبار، والخادم يحسب النتيجة بنفس القاعدة ثم يرجّع كل شي
 * (لا محاولة ولا حالة طلب ولا جلسة). التسجيل الصوتي ما بينبعت أصلاً.
 */
/** التسجيل الصوتي ما بينبعت بالتجربة: نصّه المكتوب بيدخل مع الملاحظات (القاعدة بتطلب تفسير للفشل). */
function trialDiscrepancy(text: string | undefined, notes: SubmitQuickQualityReviewInput['voiceNotes']): string | null {
  const parts = [text?.trim(), ...(notes || []).map(note => note.transcription?.trim())].filter(Boolean)
  return parts.length ? parts.join('\n') : null
}

async function runTrialReview(
  row: Record<string, unknown>
): Promise<{ data: OrderQualityReview | null; error: string | null }> {
  if (!isSupabaseConfigured()) return { data: null, error: 'Supabase is not configured.' }
  try {
    await ensureValidSession()
    const { data, error } = await supabase.rpc('quality_trial_review', { p_row: row })
    if (error) throw error
    if (!data || typeof data !== 'object') throw new Error('quality_trial_failed')
    return { data: { ...normalizeReview({ ...(data as object), voice_notes: [] }), trial: true }, error: null }
  } catch (error: unknown) {
    return { data: null, error: getErrorMessage(error, 'تعذّر حساب الاختبار التجريبي') }
  }
}

/** ملخص محاولة مراجعة بلا تفاصيل (بلا مقاسات ولا تسجيلات صوتية). */
export interface QualityReviewAttemptSummary {
  order_id: string
  stage: OrderQualityReviewStage
  attempt_number: number
  status: 'passed' | 'failed'
  /** يصل فقط مع includeCreatedAt. */
  created_at?: string
}

export const orderQualityReviewService = {
  /**
   * محاولات المراجعة لمجموعة طلبات بأعمدة خفيفة — لعرض «النجاح من أول مراجعة» في متابعة العمال.
   */
  async getAttemptSummariesForOrders(
    orderIds: string[],
    options: { includeCreatedAt?: boolean } = {}
  ): Promise<{ data: QualityReviewAttemptSummary[]; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: [], error: 'Supabase is not configured.' }
    }
    const ids = [...new Set(orderIds.filter(Boolean))]
    if (ids.length === 0) return { data: [], error: null }

    const CHUNK = 100
    const rows: QualityReviewAttemptSummary[] = []
    try {
      // الفحوص المستقلة (لوحة الاختبارات) ليست من سلسلة اختبار المرحلة: لا تدخل «النجاح من أول مراجعة».
      let filterIndependent = quickColumnsAvailable !== false
      for (let index = 0; index < ids.length; index += CHUNK) {
        const load = () => {
          const query = supabase
            .from('order_quality_review_attempts')
            .select(`order_id,stage,attempt_number,status${options.includeCreatedAt ? ',created_at' : ''}`)
            .in('order_id', ids.slice(index, index + CHUNK))
          return (filterIndependent ? query.eq('independent', false) : query).range(0, 999)
        }
        let { data, error } = await load()
        if (error && filterIndependent && isMissingColumnError(error)) {
          filterIndependent = false
          ;({ data, error } = await load())
        }
        if (error) throw error
        rows.push(...((data || []) as unknown as QualityReviewAttemptSummary[]))
      }
      return { data: rows, error: null }
    } catch (error: unknown) {
      return { data: [], error: getErrorMessage(error, 'تعذّر تحميل مراجعات الجودة') }
    }
  },

  /**
   * آخر محاولة في المرحلة. الافتراضي: سلسلة الاختبار الأصلية (بلا الفحوص المستقلة).
   * independent = true ⇒ آخر فحص ثانٍ مستقل (لوحة الاختبارات).
   */
  async getLatestReview(
    orderId: string,
    stage: OrderQualityReviewStage,
    options: { independent?: boolean } = {}
  ): Promise<{ data: OrderQualityReview | null; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' }
    }

    try {
      await ensureValidSession()
      const load = () => {
        const query = supabase
          .from('order_quality_review_attempts')
          .select(reviewSelect())
          .eq('order_id', orderId)
          .eq('stage', stage)
        // العمود independent يأتي مع أعمدة الاختبار القصير؛ بدونها لا فحوص مستقلة أصلاً.
        const filtered = quickColumnsAvailable === false
          ? query
          : query.eq('independent', options.independent === true)
        return filtered
          .order('attempt_number', { ascending: false })
          .limit(1)
          .maybeSingle()
      }

      if (options.independent && quickColumnsAvailable === false) return { data: null, error: null }
      let { data, error } = await load()
      if (error && quickColumnsAvailable !== false && isMissingColumnError(error)) {
        // الهجرة لم تُطبَّق بعد: نقرأ بالأعمدة القديمة.
        quickColumnsAvailable = false
        ;({ data, error } = await load())
      } else if (!error && quickColumnsAvailable === null) {
        quickColumnsAvailable = true
      }

      if (error) throw error
      return { data: data ? normalizeReview(data) : null, error: null }
    } catch (error: unknown) {
      return {
        data: null,
        error: getErrorMessage(error, 'تعذّر تحميل ملخص المراجعة'),
      }
    }
  },

  async submitReview(
    input: SubmitOrderQualityReviewInput
  ): Promise<{ data: OrderQualityReview | null; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' }
    }

    if (input.trial) {
      return runTrialReview({
        order_id: input.orderId,
        stage: input.stage,
        test_version: 1,
        measurement_checks: input.measurementChecks,
        design_matches: input.designMatches,
        previous_alterations_applied: input.previousAlterationsApplied ?? null,
        reviewed_alterations: input.reviewedAlterations || [],
        discrepancy_text: trialDiscrepancy(input.discrepancyText, input.voiceNotes),
      })
    }

    try {
      await ensureValidSession()
      const { data, error } = await supabase
        .from('order_quality_review_attempts')
        .insert({
          order_id: input.orderId,
          stage: input.stage,
          measurement_checks: input.measurementChecks,
          design_matches: input.designMatches,
          previous_alterations_applied: input.previousAlterationsApplied ?? null,
          reviewed_alterations: input.reviewedAlterations || [],
          discrepancy_text: input.discrepancyText?.trim() || null,
          voice_notes: input.voiceNotes || [],
          ...(input.independent ? { independent: true } : {}),
        })
        .select(reviewSelect())
        .single()

      if (error) throw error
      return { data: normalizeReview(data), error: null }
    } catch (error: unknown) {
      return {
        data: null,
        error: getErrorMessage(error, 'تعذّر حفظ المراجعة'),
      }
    }
  },

  /**
   * حفظ الاختبار القصير (النسخة 2): نرسل الأرقام المقاسة والأجوبة فقط.
   * النتيجة ومقارنة المقاس وأسباب الفشل يحسبها الخادم من مقاس الطلب.
   */
  async submitQuickReview(
    input: SubmitQuickQualityReviewInput
  ): Promise<{ data: OrderQualityReview | null; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' }
    }

    if (input.trial) {
      return runTrialReview({
        order_id: input.orderId,
        stage: input.stage,
        test_version: input.testPlanId ? 3 : 2,
        test_plan_id: input.testPlanId ?? null,
        measurement_checks: [],
        design_matches: input.checklistResults.every(item => item.ok),
        measured_values: input.measuredValues,
        checklist_results: input.checklistResults,
        reviewed_alterations: input.reviewedAlterations,
        discrepancy_text: trialDiscrepancy(input.discrepancyText, input.voiceNotes),
      })
    }

    try {
      await ensureValidSession()
      const { data, error } = await supabase
        .from('order_quality_review_attempts')
        .insert({
          order_id: input.orderId,
          stage: input.stage,
          test_version: input.testPlanId ? 3 : 2,
          ...(input.testPlanId ? { test_plan_id: input.testPlanId } : {}),
          // يعيد الخادم بناء هذين الحقلين؛ يُرسلان فقط لأن العمودين إلزاميان.
          measurement_checks: [],
          design_matches: input.checklistResults.every(item => item.ok),
          measured_values: input.measuredValues,
          checklist_results: input.checklistResults,
          reviewed_alterations: input.reviewedAlterations,
          discrepancy_text: input.discrepancyText?.trim() || null,
          voice_notes: input.voiceNotes || [],
          ...(input.independent ? { independent: true } : {}),
        })
        .select(REVIEW_SELECT + QUICK_COLUMNS)
        .single()

      if (error) throw error
      return { data: normalizeReview(data), error: null }
    } catch (error: unknown) {
      return {
        data: null,
        error: getErrorMessage(error, 'تعذّر حفظ المراجعة'),
      }
    }
  },

  /**
   * الفحص قبل بدء الاختبار: هل مسموح الآن؟ (البروفا الثانية تنتظر تعليم الخياط)،
   * وهل المرحلة على الاختبار القصير، وما هامش السماح.
   * data = null إن كانت الدالة غير موجودة (الهجرة لم تُطبَّق) ⇒ يبقى الاختبار القديم بلا قفل.
   * log = false عند مجرد عرض نتيجة سابقة، حتى لا تُسجَّل «محاولة ممنوعة».
   */
  /**
   * «الاختبار الذكي»: آخر ورقة اختبار صالحة لهذا الفستان، أو طلب ورقة جديدة (يكتبها Opus على الجسر).
   * data = null ⇒ الميزة مطفأة أو غير متاحة: الاختبار القصير العادي.
   */
  async requestSmartPlan(
    orderId: string,
    stage: OrderQualityReviewStage
  ): Promise<{ data: SmartTestPlanState | null; error: string | null }> {
    if (!isSupabaseConfigured()) return { data: null, error: null }
    try {
      await ensureValidSession()
      const { data, error } = await supabase.rpc('quality_request_test_plan', { p_order_id: orderId, p_stage: stage })
      if (error) throw error
      if (!data || typeof data !== 'object') return { data: null, error: null }
      const raw = data as { id?: string; status?: string; plan?: SmartTestPlan; model?: string | null }
      if (raw.status === 'ready' && raw.plan && Array.isArray(raw.plan.items) && raw.plan.items.length > 0) {
        return {
          data: {
            id: raw.id,
            status: 'ready',
            model: raw.model ?? null,
            plan: {
              summary_ar: raw.plan.summary_ar || '',
              items: raw.plan.items,
              checks: Array.isArray(raw.plan.checks) ? raw.plan.checks : [],
              notes_ar: Array.isArray(raw.plan.notes_ar) ? raw.plan.notes_ar : [],
              gaps_ar: Array.isArray(raw.plan.gaps_ar) ? raw.plan.gaps_ar : [],
            },
          },
          error: null,
        }
      }
      return { data: { id: raw.id, status: raw.status === 'failed' ? 'failed' : 'pending' }, error: null }
    } catch (error: unknown) {
      return { data: null, error: getErrorMessage(error, 'تعذّر تحميل الاختبار الذكي') }
    }
  },

  async precheck(
    orderId: string,
    stage: OrderQualityReviewStage,
    log: boolean
  ): Promise<{ data: QualityTestPrecheck | null; error: string | null }> {
    if (!isSupabaseConfigured()) return { data: null, error: 'Supabase is not configured.' }
    try {
      await ensureValidSession()
      const { data, error } = await supabase.rpc('quality_test_precheck', {
        p_order_id: orderId,
        p_stage: stage,
        p_device_id: readStoredDevice()?.id ?? null,
        p_log: log,
      })
      if (error) throw error
      const raw = (data || {}) as Partial<QualityTestPrecheck>
      const tolerance = Number(raw.tolerance)
      return {
        data: {
          allowed: raw.allowed !== false,
          reason: raw.reason ?? null,
          tailor: raw.tailor ?? null,
          quick: raw.quick === true,
          quick_required: raw.quick_required === true,
          tolerance: Number.isFinite(tolerance) && tolerance >= 0 ? tolerance : DEFAULT_MEASURE_TOLERANCE_IN,
        },
        error: null,
      }
    } catch (error: unknown) {
      return { data: null, error: getErrorMessage(error, 'تعذّر فحص الاختبار') }
    }
  },
}
