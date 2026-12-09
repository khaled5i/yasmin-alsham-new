'use client'

/**
 * «اختبارات تنتظرك» — لصاحب مرحلة الاختبار (مدير الورشة) فوق قائمة الطلبات.
 * المرحلة 4 من docs/quality-supervisor/PLAN.md: القاعدة تحسب ما ينتظر اختباراً الآن
 * (quality_alerts('mine'))، وهنا تُعرض مرتبة بالأهم مع زر «اختبر الآن».
 * الفستان المنتهي يخرج من قائمة الطلبات، فهذا الشريط هو طريق اختباره النهائي.
 */
import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, ChevronDown, ClipboardCheck, Clock, Loader2, Lock } from 'lucide-react'
import { useTranslation } from '@/hooks/useTranslation'
import { qualityAlertsService, type QualityWaitingItem } from '@/lib/services/quality-alerts-service'
import type { OrderQualityReviewStage } from '@/types/order-quality-review'

const REFRESH_MS = 5 * 60_000
const COLLAPSED_ROWS = 3

/** عاجل = موعده اليوم أو فات (النهائي: التسليم غداً أو أقرب). */
function isUrgent(item: QualityWaitingItem): boolean {
  const late = item.days_late
  if (late === null) return false
  if (item.kind === 'final_dress') return late >= -1
  if (item.kind === 'second_proof_not_ready') return false
  return late >= 0
}

