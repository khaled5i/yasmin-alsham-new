/**
 * خدمة الطلبات - Order Service
 * تتعامل مع جميع عمليات الطلبات في Supabase
 * 
 * PERFORMANCE OPTIMIZATIONS:
 * - Light column projection for list queries (no heavy JSONB/base64)
 * - Server-side pagination with .range()
 * - Server-side status filtering (no client-side filtering)
 * - No redundant read-before-write on updates
 * - Production console.log guarded behind isDev
 */

import { extractDateKey } from '../date-utils'
import { supabase, isSupabaseConfigured, ensureValidSession } from '../supabase'
import { uploadOrderImages } from './storage-service'
import { isVideoFile } from '@/lib/utils/media'
import { notifyPayrollChanged } from '@/lib/payroll-display'
import type { OrderExpense, OrderPriceAdjustment } from '@/lib/order-price-extras'

const isDev = process.env.NODE_ENV === 'development'

// ============================================================================
// Column Projection Constants
// ============================================================================

/**
 * Lightweight columns for list/table views.
 * Excludes: measurements (contains base64 images, annotations, drawings),
 *           voice_notes, voice_transcriptions, completed_images
 * This reduces per-row payload from 5-30MB to ~200 bytes.
 */
/** مدة بقاء الطلب المحذوف ظاهراً (بعلامة «محذوف») عند العامل المسند إليه */
export const DELETED_ASSIGNED_VISIBLE_MS = 7 * 24 * 60 * 60 * 1000

const ORDER_LIST_COLUMNS = [
  'id',
  // سلة المحذوفات (migration 20261207091350)
  'deleted_at',
  'deleted_by_name',
  'order_number',
  'user_id',
  'worker_id',
  'cutter_id',
  'cutter_name',
  'cut_at',
  'client_name',
  'taken_by',
  'client_phone',
  'client_email',
  'description',
  'fabric',
  'price',
  'paid_amount',
  'remaining_amount',
  'payment_status',
  'payment_method',
  'pre_delivery_cash_amount',
  'pre_delivery_network_amount',
  // فصل طريقة الدفع بين العربون والمتبقي (migration 67)
  'remaining_payment_method',
  'remaining_cash_amount',
  'remaining_network_amount',
  'deposit_amount',
  // مصروفات الطلب + سجل تعديل السعر (migration 20260921120000)
  'order_expenses',
  'price_adjustments',
  'order_received_date',
  'status',
  'due_date',
  'customer_due_date',   // التاريخ الحقيقي للزبون (migration 49)
  'proof_delivery_date',
  'second_proof_date',   // موعد البروفا الثانية القابل للتعديل (migration 51)
  'delivery_date',
  // أعمدة مستقلة (migration 29) - لا تحتاج JSONB extraction بعد الآن
  'has_measurements',
  'measurement_source',
  'measurement_payment_method',
  'is_printed',
  'whatsapp_sent',
  'needs_review',
  'is_pre_booking',
  'is_urgent',         // migration 39
  'is_flagged',        // migration 40
  'fabric_type',
  'has_second_proof',  // migration 23
  // أعمال الشك (migration 20260908130000)
  'has_shak_work',
  'shak_completed',
  'shak_completed_at',
  'shak_worker_id',
  'shak_worker_name',
  // مراحل مراجعة الجودة (البروفا الأولى والثانية والفستان النهائي)
  'first_proof_review_status',
  'first_proof_reviewed_at',
  'second_proof_review_status',
  'second_proof_reviewed_at',
  'final_review_status',
  'final_reviewed_at',
  // اختبار تعديلات ما بعد التسليم (migration 20260906120000)
  'post_delivery_review_status',
  'post_delivery_reviewed_at',
  // إشعارات البروفا الثانية (migration 54)
  'second_proof_completed',
  'second_proof_completed_at',
  'second_proof_whatsapp_sent',
  'second_proof_dismissed',
  // إشعارات اكتمال الطلب (migration 68)
  'completion_notified',
  'completion_notified_at',
  'completion_dismissed',
  // إشعارات تسليم الطلب (migration 71)
  'delivery_notified',
  'delivery_notified_at',
  'delivery_whatsapp_sent',
  'delivery_dismissed',
  'delivered_with_outstanding_balance',
  'paid_off_system', // انسلم واندفع برا السيستم (20261213130359)
  // شريط مراحل الطلب: أوقات رسائل البروفا وجاهز للاستلام (migration 20261208091025)
  'first_proof_customer_notified_at',
  'second_proof_customer_notified_at',
  'ready_whatsapp_sent_at',
  'has_alterations',   // migration 34
  'alteration_count',  // migration 34
  'second_proof_alteration_count', // migration 86
  'design_thumbnail',           // عمود مستقل (migration 32)
  'design_links',               // عمود مستقل (migration 36)
  'notes',
  'admin_notes',
  'images',
  'branch',
  'cost_center',
  'discount_amount',
  'tax_amount',
  'created_at',
  'updated_at',
  'admin_confirmed',
  'worker_completed_at',
  'admin_completed_at',   // migration 37
  // تسعير وتقييم العمال (migration 43)
  'worker_price',
  'worker_bonus',
  'worker_rating',
  'worker_notes',
  // إظهار التقييم للعامل (migration 44)
  'worker_rating_visible',
  // الربط مع الأستاذ للمحاسبة (migration 64)
  'alostaz_billing_version',
  'alostaz_deposit_invoice_id',
  'alostaz_deposit_invoice_code',
  'alostaz_deposit_invoice_amount',
  'alostaz_deposit_sync_status',
  'alostaz_measurement_invoice_id',
  'alostaz_measurement_invoice_code',
  'alostaz_measurement_invoice_amount',
  'alostaz_measurement_sync_status',
  'alostaz_invoice_id',
  'alostaz_invoice_code',
  'alostaz_sync_status'
].join(',')

/** أعمدة حساب جودة العمال فقط (getQualityOrders). */
const WORKER_QUALITY_ORDER_COLUMNS = [
  'id',
  'order_number',
  'client_name',
  'status',
  'worker_id',
  'cutter_id',
  'cut_at',
  'worker_completed_at',
  'admin_completed_at',
  'delivery_date',
  'worker_rating',
].join(',')

export interface WorkerQualityOrder {
  id: string
  order_number: string | null
  client_name: string | null
  status: string
  worker_id: string | null
  cutter_id: string | null
  cut_at: string | null
  worker_completed_at: string | null
  admin_completed_at: string | null
  delivery_date: string | null
  worker_rating: number | null
}

/** أعمدة تقرير التعديلات في صفحة التقارير (getAlterationReportOrders): أعمدة الجودة + ما يلزم للتحليل. */
const ALTERATION_REPORT_ORDER_COLUMNS = [
  WORKER_QUALITY_ORDER_COLUMNS,
  'created_at',
  'measurement_source',
  'has_second_proof',
  'order_received_date',
  'due_date',
  'proof_delivery_date',
].join(',')

export interface AlterationReportOrder extends WorkerQualityOrder {
  created_at: string | null
  measurement_source: string | null
  has_second_proof: boolean | null
  order_received_date: string | null
  due_date: string | null
  proof_delivery_date: string | null
}

/**
 * Default page size for paginated queries
 */
const DEFAULT_PAGE_SIZE = 50

// ============================================================================
// أنواع البيانات (Types)
// ============================================================================

