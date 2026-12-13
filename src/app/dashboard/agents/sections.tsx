'use client'

/** تبويبات لوحة «مساعد ياسمين الشام» غير «اليوم» و«الوكلاء» (agent-panel.tsx): الملاحظات، التقارير، المراسلات، التحذيرات، السجل، الإعدادات. */
import { useMemo, useState } from 'react'
import { ChevronDown, Loader2, ThumbsDown, ThumbsUp } from 'lucide-react'
import { type AgentRow, type AgentSettings } from '@/lib/agents/types'
import {
  Button, Card, CONFIDENCE_AR, Empty, ErrorNote, FINDING_STATUS_AR, FINDING_TYPE_AR, HEALTH_AR, Lines, RESPONSIBLE_AR,
  RUN_KIND_AR, RUN_STATUS_AR, SEVERITY_AR, Tag, Toggle, agentName, agentsApi, clock, dateTime, duration, healthTone, longDate, modelLabel, severityTone, shortDate, usageLine, useView,
  type Alert, type Finding, type Highlight, type Report, type Run,
} from './shared'

export const inputClass = 'w-full rounded-lg border border-[#cbd4c7] bg-white px-3 py-2 text-sm outline-none focus:border-[#2f7a55]'
export const selectClass = 'rounded-lg border border-[#cbd4c7] bg-white px-3 py-2 text-sm font-semibold'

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

// ---------------------------------------------------------------- بطاقة الملاحظة

export function FindingCard({ finding, onChanged }: { finding: Finding; onChanged?: () => void }) {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState(finding.owner_note ?? '')
  const { busy, error, act } = useAction(onChanged)
  const evidence = finding.evidence ?? {}
  const orders = evidence.orders ?? []
  const alterations = evidence.alterations ?? []
  const metrics = Object.entries(evidence.metrics ?? {})
  const feedback = (value: 'useful' | 'not_useful') =>
    act(value, { action: 'finding_feedback', id: finding.id, feedback: finding.owner_feedback === value ? null : value })
  return (
    <li className="px-5 py-4">
      <button type="button" onClick={() => setOpen(value => !value)} aria-expanded={open} className="flex w-full items-start gap-3 text-right">
        <ChevronDown size={18} className={`mt-1 shrink-0 text-[#627367] transition-transform ${open ? 'rotate-180' : ''}`} />
        <span className="min-w-0 flex-1">
          <span className="mb-1.5 flex flex-wrap items-center gap-1.5">
            <Tag tone={severityTone(finding.type === 'positive' ? 'positive' : finding.severity)}>{finding.type === 'positive' ? 'شيء جيد' : SEVERITY_AR[finding.severity]}</Tag>
            {finding.type !== 'positive' && <Tag>{FINDING_TYPE_AR[finding.type]}</Tag>}
            <Tag>{agentName(finding.agent_key)}</Tag>
            {finding.status !== 'confirmed' && <Tag tone={finding.status === 'new' ? 'info' : finding.status === 'resolved' ? 'good' : 'plain'}>{FINDING_STATUS_AR[finding.status]}</Tag>}
            {finding.occurrences > 1 && <Tag>تكررت {finding.occurrences} مرة منذ {shortDate(finding.first_seen)}</Tag>}
            {finding.owner_feedback && <Tag tone={finding.owner_feedback === 'useful' ? 'good' : 'warn'}>{finding.owner_feedback === 'useful' ? 'قيّمتها مفيدة' : 'قيّمتها غير مفيدة'}</Tag>}
          </span>
          <span className="block text-sm font-bold leading-7">{finding.title}</span>
        </span>
      </button>
      {open && (
        <div className="mr-8 mt-3 space-y-3">
          <Lines text={finding.detail} className="text-[#2c4a40]" />
          {finding.suggestion && (
            <div className="rounded-xl border border-[#cfe3d6] bg-[#f1f8f3] p-3">
              <p className="mb-1 text-xs font-bold text-[#2f7a55]">الاقتراح</p>
              <Lines text={finding.suggestion} />
            </div>
          )}
          {(orders.length > 0 || alterations.length > 0 || metrics.length > 0) && (
            <div className="text-xs leading-6 text-[#527367]">
              <p className="mb-1 font-bold">الدليل</p>
              {orders.length > 0 && <p>طلبات: <span dir="ltr" className="font-semibold tabular-nums">{orders.join(' · ')}</span></p>}
              {alterations.length > 0 && <p>تعديلات: <span dir="ltr" className="font-semibold tabular-nums">{alterations.join(' · ')}</span></p>}
              {metrics.length > 0 && <p>أرقام: {metrics.map(([key, value]) => `${key} = ${value}`).join(' · ')}</p>}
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
            <div className="space-y-2 border-t border-[#e2e7dc] pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => void feedback('useful')} disabled={!!busy} kind={finding.owner_feedback === 'useful' ? 'primary' : 'soft'}><ThumbsUp size={15} />مفيدة</Button>
                <Button onClick={() => void feedback('not_useful')} disabled={!!busy} kind={finding.owner_feedback === 'not_useful' ? 'primary' : 'soft'}><ThumbsDown size={15} />غير مفيدة</Button>
                {(finding.status === 'new' || finding.status === 'confirmed') && (
                  <Button onClick={() => void act('resolve', { action: 'finding_status', id: finding.id, status: 'resolved' })} disabled={!!busy}>انحلّت</Button>
                )}
                {busy && <Loader2 size={16} className="animate-spin text-[#527367]" />}
              </div>
              <form
                className="flex flex-wrap gap-2"
                onSubmit={event => { event.preventDefault(); void act('note', { action: 'finding_feedback', id: finding.id, feedback: finding.owner_feedback, note }) }}
              >
                <input value={note} onChange={event => setNote(event.target.value)} maxLength={400} placeholder="ملاحظتك للوكيل (يقرؤها غدًا ويتعلّم منها)" className={`${inputClass} min-w-0 flex-1`} />
                <Button type="submit" disabled={!!busy || note === (finding.owner_note ?? '')}>حفظ</Button>
              </form>
              <ErrorNote>{error}</ErrorNote>
            </div>
          )}
        </div>
      )}
    </li>
  )
}

