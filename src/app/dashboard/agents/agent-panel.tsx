'use client'

/**
 * تبويب «الوكلاء» وتبويب «الاستهلاك» في لوحة «مساعد ياسمين الشام».
 * لكل وكيل: الموديل ومحركه (Claude / Codex / Gemini)، مستوى التفكير، الموديل البديل حين ينفد الرصيد، محادثته
 * (ما يطلب المالك حفظه يدخل ذاكرته)، أوامرك، ذاكرته، استهلاكه، وأرقامه. وزر «إضافة وكيل» لمسؤولية جديدة.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Loader2, MessageSquare, Play, Plus, Send, Trash2 } from 'lucide-react'
import {
  EFFORTS, EFFORT_AR, ENGINE_AR, MANAGER_KEY, MODEL_OPTIONS, engineOf,
  type AgentKey, type AgentRow, type Engine,
} from '@/lib/agents/types'
import {
  Button, Card, Empty, ErrorNote, Lines, Tag, Toggle, agentName, agentsApi, dateTime, duration, modelLabel, number, shortDate, tokens, usageLine, useView,
  type Run, type UsageTotals,
} from './shared'
import { RunList, TraceView, inputClass, selectClass, useAction } from './sections'

const ENGINES: Engine[] = ['claude', 'codex', 'gemini']
const DEFAULT_NEW_MODEL = 'claude-opus-5-5'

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

// ---------------------------------------------------------------- الوكلاء

export function AgentsTab({ agents, engines, bridgeOnline, onRun, initialKey }: {
  agents: AgentRow[]; engines: string[]; bridgeOnline: boolean; onRun: () => void; initialKey?: AgentKey
}) {
  const [key, setKey] = useState<AgentKey>(initialKey ?? agents[0]?.key ?? 'reception')
  const [adding, setAdding] = useState(false)
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="الوكلاء">
        {agents.map(item => (
          <button
            key={item.key} type="button" role="tab" aria-selected={!adding && key === item.key} onClick={() => { setAdding(false); setKey(item.key) }}
            className={`rounded-full border px-3.5 py-1.5 text-sm font-semibold ${!adding && key === item.key ? 'border-[#183d32] bg-[#183d32] text-white' : 'border-[#cbd4c7] bg-white hover:bg-[#edf1e7]'} ${item.enabled ? '' : 'opacity-50'}`}
          >
            {item.name}
          </button>
        ))}
        <button
          type="button" onClick={() => setAdding(true)} aria-pressed={adding}
          className={`inline-flex items-center gap-1 rounded-full border border-dashed px-3.5 py-1.5 text-sm font-semibold ${adding ? 'border-[#183d32] bg-[#183d32] text-white' : 'border-[#2f7a55] text-[#2f7a55] hover:bg-[#edf1e7]'}`}
        >
          <Plus size={15} />إضافة وكيل
        </button>
      </div>
      {adding
        ? <AddAgentForm engines={engines} onCancel={() => setAdding(false)} onCreated={newKey => { onRun(); setAdding(false); setKey(newKey) }} />
        : <AgentDetailView key={key} agentKey={key} bridgeOnline={bridgeOnline} onRun={onRun} />}
    </div>
  )
}

function AgentDetailView({ agentKey, bridgeOnline, onRun }: { agentKey: AgentKey; bridgeOnline: boolean; onRun: () => void }) {
  const { data, error, loading, reload } = useView<AgentDetail>('agent', { key: agentKey })
  const refresh = async () => { await reload(true); onRun() }
  const { busy, error: actionError, act } = useAction(refresh)
  const [note, setNote] = useState('')
  const [order, setOrder] = useState('')
  const [orderDays, setOrderDays] = useState('')
  const [showAbout, setShowAbout] = useState(false)
  const agent = data?.agent
  const isManager = agentKey === MANAGER_KEY
  const engines = data?.engines ?? []
  const days = useMemo(() => [...new Set((data?.metrics ?? []).map(row => row.metric_date))].sort().slice(-7), [data])
  const metricValue = (metric: string, day: string) => data?.metrics.find(row => row.metric_key === metric && row.metric_date === day)?.value
  const feedback = { useful: data?.findings.filter(item => item.owner_feedback === 'useful').length ?? 0, not: data?.findings.filter(item => item.owner_feedback === 'not_useful').length ?? 0 }
  const set = (name: string, patch: Record<string, unknown>) => void act(name, { action: 'agent', key: agentKey, ...patch })

  if (loading && !data) return <Empty>جاري التحميل…</Empty>
  if (!agent) return <ErrorNote>{error || 'تعذر تحميل الوكيل.'}</ErrorNote>
  const engine = engineOf(agent.model)
  const engineMissing = engines.length > 0 && !engines.includes(engine)
  const usage = data.usage?.total

  return (
    <>
      <ErrorNote>{error || actionError}</ErrorNote>
      <Card
        title={agent.name}
        note={`${isManager ? 'يقرأ تقارير الوكلاء، يتحقق، يقرر، ويكتب لك' : agent.custom ? 'وكيل أضفته أنت' : 'وكيل متخصص'} · ${modelLabel(agent.model)}${agent.effort ? ` · تفكير ${EFFORT_AR[agent.effort]}` : ''}${data.about ? ` · نسخة التعليمات ${data.about.version}` : ''}`}
        action={!isManager && (
          <Button kind="primary" disabled={!!busy || !agent.enabled} onClick={() => void act('run', { action: 'run', what: 'agent', agent_key: agentKey })}>
            {busy === 'run' ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}شغّله الآن
          </Button>
        )}
      >
        <div className="divide-y divide-[#e2e7dc]">
          <Toggle checked={agent.enabled} disabled={!!busy} label="يعمل" hint="الموقوف لا يدخل في الدورة اليومية (وتبقى محادثته وذاكرته)." onChange={value => set('toggle', { enabled: value })} />
          {!isManager && (
            <Toggle
              checked={agent.shadow} disabled={!!busy} label="تحت التجربة"
              hint="المدير يقرأ ملاحظاته ويقرر فيها، لكن لا يرفع منها تحذيرًا عاجلًا على جوالك. أطفئها حين تثق بملاحظاته."
              onChange={value => set('toggle', { shadow: value })}
            />
          )}
          <div className="space-y-3 px-5 py-4 text-sm">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <label className="flex items-center gap-2">الموديل
                <ModelSelect value={agent.model} engines={engines} disabled={!!busy} label="الموديل" onChange={value => value && set('model', { model: value })} />
              </label>
              <label className="flex items-center gap-2">مستوى التفكير
                <EffortSelect value={agent.effort} disabled={!!busy} onChange={value => set('effort', { effort: value })} />
              </label>
              <label className="flex items-center gap-2">البديل
                <ModelSelect value={agent.fallback_model} engines={engines} disabled={!!busy} label="الموديل البديل" allowNone onChange={value => set('fallback', { fallback_model: value })} />
              </label>
              {!isManager && (
                <label className="flex items-center gap-2">أقصى ملاحظات في اليوم
                  <select value={agent.max_findings} disabled={!!busy} onChange={event => set('max', { max_findings: Number(event.target.value) })} className={selectClass}>
                    {[3, 5, 8, 10, 12].map(value => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
              )}
              {busy && <Loader2 size={16} className="animate-spin text-[#527367]" />}
            </div>
            <p className="text-xs leading-6 text-[#627367]">
              {effortHint(agent.model)} إن نفد رصيد الموديل أو تعطّل قبل أن يكتب شيئًا يُعاد التشغيل تلقائيًا بالبديل{agent.fallback_model ? ` (${modelLabel(agent.fallback_model)})` : ''}، ويُتجنب الموديل المحدود ساعة.
            </p>
            {engineMissing && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs leading-6 text-[#a15c00]">{ENGINE_AR[engine]} غير متاح الآن على كمبيوتر المساعد؛ سيعمل هذا الوكيل بالبديل حتى يُثبَّت ويُسجَّل الدخول فيه.</p>}
            <p className="text-xs text-[#627367]">تقييمك لملاحظاته في 30 يومًا: {feedback.useful} مفيدة · {feedback.not} غير مفيدة</p>
          </div>
          {agent.custom
            ? <CustomAgentEditor agent={agent} busy={!!busy} onSave={patch => set('custom', patch)} />
            : data.about && (
              <div className="px-5 py-3.5">
                <button type="button" onClick={() => setShowAbout(value => !value)} aria-expanded={showAbout} className="flex items-center gap-1.5 text-sm font-semibold text-[#2f7a55]">
                  <ChevronDown size={16} className={showAbout ? 'rotate-180' : ''} />ما وظيفته وما الذي يبحث عنه
                </button>
                {showAbout && <div className="mt-3 space-y-4"><Lines text={data.about.identity} /><Lines text={data.about.checklist} className="text-[#2c4a40]" /></div>}
              </div>
            )}
        </div>
      </Card>

      <ChatPanel agent={agent} bridgeOnline={data.bridgeOnline ?? bridgeOnline} onAnswered={() => void reload(true)} />

      <Card title="أوامرك" note="أمر ملزم يعلو تعليماته. مثال: «ركّز هذا الأسبوع على طلبات العيد» أو «لا ترفع ملاحظات عن العربون».">
        <ul className="divide-y divide-[#e2e7dc]">
          {data.instructions.map(item => (
            <li key={item.id} className="flex items-start gap-3 px-5 py-3 text-sm leading-7">
              <span className="min-w-0 flex-1">{item.content}
                <span className="mr-2 inline-flex gap-1.5">{!item.agent_key && <Tag tone="info">لكل الوكلاء</Tag>}{item.expires_at && <Tag>حتى {shortDate(item.expires_at)}</Tag>}</span>
              </span>
              <button type="button" aria-label="حذف الأمر" disabled={!!busy} onClick={() => void act('rm', { action: 'instruction_remove', id: item.id })} className="shrink-0 rounded-lg p-2 text-[#b3261e] hover:bg-red-50"><Trash2 size={16} /></button>
            </li>
          ))}
        </ul>
        <form
          className="flex flex-wrap items-center gap-2 border-t border-[#e2e7dc] px-5 py-3.5"
          onSubmit={event => {
            event.preventDefault()
            void act('order', { action: 'instruction_add', agent_key: agentKey, content: order, ...(orderDays ? { days: Number(orderDays) } : {}) }).then(ok => { if (ok) setOrder('') })
          }}
        >
          <input value={order} onChange={event => setOrder(event.target.value)} maxLength={800} placeholder={`أمر جديد لـ«${agent.name}»`} className={`${inputClass} min-w-0 flex-1`} />
          <select value={orderDays} onChange={event => setOrderDays(event.target.value)} aria-label="مدة الأمر" className={selectClass}>
            <option value="">دائم</option><option value="7">أسبوع</option><option value="30">شهر</option>
          </select>
          <Button type="submit" kind="primary" disabled={!!busy || order.trim().length < 8}>أضف</Button>
        </form>
      </Card>

      <Card title="ذاكرته" note="هذا ما يحمله من يوم ليوم، وبه يفهم المحل أكثر مع الوقت.">
        <div className="divide-y divide-[#e2e7dc]">
          {MEMORY_KINDS.filter(group => !(isManager && group.kind === 'directive')).map(group => {
            const items = data.memory.filter(item => item.kind === group.kind)
            return (
              <div key={group.kind} className="px-5 py-4">
                <p className="text-sm font-bold">{group.title} <span className="font-normal text-[#627367]">({items.length})</span></p>
                <p className="mb-2 text-xs leading-5 text-[#627367]">{group.note}</p>
                {items.length === 0 ? <p className="text-sm text-[#8a978c]">لا شيء بعد.</p> : (
                  <ul className="space-y-1.5">
                    {items.map(item => (
                      <li key={item.id} className="flex items-start gap-2 rounded-xl bg-[#f4f5ef] px-3 py-2 text-sm leading-7">
                        <span className="min-w-0 flex-1">{item.content} <span className="text-xs text-[#8a978c]">· {shortDate(item.created_at)}{item.source?.startsWith('chat:') ? ' · من المحادثة' : ''}</span></span>
                        <button type="button" aria-label="حذف من الذاكرة" disabled={!!busy} onClick={() => void act('rm', { action: 'memory_remove', id: item.id })} className="shrink-0 rounded-lg p-1.5 text-[#b3261e] hover:bg-red-50"><Trash2 size={15} /></button>
                      </li>
                    ))}
                  </ul>
                )}
                {group.kind === 'owner' && (
                  <form className="mt-3 flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void act('note', { action: 'memory_add', agent_key: agentKey, content: note }).then(ok => { if (ok) setNote('') }) }}>
                    <input value={note} onChange={event => setNote(event.target.value)} maxLength={400} placeholder="معلومة يجب أن يعرفها دائمًا (مثال: الزبونات يستلمن غالبًا يوم الخميس)" className={`${inputClass} min-w-0 flex-1`} />
                    <Button type="submit" disabled={!!busy || note.trim().length < 8}>احفظ</Button>
                  </form>
                )}
              </div>
            )
          })}
        </div>
      </Card>

      <Card title="استهلاكه في آخر 30 يومًا" note="التوكن كما يذكره كل محرك. التكلفة تقديرية بأسعار API لـClaude فقط؛ الاشتراك نفسه لا يُخصم منه مال.">
        {!usage || usage.runs === 0 ? <Empty>لا تشغيلات في آخر 30 يومًا.</Empty> : (
          <div className="space-y-4 px-5 py-4">
            <UsageTiles totals={usage} />
            <UsageTable title="حسب الموديل" rows={Object.entries(data.usage?.byModel ?? {}).map(([model, totals]) => ({ key: model, label: modelLabel(model), totals }))} />
            <UsageTable title="حسب نوع العمل" rows={Object.entries(data.usage?.byKind ?? {}).map(([kind, totals]) => ({ key: kind, label: KIND_LABEL[kind] ?? kind, totals }))} />
          </div>
        )}
      </Card>

      {days.length > 0 && Object.keys(data.metricLabels).length > 0 && (
        <Card title="أرقامه في آخر الأيام" note="من استعلامات ثابتة على النظام، لا من تقدير الوكيل.">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead><tr className="border-b border-[#e2e7dc] text-xs text-[#627367]"><th className="px-5 py-2.5 text-right font-semibold">المؤشر</th>{days.map(day => <th key={day} className="px-2 py-2.5 text-center font-semibold">{shortDate(day)}</th>)}</tr></thead>
              <tbody className="divide-y divide-[#eef1ea]">
                {Object.entries(data.metricLabels).map(([metric, label]) => (
                  <tr key={metric}><td className="px-5 py-2 leading-6">{label}</td>{days.map(day => <td key={day} className="px-2 py-2 text-center tabular-nums">{metricValue(metric, day) ?? '—'}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Card title="آخر تشغيلاته" note="التشغيل اليومي، أجوبته للمدير، والمحادثات. «كيف وصل لذلك؟» يعرض كل خطوة تحقق.">
        {data.runs.length === 0 ? <Empty>لم يعمل بعد.</Empty> : <RunsWithTrace runs={data.runs} />}
      </Card>
    </>
  )
}

function RunsWithTrace({ runs }: { runs: Run[] }) {
  const [open, setOpen] = useState('')
  return (
    <>
      {open && (
        <div className="border-b border-[#e2e7dc]">
          <div className="flex items-center justify-between px-5 pt-3"><p className="text-sm font-bold">خطوات التحقق</p><Button onClick={() => setOpen('')}>إغلاق</Button></div>
          <TraceView runId={open} />
        </div>
      )}
      <RunList runs={runs} onOpen={setOpen} />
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
    <form className="space-y-3 px-5 py-4" onSubmit={event => { event.preventDefault(); onSave({ name, mission, instructions }) }}>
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
      <form className="space-y-4 px-5 py-4" onSubmit={event => { event.preventDefault(); void create() }}>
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
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 text-sm">
          <label className="flex items-center gap-2">الموديل <ModelSelect value={model} engines={engines} label="الموديل" onChange={value => setModel(value ?? DEFAULT_NEW_MODEL)} /></label>
          <label className="flex items-center gap-2">مستوى التفكير <EffortSelect value={effort} onChange={setEffort} /></label>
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
    <Card
      title={`حادث «${agent.name}»`}
      note={`اسأله عن أي شيء في قسمه فيتحقق من البيانات ويجيبك، أو أعطه تعليمة وقل «احفظ…» فيتذكرها دائمًا. يعمل بـ${modelLabel(agent.model)}.${online ? '' : ' كمبيوتر المساعد غير متصل الآن: رسالتك تنتظر حتى يشتغل.'}`}
    >
      <div className="max-h-[65vh] space-y-4 overflow-y-auto bg-[#f7f8f3] px-4 py-4">
        {error && <p className="text-sm text-[#b3261e]">{error}</p>}
        {chat.length === 0 ? (
          <div className="space-y-1.5 py-4 text-center text-sm leading-7 text-[#627367]">
            <p className="flex items-center justify-center gap-2 font-semibold text-[#183d32]"><MessageSquare size={16} />لا محادثة بعد</p>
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
      <form className="flex items-end gap-2 border-t border-[#e2e7dc] px-4 py-3" onSubmit={event => { event.preventDefault(); void send() }}>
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
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
      {tiles.map(tile => (
        <div key={tile.label} className="rounded-xl border border-[#e2e7dc] bg-[#f7f8f3] px-3 py-2.5">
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
      <p className="mb-2 text-sm font-bold">{title}</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[620px] text-sm">
          <thead>
            <tr className="border-b border-[#e2e7dc] text-xs text-[#627367]">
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

export function UsageTab() {
  const [days, setDays] = useState('30')
  const { data, error, loading } = useView<UsageSummary & { agents: { key: string; name: string; model: string }[] }>('usage', { days })
  const dayRows = useMemo(() => Object.entries(data?.byDay ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)), [data])
  const maxDay = Math.max(1, ...dayRows.map(([, totals]) => readTokens(totals) + writtenTokens(totals)))
  const names = Object.fromEntries((data?.agents ?? []).map(agent => [agent.key, agent.name]))
  return (
    <div className="space-y-5">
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
            <div className="px-5 py-4"><UsageTiles totals={data.total} /></div>
          </Card>
          <Card title="حسب الوكيل">
            <div className="px-5 py-4"><UsageTable title="" rows={Object.entries(data.byAgent).map(([key, totals]) => ({ key, label: names[key] ?? agentName(key), totals }))} /></div>
          </Card>
          <Card title="حسب الموديل">
            <div className="px-5 py-4"><UsageTable title="" rows={Object.entries(data.byModel).map(([model, totals]) => ({ key: model, label: modelLabel(model), totals }))} /></div>
          </Card>
          <Card title="حسب نوع العمل">
            <div className="px-5 py-4"><UsageTable title="" rows={Object.entries(data.byKind).map(([kind, totals]) => ({ key: kind, label: KIND_LABEL[kind] ?? kind, totals }))} /></div>
          </Card>
          <Card title="كل يوم">
            <ul className="space-y-1.5 px-5 py-4">
              {dayRows.map(([day, totals]) => {
                const total = readTokens(totals) + writtenTokens(totals)
                return (
                  <li key={day} className="flex items-center gap-3 text-xs">
                    <span className="w-16 shrink-0 text-[#627367]">{shortDate(day)}</span>
                    <div className="h-2.5 flex-1 rounded-full bg-[#edf1e7]"><div className="h-2.5 rounded-full bg-[#2f7a55]" style={{ width: `${Math.max(1, (total / maxDay) * 100)}%` }} /></div>
                    <span className="w-40 shrink-0 tabular-nums text-[#2c4a40]">{tokens(total)} توكن · {totals.runs} تشغيل</span>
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
