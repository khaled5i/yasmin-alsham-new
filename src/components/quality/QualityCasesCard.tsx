'use client'

/**
 * «عندك سؤال» — للمختبِر (مدير الورشة) فوق قائمة الطلبات.
 * المرحلة 5 من docs/quality-supervisor/PLAN.md: الاستقبال سجّل تعديلاً على فستان اختبرتَه وسجّلتَه
 * «ناجح» ⇒ يصلك سؤال هنا ويبقى حتى تجيب. الجواب يذهب للمالك (مع ترجمته وتقييم الذكاء).
 * رسالة التعريف تظهر مرة واحدة لكل شخص.
 */
import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, HelpCircle, Loader2, MessageSquareWarning, Send } from 'lucide-react'
import toast from 'react-hot-toast'
import { useTranslation } from '@/hooks/useTranslation'
import { qualityCasesService, type QualityMyCase } from '@/lib/services/quality-cases-service'

const REFRESH_MS = 5 * 60_000
const MIN_ANSWER_CHARS = 5

const shortDate = (iso: string | null) => {
  if (!iso) return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

export default function QualityCasesCard({ className = '' }: { className?: string }) {
  const { tr, language, isArabic } = useTranslation()
  const [items, setItems] = useState<QualityMyCase[]>([])
  const [introPending, setIntroPending] = useState(false)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [sendingId, setSendingId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const result = await qualityCasesService.getMine()
    setItems(result.items)
    setIntroPending(result.intro_pending)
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
  }, [load])

  if (items.length === 0 && !introPending) return null

  const stageLabel = (item: QualityMyCase) =>
    item.stage === 'final_dress' ? tr('الفستان النهائي', 'Final dress') : tr('البروفا الثانية', 'Second proof')

  const questionOf = (item: QualityMyCase): string => {
    const written = language === 'ar' ? item.question_ar : language === 'hi' ? item.question_hi : item.question_en
    return written?.trim() || tr(
      'اختبرتَ هذا الفستان وسجّلتَ أن الاختبار ناجح. بعدها سجّل الاستقبال التعديل المكتوب تحت. ما الذي حصل؟ ولماذا لم يظهر في الاختبار؟',
      'You tested this dress and recorded the test as passed. After that, reception recorded the alteration below. What happened, and why did the test not catch it?',
    )
  }

  const alterationOf = (item: QualityMyCase): string =>
    (language === 'hi' ? item.alteration_text_hi?.trim() : '') || item.alteration_text?.trim() || tr('بلا نص مكتوب', 'No written text')

  const acknowledgeIntro = async () => {
    setIntroPending(false)
    await qualityCasesService.ackIntro()
  }

  const send = async (item: QualityMyCase, notMine: boolean) => {
    const text = (answers[item.id] ?? '').trim()
    if (text.length < MIN_ANSWER_CHARS) {
      toast.error(notMine
        ? tr('اكتب السبب أولاً', 'Write the reason first')
        : tr('اكتب جوابك أولاً', 'Write your answer first'))
      return
    }
    setSendingId(item.id)
    const { error } = await qualityCasesService.answer(item.id, text, notMine)
    setSendingId(null)
    if (error && !error.includes('case_not_open')) {
      toast.error(error.includes('answer_too_short')
        ? tr('اكتب جوابك أولاً', 'Write your answer first')
        : tr('تعذّر إرسال الجواب، حاول مرة أخرى', 'Could not send the answer, try again'))
      return
    }
    toast.success(tr('وصل جوابك للإدارة', 'Your answer reached the management'))
    setAnswers(current => {
      const next = { ...current }
      delete next[item.id]
      return next
    })
    void load()
  }

  return (
    <section dir={isArabic ? 'rtl' : 'ltr'} className={`space-y-3 ${className}`}>
      {introPending ? (
        <div className="rounded-2xl border-2 border-sky-300 bg-sky-50 p-4 shadow-sm">
          <p className="flex items-center gap-2 text-base font-black text-slate-900">
            <HelpCircle className="h-5 w-5 text-sky-700" />
            {tr('نظام أسئلة الجودة', 'Quality questions')}
          </p>
          <p className="mt-2 text-sm font-semibold leading-7 text-slate-800">
            {tr(
              'من اليوم النظام يراجع كل طلب تلقائياً. أي تعديل يسجّله الاستقبال بعد اختبار ناجح يوصلك عنه سؤال هنا، ولازم تجاوب عليه.',
              'From today the system reviews every order automatically. Any alteration reception records after a passed test will reach you here as a question, and you must answer it.',
            )}
          </p>
          <button
            type="button"
            onClick={() => void acknowledgeIntro()}
            className="mt-3 flex items-center gap-1.5 rounded-xl bg-sky-700 px-4 py-2.5 text-sm font-black text-white transition hover:bg-sky-800"
          >
            <CheckCircle2 className="h-4 w-4" />
            {tr('فهمت', 'Understood')}
          </button>
        </div>
      ) : null}

      {items.length > 0 ? (
        <div className="rounded-2xl border-2 border-violet-300 bg-white p-4 shadow-sm">
          <h2 className="flex items-center gap-2 text-base font-black text-slate-900">
            <MessageSquareWarning className="h-5 w-5 text-violet-700" />
            {tr('عندك سؤال', 'You have a question')}
            <span className="rounded-full bg-violet-700 px-2.5 py-0.5 text-xs font-black text-white tabular-nums">{items.length}</span>
          </h2>
          <p className="mt-1 text-xs font-semibold text-slate-600">
            {tr('السؤال يبقى هنا حتى تجيب. الجواب يذهب للإدارة.', 'The question stays here until you answer. The answer goes to the management.')}
          </p>

          <ul className="mt-3 space-y-3">
            {items.map(item => {
              const sending = sendingId === item.id
              return (
                <li key={item.id} className="rounded-xl border border-violet-200 bg-violet-50/40 p-3">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                    <span className="font-mono text-sm font-black text-slate-900">#{item.order_number || '—'}</span>
                    {item.client_name ? <span className="font-semibold">{item.client_name}</span> : null}
                    <span className="rounded-full bg-white px-2 py-0.5 font-bold text-slate-700 ring-1 ring-stone-200">{stageLabel(item)}</span>
                    <span>{tr('اختبرتَه يوم', 'You tested it on')} {shortDate(item.tested_at)}</span>
                  </p>

                  <p className="mt-2 text-sm font-black leading-7 text-slate-900">{questionOf(item)}</p>

                  <div className="mt-2 rounded-lg border border-stone-200 bg-white px-3 py-2">
                    <p className="text-[11px] font-bold text-slate-500">
                      {tr('ما سجّله الاستقبال بعد الاختبار', 'What reception recorded after the test')} · {shortDate(item.alteration_at)}
                    </p>
                    <p dir="auto" className="mt-1 whitespace-pre-line text-sm leading-6 text-slate-800">{alterationOf(item)}</p>
                  </div>

                  <textarea
                    dir="auto"
                    rows={3}
                    value={answers[item.id] ?? ''}
                    onChange={event => setAnswers(current => ({ ...current, [item.id]: event.target.value }))}
                    placeholder={tr('اكتب جوابك هنا بأي لغة', 'Write your answer here in any language')}
                    className="mt-3 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm leading-6 text-slate-900 outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-200"
                  />

                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void send(item, false)}
                      disabled={sendingId !== null}
                      className="flex items-center gap-1.5 rounded-xl bg-violet-700 px-4 py-2.5 text-sm font-black text-white transition hover:bg-violet-800 disabled:opacity-60"
                    >
                      {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                      {tr('أرسل الجواب', 'Send answer')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void send(item, true)}
                      disabled={sendingId !== null}
                      className="rounded-xl border border-stone-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 transition hover:bg-stone-50 disabled:opacity-60"
                    >
                      {tr('ليست مسؤوليتي (اكتب السبب فوق)', 'Not my responsibility (write the reason above)')}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
