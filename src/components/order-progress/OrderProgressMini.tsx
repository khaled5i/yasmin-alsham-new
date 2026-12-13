'use client'

/**
 * شريط المراحل المصغّر على وجه بطاقة الطلب (صفحة الطلبات) — بديل شارة «في الانتظار / قيد التنفيذ».
 * نفس منطق الشريط الكبير داخل نافذة الطلب (src/lib/order-progress.ts) بحجم يناسب البطاقة:
 * سطر علوي «المرحلة الآن + كم باقي» وعدّاد التسليم، ثم النقاط بأسمائها ومواعيدها.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { Check, PackageCheck, Truck } from 'lucide-react'
import { buildOrderProgress, dayKeyOf, type ProgressStep } from '@/lib/order-progress'
import type { OrderProgressTrackOrder } from './OrderProgressTrack'
import { daysWord, deadlineInfo, fullDate, relativeInfo, shortDate, stepLabels, type LateBasis, type Tr } from './progress-copy'

export default function OrderProgressMini({
  order,
  tr,
  className = '',
  onClick,
  surface = 'gradient',
  lateBasis = 'workshop',
}: {
  order: OrderProgressTrackOrder
  tr: Tr
  className?: string
  onClick?: () => void
  /** gradient: خلفية وردية خفيفة؛ white: لوح أبيض هادئ (فوق بطاقة ملوّنة بحسب التجهيز) */
  surface?: 'gradient' | 'white'
  /** customer للإدارة والاستقبال: «متأخر» فقط إن فات موعد الزبونة */
  lateBasis?: LateBasis
}) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [isRtl, setIsRtl] = useState(true)
  useLayoutEffect(() => {
    if (rootRef.current) setIsRtl(getComputedStyle(rootRef.current).direction === 'rtl')
  }, [])

  const { steps, lastDoneIndex, current, customerDaysLeft } = buildOrderProgress(order)
  const count = steps.length
  const currentYear = new Date().getFullYear()
  const { short, full } = stepLabels(tr, steps.some(step => step.key === 'second_proof'))
  const deliveryStep = steps.find(step => step.key === 'delivered') as ProgressStep
  const deliveryInfo = deliveryStep.daysToPlanned != null
    ? deadlineInfo(deliveryStep.daysToPlanned, customerDaysLeft, lateBasis, tr)
    : null
  /** مرحلة جارية متأخرة؟ البروفا على موعدها؛ «الإنهاء» على موعد التسليم؛ الجاهز لا يتأخر (الانتظار من الزبونة) */
  const stepOverdue = (step: ProgressStep): boolean => {
    if (step.state !== 'current' || step.key === 'delivered') return false
    if (step.daysToPlanned != null) return step.daysToPlanned < 0
    return step.key === 'finished' && Boolean(deliveryInfo?.late)
  }

  const edge = `calc(100% / ${count * 2})`
  const fillRatio = count > 1 ? Math.max(0, lastDoneIndex) / (count - 1) : 0

  // ── السطر العلوي: أين الطلب الآن ──
  const currentOverdue = Boolean(current && stepOverdue(current))
  const isReady = current?.key === 'delivered'
  const readyNotified = Boolean(order.admin_confirmed || dayKeyOf(order.ready_whatsapp_sent_at))

  let headline: React.ReactNode
  if (!current) {
    headline = (
      <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-extrabold text-violet-700">
        <PackageCheck className="h-4 w-4 shrink-0" />
        <span className="truncate">{tr('تم التسليم', 'Delivered', 'डिलीवर हो गया')}</span>
      </span>
    )
  } else if (isReady) {
    headline = (
      <span className={`flex min-w-0 items-center gap-1.5 text-[13px] font-extrabold ${readyNotified ? 'text-emerald-700' : 'text-amber-700'}`}>
        <span className={`h-2 w-2 shrink-0 rounded-full ${readyNotified ? 'bg-emerald-500' : 'bg-amber-500'}`} aria-hidden />
        <span className="truncate">
          {readyNotified ? tr('جاهز — بانتظار الزبونة', 'Ready — awaiting pickup', 'तैयार — ग्राहक का इंतज़ार') : tr('جاهز — لم تُبلَّغ الزبونة', 'Ready — not notified', 'तैयार — ग्राहक को नहीं बताया')}
        </span>
      </span>
    )
  } else {
    const rel = current.daysToPlanned != null ? relativeInfo(current.daysToPlanned, tr) : null
    headline = (
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
          <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${currentOverdue ? 'bg-red-400' : 'bg-pink-400'}`} />
          <span className={`relative inline-flex h-2 w-2 rounded-full ${currentOverdue ? 'bg-red-500' : 'bg-pink-500'}`} />
        </span>
        <span className={`truncate text-[13px] font-extrabold ${currentOverdue ? 'text-red-700' : 'text-slate-800'}`}>{full(current.key)}</span>
        {rel ? <span className={`shrink-0 rounded-full px-1.5 py-px text-[10.5px] font-bold ${rel.tone}`}>{rel.text}</span> : null}
      </span>
    )
  }

  // ── عدّاد التسليم (حتى يُسلَّم الطلب) ──
  const due = deliveryStep.daysToPlanned
  const deliveryChip = current && due != null && deliveryInfo ? (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${
        deliveryInfo.late && !isReady
          ? 'bg-red-50 text-red-700 ring-1 ring-red-200'
          : deliveryInfo.warn && !isReady
            ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
            : 'bg-white/90 text-pink-700 ring-1 ring-pink-200'
      }`}
      title={`${tr('موعد التسليم', 'Delivery date', 'डिलीवरी की तारीख')}: ${fullDate(deliveryStep.plannedKey)}`}
    >
      <Truck className="h-3.5 w-3.5" />
      <span className="tabular-nums" dir="ltr">{shortDate(deliveryStep.plannedKey, currentYear)}</span>
      {!isReady || due >= 0 ? (
        <span className="opacity-80">
          {due < 0
            ? deliveryInfo.text
            : due === 0 ? tr('اليوم', 'today', 'आज')
            : due === 1 ? tr('غداً', 'tomorrow', 'कल')
            : daysWord(due, tr)}
        </span>
      ) : null}
    </span>
  ) : null

  return (
    <div
      ref={rootRef}
      onClick={onClick}
      className={`rounded-2xl px-2.5 pb-2 pt-2.5 ${
        surface === 'white'
          ? 'bg-white/90 ring-1 ring-slate-900/[0.06] shadow-[0_1px_2px_rgba(15,23,42,0.04)]'
          : 'border border-pink-100/80 bg-gradient-to-br from-pink-50/70 via-white to-purple-50/50'
      } ${onClick ? 'cursor-pointer' : ''} ${className}`}
    >
      <div className="mb-2.5 flex items-center justify-between gap-2 px-0.5">
        {headline}
        {deliveryChip}
      </div>

      <ol className="relative grid" style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }} aria-label={tr('مراحل الطلب', 'Order stages', 'ऑर्डर के चरण')}>
        <span aria-hidden className="absolute top-[8px] h-[3px] rounded-full bg-slate-200/90" style={{ insetInlineStart: edge, insetInlineEnd: edge }} />
        <span
          aria-hidden
          className="absolute top-[8px] h-[3px] rounded-full"
          style={{
            insetInlineStart: edge,
            width: `calc((100% - 100% / ${count}) * ${fillRatio})`,
            background: `linear-gradient(to ${isRtl ? 'left' : 'right'}, #ec4899, #9333ea)`,
          }}
        />
        {steps.map(step => {
          const isDone = step.state === 'done'
          const isCurrent = step.state === 'current'
          const overdue = stepOverdue(step)
          const dateKey = isDone ? step.doneKey : step.plannedKey
          const title = isDone
            ? (step.doneKey ? `${full(step.key)}: ${fullDate(step.doneKey)}` : `${full(step.key)} — ${tr('انتهت بلا توقيت مسجّل', 'done, time not recorded', 'पूरा, समय दर्ज नहीं')}`)
            : step.plannedKey ? `${full(step.key)}: ${fullDate(step.plannedKey)}` : full(step.key)
          return (
            <li key={step.key} className="relative flex min-w-0 flex-col items-center text-center" title={title} aria-current={isCurrent ? 'step' : undefined}>
              <span
                className={`relative z-10 grid h-[19px] w-[19px] place-items-center rounded-full ${
                  isDone
                    ? step.doneKey
                      ? 'bg-gradient-to-br from-pink-500 to-purple-600 text-white'
                      : 'bg-pink-200 text-pink-700'
                    : isCurrent
                      ? overdue
                        ? 'border-2 border-red-500 bg-white ring-[3px] ring-red-100'
                        : 'border-2 border-pink-500 bg-white ring-[3px] ring-pink-100'
                      : 'border-2 border-slate-200 bg-white'
                }`}
              >
                {isDone ? (
                  <Check className="h-3 w-3" strokeWidth={3.5} />
                ) : isCurrent ? (
                  <span className={`h-[7px] w-[7px] rounded-full ${overdue ? 'bg-red-500' : 'bg-pink-500'}`} />
                ) : null}
              </span>
              <span className={`mt-1 w-full truncate px-px text-[10.5px] font-bold leading-[14px] ${
                isDone ? 'text-slate-600' : isCurrent ? (overdue ? 'text-red-700' : 'text-pink-700') : 'text-slate-400'
              }`}>
                {short(step.key)}
              </span>
              <span dir="ltr" className={`text-[9.5px] font-semibold leading-3 tabular-nums ${
                isCurrent ? (overdue ? 'text-red-600' : 'text-pink-600') : 'text-slate-400'
              }`}>
                {dateKey ? shortDate(dateKey, currentYear) : ' '}
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
