'use client'

/**
 * أجزاء بطاقة الطلب في صفحة الطلبات (8 ديسمبر 2026، طلب المدير):
 *  • تجهيز الطلب (المقاسات + الطباعة + الواتساب): بدل شريط النسبة «100%» صارت البطاقة كلها
 *    تتلوّن بلون هادئ حسب النسبة، ودائرة صغيرة بجانب اسم الزبونة تمتلئ مع كل خطوة.
 *  • الدفع: السعر / المدفوع / المتبقي في شريط واحد فوق شريط مراحل الطلب.
 * المتبقي يُقرأ من remaining_amount (يحسبه trigger قاعدة البيانات) كما في نافذة الطلب.
 */
import { Check } from 'lucide-react'

type Tr = (ar: string, en: string, hi?: string) => string

export interface PrepTone {
  /** خلفية البطاقة وحدّها */
  card: string
  /** لون امتلاء الدائرة */
  stroke: string
  /** لون نص النسبة داخل الدائرة */
  text: string
}

/** 0 من 3 ← محايد، 1 ← وردي، 2 ← كهرماني، 3 ← أخضر (نفس معنى ألوان الشريط القديم، بدرجات أهدأ) */
const PREP_TONES: PrepTone[] = [
  { card: 'bg-white border-slate-200', stroke: '#cbd5e1', text: 'text-slate-400' },
  { card: 'bg-gradient-to-b from-rose-50 to-rose-50/30 border-rose-200/80', stroke: '#fb7185', text: 'text-rose-500' },
  { card: 'bg-gradient-to-b from-amber-50 to-amber-50/30 border-amber-200/80', stroke: '#f59e0b', text: 'text-amber-600' },
  { card: 'bg-gradient-to-b from-emerald-50 to-emerald-50/30 border-emerald-200/80', stroke: '#10b981', text: 'text-emerald-600' },
]

export function prepTone(done: number, total = 3): PrepTone {
  if (total <= 0) return PREP_TONES[0]
  const index = Math.round((Math.max(0, Math.min(done, total)) / total) * 3)
  return PREP_TONES[index]
}

export interface PrepItem {
  label: string
  done: boolean
}

/** دائرة صغيرة تمتلئ حسب خطوات التجهيز المنجزة؛ عند الاكتمال تختفي تماماً (طلب المدير). */
export function OrderPrepRing({ items, tr, size = 30 }: { items: PrepItem[]; tr: Tr; size?: number }) {
  const total = items.length
  const done = items.filter(item => item.done).length
  const ratio = total > 0 ? done / total : 0
  const percent = Math.round(ratio * 100)
  const tone = prepTone(done, total)
  const complete = total > 0 && done === total

  // اكتمل التجهيز: لا دائرة إطلاقاً — لون البطاقة الأخضر يكفي (طلب المدير)
  if (complete) return null

  const stroke = 3.5
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius

  const summary = `${tr('تجهيز الطلب', 'Order prep', 'ऑर्डर तैयारी')} ${done}/${total} — ${items
    .map(item => `${item.label} ${item.done ? '✓' : '✗'}`)
    .join(' · ')}`

  return (
    <span
      className="relative inline-grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
      title={summary}
      aria-label={summary}
      role="img"
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="white" stroke="#e2e8f0" strokeWidth={stroke} />
        {done > 0 ? (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={tone.stroke}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - ratio)}
            className="transition-[stroke-dashoffset] duration-500"
          />
        ) : null}
      </svg>
      <span className={`absolute text-[8.5px] font-extrabold tabular-nums leading-none ${tone.text}`} dir="ltr">
        {percent}%
      </span>
    </span>
  )
}

function formatAmount(value: number): string {
  return (Number(value) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })
}

/** شريط الدفع: السعر / المدفوع / المتبقي — المتبقي ملوّن (وردي إن بقي مبلغ، أخضر إن اكتمل الدفع). */
export function OrderPaymentStrip({
  price,
  paid,
  remainingAmount,
  currency,
  tr,
  className = '',
  onClick,
}: {
  price: number | null | undefined
  paid: number | null | undefined
  remainingAmount?: number | null
  currency: string
  tr: Tr
  className?: string
  onClick?: () => void
}) {
  const total = Number(price) || 0
  const paidValue = Number(paid) || 0
  const remaining = remainingAmount != null ? Number(remainingAmount) || 0 : Math.max(0, total - paidValue)
  const fullyPaid = remaining <= 0

  const cell = (label: string, value: number, valueClass: string, labelClass = 'text-slate-500') => (
    <div className="min-w-0 px-1.5 py-2 text-center">
      <p className={`text-[11px] font-semibold leading-4 ${labelClass}`}>{label}</p>
      <p className="mt-0.5 flex items-baseline justify-center gap-1">
        <span dir="ltr" className={`truncate text-[15px] font-extrabold leading-5 tabular-nums ${valueClass}`}>{formatAmount(value)}</span>
        <span className="text-[10px] font-semibold text-slate-400">{currency}</span>
      </p>
    </div>
  )

  return (
    <div
      onClick={onClick}
      className={`grid grid-cols-3 divide-x divide-slate-100 overflow-hidden rounded-2xl bg-white/90 ring-1 ring-slate-900/[0.06] shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${onClick ? 'cursor-pointer' : ''} ${className}`}
    >
      {cell(tr('السعر', 'Price', 'कीमत'), total, 'text-slate-900')}
      {cell(tr('المدفوع', 'Paid', 'भुगतान'), paidValue, 'text-sky-700')}
      <div className={`min-w-0 px-1.5 py-2 text-center ${fullyPaid ? 'bg-emerald-50/80' : 'bg-rose-50/80'}`}>
        <p className={`text-[11px] font-semibold leading-4 ${fullyPaid ? 'text-emerald-700/80' : 'text-rose-700/80'}`}>
          {tr('المتبقي', 'Remaining', 'बाकी')}
        </p>
        {fullyPaid ? (
          <p className="mt-0.5 flex items-center justify-center gap-1 text-[12.5px] font-extrabold leading-5 text-emerald-700">
            <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={3.5} />
            <span className="truncate">{tr('تم الدفع', 'Paid in full', 'पूरा भुगतान')}</span>
          </p>
        ) : (
          <p className="mt-0.5 flex items-baseline justify-center gap-1">
            <span dir="ltr" className="truncate text-[15px] font-extrabold leading-5 tabular-nums text-rose-700">{formatAmount(remaining)}</span>
            <span className="text-[10px] font-semibold text-rose-400">{currency}</span>
          </p>
        )}
      </div>
    </div>
  )
}
