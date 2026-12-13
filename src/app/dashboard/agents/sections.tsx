'use client'

/**
 * قطع لوحة «مساعد ياسمين الشام» غير الوكلاء (agent-panel.tsx):
 * الملاحظة وقسم «الملاحظات»، قارئ تقرير المدير (في «اليوم»)، وأقسام «النظام»: الإعدادات، السجل، المراسلات، التحذيرات.
 * كل ميزة لها مكان واحد: التقرير يُقرأ ويُتنقَّل بين أيامه من القارئ نفسه، والتشغيلات كلها في السجل.
 */
import { useMemo, useState, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Loader2, ThumbsDown, ThumbsUp } from 'lucide-react'
import { type AgentRow, type AgentSettings } from '@/lib/agents/types'
import {
  Button, Card, CONFIDENCE_AR, Disclosure, Empty, ErrorNote, FINDING_STATUS_AR, FINDING_TYPE_AR, HEALTH_AR, IconButton, Lines, RESPONSIBLE_AR,
  RUN_KIND_AR, RUN_STATUS_AR, SEVERITY_BAR, SEVERITY_LABEL, SEVERITY_TEXT, Segmented, Tag, Toggle, agentName, agentsApi, clock, dateTime, duration, healthTone, longDate,
  modelLabel, shortDate, usageLine, useView,
  type Alert, type Finding, type Highlight, type Report, type Run, type SeverityTone,
} from './shared'

export const inputClass = 'w-full rounded-lg border border-[#cbd4c7] bg-white px-3 py-2 text-sm outline-none focus:border-[#2f7a55]'
export const selectClass = 'max-w-full rounded-lg border border-[#cbd4c7] bg-white px-3 py-2 text-sm font-semibold'

/** ينفّذ إجراء على المسار ويعرض الخطأ إن وقع. */
export function useAction(after?: () => void | Promise<void>) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const act = async (name: string, input: { action: string; [key: string]: unknown }) => {
    setBusy(name); setError('')
    try {
      await agentsApi(input)
      await after?.()
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تنفيذ الطلب.')
      return false
    } finally {
      setBusy('')
    }
  }
  return { busy, error, act }
}

type Feedback = 'useful' | 'not_useful'

/** تقييم بضغطة واحدة من السطر نفسه. الضغط على المختار يلغيه. */
function Thumbs({ value, busy, onRate, labels = ['مفيدة', 'غير مفيدة'] }: { value: Feedback | null; busy: boolean; onRate: (value: Feedback) => void; labels?: [string, string] }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <IconButton label={labels[0]} tone="good" active={value === 'useful'} disabled={busy} onClick={() => onRate('useful')}><ThumbsUp size={16} /></IconButton>
      <IconButton label={labels[1]} tone="bad" active={value === 'not_useful'} disabled={busy} onClick={() => onRate('not_useful')}><ThumbsDown size={16} /></IconButton>
    </span>
  )
}

// ---------------------------------------------------------------- الملاحظة

const toneOf = (finding: Pick<Finding, 'type' | 'severity'>): SeverityTone => (finding.type === 'positive' ? 'positive' : finding.severity)