export interface Order {
  id: string
  /** وقت نقل الطلب لسلة المحذوفات؛ null = طلب ظاهر (migration 20261207091350) */
  deleted_at?: string | null
  deleted_by?: string | null
  deleted_by_name?: string | null
  order_number: string
  user_id?: string | null
  worker_id?: string | null
  cutter_id?: string | null
  cutter_name?: string | null
  cut_at?: string | null
  client_name: string
  client_phone: string
  client_email?: string | null
  description: string
  fabric?: string | null
  measurements: Record<string, any>
  // أعمدة مستقلة (migration 29) - قيم boolean حقيقية من DB
  fabric_type?: string | null
  has_measurements: boolean
  measurement_source?: 'yasmin_alsham' | 'external' | null
  measurement_payment_method?: 'cash' | 'card' | null
  measurement_taken_by?: string | null // من أخذ المقاس (migration 20261119150000)
  is_printed: boolean
  whatsapp_sent: boolean
  needs_review: boolean
  is_pre_booking: boolean
  is_urgent: boolean    // migration 39
  is_flagged: boolean   // migration 40
  // بروفا ثانية (migration 23)
  has_second_proof: boolean
  // أعمال الشك — مستقلة تماماً عن status (migration 20260908130000)
  has_shak_work?: boolean
  taken_by?: string | null // من أخذ الطلب (migration 20261119130000)
  shak_completed?: boolean
  shak_completed_at?: string | null
  shak_worker_id?: string | null
  shak_worker_name?: string | null
  first_proof_review_status?: 'pending' | 'passed' | 'failed'
  first_proof_reviewed_at?: string | null
  second_proof_review_status?: 'pending' | 'passed' | 'failed'
  second_proof_reviewed_at?: string | null
  final_review_status?: 'pending' | 'passed' | 'failed'
  final_reviewed_at?: string | null
  // اختبار تعديلات ما بعد التسليم (migration 20260906120000)
  post_delivery_review_status?: 'pending' | 'passed' | 'failed'
  post_delivery_reviewed_at?: string | null
  // إشعارات البروفا الثانية (migration 54)
  second_proof_completed?: boolean
  second_proof_completed_at?: string | null
  second_proof_whatsapp_sent?: boolean
  second_proof_dismissed?: boolean
  // إشعارات اكتمال الطلب (migration 68)
  completion_notified?: boolean
  completion_notified_at?: string | null
  completion_dismissed?: boolean
  // إشعارات تسليم الطلب (migration 71)
  delivery_notified?: boolean
  delivery_notified_at?: string | null
  delivery_whatsapp_sent?: boolean
  delivery_dismissed?: boolean
  delivered_with_outstanding_balance?: boolean
  /** انسلم واندفع كامل برا السيستم: الباقي صفر بدون دخل إضافي (20261213130359) */
  paid_off_system?: boolean
  // شريط مراحل الطلب (migration 20261208091025)
  first_proof_customer_notified_at?: string | null
  first_proof_customer_appointment?: string | null
  second_proof_customer_notified_at?: string | null
  second_proof_customer_appointment?: string | null
  second_proof_marked_late?: boolean
  ready_whatsapp_sent_at?: string | null
  // تتبع التعديلات (migration 34)
  has_alterations: boolean
  alteration_count: number
  second_proof_alteration_count: number
  last_alteration_at?: string | null
  // أعمدة JSONB مستقلة (migration 30) - بيانات التصميم
  image_annotations?: any[]
  image_drawings?: any[]
  design_comments?: any[]
  // عمود مستقل (migration 32)
  design_thumbnail?: string | null
  // أعمدة مستقلة (migration 33) - صور التصميم
  custom_design_image?: string | null
  ai_generated_images?: string[]
  // التصميم النهائي أمام/خلف من صورة الذكاء الاصطناعي (migration 20261128120000)
  final_design_comments?: any[]
  // عمود مستقل (migration 36) - روابط التصميم
  design_links?: string | null
  price: number
  paid_amount: number
  remaining_amount: number
  payment_status: 'unpaid' | 'partial' | 'paid'
  payment_method?: 'cash' | 'card' | 'bank_transfer' | 'check'
  pre_delivery_cash_amount?: number | null
  pre_delivery_network_amount?: number | null
  // فصل طريقة الدفع بين العربون والمتبقي (migration 67)
  remaining_payment_method?: 'cash' | 'card' | 'bank_transfer' | 'check' | 'split' | null
  remaining_cash_amount?: number | null
  remaining_network_amount?: number | null
  deposit_amount?: number | null
  // مصروفات الطلب + سجل تعديل السعر (migration 20260921120000)
  order_expenses?: OrderExpense[] | null
  price_adjustments?: OrderPriceAdjustment[] | null
  order_received_date?: string
  status: 'pending' | 'in_progress' | 'completed' | 'delivered' | 'cancelled'
  due_date: string
  customer_due_date?: string | null  // التاريخ الحقيقي للزبون (migration 49). null للطلبات القديمة → fallback إلى due_date
  proof_delivery_date?: string | null
  second_proof_date?: string | null  // موعد البروفا الثانية القابل للتعديل (migration 51). null → يُحسب كـ due_date - 1
  delivery_date?: string | null
  notes?: string | null
  admin_notes?: string | null
  images?: string[]
  voice_notes?: string[]
  completed_images?: string[]
  created_at: string
  updated_at: string
  admin_confirmed?: boolean
  worker_completed_at?: string | null
  admin_completed_at?: string | null
  // تسعير وتقييم العمال (migration 43)
  worker_price?: number | null
  worker_bonus?: number | null
  worker_rating?: number | null
  worker_notes?: string | null
  // إظهار التقييم للعامل (migration 44)
  worker_rating_visible?: boolean
  // الربط مع الأستاذ للمحاسبة (migration 64)
  alostaz_billing_version?: number
  alostaz_deposit_invoice_id?: number | null
  alostaz_deposit_invoice_code?: string | null
  alostaz_deposit_invoice_amount?: number | null
  alostaz_deposit_sync_status?: 'sending' | 'sent' | 'failed' | 'review_required' | null
  alostaz_measurement_invoice_id?: number | null
  alostaz_measurement_invoice_code?: string | null
  alostaz_measurement_invoice_amount?: number | null
  alostaz_measurement_sync_status?: 'sending' | 'sent' | 'failed' | 'review_required' | null
  alostaz_invoice_id?: number | null
  alostaz_invoice_code?: string | null
  alostaz_sync_status?: 'sending' | 'sent' | 'failed' | 'review_required' | null
  // ملخص التصميم الصوتي (migration 50)
  design_summary_notes?: Array<{
    id: string
    data: string
    timestamp: number
    duration?: number
    transcription?: string
    sourceTranscription?: string
    translatedText?: string
    translationLanguage?: string
  }>
}

export interface CreateOrderData {
  order_number?: string
  user_id?: string
  worker_id?: string
  cutter_id?: string
  client_name: string
  client_phone: string
  client_email?: string
  description: string
  fabric?: string
  measurements?: Record<string, any>
  // أعمدة مستقلة (migration 29)
  fabric_type?: string | null
  needs_review?: boolean
  is_pre_booking?: boolean
  is_urgent?: boolean   // migration 39
  is_flagged?: boolean  // migration 40
  has_second_proof?: boolean // migration 23
  has_shak_work?: boolean // migration 20260908130000
  taken_by?: string // من أخذ الطلب (migration 20261119130000)
  price: number
  paid_amount?: number
  payment_status?: 'unpaid' | 'partial' | 'paid'
  payment_method?: 'cash' | 'card' | 'bank_transfer' | 'check'
  /** الإصدار 2 يفعّل فاتورة عربون الشبكة وفاتورة شبكة المتبقي بصورة مستقلة. */
  alostaz_billing_version?: number
  pre_delivery_cash_amount?: number | null
  pre_delivery_network_amount?: number | null
  // فصل طريقة الدفع بين العربون والمتبقي (migration 67)
  remaining_payment_method?: 'cash' | 'card' | 'bank_transfer' | 'check' | 'split' | null
  remaining_cash_amount?: number | null
  remaining_network_amount?: number | null
  deposit_amount?: number | null
  // مصروفات الطلب + سجل تعديل السعر (migration 20260921120000)
  order_expenses?: OrderExpense[] | null
  price_adjustments?: OrderPriceAdjustment[] | null
  order_received_date?: string
  status?: 'pending' | 'in_progress' | 'completed' | 'delivered' | 'cancelled'
  due_date: string
  customer_due_date?: string  // التاريخ الحقيقي للزبون (migration 49)
  proof_delivery_date?: string
  second_proof_date?: string  // موعد البروفا الثانية القابل للتعديل (migration 51)
  delivery_date?: string
  notes?: string
  admin_notes?: string
  images?: string[]
  voice_notes?: string[]
  voice_transcriptions?: Array<{
    id: string
    data: string
    timestamp: number
    duration?: number
    transcription?: string
    translatedText?: string
    translationLanguage?: string
  }>
  image_annotations?: Array<{
    id: string
    x: number
    y: number
    boxX?: number
    boxY?: number
    audioData?: string
    transcription?: string
    duration?: number
    timestamp: number
  }>
  image_drawings?: Array<{
    id: string
    points: Array<{ x: number; y: number }>
    color: string
    strokeWidth: number
    brushType?: string
    isEraser?: boolean
    timestamp: number
  }>
  custom_design_image?: string // base64 أو URL صورة التصميم المخصصة (عمود مستقل - migration 33)
  ai_generated_images?: string[] // مصفوفة URLs لصور AI (عمود مستقل - migration 33)
  final_design_comments?: any[] // التصميم النهائي أمام/خلف (migration 20261128120000)
  design_thumbnail?: string    // صورة مصغرة للعمود المستقل (migration 32)
  design_links?: string        // روابط التصاميم المرجعية (عمود مستقل - migration 36)
  // التعليقات المتعددة على التصميم (البنية الجديدة)
  saved_design_comments?: Array<{
    id: string
    timestamp: number
    annotations: Array<{
      id: string
      x: number
      y: number
      boxX?: number
      boxY?: number
      audioData?: string
      transcription?: string
      hindiText?: string
      duration?: number
      timestamp: number
    }>
    drawings: Array<{
      id: string
      points: Array<{ x: number; y: number }>
      color: string
      strokeWidth: number
      brushType?: string
      isEraser?: boolean
      timestamp: number
    }>
    image: string | null
    title?: string
    view?: 'front' | 'back'
  }>
  // ملخص التصميم الصوتي (migration 50)
  design_summary_notes?: Array<{
    id: string
    data: string
    timestamp: number
    duration?: number
    transcription?: string
    sourceTranscription?: string
    translatedText?: string
    translationLanguage?: string
  }>
  // حقول محاسبية
  branch?: Branch
  cost_center?: CostCenter
  discount_amount?: number
  tax_amount?: number
  createAccountingEntry?: boolean // إنشاء قيد محاسبي تلقائياً
}

