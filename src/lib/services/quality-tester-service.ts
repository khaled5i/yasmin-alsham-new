/**
 * «لوحة الاختبارات» — للمختبِر الشامل (صلاحية quality.tester).
 * كل البيانات من الدالة quality_tester_board في القاعدة (هجرة 20261214095608_quality_tester_panel):
 *   بلا بحث ⇒ ما موعده في اليوم المختار (الافتراضي غداً) مقسوماً على المراحل الثلاث.
 *   مع بحث ⇒ الطلبات المطابقة برقمها أو الاسم أو الهاتف، بكل مراحلها.
 */
import { ensureValidSession, isSupabaseConfigured, supabase } from '@/lib/supabase'
import type { OrderQualityReviewStage, OrderQualityReviewStatus } from '@/types/order-quality-review'

export type TesterStage = Extract<OrderQualityReviewStage, 'first_proof' | 'second_proof' | 'final_dress'>

export interface TesterBoardItem {
  key: string
  stage: TesterStage
  order_id: string
  order_number: string | null
  client_name: string | null
  order_status: string
  /** موعد المرحلة YYYY-MM-DD (النهائي: موعد التسليم للزبونة) */
  due: string | null
  /** جاهز للاختبار: البروفا الثانية علّمها الخياط، الفستان النهائي أنهاه الخياط. */
  ready: boolean
  has_second_proof: boolean
  admin_confirmed: boolean
  tailor: string | null
  /** حالة الاختبار الأصلي للمرحلة على الطلب */
  review_status: OrderQualityReviewStatus
  main_by: string | null
  main_by_me: boolean | null
  main_at: string | null
  main_attempts: number
  /** آخر فحص ثانٍ مستقل */
  check_status: 'passed' | 'failed' | null
  check_by: string | null
  check_at: string | null
  /** فات موعده ولسا ما نجح اختباره (الورشة متأخرة): يظهر مع اليوم والغد. */
  overdue?: boolean
  /** في ورقة «اختبار ذكي» جاهزة لهالفستان وهالمرحلة. */
  smart?: boolean
}

export interface TesterBoard {
  today: string
  day: string
  query: string | null
  items: TesterBoardItem[]
}

export const qualityTesterService = {
  async getBoard(options: { day?: string | null; query?: string | null } = {}): Promise<{ data: TesterBoard | null; error: string | null }> {
    if (!isSupabaseConfigured()) return { data: null, error: 'Supabase is not configured.' }
    try {
      await ensureValidSession()
      const { data, error } = await supabase.rpc('quality_tester_board', {
        p_day: options.day || null,
        p_query: options.query?.trim() || null,
      })
      if (error) throw error
      const raw = (data || {}) as Partial<TesterBoard>
      return {
        data: {
          today: String(raw.today || ''),
          day: String(raw.day || ''),
          query: raw.query ?? null,
          items: Array.isArray(raw.items) ? raw.items : [],
        },
        error: null,
      }
    } catch (error: unknown) {
      const message = error && typeof error === 'object' && 'message' in error
        ? String((error as { message?: unknown }).message)
        : 'تعذّر تحميل لوحة الاختبارات'
      return { data: null, error: message }
    }
  },
}
