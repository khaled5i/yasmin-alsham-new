// خادم أدوات المساعد الذكي (MCP عبر stdio) — يشغّله Claude Code لكل رسالة، من assistant-chat.mjs.
//
// هذه هي كل ما يستطيعه Opus في المحادثة (الأدوات المدمجة في Claude Code معطّلة):
//   أدوات الأرقام الثابتة (src/lib/assistant/tools.ts): sales_summary، orders_overview، order_details،
//                    customer_profile، workload_forecast — نفس حسابات صفحات النظام، وهي المفضّلة.
//   واتساب المحل (src/lib/assistant/whatsapp-tools.ts): whatsapp_inbox، whatsapp_conversation — قراءة فقط؛
//                    الرد يمر عبر propose_action (whatsapp_reply) ويُرسل بعد ضغطة المدير.
//   query_database : SELECT واحد للقراءة فقط عبر الدالة public.assistant_readonly_query (للأسئلة غير المتوقعة).
//   propose_action : يتحقق من الإجراء (src/lib/assistant/actions.ts) ويكتبه في ملف الاقتراحات؛
//                    الجسر يحفظه بعد انتهاء الرد، ولا يُنفَّذ إلا بضغطة «تنفيذ» من المدير.
//   open_on_screen : يفتح للمدير طلبًا أو تعديلًا أو صفحة (src/lib/assistant/screen.ts). عرض فقط بلا «تنفيذ»؛
//                    يُكتب الأمر في ملف الشاشة، والجسر يحفظه في meta.screen، والزر العائم ينفّذه عند وصول الرد.
//   save_lesson    : درس تعلّمه المساعد من خطأ وقع فيه (أو صحّحه له المدير). يُكتب في ملف الدروس،
//                    والجسر يحفظه في assistant_notes (created_by = null ⇒ «تعلّمها المساعد») بلا ضغطة،
//                    فيقرؤه المساعد في كل المحادثات التالية، ويراه المدير في «ملاحظاتي» ويحذفه إن لم يعجبه.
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
const tools = await import(pathToFileURL(path.join(ROOT, 'src', 'lib', 'assistant', 'tools.ts')).href)
const whatsappTools = await import(pathToFileURL(path.join(ROOT, 'src', 'lib', 'assistant', 'whatsapp-tools.ts')).href)
const screen = await import(pathToFileURL(path.join(ROOT, 'src', 'lib', 'assistant', 'screen.ts')).href)
const calls = await import(pathToFileURL(path.join(ROOT, 'src', 'lib', 'assistant', 'calls.ts')).href)

const RESULT_LIMIT = 24_000
const QUERY_TIMEOUT_MS = 20_000
const MAX_PROPOSALS = 5
const PROPOSALS_FILE = process.env.ASSISTANT_PROPOSALS_FILE || ''
const LESSONS_FILE = process.env.ASSISTANT_LESSONS_FILE || ''
const SCREEN_FILE = process.env.ASSISTANT_SCREEN_FILE || ''
const MAX_LESSONS_PER_REPLY = 2
const LESSON_MIN = 12
const LESSON_MAX = 300
/** الجسر يقرأ هذا الملف أثناء الرد ليعرض للمدير ماذا يفعل المساعد الآن. */
const PROGRESS_FILE = process.env.ASSISTANT_PROGRESS_FILE || ''
const PROGRESS_TEXT = {
  sales_summary: 'يحسب المبيعات…',
  orders_overview: 'يراجع الطلبات والمواعيد…',
  order_details: 'يقرأ تفاصيل الطلب…',
  customer_profile: 'يبحث عن العميلة…',
  workload_forecast: 'يحسب ضغط الخياطين…',
  query_database: 'يقرأ بيانات النظام…',
  propose_action: 'يجهّز الاقتراح…',
  save_lesson: 'يسجّل ما تعلّمه…',
  open_on_screen: 'يجهّز الفتح على الشاشة…',
  whatsapp_inbox: 'يقرأ رسائل واتساب…',
  whatsapp_conversation: 'يقرأ محادثة العميلة…',
  call_history: 'يراجع المكالمات…',
}
function progress(name) {
  if (!PROGRESS_FILE || !PROGRESS_TEXT[name]) return
  try { fs.writeFileSync(PROGRESS_FILE, PROGRESS_TEXT[name]) } catch { /* */ }
}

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