/** سطر ملاحظة: العنوان وتقييمه ظاهران، والشرح والدليل وملاحظتك عند الفتح. */
export function FindingCard({ finding, onChanged, showAgent = true }: { finding: Finding; onChanged?: () => void; showAgent?: boolean }) {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState(finding.owner_note ?? '')
  const { busy, error, act } = useAction(onChanged)
  const evidence = finding.evidence ?? {}
  const orders = evidence.orders ?? []
  const alterations = evidence.alterations ?? []
  const metrics = Object.entries(evidence.metrics ?? {})
  const tone = toneOf(finding)
  const feedback = (value: Feedback) =>
    act(value, { action: 'finding_feedback', id: finding.id, feedback: finding.owner_feedback === value ? null : value })
  const canResolve = finding.status === 'new' || finding.status === 'confirmed'
  return (
    <li className="flex">
      <span aria-hidden className={`w-1 shrink-0 ${SEVERITY_BAR[tone]}`} />
      <div className="min-w-0 flex-1 px-3.5 py-3 md:px-4">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2">
          <button type="button" onClick={() => setOpen(value => !value)} aria-expanded={open} className="col-span-2 flex min-w-0 items-start gap-2 text-right sm:col-span-1">
            <span className="min-w-0 flex-1 text-sm font-bold leading-7">{finding.title}</span>
            <ChevronDown size={18} className={`mt-1.5 shrink-0 text-[#8a978c] transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
          {/* على الجوال: التقييم بجانب سطر التفاصيل حتى يأخذ العنوان العرض كله. */}
          {onChanged && (
            <span className="col-start-2 row-start-2 inline-flex self-center sm:row-span-2 sm:row-start-1 sm:self-start">
              <Thumbs value={finding.owner_feedback} busy={!!busy} onRate={value => void feedback(value)} />
            </span>
          )}
          <p onClick={() => setOpen(value => !value)} className="col-start-1 row-start-2 mt-0.5 cursor-pointer self-center text-xs leading-5 text-[#627367] sm:self-start">
            <b className={SEVERITY_TEXT[tone]}>{SEVERITY_LABEL[tone]}</b>
            {finding.type !== 'positive' && <> · {FINDING_TYPE_AR[finding.type]}</>}
            {showAgent && <> · {agentName(finding.agent_key)}</>}
            {finding.occurrences > 1 ? <> · تكررت {finding.occurrences} مرة منذ {shortDate(finding.first_seen)}</> : <> · {shortDate(finding.last_seen)}</>}
            {finding.status !== 'confirmed' && <> · <b className={finding.status === 'resolved' ? 'text-emerald-700' : finding.status === 'new' ? 'text-sky-700' : ''}>{FINDING_STATUS_AR[finding.status]}</b></>}
          </p>
        </div>
        {open && (
          <div className="mt-3 space-y-3">
            <Lines text={finding.detail} className="text-[#2c4a40]" />
            {finding.suggestion && (
              <div className="rounded-xl border border-[#cfe3d6] bg-[#f1f8f3] p-3">
                <p className="mb-1 text-xs font-bold text-[#2f7a55]">الاقتراح</p>
                <Lines text={finding.suggestion} />
              </div>
            )}
            {(orders.length > 0 || alterations.length > 0 || metrics.length > 0) && (
              <div className="space-y-1.5 text-xs leading-6 text-[#527367]">
                {orders.length > 0 && <p className="flex flex-wrap items-center gap-1.5"><b>طلبات:</b>{orders.map(item => <span key={item} dir="ltr" className="rounded-md bg-[#edf1e7] px-1.5 font-semibold tabular-nums text-[#183d32]">{item}</span>)}</p>}
                {alterations.length > 0 && <p className="flex flex-wrap items-center gap-1.5"><b>تعديلات:</b>{alterations.map(item => <span key={item} dir="ltr" className="rounded-md bg-[#edf1e7] px-1.5 font-semibold tabular-nums text-[#183d32]">{item}</span>)}</p>}
                {metrics.length > 0 && <p><b>أرقام:</b> {metrics.map(([key, value]) => `${key} = ${value}`).join(' · ')}</p>}
              </div>
            )}
            <p className="text-xs leading-6 text-[#627367]">
              {finding.responsible && <>المصدر المحتمل: <b>{RESPONSIBLE_AR[finding.responsible]}{finding.responsible_name ? ` (${finding.responsible_name})` : ''}</b> · </>}
              {finding.confidence && <>ثقة الوكيل: <b>{CONFIDENCE_AR[finding.confidence]}</b> · </>}
              آخر ظهور {shortDate(finding.last_seen)}
            </p>
            {finding.manager_note && <p className="rounded-xl bg-[#f4f5ef] p-3 text-sm leading-7"><b>المدير: </b>{finding.manager_note}</p>}
            {finding.resolved_note && <p className="rounded-xl bg-emerald-50 p-3 text-sm leading-7 text-emerald-900"><b>أُغلقت: </b>{finding.resolved_note}</p>}
            {onChanged && (
              <form
                className="flex flex-wrap items-center gap-2 border-t border-[#e8ece3] pt-3"
                onSubmit={event => { event.preventDefault(); void act('note', { action: 'finding_feedback', id: finding.id, feedback: finding.owner_feedback, note }) }}
              >
                <input value={note} onChange={event => setNote(event.target.value)} maxLength={400} placeholder="ملاحظتك للوكيل (يقرؤها غدًا ويتعلّم منها)" className={`${inputClass} min-w-[180px] flex-1`} />
                <Button type="submit" disabled={!!busy || note === (finding.owner_note ?? '')}>حفظ</Button>
                {canResolve && <Button onClick={() => void act('resolve', { action: 'finding_status', id: finding.id, status: 'resolved' })} disabled={!!busy}><Check size={15} />انحلّت</Button>}
                {busy && <Loader2 size={16} className="animate-spin text-[#527367]" />}
              </form>
            )}
          </div>
        )}
        <ErrorNote>{error}</ErrorNote>
      </div>
    </li>
  )
}

// ---------------------------------------------------------------- قسم الملاحظات

/** شرح «تحت المقارنة» في مكان واحد: يظهر في صفحة الوكيل وحين تُعرض ملاحظاته. */
export function TrialNote() {
  return (
    <p className="rounded-xl border border-[#d5dcec] bg-[#f3f5fb] px-3 py-2 text-xs leading-6 text-[#3d4a6b]">
      <b>تحت المقارنة:</b> يعمل كل يوم وتُحفظ ملاحظاته، لكنها لا تدخل تقرير المدير ولا يقرر فيها، وتُغلق وحدها بعد 7 أيام. قارنها بملاحظات باقي الوكلاء وقيّمها.
    </p>
  )
}

const GROUPS: SeverityTone[] = ['urgent', 'important', 'normal', 'positive']

export function FindingsSection({ agents, trial, agent, onAgent, onChanged }: { agents: AgentRow[]; trial: string[]; agent: string; onAgent: (key: string) => void; onChanged: () => void }) {
  const [status, setStatus] = useState('open')
  const [tone, setTone] = useState<SeverityTone | 'all'>('all')
  const { data, error, loading, reload } = useView<{ findings: Finding[] }>('findings', { status, agent })
  // «كل الوكلاء» = من يدخلون تقرير المدير. وكيل «تحت المقارنة» يكرر مواضيعهم ولا يقرر المدير في ملاحظاته، فتُعرض حين تختاره بالاسم.
  const all = useMemo(() => data?.findings ?? [], [data])
  const list = useMemo(() => (agent ? all : all.filter(item => !trial.includes(item.agent_key))), [all, agent, trial])
  const aside = all.length - list.length
  const groups = useMemo(() => GROUPS.map(key => ({ key, items: list.filter(item => toneOf(item) === key) })), [list])
  const total = list.length
  const changed = () => { void reload(true); onChanged() }
  const shown = groups.filter(group => (tone === 'all' ? group.items.length > 0 : group.key === tone))
  return (
    <div className="space-y-4">
      <Segmented
        label="الأهمية" value={tone} onChange={setTone}
        items={[{ key: 'all', label: 'الكل', count: total }, ...groups.map(group => ({ key: group.key, label: SEVERITY_LABEL[group.key], count: group.items.length, dot: SEVERITY_BAR[group.key] }))]}
      />
      <div className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
        <select value={status} onChange={event => setStatus(event.target.value)} aria-label="الحالة" className={`${selectClass} min-w-0`}>
          <option value="open">المفتوحة</option>
          <option value="new">جديدة لم يقرر فيها المدير</option>
          <option value="confirmed">مؤكدة</option>
          <option value="resolved">انحلّت</option>
          <option value="rejected">رفضها المدير</option>
          <option value="merged">مدموجة</option>
          <option value="all">الكل</option>
        </select>
        <select value={agent} onChange={event => onAgent(event.target.value)} aria-label="الوكيل" className={`${selectClass} min-w-0`}>
          <option value="">كل الوكلاء</option>
          {agents.filter(item => item.role === 'specialist').map(item => <option key={item.key} value={item.key}>{item.name}{trial.includes(item.key) ? ' · تحت المقارنة' : ''}</option>)}
        </select>
        {loading && <Loader2 size={16} className="animate-spin text-[#527367]" />}
      </div>
      <p className="text-xs leading-5 text-[#627367]">قيّم من السطر نفسه. تقييمك وملاحظتك يقرؤهما الوكيل والمدير في اليوم التالي ويغيّران ما يرفعانه.</p>
      {trial.includes(agent) && <TrialNote />}
      {aside > 0 && (
        <p className="rounded-xl border border-dashed border-[#cbd4c7] px-3 py-2 text-xs leading-6 text-[#627367]">
          {aside} ملاحظة من وكيل تحت المقارنة غير معروضة هنا ولا محسوبة.{' '}
          {trial.filter(key => all.some(item => item.agent_key === key)).map(key => (
            <button key={key} type="button" onClick={() => onAgent(key)} className="font-bold text-[#2f7a55] underline-offset-2 hover:underline">اعرض ملاحظات «{agentName(key)}»</button>
          ))}
        </p>
      )}
      <ErrorNote>{error}</ErrorNote>
      {!data ? (loading ? <Empty>جاري التحميل…</Empty> : null) : shown.every(group => group.items.length === 0) ? <Card><Empty>لا ملاحظات بهذا التصنيف.</Empty></Card> : shown.map(group => (
        <section key={group.key}>
          <h2 className="mb-2 flex items-center gap-2 px-1 text-sm font-bold">
            <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${SEVERITY_BAR[group.key]}`} />{SEVERITY_LABEL[group.key]}
            <span className="font-normal text-[#627367]">{group.items.length}</span>
          </h2>
          <Card><ul className="divide-y divide-[#e8ece3]">{group.items.map(item => <FindingCard key={item.id} finding={item} showAgent={!agent} onChanged={changed} />)}</ul></Card>
        </section>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- تقرير المدير

/** تقييم بند التقرير بضغطة: يُكتب على كل الملاحظات التي يستند إليها، فيقرؤه الوكيل والمدير غدًا. */
function HighlightRating({ findings, onChanged }: { findings: Finding[]; onChanged: () => void }) {
  const { busy, error, act } = useAction(onChanged)
  const current = findings.every(item => item.owner_feedback === 'useful') ? 'useful' : findings.every(item => item.owner_feedback === 'not_useful') ? 'not_useful' : null
  const rate = async (value: Feedback) => {
    const next = current === value ? null : value
    for (const finding of findings) {
      if (!(await act(value, { action: 'finding_feedback', id: finding.id, feedback: next, note: finding.owner_note ?? undefined }))) return
    }
  }
  return (
    <>
      <Thumbs value={current} busy={!!busy} onRate={value => void rate(value)} labels={['مفيد', 'غير مفيد']} />
      {error && <span role="alert" className="basis-full text-xs text-[#b3261e]">{error}</span>}
    </>
  )
}

/**
 * بند التقرير فقرة واحدة طويلة. للقراءة السريعة يُقسم عند العرض فقط: الجملة الأولى عنوانًا، ثم الشرح،
 * ثم «المطلوب: …» (إن كتبه المدير) في سطر مستقل. إن لم ينطبق الشكل يُعرض النص كما هو.
 */
const TODO_MARK = 'المطلوب:'
function splitHighlight(text: string) {
  const at = text.lastIndexOf(TODO_MARK)
  const main = (at > 0 ? text.slice(0, at) : text).trim()
  const todo = at > 0 ? text.slice(at + TODO_MARK.length).trim() : ''
  const cut = main.search(/[.:؛]\s/)
  const split = cut >= 12 && cut <= 160 && cut < main.length - 2
  return { lead: split ? main.slice(0, cut) : main, rest: split ? main.slice(cut + 1).trim() : '', todo }
}

function HighlightItem({ item, index, linked, onChanged }: { item: Highlight; index: number; linked: Finding[]; onChanged?: () => void }) {
  const [open, setOpen] = useState(false)
  const { lead, rest, todo } = splitHighlight(item.text)
  return (
    <li className="flex">
      <span aria-hidden className={`w-1 shrink-0 ${SEVERITY_BAR[item.severity]}`} />
      <div className="min-w-0 flex-1 px-3.5 py-3.5 md:px-5">
        <div className="flex flex-wrap items-start gap-x-2.5 gap-y-1 sm:flex-nowrap">
          <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#edf1e7] text-xs font-bold tabular-nums">{index + 1}</span>
          <div className="min-w-0 flex-1 basis-[70%]">
            <p className="text-[15px] font-bold leading-7">{lead}</p>
            {rest && <p className="mt-1 text-sm leading-7 text-[#2c4a40]">{rest}</p>}
            {todo && <p className="mt-2 rounded-lg bg-[#f1f8f3] px-3 py-2 text-sm leading-7"><b className="text-[#2f7a55]">المطلوب: </b>{todo}</p>}
            <p className="mt-2 flex flex-wrap items-center gap-x-3 text-xs">
              <b className={SEVERITY_TEXT[item.severity]}>{item.severity === 'positive' ? 'جيد' : SEVERITY_LABEL[item.severity]}</b>
              {linked.length > 0 && (
                <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)} className="inline-flex items-center gap-1 font-semibold text-[#2f7a55] hover:underline">
                  {open ? 'إخفاء الدليل' : linked.length === 1 ? 'الدليل والتفاصيل' : `الدليل: ${linked.length} ملاحظات`}
                  <ChevronDown size={14} className={open ? 'rotate-180' : ''} />
                </button>
              )}
            </p>
          </div>
          {onChanged && linked.length > 0 && <HighlightRating findings={linked} onChanged={onChanged} />}
        </div>
        {open && <ul className="mt-3 divide-y divide-[#e8ece3] overflow-hidden rounded-xl border border-[#e2e7dc] sm:mr-8">{linked.map(finding => <FindingCard key={finding.id} finding={finding} onChanged={onChanged} />)}</ul>}
      </div>
    </li>
  )
}

