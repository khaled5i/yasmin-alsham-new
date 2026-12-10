'use client'

/**
 * قسم «أسئلة الجودة» في صفحة مراقبة الجودة (للمدير الأكبر).
 * المرحلة 5 من docs/quality-supervisor/PLAN.md: كل تعديل سجّله الاستقبال بعد اختبار «ناجح» يظهر هنا
 * مع فرز الذكاء، السؤال، جواب المختبِر وترجمته وتقييمه — والقرار للمالك.
 * لا يظهر شيء قبل تطبيق هجرة quality_cases.
 */
import { useCallback, useEffect, useState } from 'react'
import { Bot, Check, ChevronDown, Loader2, MessageSquareWarning, X } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  qualityCasesService,
  type QualityCaseDecision,
  type QualityCasesOverview,
  type QualityOwnerCase,
} from '@/lib/services/quality-cases-service'

const STAGE_LABEL: Record<string, string> = { first_proof: 'البروفا الأولى', second_proof: 'البروفا الثانية', final_dress: 'الفستان النهائي' }
const ALTERATION_TYPE_LABEL: Record<string, string> = { first_proof: 'بروفا أولى', second_proof: 'بروفا ثانية', after_delivery: 'بعد التسليم' }
const ERROR_TYPE_LABEL: Record<string, string> = {
  tailor_error: 'خطأ خياط', cutter_error: 'خطأ قصّاص', measurement_error: 'خطأ مقاس',
  customer_error: 'خطأ زبونة', reception_error: 'خطأ استقبال', other_error: 'خطأ آخر',
}
const RESPONSIBLE_LABEL: Record<string, string> = {
  tester: 'المختبِر', tailor: 'الخياط', cutter: 'القصّاص', reception_measure: 'مقاس الاستقبال',
  customer_request: 'طلب الزبونة', normal_fit: 'ضبط طبيعي على الجسم', unclear: 'غير واضح',
}
const ANSWER_KIND_LABEL: Record<string, string> = {
  specific_reason: 'سبب محدد', generic: 'كلام عام', denial: 'إنكار', blames_other: 'يحمّل غيره', admission: 'اعتراف',
}
const DECISION_ERROR: Record<string, string> = {
  case_not_answered: 'لا يوجد جواب بعد',
  case_not_askable: 'هذا السؤال وصل للمختبِر أو أُجيب عنه',
  case_not_found: 'السؤال غير موجود',
  quality_monitor_not_allowed: 'لا صلاحية',
}
const CLOSED_PREVIEW = 5

function formatDateTime(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('ar-SA-u-nu-latn', {
    timeZone: 'Asia/Riyadh', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  })
}