const DATE = { type: 'string', description: 'YYYY-MM-DD بتوقيت الرياض' }
const TOOLS = [
  {
    name: 'sales_summary',
    description: 'المبيعات (الواردات) لفترة من..إلى شاملة، لكل قسم (التفصيل، الأقمشة، ورشة النساء) مع الكاش والشبكة وعدد العمليات، ويوم بيوم للفترات القصيرة. نفس أرقام صفحة «تقارير كامل المؤسسة». استعملها لأي سؤال عن المبيعات أو الدخل بدل query_database. بلا تواريخ = اليوم.',
    inputSchema: { type: 'object', properties: { from: DATE, to: DATE } },
  },
  {
    name: 'orders_overview',
    description: 'صورة الطلبات الآن (نفس التقرير اليومي): المتأخرة عن موعد الورشة ومن تجاوزت موعد العميلة، موعدها اليوم، خلال 3 أيام، بروفات اليوم، المكتملة غير المستلمة والمتبقي عليها مع أيام جاهزيتها (ready.rows، والتعريف في ready.definition؛ استعملها لأي سؤال «جاهز من متى»)، مواعيد اليوم، حمل كل خياط، طلبات المتجر المدفوعة غير المجهزة، وأرقام الأمس.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'order_details',
    description: 'كل تفاصيل طلب تفصيل واحد برقمه: العميلة وجوالها، الحالة، المبالغ، كل المواعيد، الخياط والقصّاص بالاسم، الملاحظات، التعديلات، والدفعات المضافة.',
    inputSchema: { type: 'object', properties: { order_number: { type: 'string' } }, required: ['order_number'] },
  },
  {
    name: 'customer_profile',
    description: 'ملف عميلة برقم جوالها (الأدق) أو اسمها: طلباتها وحالاتها والمتبقي عليها، تعديلاتها، ومشترياتها من الأقمشة.',
    inputSchema: { type: 'object', properties: { phone: { type: 'string' }, name: { type: 'string' } } },
  },
  {
    name: 'workload_forecast',
    description: 'ضغط كل خياط: المفتوح، المتأخر، المستحق خلال 7 و14 يومًا، ومعدل إنجازه الأسبوعي (آخر 4 أسابيع، كمية)، ومتوسط أيامه من القص إلى الإكمال (آخر 90 يومًا، سرعة: الأقل أسرع) مع حجم العينة؛ atRisk = حمله هذا الأسبوع أكبر من معدله. للتنبيه قبل التأخير واقتراح إعادة التوزيع أو خياط لطلب.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'whatsapp_inbox',
    description: 'محادثات واتساب المحل في آخر أيام (الافتراضي 3، حتى 30): لكل عميلة رقمها واسمها، هل آخر رسالة منها بلا رد (unanswered) ومن متى تنتظر، آخر رسالة، هل يمكن الرد عليها الآن من رقم المحل (replyWindowOpen: آخر رسالة منها خلال 24 ساعة)، وطلباتها المفتوحة. غير المردود عليها أولًا. unanswered_only=true للتي تنتظر ردًا فقط. لأي سؤال «مين راسلنا / مين ما رديناله / شو سألوا الزبونات».',
    inputSchema: { type: 'object', properties: { days: { type: 'number' }, unanswered_only: { type: 'boolean' } } },
  },
  {
    name: 'whatsapp_conversation',
    description: 'رسائل واتساب عميلة واحدة برقم جوالها بالترتيب (آخر 60 افتراضيًا، حتى 200): من أرسل كل رسالة ومتى ونصها، وهل نافذة الرد الحر مفتوحة ومتى تُغلق. اقرأها قبل تلخيص محادثة أو كتابة رد.',
    inputSchema: { type: 'object', properties: { phone: { type: 'string' }, limit: { type: 'number' } }, required: ['phone'] },
  },
  {
    name: 'call_history',
    description: 'مكالمات الزبونات المسجّلة من فقاعة جوال المدير وملخّص المساعد لكل منها (الأحدث أولًا): برقم زبونة واحدة (phone) أو كل المكالمات خلال days يومًا (الافتراضي 7، حتى 60). include_transcripts=true يضيف نص كل مكالمة (مقصوصًا). للتحليل الأسبوعي وسؤال «شو حكت فلانة آخر مرة».',
    inputSchema: { type: 'object', properties: { phone: { type: 'string' }, days: { type: 'number' }, include_transcripts: { type: 'boolean' }, limit: { type: 'number' } } },
  },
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
  {
    name: 'open_on_screen',
    description: `يفتح على شاشة المدير طلبًا أو تعديلًا أو صفحة من النظام، عندما يقول «افتحلي…» أو «ورجيني…» أو «وديني على…». ينفتح تلقائيًا عند وصول ردك.
${screen.SCREEN_HELP}`,
    inputSchema: {
      type: 'object',
      properties: {
        order_number: { type: 'string', description: 'رقم طلب التفصيل' },
        alteration_number: { type: 'string', description: 'رقم التعديل' },
        page: { type: 'string', enum: Object.keys(screen.SCREEN_PAGES) },
        date: { type: 'string', description: 'مع page=orders: YYYY-MM-DD' },
        date_type: { type: 'string', enum: ['delivery', 'proof'] },
        status: { type: 'string', enum: Object.keys(screen.ORDERS_STATUS_FILTERS) },
        search: { type: 'string', description: 'مع page=orders: اسم أو جوال أو رقم' },
      },
    },
  },
  {
    name: 'save_lesson',
    description: 'يحفظ درسًا تعلّمته من خطأ وقعت فيه في هذه المحادثة (صحّحك المدير، أو اكتشفت بنفسك أن رقمًا أو افتراضًا سابقًا كان غلطًا). يُحفظ فورًا بلا موافقة ويُقرأ في كل المحادثات القادمة، ويظهر للمدير في «ملاحظاتي» تحت «تعلّمها المساعد». اكتب قاعدة عامة واحدة تمنع تكرار الخطأ (ماذا تفعل بدل ماذا)، لا وصفًا لما حدث ولا تفاصيل عميلة أو طلب. حدّ أقصى درسان في الرد.',
    inputSchema: {
      type: 'object',
      properties: {
        lesson: { type: 'string', description: `القاعدة بجملة واضحة (${LESSON_MIN}–${LESSON_MAX} حرفًا)، مثل: «مبيعات التفصيل = المقبوض في الفترة، لا قيمة الطلبات الجديدة»` },
        mistake: { type: 'string', description: 'ما الخطأ الذي وقعت فيه باختصار (للسجل فقط)' },
      },
      required: ['lesson'],
    },
  },
]

