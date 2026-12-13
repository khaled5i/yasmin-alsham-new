/**
 * رسائل الرصيد + كود الصاحبة (supabase/migrations/20261213100159_credit_messages_referrals.sql)
 * ─────────────────────────────────────────────────────────────
 * • قائمة «رسائل الرصيد» بمركز الإشعارات: credit_messages_due يحسب مين لازم
 *   توصلها رسالة اليوم (friend / reminder / reward / winback)، والموظفة تبعت
 *   بزر واتساب، ثم mark_credit_message يمنع تكرارها.
 * • كود الصاحبة HD-XXXXXX: خصم ثابت للصاحبة على أول قماش (حد أدنى)، مرة
 *   واحدة لكل رقم هاتف؛ مكافأة صاحبة الكود تُمنح على الخادم عند حفظ المبيعة.
 * كل الجداول مغلقة عن المتصفح؛ هنا فقط استدعاءات الدوال.
 */

import { supabase, isSupabaseConfigured } from '@/lib/supabase'

export type CreditMessageKind = 'friend' | 'reminder' | 'reward' | 'winback'

/** الحد اليومي لرسائل استرجاع الزبونات القديمات — كي لا يُعلَّم رقم المحل كمزعج */
export const WINBACK_DAILY_LIMIT = 25

export interface CreditMessageItem {
  kind: CreditMessageKind
  /** معرّف فريد للرسالة: معرّف الرصيد أو الاستخدام، أو مفتاح الرقم لرسائل الاسترجاع */
  ref_key: string
  client_name: string | null
  client_phone: string | null
  order_id: string | null
  coupon_id: string | null
  code: string | null
  amount: number
  min_subtotal: number
  expires_at: string | null
  due_at: string | null
}

export interface CreditMessagesSummary {
  winback_remaining: number
  winback_waiting_old_coupon: number
  winback_sent_today: number
  winback_sent_total: number
}