// ---------------------------------------------------------------- الملاحظات

export function FindingsTab({ agents }: { agents: AgentRow[] }) {
  const [status, setStatus] = useState('open')
  const [agent, setAgent] = useState('')
  const [severity, setSeverity] = useState('')
  const { data, error, loading, reload } = useView<{ findings: Finding[] }>('findings', { status, agent, severity })
  const findings = data?.findings ?? []
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <select value={status} onChange={event => setStatus(event.target.value)} aria-label="الحالة" className={selectClass}>
          <option value="open">المفتوحة</option>
          <option value="new">جديدة لم يقرر فيها المدير</option>
          <option value="confirmed">مؤكدة</option>
          <option value="resolved">انحلّت</option>
          <option value="rejected">رفضها المدير</option>
          <option value="merged">مدموجة</option>
          <option value="all">الكل</option>
        </select>
        <select value={agent} onChange={event => setAgent(event.target.value)} aria-label="الوكيل" className={selectClass}>
          <option value="">كل الوكلاء</option>
          {agents.filter(item => item.role === 'specialist').map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
        </select>
        <select value={severity} onChange={event => setSeverity(event.target.value)} aria-label="الأهمية" className={selectClass}>
          <option value="">كل الدرجات</option>
          <option value="urgent">عاجل</option>
          <option value="important">مهم</option>
          <option value="normal">عادي</option>
        </select>
      </div>
      <ErrorNote>{error}</ErrorNote>
      <Card title={`الملاحظات (${findings.length})`} note="تقييمك «مفيدة / غير مفيدة» وملاحظتك يقرؤهما الوكيل والمدير في اليوم التالي ويغيّران ما يرفعانه.">
        {loading && !data ? <Empty>جاري التحميل…</Empty> : findings.length === 0 ? <Empty>لا ملاحظات بهذا التصنيف.</Empty> : (
          <ul className="divide-y divide-[#e2e7dc]">{findings.map(item => <FindingCard key={item.id} finding={item} onChanged={() => void reload(true)} />)}</ul>
        )}
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------- التقرير

/** تقييم بند التقرير بضغطة: يُكتب على كل الملاحظات التي يستند إليها، فيقرؤه الوكيل والمدير غدًا. */
function HighlightRating({ findings, onChanged }: { findings: Finding[]; onChanged: () => void }) {
  const { busy, error, act } = useAction(onChanged)
  const current = findings.every(item => item.owner_feedback === 'useful') ? 'useful' : findings.every(item => item.owner_feedback === 'not_useful') ? 'not_useful' : null
  const rate = async (value: 'useful' | 'not_useful') => {
    const next = current === value ? null : value
    for (const finding of findings) {
      if (!(await act(value, { action: 'finding_feedback', id: finding.id, feedback: next, note: finding.owner_note ?? undefined }))) return
    }
  }
  return (
    <div className="mr-2 mt-2 flex flex-wrap items-center gap-2">
      <Button onClick={() => void rate('useful')} disabled={!!busy} kind={current === 'useful' ? 'primary' : 'soft'}><ThumbsUp size={15} />مفيد</Button>
      <Button onClick={() => void rate('not_useful')} disabled={!!busy} kind={current === 'not_useful' ? 'primary' : 'soft'}><ThumbsDown size={15} />غير مفيد</Button>
      {busy && <Loader2 size={16} className="animate-spin text-[#527367]" />}
      <ErrorNote>{error}</ErrorNote>
    </div>
  )
}

export function ReportView({ report, cited, onChanged }: { report: Report; cited: Finding[]; onChanged?: () => void }) {
  const byId = useMemo(() => new Map(cited.map(item => [item.id, item])), [cited])
  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-[#b9cdbb] bg-[#e5efe3] p-5 md:p-6">
        <p className="mb-2 text-xs font-bold text-[#527367]">
          {report.kind === 'manager_weekly' ? 'التقرير الأسبوعي' : 'تقرير المدير'} · {longDate(report.report_date)} · {clock(report.created_at)}{report.model ? ` · ${modelLabel(report.model)}` : ''}
        </p>
        <h2 className="text-xl font-bold leading-9 md:text-2xl">{report.title}</h2>
      </div>
      <Card title="الأهم">
        <ul className="divide-y divide-[#e2e7dc]">
          {(report.highlights ?? []).map((item: Highlight, index) => {
            const linked = (item.finding_ids ?? []).map(id => byId.get(id)).filter((value): value is Finding => !!value)
            return (
              <li key={index} className="px-5 py-4">
                <div className="flex items-start gap-3">
                  <Tag tone={severityTone(item.severity)}>{item.severity === 'positive' ? 'جيد' : SEVERITY_AR[item.severity]}</Tag>
                  <p className="min-w-0 flex-1 text-sm font-semibold leading-7">{item.text}</p>
                </div>
                {onChanged && linked.length > 0 && <HighlightRating findings={linked} onChanged={onChanged} />}
                {linked.length > 0 && <ul className="mr-2 mt-2 divide-y divide-[#eef1ea] rounded-xl border border-[#e2e7dc]">{linked.map(finding => <FindingCard key={finding.id} finding={finding} onChanged={onChanged} />)}</ul>}
              </li>
            )
          })}
        </ul>
      </Card>
      <Card title="التفصيل"><div className="px-5 py-4"><Lines text={report.body} /></div></Card>
    </div>
  )
}

export function ReportsTab() {
  const [id, setId] = useState('')
  const { data, error, loading, reload } = useView<{ reports: Pick<Report, 'id' | 'kind' | 'report_date' | 'title'>[]; report: Report | null; citedFindings: Finding[] }>('reports', id ? { id } : {})
  return (
    <div className="grid gap-5 lg:grid-cols-[260px_1fr]">
      <Card title="كل التقارير">
        {(data?.reports ?? []).length === 0 ? <Empty>لا تقارير بعد.</Empty> : (
          <ul className="max-h-[70vh] divide-y divide-[#e2e7dc] overflow-y-auto">
            {data?.reports.map(item => (
              <li key={item.id}>
                <button type="button" onClick={() => setId(item.id)} className={`block w-full px-4 py-3 text-right text-sm hover:bg-[#f4f5ef] ${data.report?.id === item.id ? 'bg-[#edf1e7] font-bold' : ''}`}>
                  <span className="flex items-center gap-2"><span>{shortDate(item.report_date)}</span>{item.kind === 'manager_weekly' && <Tag tone="info">أسبوعي</Tag>}</span>
                  <span className="mt-1 line-clamp-2 block text-xs leading-5 text-[#627367]">{item.title}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <div>
        <ErrorNote>{error}</ErrorNote>
        {loading && !data ? <Empty>جاري التحميل…</Empty> : data?.report ? <ReportView report={data.report} cited={data.citedFindings} onChanged={() => void reload(true)} /> : <Empty>اختر تقريرًا من القائمة.</Empty>}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- السجل

export function RunList({ runs, onOpen }: { runs: Run[]; onOpen?: (id: string) => void }) {
  return (
    <ul className="divide-y divide-[#e2e7dc]">
      {runs.map(run => {
        const asked = run.kind === 'chat' || (run.kind === 'task' && run.request && run.request !== 'cycle' && run.request !== 'weekly') || run.kind === 'followup'
        return (
          <li key={run.id} className="px-5 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="font-bold">{agentName(run.agent_key)}</span>
              <Tag>{RUN_KIND_AR[run.kind] ?? run.kind}</Tag>
              <Tag tone={run.status === 'failed' ? 'alert' : run.status === 'done' ? 'good' : 'info'}>{RUN_STATUS_AR[run.status]}</Tag>
              {run.health && <Tag tone={healthTone(run.health)}>{HEALTH_AR[run.health]}</Tag>}
              {run.fallback_from && <Tag tone="warn">بالبديل بدل {modelLabel(run.fallback_from)}</Tag>}
              <span className="text-xs text-[#627367]">{dateTime(run.created_at)} · {duration(run.duration_ms)}{run.tool_calls ? ` · ${run.tool_calls} تحقق` : ''}{run.model ? ` · ${modelLabel(run.model)}` : ''}{run.usage ? ` · ${usageLine(run.usage)}` : ''}</span>
              {onOpen && run.status === 'done' && <button type="button" onClick={() => onOpen(run.id)} className="text-xs font-semibold text-[#2f7a55] hover:underline">كيف وصل لذلك؟</button>}
            </div>
            {asked && run.request && <p className="mt-1.5 leading-7"><b className="text-[#527367]">{run.kind === 'followup' ? 'سؤال المدير: ' : 'سؤالك: '}</b>{run.request}</p>}
            {asked && run.answer && <p className="mt-1 line-clamp-4 whitespace-pre-line leading-7 text-[#2c4a40]">{run.answer}</p>}
            {run.summary && <p className="mt-1.5 line-clamp-3 whitespace-pre-line leading-7 text-[#2c4a40]">{run.summary}</p>}
            {run.error && <p className="mt-1.5 text-[#b3261e]">{run.error}</p>}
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
  if (error) return <p className="px-5 py-3 text-sm text-[#b3261e]">{error}</p>
  if (!run) return null
  return (
    <div>
      {(run.answer && run.kind !== 'chat') && <div className="border-b border-[#e2e7dc] px-5 py-3"><p className="mb-1 text-xs font-bold text-[#527367]">جوابه</p><Lines text={run.answer} /></div>}
      {(run.trace ?? []).length === 0 ? <Empty>لا خطوات مسجّلة.</Empty> : (
        <ol className="divide-y divide-[#e2e7dc]">
          {(run.trace ?? []).map((step, index) => (
            <li key={index} className="px-5 py-3 text-sm leading-7">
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

export function LogTab({ agents }: { agents: AgentRow[] }) {
  const [runId, setRunId] = useState('')
  const [agent, setAgent] = useState('')
  const [kind, setKind] = useState('')
  const list = useView<{ runs: Run[] }>('log', { ...(agent ? { agent } : {}), ...(kind ? { kind } : {}) })
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        <select value={agent} onChange={event => setAgent(event.target.value)} aria-label="الوكيل" className={selectClass}>
          <option value="">كل الوكلاء</option>
          {agents.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
        </select>
        <select value={kind} onChange={event => setKind(event.target.value)} aria-label="النوع" className={selectClass}>
          <option value="">كل الأنواع</option>
          {Object.entries(RUN_KIND_AR).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      <ErrorNote>{list.error}</ErrorNote>
      {runId && (
        <Card title="مسار العمل" note="كل خطوة تحقق قام بها الوكيل قبل أن يكتب." action={<Button onClick={() => setRunId('')}>إغلاق</Button>}>
          <TraceView runId={runId} />
        </Card>
      )}
      <Card title="سجل التشغيل" note="كل مرة عمل فيها وكيل: متى، كم أخذ، بأي موديل، كم استهلك، وما سُئل وما أجاب.">
        {list.loading && !list.data ? <Empty>جاري التحميل…</Empty> : (list.data?.runs ?? []).length === 0 ? <Empty>لا تشغيلات بهذا التصنيف.</Empty> : <RunList runs={list.data?.runs ?? []} onOpen={setRunId} />}
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------- المراسلات

const MESSAGE_KIND_AR: Record<string, string> = { question: 'سؤال', answer: 'جواب', directive: 'توجيه', decision: 'قرار' }

export function MessagesTab() {
  const [date, setDate] = useState('')
  const { data, error, loading } = useView<{
    date: string; dates: string[]; findingTitles: Record<string, string>
    messages: { id: string; from_key: string; to_key: string; kind: string; body: string; finding_id: string | null; created_at: string }[]
  }>('messages', date ? { date } : {})
  return (
    <div className="space-y-4">
      {(data?.dates.length ?? 0) > 1 && (
        <select value={data?.date ?? ''} onChange={event => setDate(event.target.value)} aria-label="التاريخ" className={selectClass}>
          {data?.dates.map(item => <option key={item} value={item}>{longDate(item)}</option>)}
        </select>
      )}
      <ErrorNote>{error}</ErrorNote>
      <Card title="ما دار بين المدير ووكلائه" note="قراراته على ملاحظاتهم، أسئلته وأجوبتهم، وتوجيهاته لهم.">
        {loading && !data ? <Empty>جاري التحميل…</Empty> : (data?.messages ?? []).length === 0 ? <Empty>لا مراسلات في هذا اليوم.</Empty> : (
          <ul className="divide-y divide-[#e2e7dc]">
            {data?.messages.map(message => (
              <li key={message.id} className="px-5 py-3.5 text-sm">
                <p className="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-[#627367]">
                  <b className="text-[#183d32]">{agentName(message.from_key)}</b> ← <b className="text-[#183d32]">{agentName(message.to_key)}</b>
                  <Tag tone={message.kind === 'question' ? 'info' : message.kind === 'directive' ? 'warn' : 'plain'}>{MESSAGE_KIND_AR[message.kind] ?? message.kind}</Tag>
                  <span>{clock(message.created_at)}</span>
                </p>
                {message.finding_id && data.findingTitles[message.finding_id] && <p className="mb-1 text-xs leading-5 text-[#527367]">عن: {data.findingTitles[message.finding_id]}</p>}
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

export function AlertsTab({ alertsLive }: { alertsLive: boolean }) {
  const { data, error, loading, reload } = useView<{ alerts: (Alert & { sent_at: string | null })[] }>('alerts')
  const { busy, error: actionError, act } = useAction(() => reload(true))
  return (
    <div className="space-y-4">
      <ErrorNote>{error || actionError}</ErrorNote>
      <Card title="التحذيرات العاجلة" note={alertsLive ? 'ترن على جوالك فور رفعها.' : 'النظام في وضع التجربة: التحذيرات تُسجَّل هنا ولا ترن. فعّل الرنين من الإعدادات حين تثق بها.'}>
        {loading && !data ? <Empty>جاري التحميل…</Empty> : (data?.alerts ?? []).length === 0 ? <Empty>لا تحذيرات. المدير يرفع التحذير فقط حين يوجد ضرر قريب يمكن منعه.</Empty> : (
          <ul className="divide-y divide-[#e2e7dc]">
            {data?.alerts.map(alert => (
              <li key={alert.id} className="px-5 py-4">
                <p className="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-[#627367]">
                  <Tag tone={alert.status === 'acked' ? 'plain' : 'alert'}>{alert.status === 'acked' ? 'اطّلعت عليه' : alert.status === 'sent' ? 'أُرسل لجوالك' : 'مسجَّل'}</Tag>
                  {alert.owner_feedback && <Tag tone={alert.owner_feedback === 'useful' ? 'good' : 'warn'}>{alert.owner_feedback === 'useful' ? 'في محله' : 'لم يكن يستحق'}</Tag>}
                  <span>{dateTime(alert.created_at)}</span>
                </p>
                <p className="text-sm font-bold leading-7">{alert.title}</p>
                <Lines text={alert.body} className="mt-1 text-[#2c4a40]" />
                {alert.status !== 'acked' && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button disabled={!!busy} onClick={() => void act('ack', { action: 'alert_ack', id: alert.id, feedback: 'useful' })}><ThumbsUp size={15} />في محله</Button>
                    <Button disabled={!!busy} onClick={() => void act('ack', { action: 'alert_ack', id: alert.id, feedback: 'not_useful' })}><ThumbsDown size={15} />لم يكن يستحق</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------- الإعدادات

const DAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت']
const hourLabel = (hour: number) => `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? 'صباحًا' : 'مساءً'}`

export function SettingsTab({ settings, bridgeOnline, onChanged }: { settings: AgentSettings; bridgeOnline: boolean; onChanged: () => void }) {
  const { busy, error, act } = useAction(onChanged)
  const set = (patch: Partial<AgentSettings>) => void act('settings', { action: 'settings', ...patch })
  const hours = Array.from({ length: 24 }, (_, hour) => hour)
  return (
    <div className="space-y-5">
      <ErrorNote>{error}</ErrorNote>
      <Card title="التشغيل" note="الوكلاء يعملون على كمبيوتر المساعد في المحل، باشتراكاتك (Claude، وChatGPT لـCodex، وGoogle لـGemini). إن كان الكمبيوتر مطفأ وقت الموعد، تبدأ الدورة عند أول تشغيل له في اليوم نفسه.">
        <div className="divide-y divide-[#e2e7dc]">
          <Toggle
            checked={settings.enabled} disabled={!!busy} label="الدورة اليومية التلقائية"
            hint={`كل صباح: الوكلاء يراجعون يوم أمس، ثم المدير يكتب لك التقرير. ${bridgeOnline ? '' : 'كمبيوتر المساعد غير متصل الآن.'}`}
            onChange={value => set({ enabled: value })}
          />
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-3.5 text-sm">
            <label className="flex items-center gap-2">ساعة البدء
              <select value={settings.run_hour} disabled={!!busy} onChange={event => set({ run_hour: Number(event.target.value) })} className={selectClass}>{hours.map(hour => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}</select>
            </label>
            <label className="flex items-center gap-2">التقرير الأسبوعي يوم
              <select value={settings.weekly_dow} disabled={!!busy} onChange={event => set({ weekly_dow: Number(event.target.value) })} className={selectClass}>{DAYS_AR.map((day, index) => <option key={day} value={index}>{day}</option>)}</select>
            </label>
            <label className="flex items-center gap-2">الساعة
              <select value={settings.weekly_hour} disabled={!!busy} onChange={event => set({ weekly_hour: Number(event.target.value) })} className={selectClass}>{hours.map(hour => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}</select>
            </label>
          </div>
        </div>
      </Card>
      <Card title="الإشعارات على جوالك">
        <div className="divide-y divide-[#e2e7dc]">
          <Toggle checked={settings.digest_push} disabled={!!busy} label="إشعار حين يجهز تقرير المدير" hint="إشعار واحد في اليوم بعنوان التقرير." onChange={value => set({ digest_push: value })} />
          <Toggle
            checked={settings.alerts_live} disabled={!!busy} label="رنين التحذير العاجل"
            hint="مطفأ = وضع التجربة: التحذيرات تُسجَّل في اللوحة فقط. شغّله بعد أن تراجع تحذيرات أسبوع أو أسبوعين وتجدها في محلها."
            onChange={value => set({ alerts_live: value })}
          />
          <div className="flex items-center gap-2 px-5 py-3.5 text-sm">
            <label className="flex items-center gap-2">أقصى تحذيرات في اليوم
              <select value={settings.max_alerts_per_day} disabled={!!busy} onChange={event => set({ max_alerts_per_day: Number(event.target.value) })} className={selectClass}>{[0, 1, 2, 3, 5].map(value => <option key={value} value={value}>{value}</option>)}</select>
            </label>
          </div>
        </div>
      </Card>
      <Card title="حدود النظام">
        <ul className="list-inside list-disc space-y-1.5 px-5 py-4 text-sm leading-7 text-[#2c4a40]">
          <li>الوكلاء يقرؤون ويحللون ويقترحون فقط. لا يغيّر أي وكيل طلبًا ولا مبلغًا ولا راتبًا.</li>
          <li>الأرقام من استعلامات ثابتة على النظام. الوكيل يفسّرها ويربط بينها ولا يخترع رقمًا.</li>
          <li>النظام يرفض أي ملاحظة بلا دليل، وأي تسمية لشخص بلا أرقام تسندها.</li>
          <li>كل وكيل له ذاكرته: دروسه، توجيهات المدير، وما طلبت منه حفظه. تراها وتحذف منها في تبويب «الوكلاء».</li>
          <li>لا يخرج من أي وكيل نص يشبه مفتاحًا سريًا أو رمز دخول؛ يُحجب قبل أن يصل إلى اللوحة.</li>
        </ul>
      </Card>
    </div>
  )
}