export function ReportView({ report, cited, onChanged }: { report: Report; cited: Finding[]; onChanged?: () => void }) {
  const byId = useMemo(() => new Map(cited.map(item => [item.id, item])), [cited])
  const highlights = report.highlights ?? []
  return (
    <article className="overflow-hidden rounded-2xl border border-[#dbe2d6] bg-white">
      <header className="border-b border-[#d5e2d3] bg-[#e8f0e4] px-4 py-4 md:px-6 md:py-5">
        <p className="mb-1.5 text-xs font-semibold text-[#527367]">
          {report.kind === 'manager_weekly' ? 'التقرير الأسبوعي' : 'تقرير المدير'} · {longDate(report.report_date)} · {clock(report.created_at)}{report.model ? ` · ${modelLabel(report.model)}` : ''}
        </p>
        <h2 className="text-lg font-bold leading-8 md:text-xl md:leading-9">{report.title}</h2>
      </header>
      {highlights.length > 0 && (
        <ol className="divide-y divide-[#e8ece3]">
          {highlights.map((item, index) => (
            <HighlightItem key={`${report.id}-${index}`} item={item} index={index} onChanged={onChanged} linked={(item.finding_ids ?? []).map(id => byId.get(id)).filter((value): value is Finding => !!value)} />
          ))}
        </ol>
      )}
      <div className="border-t border-[#e8ece3]">
        <Disclosure title="التقرير كاملًا" note="شرح المدير بالتفصيل لكل ما سبق.">
          <div className="px-4 pb-5 md:px-6"><Lines text={report.body} className="text-[#2c4a40]" /></div>
        </Disclosure>
      </div>
    </article>
  )
}

