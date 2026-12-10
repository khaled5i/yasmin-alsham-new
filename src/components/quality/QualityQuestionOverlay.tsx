'use client'

/**
 * «عندك سؤال» ملء الشاشة — للمختبِر (مدير الورشة) في كل صفحات لوحة التحكم.
 * المرحلة 5 من docs/quality-supervisor/PLAN.md، بطلب المالك (10 ديسمبر 2026): السؤال لا يظهر كبطاقة
 * جانبية بل يغطي الشاشة حتى يجيب صاحب الاختبار، سؤالاً بعد سؤال.
 *
 * ما لا يحجبه عمداً:
 *  - زر «بدّل» على تابلت الورشة (z-[1000]) وشاشة «مين أنت؟»: التابلت مشترك، وسؤال أرمان لا يوقف حسام.
 *  - اختبار جودة مفتوح (holdQuestionOverlay): السؤال ينتظر حتى تُغلق نافذة الاختبار.
 *  - عطل إرسال: يظهر «أغلق مؤقتاً» حتى لا يتعطل الشغل بسبب الشبكة؛ السؤال يرجع مع أول تحديث
 *    (فتح صفحة أخرى، الرجوع للتبويب، أو بعد 5 دقائق).
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { usePathname } from 'next/navigation'
import { Loader2, MessageSquareWarning, Send } from 'lucide-react'
import toast from 'react-hot-toast'
import { useTranslation } from '@/hooks/useTranslation'
import { useWorkerPermissions } from '@/hooks/useWorkerPermissions'
import { isQuestionOverlayHeld, subscribeQuestionOverlayHold } from '@/lib/quality/question-overlay'
import { qualityCasesService, type QualityMyCase } from '@/lib/services/quality-cases-service'

const REFRESH_MS = 5 * 60_000
const MIN_ANSWER_CHARS = 5

const shortDate = (iso: string | null) => {
  if (!iso) return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

export default function QualityQuestionOverlay() {
  const { tr, language, isArabic } = useTranslation()
  const { can } = useWorkerPermissions()
  const pathname = usePathname()
  // الأسئلة تُفتح على اختبارات البروفا الأولى والثانية والنهائي: من لا يملك أحدها لا يُسأل ولا نطلب له شيئاً.
  const isTester = can('quality.test_first_proof') || can('quality.test_second_proof') || can('quality.test_final_dress')
  const held = useSyncExternalStore(subscribeQuestionOverlayHold, isQuestionOverlayHeld, () => false)

  const [items, setItems] = useState<QualityMyCase[]>([])
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [sending, setSending] = useState(false)
  const [sendFailed, setSendFailed] = useState(false)
  const [dismissed, setDismissed] = useState(false)

  const load = useCallback(async () => {
    const result = await qualityCasesService.getMine()
    setItems(result.items)
    setDismissed(false)
  }, [])

  useEffect(() => {
    if (!isTester) {
      setItems([])
      return
    }
    void load()
    const timer = window.setInterval(() => void load(), REFRESH_MS)
    const onVisible = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [isTester, load, pathname])

  const item = items[0] ?? null
  const shown = Boolean(item) && !held && !dismissed

  useEffect(() => {
    if (!shown) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previousOverflow }
  }, [shown])

  if (!shown || !item) return null

  const stageLabel = item.stage === 'final_dress'
    ? tr('الفستان النهائي', 'Final dress')
    : item.stage === 'first_proof'
      ? tr('البروفا الأولى', 'First proof')
      : tr('البروفا الثانية', 'Second proof')
  const written = language === 'ar' ? item.question_ar : language === 'hi' ? item.question_hi : item.question_en
  const question = written?.trim() || tr(
    'اختبرتَ هذا الفستان وسجّلتَ أن الاختبار ناجح. بعدها سجّل الاستقبال التعديل المكتوب تحت. ما الذي حصل؟ ولماذا لم يظهر في الاختبار؟',
    'You tested this dress and recorded the test as passed. After that, reception recorded the alteration below. What happened, and why did the test not catch it?',
  )
  const alteration = (language === 'hi' ? item.alteration_text_hi?.trim() : '') || item.alteration_text?.trim() || tr('بلا نص مكتوب', 'No written text')
  const answer = answers[item.id] ?? ''

  const send = async (notMine: boolean) => {
    const text = answer.trim()
    if (text.length < MIN_ANSWER_CHARS) {
      toast.error(notMine
        ? tr('اكتب السبب أولاً', 'Write the reason first')
        : tr('اكتب جوابك أولاً', 'Write your answer first'))
      return
    }
    setSending(true)
    const { error } = await qualityCasesService.answer(item.id, text, notMine)
    setSending(false)
    if (error && !error.includes('case_not_open')) {
      if (error.includes('answer_too_short')) {
        toast.error(tr('اكتب جوابك أولاً', 'Write your answer first'))
      } else {
        setSendFailed(true)
        toast.error(tr('تعذّر إرسال الجواب، حاول مرة أخرى', 'Could not send the answer, try again'))
      }
      return
    }
    toast.success(tr('وصل جوابك للإدارة', 'Your answer reached the management'))
    setSendFailed(false)
    // السؤال التالي يظهر فوراً؛ التحميل بعده يطابق القاعدة.
    setItems(current => current.filter(entry => entry.id !== item.id))
    setAnswers(current => {
      const next = { ...current }
      delete next[item.id]
      return next
    })
    void load()
  }

  return (
    <div
      dir={isArabic ? 'rtl' : 'ltr'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="quality-question-title"
      className="fixed inset-0 z-[900] overflow-y-auto overscroll-contain bg-gradient-to-br from-violet-950 via-violet-900 to-slate-900 print:hidden"
    >
      <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center px-4 pb-24 pt-6 sm:px-6">
        <div className="rounded-3xl bg-white p-5 shadow-2xl sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="quality-question-title" className="flex items-center gap-2.5 text-2xl font-black text-slate-900 sm:text-3xl">
              <MessageSquareWarning className="h-8 w-8 flex-none text-violet-700" />
              {tr('عندك سؤال', 'You have a question')}
            </h2>
            {items.length > 1 ? (
              <span className="rounded-full bg-violet-700 px-3 py-1 text-sm font-black text-white tabular-nums">
                {tr('أسئلة باقية:', 'Questions left:')} {items.length}
              </span>
            ) : null}
          </div>
          <p className="mt-2 text-sm font-bold leading-6 text-violet-900">
            {tr('جاوب على السؤال حتى تكمل شغلك. الجواب يذهب للإدارة.', 'Answer the question to continue your work. The answer goes to the management.')}
          </p>

          <p className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-slate-600">
            <span className="font-mono text-xl font-black text-slate-900">#{item.order_number || '—'}</span>
            {item.client_name ? <span className="text-base font-bold text-slate-800">{item.client_name}</span> : null}
            <span className="rounded-full bg-violet-100 px-2.5 py-0.5 font-bold text-violet-900">{stageLabel}</span>
            <span>{tr('اختبرتَه يوم', 'You tested it on')} {shortDate(item.tested_at)}</span>
          </p>

          <p className="mt-4 text-lg font-black leading-9 text-slate-900 sm:text-xl sm:leading-10">{question}</p>

          <div className="mt-4 rounded-2xl border border-stone-200 bg-stone-50 px-4 py-3">
            <p className="text-xs font-bold text-slate-500">
              {tr('ما سجّله الاستقبال بعد الاختبار', 'What reception recorded after the test')} · {shortDate(item.alteration_at)}
            </p>
            <p dir="auto" className="mt-1.5 whitespace-pre-line text-base leading-8 text-slate-900">{alteration}</p>
          </div>

          <textarea
            dir="auto"
            rows={5}
            value={answer}
            onChange={event => setAnswers(current => ({ ...current, [item.id]: event.target.value }))}
            placeholder={tr('اكتب جوابك هنا بأي لغة', 'Write your answer here in any language')}
            className="mt-5 w-full rounded-2xl border-2 border-stone-300 bg-white px-4 py-3 text-base leading-8 text-slate-900 outline-none focus:border-violet-500 focus:ring-4 focus:ring-violet-100"
          />

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void send(false)}
              disabled={sending}
              className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-violet-700 px-6 py-4 text-lg font-black text-white transition hover:bg-violet-800 disabled:opacity-60"
            >
              {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
              {tr('أرسل الجواب', 'Send answer')}
            </button>
            <button
              type="button"
              onClick={() => void send(true)}
              disabled={sending}
              className="rounded-2xl border-2 border-stone-300 bg-white px-5 py-4 text-sm font-bold text-slate-700 transition hover:bg-stone-50 disabled:opacity-60"
            >
              {tr('ليست مسؤوليتي (اكتب السبب فوق)', 'Not my responsibility (write the reason above)')}
            </button>
          </div>

          {sendFailed ? (
            <button
              type="button"
              onClick={() => setDismissed(true)}
              className="mt-4 w-full rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-900 transition hover:bg-amber-100"
            >
              {tr('الإرسال لا يعمل الآن: أغلق مؤقتاً وجاوب لاحقاً', 'Sending is not working now: close for now and answer later')}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
