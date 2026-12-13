// مشغّل نظام الوكلاء — يعمل داخل الجسر (bridge.mjs) على كمبيوتر المالك، بلا طلب من أحد.
//
// الدورة اليومية (مرة كل صباح بتوقيت الرياض، من agent_settings.run_hour):
//   1. الوكلاء المتخصصون الثمانية بالتتابع، كل واحد على يوم أمس: أرقامه من استعلاماته الثابتة
//      (src/lib/agents/specialists/*.ts) + ذاكرته + أوامر المالك + ملاحظاته السابقة ⇒ ملاحظات وملخص.
//   2. المدير (Fable): يقرأ التقارير، يقرر في كل ملاحظة، يسأل وكلاءه إن لزم (جولة ثانية بعد أجوبتهم)،
//      يوجّههم، يرفع التحذير العاجل، ويكتب تقرير اليوم للمالك.
//   التقرير الأسبوعي: مرة في الأسبوع (weekly_dow / weekly_hour).
//   تشغيل من اللوحة: صف queued في agent_runs يُلتقط في أي وقت، حتى والنظام غير مفعّل.
//
// كل ما يكتبه وكيل يمر عبر أدوات خادم agents-mcp.mjs إلى ملف عمليات؛ هذا الملف يحفظه هنا بعد انتهاء الوكيل.
// الوكلاء لا يملكون أي أداة تغيّر الطلبات أو المال: يقرؤون ويقترحون فقط.
//
// المخزن (store) له تطبيقان بنفس الواجهة: القاعدة (جداول agent_*)، وملف JSON للتجربة بلا أي كتابة في القاعدة:
//   node … bridge.mjs --agent <key|manager|cycle|weekly|facts|reset> [--day YYYY-MM-DD]
// النظام كله خامل حتى تُطبَّق هجرة agents_system ويُفعَّل من اللوحة (agent_settings.enabled).
//
// لكل وكيل موديله ومستوى تفكيره (agents.model / effort) والمحرك يُعرف من الموديل: claude-* ⇒ Claude Code،
// gpt-* ⇒ Codex (اشتراك ChatGPT)، gemini-* ⇒ Antigravity (اشتراك Google). إن فشل الموديل قبل أن يكتب شيئًا
// (نفد رصيد Fable مثلًا) يُعاد التشغيل مرة بالبديل (agents.fallback_model، الافتراضي Opus 5.5) ويُسجَّل في
// agent_runs.fallback_from، ويُتجنب الموديل المحدود ساعة. استهلاك التوكن لكل تشغيل في agent_runs.usage.
// المحادثة (kind = chat): المالك يكلّم وكيلًا من اللوحة؛ الرد في answer، وما يطلب حفظه يدخل ذاكرته (owner).

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CHECK_MS = 60_000
const NOT_READY_MS = 10 * 60_000
const SPECIALIST_TIMEOUT_MS = 15 * 60_000
const MANAGER_TIMEOUT_MS = 25 * 60_000
const RETRY_WAIT_MS = 30_000
const HISTORY_DAYS = 30
const MEMORY_LIMITS = { lesson: 30, directive: 15, owner: 15 }
const BACKLOG_LIMIT = 30
const TRACE_STEPS = 80
const MAX_CYCLE_ATTEMPTS = 2
const CHAT_TIMEOUT_MS = 10 * 60_000
const CHAT_HISTORY = 8
const LIMIT_COOLDOWN_MS = 60 * 60_000
/** ملاحظة مفتوحة لم يرفعها وكيلها ولم يقل إنها ما زالت قائمة منذ أسبوع ⇒ تُغلق وحدها. */
const STALE_DAYS = 7
/** الرنين على جوال المالك (تذكيرات الفقاعة) بين 9 الصبح و10 الليل بتوقيت الرياض؛ خارجها يؤجَّل لـ9:30. */
const RING_FROM_HOUR = 9
const RING_TO_HOUR = 22
const MAX_CHATS_BETWEEN_AGENTS = 5
const SECRET_NOTE = '(حُجب: فيه ما يشبه مفتاحًا سريًا أو رمز دخول)'

export async function loadAgentsLib(root) {
  const load = file => import(pathToFileURL(path.join(root, 'src', 'lib', 'agents', file)).href)
  const [types, facts, prompts, specialists, custom] = await Promise.all([load('types.ts'), load('facts.ts'), load('prompts.ts'), load('specialists/index.ts'), load('custom.ts')])
  return { types, facts, prompts, custom, specs: specialists.AGENT_SPECS }
}

const errorText = (error, max = 300) => String(error?.message || error).slice(0, max)
const nowIso = () => new Date().toISOString()
const dayOf = value => String(value ?? '').slice(0, 10)
const isOpen = finding => finding.status === 'new' || finding.status === 'confirmed'
/** بداية يوم الرياض كلحظة مطلقة. */
const riyadhStart = date => `${date}T00:00:00+03:00`

/** يجمع استهلاك عدة ردود (جولتا المدير مثلًا) في رقم واحد. */
function addUsage(...items) {
  const list = items.filter(Boolean)
  if (!list.length) return null
  const out = {}
  for (const usage of list) {
    for (const [key, value] of Object.entries(usage)) {
      if (typeof value === 'number') out[key] = Math.round(((out[key] ?? 0) + value) * 1e6) / 1e6
      else if (key === 'models' && value && typeof value === 'object') out.models = [...new Set([...(out.models ?? []), ...(Array.isArray(value) ? value : Object.keys(value))])]
    }
  }
  return out
}

// ---------------------------------------------------------------- المخزن: القاعدة

export function dbStore(db) {
  const must = async query => {
    const { data, error } = await query
    if (error) throw new Error(error.message)
    return data
  }
  return {
    kind: 'db',
    agents: () => must(db.from('agents').select('*').order('sort')),
    settings: () => must(db.from('agent_settings').select('*').eq('id', 'main').maybeSingle()),
    memory: key => must(db.from('agent_memory').select('id, kind, content, created_at').eq('agent_key', key).eq('active', true).order('created_at', { ascending: false }).limit(200)),
    insertMemory: row => must(db.from('agent_memory').insert(row)),
    instructions: async key => (await must(db.from('agent_instructions').select('agent_key, content, created_at, expires_at').eq('active', true).order('created_at')))
      .filter(row => (!row.agent_key || row.agent_key === key) && (!row.expires_at || Date.parse(row.expires_at) > Date.now())),
    findings: ({ since }) => must(db.from('agent_findings').select('*').or(`status.in.(new,confirmed),last_seen.gte.${since}`).order('first_seen').limit(2000)),
    findFinding: (agentKey, fingerprint) => must(db.from('agent_findings').select('*').eq('agent_key', agentKey).eq('fingerprint', fingerprint).maybeSingle()),
    insertFinding: async row => (await must(db.from('agent_findings').insert(row).select('id').single())).id,
    updateFinding: (id, patch) => must(db.from('agent_findings').update({ ...patch, updated_at: nowIso() }).eq('id', id)),
    metrics: (from, to) => must(db.from('agent_metrics_daily').select('agent_key, metric_date, metric_key, value').gte('metric_date', from).lte('metric_date', to).limit(20000)),
    saveMetrics: (agentKey, day, metrics) => must(db.from('agent_metrics_daily').upsert(
      Object.entries(metrics).map(([metric_key, value]) => ({ agent_key: agentKey, metric_date: day, metric_key, value })), { onConflict: 'agent_key,metric_date,metric_key' })),
    runs: runDate => must(db.from('agent_runs').select('id, agent_key, kind, status, request, summary, health, answer, error, output, facts, created_at').eq('run_date', runDate).order('created_at')),
    chats: (key, limit) => must(db.from('agent_runs').select('id, request, answer, created_at, finished_at').eq('agent_key', key).eq('kind', 'chat').eq('status', 'done').order('created_at', { ascending: false }).limit(limit)),
    latestReport: kind => must(db.from('agent_reports').select('report_date, title, body').eq('kind', kind).order('report_date', { ascending: false }).limit(1).maybeSingle()),
    insertRun: async row => {
      const { data, error } = await db.from('agent_runs').insert(row).select('id').single()
      if (error) { if (error.code === '23505') return null; throw new Error(error.message) }
      return data.id
    },
    updateRun: (id, patch) => must(db.from('agent_runs').update(patch).eq('id', id)),
    /** آخر يوم نجح فيه تشغيل من هذا النوع لهذا الوكيل (yyyy-mm-dd) أو null. */
    lastDone: async (key, kind) => dayOf((await must(db.from('agent_runs').select('run_date').eq('agent_key', key).eq('kind', kind).eq('status', 'done').order('run_date', { ascending: false }).limit(1)))?.[0]?.run_date) || null,
    claimQueued: async (host, kind) => {
      let query = db.from('agent_runs').select('id, agent_key, kind, run_date, request').eq('status', 'queued')
      if (kind) query = query.eq('kind', kind)
      const rows = await must(query.order('created_at').limit(1))
      if (!rows?.length) return null
      const claimed = await must(db.from('agent_runs').update({ status: 'processing', started_at: nowIso(), bridge_host: host }).eq('id', rows[0].id).eq('status', 'queued').select('id'))
      return claimed?.length ? rows[0] : null
    },
    resetStuck: host => must(db.from('agent_runs').update({ status: 'queued', started_at: null }).eq('status', 'processing').eq('bridge_host', host)),
    insertMessage: row => must(db.from('agent_messages').insert(row)),
    report: (kind, date) => must(db.from('agent_reports').select('id, title, notified_at').eq('kind', kind).eq('report_date', date).maybeSingle()),
    reports: (kind, from, to) => must(db.from('agent_reports').select('report_date, title, highlights').eq('kind', kind).gte('report_date', from).lte('report_date', to).order('report_date')),
    saveReport: async row => (await must(db.from('agent_reports').upsert(row, { onConflict: 'kind,report_date' }).select('id').single())).id,
    updateReport: (id, patch) => must(db.from('agent_reports').update(patch).eq('id', id)),
    alerts: (from, to) => must(db.from('agent_alerts').select('id, title, status, owner_feedback, created_at').gte('created_at', riyadhStart(from)).lt('created_at', riyadhStart(to)).order('created_at')),
    insertAlert: async row => (await must(db.from('agent_alerts').insert(row).select('id').single())).id,
    updateAlert: (id, patch) => must(db.from('agent_alerts').update(patch).eq('id', id)),
  }
}

