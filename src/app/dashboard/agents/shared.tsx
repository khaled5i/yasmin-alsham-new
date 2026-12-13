'use client'

/** أدوات مشتركة للوحة «مساعد ياسمين الشام»: أنواع ما يرجعه /api/agents/، نداء المسار، وقطع الواجهة الصغيرة. */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import {
  AGENT_NAMES, CONFIDENCE_AR, FINDING_STATUS_AR, FINDING_TYPE_AR, HEALTH_AR, RESPONSIBLE_AR, SEVERITY_AR, agentNameOf, modelLabel,
  type AgentKey, type AgentRow, type AgentSettings, type Confidence, type Effort, type FindingEvidence, type FindingStatus, type FindingType,
  type Responsible, type RunHealth, type Severity,
} from '@/lib/agents/types'

export interface Finding {
  id: string
  agent_key: string
  fingerprint: string
  type: FindingType
  severity: Severity
  title: string
  detail: string
  suggestion: string | null
  evidence: Partial<FindingEvidence> | null
  responsible: Responsible | null
  responsible_name: string | null
  confidence: Confidence | null
  status: FindingStatus
  manager_note: string | null
  owner_feedback: 'useful' | 'not_useful' | null
  owner_note: string | null
  first_seen: string
  last_seen: string
  occurrences: number
  resolved_note: string | null
}

export interface Run {
  id: string
  agent_key: AgentKey
  kind: 'daily' | 'followup' | 'weekly' | 'task' | 'chat'
  run_date: string
  status: 'queued' | 'processing' | 'done' | 'failed'
  request: string | null
  summary: string | null
  health: RunHealth | null
  answer: string | null
  model: string | null
  engine?: string | null
  effort?: Effort | null
  usage?: Usage | null
  fallback_from?: string | null
  tool_calls: number | null
  duration_ms: number | null
  error: string | null
  output: {
    data_gaps?: string[]; closed?: { topic: string; title: string; reason: string }[]; lessons?: string[]; findings?: { id: string; topic?: string; fresh?: boolean }[]; note?: string
    notes?: string[]; directives?: { agent: string; text: string }[]
    /** ملاحظات ما زالت قائمة بلا تغيير منذ التشغيل السابق. */
    unchanged?: { topic: string; title: string }[]
  } | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  trace?: { say?: string; tool?: string; input?: string; result?: string; error?: boolean }[] | null
  prompt_version?: string | null
}

/** استهلاك تشغيل واحد كما يكتبه الجسر (agent_runs.usage). */
export interface Usage { input?: number; output?: number; cache_read?: number; cache_write?: number; reasoning?: number; cost_usd?: number; turns?: number; models?: string[] }
export interface UsageTotals { runs: number; failed: number; fallbacks: number; input: number; output: number; cache_read: number; cache_write: number; reasoning: number; cost_usd: number; seconds: number }

export interface Highlight { text: string; severity: Severity | 'positive'; finding_ids?: string[] }
export interface Report {
  id: string
  kind: 'manager_daily' | 'manager_weekly'
  report_date: string
  title: string | null
  body: string
  highlights: Highlight[]
  model: string | null
  created_at: string
}
export interface Alert {
  id: string
  title: string
  body: string
  status: 'recorded' | 'sent' | 'acked'
  owner_feedback: 'useful' | 'not_useful' | null
  created_at: string
}

export interface Overview {
  ready: boolean
  error?: string
  today: string
  bridgeOnline: boolean
  /** محركات الوكلاء على كمبيوتر المساعد: claude / codex / gemini */
  engines?: string[]
  settings: AgentSettings & { id: string }
  agents: AgentRow[]
  runs: Run[]
  active: Pick<Run, 'id' | 'agent_key' | 'kind' | 'status' | 'request' | 'created_at'>[]
  report: Report | null
  weekly: { id: string; report_date: string; title: string | null } | null
  citedFindings: Finding[]
  openFindings: Pick<Finding, 'id' | 'agent_key' | 'severity' | 'status' | 'type' | 'owner_feedback'>[]
  alerts: Alert[]
  /** وكلاء «تحت المقارنة»: ملاحظاتهم لا تدخل تقرير المدير ولا يقرر فيها، فلا تُحسب مع المفتوحة. */
  trialAgents?: string[]
}

