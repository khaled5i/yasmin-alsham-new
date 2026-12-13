// مقارنة «سير العمل» (وكيل واحد، تحت التجربة) بوكلاء الطلبات الستة: يجمع تشغيلات يوم واحد وملاحظاته في JSON.
// تشغّله المهمة المجدولة كل صبح. مع --wait ينتظر حتى تنتهي الدورة كلها (تقرير المدير + تشغيل «سير العمل»
// + لا شيء قيد التشغيل)، ويسأل القاعدة سؤالًا خفيفًا واحدًا كل 5 دقائق، حتى الساعة 15:00 بتوقيت الرياض.
//
//   node scripts/agents-trial/compare-data.mjs [--date YYYY-MM-DD] [--wait]
//   → reports/agents-merge-trial/<date>/data.json
//
// قراءة فقط: لا يكتب في القاعدة ولا يشغّل وكلاء.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SIX = ['reception', 'first_proof', 'second_proof', 'final_dress', 'alterations', 'whatsapp']
const TRIAL = 'workflow'
const POLL_MS = 5 * 60_000
const GIVE_UP_HOUR = 15

const argv = process.argv.slice(2)
const option = name => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : null }
const riyadh = () => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).map(part => [part.type, part.value]))
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) }
}
const date = option('--date') || riyadh().date
if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`bad --date ${date}`)

function loadEnv() {
  const env = {}
  for (const name of ['.env', '.env.local']) {
    const file = path.join(ROOT, name)
    if (!fs.existsSync(file)) continue
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
      if (match) env[match[1]] = match[2].replace(/^["']|["']$/g, '')
    }
  }
  return env
}
const env = loadEnv()
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
const must = async query => { const { data, error } = await query; if (error) throw new Error(error.message); return data }
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts)

/** الدورة انتهت؟ تقرير المدير مكتوب، و«سير العمل» انتهى (نجح أو فشل)، ولا تشغيل يومي قيد التشغيل. */
async function cycleState() {
  const [report, runs] = await Promise.all([
    must(db.from('agent_reports').select('id').eq('kind', 'manager_daily').eq('report_date', date).limit(1)),
    must(db.from('agent_runs').select('agent_key, status').eq('run_date', date).eq('kind', 'daily')),
  ])
  const trial = runs.find(run => run.agent_key === TRIAL)
  const busy = runs.filter(run => run.status === 'queued' || run.status === 'processing').map(run => run.agent_key)
  return { done: report.length > 0 && !!trial && ['done', 'failed'].includes(trial.status) && busy.length === 0, report: report.length > 0, trial: trial?.status ?? 'missing', busy }
}

async function waitForCycle() {
  for (;;) {
    let state
    try { state = await cycleState() } catch (error) { log('check failed', String(error.message || error).slice(0, 200)); state = null }
    if (state?.done) { log('cycle finished'); return true }
    if (state) log(`waiting: manager report ${state.report ? 'yes' : 'no'} · workflow ${state.trial} · running ${state.busy.join(', ') || 'none'}`)
    if (riyadh().date !== date || riyadh().hour >= GIVE_UP_HOUR) { log('gave up waiting'); return false }
    await new Promise(resolve => setTimeout(resolve, POLL_MS))
  }
}

const complete = argv.includes('--wait') ? await waitForCycle() : (await cycleState()).done
const runs = await must(db.from('agent_runs')
  .select('id, agent_key, status, error, duration_ms, usage, tool_calls, trace, summary, health, output, prompt_version')
  .eq('run_date', date).eq('kind', 'daily').in('agent_key', [...SIX, TRIAL, 'manager']))
const runIds = runs.map(run => run.id)
const findings = runIds.length ? await must(db.from('agent_findings')
  .select('id, agent_key, fingerprint, type, severity, confidence, title, detail, suggestion, evidence, responsible, responsible_name, status, manager_note, owner_feedback, owner_note, occurrences, first_seen, last_seen, last_run_id')
  .in('last_run_id', runIds)) : []
const [report] = await must(db.from('agent_reports').select('id, title, highlights, body').eq('kind', 'manager_daily').eq('report_date', date).limit(1))
const rated = await must(db.from('agent_findings').select('agent_key, owner_feedback').in('agent_key', [...SIX, TRIAL]).not('owner_feedback', 'is', null))

const cited = new Set((report?.highlights ?? []).flatMap(item => item.finding_ids ?? []))
const toolsOf = run => (run.trace ?? []).map(step => step.tool).filter(Boolean)
const agent = key => {
  const run = runs.find(item => item.agent_key === key)
  const tools = run ? toolsOf(run) : []
  return {
    run: run ? {
      status: run.status, error: run.error, minutes: Math.round((run.duration_ms ?? 0) / 6000) / 10, cost_usd: run.usage?.cost_usd ?? null, tool_calls: run.tool_calls,
      whatsapp_calls: tools.filter(tool => /whatsapp/.test(tool)).length, order_files: tools.filter(tool => /order_file/.test(tool)).length,
      summary: run.summary, health: run.health, data_gaps: run.output?.data_gaps ?? [], unchanged: run.output?.unchanged ?? [], prompt_version: run.prompt_version,
    } : null,
    findings: findings.filter(item => item.agent_key === key).map(item => ({
      id: item.id, topic: item.fingerprint, type: item.type, severity: item.severity, confidence: item.confidence, title: item.title, detail: item.detail, suggestion: item.suggestion,
      orders: item.evidence?.orders ?? [], alterations: item.evidence?.alterations ?? [], responsible: item.responsible, responsible_name: item.responsible_name,
      status: item.status, manager_note: item.manager_note, in_owner_report: cited.has(item.id), owner_feedback: item.owner_feedback, owner_note: item.owner_note,
      occurrences: item.occurrences, first_seen: item.first_seen,
    })),
  }
}

const out = {
  date, complete, generated_at: new Date().toISOString(),
  note: 'workflow = وكيل «سير العمل» تحت التجربة (لا يدخل مادة المدير). الستة = reception, first_proof, second_proof, final_dress, alterations, whatsapp. ملاحظات اليوم = ما رفعه أو حدّثه كل وكيل في تشغيل اليوم.',
  workflow: agent(TRIAL),
  six: Object.fromEntries(SIX.map(key => [key, agent(key)])),
  manager_report: report ? { title: report.title, highlights: (report.highlights ?? []).map(item => ({ text: item.text, severity: item.severity, finding_ids: item.finding_ids ?? [] })) } : null,
  owner_ratings_all_time: Object.fromEntries([...SIX, TRIAL].map(key => [key, {
    useful: rated.filter(item => item.agent_key === key && item.owner_feedback === 'useful').length,
    not_useful: rated.filter(item => item.agent_key === key && item.owner_feedback === 'not_useful').length,
  }])),
}
const dir = path.join(ROOT, 'reports', 'agents-merge-trial', date)
fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(out, null, 1))
const count = list => list.reduce((total, item) => total + item.findings.length, 0)
log(`written ${path.join(dir, 'data.json')} · complete ${complete} · workflow ${out.workflow.findings.length} findings · six ${count(Object.values(out.six))} findings`)