// ---------------------------------------------------------------- المخزن: ملف (تجربة بلا قاعدة)

export function fileStore(file, lib) {
  const AGENT_EXTRA = { effort: null, fallback_model: lib.types.DEFAULT_FALLBACK_MODEL, custom: false, mission: null, instructions: null }
  const empty = () => ({
    settings: { id: 'main', ...lib.types.DEFAULT_AGENT_SETTINGS },
    agents: [
      ...lib.types.SPECIALIST_KEYS.map((key, index) => ({ key, name: lib.types.AGENT_NAMES[key], role: 'specialist', model: lib.types.DEFAULT_SPECIALIST_MODEL, enabled: true, shadow: true, sort: index + 1, max_findings: 8, ...AGENT_EXTRA })),
      { key: 'manager', name: lib.types.AGENT_NAMES.manager, role: 'manager', model: lib.types.DEFAULT_MANAGER_MODEL, enabled: true, shadow: false, sort: 9, max_findings: 8, ...AGENT_EXTRA },
    ],
    memory: [], instructions: [], findings: [], metrics: [], runs: [], messages: [], reports: [], alerts: [],
  })
  let state
  try { state = { ...empty(), ...JSON.parse(fs.readFileSync(file, 'utf8')) } } catch { state = empty() }
  state.agents = state.agents.map(agent => ({ ...AGENT_EXTRA, ...agent })) // ملفات تجربة قديمة بلا الأعمدة الجديدة
  const save = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(state, null, 1)) }
  const add = (table, row) => { const full = { id: randomUUID(), created_at: nowIso(), ...row }; state[table].push(full); save(); return full.id }
  const patch = (table, id, change) => { const row = state[table].find(item => item.id === id); if (row) Object.assign(row, change); save() }
  return {
    kind: 'file',
    state: () => state,
    agents: async () => [...state.agents].sort((a, b) => a.sort - b.sort),
    settings: async () => state.settings,
    memory: async key => state.memory.filter(row => row.agent_key === key && row.active !== false).reverse(),
    insertMemory: async row => { add('memory', { active: true, ...row }) },
    instructions: async key => state.instructions.filter(row => row.active !== false && (!row.agent_key || row.agent_key === key)),
    findings: async ({ since }) => state.findings.filter(row => isOpen(row) || row.last_seen >= since),
    findFinding: async (agentKey, fingerprint) => state.findings.find(row => row.agent_key === agentKey && row.fingerprint === fingerprint) ?? null,
    insertFinding: async row => add('findings', { manager_note: null, merged_into: null, owner_feedback: null, owner_note: null, resolved_at: null, resolved_note: null, ...row }),
    updateFinding: async (id, change) => patch('findings', id, change),
    metrics: async (from, to) => state.metrics.filter(row => row.metric_date >= from && row.metric_date <= to),
    saveMetrics: async (agentKey, day, metrics) => {
      state.metrics = state.metrics.filter(row => !(row.agent_key === agentKey && row.metric_date === day))
      for (const [metric_key, value] of Object.entries(metrics)) state.metrics.push({ agent_key: agentKey, metric_date: day, metric_key, value })
      save()
    },
    runs: async runDate => state.runs.filter(row => row.run_date === runDate),
    chats: async (key, limit) => state.runs.filter(row => row.agent_key === key && row.kind === 'chat' && row.status === 'done').reverse().slice(0, limit),
    latestReport: async kind => [...state.reports].filter(row => row.kind === kind).sort((a, b) => (a.report_date < b.report_date ? 1 : -1))[0] ?? null,
    addAgent: async row => { state.agents.push({ ...AGENT_EXTRA, enabled: true, shadow: true, max_findings: 8, sort: 50, role: 'specialist', ...row }); save() },
    insertRun: async row => ((row.kind === 'daily' || row.kind === 'weekly') && state.runs.some(item => item.agent_key === row.agent_key && item.run_date === row.run_date && item.kind === row.kind) ? null : add('runs', row)),
    updateRun: async (id, change) => patch('runs', id, change),
    claimQueued: async () => null,
    lastDone: async (key, kind) => state.runs.filter(row => row.agent_key === key && row.kind === kind && row.status === 'done').map(row => row.run_date).sort().pop() ?? null,
    resetStuck: async () => {},
    insertMessage: async row => { add('messages', row) },
    report: async (kind, date) => state.reports.find(row => row.kind === kind && row.report_date === date) ?? null,
    reports: async (kind, from, to) => state.reports.filter(row => row.kind === kind && row.report_date >= from && row.report_date <= to),
    saveReport: async row => {
      const existing = state.reports.find(item => item.kind === row.kind && item.report_date === row.report_date)
      if (existing) { Object.assign(existing, row); save(); return existing.id }
      return add('reports', row)
    },
    updateReport: async (id, change) => patch('reports', id, change),
    alerts: async (from, to) => state.alerts.filter(row => row.created_at >= new Date(riyadhStart(from)).toISOString() && row.created_at < new Date(riyadhStart(to)).toISOString()),
    insertAlert: async row => add('alerts', row),
    updateAlert: async (id, change) => patch('alerts', id, change),
  }
}

// ---------------------------------------------------------------- المشغّل

/**
 * db: عميل الخدمة (للقراءة من النظام؛ والكتابة في جداول agent_* حين المخزن هو القاعدة)
 * engines: { claude, codex, gemini } — كل واحد ({ system, text, mcpConfigFile, mcpServer, allowedTools, cwd, timeoutMs, model, effort, maxTurns })
 *   ⇒ { text, model, toolCalls, trace, usage }. المحرك الغائب = غير متاح على هذا الكمبيوتر. askAgent القديم = claude.
 * store: اختياري (fileStore للتجربة)؛ الافتراضي جداول القاعدة.
 */
