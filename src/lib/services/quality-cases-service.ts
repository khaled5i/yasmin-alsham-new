/**
 * أسئلة الجودة (المرحلة 5 من docs/quality-supervisor/PLAN.md).
 * تعديل يسجّله الاستقبال بعد اختبار «ناجح» يفتح سؤالاً للمختبِر (هجرة quality_cases).
 *   المختبِر: quality_my_cases / quality_case_answer / quality_intro_ack.
 *   المالك:   quality_cases_overview / quality_case_decide (صلاحية quality.monitor).
 * القراءة ترجع فارغاً عند أي خطأ (ومنه هجرة غير مطبّقة): الصفحات تعمل بدونها.
 */
import { ensureValidSession, isSupabaseConfigured, supabase } from '@/lib/supabase'

export type QualityCaseStage = 'first_proof' | 'second_proof' | 'final_dress'
export type QualityCaseStatus = 'triage' | 'open' | 'answered' | 'needs_owner' | 'closed'
export type QualityCaseClosedReason = 'not_tester' | 'accepted' | 'rejected' | 'discuss' | 'dismissed'
export type QualityCaseDecision = 'accepted' | 'rejected' | 'discuss' | 'ask' | 'dismiss'
export type QualityCaseResponsible =
  | 'tester' | 'tailor' | 'cutter' | 'reception_measure' | 'customer_request' | 'normal_fit' | 'unclear'

/** سؤال مفتوح عند المختبِر. */
export interface QualityMyCase {
  id: string
  order_id: string
  order_number: string | null
  client_name: string | null
  stage: QualityCaseStage
  tested_at: string | null
  alteration_type: string | null
  alteration_at: string | null
  /** ما كتبه أو أملاه الاستقبال (عربي) */
  alteration_text: string | null
  alteration_text_hi: string | null
  /** نص السؤال من الذكاء؛ فارغ = القالب الثابت */
  question_ar: string | null
  question_en: string | null
  question_hi: string | null
  opened_at: string | null
}

export interface QualityMyCases {
  enabled: boolean
  /** رسالة التعريف لم يرها بعد */
  intro_pending: boolean
  items: QualityMyCase[]
}

export interface QualityCaseTriage {
  lines?: Array<{ text: string; detectable: boolean | null; why?: string }>
  summary_ar?: string
  model?: string | null
}

export interface QualityCaseEvaluation {
  answer_ar?: string
  kind?: 'specific_reason' | 'generic' | 'denial' | 'blames_other' | 'admission'
  consistent?: boolean | null
  why_ar?: string
  cause_ar?: string | null
}

/** سؤال كما يراه المالك. */
export interface QualityOwnerCase {
  id: string
  status: QualityCaseStatus
  closed_reason: QualityCaseClosedReason | null
  created_at: string
  order_id: string
  order_number: string | null
  client_name: string | null
  stage: QualityCaseStage
  tester: string | null
  tested_at: string | null
  alteration_number: string | null
  alteration_type: string | null
  alteration_at: string | null
  alteration_text: string | null
  error_type: string | null
  taken_by: string | null
  triage_source: 'ai' | 'template' | 'owner' | null
  responsible: QualityCaseResponsible | null
  confidence: number | null
  triage: QualityCaseTriage | null
  question_ar: string | null
  opened_at: string | null
  answer_text: string | null
  answer_kind: 'answer' | 'not_mine' | null
  answered_at: string | null
  evaluation: QualityCaseEvaluation | null
  owner_decision: QualityCaseDecision | null
  owner_note: string | null
  decided_at: string | null
  ai_error: string | null
}

export interface QualityCasesOverview {
  enabled: boolean
  ai_enabled: boolean
  counts: {
    total: number
    triage: number
    open: number
    late: number
    answered: number
    needs_owner: number
    not_tester: number
    accepted: number
    rejected: number
    discuss: number
    dismissed: number
  }
  avg_answer_hours: number | null
  items: QualityOwnerCase[]
}

const EMPTY_MINE: QualityMyCases = { enabled: false, intro_pending: false, items: [] }

export const qualityCasesService = {
  /** أسئلة الداخل المفتوحة، وهل عليه أن يرى رسالة التعريف. */
  async getMine(): Promise<QualityMyCases> {
    if (!isSupabaseConfigured()) return EMPTY_MINE
    try {
      await ensureValidSession()
      const { data, error } = await supabase.rpc('quality_my_cases')
      if (error || !data) return EMPTY_MINE
      const result = data as Partial<QualityMyCases>
      return {
        enabled: result.enabled === true,
        intro_pending: result.intro_pending === true,
        items: Array.isArray(result.items) ? result.items : [],
      }
    } catch {
      return EMPTY_MINE
    }
  },

  /** جواب المختبِر. notMine = «ليست مسؤوليتي» (يذهب لنظر المالك). يرجع رمز الخطأ إن فشل. */
  async answer(caseId: string, text: string, notMine = false): Promise<{ error: string | null }> {
    try {
      await ensureValidSession()
      const { error } = await supabase.rpc('quality_case_answer', { p_case_id: caseId, p_answer: text, p_not_mine: notMine })
      return { error: error ? (error.message || 'error') : null }
    } catch (error: unknown) {
      return { error: error instanceof Error ? error.message : 'error' }
    }
  },

  async ackIntro(): Promise<void> {
    try {
      await ensureValidSession()
      await supabase.rpc('quality_intro_ack')
    } catch {
      // تظهر مرة أخرى في الدخول القادم
    }
  },

  /** نظرة المالك. null إن لم تُطبَّق الهجرة أو لا صلاحية. */
  async getOverview(days: number): Promise<QualityCasesOverview | null> {
    if (!isSupabaseConfigured()) return null
    try {
      await ensureValidSession()
      const { data, error } = await supabase.rpc('quality_cases_overview', { p_days: days })
      if (error || !data) return null
      const result = data as QualityCasesOverview
      return { ...result, items: Array.isArray(result.items) ? result.items : [] }
    } catch {
      return null
    }
  },

  async decide(caseId: string, decision: QualityCaseDecision, note?: string): Promise<{ error: string | null }> {
    try {
      await ensureValidSession()
      const { error } = await supabase.rpc('quality_case_decide', { p_case_id: caseId, p_decision: decision, p_note: note?.trim() || null })
      return { error: error ? (error.message || 'error') : null }
    } catch (error: unknown) {
      return { error: error instanceof Error ? error.message : 'error' }
    }
  },
}
