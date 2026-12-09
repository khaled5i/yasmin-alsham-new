/**
 * تنبيهات الجودة الذكية (المرحلة 4 من docs/quality-supervisor/PLAN.md).
 * كلها من الدالة quality_alerts في القاعدة (قاعدة ثابتة، بلا ذكاء اصطناعي):
 *   'mine' — لصاحب المرحلة: الاختبارات التي تنتظره هو.
 *   'all'  — للمدير الأكبر: التنبيهات كما تُرسل لجواله الآن.
 * أي خطأ (ومنه هجرة غير مطبّقة) يرجع قائمة فارغة: الصفحات تعمل بدونها.
 */
import { ensureValidSession, isSupabaseConfigured, supabase } from '@/lib/supabase'
import type { OrderQualityReviewStage } from '@/types/order-quality-review'

export type QualityWaitingKind =
  | 'first_proof'
  | 'second_proof_ready'
  | 'second_proof_not_ready'
  | 'final_dress'

/** اختبار ينتظر صاحب المرحلة (أو بروفا ثانية عليه أن يطلب من الخياط تعليمها). */
export interface QualityWaitingItem {
  key: string
  kind: QualityWaitingKind
  stage: OrderQualityReviewStage
  order_id: string
  order_number: string | null
  client_name: string | null
  /** موعد المرحلة YYYY-MM-DD (النهائي: موعد التسليم) */
  due: string | null
  /** اليوم − الموعد: موجب = فات، صفر = اليوم، سالب = لم يأتِ بعد */
  days_late: number | null
  since: string | null
  review_status: 'pending' | 'failed' | 'passed' | null
  /** الخياط علّم البروفا الثانية «متأخرة» */
  marked_late: boolean
  tailor: string | null
}

export type QualityOwnerAlertType = 'quality_test_waiting' | 'quality_not_ready' | 'quality_behavior'

/** تنبيه جودة كما يصل لجوال المالك. */
export interface QualityOwnerAlert {
  key: string
  type: QualityOwnerAlertType
  title: string
  body: string | null
  since: string | null
  order_id: string | null
  order_number: string | null
}

export interface QualityOwnerAlerts {
  enabled: boolean
  owner_enabled: boolean
  candidates: QualityOwnerAlert[]
}

export const qualityAlertsService = {
  /** الاختبارات التي تنتظر الداخل الآن (مراحله فقط). */
  async getMine(): Promise<QualityWaitingItem[]> {
    if (!isSupabaseConfigured()) return []
    try {
      await ensureValidSession()
      const { data, error } = await supabase.rpc('quality_alerts', { p_scope: 'mine' })
      if (error || !data) return []
      const items = (data as { items?: unknown }).items
      return Array.isArray(items) ? (items as QualityWaitingItem[]) : []
    } catch {
      return []
    }
  },

  /** التنبيهات المرسلة لجوال المالك الآن. null إن لم تُطبَّق الهجرة أو لا صلاحية. */
  async getOwnerAlerts(): Promise<QualityOwnerAlerts | null> {
    if (!isSupabaseConfigured()) return null
    try {
      await ensureValidSession()
      const { data, error } = await supabase.rpc('quality_alerts', { p_scope: 'all' })
      if (error || !data) return null
      const result = data as Partial<QualityOwnerAlerts>
      return {
        enabled: result.enabled !== false,
        owner_enabled: result.owner_enabled !== false,
        candidates: Array.isArray(result.candidates) ? result.candidates : [],
      }
    } catch {
      return null
    }
  },
}