export { AGENT_NAMES, CONFIDENCE_AR, FINDING_STATUS_AR, FINDING_TYPE_AR, HEALTH_AR, RESPONSIBLE_AR, SEVERITY_AR }

// ---------------------------------------------------------------- نداء المسار

export async function agentsApi<T>(input: { view?: string; query?: Record<string, string> } | { action: string; [key: string]: unknown }): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('انتهت الجلسة؛ سجل الدخول من جديد.')
  const headers: Record<string, string> = { Authorization: `Bearer ${session.access_token}` }
  let response: Response
  if ('action' in input) {
    response = await fetch('/api/agents/', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(input), cache: 'no-store' })
  } else {
    const params = new URLSearchParams({ ...(input.view ? { view: input.view } : {}), ...(input.query ?? {}) })
    response = await fetch(`/api/agents/?${params}`, { headers, cache: 'no-store' })
  }
  const body = await response.json() as T & { error?: string; ready?: boolean }
  if (!response.ok) throw new Error(body.error ?? 'تعذر تنفيذ الطلب.')
  return body
}

/** يحمّل عرضًا من المسار ويعيد تحميله عند الطلب. */
export function useView<T>(view: string, query: Record<string, string> = {}, enabled = true) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const key = JSON.stringify(query)
  const load = useCallback(async (quiet = false) => {
    if (!quiet) { setLoading(true); setError('') }
    try {
      setData(await agentsApi<T>({ view, query: JSON.parse(key) as Record<string, string> }))
      // تحميل ناجح يمسح خطأ محاولة سابقة، حتى لا يبقى شريط الخطأ فوق بيانات سليمة.
      setError('')
    } catch (e) {
      if (!quiet) setError(e instanceof Error ? e.message : 'تعذر التحميل.')
    } finally {
      if (!quiet) setLoading(false)
    }
  }, [view, key])
  useEffect(() => { if (enabled) void load() }, [enabled, load])
  return { data, error, loading, reload: load }
}

// ---------------------------------------------------------------- تنسيق

export const number = (value: number) => new Intl.NumberFormat('ar-SA-u-nu-latn').format(value)
export const longDate = (date: string) =>
  new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date.slice(0, 10)}T00:00:00Z`))
export const shortDate = (date: string) =>
  new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date.slice(0, 10)}T00:00:00Z`))
export const clock = (iso: string) =>
  new Intl.DateTimeFormat('ar-SA-u-nu-latn', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Riyadh' }).format(new Date(iso))
export const dateTime = (iso: string) =>
  new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Riyadh' }).format(new Date(iso))
export const duration = (ms: number | null) => {
  if (!ms) return '—'
  const seconds = Math.round(ms / 1000)
  return seconds < 60 ? `${seconds} ث` : `${Math.floor(seconds / 60)} د ${seconds % 60} ث`
}
/** أسماء الوكلاء من جدول agents (يضبطها الإطار عند كل تحميل): الوكلاء المضافون من اللوحة لهم أسماؤهم. */
let agentNames: Record<string, string> = {}
export const setAgentNames = (agents: { key: AgentKey; name: string }[]) => { agentNames = Object.fromEntries(agents.map(agent => [agent.key, agent.name])) }
export const agentName = (key: string) => agentNameOf(key, agentNames)

export const RUN_KIND_AR: Record<Run['kind'], string> = { daily: 'يومي', followup: 'جواب للمدير', weekly: 'أسبوعي', task: 'من اللوحة', chat: 'محادثة' }
export const RUN_STATUS_AR: Record<Run['status'], string> = { queued: 'ينتظر', processing: 'يعمل الآن', done: 'انتهى', failed: 'فشل' }
export { modelLabel }

/** عدد التوكن مختصرًا: 950 · 12.4 ألف · 1.3 مليون */
export const tokens = (value: number | null | undefined) => {
  const n = Number(value) || 0
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)} مليون`
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)} ألف`
  return String(Math.round(n))
}
/** مجموع ما قرأه الموديل (الجديد + المخزّن) وما كتبه. */
export const usageLine = (usage: Usage | null | undefined) => {
  if (!usage) return ''
  const read = (usage.input ?? 0) + (usage.cache_read ?? 0) + (usage.cache_write ?? 0)
  return `قرأ ${tokens(read)} · كتب ${tokens((usage.output ?? 0) + (usage.reasoning ?? 0))} توكن${usage.cost_usd ? ` · ≈ $${usage.cost_usd.toFixed(2)}` : ''}`
}

