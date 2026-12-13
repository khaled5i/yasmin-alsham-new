'use client'

/**
 * قسم «الوكلاء» وقسم «الاستهلاك» في لوحة «مساعد ياسمين الشام».
 * قائمة الوكلاء (حالة كل واحد وآخر ما قاله وعدد ملاحظاته المفتوحة)، وصفحة الوكيل بأربعة تبويبات:
 *   المحادثة · التوجيه (أوامرك وذاكرته) · الأداء (آخر مراجعة، أرقامه، استهلاكه) · الإعدادات (الموديل، التفكير، البديل، التشغيل).
 * وزر «إضافة وكيل» لمسؤولية جديدة. تشغيلات الوكيل كلها في «النظام ← السجل» (رابط من «الأداء»).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, ChevronLeft, Loader2, MessageSquare, Play, Plus, Send, Trash2 } from 'lucide-react'
import {
  EFFORTS, EFFORT_AR, ENGINE_AR, MANAGER_KEY, MODEL_OPTIONS, engineOf,
  type AgentKey, type AgentRow, type Engine,
} from '@/lib/agents/types'
import {
  Button, Card, Disclosure, Empty, ErrorNote, HEALTH_AR, HealthDot, Lines, Segmented, Tag, Toggle, agentName, agentsApi, dateTime, duration, healthTone, modelLabel, number, shortDate,
  tokens, usageLine, useView,
  type Overview, type Run, type UsageTotals,
} from './shared'
import { Field, TraceView, TrialNote, inputClass, selectClass, useAction } from './sections'

const ENGINES: Engine[] = ['claude', 'codex', 'gemini']
const DEFAULT_NEW_MODEL = 'claude-opus-5-5'
/** في المسار: agents/new = نموذج «إضافة وكيل». */
export const NEW_AGENT = 'new'

export const AGENT_VIEWS = ['chat', 'guide', 'stats', 'settings'] as const
export type AgentView = typeof AGENT_VIEWS[number]
const AGENT_VIEW_AR: Record<AgentView, string> = { chat: 'المحادثة', guide: 'التوجيه', stats: 'الأداء', settings: 'الإعدادات' }

interface UsageSummary {
  since: string
  days: number
  total: UsageTotals
  byAgent: Record<string, UsageTotals>
  byModel: Record<string, UsageTotals>
  byKind: Record<string, UsageTotals>
  byDay: Record<string, UsageTotals>
}

interface AgentDetail {
  agent: AgentRow
  memory: { id: string; kind: 'lesson' | 'directive' | 'owner'; content: string; source: string | null; created_at: string }[]
  instructions: { id: string; agent_key: string | null; content: string; expires_at: string | null; created_at: string }[]
  runs: Run[]
  metrics: { metric_date: string; metric_key: string; value: number }[]
  metricLabels: Record<string, string>
  findings: { id: string; status: string; owner_feedback: string | null }[]
  about: { identity: string; checklist: string; version: string } | null
  usage: UsageSummary | null
  engines: string[]
  bridgeOnline: boolean
}

type Act = (name: string, input: { action: string; [key: string]: unknown }) => Promise<boolean>

const MEMORY_KINDS: { kind: AgentDetail['memory'][number]['kind']; title: string; note: string }[] = [
  { kind: 'owner', title: 'ما طلبت منه أن يتذكره', note: 'ما كتبته هنا أو قلته له في المحادثة «احفظ…». ملزم له في كل تشغيل.' },
  { kind: 'directive', title: 'توجيهات المدير', note: 'قواعد كتبها المدير لتصحيح مساره.' },
  { kind: 'lesson', title: 'دروس تعلّمها بنفسه', note: 'ما اكتشفه عن المحل وبياناته. احذف ما تراه خطأ.' },
]

const readTokens = (item: { input: number; cache_read: number; cache_write: number }) => item.input + item.cache_read + item.cache_write
const writtenTokens = (item: { output: number; reasoning: number }) => item.output + item.reasoning

// ---------------------------------------------------------------- اختيار الموديل والتفكير

