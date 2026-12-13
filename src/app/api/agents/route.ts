import { NextRequest, NextResponse } from 'next/server'
import { getStaffServiceClient, requireActiveStaff, staffHasPermission } from '@/lib/server/api-auth'
import { AGENT_SPECS } from '@/lib/agents/specialists'
import {
  AGENTS_PERMISSION, ALLOWED_MODELS, EFFORTS, FINDING_STATUSES, SEVERITIES, addDays, isAgentKey, isSpecialistKey, riyadhToday,
  type AgentKey, type FindingStatus, type Severity,
} from '@/lib/agents/types'

/**
 * لوحة «مساعد ياسمين الشام» — نظام الوكلاء. للمدير الأكبر فقط (صلاحية assistant.agents).
 *
 * GET  ?view=overview | findings | reports | agent | chat | usage | messages | alerts | log   (قراءة جداول agent_*)
 * POST { action, … }   إعدادات، تشغيل/إيقاف وكيل وموديله ومستوى تفكيره وبديله، إضافة وكيل (agent_create)،
 *                      محادثة وكيل (chat)، أوامر المالك وذاكرة الوكلاء، تقييم الملاحظات، طلب تشغيل.
 *
 * هذا المسار لا يشغّل أي وكيل: «شغّل الآن» يضيف صفًا بحالة queued في agent_runs، والجسر على كمبيوتر المالك
 * (scripts/ai-bridge/agents-runner.mjs) يلتقطه. الوكلاء أنفسهم لا يغيّرون شيئًا في الطلبات أو المال.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/
/** الجسر يرسل نبضة كل 30 ثانية. */
const BRIDGE_ONLINE_MS = 90_000
const FINDING_COLUMNS = 'id, agent_key, fingerprint, type, severity, title, detail, suggestion, evidence, responsible, responsible_name, confidence, status, manager_note, merged_into, owner_feedback, owner_note, first_seen, last_seen, occurrences, resolved_note'
const RUN_COLUMNS = 'id, agent_key, kind, run_date, status, request, summary, health, answer, model, engine, effort, usage, fallback_from, tool_calls, duration_ms, error, output, created_at, started_at, finished_at'
const CHAT_COLUMNS = 'id, agent_key, status, request, answer, model, engine, effort, usage, fallback_from, tool_calls, duration_ms, error, output, created_at, finished_at'
const MAX_CHAT_CHARS = 2000
const MAX_AGENTS = 30

type Db = NonNullable<ReturnType<typeof getStaffServiceClient>>

function int(value: unknown, min: number, max: number): number | null {
  if (value === null || value === undefined || value === '') return null
  const number = Math.round(Number(value))
  return Number.isFinite(number) && number >= min && number <= max ? number : null
}

async function authorize(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return { response: auth.response }
  if (!(await staffHasPermission(auth.staff.userId, auth.staff.role, AGENTS_PERMISSION))) {
    return { response: reply({ error: 'هذه اللوحة للمدير الأكبر فقط.' }, 403) }
  }
  const db = getStaffServiceClient()
  if (!db) return { response: reply({ error: 'خطأ في إعدادات الخادم' }, 500) }
  return { db, userId: auth.staff.userId }
}

/** الجداول غير موجودة بعد ⇒ اللوحة تعرض «النظام غير مفعّل» بدل خطأ. */
const notReady = (message: string) => /agent_(settings|runs|findings|reports|memory|messages|alerts|instructions|metrics_daily)|relation .* does not exist|schema cache/i.test(message)

function fail(error: { message: string }) {
  console.error('agents:', error.message)
  return notReady(error.message)
    ? reply({ ready: false, error: 'نظام الوكلاء غير مفعّل بعد: هجرة agents_system لم تُطبَّق على القاعدة.' })
    : reply({ error: 'تعذر تحميل البيانات.' }, 500)
}