export interface UpdateOrderData {
  order_number?: string
  worker_id?: string | null
  cutter_id?: string | null
  client_name?: string
  client_phone?: string
  client_email?: string | null
  description?: string
  fabric?: string | null
  measurements?: Record<string, any>
  // أعمدة مستقلة (migration 29)
  has_measurements?: boolean
  measurement_source?: 'yasmin_alsham' | 'external' | null
  measurement_payment_method?: 'cash' | 'card' | null
  measurement_taken_by?: string | null // من أخذ المقاس (migration 20261119150000)
  is_printed?: boolean
  // تتبع التعديلات (migration 34)
  alteration_count?: number
  has_alterations?: boolean
  last_alteration_at?: string | null
  design_thumbnail?: string | null  // عمود مستقل (migration 32)
  custom_design_image?: string | null  // عمود مستقل (migration 33)
  ai_generated_images?: string[]       // عمود مستقل (migration 33)
  final_design_comments?: any[]        // التصميم النهائي أمام/خلف (migration 20261128120000)
  design_links?: string | null         // عمود مستقل (migration 36)
  whatsapp_sent?: boolean
  needs_review?: boolean
  is_pre_booking?: boolean
  is_flagged?: boolean  // migration 40
  has_second_proof?: boolean | null // migration 23
  has_shak_work?: boolean | null // migration 20260908130000
  shak_completed?: boolean
  // إشعارات البروفا الثانية (migration 54)
  second_proof_completed?: boolean
  second_proof_completed_at?: string | null
  second_proof_whatsapp_sent?: boolean
  second_proof_dismissed?: boolean
  // إشعارات اكتمال الطلب (migration 68)
  completion_notified?: boolean
  completion_notified_at?: string | null
  completion_dismissed?: boolean
  // إشعارات تسليم الطلب (migration 71)
  delivery_notified?: boolean
  delivery_notified_at?: string | null
  delivery_whatsapp_sent?: boolean
  delivery_dismissed?: boolean
  delivered_with_outstanding_balance?: boolean
  admin_confirmed?: boolean
  fabric_type?: string | null
  price?: number
  paid_amount?: number
  payment_status?: 'unpaid' | 'partial' | 'paid'
  payment_method?: 'cash' | 'card' | 'bank_transfer' | 'check'
  pre_delivery_cash_amount?: number | null
  pre_delivery_network_amount?: number | null
  // فصل طريقة الدفع بين العربون والمتبقي (migration 67)
  remaining_payment_method?: 'cash' | 'card' | 'bank_transfer' | 'check' | 'split' | null
  remaining_cash_amount?: number | null
  remaining_network_amount?: number | null
  deposit_amount?: number | null
  // مصروفات الطلب + سجل تعديل السعر (migration 20260921120000)
  order_expenses?: OrderExpense[] | null
  price_adjustments?: OrderPriceAdjustment[] | null
  order_received_date?: string
  status?: 'pending' | 'in_progress' | 'completed' | 'delivered' | 'cancelled'
  due_date?: string
  customer_due_date?: string | null  // التاريخ الحقيقي للزبون (migration 49)
  proof_delivery_date?: string | null
  second_proof_date?: string | null  // موعد البروفا الثانية القابل للتعديل (migration 51)
  delivery_date?: string | null
  notes?: string | null
  admin_notes?: string | null
  images?: string[]
  voice_notes?: string[]
  completed_images?: string[]
  worker_completed_at?: string | null
  // تسعير وتقييم العمال (migration 43)
  worker_price?: number | null
  worker_bonus?: number | null
  worker_rating?: number | null
  worker_notes?: string | null
  // إظهار التقييم للعامل (migration 44)
  worker_rating_visible?: boolean
  // التسجيلات الصوتية مع البيانات الكاملة (النصوص المحولة والترجمات)
  voice_transcriptions?: Array<{
    id: string
    data: string
    timestamp: number
    duration?: number
    transcription?: string
    translatedText?: string
    translationLanguage?: string
  }>
  // التعليقات على الصور
  image_annotations?: Array<{
    id: string
    x: number
    y: number
    boxX?: number
    boxY?: number
    audioData?: string
    transcription?: string
    duration?: number
    timestamp: number
  }>
  // الرسومات على الصور
  image_drawings?: Array<{
    id: string
    points: Array<{ x: number; y: number }>
    color: string
    strokeWidth: number
    brushType?: string
    isEraser?: boolean
    timestamp: number
  }>
  // صورة التصميم المخصصة (base64)
  custom_design_image?: string
  // التعليقات المتعددة المحفوظة على التصميم
  saved_design_comments?: Array<{
    id: string
    timestamp: number
    annotations: Array<{
      id: string
      x: number
      y: number
      boxX?: number
      boxY?: number
      audioData?: string
      transcription?: string
      hindiText?: string
      duration?: number
      timestamp: number
    }>
    drawings: Array<{
      id: string
      points: Array<{ x: number; y: number }>
      color: string
      strokeWidth: number
      brushType?: string
      isEraser?: boolean
      timestamp: number
    }>
    image: string | null
    title?: string
    view?: 'front' | 'back'
  }>
  // ملخص التصميم الصوتي (migration 50)
  design_summary_notes?: Array<{
    id: string
    data: string
    timestamp: number
    duration?: number
    transcription?: string
    sourceTranscription?: string
    translatedText?: string
    translationLanguage?: string
  }>
}

/**
 * تاريخ إنجاز الطلب الفعلي لأغراض الترتيب وتوزيع الطلبات على الأشهر.
 *
 * الطلب الذي يُسلَّم مباشرةً (تسليم صامت مع مبلغ متبقٍّ، أو تسليم من قائمة الطلبات
 * دون المرور بحالة «مكتمل») لا يحمل worker_completed_at، لذلك نرجع إلى تواريخ بديلة ثابتة.
 * نفس السلسلة المستخدمة في فلتر الشهر داخل getAll حتى يتطابق العرض مع الاستعلام.
 */
export function getEffectiveCompletionDate(
  order: Pick<Order, 'worker_completed_at' | 'admin_completed_at' | 'delivery_date'>
): string | null {
  return order.worker_completed_at || order.admin_completed_at || order.delivery_date || null
}

// ============================================================================
// خدمة الطلبات
// ============================================================================