const text = (value, isError = false) => ({ content: [{ type: 'text', text: value }], isError })

const FIXED_TOOLS = {
  sales_summary: args => tools.salesSummary(db, args ?? {}),
  orders_overview: () => tools.ordersOverview(db),
  order_details: args => tools.orderDetails(db, args ?? {}),
  customer_profile: args => tools.customerProfile(db, args ?? {}),
  workload_forecast: () => tools.workloadForecast(db),
  whatsapp_inbox: args => whatsappTools.whatsappInbox(db, args ?? {}),
  whatsapp_conversation: args => whatsappTools.whatsappConversation(db, args ?? {}),
  call_history: callHistoryTool,
}

const CALL_TRANSCRIPT_LIMIT = 2500
async function callHistoryTool(args) {
  try {
    const phone = typeof args?.phone === 'string' && args.phone.trim() ? args.phone : undefined
    const days = Math.max(1, Math.min(60, Number(args?.days) || 7))
    const list = await calls.callHistory(db, {
      phone, days: phone ? undefined : days, limit: Math.max(1, Math.min(80, Number(args?.limit) || (phone ? 10 : 60))),
      withTranscripts: args?.include_transcripts === true,
    })
    return { ok: true, value: list.map(({ conversationId: _id, summary: _summary, transcript, ...call }) => ({
      ...call,
      ...(transcript ? { transcript: transcript.length > CALL_TRANSCRIPT_LIMIT ? `${transcript.slice(0, CALL_TRANSCRIPT_LIMIT)}…` : transcript } : {}),
    })) }
  } catch (error) {
    return { ok: false, error: `تعذر قراءة المكالمات: ${String(error?.message || error).slice(0, 200)}` }
  }
}

