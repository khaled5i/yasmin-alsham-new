'use client'

/**
 * شريط مراحل الطلب داخل بطاقة الحالة في نافذة تفاصيل الطلب الحديثة.
 * المواعيد (البروفا/التسليم) صارت جزءاً من الشريط نفسه بدل بطاقات منفصلة.
 * المنطق في src/lib/order-progress.ts.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { Check, CheckCheck, Clock, MessageCircle, Truck } from 'lucide-react'
import { buildOrderProgress, dayKeyOf, type OrderProgressInput, type ProgressStep, type ProgressStepKey } from '@/lib/order-progress'

type Tr = (ar: string, en: string, hi?: string) => string

export interface OrderProgressTrackOrder extends OrderProgressInput {
  admin_confirmed?: boolean | null
  ready_whatsapp_sent_at?: string | null
}

function shortDate(key: string | null, currentYear: number): string {
  if (!key) return ''
  const [y, m, d] = key.split('-')
  return Number(y) === currentYear ? `${d}/${m}` : `${d}/${m}/${y}`
}

function fullDate(key: string | null): string {
  if (!key) return ''
  const [y, m, d] = key.split('-')
  return `${d}/${m}/${y}`
}

function daysWord(count: number, tr: Tr): string {
  if (count === 1) return tr('يوم', '1 day', '1 दिन')
  if (count === 2) return tr('يومين', '2 days', '2 दिन')
  return tr(`${count} ${count <= 10 ? 'أيام' : 'يوم'}`, `${count} days`, `${count} दिन`)
}

/** نص المدة النسبية + لونها للموعد القادم/الفائت. */
function relativeInfo(days: number, tr: Tr): { text: string; tone: string } {
  if (days < 0) return { text: tr(`متأخر ${daysWord(-days, tr)}`, `${-days} day${days === -1 ? '' : 's'} late`, `${-days} दिन देर`), tone: 'bg-red-100 text-red-700' }
  if (days === 0) return { text: tr('اليوم', 'Today', 'आज'), tone: 'bg-pink-100 text-pink-700' }
  if (days === 1) return { text: tr('غداً', 'Tomorrow', 'कल'), tone: 'bg-purple-100 text-purple-700' }
  return { text: tr(`بعد ${daysWord(days, tr)}`, `in ${days} days`, `${days} दिन में`), tone: 'bg-slate-100 text-slate-700' }
}