export const orderService = {
  /**
   * إنشاء طلب جديد (Admin فقط)
   */
  async create(orderData: CreateOrderData): Promise<{ data: Order | null; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' }
    }

    try {
      // التحقق من صلاحية الجلسة قبل الإنشاء
      await ensureValidSession()

      if (isDev) console.log('📦 Creating order with', {
        image_annotations: orderData.image_annotations?.length || 0,
        image_drawings: orderData.image_drawings?.length || 0,
        voice_notes: orderData.voice_notes?.length || 0,
      })

      // التحقق من حجم صورة التصميم المخصصة (الحد الأقصى 10MB - متوافق مع واجهة المستخدم)
      if (orderData.custom_design_image) {
        const imageSizeKB = orderData.custom_design_image.length / 1024
        if (imageSizeKB > 10 * 1024) {
          return {
            data: null,
            error: `حجم صورة التصميم كبير جداً (${Math.round(imageSizeKB / 1024)}MB). الحد الأقصى المسموح به هو 10MB`
          }
        }
      }

      // تحضير البيانات للإدخال
      // measurements تحتوي فقط على: المقاسات الفعلية الرقمية + additional_notes
      // design_thumbnail نُقل لعمود مستقل (migration 32)
      // custom_design_image و ai_generated_images نُقلا لأعمدة مستقلة (migration 33)
      // بيانات التصميم (annotations/drawings/comments) تُكتب لأعمدة مستقلة (migration 30)
      const measurementsOnly = { ...(orderData.measurements || {}) }
      // إزالة الحقول المنقولة لأعمدة مستقلة (بيانات قديمة قد تكون داخل measurements)
      delete (measurementsOnly as any).design_thumbnail
      delete (measurementsOnly as any).custom_design_image
      delete (measurementsOnly as any).ai_generated_images

      const insertData: any = {
        user_id: orderData.user_id || null,
        worker_id: orderData.worker_id || null,
        cutter_id: orderData.cutter_id || null,
        client_name: orderData.client_name,
        client_phone: orderData.client_phone,
        client_email: orderData.client_email || null,
        description: orderData.description,
        fabric: orderData.fabric || null,
        measurements: measurementsOnly,
        // أعمدة JSONB مستقلة (migration 30)
        image_annotations: orderData.image_annotations || [],
        image_drawings: orderData.image_drawings || [],
        design_comments: orderData.saved_design_comments || [],
        // عمود مستقل (migration 32)
        design_thumbnail: orderData.design_thumbnail || null,
        // أعمدة مستقلة (migration 33) - صور التصميم
        custom_design_image: orderData.custom_design_image || null,
        ai_generated_images: orderData.ai_generated_images || [],
        // عمود مستقل (migration 36) - روابط التصميم
        design_links: orderData.design_links || null,
        // أعمدة مستقلة (migration 29)
        fabric_type: orderData.fabric_type || orderData.measurements?.fabric_type || null,
        needs_review: orderData.needs_review ?? orderData.measurements?.needs_review ?? false,
        is_pre_booking: orderData.is_pre_booking ?? orderData.measurements?.is_pre_booking ?? false,
        is_urgent: orderData.is_urgent ?? false,  // migration 39
        is_flagged: orderData.is_flagged ?? false, // migration 40
        has_second_proof: orderData.has_second_proof ?? false, // migration 23
        has_shak_work: orderData.has_shak_work ?? false, // migration 20260908130000
        price: orderData.price,
        paid_amount: orderData.paid_amount || 0,
        payment_status: orderData.payment_status || 'unpaid',
        payment_method: orderData.payment_method || 'cash',
        // الطلبات المنشأة بعد هذا التعديل فقط تدخل دورة الفوترة المرحلية.
        // القيمة الافتراضية في قاعدة البيانات 1 لحماية الطلبات القديمة والعملاء غير المحدّثين.
        alostaz_billing_version: orderData.alostaz_billing_version ?? 2,
        pre_delivery_cash_amount: orderData.pre_delivery_cash_amount ?? null,
        pre_delivery_network_amount: orderData.pre_delivery_network_amount ?? null,
        // فصل طريقة الدفع (migration 67): العربون = ما دُفع عند الإنشاء بطريقة payment_method
        remaining_payment_method: orderData.remaining_payment_method ?? null,
        remaining_cash_amount: orderData.remaining_cash_amount ?? null,
        remaining_network_amount: orderData.remaining_network_amount ?? null,
        deposit_amount: orderData.deposit_amount ?? orderData.paid_amount ?? 0,
        order_received_date: orderData.order_received_date || new Date().toISOString().split('T')[0],
        status: orderData.status || 'pending',
        due_date: orderData.due_date,
        customer_due_date: orderData.customer_due_date || null,  // migration 49
        proof_delivery_date: orderData.proof_delivery_date || null,
        second_proof_date: orderData.second_proof_date || null,  // migration 51
        delivery_date: orderData.delivery_date || null,
        notes: orderData.notes || null,
        admin_notes: orderData.admin_notes || null,
        images: orderData.images || [],
        voice_notes: orderData.voice_notes || [],
        voice_transcriptions: orderData.voice_transcriptions || [],
        design_summary_notes: orderData.design_summary_notes || [],  // migration 50
        branch: orderData.branch || 'tailoring',
        cost_center: orderData.cost_center || 'CC-001',
        discount_amount: orderData.discount_amount || 0,
        tax_amount: orderData.tax_amount || 0
      }

      // من أخذ الطلب (migration 20261119130000) — يُرسل فقط عند توفره حتى لا تتأثر
      // أماكن إنشاء الطلبات الأخرى
      if (orderData.taken_by && orderData.taken_by.trim() !== '') {
        insertData.taken_by = orderData.taken_by.trim().slice(0, 100)
      }

      // التصميم النهائي (migration 20261128120000) — يُرسل فقط عند وجوده حتى لا يتعطل
      // إنشاء الطلبات العادية إن نُشر الكود قبل تطبيق الهجرة
      if (orderData.final_design_comments && orderData.final_design_comments.length > 0) {
        insertData.final_design_comments = orderData.final_design_comments
      }

      // إضافة order_number فقط إذا تم توفيره (وإلا سيتم توليده تلقائياً بواسطة trigger)
      if (orderData.order_number && orderData.order_number.trim() !== '') {
        insertData.order_number = orderData.order_number.trim()
      }

      let { data, error } = await supabase
        .from('orders')
        .insert(insertData)
        .select()
        .single()

      // قبل تطبيق هجرة التصميم النهائي: لا نُفشل إنشاء الطلب بسببه، نحفظه بدونه.
      if (error && insertData.final_design_comments && /final_design_comments/.test(`${error.message} ${error.details ?? ''}`)) {
        console.warn('⚠️ final_design_comments column missing; saving the order without the final design')
        delete insertData.final_design_comments
        ;({ data, error } = await supabase.from('orders').insert(insertData).select().single())
      }

      if (error) {
        if (isDev) console.error('❌ Supabase error creating order:', error)

        // معالجة خطأ رقم الطلب المكرر
        if (error.code === '23505' || error.message?.includes('duplicate') || error.message?.includes('order_number') || error.message?.includes('unique')) {
          return { data: null, error: 'رقم الطلب موجود بالفعل. يرجى استخدام رقم آخر' }
        }

        // معالجة خطأ الحجم الكبير للبيانات
        if (error.message?.includes('too large') || error.message?.includes('size') || error.code === '54000') {
          return { data: null, error: 'حجم البيانات كبير جداً. يرجى تقليل حجم الصورة أو الرسومات' }
        }

        // معالجة خطأ الحقول المفقودة أو القيود
        if (error.code === '23502') {
          return { data: null, error: `حقل مطلوب مفقود: ${error.message}` }
        }

        // معالجة خطأ نوع البيانات
        if (error.code === '22P02') {
          return { data: null, error: `خطأ في نوع البيانات: ${error.message}` }
        }

        const errorMsg = error.message || error.details || error.hint || 'خطأ غير معروف'
        return { data: null, error: `حدث خطأ أثناء إنشاء الطلب: ${errorMsg}` }
      }

      if (isDev) console.log('✅ Order created successfully:', data.id)

      // رفع الصور إلى Storage وتحديث السجل بالـ URLs (بدلاً من base64)
      try {
        const imageUpdates = await uploadOrderImages(data.id, {
          measurements: insertData.measurements,
          design_thumbnail: insertData.design_thumbnail,
          custom_design_image: insertData.custom_design_image,
          ai_generated_images: insertData.ai_generated_images,
          images: insertData.images,
          // صور خلفية تعليقات التصميم (لكل عرض) — تُرفع وتُستبدل بروابط
          design_comments: insertData.design_comments,
        })
        if (imageUpdates) {
          const { error: updateError } = await supabase
            .from('orders')
            .update(imageUpdates)
            .eq('id', data.id)
          if (updateError) {
            console.error('⚠️ فشل تحديث URLs الصور بعد الإنشاء:', updateError.message)
          } else {
            if (isDev) console.log('✅ Images uploaded to Storage for order:', data.id)
            return { data: { ...data, ...imageUpdates }, error: null }
          }
        }
      } catch (uploadErr: any) {
        console.error('⚠️ uploadOrderImages exception (create):', uploadErr.message)
      }

      return { data, error: null }
    } catch (error: any) {
      console.error('❌ Exception in create order:', error?.message)

      if (error.code === '23505' || error.message?.includes('duplicate') || error.message?.includes('order_number') || error.message?.includes('unique')) {
        return { data: null, error: 'رقم الطلب موجود بالفعل. يرجى استخدام رقم آخر' }
      }

      const errorMessage = error?.message || error?.toString() || 'خطأ غير معروف'
      return { data: null, error: `حدث خطأ أثناء إنشاء الطلب: ${errorMessage}` }
    }
  },

  /**
   * الحصول على جميع الطلبات (مع فلاتر اختيارية وترقيم الصفحات)
   *
   * PERFORMANCE: Uses light column projection (ORDER_LIST_COLUMNS) to avoid
   * fetching heavy JSONB columns (measurements with base64 images).
   * Supports server-side pagination and status array filtering.
   */

  /**
   * Generates search variants for Arabic text to handle character equivalences:
   * أ/إ/آ ↔ ا  and  ة ↔ ه
   * Returns deduplicated array of all variants so ilike OR covers all forms.
   */
  _getArabicSearchVariants(term: string): string[] {
    // Normalize: unify all alef variants → ا, ta marbuta → ه
    const normalized = term.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه')
    // Reverse: if normalized has ه, also try ة (DB may store ة)
    const withTaMarbuta = normalized.replace(/ه/g, 'ة')
    // If normalized has word-initial ا, also try أ (DB may store أ)
    const withHamza = normalized.replace(/(^| )ا/g, '$1أ')
    const withBoth = withHamza.replace(/ه/g, 'ة')
    return [...new Set([term, normalized, withTaMarbuta, withHamza, withBoth])]
  },

  async getAll(filters?: {
    status?: string | string[]  // single status or array of statuses
    worker_id?: string
    cutter_id?: string
    cutOrdersOnly?: boolean
    cutMonth?: string // Riyadh calendar month, independent of order completion
    cutFrom?: string
    cutTo?: string
    hasShakWork?: boolean   // طلبات أعمال الشك وحدها
    shakCompleted?: boolean // تقسيم طلبات الشك إلى قيد التنفيذ / منتهية
    shakWorkerId?: string   // من أنهى الشك فعلياً
    user_id?: string
    payment_status?: string
    page?: number       // 0-indexed page number
    pageSize?: number   // items per page (default: DEFAULT_PAGE_SIZE)
    lightweight?: boolean // if false, fetch all columns (default: true)
    search?: string     // server-side search: client_name, client_phone, order_number
    noPagination?: boolean // if true, fetch all records without page limit
    dateFilter?: string  // 'YYYY-MM-DD' — filter by exact date
    dateFilterType?: 'received' | 'delivery' | 'proof'  // which date field to filter on
    monthFilter?: string  // 'YYYY-MM' — filter by worker_completed_at month
    unratedOnly?: boolean  // only orders with no worker_rating and no worker_price
    secondProofCompleted?: boolean  // إشعارات البروفا الثانية: العامل أبلغ بالجهوزية ولم يُخفِها المدير (migration 54)
    completionPending?: boolean  // إشعارات اكتمال الطلب: طلب اكتمل حديثاً ولم تُرسَل رسالة الجاهزية ولم يُخفِه المدير (migration 68)
    deliveryPending?: boolean  // إشعارات التسليم: طلب سُلِّم حديثاً ولم يُخفِه المدير (migration 71)
    orderBy?: string       // column to order by (default: 'created_at')
    orderAscending?: boolean  // sort direction (default: false = descending)
    trash?: boolean  // true = طلبات سلة المحذوفات فقط؛ غير ذلك تُستبعد المحذوفة دائماً
    /** صفحة العامل ومتابعة العمال: نُبقي الطلب الجاري المحذوف المسند لعامل ظاهراً أسبوعاً بعد حذفه */
    recentDeletedAssigned?: boolean
    /** طلبات محددة بالمعرّف (طلبات العامل المكتملة التي عاد عليها تعديل) */
    ids?: string[]
  }): Promise<{ data: Order[]; error: string | null; total?: number }> {
    if (!isSupabaseConfigured()) {
      return { data: [], error: 'Supabase is not configured.' }
    }

    try {
      if (isDev) console.log('📋 Fetching orders with filters:', filters)

      const useLightColumns = filters?.lightweight !== false
      const selectColumns = useLightColumns ? ORDER_LIST_COLUMNS : '*'

      // Use head:true count for total, combined with data query
      let query = supabase
        .from('orders')
        .select(selectColumns, { count: 'exact' })
        .order(filters?.orderBy || 'created_at', { ascending: filters?.orderAscending ?? false, nullsFirst: false })

      // سلة المحذوفات: الطلب المحذوف لا يظهر إلا في صفحة السلة
      if (filters?.trash) {
        query = query.not('deleted_at', 'is', null)
      } else if (filters?.recentDeletedAssigned) {
        const weekAgo = new Date(Date.now() - DELETED_ASSIGNED_VISIBLE_MS).toISOString()
        query = query.or(
          `deleted_at.is.null,and(deleted_at.gte.${weekAgo},worker_id.not.is.null,status.in.(pending,in_progress))`
        )
      } else {
        query = query.is('deleted_at', null)
      }

      // تطبيق الفلاتر
      if (filters?.status) {
        if (Array.isArray(filters.status)) {
          // Server-side status array filter — replaces client-side filtering
          query = query.in('status', filters.status)
        } else {
          query = query.eq('status', filters.status)
        }
      }
      if (filters?.worker_id) {
        query = query.eq('worker_id', filters.worker_id)
      }
      if (filters?.ids) {
        query = query.in('id', filters.ids.length ? filters.ids : ['00000000-0000-0000-0000-000000000000'])
      }
      if (filters?.cutter_id) query = query.eq('cutter_id', filters.cutter_id)
      if (filters?.orderBy === 'cut_at') query = query.order('id', { ascending: true })
      if (filters?.cutOrdersOnly) query = query.not('cutter_id', 'is', null)
      if (filters?.hasShakWork !== undefined) query = query.eq('has_shak_work', filters.hasShakWork)
      if (filters?.shakCompleted !== undefined) query = query.eq('shak_completed', filters.shakCompleted)
      if (filters?.shakWorkerId) query = query.eq('shak_worker_id', filters.shakWorkerId)
      if (filters?.cutFrom) query = query.gte('cut_at', filters.cutFrom)
      if (filters?.cutTo) query = query.lt('cut_at', filters.cutTo)
      if (filters?.cutMonth) {
        const [year, month] = filters.cutMonth.split('-').map(Number)
        const nextMonth = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`
        query = query.gte('cut_at', `${filters.cutMonth}-01T00:00:00+03:00`)
          .lt('cut_at', `${nextMonth}-01T00:00:00+03:00`)
      }
      if (filters?.user_id) {
        query = query.eq('user_id', filters.user_id)
      }
      if (filters?.payment_status) {
        query = query.eq('payment_status', filters.payment_status)
      }

      // Server-side search: client_name, client_phone, order_number, fabric
      // Arabic-aware: generates variants for أ/ا and ة/ه equivalences
      if (filters?.search?.trim()) {
        const safeTerm = filters.search.trim()
        const words = safeTerm.split(/\s+/).filter(Boolean)
        const buildWordConditions = (word: string): string => {
          const nameVariants = orderService._getArabicSearchVariants(word)
          const nameConditions = nameVariants.map(v => `client_name.ilike.%${v}%`)
          return [
            ...nameConditions,
            `client_phone.ilike.%${word}%`,
            `order_number.ilike.%${word}%`,
            `fabric.ilike.%${word}%`,
          ].join(',')
        }
        if (words.length <= 1) {
          query = query.or(buildWordConditions(safeTerm))
        } else {
          // Multi-word: every word must appear in at least one searchable field (AND between words)
          for (const word of words) {
            query = query.or(buildWordConditions(word))
          }
        }
      }

      // Server-side date filter
      if (filters?.dateFilter) {
        const dateStart = filters.dateFilter  // 'YYYY-MM-DD'
        const nextDay = new Date(dateStart)
        nextDay.setDate(nextDay.getDate() + 1)
        const dateEnd = nextDay.toISOString().split('T')[0]
        const dateField =
          filters.dateFilterType === 'received' ? 'order_received_date'
          : filters.dateFilterType === 'proof' ? 'proof_delivery_date'
          : 'due_date'
        query = query.gte(dateField, dateStart).lt(dateField, dateEnd)
      }

      // Month filter on worker_completed_at — مع سلسلة تواريخ بديلة.
      // الطلب الذي يُسلَّم مباشرةً من دون المرور بحالة «مكتمل» (مثل التسليم
      // الصامت مع مبلغ متبقٍّ) لا يحمل worker_completed_at، فكان يسقط نهائياً من
      // متابعة العمال رغم ظهوره في صفحة العامل. لذلك نعتمد نفس سلسلة صفحة العامل:
      //   worker_completed_at ← admin_completed_at ← delivery_date
      // (تواريخ ثابتة لا تتغيّر مع أي تعديل لاحق، بعكس updated_at)
      if (filters?.monthFilter) {
        const [year, month] = filters.monthFilter.split('-').map(Number)
        const startDate = `${filters.monthFilter}-01`
        // first day of next month — built as a string directly to avoid timezone
        // conversion. Using new Date(...).toISOString() shifts the boundary back a
        // day in timezones ahead of UTC, dropping orders completed on the last day.
        const nextYear = month === 12 ? year + 1 : year
        const nextMonth = month === 12 ? 1 : month + 1
        const endDate = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`
        query = query.or([
          `and(worker_completed_at.gte.${startDate},worker_completed_at.lt.${endDate})`,
          `and(worker_completed_at.is.null,admin_completed_at.gte.${startDate},admin_completed_at.lt.${endDate})`,
          `and(worker_completed_at.is.null,admin_completed_at.is.null,delivery_date.gte.${startDate},delivery_date.lt.${endDate})`,
        ].join(','))
      }

      // إشعارات البروفا الثانية: الطلبات التي أبلغ العامل بجهوزية بروفتها الثانية ولم يُخفِها المدير
      if (filters?.secondProofCompleted) {
        query = query
          .eq('second_proof_completed', true)
          .or('second_proof_dismissed.is.null,second_proof_dismissed.eq.false')
      }

      // إشعارات اكتمال الطلب: طلب اكتمل حديثاً (completion_notified) ولم تُرسَل رسالة الجاهزية
      // (admin_confirmed = false → الإخفاء التلقائي عند إرسال واتساب) ولم يُخفِه المدير يدوياً.
      if (filters?.completionPending) {
        query = query
          .eq('status', 'completed')
          .eq('completion_notified', true)
          .or('admin_confirmed.is.null,admin_confirmed.eq.false')
          .or('completion_dismissed.is.null,completion_dismissed.eq.false')
      }

      // إشعارات تسليم الطلب: طلب انتقل حديثاً إلى "تم التسليم" ولم يُخفِه المدير.
      // يبقى الإشعار ظاهراً بعد فتح رسالة واتساب حتى يُغلقه المدير بزر العين.
      if (filters?.deliveryPending) {
        query = query
          .eq('status', 'delivered')
          .eq('delivery_notified', true)
          .or('delivery_dismissed.is.null,delivery_dismissed.eq.false')
      }

      // Unrated filter: no worker_rating (null or 0) AND no worker_price (null or 0)
      if (filters?.unratedOnly) {
        query = query
          .or('worker_rating.is.null,worker_rating.eq.0')
          .or('worker_price.is.null,worker_price.eq.0')
      }

      // Pagination (skip if noPagination is true)
      if (!filters?.noPagination) {
        const pageSize = filters?.pageSize || DEFAULT_PAGE_SIZE
        const page = filters?.page || 0
        const from = page * pageSize
        const to = from + pageSize - 1
        query = query.range(from, to)
      }

      const { data, error, count } = await query

      if (error) {
        console.error('❌ Supabase error fetching orders:', error.message)
        throw error
      }

      if (isDev) console.log(`✅ Fetched ${data?.length || 0} orders (total: ${count})`)
      return { data: (data || []) as unknown as Order[], error: null, total: count ?? undefined }
    } catch (error: any) {
      console.error('❌ Error in getAll orders:', error.message)
      return { data: [], error: error.message || error.hint || 'خطأ في جلب الطلبات' }
    }
  },

  /**
   * طلبات فترة بأعمدة قليلة لحساب جودة العمال (متابعة العمال ← التعديلات).
   * - completed: المكتملة/المسلّمة حسب شهر الإنجاز الفعلي، بنفس سلسلة monthFilter في getAll
   *   (worker_completed_at ← admin_completed_at ← delivery_date) حتى تطابق عدّاد «مكتملة».
   * - cut: الطلبات المقصوصة حسب شهر القص بتوقيت الرياض، بنفس فلتر cutMonth.
   * الأشهر شاملة (fromMonth..toMonth). تتجاوز حد الـ1000 صف بالجلب على دفعات.
   */
  async getQualityOrders(options: {
    kind: 'completed' | 'cut'
    fromMonth: string
    toMonth: string
  }): Promise<{ data: WorkerQualityOrder[]; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: [], error: 'Supabase is not configured.' }
    }

    const nextMonthKey = (key: string) => {
      const [year, month] = key.split('-').map(Number)
      return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`
    }
    const startKey = options.fromMonth
    const endKey = nextMonthKey(options.toMonth)
    const BATCH = 1000
    const rows: WorkerQualityOrder[] = []

    try {
      for (let from = 0; ; from += BATCH) {
        let query = supabase
          .from('orders')
          .select(WORKER_QUALITY_ORDER_COLUMNS)
          .order('id', { ascending: true })
          .range(from, from + BATCH - 1)

        if (options.kind === 'completed') {
          const startDate = `${startKey}-01`
          const endDate = `${endKey}-01`
          query = query
            .in('status', ['completed', 'delivered'])
            .or([
              `and(worker_completed_at.gte.${startDate},worker_completed_at.lt.${endDate})`,
              `and(worker_completed_at.is.null,admin_completed_at.gte.${startDate},admin_completed_at.lt.${endDate})`,
              `and(worker_completed_at.is.null,admin_completed_at.is.null,delivery_date.gte.${startDate},delivery_date.lt.${endDate})`,
            ].join(','))
        } else {
          query = query
            .not('cutter_id', 'is', null)
            .neq('status', 'cancelled')
            .gte('cut_at', `${startKey}-01T00:00:00+03:00`)
            .lt('cut_at', `${endKey}-01T00:00:00+03:00`)
        }

        const { data, error } = await query
        if (error) throw error
        const batch = (data || []) as unknown as WorkerQualityOrder[]
        rows.push(...batch)
        if (batch.length < BATCH) break
      }
      return { data: rows, error: null }
    } catch (error: any) {
      console.error('❌ Error in getQualityOrders:', error?.message)
      return { data: [], error: error?.message || 'خطأ في جلب الطلبات' }
    }
  },

  /**
   * كل طلبات عامل واحد منذ البداية بأعمدة الجودة الخفيفة (قسم «إحصائياتي» في لوحة العامل نفسه).
   * العامل يقرأ طلباته فقط بسياسة RLS «Workers can view assigned orders».
   * - tailor: المكتملة/المسلّمة المسندة إليه (worker_id) — نفس شرط getQualityOrders.
   * - cutter: ما قصّه (cutter_id) ولم يُلغَ — نفس شرط getQualityOrders.
   * الشهر يُحسب في المتصفح بنفس دوال worker-alteration-stats حتى تطابق الأرقام بقية الشاشات.
   */
  async getWorkerHistoryOrders(options: {
    workerId: string
    role: 'tailor' | 'cutter'
  }): Promise<{ data: WorkerQualityOrder[]; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: [], error: 'Supabase is not configured.' }
    }
    if (!options.workerId) return { data: [], error: null }

    const BATCH = 1000
    const rows: WorkerQualityOrder[] = []
    try {
      for (let from = 0; ; from += BATCH) {
        let query = supabase
          .from('orders')
          .select(WORKER_QUALITY_ORDER_COLUMNS)
          .order('id', { ascending: true })
          .range(from, from + BATCH - 1)

        query = options.role === 'tailor'
          ? query.eq('worker_id', options.workerId).in('status', ['completed', 'delivered'])
          : query.eq('cutter_id', options.workerId).not('cut_at', 'is', null).neq('status', 'cancelled')

        const { data, error } = await query
        if (error) throw error
        const batch = (data || []) as unknown as WorkerQualityOrder[]
        rows.push(...batch)
        if (batch.length < BATCH) break
      }
      return { data: rows, error: null }
    } catch (error: any) {
      console.error('❌ Error in getWorkerHistoryOrders:', error?.message)
      return { data: [], error: error?.message || 'خطأ في جلب الطلبات' }
    }
  },

  /**
   * طلبات تقرير التعديلات (للمدير): إما الطلبات المنجزة بين تاريخين بنفس سلسلة تاريخ الإنجاز
   * في getQualityOrders (worker_completed_at ← admin_completed_at ← delivery_date)، أو طلبات بعينها (ids).
   * أعمدة خفيفة فقط، وتتجاوز حد 1000 صف.
   */
  async getAlterationReportOrders(options: {
    completedFrom?: string
    completedTo?: string
    ids?: string[]
  }): Promise<{ data: AlterationReportOrder[]; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: [], error: 'Supabase is not configured.' }
    }
    const BATCH = 1000
    const rows: AlterationReportOrder[] = []
    try {
      if (options.ids) {
        const ids = [...new Set(options.ids.filter(Boolean))]
        for (let index = 0; index < ids.length; index += 100) {
          const { data, error } = await supabase
            .from('orders')
            .select(ALTERATION_REPORT_ORDER_COLUMNS)
            .in('id', ids.slice(index, index + 100))
          if (error) throw error
          rows.push(...((data || []) as unknown as AlterationReportOrder[]))
        }
        return { data: rows, error: null }
      }

      const start = options.completedFrom
      const end = options.completedTo
      if (!start || !end) return { data: [], error: null }
      for (let from = 0; ; from += BATCH) {
        const { data, error } = await supabase
          .from('orders')
          .select(ALTERATION_REPORT_ORDER_COLUMNS)
          .in('status', ['completed', 'delivered'])
          .or([
            `and(worker_completed_at.gte.${start},worker_completed_at.lte.${end})`,
            `and(worker_completed_at.is.null,admin_completed_at.gte.${start},admin_completed_at.lte.${end})`,
            `and(worker_completed_at.is.null,admin_completed_at.is.null,delivery_date.gte.${start},delivery_date.lte.${end})`,
          ].join(','))
          .order('id', { ascending: true })
          .range(from, from + BATCH - 1)
        if (error) throw error
        const batch = (data || []) as unknown as AlterationReportOrder[]
        rows.push(...batch)
        if (batch.length < BATCH) break
      }
      return { data: rows, error: null }
    } catch (error: any) {
      console.error('❌ Error in getAlterationReportOrders:', error?.message)
      return { data: [], error: error?.message || 'خطأ في جلب الطلبات' }
    }
  },

  /**
   * يجلب صور العمل المكتمل فقط للبطاقات الظاهرة، دون تحميل تفاصيل الطلب الثقيلة.
   */
  async getCompletedImageThumbnails(orderIds: string[]): Promise<{
    data: Record<string, string>
    error: string | null
  }> {
    if (!isSupabaseConfigured() || orderIds.length === 0) {
      return { data: {}, error: null }
    }

    try {
      const uniqueIds = [...new Set(orderIds)]
      const batchSize = 100
      const batches = Array.from(
        { length: Math.ceil(uniqueIds.length / batchSize) },
        (_, index) => uniqueIds.slice(index * batchSize, (index + 1) * batchSize),
      )
      const results = await Promise.all(batches.map((ids) => (
        supabase
          .from('orders')
          .select('id, completed_images')
          .in('id', ids)
      )))
      const firstError = results.find((result) => result.error)?.error
      if (firstError) throw firstError

      const thumbnails: Record<string, string> = {}
      for (const result of results) {
        for (const row of result.data || []) {
          const images = Array.isArray(row.completed_images) ? row.completed_images : []
          const image = images.find((value) => (
            typeof value === 'string' && value.trim() !== '' && !isVideoFile(value)
          ))
          if (image) thumbnails[row.id] = image
        }
      }

      return { data: thumbnails, error: null }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'تعذر تحميل صور العمل المكتمل'
      console.error('Error loading completed work thumbnails:', message)
      return { data: {}, error: message }
    }
  },

  /**
   * القائمة الخفيفة الخاصة بأداة التسليم الصامت المؤقتة.
   * لا تجلب سوى ما تحتاجه واجهة الاختيار: المعرّف والاسم وموعد التسليم.
   */
  async getCompletedOrdersForBulkSilentDelivery(): Promise<{
    data: Array<{ id: string; client_name: string; taken_by: string | null; due_date: string }>
    error: string | null
  }> {
    if (!isSupabaseConfigured()) {
      return { data: [], error: 'Supabase is not configured.' }
    }

    try {
      const { data, error } = await supabase
        .from('orders')
        .select('id, client_name, taken_by, due_date')
        .eq('status', 'completed')
        .order('due_date', { ascending: true, nullsFirst: false })

      if (error) throw error
      return { data: data || [], error: null }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'خطأ في تحميل الطلبات المكتملة'
      console.error('❌ Error loading completed orders for bulk silent delivery:', message)
      return { data: [], error: message }
    }
  },

  /**
   * تسليم صامت للطلبات المكتملة المحددة فقط.
   * لا يلمس أي حقل دفع ولا يفعّل إشعارات التسليم؛ ومن ثم لا يفتح مسارات
   * واتساب أو الطباعة أو إرسال الفواتير للمحاسبة.
   */
  async bulkSilentDeliverSelected(orderIds: string[]): Promise<{
    count: number
    updatedIds: string[]
    error: string | null
  }> {
    if (!isSupabaseConfigured()) {
      return { count: 0, updatedIds: [], error: 'Supabase is not configured.' }
    }

    const uniqueOrderIds = [...new Set(orderIds.filter(Boolean))]
    if (uniqueOrderIds.length === 0) {
      return { count: 0, updatedIds: [], error: 'لم يتم تحديد أي طلب' }
    }

    try {
      const deliveryDate = new Date().toISOString()

      const { data, error } = await supabase
        .from('orders')
        .update({
          status: 'delivered',
          delivery_date: deliveryDate,
          delivery_notified: false,
          delivery_notified_at: null,
          delivery_whatsapp_sent: false,
          delivery_dismissed: true,
          delivered_with_outstanding_balance: true,
        })
        .eq('status', 'completed')
        .in('id', uniqueOrderIds)
        .select('id')

      if (error) throw error

      const updatedIds = (data || []).map((order) => order.id)
      return { count: updatedIds.length, updatedIds, error: null }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'خطأ في التسليم الصامت للطلبات المحددة'
      console.error('❌ Error in bulkSilentDeliverSelected:', message)
      return {
        count: 0,
        updatedIds: [],
        error: message,
      }
    }
  },

  /**
   * الحصول على طلب واحد بواسطة ID
   */
  async getById(id: string): Promise<{ data: Order | null; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' }
    }

    try {
      if (isDev) console.log('🔍 Fetching order by ID:', id)

      // Detail view: use select('*') to get full order including measurements/annotations
      const { data, error } = await supabase
        .from('orders')
        .select('*')
        .eq('id', id)
        .single()

      if (error) {
        if (isDev) console.error('❌ Supabase error fetching order:', error.message)
        throw error
      }

      if (isDev) console.log('✅ Order fetched successfully')
      return { data, error: null }
    } catch (error: any) {
      console.error('❌ Error in getById order:', error.message)
      return { data: null, error: error.message || error.hint || 'خطأ في جلب الطلب' }
    }
  },

  /**
   * الحصول على طلب بواسطة رقم الطلب
   */
  async getByOrderNumber(orderNumber: string): Promise<{ data: Order | null; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' }
    }

    try {
      if (isDev) console.log('🔍 Fetching order by number:', orderNumber)

      const { data, error } = await supabase
        .from('orders')
        .select('*')
        .eq('order_number', orderNumber)
        .is('deleted_at', null)
        .maybeSingle()

      if (error) {
        if (isDev) console.error('❌ Supabase error fetching order:', error.message)
        throw error
      }

      if (isDev) console.log('✅ Order fetched successfully')
      return { data, error: null }
    } catch (error: any) {
      console.error('❌ Error in getByOrderNumber:', error.message)
      return { data: null, error: error.message || error.hint || 'خطأ في جلب الطلب' }
    }
  },

  /**
   * الحصول على طلبات العميل بواسطة رقم الهاتف
   */
  async getByPhone(phoneNumber: string): Promise<{ data: Order[]; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: [], error: 'Supabase is not configured.' }
    }

    try {
      if (isDev) console.log('📞 Fetching orders for phone:', phoneNumber)

      // Phone lookup uses lightweight columns since it's typically for listing
      const { data, error } = await supabase
        .from('orders')
        .select(ORDER_LIST_COLUMNS)
        .eq('client_phone', phoneNumber)
        .is('deleted_at', null)
        .order('created_at', { ascending: false })

      if (error) {
        if (isDev) console.error('❌ Supabase error fetching orders by phone:', error.message)
        throw error
      }

      if (isDev) console.log(`✅ Fetched ${data?.length || 0} orders for phone`)
      return { data: (data || []) as unknown as Order[], error: null }
    } catch (error: any) {
      console.error('❌ Error in getByPhone:', error.message)
      return { data: [], error: error.message || error.hint || 'خطأ في جلب الطلبات' }
    }
  },

  /**
   * تحديث طلب
   */
  async update(id: string, updates: UpdateOrderData): Promise<{ data: Order | null; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' }
    }

    try {
      // التحقق من صلاحية الجلسة قبل التحديث
      await ensureValidSession()

      if (isDev) console.log('🔄 Updating order:', id)

      // رفع أي صور base64 في التحديث إلى Storage قبل الحفظ
      try {
        const imageUpdates = await uploadOrderImages(id, {
          measurements: (updates as any).measurements,
          design_thumbnail: (updates as any).design_thumbnail,
          custom_design_image: (updates as any).custom_design_image,
          ai_generated_images: (updates as any).ai_generated_images,
          images: (updates as any).images,
          completed_images: (updates as any).completed_images,
          // صور خلفية تعليقات التصميم (لكل عرض) — عمود design_comments
          design_comments: (updates as any).design_comments,
        })
        if (imageUpdates) {
          if (imageUpdates.measurements) (updates as any).measurements = imageUpdates.measurements
          if (imageUpdates.design_thumbnail) (updates as any).design_thumbnail = imageUpdates.design_thumbnail
          if (imageUpdates.custom_design_image !== undefined) (updates as any).custom_design_image = imageUpdates.custom_design_image
          if (imageUpdates.ai_generated_images) (updates as any).ai_generated_images = imageUpdates.ai_generated_images
          if (imageUpdates.images) (updates as any).images = imageUpdates.images
          if (imageUpdates.completed_images) (updates as any).completed_images = imageUpdates.completed_images
          if (imageUpdates.design_comments) (updates as any).design_comments = imageUpdates.design_comments
          if (isDev) console.log('✅ Images uploaded to Storage before update:', id)
        }
      } catch (uploadErr: any) {
        console.error('⚠️ uploadOrderImages exception (update):', uploadErr.message)
      }

      // إذا غيّر المدير الحالة إلى completed أو delivered → سجّل وقت الإنهاء
      const finalUpdates: any = { ...updates }
      const nowIso = new Date().toISOString()

      // العلامة تخص آخر انتقال إلى التسليم فقط. أي إعادة فتح للطلب تزيلها،
      // والتسليم العادي يضبطها إلى false ما لم يكن المسار الصامت صريحاً.
      if (
        updates.status &&
        updates.status !== 'delivered' &&
        finalUpdates.delivered_with_outstanding_balance === undefined
      ) {
        finalUpdates.delivered_with_outstanding_balance = false
      }
      // عند الانتقال إلى "مكتمل" أو "تم التسليم" نقرأ الحالة الحالية مرة واحدة حتى لا
      // نعيد إظهار إشعار سبق إرساله أو إخفاؤه عند تعديل الطلب لاحقاً دون تغيير حالته.
      let existingStatus: string | null = null
      let existingWorkerCompletedAt: string | null = null
      let existingAdminCompletedAt: string | null = null
      if (updates.status === 'completed' || updates.status === 'delivered') {
        try {
          const { data: existing } = await supabase
            .from('orders')
            .select('status, worker_completed_at, admin_completed_at')
            .eq('id', id)
            .single()
          existingStatus = existing?.status ?? null
          existingWorkerCompletedAt = existing?.worker_completed_at ?? null
          existingAdminCompletedAt = existing?.admin_completed_at ?? null
        } catch {
          // في حال فشل الجلب نكمل بأمان (نضبط التوقيت كاحتياط)
        }
      }

      // وقت اعتماد المدير: يُسجَّل أول مرة فقط. قبل 13 ديسمبر 2026 كان التسليم يكتب فوقه بيوم
      // التسليم، فيبدو الفستان كأنه جهز يوم استلمته الزبونة (تأخير وهمي).
      if (
        (updates.status === 'completed' || updates.status === 'delivered') &&
        !finalUpdates.admin_completed_at &&
        !existingAdminCompletedAt
      ) {
        finalUpdates.admin_completed_at = nowIso
      }

      // عند تحويل حالة الطلب إلى "مكتمل": نضبط توقيت الإنهاء في worker_completed_at كأن
      // العامل هو من أنهى الطلب، ونُفعّل إشعار الاكتمال — مرة واحدة عند الانتقال الفعلي فقط.
      if (updates.status === 'completed') {
        // توقيت الإنهاء، ما لم يُمرَّر صراحةً أو يوجد مسبقاً
        if (!finalUpdates.worker_completed_at && !existingWorkerCompletedAt) {
          finalUpdates.worker_completed_at = nowIso
        }

        // إشعار الاكتمال (migration 68): يُفعَّل فقط عند الانتقال الفعلي إلى "مكتمل"
        // (وليس عند تعديل طلب مكتمل مسبقاً) حتى لا نُعيد إظهار إشعار سبق إخفاؤه/إرساله.
        if (existingStatus !== 'completed') {
          if (finalUpdates.completion_notified === undefined) finalUpdates.completion_notified = true
          if (finalUpdates.completion_notified_at === undefined) finalUpdates.completion_notified_at = nowIso
          // إعادة ضبط الإخفاء عند اكتمال جديد (مثلاً بعد إرجاع الطلب لحالة سابقة ثم إكماله مجدداً)
          if (finalUpdates.completion_dismissed === undefined) finalUpdates.completion_dismissed = false
        }
      }

      // إشعار التسليم (migration 71): يُفعَّل فقط عند الانتقال الفعلي إلى "تم التسليم".
      if (updates.status === 'delivered' && existingStatus !== 'delivered') {
        const isSilentOutstandingDelivery = finalUpdates.delivered_with_outstanding_balance === true

        if (isSilentOutstandingDelivery) {
          // لا يظهر في مركز إشعارات التسليم ولا يفتح أي مسار واتساب لاحقاً.
          finalUpdates.delivery_notified = false
          finalUpdates.delivery_notified_at = null
          finalUpdates.delivery_whatsapp_sent = false
          finalUpdates.delivery_dismissed = true
        } else {
          if (finalUpdates.delivered_with_outstanding_balance === undefined) {
            finalUpdates.delivered_with_outstanding_balance = false
          }
          if (finalUpdates.delivery_notified === undefined) finalUpdates.delivery_notified = true
          if (finalUpdates.delivery_notified_at === undefined) finalUpdates.delivery_notified_at = nowIso
          if (finalUpdates.delivery_whatsapp_sent === undefined) finalUpdates.delivery_whatsapp_sent = false
          if (finalUpdates.delivery_dismissed === undefined) finalUpdates.delivery_dismissed = false
        }
      }

      const { data, error } = await supabase
        .from('orders')
        .update(finalUpdates)
        .eq('id', id)
        .select()
        .single()

      if (error) {
        if (isDev) console.error('❌ Supabase error updating order:', error)
        if (error.message?.includes('too large') || error.message?.includes('size') || error.code === '54000') {
          return { data: null, error: 'حجم البيانات كبير جداً. يرجى تقليل حجم الصورة أو الرسومات' }
        }
        throw error
      }

      if (isDev) console.log('✅ Order updated successfully')

      if (['worker_price', 'worker_bonus', 'worker_completed_at', 'admin_completed_at', 'delivery_date', 'worker_id', 'status'].some(key => key in updates)) {
        notifyPayrollChanged()
      }

      return { data, error: null }
    } catch (error: any) {
      console.error('❌ Error in update order:', error?.message)
      if (error?.message?.includes('too large') || error?.message?.includes('size') || error?.code === '54000') {
        return { data: null, error: 'حجم البيانات كبير جداً. يرجى تقليل حجم الصورة أو الرسومات' }
      }
      const errorMessage = error?.message || error?.hint || error?.details || 'خطأ في تحديث الطلب'
      return { data: null, error: errorMessage }
    }
  },

  /**
   * حذف نهائي — فقط لطلب موجود في سلة المحذوفات (صفحة السلة).
   * أي حذف آخر يمرّ عبر moveToTrash. القاعدة تفرض ذلك أيضاً
   * (سياسة RESTRICTIVE في migration 20261207092649).
   */
  async delete(id: string): Promise<{ error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { error: 'Supabase is not configured.' }
    }

    try {
      // التحقق من صلاحية الجلسة قبل الحذف
      await ensureValidSession()

      if (isDev) console.log('🗑️ Deleting order:', id)

      const { data: deletedRows, error } = await supabase
        .from('orders')
        .delete()
        .eq('id', id)
        .not('deleted_at', 'is', null)
        .select('id')

      if (error) {
        if (isDev) console.error('❌ Supabase error deleting order:', error.message)
        throw error
      }
      // RLS/الشرط قد يمنع الحذف دون خطأ → 0 صفوف
      if (!deletedRows || deletedRows.length === 0) {
        return { error: 'ما انحذف الطلب: لازم يكون بسلة المحذوفات وعندك صلاحية الحذف' }
      }

      if (isDev) console.log('✅ Order deleted successfully')
      return { error: null }
    } catch (error: any) {
      console.error('❌ Error in delete order:', error.message)
      return { error: error.message || error.hint || 'خطأ في حذف الطلب' }
    }
  },

  /**
   * نقل طلب إلى سلة المحذوفات (لا يُمسح من القاعدة).
   * الشروط تُفحص في القاعدة (trash_order): فات موعد التسليم، لا خياط ولا قصاص ولا تعديلات.
   */
  async moveToTrash(id: string): Promise<{ error: string | null }> {
    if (!isSupabaseConfigured()) return { error: 'Supabase is not configured.' }
    try {
      await ensureValidSession()
      const { error } = await supabase.rpc('trash_order', { p_order_id: id })
      if (error) throw error
      return { error: null }
    } catch (error: any) {
      console.error('❌ Error moving order to trash:', error?.message)
      return { error: error?.message || 'خطأ في نقل الطلب لسلة المحذوفات' }
    }
  },

  /** استرجاع طلب من سلة المحذوفات */
  async restoreFromTrash(id: string): Promise<{ error: string | null }> {
    if (!isSupabaseConfigured()) return { error: 'Supabase is not configured.' }
    try {
      await ensureValidSession()
      const { error } = await supabase.rpc('restore_order', { p_order_id: id })
      if (error) throw error
      return { error: null }
    } catch (error: any) {
      console.error('❌ Error restoring order:', error?.message)
      return { error: error?.message || 'خطأ في استرجاع الطلب' }
    }
  },

  /**
   * جلب إحصائيات الطلبات حسب التاريخ
   * يُستخدم لعرض عدد الطلبات في التقويم
   *
   * options.useCustomerDueDate:
   * - عند true، يُستخدم `customer_due_date` (تاريخ الزبون الحقيقي) عند توفره،
   *   ويُعاد إلى `due_date` للطلبات القديمة التي لا تحوي القيمة.
   * - عند false (الافتراضي)، يُستخدم `due_date` (التاريخ الداخلي المُزاح).
   */
  async getOrderStatsByDate(
    startDate: string,
    endDate: string,
    options?: { useCustomerDueDate?: boolean; excludeCompleted?: boolean }
  ): Promise<{ data: Record<string, number> | null; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' }
    }

    const useCustomerDueDate = options?.useCustomerDueDate ?? false
    // استثناء الطلبات المكتملة من العدّ (الشغل عليها انتهى ولا يشغل يوم التسليم)
    const excludeCompleted = options?.excludeCompleted ?? false

    try {
      if (isDev) console.log('📊 Fetching order stats by date:', { startDate, endDate, useCustomerDueDate, excludeCompleted })

      // عند الاعتماد على `customer_due_date`، يجب جلب الطلبات بدلالة كلا العمودين
      // لأن أيّاً منهما قد يقع داخل نطاق العرض.
      let query = supabase
        .from('orders')
        .select(useCustomerDueDate ? 'due_date, customer_due_date' : 'due_date')
        .is('deleted_at', null)
        .not('status', 'eq', 'cancelled')
        .not('status', 'eq', 'delivered')

      if (excludeCompleted) {
        query = query.not('status', 'eq', 'completed')
      }

      if (useCustomerDueDate) {
        // نطاق أوسع: أي طلب تاريخه الحقيقي أو الداخلي ضمن المدى
        query = query
          .or(`and(customer_due_date.gte.${startDate},customer_due_date.lte.${endDate}),and(due_date.gte.${startDate},due_date.lte.${endDate})`)
      } else {
        query = query.gte('due_date', startDate).lte('due_date', endDate)
      }

      const { data, error } = await query

      if (error) {
        console.error('❌ Supabase error fetching order stats:', error.message)
        return { data: null, error: error.message }
      }

      const stats: Record<string, number> = {}
      data?.forEach((order: any) => {
        const source = useCustomerDueDate
          ? (order.customer_due_date || order.due_date)
          : order.due_date
        const dateKey = extractDateKey(source)
        if (!dateKey) return
        // تطبيق فلتر النطاق على المفتاح النهائي حتى لا نحسب طلبات خارج العرض
        if (dateKey < startDate || dateKey > endDate) return
        stats[dateKey] = (stats[dateKey] || 0) + 1
      })

      return { data: stats, error: null }
    } catch (error: any) {
      console.error('❌ Error in getOrderStatsByDate:', error.message)
      return { data: null, error: error.message || 'خطأ في جلب إحصائيات الطلبات' }
    }
  },

  /**
   * جلب إحصائيات الطلبات حسب تاريخ الاستلام
   */
  async getOrderReceivedStatsByDate(startDate: string, endDate: string): Promise<{ data: Record<string, number> | null; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' }
    }

    try {
      const { data, error } = await supabase
        .from('orders')
        .select('order_received_date, created_at')
        .gte('order_received_date', startDate)
        .lte('order_received_date', endDate)
        .is('deleted_at', null)
        .not('status', 'eq', 'cancelled')
        .not('status', 'eq', 'delivered')

      if (error) {
        return { data: null, error: error.message }
      }

      const stats: Record<string, number> = {}
      data?.forEach((order) => {
        const dateKey = extractDateKey(order.order_received_date || order.created_at)
        if (!dateKey) return
        stats[dateKey] = (stats[dateKey] || 0) + 1
      })

      return { data: stats, error: null }
    } catch (error: any) {
      return { data: null, error: error.message || 'خطأ في جلب إحصائيات الاستلام' }
    }
  },

  /**
   * جلب إحصائيات مواعيد البروفا حسب التاريخ
   */
  async getProofStatsByDate(startDate: string, endDate: string): Promise<{ data: Record<string, number> | null; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' }
    }

    try {
      if (isDev) console.log('📊 Fetching proof stats by date:', { startDate, endDate })

      const { data, error } = await supabase
        .from('orders')
        .select('proof_delivery_date')
        .gte('proof_delivery_date', startDate)
        .lte('proof_delivery_date', endDate)
        .is('deleted_at', null)
        .not('status', 'eq', 'cancelled')
        .not('status', 'eq', 'delivered')
        .not('proof_delivery_date', 'is', null)

      if (error) {
        console.error('❌ Supabase error fetching proof stats:', error.message)
        return { data: null, error: error.message }
      }

      const stats: Record<string, number> = {}
      data?.forEach((order) => {
        const dateKey = order.proof_delivery_date ? extractDateKey(order.proof_delivery_date) : ''
        if (dateKey) {
          stats[dateKey] = (stats[dateKey] || 0) + 1
        }
      })

      return { data: stats, error: null }
    } catch (error: any) {
      console.error('❌ Error in getProofStatsByDate:', error.message)
      return { data: null, error: error.message || 'خطأ في جلب إحصائيات مواعيد البروفا' }
    }
  },

  /**
   * جلب الطلبات التي تحتوي على صورة كرتون، مرتبة من الأحدث إلى الأقدم
   */
  async getOrdersWithCartoonImage(): Promise<{ data: Order[]; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: [], error: 'Supabase is not configured.' }
    }
    try {
      const { data, error } = await supabase
        .from('orders')
        .select(ORDER_LIST_COLUMNS)
        .not('measurements->cartoon_image', 'is', null)
        .is('deleted_at', null)
        .order('updated_at', { ascending: false })
        .limit(100)

      if (error) throw error
      return { data: (data || []) as unknown as Order[], error: null }
    } catch (error: any) {
      console.error('❌ Error in getOrdersWithCartoonImage:', error.message)
      return { data: [], error: error.message || 'خطأ في جلب الطلبات' }
    }
  },

  /**
   * جلب المقاسات فقط لطلب معين (أخف بكثير من getById)
   * يُستخدم لتحميل تعليقات التصميم والمقاسات عند الحاجة فقط
   */
  async getMeasurements(id: string): Promise<{ data: Record<string, any> | null; error: string | null }> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' }
    }

    try {
      if (isDev) console.log('📐 Fetching measurements for order:', id)

      // نجلب measurements + الأعمدة المستقلة (migrations 30, 33) معاً لتوحيد نقطة الوصول
      const { data, error } = await supabase
        .from('orders')
        .select('measurements, image_annotations, image_drawings, design_comments, custom_design_image, ai_generated_images, design_summary_notes')
        .eq('id', id)
        .single()

      if (error) {
        if (isDev) console.error('❌ Supabase error fetching measurements:', error.message)
        return { data: null, error: error.message }
      }

      const row = data as any
      // ندمج الأعمدة الجديدة في كائن واحد مع الحفاظ على التوافق مع الكود الموجود
      // الكود الموجود يقرأ: measurementsData.saved_design_comments / image_annotations / image_drawings / custom_design_image / ai_generated_images
      const merged: Record<string, any> = {
        ...(row?.measurements || {}),
        // الأعمدة الجديدة تتفوق على البيانات القديمة داخل measurements (إن وُجدت)
        image_annotations: row?.image_annotations?.length
          ? row.image_annotations
          : (row?.measurements?.image_annotations || []),
        image_drawings: row?.image_drawings?.length
          ? row.image_drawings
          : (row?.measurements?.image_drawings || []),
        // design_comments → saved_design_comments للتوافق مع الكود الموجود
        saved_design_comments: row?.design_comments?.length
          ? row.design_comments
          : (row?.measurements?.saved_design_comments || []),
        // أعمدة migration 33 - تتفوق على ما قد يكون داخل measurements (بيانات قديمة)
        custom_design_image: row?.custom_design_image ?? row?.measurements?.custom_design_image ?? null,
        ai_generated_images: row?.ai_generated_images?.length
          ? row.ai_generated_images
          : (row?.measurements?.ai_generated_images || []),
        // ملخص التصميم الصوتي (migration 50)
        design_summary_notes: row?.design_summary_notes?.length
          ? row.design_summary_notes
          : (row?.measurements?.design_summary_notes || []),
      }

      if (isDev) console.log('✅ Measurements fetched successfully')
      return { data: merged, error: null }
    } catch (error: any) {
      console.error('❌ Error in getMeasurements:', error.message)
      return { data: null, error: error.message || 'خطأ في جلب المقاسات' }
    }
  },

}