/** هل كمبيوتر المساعد متصل، وأي محركات الوكلاء عليه (claude / codex / gemini). */
async function bridgeInfo(db: Db): Promise<{ online: boolean; engines: string[] }> {
  const { data } = await db.from('ai_bridge_status').select('last_seen, info').eq('id', 'main').maybeSingle()
  if (!data?.last_seen) return { online: false, engines: [] }
  const info = data.info as { promptEngines?: unknown; agentEngines?: unknown } | null
  const prompt = Array.isArray(info?.promptEngines) ? info.promptEngines.map(String) : []
  const engines = Array.isArray(info?.agentEngines) ? info.agentEngines.map(String) : prompt.includes('claude') ? ['claude'] : []
  return { online: Date.now() - new Date(data.last_seen).getTime() < BRIDGE_ONLINE_MS && engines.length > 0, engines }
}
const bridgeOnline = async (db: Db) => (await bridgeInfo(db)).online

// ---------------------------------------------------------------- الاستهلاك

interface UsageRow { agent_key: string; kind: string; status: string; model: string | null; engine: string | null; usage: Record<string, unknown> | null; duration_ms: number | null; fallback_from: string | null; created_at: string }
interface UsageTotals { runs: number; failed: number; fallbacks: number; input: number; output: number; cache_read: number; cache_write: number; reasoning: number; cost_usd: number; seconds: number }
const emptyTotals = (): UsageTotals => ({ runs: 0, failed: 0, fallbacks: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0, cost_usd: 0, seconds: 0 })
function addRow(totals: UsageTotals, row: UsageRow) {
  const usage = row.usage ?? {}
  const num = (key: string) => (Number.isFinite(Number(usage[key])) ? Number(usage[key]) : 0)
  totals.runs += 1
  if (row.status === 'failed') totals.failed += 1
  if (row.fallback_from) totals.fallbacks += 1
  totals.input += num('input')
  totals.output += num('output')
  totals.cache_read += num('cache_read')
  totals.cache_write += num('cache_write')
  totals.reasoning += num('reasoning')
  totals.cost_usd = Math.round((totals.cost_usd + num('cost_usd')) * 10000) / 10000
  totals.seconds += Math.round((row.duration_ms ?? 0) / 1000)
}

async function usageSummary(db: Db, days: number, key?: string) {
  const since = addDays(riyadhToday().date, -(days - 1))
  let query = db.from('agent_runs').select('agent_key, kind, status, model, engine, usage, duration_ms, fallback_from, created_at')
    .gte('run_date', since).in('status', ['done', 'failed']).order('created_at', { ascending: false }).limit(5000)
  if (key) query = query.eq('agent_key', key)
  const { data, error } = await query
  if (error) return { error }
  const rows = (data ?? []) as UsageRow[]
  const total = emptyTotals()
  const byAgent: Record<string, UsageTotals> = {}
  const byModel: Record<string, UsageTotals> = {}
  const byKind: Record<string, UsageTotals> = {}
  const byDay: Record<string, UsageTotals> = {}
  for (const row of rows) {
    addRow(total, row)
    addRow(byAgent[row.agent_key] ??= emptyTotals(), row)
    addRow(byModel[row.model ?? 'غير معروف'] ??= emptyTotals(), row)
    addRow(byKind[row.kind] ??= emptyTotals(), row)
    addRow(byDay[String(row.created_at).slice(0, 10)] ??= emptyTotals(), row)
  }
  return { since, days, total, byAgent, byModel, byKind, byDay }
}

// ---------------------------------------------------------------- GET