export async function createAgentsRunner({ root, db, env, host, log, workDir, askAgent, engines: givenEngines, webpush, store: givenStore }) {
  const lib = await loadAgentsLib(root)
  const { types, prompts } = lib
  const store = givenStore ?? dbStore(db)
  const engines = { claude: askAgent, ...(givenEngines ?? {}) }
  /** موديل نفد رصيده أو رُفض: يُتجنب حتى هذا الوقت ويُستعمل البديل مباشرة. */
  const limitedUntil = new Map()
  let busy = false
  let nextCheck = 0
  let notReadyLogged = false
  const attempts = new Map()

  // ------------------------------------------------------------ تشغيل وكيل واحد عبر Claude Code

  function prepareRun(key, mode, context) {
    const dir = path.join(workDir, `agent-${randomUUID()}`)
    fs.mkdirSync(dir, { recursive: true })
    const outFile = path.join(dir, 'out.json')
    const ctxFile = path.join(dir, 'ctx.json')
    const mcpConfigFile = path.join(dir, 'mcp.json')
    fs.writeFileSync(outFile, '[]')
    fs.writeFileSync(ctxFile, JSON.stringify(context ?? {}))
    const mcpServer = {
      command: process.execPath,
      args: ['--no-warnings', '--experimental-strip-types', '--import', pathToFileURL(path.join(HERE, 'register-ts.mjs')).href, path.join(HERE, 'agents-mcp.mjs')],
      env: { AGENT_KEY: key, AGENT_MODE: mode, AGENT_OUT_FILE: outFile, AGENT_CTX_FILE: ctxFile },
    }
    fs.writeFileSync(mcpConfigFile, JSON.stringify({ mcpServers: { yasmin: mcpServer } }))
    return { dir, outFile, mcpConfigFile, mcpServer }
  }

  const toolNames = mode => {
    const manager = mode === 'manager' || mode === 'manager2' || mode === 'weekly'
    const names = mode === 'manager_chat'
      ? ['order_file', 'alteration_details', 'query_database', 'whatsapp_inbox', 'whatsapp_conversation', 'give_directive', 'save_lesson', 'save_owner_note']
      : manager
        ? prompts.MANAGER_TOOLS.filter(name => (name !== 'ask_agent' || mode === 'manager') && (mode !== 'weekly' || !['decide_finding', 'raise_alert'].includes(name)))
        : [...prompts.SPECIALIST_TOOLS.filter(name => name !== 'finish_report' || mode === 'daily'), ...(mode === 'chat' ? ['save_owner_note'] : [])]
    return names.map(name => `mcp__yasmin__${name}`)
  }

  /** ما يعرفه المشغّل عن المحركات (للوحة): أيها متاح على هذا الكمبيوتر. */
  const availableEngines = () => Object.entries(engines).filter(([, fn]) => typeof fn === 'function').map(([name]) => name)

  const isLimitError = text => /limit|quota|usage|exhaust|rate.?limit|429|resets?\b|credit|insufficient/i.test(text)

  /** يشغّل الوكيل بموديله ومحركه؛ إن فشل قبل أن يكتب شيئًا يُعاد مرة بالموديل البديل. */
  async function callAgent({ key, mode, system, material, model, effort, fallbackModel, timeoutMs, maxTurns, context, done }) {
    const run = prepareRun(key, mode, context)
    const started = Date.now()
    const readOps = () => { try { const ops = JSON.parse(fs.readFileSync(run.outFile, 'utf8')); return Array.isArray(ops) ? ops : [] } catch { return [] } }
    const ask = useModel => {
      const engine = types.engineOf(useModel || types.DEFAULT_SPECIALIST_MODEL)
      const fn = engines[engine]
      if (typeof fn !== 'function') return Promise.reject(new Error(`${types.ENGINE_AR[engine] ?? engine} غير متاح على كمبيوتر المساعد الآن`))
      return fn({ system, text: material, mcpConfigFile: run.mcpConfigFile, mcpServer: run.mcpServer, allowedTools: toolNames(mode), cwd: run.dir, timeoutMs, model: useModel, effort: effort || undefined, maxTurns })
        .then(reply => ({ ...reply, engine }))
    }
    const fallback = fallbackModel && fallbackModel !== model ? fallbackModel : null
    let useModel = model
    let fallbackFrom = null
    if (fallback && (limitedUntil.get(model) ?? 0) > Date.now()) {
      fallbackFrom = model
      useModel = fallback
      log('agents:', key, `${model} is limited, using ${fallback}`)
    }
    try {
      let reply = null
      let note = null
      try {
        reply = await ask(useModel)
      } catch (error) {
        const message = errorText(error, 400)
        const ops = readOps()
        if (done && ops.some(done)) note = `انقطع الرد بعد اكتمال المخرج: ${errorText(error, 160)}`
        // فشل قبل أي مخرج (نفد الرصيد، موديل مرفوض، محرك غير متاح…): مرة واحدة بالبديل.
        else if (fallback && !fallbackFrom && !ops.length && !/stopped/.test(message)) {
          if (isLimitError(message)) limitedUntil.set(model, Date.now() + LIMIT_COOLDOWN_MS)
          log('agents:', key, `${model} failed, falling back to ${fallback}:`, errorText(error, 200))
          fallbackFrom = model
          useModel = fallback
          fs.writeFileSync(run.outFile, '[]')
          reply = await ask(useModel)
        } else throw error
      }
      return { reply, ops: readOps(), note, durationMs: Date.now() - started, fallbackFrom, effort: effort || null }
    } finally {
      try { fs.rmSync(run.dir, { recursive: true, force: true }) } catch { /* */ }
    }
  }

  /** لا يخرج نص فيه ما يشبه سرًّا إلى اللوحة: الرد ومسار العمل يُفحصان. */
  const safeText = value => (typeof value === 'string' && types.containsSecret(value) ? SECRET_NOTE : value)
  const safeTrace = trace => (Array.isArray(trace) ? trace.slice(0, TRACE_STEPS).map(step => (types.containsSecret(JSON.stringify(step)) ? { ...(step.tool ? { tool: step.tool } : {}), say: SECRET_NOTE } : step)) : null)

  const runPatch = (reply, durationMs, extra, call) => ({
    status: 'done', finished_at: nowIso(), duration_ms: durationMs,
    model: reply?.model ?? null, tool_calls: reply?.toolCalls ?? null,
    trace: safeTrace(reply?.trace),
    engine: reply?.engine ?? null, effort: call?.effort ?? null, usage: reply?.usage ?? null, fallback_from: call?.fallbackFrom ?? null,
    ...extra,
  })

  // ------------------------------------------------------------ الوكلاء الموجودون

  /** تعريف الوكيل: الثمانية من الكود، والمضاف من اللوحة من مهمته وتعليماته. */
  const specOf = agent => lib.specs[agent.key] ?? (agent.custom ? lib.custom.customAgentSpec(agent) : null)
  /** المتخصصون الفاعلون الآن: مفتاح ← اسم. */
  const rosterOf = agents => Object.fromEntries(agents.filter(agent => agent.role === 'specialist' && agent.enabled && specOf(agent) && !specOf(agent).trial).map(agent => [agent.key, agent.name]))
  const namesOf = agents => Object.fromEntries(agents.map(agent => [agent.key, agent.name]))
  const modelOf = agent => ({
    model: agent.model || (agent.role === 'manager' ? types.DEFAULT_MANAGER_MODEL : types.DEFAULT_SPECIALIST_MODEL),
    effort: agent.effort ?? null,
    fallbackModel: agent.fallback_model ?? null,
  })

  // ------------------------------------------------------------ ذاكرة ومادة المتخصص

  async function loadMemory(key) {
    const rows = await store.memory(key) // الأحدث أولًا
    const out = []
    for (const kind of Object.keys(MEMORY_LIMITS)) out.push(...rows.filter(row => row.kind === kind).slice(0, MEMORY_LIMITS[kind]).reverse())
    return out
  }

  const toHistory = row => ({
    id: row.id, topic: row.fingerprint, type: row.type, severity: row.severity, title: row.title, status: row.status,
    first_seen: row.first_seen, last_seen: row.last_seen, occurrences: row.occurrences,
    manager_note: row.manager_note ?? null, owner_feedback: row.owner_feedback ?? null, owner_note: row.owner_note ?? null,
  })

  function groupMetrics(rows, key) {
    const out = {}
    for (const row of rows) {
      if (row.agent_key !== key) continue
      const day = dayOf(row.metric_date)
      ;(out[day] ??= {})[row.metric_key] = Number(row.value)
    }
    return out
  }

  async function specialistContext(agent, runDate) {
    const spec = specOf(agent)
    if (!spec) throw new Error(`لا تعريف للوكيل ${agent.key}`)
    const day = types.addDays(runDate, -1)
    const [facts, memory, instructions, findings, metricRows, agents] = await Promise.all([
      lib.facts.collectAgentFacts(db, spec, day),
      loadMemory(agent.key),
      store.instructions(agent.key),
      store.findings({ since: types.addDays(runDate, -HISTORY_DAYS) }),
      store.metrics(types.addDays(day, -7), types.addDays(day, -1)),
      store.agents(),
    ])
    const mine = findings.filter(row => row.agent_key === agent.key)
    return { spec, day, facts, memory, instructions, mine, metricsHistory: groupMetrics(metricRows, agent.key), roster: rosterOf(agents) }
  }

  async function persistFinding(agentKey, finding, runDate, runId) {
    const existing = await store.findFinding(agentKey, finding.topic)
    const base = {
      type: finding.type, severity: finding.severity, title: finding.title, detail: finding.detail, suggestion: finding.suggestion,
      evidence: finding.evidence, responsible: finding.responsible, responsible_name: finding.responsible_name, confidence: finding.confidence,
      last_seen: runDate, last_run_id: runId,
    }
    if (!existing) {
      const id = await store.insertFinding({ agent_key: agentKey, fingerprint: finding.topic, ...base, status: 'new', first_seen: runDate, occurrences: 1 })
      return { id, topic: finding.topic, fresh: true }
    }
    // ملاحظة مؤكدة تبقى مؤكدة؛ المرفوضة أو المغلقة التي عاد الوكيل ورفعها ترجع «جديدة» ليقرر المدير من جديد.
    const status = existing.status === 'confirmed' ? 'confirmed' : 'new'
    const occurrences = existing.last_seen === runDate ? existing.occurrences : existing.occurrences + 1
    await store.updateFinding(existing.id, { ...base, status, occurrences, resolved_at: null, resolved_note: null, merged_into: null })
    return { id: existing.id, topic: finding.topic, fresh: false }
  }

  /** يحفظ ما كتبه وكيل متخصص: الملاحظات، ما أغلقه، ودروسه. */
  async function persistSpecialistOps(agent, ops, mine, runDate, runId, memory) {
    const saved = []
    for (const op of ops.filter(item => item.op === 'finding')) saved.push(await persistFinding(agent.key, op, runDate, runId))
    const closed = []
    for (const op of ops.filter(item => item.op === 'close')) {
      const row = mine.find(item => item.fingerprint === op.topic && isOpen(item))
      if (!row) continue
      await store.updateFinding(row.id, { status: 'resolved', resolved_at: nowIso(), resolved_note: op.reason })
      closed.push({ topic: op.topic, title: row.title, reason: op.reason })
    }
    const lessons = []
    for (const op of ops.filter(item => item.op === 'lesson')) {
      if (memory.some(item => item.content === op.text)) continue
      await store.insertMemory({ agent_key: agent.key, kind: 'lesson', content: op.text, source: `run:${runDate}` })
      lessons.push(op.text)
    }
    const notes = await persistOwnerNotes(agent.key, ops, memory, runDate)
    return { saved, closed, lessons, notes }
  }

  /** ما طلب المالك في المحادثة أن يتذكره الوكيل ⇒ ذاكرته (kind owner، ملزمة). */
  async function persistOwnerNotes(key, ops, memory, runDate) {
    const notes = []
    for (const op of ops.filter(item => item.op === 'owner_note')) {
      if (memory.some(item => item.content === op.text) || notes.includes(op.text)) continue
      await store.insertMemory({ agent_key: key, kind: 'owner', content: op.text, source: `chat:${runDate}` })
      notes.push(op.text)
    }
    return notes
  }

  // ------------------------------------------------------------ التشغيل اليومي لوكيل متخصص

  async function specialistDaily(agent, runDate, runId) {
    const context = await specialistContext(agent, runDate)
    const { spec, day, facts, memory, instructions, mine, metricsHistory, roster } = context
    const system = prompts.specialistSystem(spec, { maxFindings: agent.max_findings, roster })
    const material = prompts.specialistMaterial({
      today: runDate, facts, metricsHistory, memory, instructions, findings: mine.map(toHistory), messages: [],
      firstRun: !mine.length && !Object.keys(metricsHistory).length,
    })
    const call = await callAgent({
      key: agent.key, mode: 'daily', system, material, ...modelOf(agent), timeoutMs: spec.timeoutMs ?? SPECIALIST_TIMEOUT_MS, maxTurns: spec.maxTurns ?? 45,
      context: { maxFindings: agent.max_findings, openTopics: mine.filter(isOpen).map(row => row.fingerprint), agents: Object.keys(roster), whatsappCheck: !spec.noWhatsappCheck },
      done: op => op.op === 'finish',
    })
    const { reply, ops, note, durationMs } = call
    const finish = ops.find(op => op.op === 'finish')
    if (!finish && !ops.some(op => op.op === 'finding') && !reply?.text) throw new Error('الوكيل لم يكتب شيئًا')
    if (Object.keys(facts.metrics).length) await store.saveMetrics(agent.key, day, facts.metrics)
    const { saved, closed, lessons } = await persistSpecialistOps(agent, ops, mine, runDate, runId, memory)
    // ما زال قائمًا كما هو: يبقى مفتوحًا (آخر ظهور اليوم) بلا «تكررت» ولا يعود لتقرير المالك.
    const unchanged = []
    for (const topic of finish?.unchanged ?? []) {
      const row = mine.find(item => item.fingerprint === topic && isOpen(item))
      if (!row || saved.some(item => item.topic === topic)) continue
      await store.updateFinding(row.id, { last_seen: runDate })
      unchanged.push({ topic, title: row.title })
    }
    const summary = safeText(finish?.summary ?? (reply?.text ? reply.text.slice(0, 1200) : null))
    const output = { day, data_gaps: finish?.data_gaps ?? [], closed, lessons, findings: saved, unchanged, ...(finish ? {} : { note: 'لم يستدعِ الوكيل finish_report؛ الملخص من رده النصي' }), ...(note ? { warning: note } : {}) }
    await store.updateRun(runId, runPatch(reply, durationMs, {
      facts, summary, health: finish?.health ?? 'watch', output, error: null, prompt_version: `${prompts.PROMPTS_VERSION}/${spec.version}`,
    }, call))
    log('agents:', agent.key, 'done', `${Math.round(durationMs / 1000)}s`, `${saved.length} finding(s)`, `${closed.length} closed`, `${unchanged.length} unchanged`, `${lessons.length} lesson(s)`, reply?.model ?? '', call.fallbackFrom ? `(fallback from ${call.fallbackFrom})` : '')
    return { facts, ops, summary, health: finish?.health ?? 'watch', saved, closed, lessons, reply, durationMs, material, system }
  }

  /** الوكيل يجيب عن سؤال (من المدير، أو من المالك عبر اللوحة). */
  async function specialistAnswer(agent, runDate, runId, question, findingId) {
    const { spec, day, facts, memory, mine, metricsHistory, roster } = await specialistContext(agent, runDate)
    const about = findingId ? mine.find(row => row.id === findingId) : null
    const system = prompts.followupSystem(spec, roster)
    const material = prompts.followupMaterial({ today: runDate, day, question, finding: about ? toHistory(about) : null, facts, metricsHistory })
    const call = await callAgent({
      key: agent.key, mode: 'followup', system, material, ...modelOf(agent), timeoutMs: SPECIALIST_TIMEOUT_MS, maxTurns: 30,
      context: { maxFindings: 2, openTopics: mine.filter(isOpen).map(row => row.fingerprint), agents: Object.keys(roster), whatsappCheck: !spec.noWhatsappCheck },
    })
    const { reply, ops, durationMs } = call
    const answer = safeText((reply?.text ?? '').trim())
    if (!answer) throw new Error('الوكيل لم يُجب')
    const { saved, closed, lessons } = await persistSpecialistOps(agent, ops, mine, runDate, runId, memory)
    await store.updateRun(runId, runPatch(reply, durationMs, { answer, output: { day, closed, lessons, findings: saved }, error: null, prompt_version: `${prompts.PROMPTS_VERSION}/${spec.version}` }, call))
    log('agents:', agent.key, 'answered', `${Math.round(durationMs / 1000)}s`)
    return { answer, reply, ops }
  }

  // ------------------------------------------------------------ المدير

  /** آخر تشغيل يومي (أو يدوي بلا سؤال) لوكيل في هذا التاريخ؛ الناجح أولًا. */
  const reportRunOf = (runs, key) => {
    const mine = runs.filter(run => run.agent_key === key && (run.kind === 'daily' || (run.kind === 'task' && !run.request)))
    return [...mine].reverse().find(run => run.status === 'done') ?? mine[mine.length - 1] ?? null
  }

  async function managerInput(runDate, round, answers) {
    const [agents, runs, findings, memory, instructions, settings] = await Promise.all([
      store.agents(), store.runs(runDate), store.findings({ since: types.addDays(runDate, -HISTORY_DAYS) }), loadMemory('manager'), store.instructions('manager'), store.settings(),
    ])
    const specialists = agents.filter(agent => agent.role === 'specialist' && specOf(agent) && !specOf(agent).trial) // وكيل تحت المقارنة لا يدخل مادة المدير
    const resting = new Set()
    for (const agent of specialists) if (!reportRunOf(runs, agent.key) && await restingToday(agent, runDate)) resting.add(agent.key)
    const names = namesOf(agents)
    const refs = {}
    const refById = new Map()
    const ref = finding => {
      if (!refById.has(finding.id)) {
        const name = `F${refById.size + 1}`
        refById.set(finding.id, name)
        refs[name] = { uuid: finding.id, agent: finding.agent_key, status: finding.status, shadow: Boolean(specialists.find(agent => agent.key === finding.agent_key)?.shadow) }
      }
      return refById.get(finding.id)
    }
    const today = new Set()
    const blocks = specialists.map(agent => {
      const run = reportRunOf(runs, agent.key)
      const status = !agent.enabled ? 'disabled' : !run ? (resting.has(agent.key) ? 'resting' : 'missing') : run.status === 'done' ? 'done' : 'failed'
      const mine = findings.filter(row => row.agent_key === agent.key)
      const quiet = new Set((run?.output?.unchanged ?? []).map(item => item.topic))
      const todays = status === 'done' ? mine.filter(row => !quiet.has(row.fingerprint) && (row.last_run_id === run.id || (dayOf(row.last_seen) === runDate && isOpen(row)))) : []
      for (const row of todays) today.add(row.id)
      return {
        key: agent.key, name: agent.name, status, shadow: Boolean(agent.shadow), health: run?.health ?? null, summary: run?.summary ?? null,
        dataGaps: run?.output?.data_gaps ?? [], error: run?.error ?? null,
        metrics: run?.facts?.metrics ?? {}, metricLabels: specOf(agent).metricLabels,
        findings: todays.map(row => ({
          ...toHistory(row), id: ref(row), detail: row.detail, suggestion: row.suggestion ?? null, evidence: row.evidence,
          responsible: row.responsible ? types.RESPONSIBLE_AR[row.responsible] ?? row.responsible : null, responsible_name: row.responsible_name ?? null,
          confidence: types.CONFIDENCE_AR[row.confidence] ?? row.confidence, fresh: row.status === 'new',
        })),
        closedToday: run?.output?.closed ?? [], unchangedToday: run?.output?.unchanged ?? [], lessonsToday: run?.output?.lessons ?? [],
        feedback: { useful: mine.filter(row => row.owner_feedback === 'useful').length, notUseful: mine.filter(row => row.owner_feedback === 'not_useful').length },
      }
    })
    const backlog = findings.filter(row => row.status === 'confirmed' && !today.has(row.id)).slice(0, BACKLOG_LIMIT)
      .map(row => ({ ...toHistory(row), id: ref(row), agent: row.agent_key }))
    const alertsToday = (await store.alerts(runDate, types.addDays(runDate, 1))).length
    return {
      settings, refs, alertsToday, roster: rosterOf(agents),
      askable: blocks.filter(block => block.status === 'done').map(block => block.key),
      material: prompts.managerMaterial({
        today: runDate, day: types.addDays(runDate, -1), round, agents: blocks, memory, instructions, backlog, answers: answers ?? [], alertsToday, names,
        recentOwnerNotes: findings.filter(row => row.owner_note).slice(-10).map(row => `[${names[row.agent_key] ?? row.agent_key}] ${row.title}: ${row.owner_note}`),
      }),
      memory,
    }
  }

  const DECISION = { confirm: ['confirmed', 'تأكيد'], reject: ['rejected', 'رفض'], merge: ['merged', 'دمج'] }

  async function persistManagerOps(ops, refs, runDate, runId, { settings, memory, model, reportKind }) {
    const uuid = name => refs[name]?.uuid ?? null
    for (const op of ops.filter(item => item.op === 'decide')) {
      const target = refs[op.id]
      if (!target) continue
      const [status, label] = DECISION[op.decision]
      await store.updateFinding(target.uuid, { status, manager_note: op.note, ...(op.severity ? { severity: op.severity } : {}), merged_into: op.decision === 'merge' ? uuid(op.merge_into) : null })
      await store.insertMessage({ run_date: runDate, from_key: 'manager', to_key: target.agent, kind: 'decision', body: `${label}: ${op.note}`, finding_id: target.uuid })
    }
    for (const op of ops.filter(item => item.op === 'directive')) {
      await store.insertMemory({ agent_key: op.agent, kind: 'directive', content: op.text, source: `manager:${runDate}` })
      await store.insertMessage({ run_date: runDate, from_key: 'manager', to_key: op.agent, kind: 'directive', body: op.text, finding_id: null })
    }
    for (const op of ops.filter(item => item.op === 'lesson')) {
      if (!memory.some(item => item.content === op.text)) await store.insertMemory({ agent_key: 'manager', kind: 'lesson', content: op.text, source: `run:${runDate}` })
    }
    await persistOwnerNotes('manager', ops, memory, runDate)
    const alerts = []
    for (const op of ops.filter(item => item.op === 'alert')) {
      const ids = op.finding_ids.map(uuid).filter(Boolean)
      const id = await store.insertAlert({ source_agent: 'manager', finding_id: ids[0] ?? null, title: op.title, body: op.body, evidence: { finding_ids: ids }, status: 'recorded' })
      alerts.push({ id, title: op.title, body: op.body })
      if (settings.alerts_live) {
        const sent = await notifyOwners({ title: `تحذير: ${op.title}`, body: op.body.slice(0, 220), tag: `agent-alert-${id}`, urgency: 'high' })
        const rung = await ringOwners({ title: `تحذير من الوكلاء: ${op.title}`, body: op.body })
        if (sent + rung > 0) await store.updateAlert(id, { status: 'sent', sent_at: nowIso() })
        log('agents: alert', op.title, `pushed to ${sent} device(s), rung for ${rung} owner(s)`)
      }
    }
    const report = ops.find(item => item.op === 'report')
    let reportId = null
    if (report) {
      reportId = await store.saveReport({
        kind: reportKind, report_date: runDate, title: report.title, body: report.body, model: model ?? null, run_id: runId,
        highlights: report.highlights.map(item => ({ text: item.text, severity: item.severity, finding_ids: item.finding_ids.map(uuid).filter(Boolean) })),
      })
    }
    return { report, reportId, alerts, questions: ops.filter(item => item.op === 'ask') }
  }

  async function managerRound(manager, runDate, runId, round, answers) {
    const input = await managerInput(runDate, round, answers)
    const system = prompts.managerSystem({ maxAlerts: input.settings.max_alerts_per_day, alertsLive: input.settings.alerts_live, canAsk: round === 1, roster: input.roster })
    const call = await callAgent({
      key: 'manager', mode: round === 1 ? 'manager' : 'manager2', system, material: input.material, ...modelOf(manager), timeoutMs: MANAGER_TIMEOUT_MS, maxTurns: 70,
      context: { findings: input.refs, askable: input.askable, agents: Object.keys(input.roster), alertsLeft: Math.max(0, input.settings.max_alerts_per_day - input.alertsToday) },
      done: op => op.op === 'report',
    })
    const { reply, ops, durationMs } = call
    const saved = await persistManagerOps(ops, input.refs, runDate, runId, { settings: input.settings, memory: input.memory, model: reply?.model, reportKind: 'manager_daily' })
    log('agents: manager round', round, `${Math.round(durationMs / 1000)}s`, `${ops.filter(op => op.op === 'decide').length} decision(s)`, `${saved.questions.length} question(s)`, saved.report ? 'report written' : 'no report yet')
    return { ...saved, ops, reply, durationMs, refs: input.refs, material: input.material, system, call }
  }

  /** جولة المدير الكاملة: قرارات ← أسئلة لوكلائه وأجوبتهم ← التقرير. */
  async function managerCycle(runDate, runId) {
    const agents = await store.agents()
    const manager = agents.find(agent => agent.key === 'manager')
    if (!manager?.enabled) throw new Error('المدير موقوف من اللوحة')
    const started = Date.now()
    let round = await managerRound(manager, runDate, runId, 1, [])
    const rounds = [round]
    if (!round.report) {
      const answers = []
      for (const question of round.questions) {
        const agent = agents.find(item => item.key === question.agent)
        if (!agent?.enabled) continue
        const findingId = question.finding_id ? round.refs[question.finding_id]?.uuid ?? null : null
        await store.insertMessage({ run_date: runDate, from_key: 'manager', to_key: agent.key, kind: 'question', body: question.question, finding_id: findingId })
        const followId = await store.insertRun({ agent_key: agent.key, kind: 'followup', run_date: runDate, status: 'processing', request: question.question, started_at: nowIso(), bridge_host: host })
        let answer
        try {
          answer = (await specialistAnswer(agent, runDate, followId, question.question, findingId)).answer
        } catch (error) {
          answer = `(تعذّر على الوكيل الإجابة: ${errorText(error, 160)})`
          await store.updateRun(followId, { status: 'failed', error: errorText(error), finished_at: nowIso() })
        }
        await store.insertMessage({ run_date: runDate, from_key: agent.key, to_key: 'manager', kind: 'answer', body: answer, finding_id: findingId })
        answers.push({ agent: agent.key, question: question.question, answer })
      }
      round = await managerRound(manager, runDate, runId, 2, answers)
      rounds.push(round)
    }
    if (!round.report) throw new Error('المدير لم يكتب التقرير')
    await store.updateRun(runId, runPatch(round.reply, Date.now() - started, {
      summary: round.report.title, error: null, prompt_version: prompts.PROMPTS_VERSION,
      output: { rounds: rounds.length, decisions: rounds.flatMap(item => item.ops.filter(op => op.op === 'decide')).length, questions: rounds[0].questions.length, alerts: rounds.flatMap(item => item.alerts).length },
      tool_calls: rounds.reduce((sum, item) => sum + (item.reply?.toolCalls ?? 0), 0),
      usage: addUsage(...rounds.map(item => item.reply?.usage)),
      fallback_from: rounds.map(item => item.call?.fallbackFrom).find(Boolean) ?? null,
    }, round.call))
    const settings = await store.settings()
    if (settings.digest_push && round.reportId) {
      const sent = await notifyOwners({ title: 'تقرير الوكلاء اليوم', body: round.report.title, tag: 'agents-daily' })
      const rung = await ringOwners(digestReminder('تقرير الوكلاء', round.report))
      if (sent + rung > 0) await store.updateReport(round.reportId, { notified_at: nowIso() })
      log('agents: daily report', `pushed to ${sent} device(s), rung for ${rung} owner(s)`)
    }
    return { rounds, report: round.report }
  }

  // ------------------------------------------------------------ التقرير الأسبوعي

  async function weeklyRun(runDate, runId) {
    const agents = await store.agents()
    const manager = agents.find(agent => agent.key === 'manager')
    const from = types.addDays(runDate, -6) // أسبوع تشغيلات: 7 تقارير تنتهي اليوم
    const dayFrom = types.addDays(from, -1) // الأيام المراجَعة = يوم قبل كل تشغيل
    const dayTo = types.addDays(runDate, -1)
    const specialists = agents.filter(agent => agent.role === 'specialist' && specOf(agent) && !specOf(agent).trial) // وكيل تحت المقارنة لا يدخل مادة المدير
    const names = namesOf(agents)
    const [metricRows, findings, dailyReports, alerts, memory, instructions] = await Promise.all([
      store.metrics(types.addDays(dayFrom, -7), dayTo),
      store.findings({ since: types.addDays(runDate, -45) }),
      store.reports('manager_daily', from, runDate),
      store.alerts(from, types.addDays(runDate, 1)),
      loadMemory('manager'),
      store.instructions('manager'),
    ])
    const metrics = specialists.map(agent => {
      const key = agent.key
      const days = groupMetrics(metricRows, key)
      const thisDays = Object.keys(days).filter(day => day >= dayFrom).sort()
      const lastDays = Object.keys(days).filter(day => day < dayFrom).sort()
      const labels = specOf(agent).metricLabels
      const value = (list, metric, snapshot) => {
        const values = list.map(day => days[day][metric]).filter(item => typeof item === 'number')
        if (!values.length) return null
        return snapshot ? values[values.length - 1] : Math.round(values.reduce((sum, item) => sum + item, 0) * 100) / 100
      }
      return {
        key,
        rows: Object.entries(labels).map(([metric, label]) => {
          const snapshot = prompts.isSnapshotMetric(metric, label)
          return { label, metric, thisWeek: value(thisDays, metric, snapshot), lastWeek: value(lastDays, metric, snapshot), daysThis: thisDays.length, daysLast: lastDays.length, kind: snapshot ? 'snapshot' : 'sum' }
        }).filter(row => row.thisWeek !== null || row.lastWeek !== null),
      }
    }).filter(agent => agent.rows.length)
    const line = row => ({ ...toHistory(row), agent: row.agent_key })
    const count = (rows, pick) => rows.reduce((out, row) => { const key = row.agent_key; (out[key] ??= pick.init()); pick.add(out[key], row); return out }, {})
    const week = findings.filter(row => row.last_seen >= from)
    const material = prompts.weeklyMaterial({
      today: runDate, from: dayFrom, to: dayTo, metrics, dailyReports: dailyReports.map(row => ({ date: row.report_date, title: row.title, highlights: (row.highlights ?? []).map(item => item.text) })),
      opened: findings.filter(row => row.first_seen >= from && row.status !== 'rejected' && row.status !== 'merged').map(line),
      resolved: findings.filter(row => row.status === 'resolved' && dayOf(row.resolved_at) >= from).map(line),
      stillOpen: findings.filter(row => row.status === 'confirmed' && row.first_seen < from).slice(0, 40).map(line),
      rejectedCounts: Object.fromEntries(Object.entries(count(week.filter(row => row.status === 'rejected'), { init: () => ({ n: 0 }), add: item => { item.n++ } })).map(([key, item]) => [key, item.n])),
      feedback: count(week.filter(row => row.owner_feedback), { init: () => ({ useful: 0, notUseful: 0 }), add: (item, row) => { if (row.owner_feedback === 'useful') item.useful++; else item.notUseful++ } }),
      alerts, memory, instructions, names,
    })
    const call = await callAgent({
      key: 'manager', mode: 'weekly', system: prompts.weeklySystem(), material, ...modelOf(manager), timeoutMs: MANAGER_TIMEOUT_MS, maxTurns: 50,
      context: { findings: {}, agents: Object.keys(rosterOf(agents)) }, done: op => op.op === 'report',
    })
    const { reply, ops, durationMs } = call
    const settings = await store.settings()
    const saved = await persistManagerOps(ops, {}, runDate, runId, { settings, memory, model: reply?.model, reportKind: 'manager_weekly' })
    if (!saved.report) throw new Error('المدير لم يكتب التقرير الأسبوعي')
    await store.updateRun(runId, runPatch(reply, durationMs, { summary: saved.report.title, error: null, prompt_version: prompts.PROMPTS_VERSION }, call))
    if (settings.digest_push) {
      const sent = await notifyOwners({ title: 'التقرير الأسبوعي للوكلاء', body: saved.report.title, tag: 'agents-weekly' })
      const rung = await ringOwners(digestReminder('التقرير الأسبوعي للوكلاء', saved.report))
      if (sent + rung > 0) await store.updateReport(saved.reportId, { notified_at: nowIso() })
    }
    log('agents: weekly report written', `${Math.round(durationMs / 1000)}s`)
    return { report: saved.report, reply, material }
  }

  // ------------------------------------------------------------ محادثة المالك مع وكيل (من اللوحة)

  async function agentChat(agent, runDate, runId, message) {
    const [history, memory, instructions, findings, agents] = await Promise.all([
      store.chats(agent.key, CHAT_HISTORY), loadMemory(agent.key), store.instructions(agent.key),
      store.findings({ since: types.addDays(runDate, -HISTORY_DAYS) }), store.agents(),
    ])
    const roster = rosterOf(agents)
    const turns = [...history].reverse().flatMap(row => [
      { role: 'owner', text: String(row.request ?? ''), at: String(row.created_at ?? '') },
      { role: 'agent', text: String(row.answer ?? '').slice(0, 2500), at: String(row.finished_at ?? row.created_at ?? '') },
    ])
    const manager = agent.role === 'manager'
    let system
    let facts = null
    let metricsHistory = {}
    let mine = findings.filter(row => row.agent_key === agent.key)
    let lastReport = null
    if (manager) {
      system = prompts.managerChatSystem(roster)
      mine = findings.filter(row => row.status === 'confirmed').slice(-20)
      const report = await store.latestReport('manager_daily')
      lastReport = report ? `${report.report_date}: ${report.title}\n${String(report.body ?? '').slice(0, 4000)}` : null
    } else {
      const spec = specOf(agent)
      if (!spec) throw new Error(`لا تعريف للوكيل ${agent.key}`)
      system = prompts.chatSystem(spec, roster)
      if (!agent.custom) {
        const context = await specialistContext(agent, runDate)
        facts = context.facts
        metricsHistory = context.metricsHistory
      }
    }
    const material = prompts.chatMaterial({
      today: runDate, history: turns, message, memory, instructions, openFindings: mine.filter(isOpen).map(toHistory), lastReport, facts, metricsHistory,
    })
    const call = await callAgent({
      key: agent.key, mode: manager ? 'manager_chat' : 'chat', system, material, ...modelOf(agent), timeoutMs: CHAT_TIMEOUT_MS, maxTurns: 30,
      context: { maxFindings: 3, openTopics: mine.filter(isOpen).map(row => row.fingerprint), agents: Object.keys(roster) },
    })
    const { reply, ops, durationMs } = call
    const answer = safeText((reply?.text ?? '').trim())
    if (!answer) throw new Error('الوكيل لم يرد')
    let output
    if (manager) {
      await persistManagerOps(ops.filter(op => op.op !== 'report'), {}, runDate, runId, { settings: await store.settings(), memory, model: reply?.model, reportKind: 'manager_daily' })
      output = { directives: ops.filter(op => op.op === 'directive').map(op => ({ agent: op.agent, text: op.text })), notes: ops.filter(op => op.op === 'owner_note').map(op => op.text) }
    } else {
      const { saved, closed, lessons, notes } = await persistSpecialistOps(agent, ops, mine, runDate, runId, memory)
      output = { findings: saved, closed, lessons, notes }
    }
    await store.updateRun(runId, runPatch(reply, durationMs, { answer, output, error: null, prompt_version: prompts.PROMPTS_VERSION }, call))
    log('agents: chat', agent.key, `${Math.round(durationMs / 1000)}s`, reply?.model ?? '', call.fallbackFrom ? `(fallback from ${call.fallbackFrom})` : '')
    return { answer, reply, ops, output, material, system }
  }

  // ------------------------------------------------------------ إشعار جوال المالك

  const pushReady = (() => {
    const publicKey = (env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? '').trim()
    const privateKey = (env.VAPID_PRIVATE_KEY ?? '').trim()
    const subject = (env.VAPID_SUBJECT ?? '').trim()
    if (!webpush || !publicKey || !privateKey || !subject) return false
    try { webpush.setVapidDetails(subject, publicKey, privateKey); return true } catch { return false }
  })()

  /** للمدير الأكبر فقط (حسابات admin النشطة) على أجهزته المشتركة في الإشعارات. */
  async function notifyOwners({ title, body, tag, urgency = 'normal' }) {
    if (!pushReady || store.kind !== 'db') return 0
    const { data: subscriptions } = await db.from('staff_push_subscriptions').select('id, user_id, endpoint, p256dh, auth')
    if (!subscriptions?.length) return 0
    const { data: users } = await db.from('users').select('id').in('id', [...new Set(subscriptions.map(sub => sub.user_id))]).eq('role', 'admin').eq('is_active', true)
    const owners = new Set((users ?? []).map(user => user.id))
    const payload = JSON.stringify({ title, body, url: types.AGENTS_PATH, tag })
    let sent = 0
    await Promise.all(subscriptions.map(async sub => {
      if (!owners.has(sub.user_id)) return
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, { TTL: 12 * 3600, urgency, timeout: 8000 })
        sent++
      } catch (error) {
        if (error?.statusCode === 404 || error?.statusCode === 410) await db.from('staff_push_subscriptions').delete().eq('id', sub.id)
        else log('agents: push failed', error?.statusCode ?? '', errorText(error, 200))
      }
    }))
    return sent
  }

  /**
   * المالك يقرأ على الفقاعة لا على المتصفح: تذكير يرن على جواله (assistant_reminders، نفس «ذكّرني…»).
   * لمن: حسابات المدير الأكبر التي تستعمل لوحة الوكلاء (من طلب تشغيلًا أو محادثة، ومن غيّر الإعدادات)؛ وإن لم يوجد أحد فكل المدراء.
   */
  async function ownerIds() {
    const [{ data: runs }, settings, { data: users }] = await Promise.all([
      db.from('agent_runs').select('requested_by').not('requested_by', 'is', null).order('created_at', { ascending: false }).limit(300),
      store.settings(),
      db.from('users').select('id').eq('role', 'admin').eq('is_active', true),
    ])
    const admins = (users ?? []).map(user => user.id)
    const users2 = new Set([...(runs ?? []).map(row => row.requested_by), settings?.updated_by].filter(id => id && admins.includes(id)))
    return users2.size ? [...users2] : admins
  }

  /** الآن بين 9 الصبح و10 الليل؛ وإلا 9:30 الصبح التالية (لا رنين بالليل). */
  function ringTime() {
    const { date, hour } = types.riyadhToday()
    if (hour >= RING_FROM_HOUR && hour < RING_TO_HOUR) return nowIso()
    const day = hour >= RING_TO_HOUR ? types.addDays(date, 1) : date
    return new Date(`${day}T09:30:00+03:00`).toISOString()
  }

  async function ringOwners({ title, body }) {
    if (store.kind !== 'db') return 0
    try {
      const ids = await ownerIds()
      if (!ids.length) return 0
      const due = ringTime()
      const rows = ids.map(user_id => ({ kind: 'reminder', user_id, title: String(title).slice(0, 200), body: String(body ?? '').slice(0, 1000) || null, due_at: due }))
      const { error } = await db.from('assistant_reminders').insert(rows)
      if (error) throw new Error(error.message)
      return rows.length
    } catch (error) {
      log('agents: ring failed', errorText(error, 200))
      return 0
    }
  }

  /** نص التذكير: عنوان التقرير وبنوده مختصرة، وأين التفصيل والتقييم. */
  function digestReminder(label, report) {
    const lines = (report.highlights ?? []).map(item => `• ${String(item.text ?? '').replace(/\s+/g, ' ').trim()}`)
    const tail = '\nالتفصيل وتقييم كل بند (مفيد / غير مفيد) في لوحة الوكلاء.'
    let body = ''
    for (const line of lines) {
      if ((body + line + '\n').length + tail.length > 1000) break
      body += `${line}\n`
    }
    return { title: `${label}: ${report.title}`, body: `${body.trim()}${tail}` }
  }

  // ------------------------------------------------------------ الدورة والجدولة

  /** وكيل يعمل كل كذا يوم (spec.everyDays) وآخر تشغيل ناجح له أحدث من ذلك: يرتاح اليوم. */
  async function restingToday(agent, runDate) {
    const every = Math.max(1, Math.floor(Number(specOf(agent)?.everyDays) || 1))
    if (every === 1) return false
    const last = await store.lastDone(agent.key, 'daily')
    return Boolean(last) && last < runDate && last > types.addDays(runDate, -every)
  }

  /** ملاحظات مفتوحة لم يرفعها وكيلها ولم يقل إنها ما زالت قائمة منذ أسبوع: تُغلق وحدها. */
  async function expireStale(runDate) {
    const cutoff = types.addDays(runDate, -STALE_DAYS)
    const rows = (await store.findings({ since: cutoff })).filter(row => isOpen(row) && dayOf(row.last_seen) < cutoff)
    for (const row of rows) {
      await store.updateFinding(row.id, { status: 'resolved', resolved_at: nowIso(), resolved_note: `أُغلقت وحدها: لم يذكرها وكيلها منذ ${dayOf(row.last_seen)}` })
    }
    if (rows.length) log('agents:', `${rows.length} stale finding(s) closed`)
  }

  /** محادثات المالك المنتظرة تُجاب بين وكيل والذي بعده، فلا تنتظر الدورة كلها (~25 دقيقة). */
  async function drainChats() {
    for (let index = 0; index < MAX_CHATS_BETWEEN_AGENTS; index++) {
      const row = await store.claimQueued(host, 'chat')
      if (!row) return
      await runQueued(row)
    }
  }
  const drainChatsSafe = () => drainChats().catch(error => log('agents: chat between agents failed', errorText(error)))

  /** صف تشغيل لهذا الوكيل والتاريخ: يُعاد استعمال الموجود إن لم ينجح، وnull إن كان ناجحًا (لا يُعاد). */
  async function claimRun(agentKey, kind, runDate) {
    const existing = (await store.runs(runDate)).find(run => run.agent_key === agentKey && run.kind === kind)
    if (existing?.status === 'done') return null
    const claim = { status: 'processing', started_at: nowIso(), bridge_host: host, error: null }
    if (existing) { await store.updateRun(existing.id, claim); return existing.id }
    return store.insertRun({ agent_key: agentKey, kind, run_date: runDate, ...claim })
  }

  async function withRetry(label, runId, work) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await work()
      } catch (error) {
        log('agents:', label, `failed (attempt ${attempt})`, errorText(error))
        if (attempt >= 2) {
          await store.updateRun(runId, { status: 'failed', error: errorText(error), finished_at: nowIso() }).catch(() => {})
          return null
        }
        await new Promise(resolve => setTimeout(resolve, RETRY_WAIT_MS))
      }
    }
  }

  /** الدورة اليومية كاملة. الوكلاء الذين نجحوا اليوم لا يُعادون (استكمال بعد انقطاع). */
  async function dailyCycle(runDate) {
    const agents = await store.agents()
    log('agents: daily cycle', runDate)
    await expireStale(runDate).catch(error => log('agents: stale check failed', errorText(error)))
    for (const agent of agents.filter(item => item.role === 'specialist' && item.enabled)) {
      if (!specOf(agent)) continue
      await drainChatsSafe()
      if (await restingToday(agent, runDate)) { log('agents:', agent.key, 'resting today (runs every few days)'); continue }
      const runId = await claimRun(agent.key, 'daily', runDate)
      if (!runId) continue
      await withRetry(agent.key, runId, () => specialistDaily(agent, runDate, runId))
    }
    await drainChatsSafe()
    const managerId = await claimRun('manager', 'daily', runDate)
    if (!managerId) return null
    return withRetry('manager', managerId, () => managerCycle(runDate, managerId))
  }

  async function weeklyCycle(runDate) {
    const runId = await claimRun('manager', 'weekly', runDate)
    if (!runId) return null
    return withRetry('weekly', runId, () => weeklyRun(runDate, runId))
  }

  /** طلب من اللوحة (صف queued): تشغيل وكيل الآن، سؤال لوكيل، الدورة كلها، أو التقرير الأسبوعي. */
  async function runQueued(row) {
    const agents = await store.agents()
    const agent = agents.find(item => item.key === row.agent_key)
    const runDate = dayOf(row.run_date)
    const fail = async message => store.updateRun(row.id, { status: 'failed', error: message, finished_at: nowIso() })
    if (!agent) return fail('وكيل غير معروف')
    if (row.kind === 'chat') {
      // المحادثة لا تُعاد تلقائيًا: المالك ينتظرها، والخطأ يظهر له ليعيد الإرسال.
      try { await agentChat(agent, runDate, row.id, String(row.request ?? '')) } catch (error) {
        log('agents: chat failed', row.agent_key, errorText(error))
        await fail(errorText(error))
      }
      return
    }
    await withRetry(`queued ${row.agent_key}/${row.kind}`, row.id, async () => {
      if (row.kind === 'weekly' || (agent.role === 'manager' && row.request === 'weekly')) return weeklyRun(runDate, row.id)
      if (agent.role === 'manager') {
        if (row.request === 'cycle') {
          await expireStale(runDate).catch(error => log('agents: stale check failed', errorText(error)))
          for (const item of agents.filter(one => one.role === 'specialist' && one.enabled && specOf(one))) {
            await drainChatsSafe()
            if (await restingToday(item, runDate)) continue
            const runId = await claimRun(item.key, 'daily', runDate)
            if (runId) await withRetry(item.key, runId, () => specialistDaily(item, runDate, runId))
          }
        }
        return managerCycle(runDate, row.id)
      }
      if (row.request && row.kind === 'task') return specialistAnswer(agent, runDate, row.id, row.request, null)
      return specialistDaily(agent, runDate, row.id)
    })
  }

  async function check() {
    let settings
    try {
      settings = await store.settings()
    } catch (error) {
      // الجداول غير موجودة بعد (الهجرة لم تُطبَّق): النظام خامل، ويُعاد الفحص كل 10 دقائق.
      if (!notReadyLogged) { notReadyLogged = true; log('agents: not ready (apply the agents_system migration)', errorText(error, 160)) }
      nextCheck = Date.now() + NOT_READY_MS
      return
    }
    if (!settings) return
    if (notReadyLogged || !check.started) {
      check.started = true
      notReadyLogged = false
      await store.resetStuck(host)
    }
    const queued = await store.claimQueued(host)
    if (queued) {
      await runQueued(queued)
      nextCheck = 0
      return
    }
    if (!settings.enabled) return
    const { date, hour, dow } = types.riyadhToday()
    const tried = key => attempts.get(key) ?? 0
    if (hour >= settings.run_hour && tried(`d:${date}`) < MAX_CYCLE_ATTEMPTS && !(await store.report('manager_daily', date))) {
      attempts.set(`d:${date}`, tried(`d:${date}`) + 1)
      await dailyCycle(date)
      return
    }
    if (dow === settings.weekly_dow && hour >= settings.weekly_hour && tried(`w:${date}`) < MAX_CYCLE_ATTEMPTS && !(await store.report('manager_weekly', date))) {
      attempts.set(`w:${date}`, tried(`w:${date}`) + 1)
      await weeklyCycle(date)
    }
  }

  return {
    lib,
    store,
    isBusy: () => busy,
    availableEngines,
    specialistDaily, specialistAnswer, agentChat, managerCycle, weeklyRun, dailyCycle, weeklyCycle, claimRun,
    async tick() {
      if (busy || Date.now() < nextCheck) return
      nextCheck = Date.now() + CHECK_MS
      busy = true
      try {
        await check()
      } catch (error) {
        nextCheck = Date.now() + NOT_READY_MS
        log('agents: check failed', errorText(error))
      } finally {
        busy = false
      }
    },
  }
}