async function fixedTool(name, args) {
  const result = await FIXED_TOOLS[name](args)
  if (!result.ok) return text(result.error, true)
  const json = JSON.stringify(result.value)
  return text(json.length <= RESULT_LIMIT ? json : `${json.slice(0, RESULT_LIMIT)}
(قُطعت النتيجة لطولها)`)
}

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

function readLessons() {
  try { return JSON.parse(fs.readFileSync(LESSONS_FILE, 'utf8')) } catch { return [] }
}

async function saveLesson(args) {
  if (!LESSONS_FILE) return text('حفظ الدروس غير متاح في هذا التشغيل.', true)
  const lesson = String(args?.lesson ?? '').replace(/\s+/g, ' ').trim()
  const mistake = String(args?.mistake ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
  if (lesson.length < LESSON_MIN) return text('الدرس قصير جدًا: اكتب قاعدة كاملة.', true)
  if (lesson.length > LESSON_MAX) return text(`الدرس أطول من ${LESSON_MAX} حرف: اختصره لقاعدة واحدة.`, true)
  const lessons = readLessons()
  if (lessons.length >= MAX_LESSONS_PER_REPLY) return text(`الحد ${MAX_LESSONS_PER_REPLY} دروس في الرد الواحد.`, true)
  if (lessons.some(item => item.lesson === lesson)) return text('هذا الدرس محفوظ في هذا الرد.')
  lessons.push({ lesson, mistake })
  fs.writeFileSync(LESSONS_FILE, JSON.stringify(lessons))
  return text(`سُجّل الدرس وسيُحفظ بعد انتهاء الرد: ${lesson}`)
}

async function openOnScreen(args) {
  if (!SCREEN_FILE) return text('الفتح على الشاشة غير متاح في هذا التشغيل.', true)
  const resolved = await screen.resolveScreen(db, args)
  if (!resolved.ok) return text(`لم يُفتح شيء: ${resolved.error}`, true)
  fs.writeFileSync(SCREEN_FILE, JSON.stringify(resolved.value))
  return text(`سينفتح للمدير عند وصول ردك: ${screen.screenLabel(resolved.value)}. قل له باختصار ماذا فتحت.`)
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
      progress(params?.name)
      if (FIXED_TOOLS[params?.name]) return ok(await fixedTool(params.name, params.arguments))
      if (params?.name === 'query_database') return ok(await queryDatabase(params.arguments))
      if (params?.name === 'propose_action') return ok(await proposeAction(params.arguments))
      if (params?.name === 'save_lesson') return ok(await saveLesson(params.arguments))
      if (params?.name === 'open_on_screen') return ok(await openOnScreen(params.arguments))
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
  // بالترتيب: اقتراحان (أو درسان) متتاليان لا يتسابقان على ملفهما.
  chain = chain.then(async () => {
    const response = await handle(request)
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`)
  }).catch(error => process.stderr.write(`assistant-mcp: ${String(error?.message || error)}\n`))
})
input.on('close', () => { void chain.then(() => process.exit(0)) })