async function overview(db: Db) {
  const { date } = riyadhToday()
  const [settings, agents, runs, report, weekly, findings, alerts, online, active] = await Promise.all([
    db.from('agent_settings').select('*').eq('id', 'main').maybeSingle(),
    db.from('agents').select('*').order('sort'),
    db.from('agent_runs').select(RUN_COLUMNS).gte('run_date', addDays(date, -1)).order('created_at', { ascending: false }).limit(80),
    db.from('agent_reports').select('id, kind, report_date, title, body, highlights, model, created_at').eq('kind', 'manager_daily').order('report_date', { ascending: false }).limit(1).maybeSingle(),
    db.from('agent_reports').select('id, report_date, title').eq('kind', 'manager_weekly').order('report_date', { ascending: false }).limit(1).maybeSingle(),
    db.from('agent_findings').select('id, agent_key, severity, status, type, owner_feedback').in('status', ['new', 'confirmed']).limit(1000),
    db.from('agent_alerts').select('id, title, body, status, owner_feedback, created_at').order('created_at', { ascending: false }).limit(5),
    bridgeInfo(db),
    db.from('agent_runs').select('id, agent_key, kind, status, request, created_at').in('status', ['queued', 'processing']).order('created_at'),
  ])
  const error = settings.error ?? agents.error ?? runs.error ?? report.error ?? findings.error
  if (error) return fail(error)
  // ملاحظات التقرير الأخير بنصوصها (للبنود التي تستند إليها).
  const ids = [...new Set(((report.data?.highlights ?? []) as { finding_ids?: string[] }[]).flatMap(item => item.finding_ids ?? []))].filter(id => UUID.test(id))
  const cited = ids.length ? await db.from('agent_findings').select(FINDING_COLUMNS).in('id', ids) : { data: [] }
  return reply({
    ready: true, today: date, bridgeOnline: online.online, engines: online.engines,
    settings: settings.data, agents: agents.data ?? [], runs: runs.data ?? [], active: active.data ?? [],
    report: report.data ?? null, weekly: weekly.data ?? null, citedFindings: cited.data ?? [],
    openFindings: findings.data ?? [], alerts: alerts.data ?? [],
    // وكلاء «تحت المقارنة»: يعملون وتُحفظ ملاحظاتهم، لكنها لا تدخل تقرير المدير ولا يقرر فيها.
    trialAgents: Object.entries(AGENT_SPECS).filter(([, spec]) => spec.trial).map(([key]) => key),
  })
}

async function findingsView(db: Db, params: URLSearchParams) {
  const status = params.get('status') ?? 'open'
  const agent = params.get('agent') ?? ''
  const severity = params.get('severity') ?? ''
  let query = db.from('agent_findings').select(FINDING_COLUMNS).order('last_seen', { ascending: false }).order('severity').limit(300)
  if (status === 'open') query = query.in('status', ['new', 'confirmed'])
  else if (FINDING_STATUSES.includes(status as FindingStatus)) query = query.eq('status', status)
  if (isAgentKey(agent)) query = query.eq('agent_key', agent)
  if (SEVERITIES.includes(severity as Severity)) query = query.eq('severity', severity)
  const { data, error } = await query
  if (error) return fail(error)
  return reply({ ready: true, findings: data ?? [] })
}

async function reportsView(db: Db, params: URLSearchParams) {
  const id = params.get('id') ?? ''
  const list = await db.from('agent_reports').select('id, kind, report_date, title, created_at').order('report_date', { ascending: false }).order('kind').limit(90)
  if (list.error) return fail(list.error)
  const pick = UUID.test(id) ? id : list.data?.[0]?.id
  const report = pick ? await db.from('agent_reports').select('id, kind, report_date, title, body, highlights, model, created_at').eq('id', pick).maybeSingle() : { data: null }
  const ids = [...new Set(((report.data?.highlights ?? []) as { finding_ids?: string[] }[]).flatMap(item => item.finding_ids ?? []))].filter(item => UUID.test(item))
  const cited = ids.length ? await db.from('agent_findings').select(FINDING_COLUMNS).in('id', ids) : { data: [] }
  return reply({ ready: true, reports: list.data ?? [], report: report.data ?? null, citedFindings: cited.data ?? [] })
}

async function agentView(db: Db, params: URLSearchParams) {
  const key = params.get('key') ?? ''
  if (!isAgentKey(key)) return reply({ error: 'وكيل غير معروف.' }, 400)
  const { date } = riyadhToday()
  const [agent, memory, instructions, runs, metrics, findings, usage, bridge] = await Promise.all([
    db.from('agents').select('*').eq('key', key).maybeSingle(),
    db.from('agent_memory').select('id, kind, content, source, created_at').eq('agent_key', key).eq('active', true).order('created_at', { ascending: false }).limit(120),
    db.from('agent_instructions').select('id, agent_key, content, expires_at, created_at').eq('active', true).or(`agent_key.is.null,agent_key.eq.${key}`).order('created_at', { ascending: false }),
    db.from('agent_runs').select(RUN_COLUMNS).eq('agent_key', key).order('created_at', { ascending: false }).limit(30),
    db.from('agent_metrics_daily').select('metric_date, metric_key, value').eq('agent_key', key).gte('metric_date', addDays(date, -15)).order('metric_date'),
    db.from('agent_findings').select('id, status, owner_feedback').eq('agent_key', key).gte('last_seen', addDays(date, -30)).limit(1000),
    usageSummary(db, 30, key),
    bridgeInfo(db),
  ])
  const error = agent.error ?? memory.error ?? instructions.error ?? runs.error ?? metrics.error ?? ('error' in usage ? usage.error : null)
  if (error) return fail(error)
  if (!agent.data) return reply({ error: 'وكيل غير معروف.' }, 404)
  const spec = isSpecialistKey(key) ? AGENT_SPECS[key] : null
  return reply({
    ready: true, agent: agent.data, memory: memory.data ?? [], instructions: instructions.data ?? [], runs: runs.data ?? [],
    metrics: metrics.data ?? [], metricLabels: spec?.metricLabels ?? {}, findings: findings.data ?? [],
    about: spec ? { identity: spec.identity, checklist: spec.checklist, version: spec.version } : null,
    usage: 'error' in usage ? null : usage, engines: bridge.engines, bridgeOnline: bridge.online,
  })
}