export default function QualityAlertsStrip({ onStartTest, refreshKey = 0, className = '' }: {
  /** يفتح اختبار هذا الطلب (الصفحة تجلب الطلب إن لم يكن في قائمتها). */
  onStartTest: (orderId: string, stage: OrderQualityReviewStage) => void | Promise<void>
  /** يتغيّر بعد حفظ اختبار ⇒ إعادة تحميل. */
  refreshKey?: number
  className?: string
}) {
  const { tr, isArabic } = useTranslation()
  const [items, setItems] = useState<QualityWaitingItem[]>([])
  const [expanded, setExpanded] = useState(false)
  const [openingKey, setOpeningKey] = useState<string | null>(null)

  const load = useCallback(async () => {
    setItems(await qualityAlertsService.getMine())
  }, [])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), REFRESH_MS)
    const onVisible = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [load, refreshKey])

  if (items.length === 0) return null

  const urgentCount = items.filter(isUrgent).length
  const visible = expanded ? items : items.slice(0, COLLAPSED_ROWS)

  const dueLabel = (item: QualityWaitingItem): string | null => {
    const late = item.days_late
    if (late === null) return null
    if (late === 0) return tr('الموعد اليوم', 'Due today')
    if (late === 1) return tr('الموعد كان أمس', 'Was due yesterday')
    if (late > 1) return `${tr('فات الموعد بأيام:', 'Days overdue:')} ${late}`
    if (late === -1) return tr('الموعد غداً', 'Due tomorrow')
    return `${tr('باقي أيام:', 'Days left:')} ${-late}`
  }

  const headline = (item: QualityWaitingItem): string => {
    switch (item.kind) {
      case 'second_proof_ready':
        return tr('البروفا الثانية جاهزة والاختبار لم يُعمل', 'Second proof is ready and not tested yet')
      case 'final_dress':
        return tr('فستان منتهٍ بلا اختبار نهائي', 'Finished dress without a final test')
      case 'first_proof':
        return tr('بروفا أولى بلا اختبار', 'First proof without a test')
      default:
        return tr('البروفا الثانية لم يعلّمها الخياط جاهزة', 'The tailor has not marked the second proof ready')
    }
  }

  const start = async (item: QualityWaitingItem) => {
    setOpeningKey(item.key)
    try {
      await onStartTest(item.order_id, item.stage)
    } finally {
      setOpeningKey(null)
    }
  }

  return (
    <section
      dir={isArabic ? 'rtl' : 'ltr'}
      className={`rounded-2xl border-2 bg-white p-4 shadow-sm ${urgentCount > 0 ? 'border-red-300' : 'border-amber-300'} ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-black text-slate-900">
          <ClipboardCheck className={`h-5 w-5 ${urgentCount > 0 ? 'text-red-600' : 'text-amber-600'}`} />
          {tr('اختبارات تنتظرك', 'Tests waiting for you')}
          <span className="rounded-full bg-slate-900 px-2.5 py-0.5 text-xs font-black text-white tabular-nums">{items.length}</span>
        </h2>
        {urgentCount > 0 ? (
          <span className="flex items-center gap-1.5 rounded-full bg-red-100 px-3 py-1 text-xs font-black text-red-800">
            <AlertTriangle className="h-3.5 w-3.5" />
            {tr('موعدها اليوم أو فات:', 'Due today or overdue:')} {urgentCount}
          </span>
        ) : null}
      </div>

      <ul className="mt-3 space-y-2">
        {visible.map(item => {
          const urgent = isUrgent(item)
          const notReady = item.kind === 'second_proof_not_ready'
          const due = dueLabel(item)
          return (
            <li
              key={item.key}
              className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-3 py-2.5 ${
                urgent ? 'border-red-200 bg-red-50/60' : notReady ? 'border-stone-200 bg-stone-50' : 'border-amber-200 bg-amber-50/50'
              }`}
            >
              <div className="min-w-0 flex-1">
                <p className="text-sm font-black leading-6 text-slate-900">{headline(item)}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                  <span className="font-mono font-bold text-slate-800">#{item.order_number || '—'}</span>
                  {item.client_name ? <span className="font-semibold">{item.client_name}</span> : null}
                  {item.tailor ? <span>{tr('الخياط', 'Tailor')}: {item.tailor}</span> : null}
                  {due ? (
                    <span className={`flex items-center gap-1 rounded-full px-2 py-0.5 font-bold ${urgent ? 'bg-red-100 text-red-800' : 'bg-white text-slate-700 ring-1 ring-stone-200'}`}>
                      <Clock className="h-3 w-3" />{due}
                    </span>
                  ) : null}
                  {item.review_status === 'failed' ? (
                    <span className="rounded-full bg-red-100 px-2 py-0.5 font-bold text-red-800">
                      {tr('آخر اختبار فشل: أعد الاختبار', 'Last test failed: repeat the test')}
                    </span>
                  ) : null}
                  {item.marked_late ? (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 font-bold text-amber-900">
                      {tr('الخياط قال إنها متأخرة', 'The tailor said it is late')}
                    </span>
                  ) : null}
                </p>
              </div>
              {notReady ? (
                <p className="flex max-w-full items-center gap-1.5 text-xs font-bold leading-5 text-slate-700 sm:max-w-[16rem]">
                  <Lock className="h-3.5 w-3.5 flex-none text-slate-500" />
                  {tr('اطلب من الخياط أن يضغط «البروفا الثانية جاهزة»', 'Ask the tailor to press "Second proof ready"')}
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => void start(item)}
                  disabled={openingKey !== null}
                  className={`flex flex-none items-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-black text-white transition disabled:opacity-60 ${
                    urgent ? 'bg-red-600 hover:bg-red-700' : 'bg-[#6f2034] hover:bg-[#541827]'
                  }`}
                >
                  {openingKey === item.key ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardCheck className="h-4 w-4" />}
                  {tr('اختبر الآن', 'Test now')}
                </button>
              )}
            </li>
          )
        })}
      </ul>

      {items.length > COLLAPSED_ROWS ? (
        <button
          type="button"
          onClick={() => setExpanded(value => !value)}
          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 transition hover:bg-stone-50"
        >
          <ChevronDown className={`h-4 w-4 transition ${expanded ? 'rotate-180' : ''}`} />
          {expanded ? tr('إخفاء', 'Hide') : `${tr('عرض الكل', 'Show all')} (${items.length})`}
        </button>
      ) : null}
    </section>
  )
}
