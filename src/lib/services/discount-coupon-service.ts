/**
 * أكواد خصم الهدية — التوليد عند التسليم والاستخدام في مبيعات الأقمشة.
 * ─────────────────────────────────────────────────────────────
 * • كل عميلة يُسلَّم طلبها وتُرسَل لها رسالة الواتساب تحصل على «رصيد 100 ريال
 *   باسمها» يُخصم من مشتريات الأقمشة بقيمة 600 ريال أو أكثر، صالح 90 يوماً
 *   (قرار المالك 2026-12-13، بدل كود الـ20% لشهر الذي لم يُستخدَم مرة واحدة).
 *   القيم ثابتة على الخادم في issue_delivery_credit_coupon.
 * • أكواد الـ20% القديمة تبقى صالحة حتى تنتهي، فالتحقق والحجز يدعمان النوعين:
 *   نسبة (discount_percent) أو مبلغ ثابت (discount_amount + min_subtotal).
 * • كل العمليات تمرّ عبر دوال قاعدة البيانات (migrations/89) لأن الحجز يجب أن
 *   يكون ذرياً: جهازان يسجّلان مبيعة بالكود نفسه في اللحظة ذاتها لا ينجح إلا أحدهما.
 * • إن لم تُطبَّق الهجرة بعد، تتعامل الدوال هنا بلطف: التسليم يتم بلا كود،
 *   والتحقق يعرض رسالة واضحة بدل خطأ تقني.
 */

import { supabase, isSupabaseConfigured } from '@/lib/supabase'

export interface DeliveryDiscountCoupon {
  id: string
  code: string
  /** مبلغ الرصيد بالريال */
  discount_amount: number
  /** أقل إجمالي مشتريات يُقبل عنده الرصيد */
  min_subtotal: number
  issued_at: string
  expires_at: string
  /** TRUE إذا وُلِّد الآن، FALSE إذا أُعيد كود سابق ما زال سارياً لنفس الطلب */
  is_new: boolean
}

export type CouponValidationStatus = 'valid' | 'not_found' | 'expired' | 'redeemed'

export interface CouponValidationResult {
  status: CouponValidationStatus
  id: string | null
  code: string | null
  discount_percent: number | null
  /** مبلغ ثابت بالريال — للرصيد الجديد؛ null لأكواد النسبة */
  discount_amount: number | null
  /** أقل إجمالي مشتريات (قبل الخصم) — null = بلا حد */
  min_subtotal: number | null
  client_name: string | null
  client_phone: string | null
  issued_at: string | null
  expires_at: string | null
  redeemed_at: string | null
}

export interface RedeemedCoupon {
  id: string
  code: string
  discount_percent: number | null
  expires_at: string
  redeemed_at: string
}

/** رسائل عربية جاهزة لكل حالة تحقق */
export const COUPON_STATUS_MESSAGES: Record<CouponValidationStatus, string> = {
  valid: 'كود صحيح وساري المفعول',
  not_found: 'كود الخصم غير صحيح',
  expired: 'انتهت صلاحية كود الخصم',
  redeemed: 'كود الخصم مستخدَم مسبقاً',
}

/** هل الخطأ ناتج عن عدم تطبيق الهجرة 89 بعد؟ */
function isMissingCouponFunction(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  const message = error.message || ''
  return (
    error.code === 'PGRST202' ||
    error.code === '42883' ||
    error.code === '42P01' ||
    /discount_coupon|discount_coupons/i.test(message)
  )
}

const MIGRATION_HINT =
  '⚠️ دوال أكواد الخصم غير موجودة. يرجى تطبيق migrations/89 و supabase/migrations/20261213094144_delivery_credit_coupons.sql'

