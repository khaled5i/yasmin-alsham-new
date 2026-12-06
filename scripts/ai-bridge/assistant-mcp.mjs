// خادم أدوات المساعد الذكي (MCP عبر stdio) — يشغّله Claude Code لكل رسالة، من assistant-chat.mjs.
//
// هذه هي كل ما يستطيعه Opus في المحادثة (الأدوات المدمجة في Claude Code معطّلة):
//   query_database : SELECT واحد للقراءة فقط عبر الدالة public.assistant_readonly_query.
//   propose_action : يتحقق من الإجراء (src/lib/assistant/actions.ts) ويكتبه في ملف الاقتراحات؛
//                    الجسر يحفظه بعد انتهاء الرد، ولا يُنفَّذ إلا بضغطة «تنفيذ» من المدير.
// الخادم لا يكتب في القاعدة أبدًا.
//
// مفتاح الخدمة يُقرأ من .env.local هنا (لا يمر عبر Claude Code ولا ملف إعداد MCP).
// البروتوكول: JSON-RPC سطر لكل رسالة على stdin/stdout؛ السجل على stderr فقط.

import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const require = createRequire(path.join(ROOT, 'package.json'))
const { createClient } = require('@supabase/supabase-js')
const actions = await import(pathToFileURL(path.join(ROOT, 'src', 'lib', 'assistant', 'actions.ts')).href)

const RESULT_LIMIT = 24_000
const QUERY_TIMEOUT_MS = 20_000
const MAX_PROPOSALS = 5
const PROPOSALS_FILE = process.env.ASSISTANT_PROPOSALS_FILE || ''

function loadEnv() {
  const env = {}
  for (const name of ['.env', '.env.local']) {
    const file = path.join(ROOT, name)
    if (!fs.existsSync(file)) continue
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
      if (match) env[match[1]] = match[2].replace(/^"|"$/g, '')
    }
  }
  return { ...env, ...process.env }
}
const ENV = loadEnv()
const db = createClient(ENV.NEXT_PUBLIC_SUPABASE_URL, ENV.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })

const TOOLS = [
  {
    name: 'query_database',
    description: 'يقرأ قاعدة بيانات النظام باستعلام PostgreSQL واحد من نوع SELECT (أو WITH … SELECT) على مخطط public. للقراءة فقط، بلا فاصلة منقوطة، وبحد أقصى 200 صف. يرجع الصفوف بصيغة JSON.',
    inputSchema: {
      type: 'object',
      properties: { sql: { type: 'string', description: 'استعلام SELECT واحد' } },
      required: ['sql'],
    },
  },
  {
    name: 'propose_action',
    description: `يقترح إجراءً على طلب تفصيل. لا يُنفَّذ الآن: يظهر للمدير على بطاقة بزر «تنفيذ». يرجع نص الاقتراح كما سيراه المدير، أو سبب الرفض.\n${actions.ASSISTANT_ACTIONS_HELP}`,
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: [...actions.ASSISTANT_ACTION_KINDS] },
        params: { type: 'object', description: 'معاملات الإجراء حسب نوعه' },
      },
      required: ['kind', 'params'],
    },
  },
]

const text = (value, isError = false) => ({ content: [{ type: 'text', text: value }], isError })

async function queryDatabase(args) {
  const sql = typeof args?.sql === 'string' ? args.sql : ''
  if (!sql.trim()) return text('الاستعلام فارغ.', true)
  const { data, error } = await db.rpc('assistant_readonly_query', { p_sql: sql, p_max_rows: 200 }).abortSignal(AbortSignal.timeout(QUERY_TIMEOUT_MS))
  if (error) return text(`خطأ في الاستعلام: ${error.message}${error.hint ? ` (${error.hint})` : ''}`.slice(0, 1500), true)
  const rows = Array.isArray(data) ? data : []
  const json = JSON.stringify(rows)
  if (json.length <= RESULT_LIMIT) return text(`${rows.length} صف:\n${json}`)
  return text(`${rows.length} صف، والنتيجة أطول من المسموح فقُطعت. اختر أعمدة أقل أو استعمل التجميع أو limit:\n${json.slice(0, RESULT_LIMIT)}`)
}

function readProposals() {
  try { return JSON.parse(fs.readFileSync(PROPOSALS_FILE, 'utf8')) } catch { return [] }
}

async function proposeAction(args) {
  if (!PROPOSALS_FILE) return text('الاقتراحات غير متاحة في هذا التشغيل.', true)
  const proposals = readProposals()
  if (proposals.length >= MAX_PROPOSALS) return text(`الحد الأقصى ${MAX_PROPOSALS} اقتراحات في الرد الواحد. اطلب من المدير تنفيذ هذه أولًا.`, true)
  const resolved = await actions.resolveAction(db, args?.kind, args?.params)
  if (!resolved.ok) return text(`لم يُقبل الاقتراح: ${resolved.error}`, true)
  proposals.push(resolved.value)
  fs.writeFileSync(PROPOSALS_FILE, JSON.stringify(proposals))
  return text(`سُجّل الاقتراح وسيظهر للمدير بزر «تنفيذ»: ${resolved.value.summary}`)
}

async function handle(request) {
  const { id, method, params } = request
  if (id === undefined || id === null) return null // إشعار: لا رد
  const ok = result => ({ jsonrpc: '2.0', id, result })
  if (method === 'initialize') {
    return ok({ protocolVersion: params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'yasmin-assistant', version: '1.0.0' } })
  }
  if (method === 'ping') return ok({})
  if (method === 'tools/list') return ok({ tools: TOOLS })
  if (method === 'tools/call') {
    try {
      if (params?.name === 'query_database') return ok(await queryDatabase(params.arguments))
      if (params?.name === 'propose_action') return ok(await proposeAction(params.arguments))
      return ok(text(`أداة غير معروفة: ${params?.name}`, true))
    } catch (error) {
      return ok(text(`تعذر تنفيذ الأداة: ${String(error?.message || error).slice(0, 500)}`, true))
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
}

const input = readline.createInterface({ input: process.stdin })
let chain = Promise.resolve()
input.on('line', line => {
  if (!line.trim()) return
  let request
  try { request = JSON.parse(line) } catch { return }
  // بالترتيب: اقتراحان متتاليان لا يتسابقان على ملف الاقتراحات.
  chain = chain.then(async () => {
    const response = await handle(request)
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`)
  }).catch(error => process.stderr.write(`assistant-mcp: ${String(error?.message || error)}\n`))
})
input.on('close', () => { void chain.then(() => process.exit(0)) })