type ReportHead = Pick<Report, 'id' | 'kind' | 'report_date' | 'title'>

/**
 * قارئ التقرير في «اليوم»: يعرض آخر تقرير، وبالسهمين أو القائمة تنتقل لأي تقرير سابق (يومي أو أسبوعي).
 * latest يأتي من نظرة اللوحة العامة فيبقى محدَّثًا؛ التقارير الأقدم تُحمَّل عند اختيارها.
 */
export function ReportReader({ latest, latestCited, today, onChanged }: { latest: Report | null; latestCited: Finding[]; today: string; onChanged: () => void }) {
  const [id, setId] = useState('')
  const { data, error, loading, reload } = useView<{ reports: ReportHead[]; report: Report | null; citedFindings: Finding[] }>('reports', id ? { id } : latest ? { id: latest.id } : {})
  const reports = data?.reports ?? []
  const currentId = id || latest?.id || ''
  const index = reports.findIndex(item => item.id === currentId)
  const older = index >= 0 ? reports[index + 1] : undefined
  const newer = index > 0 ? reports[index - 1] : undefined
  const pick = (next: string | undefined) => { if (next) setId(next === latest?.id ? '' : next) }
  // تقرير مختار من القائمة: يُعرض حين يكتمل تحميله هو (لا التقرير الذي كان قبله).
  const picked = id && data?.report?.id === id ? data : null
  const report = id ? picked?.report ?? null : latest
  const cited = id ? picked?.citedFindings ?? [] : latestCited

  if (!latest && reports.length === 0) {
    return <Card title="لا تقرير بعد"><Empty>لم يكتب المدير تقريرًا بعد. اضغط «تشغيل» فوق، أو فعّل الدورة اليومية من «النظام».</Empty></Card>
  }
  return (
    <div className="space-y-3">
      {reports.length > 1 && (
        <div className="flex items-center gap-2">
          <IconButton label="التقرير الأقدم" disabled={!older} onClick={() => pick(older?.id)}><ChevronRight size={18} /></IconButton>
          <select value={currentId} onChange={event => pick(event.target.value)} aria-label="اختر تقريرًا" className={`${selectClass} min-w-0 flex-1 sm:flex-none`}>
            {reports.map(item => <option key={item.id} value={item.id}>{longDate(item.report_date)}{item.kind === 'manager_weekly' ? ' · أسبوعي' : ''}{item.report_date === today && item.kind !== 'manager_weekly' ? ' · اليوم' : ''}</option>)}
          </select>
          <IconButton label="التقرير الأحدث" disabled={!newer} onClick={() => pick(newer?.id)}><ChevronLeft size={18} /></IconButton>
          {id && <button type="button" onClick={() => setId('')} className="text-sm font-semibold text-[#2f7a55] hover:underline">آخر تقرير</button>}
          {loading && <Loader2 size={16} className="animate-spin text-[#527367]" />}
        </div>
      )}
      <ErrorNote>{error}</ErrorNote>
      {!id && latest && latest.report_date !== today && <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-[#a15c00]">لا تقرير لليوم بعد. هذا تقرير {longDate(latest.report_date)}.</p>}
      {report ? <ReportView key={report.id} report={report} cited={cited} onChanged={id ? () => void reload(true) : onChanged} /> : <Empty>جاري التحميل…</Empty>}
    </div>
  )
}

// ---------------------------------------------------------------- السجل

/** قائمة تشغيلات. «كيف وصل لذلك؟» يفتح خطوات التحقق تحت السطر نفسه. */
export function RunList({ runs, showAgent = true }: { runs: Run[]; showAgent?: boolean }) {
  const [open, setOpen] = useState('')
  return (
    <ul className="divide-y divide-[#e8ece3]">
      {runs.map(run => {
        const asked = run.kind === 'chat' || (run.kind === 'task' && run.request && run.request !== 'cycle' && run.request !== 'weekly') || run.kind === 'followup'
        const unchanged = run.output?.unchanged?.length ?? 0
        return (
          <li key={run.id} className="px-4 py-3 text-sm md:px-5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              {showAgent && <span className="font-bold">{agentName(run.agent_key)}</span>}
              <Tag>{run.kind === 'task' && run.request === 'cycle' ? 'الدورة كاملة' : RUN_KIND_AR[run.kind] ?? run.kind}</Tag>
              {run.status !== 'done' && <Tag tone={run.status === 'failed' ? 'alert' : 'info'}>{RUN_STATUS_AR[run.status]}</Tag>}
              {run.health && <Tag tone={healthTone(run.health)}>{HEALTH_AR[run.health]}</Tag>}
              {run.fallback_from && <Tag tone="warn">بالبديل بدل {modelLabel(run.fallback_from)}</Tag>}
              <span className="text-xs text-[#627367]">{dateTime(run.created_at)}{run.duration_ms ? ` · ${duration(run.duration_ms)}` : ''}</span>
            </div>
            {asked && run.request && <p className="mt-1.5 leading-7"><b className="text-[#527367]">{run.kind === 'followup' ? 'سؤال المدير: ' : 'سؤالك: '}</b>{run.request}</p>}
            {asked && run.answer && <p className="mt-1 line-clamp-4 whitespace-pre-line leading-7 text-[#2c4a40]">{run.answer}</p>}
            {run.summary && <p className="mt-1.5 line-clamp-3 whitespace-pre-line leading-7 text-[#2c4a40]">{run.summary}</p>}
            {run.error && <p className="mt-1.5 text-[#b3261e]">{run.error}</p>}
            <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#8a978c]">
              {run.model && <span>{modelLabel(run.model)}</span>}
              {run.usage && <span>· {usageLine(run.usage)}</span>}
              {unchanged > 0 && <span>· {unchanged} ملاحظة قائمة بلا تغيير</span>}
              {run.status === 'done' && (
                <button type="button" aria-expanded={open === run.id} onClick={() => setOpen(value => (value === run.id ? '' : run.id))} className="font-semibold text-[#2f7a55] hover:underline">
                  {open === run.id ? 'إخفاء الخطوات' : `كيف وصل لذلك؟${run.tool_calls ? ` (${run.tool_calls} تحقق)` : ''}`}
                </button>
              )}
            </p>
            {open === run.id && <div className="mt-2 overflow-hidden rounded-xl border border-[#e2e7dc]"><TraceView runId={run.id} /></div>}
          </li>
        )
      })}
    </ul>
  )
}

/** كل خطوة قام بها الوكيل في تشغيل واحد: ما قاله، وكل أداة استدعاها بمدخلاتها ونتيجتها. */
export function TraceView({ runId }: { runId: string }) {
  const { data, error, loading } = useView<{ run: Run | null }>('log', { run: runId })
  const run = data?.run
  if (loading && !data) return <Empty>جاري التحميل…</Empty>
  if (error) return <p className="px-4 py-3 text-sm text-[#b3261e]">{error}</p>
  if (!run) return null
  return (
    <div>
      {(run.answer && run.kind !== 'chat') && <div className="border-b border-[#e8ece3] px-4 py-3"><p className="mb-1 text-xs font-bold text-[#527367]">جوابه</p><Lines text={run.answer} /></div>}
      {(run.trace ?? []).length === 0 ? <Empty>لا خطوات مسجّلة.</Empty> : (
        <ol className="divide-y divide-[#e8ece3]">
          {(run.trace ?? []).map((step, index) => (
            <li key={index} className="px-4 py-3 text-sm leading-7">
              {step.say ? <p className="whitespace-pre-line text-[#2c4a40]">{step.say}</p> : (
                <>
                  <p className="font-bold">{step.tool} {step.error && <Tag tone="alert">رُفض</Tag>}</p>
                  <p dir="ltr" className="break-all text-left font-mono text-xs text-[#527367]">{step.input}</p>
                  {step.result && <p dir="auto" className="mt-1 line-clamp-4 break-all text-xs text-[#627367]">{step.result}</p>}
                </>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

export function LogSection({ agents, agent, onAgent }: { agents: AgentRow[]; agent: string; onAgent: (key: string) => void }) {
  const [kind, setKind] = useState('')
  const list = useView<{ runs: Run[] }>('log', { ...(agent ? { agent } : {}), ...(kind ? { kind } : {}) })
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select value={agent} onChange={event => onAgent(event.target.value)} aria-label="الوكيل" className={selectClass}>
          <option value="">كل الوكلاء</option>
          {agents.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
        </select>
        <select value={kind} onChange={event => setKind(event.target.value)} aria-label="النوع" className={selectClass}>
          <option value="">كل الأنواع</option>
          {Object.entries(RUN_KIND_AR).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        {list.loading && <Loader2 size={16} className="animate-spin text-[#527367]" />}
      </div>
      <ErrorNote>{list.error}</ErrorNote>
      <Card title="سجل التشغيل" note="كل مرة عمل فيها وكيل: متى، كم أخذ، بأي موديل، كم استهلك، وما سُئل وما أجاب.">
        {list.loading && !list.data ? <Empty>جاري التحميل…</Empty> : (list.data?.runs ?? []).length === 0 ? <Empty>لا تشغيلات بهذا التصنيف.</Empty> : <RunList runs={list.data?.runs ?? []} showAgent={!agent} />}
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------- المراسلات

const MESSAGE_KIND_AR: Record<string, string> = { question: 'سؤال', answer: 'جواب', directive: 'توجيه', decision: 'قرار' }
type MessageFilter = 'all' | 'decision' | 'directive' | 'qa'

export function MessagesSection() {
  const [date, setDate] = useState('')
  const [filter, setFilter] = useState<MessageFilter>('all')
  const { data, error, loading } = useView<{
    date: string; dates: string[]; findingTitles: Record<string, string>
    messages: { id: string; from_key: string; to_key: string; kind: string; body: string; finding_id: string | null; created_at: string }[]
  }>('messages', date ? { date } : {})
  const all = data?.messages ?? []
  const match = (kind: string, key: MessageFilter) => key === 'all' || (key === 'qa' ? kind === 'question' || kind === 'answer' : kind === key)
  const messages = all.filter(item => match(item.kind, filter))
  const count = (key: MessageFilter) => all.filter(item => match(item.kind, key)).length
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {(data?.dates.length ?? 0) > 1 && (
          <select value={data?.date ?? ''} onChange={event => setDate(event.target.value)} aria-label="التاريخ" className={selectClass}>
            {data?.dates.map(item => <option key={item} value={item}>{longDate(item)}</option>)}
          </select>
        )}
        <Segmented
          label="نوع المراسلة" value={filter} onChange={setFilter}
          items={[{ key: 'all', label: 'الكل', count: count('all') }, { key: 'decision', label: 'قرارات', count: count('decision') }, { key: 'directive', label: 'توجيهات', count: count('directive') }, { key: 'qa', label: 'أسئلة وأجوبة', count: count('qa') }]}
        />
      </div>
      <ErrorNote>{error}</ErrorNote>
      <Card title="ما دار بين المدير ووكلائه" note="قراراته على ملاحظاتهم، أسئلته وأجوبتهم، وتوجيهاته لهم.">
        {loading && !data ? <Empty>جاري التحميل…</Empty> : messages.length === 0 ? <Empty>لا مراسلات بهذا التصنيف في هذا اليوم.</Empty> : (
          <ul className="divide-y divide-[#e8ece3]">
            {messages.map(message => (
              <li key={message.id} className="px-4 py-3.5 text-sm md:px-5">
                <p className="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-[#627367]">
                  <b className="text-[#183d32]">{agentName(message.from_key)}</b> ← <b className="text-[#183d32]">{agentName(message.to_key)}</b>
                  <Tag tone={message.kind === 'question' ? 'info' : message.kind === 'directive' ? 'warn' : 'plain'}>{MESSAGE_KIND_AR[message.kind] ?? message.kind}</Tag>
                  <span>{clock(message.created_at)}</span>
                </p>
                {message.finding_id && data?.findingTitles[message.finding_id] && <p className="mb-1 text-xs leading-5 text-[#527367]">عن: {data.findingTitles[message.finding_id]}</p>}
                <Lines text={message.body} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------- التحذيرات

/** تحذير واحد: يظهر في «اليوم» ما دمت لم تطّلع عليه، وفي «النظام ← التحذيرات» دائمًا. */
export function AlertItem({ alert, onChanged }: { alert: Alert; onChanged: () => void }) {
  const { busy, error, act } = useAction(onChanged)
  const pending = alert.status !== 'acked'
  return (
    <li className="flex">
      <span aria-hidden className={`w-1 shrink-0 ${pending ? 'bg-[#c9372c]' : 'bg-[#c3ccbf]'}`} />
      <div className="min-w-0 flex-1 px-3.5 py-3.5 md:px-5">
        <p className="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-[#627367]">
          <Tag tone={pending ? 'alert' : 'plain'}>{alert.status === 'acked' ? 'اطّلعت عليه' : alert.status === 'sent' ? 'أُرسل لجوالك' : 'مسجَّل'}</Tag>
          {alert.owner_feedback && <Tag tone={alert.owner_feedback === 'useful' ? 'good' : 'warn'}>{alert.owner_feedback === 'useful' ? 'في محله' : 'لم يكن يستحق'}</Tag>}
          <span>{dateTime(alert.created_at)}</span>
        </p>
        <p className="text-sm font-bold leading-7">{alert.title}</p>
        <Lines text={alert.body} className="mt-1 text-[#2c4a40]" />
        {pending && (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button disabled={!!busy} onClick={() => void act('ack', { action: 'alert_ack', id: alert.id, feedback: 'useful' })}><ThumbsUp size={15} />في محله</Button>
            <Button disabled={!!busy} onClick={() => void act('ack', { action: 'alert_ack', id: alert.id, feedback: 'not_useful' })}><ThumbsDown size={15} />لم يكن يستحق</Button>
          </div>
        )}
        <ErrorNote>{error}</ErrorNote>
      </div>
    </li>
  )
}

export function AlertsSection({ alertsLive, onChanged }: { alertsLive: boolean; onChanged: () => void }) {
  const { data, error, loading, reload } = useView<{ alerts: (Alert & { sent_at: string | null })[] }>('alerts')
  const changed = () => { void reload(true); onChanged() }
  return (
    <div className="space-y-4">
      <ErrorNote>{error}</ErrorNote>
      <Card title="كل التحذيرات العاجلة" note={alertsLive ? 'ترن على جوالك فور رفعها، وتظهر أعلى «اليوم» حتى تطّلع عليها.' : 'وضع التجربة: التحذيرات تُسجَّل هنا ولا ترن. فعّل الرنين من الإعدادات حين تثق بها.'}>
        {loading && !data ? <Empty>جاري التحميل…</Empty> : (data?.alerts ?? []).length === 0 ? <Empty>لا تحذيرات. المدير يرفع التحذير فقط حين يوجد ضرر قريب يمكن منعه.</Empty> : (
          <ul className="divide-y divide-[#e8ece3]">{data?.alerts.map(alert => <AlertItem key={alert.id} alert={alert} onChanged={changed} />)}</ul>
        )}
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------- الإعدادات

const DAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت']
export const hourLabel = (hour: number) => `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? 'صباحًا' : 'مساءً'}`

/** حقل بعنوان فوقه (قوائم الإعدادات). */
export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="flex flex-col gap-1 text-xs font-semibold text-[#527367]">{label}{children}</label>
)

export function SettingsSection({ settings, bridgeOnline, onChanged }: { settings: AgentSettings; bridgeOnline: boolean; onChanged: () => void }) {
  const { busy, error, act } = useAction(onChanged)
  const set = (patch: Partial<AgentSettings>) => void act('settings', { action: 'settings', ...patch })
  const hours = Array.from({ length: 24 }, (_, hour) => hour)
  return (
    <div className="space-y-4">
      <ErrorNote>{error}</ErrorNote>
      <Card title="الدورة اليومية" note="الوكلاء يعملون على كمبيوتر المساعد في المحل، باشتراكاتك (Claude، وChatGPT لـCodex، وGoogle لـGemini). إن كان الكمبيوتر مطفأ وقت الموعد، تبدأ الدورة عند أول تشغيل له في اليوم نفسه.">
        <div className="divide-y divide-[#e8ece3]">
          <Toggle
            checked={settings.enabled} disabled={!!busy} label="الدورة اليومية التلقائية"
            hint={`كل صباح: الوكلاء يراجعون يوم أمس، ثم المدير يكتب لك التقرير. ${bridgeOnline ? '' : 'كمبيوتر المساعد غير متصل الآن.'}`}
            onChange={value => set({ enabled: value })}
          />
          <div className="grid grid-cols-2 gap-3 px-4 py-3.5 sm:grid-cols-3 md:px-5">
            <Field label="ساعة البدء">
              <select value={settings.run_hour} disabled={!!busy} onChange={event => set({ run_hour: Number(event.target.value) })} className={selectClass}>{hours.map(hour => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}</select>
            </Field>
            <Field label="يوم التقرير الأسبوعي">
              <select value={settings.weekly_dow} disabled={!!busy} onChange={event => set({ weekly_dow: Number(event.target.value) })} className={selectClass}>{DAYS_AR.map((day, index) => <option key={day} value={index}>{day}</option>)}</select>
            </Field>
            <Field label="ساعة التقرير الأسبوعي">
              <select value={settings.weekly_hour} disabled={!!busy} onChange={event => set({ weekly_hour: Number(event.target.value) })} className={selectClass}>{hours.map(hour => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}</select>
            </Field>
          </div>
        </div>
      </Card>
      <Card title="الإشعارات على جوالك">
        <div className="divide-y divide-[#e8ece3]">
          <Toggle checked={settings.digest_push} disabled={!!busy} label="إشعار حين يجهز تقرير المدير" hint="إشعار واحد في اليوم بعنوان التقرير." onChange={value => set({ digest_push: value })} />
          <Toggle
            checked={settings.alerts_live} disabled={!!busy} label="رنين التحذير العاجل"
            hint="مطفأ = وضع التجربة: التحذيرات تُسجَّل في اللوحة فقط. شغّله بعد أن تراجع تحذيرات أسبوع أو أسبوعين وتجدها في محلها."
            onChange={value => set({ alerts_live: value })}
          />
          <div className="px-4 py-3.5 md:px-5">
            <Field label="أقصى تحذيرات في اليوم">
              <select value={settings.max_alerts_per_day} disabled={!!busy} onChange={event => set({ max_alerts_per_day: Number(event.target.value) })} className={`${selectClass} w-24`}>{[0, 1, 2, 3, 5].map(value => <option key={value} value={value}>{value}</option>)}</select>
            </Field>
          </div>
        </div>
      </Card>
      <Card>
        <Disclosure title="حدود النظام" note="ما الذي يستطيعه الوكلاء وما الذي لا يستطيعونه.">
          <ul className="list-inside list-disc space-y-1.5 px-4 pb-4 text-sm leading-7 text-[#2c4a40] md:px-5">
            <li>الوكلاء يقرؤون ويحللون ويقترحون فقط. لا يغيّر أي وكيل طلبًا ولا مبلغًا ولا راتبًا.</li>
            <li>الأرقام من استعلامات ثابتة على النظام. الوكيل يفسّرها ويربط بينها ولا يخترع رقمًا.</li>
            <li>النظام يرفض أي ملاحظة بلا دليل، وأي تسمية لشخص بلا أرقام تسندها.</li>
            <li>كل وكيل له ذاكرته: دروسه، توجيهات المدير، وما طلبت منه حفظه. تراها وتحذف منها في «الوكلاء ← التوجيه».</li>
            <li>لا يخرج من أي وكيل نص يشبه مفتاحًا سريًا أو رمز دخول؛ يُحجب قبل أن يصل إلى اللوحة.</li>
          </ul>
        </Disclosure>
      </Card>
    </div>
  )
}