const num = (value: unknown): number => {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function toError(error: { code?: string; message?: string }, fallback: string): Error {
  if (error.code === 'PGRST202' || error.code === '42883') {
    return new Error('ميزة رسائل الرصيد غير مفعّلة بعد على قاعدة البيانات')
  }
  return new Error(error.message || fallback)
}

export async function getCreditMessagesDue(): Promise<CreditMessageItem[]> {
  if (!isSupabaseConfigured()) return []
  const { data, error } = await supabase.rpc('credit_messages_due', {
    p_winback_daily: WINBACK_DAILY_LIMIT,
  })
  if (error) throw toError(error, 'تعذّر تحميل رسائل الرصيد')
  const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : []
  return rows.map((row) => ({
    kind: row.kind as CreditMessageKind,
    ref_key: String(row.ref_key),
    client_name: (row.client_name as string | null) ?? null,
    client_phone: (row.client_phone as string | null) ?? null,
    order_id: (row.order_id as string | null) ?? null,
    coupon_id: (row.coupon_id as string | null) ?? null,
    code: (row.code as string | null) ?? null,
    amount: num(row.amount),
    min_subtotal: num(row.min_subtotal),
    expires_at: (row.expires_at as string | null) ?? null,
    due_at: (row.due_at as string | null) ?? null,
  }))
}

export async function getCreditMessagesSummary(): Promise<CreditMessagesSummary | null> {
  if (!isSupabaseConfigured()) return null
  const { data, error } = await supabase.rpc('credit_messages_summary')
  if (error) throw toError(error, 'تعذّر تحميل أرقام رسائل الرصيد')
  const row = (data || {}) as Record<string, unknown>
  return {
    winback_remaining: num(row.winback_remaining),
    winback_waiting_old_coupon: num(row.winback_waiting_old_coupon),
    winback_sent_today: num(row.winback_sent_today),
    winback_sent_total: num(row.winback_sent_total),
  }
}

/** رابط هدية الصاحبة لرصيد تسليم (يُنشأ أول مرة، ثم يُعاد نفسه) */
export async function prepareFriendReferral(couponId: string): Promise<{
  code: string
  friend_discount: number
  friend_min_subtotal: number
  reward_amount: number
  expires_at: string
}> {
  const { data, error } = await supabase.rpc('prepare_friend_referral', { p_coupon_id: couponId })
  if (error) throw toError(error, 'تعذّر تجهيز رابط الهدية')
  const row = (data || {}) as Record<string, unknown>
  return {
    code: String(row.code),
    friend_discount: num(row.friend_discount),
    friend_min_subtotal: num(row.friend_min_subtotal),
    reward_amount: num(row.reward_amount),
    expires_at: String(row.expires_at),
  }
}

/** رصيد 100 لزبونة قديمة (يُنشأ أول مرة لكل رقم، ثم يُعاد نفسه) */
export async function prepareWinbackCredit(phoneKey: string): Promise<{
  coupon_id: string
  code: string
  amount: number
  min_subtotal: number
  expires_at: string
}> {
  const { data, error } = await supabase.rpc('prepare_winback_credit', { p_phone_key: phoneKey })
  if (error) throw toError(error, 'تعذّر تجهيز رصيد الزبونة')
  const row = (data || {}) as Record<string, unknown>
  return {
    coupon_id: String(row.coupon_id),
    code: String(row.code),
    amount: num(row.amount),
    min_subtotal: num(row.min_subtotal),
    expires_at: String(row.expires_at),
  }
}

/** تسجيل الإرسال أو التخطي — الرسالة ما بتطلع بالقائمة مرة تانية */
export async function markCreditMessage(params: {
  kind: CreditMessageKind
  refKey: string
  clientPhone?: string | null
  skipped?: boolean
}): Promise<void> {
  const { error } = await supabase.rpc('mark_credit_message', {
    p_kind: params.kind,
    p_ref_key: params.refKey,
    p_client_phone: params.clientPhone || null,
    p_skipped: params.skipped === true,
  })
  if (error) throw toError(error, 'تعذّر تسجيل الرسالة')
}

// ── كود الصاحبة في مبيعات الأقمشة ─────────────────────────────────

/** أكواد الصاحبة تبدأ دائماً بـ HD- */
export function isReferralCode(code: string): boolean {
  return /^HD-/i.test(String(code || '').trim())
}

export type ReferralValidationStatus =
  | 'valid'
  | 'not_found'
  | 'expired'
  | 'phone_required'
  | 'self'
  | 'used_by_phone'

export const REFERRAL_STATUS_MESSAGES: Record<ReferralValidationStatus, string> = {
  valid: 'كود صحيح وساري المفعول',
  not_found: 'كود الخصم غير صحيح',
  expired: 'انتهت صلاحية كود الصاحبة',
  phone_required: 'كود صاحبة: أدخلي رقم هاتف العميلة أولاً ثم تحققي من الكود',
  self: 'هذا الكود هدية لصديقات صاحبته — ما بتستخدمه هي',
  used_by_phone: 'هذه العميلة استخدمت هدية صاحبة من قبل (مرة وحدة لكل رقم)',
}

export interface ReferralValidationResult {
  status: ReferralValidationStatus
  id: string | null
  code: string | null
  discount_amount: number | null
  min_subtotal: number | null
  referrer_name: string | null
  expires_at: string | null
}

export async function validateReferralCode(
  code: string,
  clientPhone: string,
  incomeId?: string | null
): Promise<ReferralValidationResult> {
  if (!isSupabaseConfigured()) throw new Error('تعذّر الاتصال بقاعدة البيانات للتحقق من الكود')
  const { data, error } = await supabase.rpc('validate_referral_code', {
    p_code: code,
    p_client_phone: clientPhone || null,
    p_income_id: incomeId || null,
  })
  if (error) throw toError(error, 'تعذّر التحقق من كود الخصم')
  const row = (data || {}) as Record<string, unknown>
  return {
    status: (row.status as ReferralValidationStatus) || 'not_found',
    id: (row.id as string | null) ?? null,
    code: (row.code as string | null) ?? null,
    discount_amount: row.discount_amount != null ? num(row.discount_amount) : null,
    min_subtotal: row.min_subtotal != null ? num(row.min_subtotal) : null,
    referrer_name: (row.referrer_name as string | null) ?? null,
    expires_at: (row.expires_at as string | null) ?? null,
  }
}

/** حجز الكود للمبيعة قبل إنشائها/تعديلها — يرفع استثناءً برسالة عربية عند الرفض */
export async function redeemReferralCode(params: {
  code: string
  incomeId: string
  clientPhone: string
  subtotal: number
  discount: number
}): Promise<void> {
  const { error } = await supabase.rpc('redeem_referral_code', {
    p_code: params.code,
    p_income_id: params.incomeId,
    p_client_phone: params.clientPhone,
    p_subtotal: params.subtotal,
    p_discount: params.discount,
  })
  if (error) throw toError(error, 'تعذّر تطبيق كود الخصم')
}

/** تحرير حجز مبيعة لم تُحفظ. صامت عند الفشل: الحجز بلا مبيعة يسقط وحده بعد ربع ساعة. */
export async function releaseReferralCodeForIncome(incomeId: string): Promise<void> {
  if (!isSupabaseConfigured() || !incomeId) return
  try {
    const { error } = await supabase.rpc('release_referral_code', { p_income_id: incomeId })
    if (error) console.error('Error releasing referral code:', error.message || error)
  } catch (err) {
    console.error('Error releasing referral code:', err)
  }
}