export default function OrderProgressTrack({ order, tr }: { order: OrderProgressTrackOrder; tr: Tr }) {
  // اتجاه الشريط يتبع اتجاه الصفحة الفعلي (العربي يمين←يسار)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [isRtl, setIsRtl] = useState(true)
  useLayoutEffect(() => {
    if (rootRef.current) setIsRtl(getComputedStyle(rootRef.current).direction === 'rtl')
  }, [])
  const progress = buildOrderProgress(order)
  const { steps, lastDoneIndex, current } = progress
  const count = steps.length
  const currentYear = new Date().getFullYear()
  const hasSecond = steps.some(step => step.key === 'second_proof')

  const shortLabel = (key: ProgressStepKey): string => {
    switch (key) {
      case 'received': return tr('الاستلام', 'Received', 'प्राप्त')
      case 'cut': return tr('القص', 'Cutting', 'कटिंग')
      case 'first_proof': return hasSecond ? tr('بروفا 1', 'Proof 1', 'प्रूफ़ 1') : tr('البروفا', 'Proof', 'प्रूफ़')
      case 'second_proof': return tr('بروفا 2', 'Proof 2', 'प्रूफ़ 2')
      case 'finished': return tr('الإنهاء', 'Finished', 'पूरा')
      case 'delivered': return tr('التسليم', 'Delivery', 'डिलीवरी')
    }
  }
  const fullLabel = (key: ProgressStepKey): string => {
    switch (key) {
      case 'cut': return tr('القص', 'Cutting', 'कटिंग')
      case 'first_proof': return hasSecond ? tr('البروفا الأولى', 'First proof', 'पहला प्रूफ़') : tr('البروفا', 'Proof', 'प्रूफ़')
      case 'second_proof': return tr('البروفا الثانية', 'Second proof', 'दूसरा प्रूफ़')
      case 'finished': return tr('إنهاء الفستان', 'Finishing the dress', 'ड्रेस पूरी करना')
      case 'delivered': return tr('استلام الزبونة', 'Customer pickup', 'ग्राहक को डिलीवरी')
      default: return shortLabel(key)
    }
  }

  const deliveryStep = steps.find(step => step.key === 'delivered') as ProgressStep
  /** موعد المرحلة الفعلي: «الإنهاء» بلا موعد خاص فموعده موعد التسليم */
  const deadlineDays = (step: ProgressStep): number | null =>
    step.daysToPlanned ?? (step.key === 'finished' ? deliveryStep.daysToPlanned : null)
  const currentOverdue = Boolean(current && (deadlineDays(current) ?? 0) < 0)
  // خط التقدم بين مركز أول نقطة ومركز آخر نقطة
  const edge = `calc(100% / ${count * 2})`
  const fillRatio = count > 1 ? Math.max(0, lastDoneIndex) / (count - 1) : 0

  // ── سطر الملخص تحت الشريط ──
  let summary: React.ReactNode = null
  if (!current) {
    const deliveredKey = deliveryStep.doneKey
    summary = (
      <p className="flex min-w-0 items-center gap-1.5 font-bold text-violet-700">
        <CheckCheck className="h-4 w-4 shrink-0" />
        <span className="truncate">{tr('سُلّم للزبونة', 'Delivered to the customer', 'ग्राहक को सौंप दिया')}{deliveredKey ? ` · ${fullDate(deliveredKey)}` : ''}</span>
      </p>
    )
  } else if (current.key === 'delivered') {
    const readyAt = dayKeyOf(order.ready_whatsapp_sent_at)
    const notified = Boolean(order.admin_confirmed || readyAt)
    summary = (
      <p className={`flex min-w-0 items-center gap-1.5 font-bold ${notified ? 'text-emerald-700' : 'text-amber-700'}`}>
        {notified ? <MessageCircle className="h-4 w-4 shrink-0" /> : <Clock className="h-4 w-4 shrink-0" />}
        <span className="truncate">
          {notified
            ? `${tr('جاهز — أُبلغت الزبونة', 'Ready — customer notified', 'तैयार — ग्राहक को बता दिया')}${readyAt ? ` · ${shortDate(readyAt, currentYear)}` : ''}`
            : tr('جاهز — لم تُبلَّغ الزبونة بعد', 'Ready — customer not notified yet', 'तैयार — ग्राहक को अभी नहीं बताया')}
        </span>
      </p>
    )
  } else {
    summary = (
      <p className={`flex min-w-0 items-center gap-1.5 font-bold ${currentOverdue ? 'text-red-700' : 'text-slate-700'}`}>
        <span className={`h-2 w-2 shrink-0 rounded-full ${currentOverdue ? 'bg-red-500' : 'bg-pink-500'}`} aria-hidden />
        <span className="truncate">
          <span className="font-semibold text-slate-500">{tr('الآن', 'Now', 'अभी')}: </span>
          {fullLabel(current.key)}
          {current.plannedKey ? <> · <span className="tabular-nums" dir="ltr">{shortDate(current.plannedKey, currentYear)}</span></> : null}
        </span>
        {current.daysToPlanned != null ? (
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${relativeInfo(current.daysToPlanned, tr).tone}`}>
            {relativeInfo(current.daysToPlanned, tr).text}
          </span>
        ) : null}
      </p>
    )
  }
  // عدّاد التسليم ظاهر دائماً ما لم يُسلَّم الطلب (وما لم يكن هو المرحلة الحالية بنفسه)
  const deliveryCountdown = current && current.key !== 'delivered' && deliveryStep.daysToPlanned != null ? (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-pink-200 bg-white px-2 py-0.5 text-[11px] font-bold text-pink-700">
      <Truck className="h-3.5 w-3.5" />
      <span className="tabular-nums" dir="ltr">{shortDate(deliveryStep.plannedKey, currentYear)}</span>
      <span className={`rounded-full px-1.5 ${relativeInfo(deliveryStep.daysToPlanned, tr).tone}`}>{relativeInfo(deliveryStep.daysToPlanned, tr).text}</span>
    </span>
  ) : current?.key === 'delivered' && deliveryStep.daysToPlanned != null ? (
    // الفستان جاهز: مرور الموعد تأخير من الزبونة لا من المحل، فلا أحمر
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${deliveryStep.daysToPlanned < 0 ? 'bg-slate-100 text-slate-600' : relativeInfo(deliveryStep.daysToPlanned, tr).tone}`}>
      {tr('موعد التسليم', 'Due', 'डिलीवरी')} <span className="tabular-nums" dir="ltr">{shortDate(deliveryStep.plannedKey, currentYear)}</span> ·{' '}
      {deliveryStep.daysToPlanned < 0
        ? tr(`مضى ${daysWord(-deliveryStep.daysToPlanned, tr)}`, `${-deliveryStep.daysToPlanned} days ago`, `${-deliveryStep.daysToPlanned} दिन पहले`)
        : relativeInfo(deliveryStep.daysToPlanned, tr).text}
    </span>
  ) : null

  return (
    <div ref={rootRef} className="mt-3 rounded-xl border border-white bg-white/75 px-1.5 pb-2 pt-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:px-3">
      <ol className="relative grid" style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }} aria-label={tr('مراحل الطلب', 'Order stages', 'ऑर्डर के चरण')}>
        {/* المسار + الجزء المنجز */}
        <span aria-hidden className="absolute top-[13px] h-1 rounded-full bg-slate-200" style={{ insetInlineStart: edge, insetInlineEnd: edge }} />
        <span
          aria-hidden
          className="absolute top-[13px] h-1 rounded-full transition-[width] duration-700 ease-out"
          style={{
            insetInlineStart: edge,
            width: `calc((100% - 100% / ${count}) * ${fillRatio})`,
            // وردي عند البداية ← بنفسجي باتجاه التقدم (البداية يمين في العربي)
            background: `linear-gradient(to ${isRtl ? 'left' : 'right'}, #ec4899, #9333ea)`,
          }}
        />
        {steps.map(step => {
          const isCurrent = step.state === 'current'
          const isDone = step.state === 'done'
          const overdue = isCurrent && (deadlineDays(step) ?? 0) < 0
          const dateKey = isDone ? step.doneKey : step.plannedKey
          const title = isDone
            ? (step.doneKey ? `${fullLabel(step.key)}: ${fullDate(step.doneKey)}` : `${fullLabel(step.key)} — ${tr('انتهت بلا توقيت مسجّل', 'done, time not recorded', 'पूरा, समय दर्ज नहीं')}`)
            : step.plannedKey ? `${fullLabel(step.key)}: ${fullDate(step.plannedKey)}` : fullLabel(step.key)
          return (
            <li key={step.key} className="relative flex min-w-0 flex-col items-center text-center" title={title} aria-current={isCurrent ? 'step' : undefined}>
              <span
                className={`relative z-10 grid h-7 w-7 place-items-center rounded-full transition-colors ${
                  isDone
                    ? step.doneKey
                      ? 'bg-gradient-to-br from-pink-500 to-purple-600 text-white shadow-sm shadow-pink-500/30'
                      : 'bg-pink-200 text-pink-700'
                    : isCurrent
                      ? overdue
                        ? 'border-2 border-red-500 bg-white ring-4 ring-red-100'
                        : 'border-2 border-pink-500 bg-white ring-4 ring-pink-100'
                      : 'border-2 border-slate-200 bg-white'
                }`}
              >
                {isDone ? (
                  <Check className="h-4 w-4" strokeWidth={3} />
                ) : isCurrent ? (
                  <span className="relative flex h-2.5 w-2.5">
                    <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${overdue ? 'bg-red-400' : 'bg-pink-400'}`} />
                    <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${overdue ? 'bg-red-500' : 'bg-pink-500'}`} />
                  </span>
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-slate-300" />
                )}
              </span>
              <span
                className={`mt-1.5 w-full truncate px-0.5 text-[11px] font-extrabold leading-4 ${
                  isDone ? 'text-slate-700' : isCurrent ? (overdue ? 'text-red-700' : 'text-pink-700') : 'text-slate-400'
                }`}
              >
                {shortLabel(step.key)}
              </span>
              <span
                dir="ltr"
                className={`text-[10px] font-bold leading-4 tabular-nums ${
                  isDone ? 'text-slate-500' : isCurrent ? (overdue ? 'text-red-600' : 'text-pink-600') : 'text-slate-400'
                }`}
              >
                {dateKey ? shortDate(dateKey, currentYear) : isDone ? '✓' : ' '}
              </span>
            </li>
          )
        })}
      </ol>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-t border-slate-100 px-1 pt-2 text-xs">
        {summary}
        {deliveryCountdown}
      </div>
    </div>
  )
}
