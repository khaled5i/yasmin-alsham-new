/**
 * أرقام صفحة «مراقبة الجودة» — كلها من الدالة quality_monitor_overview في القاعدة
 * (استعلام ثابت، للمدير الأكبر فقط). التعريفات مكتوبة في هجرة quality_test_sessions.
 */
import { ensureValidSession, isSupabaseConfigured, supabase } from '@/lib/supabase'
import type { OrderQualityMeasuredValue, OrderQualityReviewStage } from '@/types/order-quality-review'

export interface QualityQueueItem {
  order_id: string
  order_number: string | null
  client_name: string | null
  stage: OrderQualityReviewStage
  /** موعد المرحلة YYYY-MM-DD */
  due: string | null
  /** موجب = فات الموعد بكم يوم */
  days_late: number | null
  /** الخياط علّمها جاهزة (البروفا الثانية) أو أنهى الفستان (النهائي) */
  ready: boolean
  review_status: 'pending' | 'failed' | 'passed'
  tailor: string | null
}

export interface QualityCoverageRow {
  window: 'current' | 'previous'
  stage: OrderQualityReviewStage
  reached: number
  tested: number
  passed: number
}

export interface QualityTotals {
  attempts: number
  passed: number
  failed: number
  with_session: number
  median_duration_ms: number | null
  under_30s: number
  from_30s_to_1m: number
  from_1m_to_3m: number
  from_3m_to_10m: number
  over_10m: number
  back_to_back: number
  in_batch: number
  before_ready: number
  quick_retry: number
  left_page: number
  abandoned: number
}

export interface QualityPersonRow {
  user_id: string
  name: string
  attempts: number
  passed: number
  failed: number
  first_proof: number
  second_proof: number
  final_dress: number
  post_delivery: number
  with_session: number
  median_duration_ms: number | null
  under_1m: number
  back_to_back: number
  in_batch: number
  before_ready: number
  quick_retry: number
  abandoned: number
}

export interface QualityTimelineStep { k: string; in: number; out?: number }

export interface QualityRecentAttempt {
  id: string
  order_id: string
  order_number: string | null
  client_name: string | null
  stage: OrderQualityReviewStage
  status: 'passed' | 'failed'
  attempt_number: number
  reviewer: string
  created_at: string
  has_session: boolean
  duration_ms: number | null
  active_ms: number | null
  hidden_count: number | null
  on_tablet: boolean
  gap_seconds: number | null
  in_batch: boolean
  before_ready: boolean
  retry_after_fail_seconds: number | null
  steps: QualityTimelineStep[] | null
  fields: Record<string, { first: number; n: number }> | null
}

export interface QualityAbandonedSession {
  id: string
  order_id: string
  order_number: string | null
  client_name: string | null
  stage: OrderQualityReviewStage
  name: string
  opened_at: string
  duration_ms: number | null
  still_open: boolean
}

export interface QualityMonitorOverview {
  generated_at: string
  today: string
  days: number
  sessions_enabled: boolean
  sessions_since: string | null
  queue: QualityQueueItem[]
  today_done: Partial<Record<OrderQualityReviewStage, { total: number; passed: number; failed: number }>>
  coverage: QualityCoverageRow[]
  totals: QualityTotals
  people: QualityPersonRow[]
  recent: QualityRecentAttempt[]
  abandoned: QualityAbandonedSession[]
}

/** إضافات المرحلة 3 لاختبار واحد قصير (النسخة 2). */
export interface QualityQuickAttemptExtra {
  /** كل أرقامه (3 فأكثر) مطابقة حرفياً لمقاس الطلب. */
  all_exact: boolean
  intended: number
  /** أرقام «تجاوز» المختبِر على مسؤوليته (هجرة 20261217135146). */
  override?: number
  /** نقاط «ما بينطبق». */
  not_applicable?: number
  /** الاختبار الذكي (النسخة 3). */
  smart?: boolean
  fail_reasons: string[]
  measured_values: OrderQualityMeasuredValue[] | null
}

/** محاولة بدء اختبار منعها النظام (بروفا ثانية قبل أن يعلّمها الخياط جاهزة). */
export interface QualityTestBlock {
  id: string
  order_id: string
  order_number: string | null
  client_name: string | null
  stage: OrderQualityReviewStage
  reason: string
  name: string
  tailor: string | null
  created_at: string
  now_ready: boolean
}

/** من الدالة quality_monitor_extras (هجرة quality_quick_test). */
export interface QualityMonitorExtras {
  tolerance: number
  quick_required: boolean
  quick_attempts: number
  all_exact: number
  with_intended: number
  with_override?: number
  with_not_applicable?: number
  blocked: number
  attempts: Record<string, QualityQuickAttemptExtra>
  blocks: QualityTestBlock[]
}

export const qualityMonitorService = {
  /** أرقام الاختبار القصير والمحاولات الممنوعة. null إن لم تُطبَّق هجرته بعد (الصفحة تعمل بدونها). */
  async getExtras(days: number): Promise<QualityMonitorExtras | null> {
    if (!isSupabaseConfigured()) return null
    try {
      await ensureValidSession()
      const { data, error } = await supabase.rpc('quality_monitor_extras', { p_days: days })
      if (error || !data) return null
      return data as QualityMonitorExtras
    } catch {
      return null
    }
  },

  async getOverview(days: number): Promise<{ data: QualityMonitorOverview | null; error: string | null; notInstalled?: boolean }> {
    if (!isSupabaseConfigured()) return { data: null, error: 'Supabase is not configured.' }
    try {
      await ensureValidSession()
      const { data, error } = await supabase.rpc('quality_monitor_overview', { p_days: days })
      if (error) {
        // PGRST202 / 42883: الدالة غير موجودة ⇒ الهجرة لم تُطبَّق بعد
        const notInstalled = error.code === 'PGRST202' || error.code === '42883'
        return { data: null, error: error.message || 'تعذّر تحميل أرقام المراقبة', notInstalled }
      }
      return { data: data as QualityMonitorOverview, error: null }
    } catch (error: unknown) {
      return { data: null, error: error instanceof Error ? error.message : 'تعذّر تحميل أرقام المراقبة' }
    }
  },
}
