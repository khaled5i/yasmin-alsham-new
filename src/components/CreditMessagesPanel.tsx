'use client'

/**
 * «رسائل الرصيد» في مركز الإشعارات (2026-12-13).
 *
 * قائمة يومية يحسبها الخادم (credit_messages_due):
 *   friend   — بعد 4 أيام من التسليم: رابط هدية تحوّله الزبونة لصاحبتها
 *   reminder — رصيد غير مستخدَم بقي على انتهائه أسبوعين
 *   reward   — صاحبتها اشترت بالهدية وانضاف لرصيدها 50
 *   winback  — زبونات كود الـ20% القديم: رصيد 100 جديد (25 باليوم كحد أقصى)
 * زر «أرسل» يفتح واتساب والرسالة جاهزة ثم يسجّلها، فما بتطلع مرة تانية.
 * الإرسال يدوي لحد ما يتربط رقم المحل بواتساب الرسمي؛ بعدها نفس القائمة بتصير آلية.
 */

import { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { Gift, Clock, PartyPopper, HeartHandshake, MessageCircle, SkipForward, Loader, Inbox } from 'lucide-react'
import {
  getCreditMessagesDue,
  getCreditMessagesSummary,
  markCreditMessage,
  prepareFriendReferral,
  prepareWinbackCredit,
  WINBACK_DAILY_LIMIT,
  type CreditMessageItem,
  type CreditMessageKind,
  type CreditMessagesSummary,
} from '@/lib/services/credit-messages-service'
import { formatCouponExpiry, formatCouponMoney } from '@/lib/services/discount-coupon-service'
import { referralGiftUrl } from '@/lib/shop-links'
import {
  generateCreditReminderMessage,
  generateFriendGiftMessage,
  generateReferralRewardMessage,
  generateWinbackMessage,
  reserveWhatsAppWindow,
} from '@/utils/whatsapp'

/** مكافأة صاحبة الكود عند شراء صاحبتها — نفس القيمة الافتراضية في referral_codes.reward_amount */
const REFERRAL_REWARD_AMOUNT = 50

const KIND_META: Record<CreditMessageKind, { title: string; hint: string; icon: typeof Gift; tone: string }> = {
  reward: {
    title: 'صاحبتها اشترت بهديتها',
    hint: 'بلّغيها إنه انضاف لرصيدها 50 ريال',
    icon: PartyPopper,
    tone: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  },
  friend: {
    title: 'رابط هدية الصاحبة',
    hint: 'بعد التسليم بـ4 أيام: رابط تحوّله لصاحبتها (خصم 50 على أول قماش)',
    icon: HeartHandshake,
    tone: 'border-pink-200 bg-pink-50 text-pink-700',
  },
  reminder: {
    title: 'تذكير قبل انتهاء الرصيد',
    hint: 'رصيد ما انستخدم وبقي على انتهائه أسبوعين',
    icon: Clock,
    tone: 'border-amber-200 bg-amber-50 text-amber-700',
  },
  winback: {
    title: 'استرجاع الزبونات القديمات',
    hint: `زبونات كود الـ20% القديم: رصيد 100 ريال جديد — ${WINBACK_DAILY_LIMIT} باليوم كحد أقصى كي لا يتعلّم الرقم كمزعج`,
    icon: Gift,
    tone: 'border-violet-200 bg-violet-50 text-violet-700',
  },
}

const KIND_ORDER: CreditMessageKind[] = ['reward', 'friend', 'reminder', 'winback']

export default function CreditMessagesPanel({ onCountChange }: { onCountChange?: (count: number) => void }) {
  const [items, setItems] = useState<CreditMessageItem[]>([])
  const [summary, setSummary] = useState<CreditMessagesSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [due, sum] = await Promise.all([getCreditMessagesDue(), getCreditMessagesSummary()])
      setItems(due)
      setSummary(sum)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذّر تحميل رسائل الرصيد')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    onCountChange?.(items.length)
  }, [items.length, onCountChange])

  const itemKey = (item: CreditMessageItem) => `${item.kind}:${item.ref_key}`

  const removeItem = (item: CreditMessageItem) =>
    setItems((prev) => prev.filter((other) => itemKey(other) !== itemKey(item)))

  const buildMessage = async (item: CreditMessageItem): Promise<string> => {
    const name = item.client_name || ''
    switch (item.kind) {
      case 'friend': {
        if (!item.coupon_id) throw new Error('الرصيد غير موجود')
        const referral = await prepareFriendReferral(item.coupon_id)
        return generateFriendGiftMessage(name, {
          url: referralGiftUrl(referral.code),
          friendDiscount: referral.friend_discount,
          rewardAmount: referral.reward_amount,
        })
      }
      case 'reminder':
        return generateCreditReminderMessage(name, {
          code: item.code || '',
          amount: item.amount,
          minSubtotal: item.min_subtotal,
          expiresAt: item.expires_at,
        })
      case 'reward':
        return generateReferralRewardMessage(name, {
          code: item.code || '',
          amount: item.amount,
          minSubtotal: item.min_subtotal,
          expiresAt: item.expires_at,
          reward: REFERRAL_REWARD_AMOUNT,
        })
      case 'winback': {
        const credit = await prepareWinbackCredit(item.ref_key)
        return generateWinbackMessage(name, {
          code: credit.code,
          amount: credit.amount,
          minSubtotal: credit.min_subtotal,
          expiresAt: credit.expires_at,
        })
      }
    }
  }

  const handleSend = async (item: CreditMessageItem) => {
    if (!item.client_phone) {
      toast.error('ما في رقم جوال لهالزبونة')
      return
    }
    // النافذة تُفتح الآن ضمن نقرة المستخدم، وتُوجَّه بعد تجهيز الرسالة
    const whatsapp = reserveWhatsAppWindow()
    setBusyKey(itemKey(item))
    try {
      const message = await buildMessage(item)
      whatsapp.send(item.client_phone, message)
      await markCreditMessage({ kind: item.kind, refKey: item.ref_key, clientPhone: item.client_phone })
      removeItem(item)
      if (item.kind === 'winback') {
        setSummary((prev) =>
          prev
            ? {
                ...prev,
                winback_remaining: Math.max(0, prev.winback_remaining - 1),
                winback_sent_today: prev.winback_sent_today + 1,
                winback_sent_total: prev.winback_sent_total + 1,
              }
            : prev
        )
      }
    } catch (err) {
      whatsapp.cancel()
      toast.error(err instanceof Error ? err.message : 'تعذّر تجهيز الرسالة')
    } finally {
      setBusyKey(null)
    }
  }

  const handleSkip = async (item: CreditMessageItem) => {
    if (!window.confirm(`تخطّي رسالة ${item.client_name || 'هالزبونة'}؟ ما رح تطلع بالقائمة مرة تانية.`)) return
    setBusyKey(itemKey(item))
    try {
      await markCreditMessage({ kind: item.kind, refKey: item.ref_key, clientPhone: item.client_phone, skipped: true })
      removeItem(item)
      if (item.kind === 'winback') {
        setSummary((prev) =>
          prev ? { ...prev, winback_remaining: Math.max(0, prev.winback_remaining - 1) } : prev
        )
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'تعذّر التخطي')
    } finally {
      setBusyKey(null)
    }
  }

  const detailLine = (item: CreditMessageItem): string => {
    const expiry = item.expires_at ? formatCouponExpiry(item.expires_at) : ''
    switch (item.kind) {
      case 'friend':
        return `استلمت رصيد ${formatCouponMoney(item.amount)} ر.س — كود ${item.code ?? ''}`
      case 'reminder':
        return `رصيد ${formatCouponMoney(item.amount)} ر.س غير مستخدَم — ينتهي ${expiry}`
      case 'reward':
        return `رصيدها صار ${formatCouponMoney(item.amount)} ر.س — صالح حتى ${expiry}`
      case 'winback':
        return `كود الـ20% تبعها خلص${item.due_at ? ` (${formatCouponExpiry(item.due_at)})` : ''} — رح ينعمل لها رصيد 100 ر.س جديد`
    }
  }

  if (loading) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-gray-500">
        <Loader className="h-8 w-8 animate-spin text-pink-400" />
        <span>جارٍ تحميل رسائل الرصيد...</span>
      </div>
    )
  }

  if (error) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center text-red-700">
        <p className="mb-3">{error}</p>
        <button onClick={() => void load()} className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white">
          إعادة المحاولة
        </button>
      </div>
    )
  }

  return (
    <div dir="rtl" className="space-y-6">
      {summary && (summary.winback_remaining > 0 || summary.winback_sent_total > 0) && (
        <div className="rounded-xl border border-violet-200 bg-white p-4 text-sm text-gray-700 shadow-sm">
          <p className="mb-1 font-semibold text-violet-700">استرجاع الزبونات القديمات</p>
          <p>
            انبعت اليوم <b>{summary.winback_sent_today}</b> من {WINBACK_DAILY_LIMIT} · باقي{' '}
            <b>{summary.winback_remaining}</b> زبونة · انبعت لحد هلق <b>{summary.winback_sent_total}</b>
          </p>
          {summary.winback_waiting_old_coupon > 0 && (
            <p className="mt-1 text-xs text-gray-500">
              و{summary.winback_waiting_old_coupon} زبونة لسا كود الـ20% تبعها صالح — بتدخل القائمة لما يخلص.
            </p>
          )}
        </div>
      )}

      {items.length === 0 ? (
        <div className="rounded-2xl border border-pink-100 bg-white/80 py-16 text-center backdrop-blur-sm">
          <Inbox className="mx-auto mb-4 h-16 w-16 text-gray-300" />
          <h3 className="mb-2 text-xl font-medium text-gray-600">ما في رسائل رصيد اليوم</h3>
          <p className="text-gray-500">رسائل الصاحبة والتذكير والاسترجاع بتطلع هون لحالها بوقتها</p>
        </div>
      ) : (
        KIND_ORDER.map((kind) => {
          const group = items.filter((item) => item.kind === kind)
          if (group.length === 0) return null
          const meta = KIND_META[kind]
          const Icon = meta.icon
          return (
            <section key={kind}>
              <div className="mb-3 flex items-center gap-2">
                <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-semibold ${meta.tone}`}>
                  <Icon className="h-4 w-4" />
                  {meta.title}
                  <span className="rounded-full bg-white/70 px-1.5 text-xs">{group.length}</span>
                </span>
              </div>
              <p className="mb-3 text-xs text-gray-500">{meta.hint}</p>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {group.map((item) => {
                  const busy = busyKey === itemKey(item)
                  return (
                    <div key={itemKey(item)} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
                      <h4 className="truncate font-semibold text-gray-900">{item.client_name || 'بدون اسم'}</h4>
                      <p className="mb-1 text-sm text-gray-600" dir="ltr" style={{ textAlign: 'right' }}>
                        {item.client_phone}
                      </p>
                      <p className="mb-3 text-xs leading-relaxed text-gray-500">{detailLine(item)}</p>
                      <div className="flex gap-2">
                        <button
                          onClick={() => void handleSend(item)}
                          disabled={busy}
                          className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-green-600 px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-green-700 disabled:opacity-50"
                        >
                          {busy ? <Loader className="h-4 w-4 animate-spin" /> : <MessageCircle className="h-4 w-4" />}
                          أرسل
                        </button>
                        <button
                          onClick={() => void handleSkip(item)}
                          disabled={busy}
                          title="تخطّي (ما بتطلع مرة تانية)"
                          className="flex items-center justify-center rounded-lg border border-gray-200 px-3 py-2 text-gray-500 transition-colors hover:bg-gray-50 disabled:opacity-50"
                        >
                          <SkipForward className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          )
        })
      )}
    </div>
  )
}