// ---------------------------------------------------------------- قطع الواجهة

type Tone = 'plain' | 'alert' | 'warn' | 'good' | 'info'
const TONES: Record<Tone, string> = {
  plain: 'bg-[#edf1e7] text-[#527367]',
  alert: 'bg-red-50 text-[#b3261e]',
  warn: 'bg-amber-50 text-[#a15c00]',
  good: 'bg-emerald-50 text-emerald-800',
  info: 'bg-sky-50 text-sky-800',
}
export const Tag = ({ children, tone = 'plain' }: { children: ReactNode; tone?: Tone }) => (
  <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${TONES[tone]}`}>{children}</span>
)
export const severityTone = (severity: Severity | 'positive'): Tone => (severity === 'urgent' ? 'alert' : severity === 'important' ? 'warn' : severity === 'positive' ? 'good' : 'plain')
export const healthTone = (health: RunHealth | null): Tone => (health === 'bad' ? 'alert' : health === 'watch' ? 'warn' : health === 'good' ? 'good' : 'plain')

/** لون الأهمية: شريط على حافة السطر بدل شارة، ونص ملوّن في سطر التفاصيل. */
export type SeverityTone = Severity | 'positive'
export const SEVERITY_BAR: Record<SeverityTone, string> = { urgent: 'bg-[#c9372c]', important: 'bg-[#e0a100]', normal: 'bg-[#c3ccbf]', positive: 'bg-[#2f7a55]' }
export const SEVERITY_TEXT: Record<SeverityTone, string> = { urgent: 'text-[#b3261e]', important: 'text-[#a15c00]', normal: 'text-[#627367]', positive: 'text-[#2f7a55]' }
export const SEVERITY_LABEL: Record<SeverityTone, string> = { ...SEVERITY_AR, positive: 'شيء جيد' }
const HEALTH_DOT: Record<RunHealth | 'none', string> = { good: 'bg-emerald-500', watch: 'bg-amber-400', bad: 'bg-[#c9372c]', none: 'bg-[#c3ccbf]' }
export const HealthDot = ({ health }: { health: RunHealth | null | undefined }) => (
  <span aria-hidden className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${HEALTH_DOT[health ?? 'none']}`} />
)

export function Card({ title, note, action, children }: { title?: string; note?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-2xl border border-[#dbe2d6] bg-white">
      {(title || action) && (
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e8ece3] px-4 py-3 md:px-5">
          <div className="min-w-0">
            {title && <h2 className="text-[15px] font-bold">{title}</h2>}
            {note && <p className="mt-0.5 text-xs leading-5 text-[#627367]">{note}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  )
}

/** تبويبات صغيرة داخل القسم (أو فلتر بعدّاد). تتمرر أفقيًا على الجوال إن لم تتسع. */
export function Segmented<T extends string>({ value, onChange, items, label }: {
  value: T; onChange: (value: T) => void; label: string; items: { key: T; label: string; count?: number; dot?: string }[]
}) {
  return (
    <div role="tablist" aria-label={label} className="flex max-w-full gap-1 overflow-x-auto rounded-xl bg-[#e6ebe0] p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {items.map(item => (
        <button
          key={item.key} type="button" role="tab" aria-selected={value === item.key} onClick={() => onChange(item.key)}
          className={`inline-flex shrink-0 grow items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm font-semibold transition-colors sm:px-3 ${value === item.key ? 'bg-white text-[#183d32] shadow-sm' : 'text-[#527367] hover:text-[#183d32]'}`}
        >
          {item.dot && <span aria-hidden className={`h-2 w-2 rounded-full ${item.dot}`} />}
          {item.label}
          {item.count !== undefined && <span className="text-xs font-bold tabular-nums opacity-70">{item.count}</span>}
        </button>
      ))}
    </div>
  )
}