/** محادثة المالك مع وكيل: الأقدم أولًا (آخر 60 رسالة). */
async function chatView(db: Db, params: URLSearchParams) {
  const key = params.get('key') ?? ''
  if (!isAgentKey(key)) return reply({ error: 'وكيل غير معروف.' }, 400)
  const { data, error } = await db.from('agent_runs').select(CHAT_COLUMNS).eq('agent_key', key).eq('kind', 'chat').order('created_at', { ascending: false }).limit(60)
  if (error) return fail(error)
  return reply({ ready: true, chat: [...(data ?? [])].reverse(), bridgeOnline: await bridgeOnline(db) })
}

async function usageView(db: Db, params: URLSearchParams) {
  const days = int(params.get('days'), 1, 90) ?? 30
  const [summary, agents] = await Promise.all([usageSummary(db, days), db.from('agents').select('key, name, model').order('sort')])
  if ('error' in summary && summary.error) return fail(summary.error)
  if (agents.error) return fail(agents.error)
  return reply({ ready: true, ...summary, agents: agents.data ?? [] })
}

async function messagesView(db: Db, params: URLSearchParams) {
  const wanted = params.get('date') ?? ''
  const dates = await db.from('agent_messages').select('run_date').order('run_date', { ascending: false }).limit(400)
  if (dates.error) return fail(dates.error)
  const all = [...new Set((dates.data ?? []).map(row => row.run_date as string))].slice(0, 30)
  const date = DATE.test(wanted) ? wanted : all[0] ?? riyadhToday().date
  const { data, error } = await db.from('agent_messages').select('id, run_date, from_key, to_key, kind, body, finding_id, created_at').eq('run_date', date).order('created_at').limit(300)
  if (error) return fail(error)
  const ids = [...new Set((data ?? []).map(row => row.finding_id).filter(Boolean))] as string[]
  const titles = ids.length ? await db.from('agent_findings').select('id, title').in('id', ids) : { data: [] }
  return reply({ ready: true, date, dates: all, messages: data ?? [], findingTitles: Object.fromEntries((titles.data ?? []).map(row => [row.id, row.title])) })
}

async function alertsView(db: Db) {
  const { data, error } = await db.from('agent_alerts').select('id, title, body, status, owner_feedback, finding_id, created_at, sent_at, acked_at').order('created_at', { ascending: false }).limit(60)
  if (error) return fail(error)
  return reply({ ready: true, alerts: data ?? [] })
}

async function logView(db: Db, params: URLSearchParams) {
  const id = params.get('run') ?? ''
  if (UUID.test(id)) {
    const { data, error } = await db.from('agent_runs').select(`${RUN_COLUMNS}, trace, prompt_version`).eq('id', id).maybeSingle()
    if (error) return fail(error)
    return reply({ ready: true, run: data })
  }
  let query = db.from('agent_runs').select(RUN_COLUMNS).order('created_at', { ascending: false }).limit(150)
  const agent = params.get('agent') ?? ''
  const kind = params.get('kind') ?? ''
  if (isAgentKey(agent)) query = query.eq('agent_key', agent)
  if (['daily', 'followup', 'weekly', 'task', 'chat'].includes(kind)) query = query.eq('kind', kind)
  const { data, error } = await query
  if (error) return fail(error)
  return reply({ ready: true, runs: data ?? [] })
}