export function normalizeCouponCode(code: string): string {
  return String(code || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
}

/** تنسيق تاريخ انتهاء الصلاحية كما يظهر للعميلة في رسالة الواتساب */
export function formatCouponExpiry(expiresAt: string): string {
  const date = new Date(expiresAt)
  if (Number.isNaN(date.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value || ''
  return `${part('day')}/${part('month')}/${part('year')}`
}

/** «100» بدل «100.00» في النصوص الموجّهة للعميلة والموظفة */
export function formatCouponMoney(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

/**
 * توليد (أو استرجاع) رصيد هدية التسليم لطلب معيّن.
 * idempotent: إعادة فتح رسالة الواتساب لنفس الطلب تُعيد الكود نفسه ما دام سارياً.
 * يُعيد null إذا تعذّر التوليد — التسليم والرسالة يكملان بدون كود.
 */
export async function issueDeliveryCoupon(params: {
  orderId?: string | null
  clientName?: string | null
  clientPhone?: string | null
}): Promise<DeliveryDiscountCoupon | null> {
  if (!isSupabaseConfigured()) return null
  if (!params.orderId) return null

  try {
    const { data, error } = await supabase.rpc('issue_delivery_credit_coupon', {
      p_order_id: params.orderId,
      p_client_name: params.clientName || null,
      p_client_phone: params.clientPhone || null,
    })

    if (error) {
      if (isMissingCouponFunction(error)) console.warn(MIGRATION_HINT)
      else console.error('Error issuing delivery coupon:', error.message || error)
      return null
    }

    const row = Array.isArray(data) ? data[0] : data
    const discountAmount = Number(row?.discount_amount)
    if (!row?.code || !(discountAmount > 0)) return null

    return {
      id: row.id,
      code: row.code,
      discount_amount: discountAmount,
      min_subtotal: Number(row.min_subtotal) || 0,
      issued_at: row.issued_at,
      expires_at: row.expires_at,
      is_new: row.is_new === true,
    }
  } catch (err) {
    console.error('Error issuing delivery coupon:', err)
    return null
  }
}

/**
 * التحقق من كود خصم قبل تطبيقه على مبيعة.
 * لا ترفع استثناءً للكود الخاطئ — الحالة تُعاد داخل النتيجة.
 */
export async function validateCoupon(code: string): Promise<CouponValidationResult> {
  const notFound: CouponValidationResult = {
    status: 'not_found',
    id: null,
    code: null,
    discount_percent: null,
    discount_amount: null,
    min_subtotal: null,
    client_name: null,
    client_phone: null,
    issued_at: null,
    expires_at: null,
    redeemed_at: null,
  }

  const normalized = normalizeCouponCode(code)
  if (!normalized) return notFound
  if (!isSupabaseConfigured()) throw new Error('تعذّر الاتصال بقاعدة البيانات للتحقق من الكود')

  const { data, error } = await supabase.rpc('validate_discount_coupon', { p_code: normalized })

  if (error) {
    if (isMissingCouponFunction(error)) {
      console.warn(MIGRATION_HINT)
      throw new Error('ميزة أكواد الخصم غير مفعّلة بعد على قاعدة البيانات')
    }
    throw new Error(error.message || 'تعذّر التحقق من كود الخصم')
  }

  const row = Array.isArray(data) ? data[0] : data
  if (!row?.status) return notFound

  return {
    status: row.status as CouponValidationStatus,
    id: row.id ?? null,
    code: row.code ?? null,
    discount_percent: row.discount_percent != null ? Number(row.discount_percent) : null,
    discount_amount: row.discount_amount != null ? Number(row.discount_amount) : null,
    min_subtotal: row.min_subtotal != null ? Number(row.min_subtotal) : null,
    client_name: row.client_name ?? null,
    client_phone: row.client_phone ?? null,
    issued_at: row.issued_at ?? null,
    expires_at: row.expires_at ?? null,
    redeemed_at: row.redeemed_at ?? null,
  }
}

/**
 * حجز الكود لمبيعة معيّنة قبل إنشائها.
 * ترفع استثناءً برسالة عربية إذا كان الكود خاطئاً أو منتهياً أو مستخدَماً.
 * إعادة الاستدعاء بمعرّف المبيعة نفسه آمنة (تعديل المبلغ أو إعادة محاولة الحفظ).
 */
export async function redeemCoupon(params: {
  code: string
  incomeId: string
  subtotal: number
  discount: number
}): Promise<RedeemedCoupon> {
  if (!isSupabaseConfigured()) throw new Error('تعذّر الاتصال بقاعدة البيانات لتطبيق كود الخصم')

  const { data, error } = await supabase.rpc('redeem_discount_coupon', {
    p_code: normalizeCouponCode(params.code),
    p_income_id: params.incomeId,
    p_subtotal: params.subtotal,
    p_discount: params.discount,
  })

  if (error) {
    if (isMissingCouponFunction(error)) {
      console.warn(MIGRATION_HINT)
      throw new Error('ميزة أكواد الخصم غير مفعّلة بعد على قاعدة البيانات')
    }
    throw new Error(error.message || 'تعذّر تطبيق كود الخصم')
  }

  const row = Array.isArray(data) ? data[0] : data
  if (!row?.id) throw new Error('تعذّر تطبيق كود الخصم')

  return {
    id: row.id,
    code: row.code,
    discount_percent: row.discount_percent != null ? Number(row.discount_percent) : null,
    expires_at: row.expires_at,
    redeemed_at: row.redeemed_at,
  }
}

/**
 * تحرير الكود المحجوز لمبيعة لم تُحفَظ (فشل الإنشاء بعد الحجز).
 * صامت عند الفشل: الـ trigger على جدول income شبكة أمان إضافية.
 */
export async function releaseCouponForIncome(incomeId: string): Promise<void> {
  if (!isSupabaseConfigured() || !incomeId) return

  try {
    const { error } = await supabase.rpc('release_discount_coupon', { p_income_id: incomeId })
    if (error && !isMissingCouponFunction(error)) {
      console.error('Error releasing discount coupon:', error.message || error)
    }
  } catch (err) {
    console.error('Error releasing discount coupon:', err)
  }
}