/** زر أيقونة مربع (تقييم، تحديث، تنقّل). active = مختار. */
export function IconButton({ label, onClick, active, disabled, tone = 'plain', children }: {
  label: string; onClick?: () => void; active?: boolean; disabled?: boolean; tone?: 'plain' | 'good' | 'bad'; children: ReactNode
}) {
  const on = tone === 'good' ? 'border-[#2f7a55] bg-[#2f7a55] text-white' : tone === 'bad' ? 'border-[#b3261e] bg-[#b3261e] text-white' : 'border-[#183d32] bg-[#183d32] text-white'
  return (
    <button
      type="button" aria-label={label} title={label} aria-pressed={active} disabled={disabled} onClick={onClick}
      className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${active ? on : 'border-[#dbe2d6] bg-white text-[#527367] hover:border-[#9fb0a2] hover:text-[#183d32]'}`}
    >
      {children}
    </button>
  )
}

/** عنوان يُفتح ويُغلق: التفاصيل تظهر عند الطلب فقط. */
export function Disclosure({ title, count, note, defaultOpen = false, children }: { title: string; count?: number; note?: string; defaultOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)} className="flex w-full items-center gap-2 px-4 py-3 text-right md:px-5">
        <span className="min-w-0 flex-1">
          <span className="text-sm font-bold">{title}{count !== undefined && <span className="mr-1.5 font-normal text-[#627367]">({count})</span>}</span>
          {note && <span className="mt-0.5 block text-xs leading-5 text-[#627367]">{note}</span>}
        </span>
        <ChevronDown size={18} className={`shrink-0 text-[#627367] transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && children}
    </div>
  )
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="px-5 py-6 text-center text-sm leading-7 text-[#627367]">{children}</p>
export const ErrorNote = ({ children }: { children: ReactNode }) => (children ? <p role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{children}</p> : null)

export function Button({ children, onClick, disabled, kind = 'soft', type = 'button' }: {
  children: ReactNode; onClick?: () => void; disabled?: boolean; kind?: 'primary' | 'soft' | 'danger'; type?: 'button' | 'submit'
}) {
  const style = kind === 'primary'
    ? 'bg-[#183d32] text-white hover:bg-[#245345]'
    : kind === 'danger'
      ? 'border border-red-200 bg-white text-[#b3261e] hover:bg-red-50'
      : 'border border-[#cbd4c7] bg-white text-[#183d32] hover:bg-[#edf1e7]'
  return (
    <button type={type} onClick={onClick} disabled={disabled} className={`inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${style}`}>
      {children}
    </button>
  )
}

export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 px-4 py-3.5 md:px-5">
      <span>
        <span className="block text-sm font-semibold">{label}</span>
        {hint && <span className="mt-0.5 block text-xs leading-5 text-[#627367]">{hint}</span>}
      </span>
      <button
        type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${checked ? 'bg-[#2f7a55]' : 'bg-[#c5cdc0]'}`}
      >
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${checked ? 'right-0.5' : 'right-[22px]'}`} />
      </button>
    </label>
  )
}

/** نص من عدة أسطر كما كتبه الوكيل (بلا تنسيق). */
export const Lines = ({ text, className = '' }: { text: string | null | undefined; className?: string }) => (
  <div className={`space-y-1.5 text-sm leading-7 ${className}`}>
    {(text ?? '').split('\n').map(line => line.trim()).filter(Boolean).map((line, index) => <p key={index}>{line}</p>)}
  </div>
)