function Chip({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: 'neutral' | 'bad' | 'warn' | 'good' | 'info' }) {
  const toneClass = tone === 'bad' ? 'bg-red-100 text-red-800'
    : tone === 'warn' ? 'bg-amber-100 text-amber-900'
      : tone === 'good' ? 'bg-emerald-100 text-emerald-800'
        : tone === 'info' ? 'bg-violet-100 text-violet-800'
          : 'bg-stone-100 text-stone-700'
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${toneClass}`}>{children}</span>
}

function statusChip(item: QualityOwnerCase) {
  if (item.status === 'needs_owner') return <Chip tone="bad">{item.answer_kind === 'not_mine' ? 'قال: ليست مسؤوليتي' : 'يحتاج نظرك'}</Chip>
  if (item.status === 'answered') return <Chip tone="warn">أجاب، ينتظر قرارك</Chip>
  if (item.status === 'open') return <Chip tone="info">بانتظار جواب المختبِر</Chip>
  if (item.status === 'triage') return <Chip>بانتظار فرز الذكاء</Chip>
  if (item.closed_reason === 'accepted') return <Chip tone="good">جواب مقبول</Chip>
  if (item.closed_reason === 'rejected') return <Chip tone="bad">جواب غير مقبول</Chip>
  if (item.closed_reason === 'discuss') return <Chip tone="warn">يحتاج نقاش</Chip>
  if (item.closed_reason === 'not_tester') return <Chip>ليس من الاختبار</Chip>
  return <Chip>أُغلق بلا سؤال</Chip>
}

function CaseCard({ item, busy, onDecide }: {
  item: QualityOwnerCase
  busy: boolean
  onDecide: (item: QualityOwnerCase, decision: QualityCaseDecision, note: string) => void
}) {
  const [note, setNote] = useState('')
  const lines = item.triage?.lines ?? []
  const evaluation = item.evaluation
  const hasAnswer = Boolean(item.answer_text)
  const canJudge = hasAnswer
  const canAsk = !hasAnswer && item.status !== 'open'
  const canDismiss = item.status !== 'closed' || item.closed_reason === 'not_tester'

  return (
    <li className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-mono text-sm font-black text-slate-900">#{item.order_number || '—'}</span>
        {item.client_name ? <span className="text-sm font-bold text-slate-700">{item.client_name}</span> : null}
        <Chip>{STAGE_LABEL[item.stage] || item.stage}</Chip>
        {statusChip(item)}
        <span className="text-xs text-slate-500">المختبِر: <b className="text-slate-700">{item.tester || '—'}</b> · اختبر {formatDateTime(item.tested_at)}</span>
      </div>

      <div className="mt-3 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2">
        <p className="text-[11px] font-bold text-slate-500">
          ما سجّله الاستقبال بعد الاختبار · {item.alteration_number || ''} · {ALTERATION_TYPE_LABEL[item.alteration_type || ''] || ''} · {formatDateTime(item.alteration_at)}
          {item.taken_by ? ` · ${item.taken_by}` : ''}
          {item.error_type ? ` · صنّفه: ${ERROR_TYPE_LABEL[item.error_type] || item.error_type}` : ''}
        </p>
        <p className="mt-1 whitespace-pre-line text-sm leading-6 text-slate-800">{item.alteration_text || 'بلا نص مكتوب'}</p>
      </div>

      {item.triage_source === 'ai' && item.triage ? (
        <div className="mt-3 rounded-xl border border-violet-200 bg-violet-50/50 px-3 py-2">
          <p className="flex flex-wrap items-center gap-2 text-[11px] font-bold text-violet-900">
            <Bot className="h-3.5 w-3.5" /> فرز الذكاء
            <Chip tone={item.responsible === 'tester' ? 'bad' : 'neutral'}>المسؤول الأرجح: {RESPONSIBLE_LABEL[item.responsible || ''] || '—'}</Chip>
            {item.confidence !== null ? <Chip>الثقة {Math.round(Number(item.confidence) * 100)}%</Chip> : null}
          </p>
          {item.triage.summary_ar ? <p className="mt-1 text-sm leading-6 text-slate-800">{item.triage.summary_ar}</p> : null}
          {lines.length > 0 ? (
            <ul className="mt-2 space-y-1">
              {lines.map((line, index) => (
                <li key={index} className="flex items-start gap-2 text-xs leading-5 text-slate-700">
                  {line.detectable === true
                    ? <Check className="mt-0.5 h-3.5 w-3.5 flex-none text-red-600" />
                    : <X className="mt-0.5 h-3.5 w-3.5 flex-none text-slate-400" />}
                  <span>
                    <b>{line.text}</b>
                    {' — '}{line.detectable === true ? 'كان الاختبار يكشفه' : line.detectable === false ? 'لا يكشفه الاختبار' : 'غير واضح'}
                    {line.why ? ` (${line.why})` : ''}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {item.status !== 'triage' && (item.opened_at || hasAnswer) ? (
        <p className="mt-3 text-sm leading-6 text-slate-800">
          <b className="text-slate-500">السؤال: </b>
          {item.question_ar || 'القالب الثابت: اختبرتَ هذا الفستان ونجح الاختبار، ثم سجّل الاستقبال هذا التعديل. ما الذي حصل؟'}
          {item.opened_at ? <span className="text-xs text-slate-500"> · وصله {formatDateTime(item.opened_at)}</span> : null}
        </p>
      ) : null}

      {hasAnswer ? (
        <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/60 px-3 py-2">
          <p className="text-[11px] font-bold text-amber-900">
            جواب {item.tester || 'المختبِر'} · {formatDateTime(item.answered_at)}{item.answer_kind === 'not_mine' ? ' · ضغط «ليست مسؤوليتي»' : ''}
          </p>
          <p dir="auto" className="mt-1 whitespace-pre-line text-sm leading-6 text-slate-900">{item.answer_text}</p>
          {evaluation ? (
            <div className="mt-2 border-t border-amber-200 pt-2">
              {evaluation.answer_ar && evaluation.answer_ar !== item.answer_text
                ? <p className="text-sm leading-6 text-slate-800"><b className="text-slate-500">بالعربي: </b>{evaluation.answer_ar}</p>
                : null}
              <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-700">
                <Bot className="h-3.5 w-3.5 text-violet-700" />
                <Chip>{ANSWER_KIND_LABEL[evaluation.kind || ''] || '—'}</Chip>
                {evaluation.consistent === true ? <Chip tone="good">يتوافق مع البيانات</Chip>
                  : evaluation.consistent === false ? <Chip tone="bad">يناقض البيانات</Chip>
                    : <Chip>البيانات لا تكفي للحكم</Chip>}
              </p>
              {evaluation.why_ar ? <p className="mt-1 text-xs leading-5 text-slate-700">{evaluation.why_ar}</p> : null}
            </div>
          ) : (
            <p className="mt-2 text-[11px] text-slate-500">الترجمة وتقييم الذكاء يظهران بعد دقيقة أو اثنتين (إن كان كمبيوتر المساعد يعمل).</p>
          )}
        </div>
      ) : null}

      {item.owner_note && item.status === 'closed' ? (
        <p className="mt-2 text-xs text-slate-600"><b>ملاحظتك: </b>{item.owner_note}</p>
      ) : null}

      {canJudge || canAsk || canDismiss ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-stone-100 pt-3">
          {canJudge ? (
            <>
              <input
                value={note}
                onChange={event => setNote(event.target.value)}
                placeholder="ملاحظة (اختياري)"
                className="min-w-[10rem] flex-1 rounded-xl border border-stone-300 px-3 py-2 text-sm outline-none focus:border-[#6f2034]"
              />
              <button type="button" disabled={busy} onClick={() => onDecide(item, 'accepted', note)}
                className="rounded-xl bg-emerald-600 px-3 py-2 text-sm font-black text-white transition hover:bg-emerald-700 disabled:opacity-60">مقبول</button>
              <button type="button" disabled={busy} onClick={() => onDecide(item, 'rejected', note)}
                className="rounded-xl bg-red-600 px-3 py-2 text-sm font-black text-white transition hover:bg-red-700 disabled:opacity-60">غير مقبول</button>
              <button type="button" disabled={busy} onClick={() => onDecide(item, 'discuss', note)}
                className="rounded-xl border border-amber-400 bg-amber-50 px-3 py-2 text-sm font-black text-amber-900 transition hover:bg-amber-100 disabled:opacity-60">يحتاج نقاش</button>
            </>
          ) : null}
          {canAsk ? (
            <button type="button" disabled={busy} onClick={() => onDecide(item, 'ask', '')}
              className="rounded-xl bg-violet-700 px-3 py-2 text-sm font-black text-white transition hover:bg-violet-800 disabled:opacity-60">اسأل المختبِر</button>
          ) : null}
          {!canJudge && canDismiss && item.status !== 'closed' ? (
            <button type="button" disabled={busy} onClick={() => onDecide(item, 'dismiss', '')}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm font-bold text-slate-700 transition hover:bg-stone-50 disabled:opacity-60">أغلق بلا سؤال</button>
          ) : null}
          {busy ? <Loader2 className="h-4 w-4 animate-spin text-slate-500" /> : null}
        </div>
      ) : null}
    </li>
  )
}

export default function QualityCasesPanel({ days }: { days: number }) {
  const [overview, setOverview] = useState<QualityCasesOverview | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [showClosed, setShowClosed] = useState(false)

  const load = useCallback(async () => {
    setOverview(await qualityCasesService.getOverview(Math.max(days, 30)))
  }, [days])

  useEffect(() => { void load() }, [load])

  const decide = async (item: QualityOwnerCase, decision: QualityCaseDecision, note: string) => {
    setBusyId(item.id)
    const { error } = await qualityCasesService.decide(item.id, decision, note)
    setBusyId(null)
    if (error) {
      const known = Object.keys(DECISION_ERROR).find(key => error.includes(key))
      toast.error(known ? DECISION_ERROR[known] : 'تعذّر حفظ القرار')
      return
    }
    toast.success(decision === 'ask' ? 'أُرسل السؤال للمختبِر' : 'حُفظ القرار')
    void load()
  }

  if (!overview) return null

  const { counts } = overview
  const active = overview.items.filter(item => item.status !== 'closed')
  const closed = overview.items.filter(item => item.status === 'closed')
  const visibleClosed = showClosed ? closed : closed.slice(0, CLOSED_PREVIEW)

  return (
    <section className="mb-8">
      <div className="mb-3">
        <h2 className="flex items-center gap-2 text-lg font-black text-slate-900">
          <MessageSquareWarning className="h-5 w-5 text-violet-700" /> أسئلة الجودة
        </h2>
        <p className="mt-0.5 text-xs leading-5 text-slate-500">
          تعديل يسجّله الاستقبال بعد اختبار «ناجح» يفتح سؤالاً لمن أجرى الاختبار. الذكاء يفرز ويترجم ويقيّم، والقرار لك. آخر {Math.max(days, 30)} يوماً.
        </p>
      </div>

      {!overview.enabled ? (
        <p className="mb-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-bold leading-6 text-amber-900">
          نظام الأسئلة مطفأ الآن: لا يُفتح أي سؤال حتى يُفعَّل بعد نشر الواجهة.
        </p>
      ) : null}

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {[
          { label: 'تنتظر قرارك', value: counts.answered + counts.needs_owner, tone: counts.answered + counts.needs_owner > 0 ? 'text-red-700 border-red-200' : 'text-slate-800 border-stone-200' },
          { label: 'بانتظار جواب المختبِر', value: counts.open, hint: counts.late > 0 ? `منها متأخرة: ${counts.late}` : undefined, tone: counts.late > 0 ? 'text-amber-700 border-amber-200' : 'text-slate-800 border-stone-200' },
          { label: 'بانتظار فرز الذكاء', value: counts.triage, tone: 'text-slate-800 border-stone-200' },
          { label: 'ليست من الاختبار', value: counts.not_tester, hint: 'أغلقها الفرز على مصدرها', tone: 'text-slate-800 border-stone-200' },
          { label: 'مقبول / غير مقبول / نقاش', value: `${counts.accepted} / ${counts.rejected} / ${counts.discuss}`, tone: 'text-slate-800 border-stone-200' },
          { label: 'متوسط وقت الجواب', value: overview.avg_answer_hours === null ? '—' : `${overview.avg_answer_hours} س`, tone: 'text-slate-800 border-stone-200' },
        ].map(tile => (
          <div key={tile.label} className={`rounded-2xl border bg-white p-4 shadow-sm ${tile.tone}`}>
            <p className="text-2xl font-black tabular-nums">{tile.value}</p>
            <p className="mt-1 text-xs font-bold text-slate-600">{tile.label}</p>
            {tile.hint ? <p className="mt-1 text-[11px] leading-5 text-slate-500">{tile.hint}</p> : null}
          </div>
        ))}
      </div>

      {overview.items.length === 0 ? (
        <p className="rounded-2xl border border-stone-200 bg-white p-4 text-sm text-slate-600">لا أسئلة في هذه الفترة.</p>
      ) : (
        <>
          {active.length > 0 ? (
            <ul className="space-y-3">
              {active.map(item => <CaseCard key={item.id} item={item} busy={busyId === item.id} onDecide={decide} />)}
            </ul>
          ) : null}
          {closed.length > 0 ? (
            <div className="mt-4">
              <p className="mb-2 text-sm font-black text-slate-700">المغلقة ({closed.length})</p>
              <ul className="space-y-3">
                {visibleClosed.map(item => <CaseCard key={item.id} item={item} busy={busyId === item.id} onDecide={decide} />)}
              </ul>
              {closed.length > CLOSED_PREVIEW ? (
                <button type="button" onClick={() => setShowClosed(value => !value)}
                  className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 transition hover:bg-stone-50">
                  <ChevronDown className={`h-4 w-4 transition ${showClosed ? 'rotate-180' : ''}`} />
                  {showClosed ? 'إخفاء' : `عرض كل المغلقة (${closed.length})`}
                </button>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  )
}
