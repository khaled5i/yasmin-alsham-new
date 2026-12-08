'use client'

import { useState } from 'react'
import { motion } from 'framer-motion'
import { BarChart3, ChevronDown, RotateCw, Scissors, Shirt } from 'lucide-react'
import { ARABIC_MONTHS } from '@/lib/worker-alteration-stats'
import type { WorkerMonthPoint, WorkerMonthlyStats } from '@/lib/worker-monthly-stats'
import { useMyMonthlyStats } from './use-worker-monthly-stats'

type Language = 'ar' | 'en' | 'hi'

const VISIBLE_MONTHS = 5

const HI_MONTHS = ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर']
const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function monthLabel(key: string, language: Language): string {
  const index = Number(key.split('-')[1]) - 1
  const year = key.split('-')[0]
  const name = language === 'ar' ? ARABIC_MONTHS[index] : language === 'hi' ? HI_MONTHS[index] : EN_MONTHS[index]
  return `${name || key} ${year}`
}

const TEXT = {
  ar: {
    title: 'إحصائياتي',
    thisMonth: 'هذا الشهر',
    dresses: 'فساتين خلّصتها',
    alterations: 'تعديلات',
    previous: 'الأشهر الماضية',
    dressUnit: 'فستان',
    alterationUnit: 'تعديل',
    showAll: 'عرض كل الأشهر',
    showLess: 'عرض أقل',
    empty: 'لسا ما في فساتين خلّصتها.',
    error: 'ما قدرنا نجيب الإحصائيات',
    retry: 'حاول مرة ثانية',
  },
  en: {
    title: 'My statistics',
    thisMonth: 'This month',
    dresses: 'Dresses finished',
    alterations: 'Alterations',
    previous: 'Previous months',
    dressUnit: 'dresses',
    alterationUnit: 'alterations',
    showAll: 'Show all months',
    showLess: 'Show less',
    empty: 'No finished dresses yet.',
    error: 'Could not load the statistics',
    retry: 'Try again',
  },
  hi: {
    title: 'मेरे आँकड़े',
    thisMonth: 'यह महीना',
    dresses: 'पूरी की गई ड्रेस',
    alterations: 'बदलाव',
    previous: 'पिछले महीने',
    dressUnit: 'ड्रेस',
    alterationUnit: 'बदलाव',
    showAll: 'सभी महीने देखें',
    showLess: 'कम दिखाएँ',
    empty: 'अभी कोई ड्रेस पूरी नहीं हुई।',
    error: 'आँकड़े लोड नहीं हो सके',
    retry: 'फिर से कोशिश करें',
  },
} as const

type Text = (typeof TEXT)[Language]

/**
 * «إحصائياتي» في لوحة الخياط نفسه — مبسّطة للعمال: رقمان كبيران لهذا الشهر
 * (فساتين خلّصها + تعديلات)، ثم قائمة الأشهر الماضية بشريط بسيط لكل شهر.
 */
export default function WorkerMonthlyStatsSection({ userId, language }: { userId: string; language: Language }) {
  const { data, loading, error, retry } = useMyMonthlyStats({ userId, enabled: !!userId })
  const text = TEXT[language]

  return (
    <motion.section
      initial={{ opacity: 0, y: 30 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, delay: 0.2 }}
      aria-labelledby="my-stats-title"
      dir={language === 'ar' ? 'rtl' : 'ltr'}
      className="mt-6 rounded-2xl border border-pink-100 bg-white/80 p-4 backdrop-blur-sm sm:p-6"
    >
      <h3 id="my-stats-title" className="mb-4 flex items-center gap-2 text-xl font-black text-gray-800 sm:text-2xl">
        <BarChart3 className="h-6 w-6 flex-shrink-0 text-pink-600" />
        {text.title}
      </h3>

      {error && !data ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-700">
          <p className="font-bold">{text.error}</p>
          <button
            type="button"
            onClick={retry}
            className="mt-3 inline-flex h-11 items-center gap-2 rounded-xl border border-red-200 bg-white px-4 font-bold"
          >
            <RotateCw className="h-4 w-4" /> {text.retry}
          </button>
        </div>
      ) : loading || !data ? (
        <div className="space-y-3" aria-busy="true">
          <div className="grid grid-cols-2 gap-3">
            <div className="h-28 animate-pulse rounded-2xl bg-slate-50" />
            <div className="h-28 animate-pulse rounded-2xl bg-slate-50" />
          </div>
          <div className="h-32 animate-pulse rounded-2xl bg-slate-50" />
        </div>
      ) : data.months.length === 0 ? (
        <p className="rounded-xl bg-slate-50 px-4 py-6 text-center text-base text-slate-500">{text.empty}</p>
      ) : (
        <StatsBody data={data} language={language} text={text} />
      )}
    </motion.section>
  )
}