function ModelSelect({ value, onChange, engines, disabled, label, allowNone }: {
  value: string | null; onChange: (value: string | null) => void; engines: string[]; disabled?: boolean; label: string; allowNone?: boolean
}) {
  const known = MODEL_OPTIONS.some(item => item.id === value)
  return (
    <select value={value ?? ''} disabled={disabled} aria-label={label} onChange={event => onChange(event.target.value || null)} className={selectClass}>
      {allowNone && <option value="">بلا بديل</option>}
      {value && !known && <option value={value}>{modelLabel(value)}</option>}
      {ENGINES.map(engine => (
        <optgroup key={engine} label={`${ENGINE_AR[engine]}${engines.length && !engines.includes(engine) ? ' — غير متاح على كمبيوتر المساعد' : ''}`}>
          {MODEL_OPTIONS.filter(item => item.engine === engine).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </optgroup>
      ))}
    </select>
  )
}

function EffortSelect({ value, onChange, disabled }: { value: string | null; onChange: (value: string | null) => void; disabled?: boolean }) {
  return (
    <select value={value ?? ''} disabled={disabled} aria-label="مستوى التفكير" onChange={event => onChange(event.target.value || null)} className={selectClass}>
      <option value="">افتراضي</option>
      {EFFORTS.map(effort => <option key={effort} value={effort}>{EFFORT_AR[effort]}</option>)}
    </select>
  )
}

const effortHint = (model: string) => {
  const engine = engineOf(model)
  if (engine === 'gemini') return 'في Gemini مستوى التفكير هو نسخة الموديل نفسها؛ «أقصى» = «عالٍ جدًا».'
  if (engine === 'codex') return 'في Codex «أقصى» = «عالٍ جدًا».'
  return 'التفكير الأعلى أدق في التحليل وأبطأ ويستهلك من الاشتراك أكثر.'
}

// ---------------------------------------------------------------- قسم الوكلاء

export function AgentsSection({ data, agentKey, view, onOpen, onView, onChanged, onOpenFindings, onOpenLog }: {
  data: Overview
  /** '' = القائمة فقط (على الجوال) · NEW_AGENT = نموذج الإضافة · غير ذلك مفتاح الوكيل المفتوح */
  agentKey: string
  view: AgentView
  onOpen: (key: string) => void
  onView: (key: string, view: AgentView) => void
  onChanged: () => void
  onOpenFindings: (key: string) => void
  onOpenLog: (key: string) => void
}) {
  // لكل وكيل: آخر مراجعة له (اليوم أو أمس) وعدد ملاحظاته المفتوحة. المدير أولًا.
  const rows = useMemo(() => [...data.agents].sort((a, b) => Number(b.role === 'manager') - Number(a.role === 'manager')).map(agent => {
    const last = data.runs.find(item => item.agent_key === agent.key && item.status === 'done' && (item.kind === 'daily' || (item.kind === 'task' && !item.request)))
    const open = data.openFindings.filter(item => item.agent_key === agent.key && item.type !== 'positive')
    return {
      agent, last, total: open.length,
      urgent: open.filter(item => item.severity === 'urgent').length,
      important: open.filter(item => item.severity === 'important').length,
      working: data.active.some(item => item.agent_key === agent.key),
    }
  }), [data])
  const trial = data.trialAgents ?? []
  // على الشاشة العريضة تبقى صفحة وكيل مفتوحة دائمًا (المدير افتراضيًا)؛ على الجوال القائمة أولًا.
  const shownKey = agentKey && agentKey !== NEW_AGENT ? agentKey : rows[0]?.agent.key ?? ''
  const shown = rows.find(row => row.agent.key === shownKey)

  return (
    <div className="lg:grid lg:grid-cols-[300px_minmax(0,1fr)] lg:items-start lg:gap-5">
      <aside className={`${agentKey ? 'hidden lg:block' : ''} lg:sticky lg:top-28 lg:max-h-[calc(100vh-8rem)] lg:overflow-y-auto lg:[scrollbar-color:#c3ccbf_transparent] lg:[scrollbar-width:thin]`}>
        <Card>
          <ul className="divide-y divide-[#e8ece3]">
            {rows.map(({ agent, last, urgent, important, working }) => {
              const active = agentKey !== NEW_AGENT && shownKey === agent.key
              return (
                <li key={agent.key}>
                  <button
                    type="button" onClick={() => onOpen(agent.key)} aria-current={active}
                    className={`flex w-full items-start gap-2.5 px-3.5 py-3 text-right transition-colors ${active ? 'lg:bg-[#e8f0e4]' : ''} hover:bg-[#f4f6f0] ${agent.enabled ? '' : 'opacity-55'}`}
                  >
                    <span className="mt-2 flex w-3 shrink-0 justify-center">{working ? <Loader2 size={13} className="animate-spin text-[#2f7a55]" /> : <HealthDot health={agent.enabled ? last?.health : null} />}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-bold">{agent.name}</span>
                        {!agent.enabled && <Tag>موقوف</Tag>}
                        {trial.includes(agent.key) ? <Tag tone="info">تحت المقارنة</Tag> : agent.shadow && agent.role !== 'manager' && <Tag>تجربة</Tag>}
                        {agent.custom && <Tag tone="info">أضفته أنت</Tag>}
                      </span>
                      <span className="mt-0.5 line-clamp-2 text-xs leading-5 text-[#627367]">
                        {working ? 'يعمل الآن…' : last?.summary?.split('\n')[0] ?? (agent.role === 'manager' ? 'يتحقق من ملاحظات الوكلاء ويكتب لك التقرير.' : agent.enabled ? 'لا مراجعة اليوم ولا أمس.' : 'لا يدخل في الدورة اليومية.')}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1 pt-0.5">
                      {urgent > 0 && <Tag tone="alert">{urgent} عاجل</Tag>}
                      {important > 0 && <Tag tone="warn">{important} مهم</Tag>}
                    </span>
                    <ChevronLeft size={16} className="mt-1.5 shrink-0 text-[#b4bfb3] lg:hidden" />
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="border-t border-[#e8ece3] p-3">
            <button
              type="button" onClick={() => onOpen(NEW_AGENT)} aria-pressed={agentKey === NEW_AGENT}
              className={`inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed px-3 py-2 text-sm font-semibold ${agentKey === NEW_AGENT ? 'border-[#183d32] bg-[#183d32] text-white' : 'border-[#2f7a55] text-[#2f7a55] hover:bg-[#edf1e7]'}`}
            >
              <Plus size={15} />إضافة وكيل
            </button>
          </div>
        </Card>
      </aside>

      <div className={`min-w-0 ${agentKey ? '' : 'hidden lg:block'}`}>
        <button type="button" onClick={() => onOpen('')} className="mb-3 inline-flex items-center gap-1.5 text-sm font-semibold text-[#527367] hover:text-[#183d32] lg:hidden"><ArrowRight size={16} />كل الوكلاء</button>
        {agentKey === NEW_AGENT
          ? <AddAgentForm engines={data.engines ?? []} onCancel={() => onOpen('')} onCreated={newKey => { onChanged(); onOpen(newKey) }} />
          : shownKey && (
            <AgentDetailView
              key={shownKey} agentKey={shownKey} view={view} onView={next => onView(shownKey, next)} health={shown?.last?.health ?? null} bridgeOnline={data.bridgeOnline} trial={trial.includes(shownKey)}
              onChanged={onChanged} onOpenFindings={() => onOpenFindings(shownKey)} onOpenLog={() => onOpenLog(shownKey)}
            />
          )}
      </div>
    </div>
  )
}

function AgentDetailView({ agentKey, view, onView, health, bridgeOnline, trial, onChanged, onOpenFindings, onOpenLog }: {
  agentKey: AgentKey; view: AgentView; onView: (view: AgentView) => void; health: Run['health']; bridgeOnline: boolean; trial: boolean
  onChanged: () => void; onOpenFindings: () => void; onOpenLog: () => void
}) {
  const { data, error, loading, reload } = useView<AgentDetail>('agent', { key: agentKey })
  const refresh = async () => { await reload(true); onChanged() }
  const { busy, error: actionError, act } = useAction(refresh)
  const agent = data?.agent
  const isManager = agentKey === MANAGER_KEY

  if (loading && !data) return <Empty>جاري التحميل…</Empty>
  if (!agent) return <ErrorNote>{error || 'تعذر تحميل الوكيل.'}</ErrorNote>
  const role = isManager ? 'يقرأ تقارير الوكلاء، يتحقق، يقرر، ويكتب لك' : agent.custom ? 'وكيل أضفته أنت' : 'وكيل متخصص'

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-xl font-bold"><HealthDot health={agent.enabled ? health : null} />{agent.name}</h2>
          <p className="mt-1 text-xs leading-5 text-[#627367]">
            {role} · {modelLabel(agent.model)}{agent.effort ? ` · تفكير ${EFFORT_AR[agent.effort]}` : ''}{agent.enabled ? '' : ' · موقوف'}
          </p>
        </div>
        {!isManager && (
          <Button kind="primary" disabled={!!busy || !agent.enabled} onClick={() => void act('run', { action: 'run', what: 'agent', agent_key: agentKey })}>
            {busy === 'run' ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}شغّله الآن
          </Button>
        )}
      </header>
      <Segmented label="أقسام صفحة الوكيل" value={view} onChange={onView} items={AGENT_VIEWS.map(key => ({ key, label: AGENT_VIEW_AR[key] }))} />
      <ErrorNote>{error || actionError}</ErrorNote>
      {trial && <TrialNote />}

      {view === 'chat' && <ChatPanel agent={agent} bridgeOnline={data.bridgeOnline ?? bridgeOnline} onAnswered={() => void reload(true)} />}
      {view === 'guide' && <GuideView data={data} agentKey={agentKey} isManager={isManager} busy={!!busy} act={act} />}
      {view === 'stats' && <StatsView data={data} onOpenFindings={onOpenFindings} onOpenLog={onOpenLog} />}
      {view === 'settings' && <AgentSettingsView data={data} agentKey={agentKey} isManager={isManager} busy={!!busy} act={act} />}
    </div>
  )
}

// ---------------------------------------------------------------- التوجيه: أوامرك وذاكرته

function GuideView({ data, agentKey, isManager, busy, act }: { data: AgentDetail; agentKey: AgentKey; isManager: boolean; busy: boolean; act: Act }) {
  const [note, setNote] = useState('')
  const [order, setOrder] = useState('')
  const [orderDays, setOrderDays] = useState('')
  return (
    <>
      <Card title="أوامرك" note="أمر ملزم يعلو تعليماته، دائم أو لمدة. مثال: «ركّز هذا الأسبوع على طلبات العيد» أو «لا ترفع ملاحظات عن العربون».">
        {data.instructions.length > 0 && (
          <ul className="divide-y divide-[#e8ece3]">
            {data.instructions.map(item => (
              <li key={item.id} className="flex items-start gap-3 px-4 py-3 text-sm leading-7 md:px-5">
                <span className="min-w-0 flex-1">{item.content}
                  <span className="mr-2 inline-flex gap-1.5">{!item.agent_key && <Tag tone="info">لكل الوكلاء</Tag>}{item.expires_at && <Tag>حتى {shortDate(item.expires_at)}</Tag>}</span>
                </span>
                <button type="button" aria-label="حذف الأمر" disabled={busy} onClick={() => void act('rm', { action: 'instruction_remove', id: item.id })} className="shrink-0 rounded-lg p-2 text-[#b3261e] hover:bg-red-50"><Trash2 size={16} /></button>
              </li>
            ))}
          </ul>
        )}
        <form
          className={`flex flex-wrap items-center gap-2 px-4 py-3.5 md:px-5 ${data.instructions.length > 0 ? 'border-t border-[#e8ece3]' : ''}`}
          onSubmit={event => {
            event.preventDefault()
            void act('order', { action: 'instruction_add', agent_key: agentKey, content: order, ...(orderDays ? { days: Number(orderDays) } : {}) }).then(ok => { if (ok) setOrder('') })
          }}
        >
          <input value={order} onChange={event => setOrder(event.target.value)} maxLength={800} placeholder={`أمر جديد لـ«${data.agent.name}»`} className={`${inputClass} min-w-[180px] flex-1`} />
          <select value={orderDays} onChange={event => setOrderDays(event.target.value)} aria-label="مدة الأمر" className={selectClass}>
            <option value="">دائم</option><option value="7">أسبوع</option><option value="30">شهر</option>
          </select>
          <Button type="submit" kind="primary" disabled={busy || order.trim().length < 8}>أضف</Button>
        </form>
      </Card>

      <Card title="ذاكرته" note="هذا ما يحمله من يوم ليوم، وبه يفهم المحل أكثر مع الوقت.">
        <div className="divide-y divide-[#e8ece3]">
          {MEMORY_KINDS.filter(group => !(isManager && group.kind === 'directive')).map(group => {
            const items = data.memory.filter(item => item.kind === group.kind)
            return (
              <Disclosure key={group.kind} title={group.title} count={items.length} note={group.note} defaultOpen={group.kind === 'owner'}>
                <div className="px-4 pb-4 md:px-5">
                  {items.length === 0 ? <p className="text-sm text-[#8a978c]">لا شيء بعد.</p> : (
                    <ul className="space-y-1.5">
                      {items.map(item => (
                        <li key={item.id} className="flex items-start gap-2 rounded-xl bg-[#f4f5ef] px-3 py-2 text-sm leading-7">
                          <span className="min-w-0 flex-1">{item.content} <span className="text-xs text-[#8a978c]">· {shortDate(item.created_at)}{item.source?.startsWith('chat:') ? ' · من المحادثة' : ''}</span></span>
                          <button type="button" aria-label="حذف من الذاكرة" disabled={busy} onClick={() => void act('rm', { action: 'memory_remove', id: item.id })} className="shrink-0 rounded-lg p-1.5 text-[#b3261e] hover:bg-red-50"><Trash2 size={15} /></button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {group.kind === 'owner' && (
                    <form className="mt-3 flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void act('note', { action: 'memory_add', agent_key: agentKey, content: note }).then(ok => { if (ok) setNote('') }) }}>
                      <input value={note} onChange={event => setNote(event.target.value)} maxLength={400} placeholder="معلومة يجب أن يعرفها دائمًا (مثال: الزبونات يستلمن غالبًا يوم الخميس)" className={`${inputClass} min-w-[180px] flex-1`} />
                      <Button type="submit" disabled={busy || note.trim().length < 8}>احفظ</Button>
                    </form>
                  )}
                </div>
              </Disclosure>
            )
          })}
        </div>
      </Card>
    </>
  )
}

// ---------------------------------------------------------------- الأداء: آخر مراجعة، أرقامه، استهلاكه

function StatsView({ data, onOpenFindings, onOpenLog }: { data: AgentDetail; onOpenFindings: () => void; onOpenLog: () => void }) {
  const [trace, setTrace] = useState(false)
  const days = useMemo(() => [...new Set(data.metrics.map(row => row.metric_date))].sort().slice(-7), [data])
  const metricValue = (metric: string, day: string) => data.metrics.find(row => row.metric_key === metric && row.metric_date === day)?.value
  const last = data.runs.find(run => run.status === 'done' && run.kind !== 'chat' && run.kind !== 'followup' && run.summary)
  const open = data.findings.filter(item => item.status === 'new' || item.status === 'confirmed').length
  const useful = data.findings.filter(item => item.owner_feedback === 'useful').length
  const notUseful = data.findings.filter(item => item.owner_feedback === 'not_useful').length
  const usage = data.usage?.total
  const isSpecialist = data.agent.role === 'specialist'
  return (
    <>
      {last && (
        <Card
          title="آخر مراجعة"
          note={`${dateTime(last.finished_at ?? last.created_at)}${last.duration_ms ? ` · ${duration(last.duration_ms)}` : ''}${last.model ? ` · ${modelLabel(last.model)}` : ''}`}
          action={last.health ? <Tag tone={healthTone(last.health)}>{HEALTH_AR[last.health]}</Tag> : undefined}
        >
          <div className="px-4 py-4 md:px-5">
            <Lines text={last.summary} className="text-[#2c4a40]" />
            <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#8a978c]">
              {last.usage && <span>{usageLine(last.usage)}</span>}
              <button type="button" aria-expanded={trace} onClick={() => setTrace(value => !value)} className="font-semibold text-[#2f7a55] hover:underline">
                {trace ? 'إخفاء الخطوات' : `كيف وصل لذلك؟${last.tool_calls ? ` (${last.tool_calls} تحقق)` : ''}`}
              </button>
            </p>
          </div>
          {trace && <div className="border-t border-[#e8ece3]"><TraceView runId={last.id} /></div>}
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        {isSpecialist && (
          <button type="button" onClick={onOpenFindings} className="rounded-2xl border border-[#dbe2d6] bg-white px-4 py-3 text-right transition-colors hover:border-[#2f7a55]">
            <span className="block text-xs text-[#627367]">ملاحظاته المفتوحة</span>
            <span className="mt-0.5 flex items-center justify-between text-lg font-bold tabular-nums">{open}<ChevronLeft size={16} className="text-[#8a978c]" /></span>
          </button>
        )}
        {isSpecialist && (
          <div className="rounded-2xl border border-[#dbe2d6] bg-white px-4 py-3">
            <span className="block text-xs text-[#627367]">تقييمك لملاحظاته في 30 يومًا</span>
            <span className="mt-0.5 block text-lg font-bold tabular-nums">{useful} <span className="text-xs font-semibold text-[#2f7a55]">مفيدة</span> · {notUseful} <span className="text-xs font-semibold text-[#b3261e]">غير مفيدة</span></span>
          </div>
        )}
        <button type="button" onClick={onOpenLog} className="rounded-2xl border border-[#dbe2d6] bg-white px-4 py-3 text-right transition-colors hover:border-[#2f7a55]">
          <span className="block text-xs text-[#627367]">كل تشغيلاته وخطوات تحققه</span>
          <span className="mt-0.5 flex items-center justify-between text-sm font-bold leading-7">في السجل<ChevronLeft size={16} className="text-[#8a978c]" /></span>
        </button>
      </div>

      {days.length > 0 && Object.keys(data.metricLabels).length > 0 && (
        <Card title="أرقامه في آخر الأيام" note="من استعلامات ثابتة على النظام، لا من تقدير الوكيل.">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead><tr className="border-b border-[#e8ece3] text-xs text-[#627367]"><th className="px-4 py-2.5 text-right font-semibold md:px-5">المؤشر</th>{days.map(day => <th key={day} className="px-2 py-2.5 text-center font-semibold">{shortDate(day)}</th>)}</tr></thead>
              <tbody className="divide-y divide-[#eef1ea]">
                {Object.entries(data.metricLabels).map(([metric, label]) => (
                  <tr key={metric}><td className="px-4 py-2 leading-6 md:px-5">{label}</td>{days.map(day => <td key={day} className="px-2 py-2 text-center tabular-nums">{metricValue(metric, day) ?? '—'}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Card title="استهلاكه في آخر 30 يومًا" note="التوكن كما يذكره كل محرك. التكلفة تقديرية بأسعار API لـClaude فقط؛ الاشتراك نفسه لا يُخصم منه مال.">
        {!usage || usage.runs === 0 ? <Empty>لا تشغيلات في آخر 30 يومًا.</Empty> : (
          <>
            <div className="px-4 py-4 md:px-5"><UsageTiles totals={usage} /></div>
            <div className="border-t border-[#e8ece3]">
              <Disclosure title="التفصيل حسب الموديل ونوع العمل">
                <div className="space-y-4 px-4 pb-4 md:px-5">
                  <UsageTable title="حسب الموديل" rows={Object.entries(data.usage?.byModel ?? {}).map(([model, totals]) => ({ key: model, label: modelLabel(model), totals }))} />
                  <UsageTable title="حسب نوع العمل" rows={Object.entries(data.usage?.byKind ?? {}).map(([kind, totals]) => ({ key: kind, label: KIND_LABEL[kind] ?? kind, totals }))} />
                </div>
              </Disclosure>
            </div>
          </>
        )}
      </Card>
    </>
  )
}

// ---------------------------------------------------------------- إعدادات الوكيل

function AgentSettingsView({ data, agentKey, isManager, busy, act }: { data: AgentDetail; agentKey: AgentKey; isManager: boolean; busy: boolean; act: Act }) {
  const agent = data.agent
  const engines = data.engines ?? []
  const engine = engineOf(agent.model)
  const engineMissing = engines.length > 0 && !engines.includes(engine)
  const set = (name: string, patch: Record<string, unknown>) => void act(name, { action: 'agent', key: agentKey, ...patch })
  return (
    <>
      <Card title="التشغيل">
        <div className="divide-y divide-[#e8ece3]">
          <Toggle checked={agent.enabled} disabled={busy} label="يعمل" hint="الموقوف لا يدخل في الدورة اليومية (وتبقى محادثته وذاكرته)." onChange={value => set('toggle', { enabled: value })} />
          {!isManager && (
            <Toggle
              checked={agent.shadow} disabled={busy} label="تحت التجربة"
              hint="المدير يقرأ ملاحظاته ويقرر فيها، لكن لا يرفع منها تحذيرًا عاجلًا على جوالك. أطفئها حين تثق بملاحظاته."
              onChange={value => set('toggle', { shadow: value })}
            />
          )}
        </div>
      </Card>

      <Card title="الموديل والتفكير">
        <div className="space-y-3 px-4 py-4 md:px-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Field label="الموديل"><ModelSelect value={agent.model} engines={engines} disabled={busy} label="الموديل" onChange={value => value && set('model', { model: value })} /></Field>
            <Field label="مستوى التفكير"><EffortSelect value={agent.effort} disabled={busy} onChange={value => set('effort', { effort: value })} /></Field>
            <Field label="البديل حين ينفد الرصيد"><ModelSelect value={agent.fallback_model} engines={engines} disabled={busy} label="الموديل البديل" allowNone onChange={value => set('fallback', { fallback_model: value })} /></Field>
            {!isManager && (
              <Field label="أقصى ملاحظات في اليوم">
                <select value={agent.max_findings} disabled={busy} onChange={event => set('max', { max_findings: Number(event.target.value) })} className={selectClass}>
                  {[3, 5, 8, 10, 12].map(value => <option key={value} value={value}>{value}</option>)}
                </select>
              </Field>
            )}
          </div>
          <p className="text-xs leading-6 text-[#627367]">
            {effortHint(agent.model)} إن نفد رصيد الموديل أو تعطّل قبل أن يكتب شيئًا يُعاد التشغيل تلقائيًا بالبديل{agent.fallback_model ? ` (${modelLabel(agent.fallback_model)})` : ''}، ويُتجنب الموديل المحدود ساعة.
          </p>
          {engineMissing && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs leading-6 text-[#a15c00]">{ENGINE_AR[engine]} غير متاح الآن على كمبيوتر المساعد؛ سيعمل هذا الوكيل بالبديل حتى يُثبَّت ويُسجَّل الدخول فيه.</p>}
        </div>
      </Card>

      {agent.custom
        ? <Card title="مهمته وتعليماته"><CustomAgentEditor agent={agent} busy={busy} onSave={patch => set('custom', patch)} /></Card>
        : data.about && (
          <Card>
            <Disclosure title="ما وظيفته وما الذي يبحث عنه" note={`مكتوبة في النظام · نسخة التعليمات ${data.about.version}. لتغيير سلوكه أعطه أمرًا من «التوجيه» أو من المحادثة.`}>
              <div className="space-y-4 px-4 pb-4 md:px-5"><Lines text={data.about.identity} /><Lines text={data.about.checklist} className="text-[#2c4a40]" /></div>
            </Disclosure>
          </Card>
        )}
    </>
  )
}

// ---------------------------------------------------------------- وكيل مضاف: مهمته وتعليماته

function CustomAgentEditor({ agent, busy, onSave }: { agent: AgentRow; busy: boolean; onSave: (patch: Record<string, unknown>) => void }) {
  const [name, setName] = useState(agent.name)
  const [mission, setMission] = useState(agent.mission ?? '')
  const [instructions, setInstructions] = useState(agent.instructions ?? '')
  const changed = name !== agent.name || mission !== (agent.mission ?? '') || instructions !== (agent.instructions ?? '')
  return (
    <form className="space-y-3 px-4 py-4 md:px-5" onSubmit={event => { event.preventDefault(); onSave({ name, mission, instructions }) }}>
      <label className="block text-sm font-semibold">الاسم
        <input value={name} onChange={event => setName(event.target.value)} maxLength={60} className={`${inputClass} mt-1`} />
      </label>
      <label className="block text-sm font-semibold">مهمته (على ماذا هو مسؤول)
        <textarea value={mission} onChange={event => setMission(event.target.value)} maxLength={1500} rows={3} className={`${inputClass} mt-1 leading-7`} />
      </label>
      <label className="block text-sm font-semibold">تعليماته (كيف يعمل، ما الذي يبحث عنه، ما الذي يتجاهله)
        <textarea value={instructions} onChange={event => setInstructions(event.target.value)} maxLength={3000} rows={4} className={`${inputClass} mt-1 leading-7`} />
      </label>
      <Button type="submit" kind="primary" disabled={busy || !changed || name.trim().length < 3 || mission.trim().length < 20}>احفظ التعديل</Button>
    </form>
  )
}

function AddAgentForm({ engines, onCreated, onCancel }: { engines: string[]; onCreated: (key: AgentKey) => void; onCancel: () => void }) {
  const [name, setName] = useState('')
  const [mission, setMission] = useState('')
  const [instructions, setInstructions] = useState('')
  const [model, setModel] = useState<string>(DEFAULT_NEW_MODEL)
  const [effort, setEffort] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const create = async () => {
    setBusy(true); setError('')
    try {
      const result = await agentsApi<{ key: string }>({ action: 'agent_create', name, mission, instructions, model, effort })
      onCreated(result.key)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر إنشاء الوكيل.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card title="وكيل جديد" note="يعمل مثل باقي الوكلاء: كل صباح يراجع ما يخص مهمته ويرفع ملاحظاته للمدير، وتحادثه متى شئت. ليس له أرقام جاهزة: يستعلم من النظام بنفسه. يبدأ «تحت التجربة».">
      <form className="space-y-4 px-4 py-4 md:px-5" onSubmit={event => { event.preventDefault(); void create() }}>
        <ErrorNote>{error}</ErrorNote>
        <label className="block text-sm font-semibold">الاسم
          <input value={name} onChange={event => setName(event.target.value)} maxLength={60} placeholder="مثال: مراقب مواعيد التسليم" className={`${inputClass} mt-1`} />
        </label>
        <label className="block text-sm font-semibold">مسؤول عن ماذا؟
          <textarea value={mission} onChange={event => setMission(event.target.value)} maxLength={1500} rows={3} placeholder="مثال: يراقب الطلبات التي موعد تسليمها للزبونة خلال 3 أيام ولم تجهز بعد، وينبّه قبل أن تتأخر." className={`${inputClass} mt-1 leading-7`} />
        </label>
        <label className="block text-sm font-semibold">تعليمات إضافية (اختياري)
          <textarea value={instructions} onChange={event => setInstructions(event.target.value)} maxLength={3000} rows={3} placeholder="مثال: الطلب المستعجل أولًا. لا تذكر العربون. اذكر اسم الخياط إن كان التأخير عنده." className={`${inputClass} mt-1 leading-7`} />
        </label>
        <div className="grid grid-cols-2 gap-3 sm:max-w-md">
          <Field label="الموديل"><ModelSelect value={model} engines={engines} label="الموديل" onChange={value => setModel(value ?? DEFAULT_NEW_MODEL)} /></Field>
          <Field label="مستوى التفكير"><EffortSelect value={effort} onChange={setEffort} /></Field>
        </div>
        <p className="text-xs leading-6 text-[#627367]">{effortHint(model)} البديل الافتراضي حين ينفد الرصيد: Opus 5.5 (تغيّره بعد الإنشاء).</p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" kind="primary" disabled={busy || name.trim().length < 3 || mission.trim().length < 20}>{busy ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}أنشئ الوكيل</Button>
          <Button onClick={onCancel} disabled={busy}>إلغاء</Button>
        </div>
      </form>
    </Card>
  )
}

// ---------------------------------------------------------------- المحادثة

const CHAT_POLL_MS = 4000

function ChatPanel({ agent, bridgeOnline, onAnswered }: { agent: AgentRow; bridgeOnline: boolean; onAnswered: () => void }) {
  const { data, error, reload } = useView<{ chat: Run[]; bridgeOnline: boolean }>('chat', { key: agent.key })
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [traceId, setTraceId] = useState('')
  const chat = data?.chat ?? []
  const pending = chat.some(item => item.status === 'queued' || item.status === 'processing')
  const online = data?.bridgeOnline ?? bridgeOnline
  const endRef = useRef<HTMLDivElement>(null)
  const wasPending = useRef(false)

  useEffect(() => {
    if (!pending) return
    const timer = window.setInterval(() => void reload(true), CHAT_POLL_MS)
    return () => window.clearInterval(timer)
  }, [pending, reload])
  // حين يصل الرد: ذاكرته قد تغيّرت (ما طلبت حفظه)، فيُعاد تحميل صفحة الوكيل.
  useEffect(() => {
    if (wasPending.current && !pending) onAnswered()
    wasPending.current = pending
  }, [pending, onAnswered])
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }) }, [chat.length, pending])

  const send = async () => {
    const text = message.trim()
    if (text.length < 2) return
    setSending(true); setSendError('')
    try {
      await agentsApi({ action: 'chat', agent_key: agent.key, message: text })
      setMessage('')
      await reload(true)
    } catch (e) {
      setSendError(e instanceof Error ? e.message : 'تعذر الإرسال.')
    } finally {
      setSending(false)
    }
  }

  return (
    <Card>
      <div className="max-h-[60vh] min-h-[220px] space-y-4 overflow-y-auto bg-[#f7f8f3] px-3.5 py-4 md:px-4">
        {error && <p className="text-sm text-[#b3261e]">{error}</p>}
        {!data && !error ? <p className="py-6 text-center text-sm text-[#627367]">جاري التحميل…</p> : chat.length === 0 ? (
          <div className="space-y-1.5 py-6 text-center text-sm leading-7 text-[#627367]">
            <p className="flex items-center justify-center gap-2 font-semibold text-[#183d32]"><MessageSquare size={16} />حادث «{agent.name}»</p>
            <p>اسأله عن أي شيء في قسمه فيتحقق من البيانات ويجيبك، أو أعطه تعليمة وقل «احفظ…» فيتذكرها دائمًا.</p>
            <p>جرّب: «شو أخطر شي عندك اليوم؟» · «ليش رفعت ملاحظة الطلب 2017؟» · «احفظ: الطلبات المستعجلة أولًا دائمًا».</p>
          </div>
        ) : chat.map(turn => (
          <div key={turn.id} className="space-y-2">
            <div className="flex justify-start">
              <div className="max-w-[85%] whitespace-pre-line rounded-2xl rounded-tr-sm bg-[#183d32] px-4 py-2.5 text-sm leading-7 text-white">{turn.request}</div>
            </div>
            <div className="flex justify-end">
              <div className="w-full max-w-[92%] rounded-2xl rounded-tl-sm border border-[#dfe5da] bg-white px-4 py-3">
                {turn.status === 'queued' || turn.status === 'processing' ? (
                  <p className="flex items-center gap-2 text-sm text-[#627367]">
                    <Loader2 size={15} className="animate-spin" />
                    {turn.status === 'processing' ? 'يتحقق من البيانات ويكتب…' : online ? 'ينتظر دوره…' : 'ينتظر اتصال كمبيوتر المساعد…'}
                  </p>
                ) : turn.status === 'failed' ? (
                  <p className="text-sm leading-7 text-[#b3261e]">تعذر الرد: {turn.error}</p>
                ) : (
                  <>
                    <Lines text={turn.answer} />
                    <ChatSaved run={turn} />
                  </>
                )}
                <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#8a978c]">
                  <span>{dateTime(turn.created_at)}</span>
                  {turn.model && <span>· {modelLabel(turn.model)}</span>}
                  {turn.fallback_from && <Tag tone="warn">بالبديل بدل {modelLabel(turn.fallback_from)}</Tag>}
                  {turn.duration_ms ? <span>· {duration(turn.duration_ms)}</span> : null}
                  {turn.usage && <span>· {usageLine(turn.usage)}</span>}
                  {turn.status === 'done' && (turn.tool_calls ?? 0) > 0 && (
                    <button type="button" onClick={() => setTraceId(value => (value === turn.id ? '' : turn.id))} className="font-semibold text-[#2f7a55] hover:underline">
                      {traceId === turn.id ? 'إخفاء الخطوات' : `كيف وصل لذلك؟ (${turn.tool_calls} تحقق)`}
                    </button>
                  )}
                </p>
                {traceId === turn.id && <div className="mt-2 rounded-xl border border-[#e2e7dc]"><TraceView runId={turn.id} /></div>}
              </div>
            </div>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      {!online && <p className="border-t border-amber-200 bg-amber-50 px-4 py-2 text-xs leading-5 text-[#a15c00]">كمبيوتر المساعد غير متصل الآن: رسالتك تنتظر حتى يشتغل.</p>}
      <form className="flex items-end gap-2 border-t border-[#e8ece3] px-3.5 py-3 md:px-4" onSubmit={event => { event.preventDefault(); void send() }}>
        <textarea
          value={message} onChange={event => setMessage(event.target.value)} maxLength={2000} rows={2}
          onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void send() } }}
          placeholder={pending ? 'ينتظر رده على رسالتك السابقة…' : 'اكتب سؤالك أو تعليمتك'}
          aria-label={`رسالة إلى ${agent.name}`}
          className={`${inputClass} min-h-[46px] flex-1 resize-y leading-7`}
        />
        <Button type="submit" kind="primary" disabled={sending || pending || message.trim().length < 2}>
          {sending ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}أرسل
        </Button>
      </form>
      {sendError && <p role="alert" className="px-4 pb-3 text-sm text-[#b3261e]">{sendError}</p>}
    </Card>
  )
}

/** ما نتج عن الرد غير النص: تعليمات حُفظت، توجيهات لوكلاء، ملاحظات رُفعت. */
function ChatSaved({ run }: { run: Run }) {
  const output = run.output ?? {}
  const notes = output.notes ?? []
  const directives = output.directives ?? []
  const findings = output.findings ?? []
  if (!notes.length && !directives.length && !findings.length) return null
  return (
    <div className="mt-3 space-y-1.5 border-t border-[#eef1ea] pt-2 text-xs leading-6">
      {notes.map((item, index) => <p key={`n${index}`} className="text-emerald-800">✓ حُفظ في ذاكرته: {item}</p>)}
      {directives.map((item, index) => <p key={`d${index}`} className="text-sky-800">✓ توجيه دائم لـ«{agentName(item.agent)}»: {item.text}</p>)}
      {findings.length > 0 && <p className="text-[#a15c00]">رفع {findings.length} ملاحظة للمدير (تجدها في «الملاحظات»).</p>}
    </div>
  )
}

// ---------------------------------------------------------------- الاستهلاك

const KIND_LABEL: Record<string, string> = { daily: 'التشغيل اليومي', followup: 'أجوبة للمدير', weekly: 'التقرير الأسبوعي', task: 'من اللوحة', chat: 'المحادثة' }

function UsageTiles({ totals }: { totals: UsageTotals }) {
  const tiles = [
    { label: 'تشغيلات', value: number(totals.runs), note: totals.failed ? `${totals.failed} فشل` : 'بلا فشل' },
    { label: 'قرأ (توكن)', value: tokens(readTokens(totals)), note: `منها ${tokens(totals.cache_read)} مخزّن` },
    { label: 'كتب (توكن)', value: tokens(writtenTokens(totals)), note: totals.reasoning ? `منها ${tokens(totals.reasoning)} تفكير` : '' },
    { label: 'تكلفة تقديرية', value: totals.cost_usd ? `$${totals.cost_usd.toFixed(2)}` : '—', note: 'لو كانت عبر API' },
    { label: 'تبديل للبديل', value: number(totals.fallbacks), note: totals.fallbacks ? 'نفد رصيد أو تعطل الموديل' : '' },
    { label: 'وقت العمل', value: duration(totals.seconds * 1000), note: totals.runs ? `متوسط ${duration(Math.round((totals.seconds * 1000) / totals.runs))}` : '' },
  ]
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
      {tiles.map(tile => (
        <div key={tile.label} className="rounded-xl border border-[#e8ece3] bg-[#f7f8f3] px-3 py-2.5">
          <p className="text-[11px] text-[#627367]">{tile.label}</p>
          <p className="mt-0.5 text-lg font-bold tabular-nums">{tile.value}</p>
          {tile.note && <p className="text-[11px] leading-5 text-[#8a978c]">{tile.note}</p>}
        </div>
      ))}
    </div>
  )
}

function UsageTable({ title, rows }: { title: string; rows: { key: string; label: string; totals: UsageTotals }[] }) {
  const sorted = [...rows].sort((a, b) => readTokens(b.totals) + writtenTokens(b.totals) - (readTokens(a.totals) + writtenTokens(a.totals)))
  const max = Math.max(1, ...sorted.map(row => readTokens(row.totals) + writtenTokens(row.totals)))
  if (!sorted.length) return null
  return (
    <div>
      {title && <p className="mb-2 text-sm font-bold">{title}</p>}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[620px] text-sm">
          <thead>
            <tr className="border-b border-[#e8ece3] text-xs text-[#627367]">
              <th className="py-2 text-right font-semibold" />
              <th className="px-2 py-2 text-center font-semibold">تشغيلات</th>
              <th className="px-2 py-2 text-center font-semibold">قرأ</th>
              <th className="px-2 py-2 text-center font-semibold">كتب</th>
              <th className="px-2 py-2 text-center font-semibold">تكلفة تقديرية</th>
              <th className="px-2 py-2 text-center font-semibold">بديل</th>
              <th className="w-[22%] px-2 py-2 font-semibold" />
            </tr>
          </thead>
          <tbody className="divide-y divide-[#eef1ea]">
            {sorted.map(row => {
              const total = readTokens(row.totals) + writtenTokens(row.totals)
              return (
                <tr key={row.key}>
                  <td className="py-2 font-semibold leading-6">{row.label}</td>
                  <td className="px-2 py-2 text-center tabular-nums">{number(row.totals.runs)}{row.totals.failed ? <span className="text-xs text-[#b3261e]"> ({row.totals.failed} فشل)</span> : null}</td>
                  <td className="px-2 py-2 text-center tabular-nums">{tokens(readTokens(row.totals))}</td>
                  <td className="px-2 py-2 text-center tabular-nums">{tokens(writtenTokens(row.totals))}</td>
                  <td className="px-2 py-2 text-center tabular-nums">{row.totals.cost_usd ? `$${row.totals.cost_usd.toFixed(2)}` : '—'}</td>
                  <td className="px-2 py-2 text-center tabular-nums">{row.totals.fallbacks || '—'}</td>
                  <td className="px-2 py-2"><div className="h-2 rounded-full bg-[#edf1e7]"><div className="h-2 rounded-full bg-[#2f7a55]" style={{ width: `${Math.max(2, (total / max) * 100)}%` }} /></div></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

type Breakdown = 'agent' | 'model' | 'kind'

export function UsageSection() {
  const [days, setDays] = useState('30')
  const [by, setBy] = useState<Breakdown>('agent')
  const { data, error, loading } = useView<UsageSummary & { agents: { key: string; name: string; model: string }[] }>('usage', { days })
  const dayRows = useMemo(() => Object.entries(data?.byDay ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)), [data])
  const maxDay = Math.max(1, ...dayRows.map(([, totals]) => readTokens(totals) + writtenTokens(totals)))
  const names = Object.fromEntries((data?.agents ?? []).map(agent => [agent.key, agent.name]))
  const rows = !data ? [] : by === 'agent'
    ? Object.entries(data.byAgent).map(([key, totals]) => ({ key, label: names[key] ?? agentName(key), totals }))
    : by === 'model'
      ? Object.entries(data.byModel).map(([model, totals]) => ({ key: model, label: modelLabel(model), totals }))
      : Object.entries(data.byKind).map(([kind, totals]) => ({ key: kind, label: KIND_LABEL[kind] ?? kind, totals }))
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select value={days} onChange={event => setDays(event.target.value)} aria-label="المدة" className={selectClass}>
          <option value="7">آخر 7 أيام</option><option value="30">آخر 30 يومًا</option><option value="90">آخر 90 يومًا</option>
        </select>
        {loading && <Loader2 size={16} className="animate-spin text-[#527367]" />}
      </div>
      <ErrorNote>{error}</ErrorNote>
      {!data ? (loading ? <Empty>جاري التحميل…</Empty> : null) : data.total.runs === 0 ? <Card title="الاستهلاك"><Empty>لا تشغيلات في هذه المدة بعد.</Empty></Card> : (
        <>
          <Card title="المجموع" note="التوكن كما يذكره كل محرك (Claude وCodex وGemini). «مخزّن» = نص قرأه الموديل من ذاكرته المؤقتة، وهو أرخص وأسرع. التكلفة تقديرية بأسعار API لـClaude فقط؛ اشتراكاتك لا يُخصم منها مال، لكن كلما زاد الاستهلاك اقتربت من حد الاشتراك.">
            <div className="px-4 py-4 md:px-5"><UsageTiles totals={data.total} /></div>
          </Card>
          <Card title="التوزيع" action={<Segmented label="التوزيع حسب" value={by} onChange={setBy} items={[{ key: 'agent', label: 'الوكيل' }, { key: 'model', label: 'الموديل' }, { key: 'kind', label: 'نوع العمل' }]} />}>
            <div className="px-4 py-4 md:px-5"><UsageTable title="" rows={rows} /></div>
          </Card>
          <Card title="كل يوم">
            <ul className="space-y-1.5 px-4 py-4 md:px-5">
              {dayRows.map(([day, totals]) => {
                const total = readTokens(totals) + writtenTokens(totals)
                return (
                  <li key={day} className="flex items-center gap-3 text-xs">
                    <span className="w-14 shrink-0 text-[#627367]">{shortDate(day)}</span>
                    <div className="h-2.5 min-w-0 flex-1 rounded-full bg-[#edf1e7]"><div className="h-2.5 rounded-full bg-[#2f7a55]" style={{ width: `${Math.max(1, (total / maxDay) * 100)}%` }} /></div>
                    <span className="w-36 shrink-0 tabular-nums text-[#2c4a40]">{tokens(total)} توكن · {totals.runs} تشغيل</span>
                  </li>
                )
              })}
            </ul>
          </Card>
        </>
      )}
    </div>
  )
}