export async function GET(request: NextRequest) {
  const access = await authorize(request)
  if (!access.db) return access.response
  const params = request.nextUrl.searchParams
  try {
    switch (params.get('view') ?? 'overview') {
      case 'findings': return await findingsView(access.db, params)
      case 'reports': return await reportsView(access.db, params)
      case 'agent': return await agentView(access.db, params)
      case 'chat': return await chatView(access.db, params)
      case 'usage': return await usageView(access.db, params)
      case 'messages': return await messagesView(access.db, params)
      case 'alerts': return await alertsView(access.db)
      case 'log': return await logView(access.db, params)
      default: return await overview(access.db)
    }
  } catch (error) {
    return fail({ message: error instanceof Error ? error.message : String(error) })
  }
}

// ---------------------------------------------------------------- POST

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+\n/g, '\n').trim().slice(0, max) : '')

export async function POST(request: NextRequest) {
  const access = await authorize(request)
  if (!access.db) return access.response
  const { db, userId } = access
  let body: Record<string, unknown>
  try { body = await request.json() as Record<string, unknown> } catch { return reply({ error: 'طلب غير صحيح.' }, 400) }
  const done = (error: { message: string } | null, extra: Record<string, unknown> = {}) => (error ? fail(error) : reply({ ok: true, ...extra }))

  switch (body.action) {
    case 'settings': {
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: userId }
      for (const key of ['enabled', 'alerts_live', 'digest_push'] as const) if (typeof body[key] === 'boolean') patch[key] = body[key]
      const ranges = { run_hour: [0, 23], weekly_hour: [0, 23], weekly_dow: [0, 6], max_alerts_per_day: [0, 20] } as const
      for (const [key, [min, max]] of Object.entries(ranges)) {
        if (body[key] === undefined) continue
        const value = int(body[key], min, max)
        if (value === null) return reply({ error: 'قيمة غير صحيحة في الإعدادات.' }, 400)
        patch[key] = value
      }
      const { error } = await db.from('agent_settings').update(patch).eq('id', 'main')
      return done(error)
    }
    case 'agent': {
      const key = String(body.key ?? '')
      if (!isAgentKey(key)) return reply({ error: 'وكيل غير معروف.' }, 400)
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
      if (typeof body.enabled === 'boolean') patch.enabled = body.enabled
      if (typeof body.shadow === 'boolean') patch.shadow = body.shadow
      if (body.model !== undefined) {
        if (!ALLOWED_MODELS.includes(String(body.model))) return reply({ error: 'موديل غير مسموح.' }, 400)
        patch.model = body.model
      }
      if (body.effort !== undefined) {
        if (body.effort !== null && !EFFORTS.includes(body.effort as typeof EFFORTS[number])) return reply({ error: 'مستوى تفكير غير صحيح.' }, 400)
        patch.effort = body.effort
      }
      if (body.fallback_model !== undefined) {
        if (body.fallback_model !== null && !ALLOWED_MODELS.includes(String(body.fallback_model))) return reply({ error: 'الموديل البديل غير مسموح.' }, 400)
        patch.fallback_model = body.fallback_model
      }
      // الاسم والمهمة والتعليمات: للوكلاء المضافين من اللوحة فقط (الثمانية تعريفهم في الكود).
      if (body.name !== undefined || body.mission !== undefined || body.instructions !== undefined) {
        const current = await db.from('agents').select('custom').eq('key', key).maybeSingle()
        if (current.error) return fail(current.error)
        if (!current.data?.custom) return reply({ error: 'مهمة هذا الوكيل مكتوبة في النظام؛ أعطه أوامرك من «أوامرك» أو من المحادثة.' }, 400)
        if (body.name !== undefined) {
          const name = text(body.name, 60)
          if (name.length < 3) return reply({ error: 'اكتب اسمًا للوكيل.' }, 400)
          patch.name = name
        }
        if (body.mission !== undefined) {
          const mission = text(body.mission, 1500)
          if (mission.length < 20) return reply({ error: 'اكتب مهمة الوكيل بجملتين على الأقل.' }, 400)
          patch.mission = mission
        }
        if (body.instructions !== undefined) patch.instructions = text(body.instructions, 3000) || null
      }
      if (body.max_findings !== undefined) {
        const value = int(body.max_findings, 1, 20)
        if (value === null) return reply({ error: 'عدد الملاحظات من 1 إلى 20.' }, 400)
        patch.max_findings = value
      }
      const { error } = await db.from('agents').update(patch).eq('key', key)
      return done(error)
    }
    case 'agent_create': {
      const name = text(body.name, 60)
      const mission = text(body.mission, 1500)
      const instructions = text(body.instructions, 3000)
      if (name.length < 3) return reply({ error: 'اكتب اسمًا للوكيل.' }, 400)
      if (mission.length < 20) return reply({ error: 'اكتب مهمة الوكيل بجملتين على الأقل: على ماذا هو مسؤول.' }, 400)
      const model = body.model === undefined ? 'claude-opus-5-5' : String(body.model)
      if (!ALLOWED_MODELS.includes(model)) return reply({ error: 'موديل غير مسموح.' }, 400)
      const effort = body.effort === undefined || body.effort === null || body.effort === '' ? null : String(body.effort)
      if (effort !== null && !EFFORTS.includes(effort as typeof EFFORTS[number])) return reply({ error: 'مستوى تفكير غير صحيح.' }, 400)
      const existing = await db.from('agents').select('key, name, sort')
      if (existing.error) return fail(existing.error)
      const rows = existing.data ?? []
      if (rows.length >= MAX_AGENTS) return reply({ error: `الحد ${MAX_AGENTS} وكيلًا.` }, 400)
      if (rows.some(row => row.name === name)) return reply({ error: 'يوجد وكيل بهذا الاسم.' }, 400)
      // مفتاح داخلي ثابت (المالك لا يراه): custom_ + أحرف عشوائية.
      const key = `custom_${Math.random().toString(36).slice(2, 8)}`
      const sort = Math.max(9, ...rows.map(row => Number(row.sort) || 0)) + 1
      const { error } = await db.from('agents').insert({
        key, name, role: 'specialist', model, effort, enabled: true, shadow: true, sort, max_findings: 5,
        custom: true, mission, instructions: instructions || null, created_by: userId,
      })
      return done(error, { key })
    }
    case 'chat': {
      const key = String(body.agent_key ?? '')
      if (!isAgentKey(key)) return reply({ error: 'وكيل غير معروف.' }, 400)
      const message = text(body.message, MAX_CHAT_CHARS)
      if (message.length < 2) return reply({ error: 'اكتب رسالتك.' }, 400)
      const agent = await db.from('agents').select('key, enabled').eq('key', key).maybeSingle()
      if (agent.error) return fail(agent.error)
      if (!agent.data) return reply({ error: 'وكيل غير معروف.' }, 400)
      const waiting = await db.from('agent_runs').select('id').eq('agent_key', key).eq('kind', 'chat').in('status', ['queued', 'processing']).limit(1)
      if (waiting.error) return fail(waiting.error)
      if (waiting.data?.length) return reply({ error: 'الوكيل ما زال يرد على رسالتك السابقة.' }, 409)
      const { data, error } = await db.from('agent_runs').insert({ agent_key: key, kind: 'chat', run_date: riyadhToday().date, status: 'queued', request: message, requested_by: userId }).select('id').single()
      return done(error, { id: data?.id, bridgeOnline: await bridgeOnline(db) })
    }
    case 'instruction_add': {
      const content = text(body.content, 800)
      if (content.length < 8) return reply({ error: 'اكتب الأمر بجملة واضحة.' }, 400)
      const agentKey = body.agent_key ? String(body.agent_key) : null
      if (agentKey && !isAgentKey(agentKey)) return reply({ error: 'وكيل غير معروف.' }, 400)
      const days = body.days === undefined || body.days === null ? null : int(body.days, 1, 365)
      const { error } = await db.from('agent_instructions').insert({
        agent_key: agentKey, content, created_by: userId, expires_at: days ? new Date(Date.now() + days * 86_400_000).toISOString() : null,
      })
      return done(error)
    }
    case 'instruction_remove': {
      if (!UUID.test(String(body.id ?? ''))) return reply({ error: 'طلب غير صحيح.' }, 400)
      const { error } = await db.from('agent_instructions').update({ active: false }).eq('id', body.id as string)
      return done(error)
    }
    case 'memory_add': {
      const key = String(body.agent_key ?? '')
      if (!isAgentKey(key)) return reply({ error: 'وكيل غير معروف.' }, 400)
      const content = text(body.content, 400)
      if (content.length < 8) return reply({ error: 'اكتب المعلومة بجملة واضحة.' }, 400)
      const { error } = await db.from('agent_memory').insert({ agent_key: key, kind: 'owner', content, source: 'owner', created_by: userId })
      return done(error)
    }
    case 'memory_remove': {
      if (!UUID.test(String(body.id ?? ''))) return reply({ error: 'طلب غير صحيح.' }, 400)
      const { error } = await db.from('agent_memory').update({ active: false }).eq('id', body.id as string)
      return done(error)
    }
    case 'finding_feedback': {
      if (!UUID.test(String(body.id ?? ''))) return reply({ error: 'طلب غير صحيح.' }, 400)
      const feedback = body.feedback === 'useful' || body.feedback === 'not_useful' ? body.feedback : null
      const patch: Record<string, unknown> = { owner_feedback: feedback, updated_at: new Date().toISOString() }
      if (body.note !== undefined) patch.owner_note = text(body.note, 400) || null
      const { error } = await db.from('agent_findings').update(patch).eq('id', body.id as string)
      return done(error)
    }
    case 'finding_status': {
      if (!UUID.test(String(body.id ?? ''))) return reply({ error: 'طلب غير صحيح.' }, 400)
      const status = String(body.status ?? '')
      if (!['resolved', 'confirmed', 'rejected'].includes(status)) return reply({ error: 'حالة غير صحيحة.' }, 400)
      const now = new Date().toISOString()
      const { error } = await db.from('agent_findings').update({
        status, updated_at: now,
        ...(status === 'resolved' ? { resolved_at: now, resolved_note: 'أغلقها المالك من اللوحة' } : { resolved_at: null, resolved_note: null }),
      }).eq('id', body.id as string)
      return done(error)
    }
    case 'alert_ack': {
      if (!UUID.test(String(body.id ?? ''))) return reply({ error: 'طلب غير صحيح.' }, 400)
      const feedback = body.feedback === 'useful' || body.feedback === 'not_useful' ? body.feedback : null
      const { error } = await db.from('agent_alerts').update({ status: 'acked', acked_at: new Date().toISOString(), ...(feedback ? { owner_feedback: feedback } : {}) }).eq('id', body.id as string)
      return done(error)
    }
    case 'run': {
      // what: agent (وكيل واحد الآن) | ask (سؤال لوكيل) | cycle (الدورة كلها) | manager (المدير على تقارير اليوم) | weekly
      const what = String(body.what ?? 'agent')
      const { date } = riyadhToday()
      let row: { agent_key: AgentKey; kind: 'task' | 'weekly'; request: string | null }
      if (what === 'cycle') row = { agent_key: 'manager', kind: 'task', request: 'cycle' }
      else if (what === 'manager') row = { agent_key: 'manager', kind: 'task', request: null }
      else if (what === 'weekly') row = { agent_key: 'manager', kind: 'task', request: 'weekly' }
      else {
        const key = String(body.agent_key ?? '')
        if (!isAgentKey(key) || key === 'manager') return reply({ error: 'وكيل غير معروف.' }, 400)
        const known = await db.from('agents').select('role').eq('key', key).maybeSingle()
        if (known.error) return fail(known.error)
        if (known.data?.role !== 'specialist') return reply({ error: 'وكيل غير معروف.' }, 400)
        const question = what === 'ask' ? text(body.question, 700) : ''
        if (what === 'ask' && question.length < 10) return reply({ error: 'اكتب سؤالًا واضحًا.' }, 400)
        row = { agent_key: key, kind: 'task', request: question || null }
      }
      const waiting = await db.from('agent_runs').select('id').eq('agent_key', row.agent_key).in('status', ['queued', 'processing']).limit(1)
      if (waiting.error) return fail(waiting.error)
      if (waiting.data?.length) return reply({ error: 'يوجد تشغيل جارٍ أو منتظر لهذا الوكيل. انتظر حتى ينتهي.' }, 409)
      const { data, error } = await db.from('agent_runs').insert({ ...row, run_date: date, status: 'queued', requested_by: userId }).select('id').single()
      return done(error, { id: data?.id, bridgeOnline: await bridgeOnline(db) })
    }
    default:
      return reply({ error: 'إجراء غير معروف.' }, 400)
  }
}