// ============================================================================

function StatsBody({ data, language, text }: { data: WorkerMonthlyStats; language: Language; text: Text }) {
  const [showAll, setShowAll] = useState(false)
  const current = data.months[data.months.length - 1]
  const previous = data.months.slice(0, -1).reverse()
  const visible = showAll ? previous : previous.slice(0, VISIBLE_MONTHS)
  const max = Math.max(1, ...previous.map((point) => point.orders))

  return (
    <div className="space-y-5">
      {/* هذا الشهر: رقمان كبيران */}
      <div>
        <p className="mb-2 text-sm font-bold text-slate-500">
          {text.thisMonth} — {monthLabel(current.month, language)}
        </p>
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-2xl border-2 border-pink-200 bg-pink-50 px-3 py-4 text-center">
            <p className="flex items-center justify-center gap-1.5 text-sm font-bold text-pink-700">
              <Shirt className="h-4 w-4 shrink-0" /> {text.dresses}
            </p>
            <p className="mt-1 text-5xl font-black tabular-nums text-slate-950">{current.orders}</p>
          </div>
          <div className="rounded-2xl border-2 border-violet-200 bg-violet-50 px-3 py-4 text-center">
            <p className="flex items-center justify-center gap-1.5 text-sm font-bold text-violet-700">
              <Scissors className="h-4 w-4 shrink-0" /> {text.alterations}
            </p>
            <p className="mt-1 text-5xl font-black tabular-nums text-slate-950">{current.alterations ?? '—'}</p>
          </div>
        </div>
      </div>

      {/* الأشهر الماضية: سطر لكل شهر مع شريط بسيط */}
      {previous.length > 0 && (
        <div>
          <h4 className="mb-2 text-base font-black text-slate-800">{text.previous}</h4>
          <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-100">
            {visible.map((point) => (
              <MonthRow key={point.month} point={point} max={max} language={language} text={text} />
            ))}
          </ul>
          {previous.length > VISIBLE_MONTHS && (
            <button
              type="button"
              aria-expanded={showAll}
              onClick={() => setShowAll((value) => !value)}
              className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
            >
              {showAll ? text.showLess : text.showAll}
              <ChevronDown className={`h-4 w-4 transition-transform ${showAll ? 'rotate-180' : ''}`} />
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function MonthRow({ point, max, language, text }: { point: WorkerMonthPoint; max: number; language: Language; text: Text }) {
  const width = point.orders > 0 ? Math.max(4, Math.round((point.orders / max) * 100)) : 0
  return (
    <li className="px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-bold text-slate-800">{monthLabel(point.month, language)}</span>
        <span className="whitespace-nowrap text-base font-black tabular-nums text-slate-900">
          {point.orders} <span className="text-sm font-bold text-slate-500">{text.dressUnit}</span>
        </span>
      </div>
      <div className="mt-2 flex items-center gap-3">
        <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-100">
          {width > 0 ? (
            <motion.div
              initial={{ width: 0 }}
              animate={{ width: `${width}%` }}
              transition={{ duration: 0.5 }}
              className="h-full rounded-full bg-pink-500"
            />
          ) : null}
        </div>
        {point.alterations != null ? (
          <span className="whitespace-nowrap text-xs font-bold tabular-nums text-violet-700">
            {point.alterations} {text.alterationUnit}
          </span>
        ) : null}
      </div>
    </li>
  )
}
