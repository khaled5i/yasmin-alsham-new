// جسر توليد صورة الفستان على كمبيوتر المالك.
//
// الموقع (من أي جهاز) ينشئ مهمة في جدول ai_dress_jobs، وهذا البرنامج يستلمها ويولّد الصورة باشتراكات المالك:
//   1. الوصف: Opus عبر Claude Code (claude -p) بحساب المالك، وإن تعذّر فـ Codex (اشتراك ChatGPT).
//   2. الصورة: Codex (codex exec + أداة توليد الصور) باشتراك ChatGPT.
//   3. رفع الصورة إلى Storage وتحديث المهمة، ثم إضافتها إلى الطلب مع «التصميم النهائي» إن لم يكن له واحد
//      (والطلب الجديد الذي حُفظ أثناء التوليد يربطه الموقع بالمهمة بعد حفظه، فلا تضيع صورته).
// ويرسل نبضة كل 30 ثانية إلى ai_bridge_status حتى يعرف الموقع أن الكمبيوتر متصل.
//
// التشغيل: run-bridge.cmd (يعيد التشغيل تلقائيًا)، والتشغيل مع الويندوز: install-autostart.cmd.
// فحص بلا توليد: node … bridge.mjs --self-test
// تجربة محلية بلا قاعدة بيانات: node … bridge.mjs --local <مجلد فيه input.json>
//
// تسجيل الدخول يبقى على هذا الكمبيوتر فقط (Claude Code وCodex)، ولا يُرسل منه شيء إلى الموقع.

import { createRequire } from 'node:module'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createDailyReporter } from './daily-report.mjs'
import { createAssistantChat } from './assistant-chat.mjs'
import { createAgentsRunner, fileStore, loadAgentsLib } from './agents-runner.mjs'
import { createFlowEngine } from './flow-image.mjs'
import { findChrome } from './flow-cdp.mjs'
import { buildOrderDressBody, fabricKey } from './order-dress-input.mjs'

const BRIDGE_VERSION = '1.0.0'
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const require = createRequire(path.join(ROOT, 'package.json'))
const sharp = require('sharp')
const { createClient } = require('@supabase/supabase-js')
const lib = await import(pathToFileURL(path.join(ROOT, 'src', 'lib', 'server', 'dress-image.ts')).href)
const jobsLib = await import(pathToFileURL(path.join(ROOT, 'src', 'lib', 'server', 'dress-image-jobs.ts')).href)

const POLL_MS = 3000
const HEARTBEAT_MS = 30_000
const ENGINE_CHECK_MS = 10 * 60_000
const PROMPT_TIMEOUT_MS = 4 * 60_000
const IMAGE_TIMEOUT_MS = 7 * 60_000
const BUCKET = 'order-images'
const HOST = os.hostname()
const DATA_DIR = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'yasmin-ai-bridge')
const LOG_DIR = path.join(DATA_DIR, 'logs')
const WORK_DIR = path.join(os.tmpdir(), 'yasmin-ai-bridge')
const LOCK_FILE = path.join(DATA_DIR, 'bridge.pid')
// تحديث تلقائي: إن تغيّر كود الجسر أو التعليمات يخرج الجسر وهو خامل، فيعيد run-bridge.cmd تشغيله بالكود الجديد.
const WATCHED_FILES = [
  fileURLToPath(import.meta.url),
  path.join(ROOT, 'src', 'lib', 'server', 'dress-image.ts'),
  path.join(ROOT, 'src', 'lib', 'server', 'design-summary-refine.ts'),
  path.join(ROOT, 'src', 'lib', 'dress-image-meta.ts'),
  path.join(HERE, 'daily-report.mjs'),
  path.join(HERE, 'quality-plans.mjs'),
  path.join(ROOT, 'src', 'lib', 'assistant', 'daily-report.ts'),
  // محرّك Flow، والإعدادات (تغيير AI_BRIDGE_IMAGE_ENGINES يسري دون إعادة تشغيل يدوية).
  path.join(HERE, 'flow-image.mjs'),
  path.join(HERE, 'order-dress-input.mjs'),
  path.join(ROOT, 'src', 'lib', 'server', 'dress-image-jobs.ts'),
  path.join(HERE, 'flow-cdp.mjs'),
  path.join(ROOT, '.env.local'),
  path.join(HERE, 'assistant-chat.mjs'),
  path.join(HERE, 'assistant-mcp.mjs'),
  path.join(ROOT, 'src', 'lib', 'assistant', 'chat.ts'),
  path.join(ROOT, 'src', 'lib', 'assistant', 'actions.ts'),
  path.join(ROOT, 'src', 'lib', 'assistant', 'tools.ts'),
  path.join(ROOT, 'src', 'lib', 'assistant', 'screen.ts'),
  path.join(ROOT, 'src', 'lib', 'assistant', 'calls.ts'),
  // «الرسائل» الداخلية: قلب الإرسال (المساعد يرسل للموظفين ويقرأ ردودهم).
  path.join(ROOT, 'src', 'lib', 'staff-messages', 'core.ts'),
  path.join(ROOT, 'src', 'lib', 'staff-messages', 'types.ts'),
  // نظام الوكلاء: المشغّل، خادم أدواته، والتعليمات والاستعلامات.
  path.join(HERE, 'agents-runner.mjs'),
  path.join(HERE, 'agents-mcp.mjs'),
  ...['types.ts', 'facts.ts', 'prompts.ts', 'tools.ts', 'specialists/index.ts', 'specialists/reception.ts', 'specialists/first-proof.ts', 'specialists/second-proof.ts',
    'specialists/final-dress.ts', 'specialists/alterations.ts', 'specialists/workers.ts', 'specialists/finance.ts', 'specialists/system.ts']
    .map(file => path.join(ROOT, 'src', 'lib', 'agents', file)),
  // أسئلة الجودة: الفرز وتقييم الجواب.
  path.join(HERE, 'quality-jobs.mjs'),
]
const CODE_CHECK_MS = 30_000
const codeStamp = () => WATCHED_FILES.map(file => { try { return fs.statSync(file).mtimeMs } catch { return 0 } }).join(':')
fs.mkdirSync(LOG_DIR, { recursive: true })
fs.mkdirSync(WORK_DIR, { recursive: true })

// ---------------------------------------------------------------- إعدادات وسجل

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

function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.map(part => (typeof part === 'string' ? part : JSON.stringify(part))).join(' ')}`
  console.log(line)
  try { fs.appendFileSync(path.join(LOG_DIR, `bridge-${line.slice(0, 10)}.log`), `${line}\n`) } catch { /* السجل اختياري */ }
}

// ---------------------------------------------------------------- انقطاع النت

// نت كمبيوتر المحل ينقطع دقائق متقطعة («fetch failed» طول يوم 2026-12-12): ضاعت صورة 2204 الأولى لأن حفظ
// النتيجة فشل بصمت، وفشل «التصميم النهائي» لـ 2204 الثانية بلا إعادة. لذلك:
//   - كل طلبات القاعدة تُعاد تلقائيًا بضع ثوانٍ إن لم يصل الاتصال أصلًا (netFetch، آمن لأي طلب).
//   - كتابة نتيجة التوليد وإرفاقها بالطلب تُعاد دقائق (retryNet)، فلا تضيع صورة تولّدت.

const NET_ERROR = /fetch failed|network|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|socket|UND_ERR|terminated|other side closed|\b50[234]\b|bad gateway|service unavailable|gateway timeout/i
const isNetError = error => NET_ERROR.test(`${error?.message ?? error ?? ''} ${error?.cause?.code ?? ''} ${error?.cause?.message ?? ''}`)
/** الطلب لم يخرج من الكمبيوتر أصلًا (لا اسم ولا اتصال): إعادته آمنة حتى للإضافة والرفع. */
const CONNECT_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'])
const IDEMPOTENT = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE'])
const sleepMs = ms => new Promise(resolve => setTimeout(resolve, ms))

/** fetch لعميل Supabase: يعيد 3 مرات (1، 3، 6 ث) حين يفشل الاتصال؛ القراءة تُعاد أيضًا إن انقطع الاتصال في نصّها. */
async function netFetch(input, init) {
  const method = String(init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase()
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(input, init)
    } catch (error) {
      const safe = CONNECT_CODES.has(error?.cause?.code) || (IDEMPOTENT.has(method) && isNetError(error))
      if (!safe || attempt >= 3 || init?.signal?.aborted) throw error
      await sleepMs([1000, 3000, 6000][attempt])
    }
  }
}

/**
 * يعيد عملية حتى تنجح ما دام الخطأ انقطاع نت (٣، ٦، ١٢، ٢٤، ٤٥ ث ثم كل دقيقة؛ ≈ ٨ دقائق بالمجموع).
 * fn ترمي عند الخطأ؛ خطأ غير شبكي يُرمى فورًا.
 */
async function retryNet(label, fn, { tries = 12 } = {}) {
  const waits = [3, 6, 12, 24, 45]
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn()
    } catch (error) {
      if (!isNetError(error) || attempt >= tries) throw error
      const wait = waits[attempt - 1] ?? 60
      log(`${label}: network down, retry ${attempt} in ${wait}s`, String(error?.message || error).slice(0, 120))
      await sleepMs(wait * 1000)
    }
  }
}

/** نتيجة Supabase ({ data, error }) ⇒ data، أو يرمي الخطأ (لـ retryNet). */
function must(result, label) {
  if (result?.error) throw new Error(`${label}: ${result.error.message || result.error}`)
  return result?.data
}

// ---------------------------------------------------------------- تشغيل البرامج

/** يقتل برنامجًا وكل ما شغّله (على ويندوز لا يموت الأبناء مع الأب). */
function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  else child.kill('SIGKILL')
}

/**
 * يبدأ برنامجًا بلا shell ولا يرسل له شيئًا بعد: يجمع مخرجاته حتى يُكمَل بـ finishProcess.
 * يُستعمل مباشرة لتسخين Opus مسبقًا (prewarmAgent): البرنامج يحمّل نفسه وخادم الأدوات وينتظر السؤال.
 */
function startProcess(command, args, { cwd, env } = {}) {
  const child = spawn(command, args, { cwd, env: env ?? process.env, windowsHide: true })
  const proc = { child, stdout: '', stderr: '', listeners: new Set(), startedAt: Date.now() }
  child.stdout.on('data', chunk => {
    proc.stdout += chunk
    for (const listener of proc.listeners) { try { listener(String(chunk)) } catch { /* */ } }
  })
  child.stderr.on('data', chunk => { proc.stderr += chunk })
  child.on('error', error => { proc.stderr += String(error) })
  proc.closed = new Promise(resolve => child.on('close', code => resolve(code)))
  return proc
}

const processAlive = proc => proc.child.exitCode === null && proc.child.signalCode === null && !proc.child.killed

/**
 * يرسل المدخلات لبرنامج بدأ، وينتظر انتهاءه؛ يقتل شجرته عند انتهاء المهلة أو عند الإيقاف (signal: زر «إيقاف»).
 * onStdout: يُستدعى مع كل دفعة مخرجات أثناء العمل (لعرض الرد وهو يُكتب).
 */
function finishProcess(proc, { input, timeoutMs, signal, onStdout } = {}) {
  return new Promise(resolve => {
    let timedOut = false
    let aborted = false
    const timer = setTimeout(() => { timedOut = true; killTree(proc.child) }, timeoutMs ?? 120_000)
    const onAbort = () => { aborted = true; killTree(proc.child) }
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    if (onStdout) proc.listeners.add(onStdout)
    proc.closed.then(code => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (onStdout) proc.listeners.delete(onStdout)
      resolve({ code, stdout: proc.stdout, stderr: proc.stderr, timedOut, aborted })
    })
    try {
      if (input !== undefined) proc.child.stdin.end(input)
      else proc.child.stdin.end()
    } catch (error) {
      proc.stderr += String(error)
    }
  })
}

/** يشغّل برنامجًا بلا shell حتى ينتهي (startProcess + finishProcess). */
function run(command, args, options = {}) {
  return finishProcess(startProcess(command, args, options), options)
}

const jsonLines = text => text.split(/\r?\n/).map(line => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean)

function versionKey(dir) {
  const match = /-(\d+)\.(\d+)\.(\d+)/.exec(dir)
  return match ? match.slice(1).map(Number) : [0, 0, 0]
}

/** أحدث codex.exe من إضافة ChatGPT في VS Code (تتغير المجلدات مع كل تحديث)، أو المحدد في AI_BRIDGE_CODEX. */
function findCodex() {
  if (ENV.AI_BRIDGE_CODEX && fs.existsSync(ENV.AI_BRIDGE_CODEX)) return ENV.AI_BRIDGE_CODEX
  const extensions = path.join(os.homedir(), '.vscode', 'extensions')
  if (!fs.existsSync(extensions)) return null
  const candidates = fs.readdirSync(extensions)
    .filter(dir => dir.startsWith('openai.chatgpt-'))
    .map(dir => ({ dir, exe: path.join(extensions, dir, 'bin', 'windows-x86_64', 'codex.exe') }))
    .filter(item => fs.existsSync(item.exe))
    .sort((a, b) => {
      const [x, y] = [versionKey(a.dir), versionKey(b.dir)]
      return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]
    })
  return candidates[0]?.exe ?? null
}

/** Grok Build الرسمي (x.ai/cli) — يُسجَّل الدخول مرة بـ `grok login` (SuperGrok). */
function findGrok() {
  const candidates = [ENV.AI_BRIDGE_GROK, path.join(os.homedir(), '.grok', 'bin', 'grok.exe')].filter(Boolean)
  return candidates.find(file => fs.existsSync(file)) ?? null
}

/** Antigravity CLI الرسمي (antigravity.google/cli) — يُسجَّل الدخول مرة بتشغيل `agy` واختيار Google OAuth. */
function findAgy() {
  const candidates = [ENV.AI_BRIDGE_AGY, path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe')].filter(Boolean)
  return candidates.find(file => fs.existsSync(file)) ?? null
}

/**
 * Claude Code المثبّت عامًّا بـ npm: النسخ الحديثة برنامج مستقل (bin/claude.exe)، والقديمة cli.js يشغّله node.
 * الترتيب مهم: النسخة القديمة 2.1.42 كانت تفسّر «opus» بـ claude-opus-4-6.
 */
function findClaudeCli() {
  const pkg = path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code')
  const candidates = [ENV.AI_BRIDGE_CLAUDE_CLI, path.join(pkg, 'bin', 'claude.exe'), path.join(pkg, 'cli.js')].filter(Boolean)
  return candidates.find(file => fs.existsSync(file)) ?? null
}

/** تشغيل Claude Code سواء كان برنامجًا مستقلًا أو cli.js. */
const runClaude = (cli, args, options) => /\.[cm]?js$/i.test(cli) ? run(process.execPath, [cli, ...args], options) : run(cli, args, options)
const startClaude = (cli, args, options) => /\.[cm]?js$/i.test(cli) ? startProcess(process.execPath, [cli, ...args], options) : startProcess(cli, args, options)

// ---------------------------------------------------------------- المحرّكات

let engines = { promptEngines: [], imageEngine: null, imageEngines: [], codex: null, claude: null, grok: null, gemini: null }

/**
 * محرّكات الرسم لمهمة: input_meta.imageEngines (للتجارب) أو AI_BRIDGE_IMAGE_ENGINES (الافتراضي codex)،
 * المتاح منها فقط وبالترتيب نفسه. الأول الناجح هو الصورة الأساسية.
 */
function imageEnginesFor(job) {
  const wanted = Array.isArray(job?.input_meta?.imageEngines) && job.input_meta.imageEngines.length
    ? job.input_meta.imageEngines
    : (ENV.AI_BRIDGE_IMAGE_ENGINES || 'codex').split(',').map(item => item.trim()).filter(Boolean)
  return wanted.filter(name => engines.imageEngines.includes(name))
}

async function detectEngines() {
  // قرار المالك (2026-11-28): Opus وحده يفهم الصور ويكتب الوصف دائمًا؛ Codex للرسم فقط.
  // إن تعذّر Opus يظهر الكمبيوتر «غير متصل» ويبقى التوليد المدفوع. AI_BRIDGE_PROMPT_ENGINES=claude,codex يعيد Codex احتياطيًا.
  const wanted = (ENV.AI_BRIDGE_PROMPT_ENGINES || 'claude').split(',').map(item => item.trim()).filter(Boolean)
  const codex = findCodex()
  let codexReady = false
  if (codex) {
    const status = await run(codex, ['login', 'status'], { timeoutMs: 30_000 })
    codexReady = status.code === 0 && /chatgpt/i.test(`${status.stdout}${status.stderr}`)
    if (!codexReady) log('codex: not logged in with ChatGPT', (status.stdout + status.stderr).trim().slice(0, 200))
  } else {
    log('codex: codex.exe not found (install the ChatGPT/Codex VS Code extension or set AI_BRIDGE_CODEX)')
  }
  // Claude Code يرفض العمل إن شُغّل الجسر من داخل جلسة Claude Code؛ حينها يكتب Codex الوصف.
  const claude = findClaudeCli()
  const claudeReady = Boolean(claude) && !process.env.CLAUDECODE
  if (claude && process.env.CLAUDECODE) log('claude: skipped (bridge was started from inside a Claude Code session)')
  const promptEngines = wanted.filter(name => (name === 'claude' && claudeReady) || (name === 'codex' && codexReady))
  const grok = findGrok()
  const gemini = findAgy()
  const apiReady = Boolean(ENV.OPENROUTER_API_KEY)
  // flow: نافذة كروم خاصة بـ Google Flow (تُفتح عند الحاجة)؛ تسجيل الدخول فيها مرة واحدة من المالك.
  const flowReady = Boolean(findChrome(ENV))
  const imageEngines = [codexReady && 'codex', flowReady && 'flow', grok && 'grok', gemini && 'gemini', apiReady && 'google', apiReady && 'openai'].filter(Boolean)
  engines = {
    promptEngines, imageEngine: imageEngines[0] ?? null, imageEngines,
    codex: codexReady ? codex : null, claude: claudeReady ? claude : null, grok, gemini,
  }
  return engines
}

/**
 * Opus يكتب الوصف (نفس تعليمات Sol ونفس ترتيب الصور). task من lib.dressTask: تصميم جديد أو «تعديل بالذكاء الاصطناعي».
 * الرد بجزأين: تحليل (للسجل) ثم البرومبت (لنموذج الصور فقط).
 */
async function promptViaClaude(task) {
  const images = task.images
  const content = [{ type: 'text', text: task.material }]
  images.forEach((image, index) => {
    const match = /^data:(image\/[a-z]+);base64,(.*)$/s.exec(image.data)
    content.push({ type: 'text', text: `Image ${index + 1} — ${image.label}:` })
    content.push({ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } })
  })
  content.push({ type: 'text', text: 'Write the ANALYSIS and the PROMPT now, in the required format.' })
  const message = JSON.stringify({ type: 'user', message: { role: 'user', content } })
  const args = [
    '-p',
    '--model', ENV.AI_BRIDGE_CLAUDE_MODEL || 'opus',
    '--system-prompt', `${task.instructions}\n\n${task.tagFormat}`,
    '--tools', '',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--max-turns', '1',
    '--no-session-persistence',
    '--strict-mcp-config',
  ]
  const result = await runClaude(engines.claude, args, { input: `${message}\n`, cwd: WORK_DIR, timeoutMs: PROMPT_TIMEOUT_MS })
  const events = jsonLines(result.stdout)
  const final = events.filter(event => event.type === 'result').pop()
  const text = typeof final?.result === 'string' ? final.result.trim() : ''
  if (result.timedOut) throw new Error('claude: timed out')
  const parsed = final && !final.is_error ? lib.parseDressPromptReply(text) : null
  if (!parsed) throw new Error(`claude: ${(text || result.stderr || `exit ${result.code}`).slice(0, 300)}`)
  // معرّف النموذج الفعلي (لا الاسم المختصر) من رسالة البدء أو من استهلاك الردّ، ليُسجَّل مع المهمة.
  const model = events.find(event => event.type === 'system' && event.subtype === 'init')?.model
    || Object.keys(final.modelUsage || {})[0] || null
  return { ...parsed, model }
}

/** نص حر من Opus بلا أدوات ولا صور (التقرير اليومي ومهام المساعد النصية). يرمي إن لم يتوفر Opus أو فشل الرد. */
async function textViaClaude(system, text, timeoutMs = PROMPT_TIMEOUT_MS) {
  if (!engines.claude) throw new Error('Opus غير متاح على هذا الكمبيوتر الآن')
  const message = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })
  const args = [
    '-p',
    '--model', ENV.AI_BRIDGE_CLAUDE_MODEL || 'opus',
    '--system-prompt', system,
    '--tools', '',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--max-turns', '1',
    '--no-session-persistence',
    '--strict-mcp-config',
  ]
  const result = await runClaude(engines.claude, args, { input: `${message}\n`, cwd: WORK_DIR, timeoutMs })
  if (result.timedOut) throw new Error('claude: timed out')
  const events = jsonLines(result.stdout)
  const final = events.filter(event => event.type === 'result').pop()
  const reply = typeof final?.result === 'string' ? final.result.trim() : ''
  if (!final || final.is_error || !reply) throw new Error(`claude: ${(reply || result.stderr || `exit ${result.code}`).slice(0, 300)}`)
  const model = events.find(event => event.type === 'system' && event.subtype === 'init')?.model
    || Object.keys(final.modelUsage || {})[0] || null
  return { text: reply, model }
}

/**
 * Opus كوكيل بأدوات MCP محددة فقط (محادثة المساعد): الأدوات المدمجة في Claude Code معطّلة (--tools "")،
 * ولا يُحمَّل أي خادم MCP غير الملف المعطى (--strict-mcp-config)، ولا يُسمح إلا بالأدوات المسماة.
 */
/**
 * مسار عمل الوكيل للمراجعة لاحقًا: كل أداة استدعاها بمدخلاتها ونتيجتها (مقطوعة)، وما قاله بين الأدوات.
 * يُحفظ مع رد المساعد في meta.trace (scripts/ai-bridge/assistant-review.mjs يعرضه).
 */
const TRACE_RESULT_CHARS = 1500
const TRACE_INPUT_CHARS = 2000
function agentTrace(events) {
  const resultText = block => (typeof block.content === 'string' ? block.content
    : Array.isArray(block.content) ? block.content.map(part => part?.text ?? '').join(' ') : '')
  const results = new Map()
  for (const event of events) {
    if (event.type !== 'user') continue
    for (const block of event.message?.content ?? []) {
      if (block?.type === 'tool_result') results.set(block.tool_use_id, { text: resultText(block), isError: Boolean(block.is_error) })
    }
  }
  const trace = []
  for (const event of events) {
    if (event.type !== 'assistant') continue
    for (const block of event.message?.content ?? []) {
      if (block?.type === 'text' && block.text?.trim()) trace.push({ say: block.text.trim().slice(0, 1000) })
      if (block?.type !== 'tool_use') continue
      const result = results.get(block.id)
      const full = result?.text ?? ''
      trace.push({
        tool: String(block.name ?? '').replace(/^mcp__[^_]+__/, ''),
        input: JSON.stringify(block.input ?? {}).slice(0, TRACE_INPUT_CHARS),
        result: full.length > TRACE_RESULT_CHARS ? `${full.slice(0, TRACE_RESULT_CHARS)}… (${full.length} حرف)` : full,
        ...(result?.isError ? { error: true } : {}),
      })
    }
  }
  return trace
}

// model و maxTurns و effort: لنظام الوكلاء (كل وكيل بموديله ومستوى تفكيره). المحادثة العادية لا تمررها.
const agentArgs = ({ system, mcpConfigFile, allowedTools, model, maxTurns, effort }) => [
  '-p',
  '--model', model || ENV.AI_BRIDGE_CLAUDE_MODEL || 'opus',
  ...(effort ? ['--effort', effort] : []),
  '--system-prompt', system,
  '--tools', '',
  '--mcp-config', mcpConfigFile,
  '--strict-mcp-config',
  '--allowedTools', allowedTools.join(','),
  '--input-format', 'stream-json',
  '--output-format', 'stream-json',
  // نص الرد كلمة بكلمة (stream_event) ليظهر للمدير وهو يُكتب؛ لا يغيّر ما يراه Opus.
  '--include-partial-messages',
  '--verbose',
  '--max-turns', String(maxTurns || 30),
  '--no-session-persistence',
]

/**
 * تسخين مسبق: يشغّل Claude Code بنفس إعدادات الرد التالي (نفس التعليمات والأدوات وملف MCP) ليحمّل نفسه ويصل
 * خادم الأدوات، وينتظر السؤال على stdin. لا يُرسل شيء لـ Opus قبل وصول السؤال. يوفّر 3–4 ثوانٍ من كل رد.
 */
function prewarmAgent({ system, mcpConfigFile, allowedTools, cwd }) {
  if (!engines.claude) return null
  const proc = startClaude(engines.claude, agentArgs({ system, mcpConfigFile, allowedTools }), { cwd: cwd ?? WORK_DIR })
  proc.warmKey = JSON.stringify([engines.claude, system, mcpConfigFile, allowedTools])
  return proc
}
const discardAgent = proc => { if (proc) killTree(proc.child) }

/** stream_event من --include-partial-messages ⇒ النص الجاري: يبدأ من جديد مع كل كتلة نص، ويُفرَّغ عند استدعاء أداة. */
function partialTextReader(onText) {
  let pending = ''
  let current = ''
  return chunk => {
    pending += chunk
    const lines = pending.split(/\r?\n/)
    pending = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.includes('"stream_event"')) continue
      let event
      try { event = JSON.parse(line)?.event } catch { continue }
      if (event?.type === 'content_block_start') {
        current = ''
        if (event.content_block?.type === 'tool_use') onText('')
      } else if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta' && typeof event.delta.text === 'string') {
        current += event.delta.text
        onText(current)
      }
    }
  }
}

/** استهلاك رد Claude Code (للوحة الوكلاء): التوكن من modelUsage (تراكمي لكل الأدوار)، والتكلفة كما لو كانت عبر API. */
function claudeUsage(final) {
  if (!final) return null
  const num = value => (Number.isFinite(Number(value)) ? Number(value) : 0)
  const perModel = Object.values(final.modelUsage || {})
  const sum = key => perModel.reduce((total, item) => total + num(item?.[key]), 0)
  const usage = final.usage || {}
  return {
    input: perModel.length ? sum('inputTokens') : num(usage.input_tokens),
    output: perModel.length ? sum('outputTokens') : num(usage.output_tokens),
    cache_read: perModel.length ? sum('cacheReadInputTokens') : num(usage.cache_read_input_tokens),
    cache_write: perModel.length ? sum('cacheCreationInputTokens') : num(usage.cache_creation_input_tokens),
    cost_usd: num(final.total_cost_usd),
    turns: num(final.num_turns),
    models: Object.keys(final.modelUsage || {}),
  }
}

async function agentViaClaude({ system, text, mcpConfigFile, allowedTools, cwd, timeoutMs = PROMPT_TIMEOUT_MS, signal, warm, onText, model, maxTurns, effort }) {
  if (!engines.claude) { discardAgent(warm); throw new Error('Opus غير متاح على هذا الكمبيوتر الآن') }
  const message = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })
  const key = JSON.stringify([engines.claude, system, mcpConfigFile, allowedTools])
  // النسخة المسخّنة تُستعمل فقط إن كانت حيّة وبنفس الإعدادات بالضبط؛ وإلا تشغيل عادي.
  const ready = warm && !model && !maxTurns && !effort && warm.warmKey === key && processAlive(warm) ? warm : null
  if (warm && !ready) discardAgent(warm)
  const proc = ready ?? startClaude(engines.claude, agentArgs({ system, mcpConfigFile, allowedTools, model, maxTurns, effort }), { cwd: cwd ?? WORK_DIR })
  const result = await finishProcess(proc, { input: `${message}\n`, timeoutMs, signal, onStdout: onText ? partialTextReader(onText) : undefined })
  if (result.aborted) throw new Error('claude: stopped')
  if (result.timedOut) throw new Error('claude: timed out')
  const events = jsonLines(result.stdout)
  const final = events.filter(event => event.type === 'result').pop()
  const reply = typeof final?.result === 'string' ? final.result.trim() : ''
  if (!final || final.is_error || !reply) throw new Error(`claude: ${(reply || final?.subtype || result.stderr || `exit ${result.code}`).slice(0, 300)}`)
  const init = events.find(event => event.type === 'system' && event.subtype === 'init')
  const toolCalls = events.filter(event => event.type === 'assistant')
    .flatMap(event => event.message?.content ?? []).filter(block => block.type === 'tool_use')
  return { text: reply, model: init?.model || Object.keys(final.modelUsage || {})[0] || null, toolCalls: toolCalls.length, tools: init?.tools ?? [], calls: toolCalls, trace: agentTrace(events).filter(step => !step.say || !reply.startsWith(step.say.slice(0, 200))), usage: claudeUsage(final) }
}

/** Codex يقرأ النتيجة النهائية من أحداث --json: آخر رسالة للوكيل، ومعرّف المحادثة. */
function readCodexEvents(stdout) {
  const events = jsonLines(stdout)
  const threadId = events.find(event => event.type === 'thread.started')?.thread_id ?? null
  const messages = events.filter(event => event.type === 'item.completed' && event.item?.type === 'agent_message').map(event => event.item.text)
  const errors = events.filter(event => event.type === 'error' || event.type === 'turn.failed')
    .map(event => event.message || event.error?.message || JSON.stringify(event)).join(' | ')
  return { threadId, lastMessage: messages.pop() ?? '', errors }
}

// ---------------------------------------------------------------- وكلاء بمحركات غير Claude (نظام الوكلاء)
// نفس خادم الأدوات (agents-mcp.mjs) ونفس التعليمات؛ التعليمات تُرسل في أول الرسالة لأن هذه البرامج لا تقبل
// «تعليمات نظام» منفصلة. لا أدوات تكتب أو تشغّل أوامر: Codex بلا shell وفي وضع قراءة فقط، وGemini يُرفض له
// كل طلب إذن إلا أدوات خادم yasmin.

const agentPrompt = (system, text) => `<instructions>\n${system}\n</instructions>\n\n${text}`
const traceText = (value, max) => {
  const full = typeof value === 'string' ? value : JSON.stringify(value ?? '')
  return full.length > max ? `${full.slice(0, max)}… (${full.length} حرف)` : full
}
const mcpResultText = result => {
  if (typeof result === 'string') return result
  const content = result?.content ?? result?.Content
  if (Array.isArray(content)) return content.map(part => part?.text ?? '').join(' ')
  return JSON.stringify(result ?? '')
}

/** Codex (اشتراك ChatGPT) كوكيل: exec بلا shell ولا تطبيقات، وخادم yasmin وحده، والأدوات تُقبل بلا سؤال. */
async function agentViaCodex({ system, text, mcpServer, cwd, timeoutMs = PROMPT_TIMEOUT_MS, model, effort }) {
  if (!engines.codex) throw new Error('Codex غير متاح على هذا الكمبيوتر (غير مثبت أو غير مسجّل بحساب ChatGPT)')
  const toml = value => JSON.stringify(value)
  const reasoning = effort === 'max' ? 'xhigh' : effort || 'high'
  const args = [
    'exec', '--skip-git-repo-check', '--ephemeral', '--json', '-s', 'read-only', '-m', model,
    '-c', `model_reasoning_effort=${toml(reasoning)}`, '-c', 'approval_policy="never"',
    ...['shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use', 'computer_use', 'image_generation', 'multi_agent', 'view_image'].flatMap(name => ['--disable', name]),
    '-c', `mcp_servers.yasmin.command=${toml(mcpServer.command)}`,
    '-c', `mcp_servers.yasmin.args=${toml(mcpServer.args)}`,
    '-c', `mcp_servers.yasmin.env={${Object.entries(mcpServer.env).map(([name, value]) => `${name}=${toml(value)}`).join(',')}}`,
    '-c', 'mcp_servers.yasmin.default_tools_approval_mode="approve"',
    '-',
  ]
  const result = await run(engines.codex, args, { input: agentPrompt(system, text), cwd: cwd ?? WORK_DIR, timeoutMs })
  if (result.timedOut) throw new Error('codex: timed out')
  const events = jsonLines(result.stdout)
  const { lastMessage, errors } = readCodexEvents(result.stdout)
  const trace = []
  let toolCalls = 0
  for (const event of events) {
    if (event.type !== 'item.completed') continue
    const item = event.item ?? {}
    if (item.type === 'agent_message' && item.text?.trim()) trace.push({ say: item.text.trim().slice(0, 1000) })
    if (item.type === 'mcp_tool_call') {
      toolCalls++
      const failed = item.status === 'failed' || Boolean(item.error) || Boolean(item.result?.isError ?? item.result?.is_error)
      trace.push({
        tool: String(item.tool ?? item.name ?? ''),
        input: traceText(item.arguments ?? item.input ?? {}, TRACE_INPUT_CHARS),
        result: traceText(item.error?.message ?? mcpResultText(item.result), TRACE_RESULT_CHARS),
        ...(failed ? { error: true } : {}),
      })
    } else if (item.type && !['agent_message', 'reasoning'].includes(item.type)) {
      trace.push({ tool: `codex:${item.type}`, input: '', result: 'لم يُسمح', error: true })
    }
  }
  const reply = String(lastMessage ?? '').trim()
  if (!reply) throw new Error(`codex: ${(errors || result.stderr || `exit ${result.code}`).slice(0, 300)}`)
  const usage = events.filter(event => event.type === 'turn.completed').map(event => event.usage ?? {}).reduce((sum, item) => ({
    input: sum.input + (Number(item.input_tokens) || 0),
    output: sum.output + (Number(item.output_tokens) || 0),
    cache_read: sum.cache_read + (Number(item.cached_input_tokens) || 0),
    cache_write: sum.cache_write + (Number(item.cache_write_input_tokens) || 0),
    reasoning: sum.reasoning + (Number(item.reasoning_output_tokens) || 0),
  }), { input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0 })
  return { text: reply, model, toolCalls, trace: trace.filter(step => !step.say || !reply.startsWith(step.say.slice(0, 200))), usage: { ...usage, models: [model] } }
}

/**
 * Gemini عبر Antigravity CLI (اشتراك Google) كوكيل: بروتوكول ACP على stdin/stdout (agy acp).
 * مستوى التفكير = نسخة الموديل (gemini-4-hydrogen-low|medium|high|xhigh). لا --dangerously-skip-permissions:
 * كل طلب إذن يُرد عليه هنا، ويُقبل فقط إن كان أداة من خادم yasmin.
 */
async function agentViaGemini({ system, text, mcpServer, cwd, timeoutMs = PROMPT_TIMEOUT_MS, model, effort }) {
  if (!engines.gemini) throw new Error('Gemini (Antigravity CLI) غير مثبت على هذا الكمبيوتر')
  const variant = effort === 'max' ? 'xhigh' : effort || 'high'
  const wanted = /-(low|medium|high|xhigh)$/.test(model) ? model : `${model}-${variant}`
  const proc = startProcess(engines.gemini, ['acp', '--disable-telemetry'], { cwd: cwd ?? WORK_DIR })
  const waits = new Map()
  let nextId = 0
  let buffer = ''
  let current = ''
  let lastSaid = ''
  const steps = new Map()
  const order = []
  const say = () => { if (current.trim()) { lastSaid = current.trim(); order.push({ say: lastSaid.slice(0, 1000) }) } current = '' }
  const write = message => { try { proc.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`) } catch { /* انتهى */ } }
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++nextId
    waits.set(id, { resolve, reject })
    write({ id, method, params })
  })
  const isYasmin = call => {
    const raw = call?.rawInput ?? call?.args ?? {}
    return call?.name === 'call_mcp_tool' && String(raw.ServerName ?? '') === 'yasmin'
  }
  proc.listeners.add(chunk => {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (!line) continue
      let message
      try { message = JSON.parse(line) } catch { continue }
      if (message.id !== undefined && !message.method && waits.has(message.id)) {
        const wait = waits.get(message.id)
        waits.delete(message.id)
        if (message.error) wait.reject(new Error(`gemini: ${message.error.message ?? JSON.stringify(message.error)}`.slice(0, 400)))
        else wait.resolve(message.result)
        continue
      }
      if (message.method === 'session/request_permission') {
        const allow = isYasmin(message.params?.toolCall)
        const options = message.params?.options ?? []
        const option = options.find(item => item.kind === (allow ? 'allow_once' : 'reject_once')) ?? options.find(item => /reject|deny/.test(item.kind ?? item.optionId)) ?? options[0]
        write({ id: message.id, result: allow || option ? { outcome: { outcome: 'selected', optionId: option?.optionId } } : { outcome: { outcome: 'cancelled' } } })
        continue
      }
      if (message.method && message.id !== undefined) { write({ id: message.id, error: { code: -32601, message: 'not supported' } }); continue }
      if (message.method !== 'session/update') continue
      const update = message.params?.update ?? {}
      if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') current += update.content.text ?? ''
      else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        if (!steps.has(update.toolCallId)) { say(); const step = { id: update.toolCallId }; steps.set(update.toolCallId, step); order.push(step) }
        const step = steps.get(update.toolCallId)
        const raw = update.rawInput ?? update.args ?? step.raw
        step.raw = raw
        step.name = update.name ?? step.name
        step.status = update.status ?? step.status
        if (update.rawOutput !== undefined) step.output = update.rawOutput
      }
    }
  })
  const timer = setTimeout(() => killTree(proc.child), timeoutMs)
  try {
    await send('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
    const session = await send('session/new', {
      cwd: cwd ?? WORK_DIR,
      mcpServers: [{ name: 'yasmin', command: mcpServer.command, args: mcpServer.args, env: Object.entries(mcpServer.env).map(([name, value]) => ({ name, value: String(value) })) }],
    })
    const sessionId = session?.sessionId
    if (!sessionId) throw new Error('gemini: no session')
    let usedModel = session?.models?.currentModelId ?? null
    const available = (session?.models?.availableModels ?? []).map(item => item.modelId ?? item.id).filter(Boolean)
    if (usedModel !== wanted) {
      if (available.length && !available.includes(wanted)) throw new Error(`gemini: الموديل ${wanted} غير متاح (المتاح: ${available.join('، ')})`)
      await send('session/set_model', { sessionId, modelId: wanted })
      usedModel = wanted
    }
    const result = await send('session/prompt', { sessionId, prompt: [{ type: 'text', text: agentPrompt(system, text) }] })
    say()
    const reply = (current.trim() || lastSaid).trim()
    const trace = order.map(step => {
      if (step.say !== undefined) return step
      const raw = step.raw ?? {}
      const yasmin = step.name === 'call_mcp_tool' && raw.ServerName === 'yasmin'
      return {
        tool: yasmin ? String(raw.ToolName ?? '') : `gemini:${step.name ?? '?'}`,
        input: traceText(yasmin ? raw.Arguments ?? {} : raw, TRACE_INPUT_CHARS),
        // ما ليس من أدوات yasmin لا تُحفظ نتيجته (قد يكون قراءة ملف محلي).
        result: yasmin ? traceText(mcpResultText(step.output), TRACE_RESULT_CHARS) : '',
        ...(step.status === 'failed' ? { error: true } : {}),
      }
    }).filter(step => !step.say || !reply.startsWith(step.say.slice(0, 200)))
    if (!reply) throw new Error(`gemini: لا رد (${result?.stopReason ?? '?'}) ${proc.stderr.slice(-200)}`)
    const usage = result?.usage ?? {}
    return {
      text: reply, model: usedModel, toolCalls: order.filter(step => step.say === undefined && step.name === 'call_mcp_tool').length, trace,
      usage: {
        input: Number(usage.inputTokens) || 0, output: Number(usage.outputTokens) || 0, cache_read: Number(usage.cachedReadTokens) || 0,
        cache_write: Number(usage.cachedWriteTokens) || 0, reasoning: Number(usage.thoughtTokens) || 0, models: [usedModel],
      },
    }
  } catch (error) {
    if (proc.child.exitCode !== null || proc.child.signalCode !== null || proc.child.killed) {
      const tail = proc.stderr.trim().slice(-300)
      throw new Error(`gemini: ${proc.child.killed ? 'timed out' : 'exited'}${tail ? ` — ${tail}` : ''}`)
    }
    throw error
  } finally {
    clearTimeout(timer)
    for (const wait of waits.values()) wait.reject(new Error('gemini: closed'))
    waits.clear()
    killTree(proc.child)
  }
}

/** المحركات المتاحة لنظام الوكلاء على هذا الكمبيوتر (للوحة). */
const agentEngineNames = () => [engines.claude && 'claude', engines.codex && 'codex', engines.gemini && 'gemini'].filter(Boolean)

/** بديل: Codex (اشتراك ChatGPT) يكتب الوصف حين لا يتوفر Claude. */
async function promptViaCodex(spec, files) {
  const list = spec.images.map((image, index) => `Image ${index + 1} — ${image.label}`).join('\n')
  const task = [
    spec.instructions,
    '---',
    spec.material,
    list,
    '---',
    `Do not generate any image, do not run commands, do not edit files.\n\n${spec.tagFormat}`,
  ].join('\n\n')
  const args = ['exec', '--skip-git-repo-check', '-s', 'read-only', '--json', '--disable', 'image_generation']
  for (const file of files) args.push('-i', file)
  args.push('-')
  const result = await run(engines.codex, args, { input: task, cwd: WORK_DIR, timeoutMs: PROMPT_TIMEOUT_MS })
  const { lastMessage, errors } = readCodexEvents(result.stdout)
  if (result.timedOut) throw new Error('codex prompt: timed out')
  const parsed = lib.parseDressPromptReply(lastMessage)
  if (!parsed) throw new Error(`codex prompt: ${(errors || lastMessage || result.stderr || `exit ${result.code}`).slice(0, 300)}`)
  return parsed
}

/** صور في صورة واحدة جنبًا إلى جنب (بالارتفاع نفسه). */
async function sideBySide(files, out) {
  const HEIGHT = 1024
  const GAP = 24
  const tiles = await Promise.all(files.map(file => sharp(file).resize({ height: HEIGHT }).jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true })))
  const width = tiles.reduce((sum, tile) => sum + tile.info.width, 0) + GAP * (tiles.length - 1)
  let left = 0
  const composite = tiles.map(tile => { const item = { input: tile.data, left, top: 0 }; left += tile.info.width + GAP; return item })
  await sharp({ create: { width, height: HEIGHT, channels: 3, background: '#ffffff' } })
    .composite(composite).resize({ width: Math.min(width, 3072), withoutEnlargement: true }).jpeg({ quality: 88 }).toFile(out)
}

/**
 * أدوات الرسم تقبل عددًا محدودًا من الصور المرجعية (Codex وGrok: 5، Gemini: 3).
 * إن زادت الصور: mergeSketches يدمج رسمتي الأمام والخلف أولًا في صورة واحدة، ثم يُدمج ما زاد عن الحد
 * (المراجع في الآخر دائمًا) في صورة واحدة، مع جملة تشرح للنموذج أي جزء يقابل أي «Image N» في الوصف.
 * tag يفصل ملفات كل محرّك لأن المحرّكات تعمل معًا في المجلد نفسه.
 */
async function packImages(images, files, dir, { max, mergeSketches = false, tag }) {
  let groups = images.map((_, index) => [index])
  if (groups.length > max && mergeSketches && images.length >= 2 && /sketch/i.test(images[0].label) && /sketch/i.test(images[1].label)) {
    groups = [[0, 1], ...groups.slice(2)]
  }
  if (groups.length > max) groups = [...groups.slice(0, max - 1), groups.slice(max - 1).flat()]
  const packed = []
  const legend = []
  // رقم الصورة كما في الوصف (Image N)، حتى لو أُسقطت صور قبلها.
  const number = index => images[index].number ?? index + 1
  for (const [position, group] of groups.entries()) {
    if (group.length === 1) {
      packed.push(files[group[0]])
      legend.push(`attached image ${position + 1} = Image ${number(group[0])} (${images[group[0]].label})`)
      continue
    }
    const out = path.join(dir, `${tag}-pack-${position + 1}.jpg`)
    await sideBySide(group.map(index => files[index]), out)
    packed.push(out)
    legend.push(`attached image ${position + 1} = a side-by-side collage of ${group.map(index => `Image ${number(index)} (${images[index].label})`).join(', ')}, from left to right`)
  }
  return { files: packed, legend: legend.join('; ') }
}

/** يرفض الصور غير العرضية (المطلوب صورة 3:2 فيها الخلف يسارًا والأمام يمينًا). */
async function checkLandscape(engine, file) {
  const meta = await sharp(file).metadata()
  if (!meta.width || !meta.height || meta.width < meta.height * 1.2) throw new Error(`${engine} image: not landscape (${meta.width}x${meta.height})`)
  return { file, width: meta.width, height: meta.height }
}

/** Codex يرسم الصورة بأداة توليد الصور (اشتراك ChatGPT) بالصور المرجعية نفسها وبالترتيب نفسه. */
async function imageViaCodex(prompt, images, files, dir, rules = lib.DRESS_IMAGE_STRICT_RULES) {
  const packed = await packImages(images, files, dir, { max: 5, tag: 'codex' })
  const task = [
    'Use your image generation tool to create exactly ONE image from the PROMPT below.',
    `The attached images are, in order: ${packed.legend}. Pass them as reference images to the image generation.`,
    'Pass the PROMPT to the image generation tool word for word: do not shorten, summarise, rephrase, soften or add to it.',
    `It is a binding specification: ${rules}`,
    'Landscape 3:2 output (1536x1024). Do not run any shell commands, do not edit files, do not ask questions.',
    'When done, reply with the saved image path only.',
    '',
    'PROMPT:',
    prompt,
  ].join('\n')
  const args = ['exec', '--skip-git-repo-check', '-s', 'read-only', '--json']
  for (const file of packed.files) args.push('-i', file)
  args.push('-')
  const result = await run(engines.codex, args, { input: task, cwd: WORK_DIR, timeoutMs: IMAGE_TIMEOUT_MS })
  const { threadId, lastMessage, errors } = readCodexEvents(result.stdout)
  if (result.timedOut) throw new Error('codex image: timed out')
  const dirs = [
    threadId && path.join(os.homedir(), '.codex', 'generated_images', threadId),
  ].filter(Boolean)
  let file = null
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue
    const pngs = fs.readdirSync(dir).filter(name => /\.(png|jpe?g|webp)$/i.test(name))
      .map(name => path.join(dir, name)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    if (pngs.length) { file = pngs[0]; break }
  }
  if (!file) {
    const said = lastMessage.trim().replace(/^["']|["']$/g, '')
    if (said && fs.existsSync(said)) file = said
  }
  if (!file) throw new Error(`codex image: no image (${(errors || lastMessage || result.stderr || `exit ${result.code}`).slice(0, 300)})`)
  return checkLandscape('codex', file)
}

/** أحدث ملف صورة بهذا الاسم (أو أي صورة أحدث من since) داخل مجلد، بعمق محدود. */
function findImageFile(root, { name, since, depth = 6 }) {
  let best = null
  const walk = (dir, level) => {
    if (level > depth || !fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full, level + 1); continue }
      if (!/\.(png|jpe?g|webp)$/i.test(entry.name)) continue
      if (name && entry.name !== name) continue
      const mtime = fs.statSync(full).mtimeMs
      if (since && mtime < since) continue
      if (!best || mtime > best.mtime) best = { file: full, mtime }
    }
  }
  walk(root, 0)
  return best?.file ?? null
}

/** مسار صورة موجود فعلًا داخل نص رد الوكيل. */
function pathInText(text) {
  for (const match of String(text).matchAll(/[A-Za-z]:[\\/][^\s"'`<>|*?]+?\.(?:png|jpe?g|webp)/gi)) {
    const candidate = match[0].replace(/\\\\/g, '\\')
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

const DRAW_VERBATIM = 'Do not shorten, summarise, rephrase, soften or add anything to the PROMPT.'

/**
 * Grok Build (اشتراك SuperGrok): أداة image_edit تقبل الصور المرجعية بمساراتها.
 * الصلاحية لأداة الرسم وحدها (dontAsk + allow image_edit)، لا أوامر ولا ملفات.
 */
async function imageViaGrok(prompt, images, files, dir, rules = lib.DRESS_IMAGE_STRICT_RULES) {
  const packed = await packImages(images, files, dir, { max: 5, tag: 'grok' })
  const filename = `dress-${randomUUID().slice(0, 8)}.jpg`
  const instruction = [
    'Call the image_edit tool exactly ONCE and nothing else. Do not ask questions.',
    `image: ${JSON.stringify(packed.files)}`,
    'aspect_ratio: "3:2"',
    `filename: "${filename}"`,
    `prompt: this line first — "Reference images, in order: ${packed.legend}." — then the PROMPT between <PROMPT> and </PROMPT>, word for word. ${DRAW_VERBATIM}`,
    `It is a binding specification: ${rules}`,
    'When the tool returns, reply with only the saved file path.',
    '<PROMPT>', prompt, '</PROMPT>',
  ].join('\n')
  const args = [
    '--no-auto-update', '-p', instruction,
    '--tools', 'image_edit', '--allow', 'image_edit', '--permission-mode', 'dontAsk',
    '--output-format', 'json', '--no-memory', '--no-subagents', '--max-turns', '4', '--cwd', dir,
  ]
  const started = Date.now()
  const result = await run(engines.grok, args, { cwd: dir, timeoutMs: IMAGE_TIMEOUT_MS })
  if (result.timedOut) throw new Error('grok image: timed out')
  let reply = ''
  let sessionId = null
  try {
    const json = JSON.parse(result.stdout.slice(result.stdout.indexOf('{')))
    reply = json.text ?? ''
    sessionId = json.sessionId ?? null
  } catch { reply = result.stdout }
  // Grok قد يتجاهل filename ويرد بمسار نسبي (images/1.jpg) داخل مجلد جلسته: ~/.grok/sessions/<cwd>/<sessionId>/images/.
  const sessions = path.join(os.homedir(), '.grok', 'sessions')
  const sessionDir = sessionId && fs.existsSync(sessions)
    ? fs.readdirSync(sessions).map(cwd => path.join(sessions, cwd, sessionId)).find(candidate => fs.existsSync(candidate))
    : null
  const file = pathInText(reply)
    ?? (sessionDir && findImageFile(sessionDir, { since: started - 5_000 }))
    ?? findImageFile(sessions, { name: filename })
  if (!file) throw new Error(`grok image: no image (${(reply || result.stderr || `exit ${result.code}`).slice(0, 300)})`)
  return checkLandscape('grok', file)
}

/**
 * Gemini عبر Antigravity CLI (اشتراك Google AI Pro): الوكيل الفرعي image-generator يستدعي generate_image.
 * الأداة تقبل 3 صور مرجعية فقط؛ تُدمج الرسمتان في صورة واحدة أولًا.
 */
async function imageViaGemini(prompt, images, files, dir, rules = lib.DRESS_IMAGE_STRICT_RULES) {
  const packed = await packImages(images, files, dir, { max: 3, mergeSketches: true, tag: 'gemini' })
  const started = Date.now()
  const instruction = [
    'Invoke the image-generator subagent exactly once, and nothing else. It must call generate_image exactly once:',
    `- reference images (absolute paths, in this order): ${packed.files.join(' ; ')}`,
    `- what each reference image is: ${packed.legend}`,
    '- landscape 3:2 output, the highest-quality image model available',
    `- the image prompt is the PROMPT between <PROMPT> and </PROMPT>, word for word. ${DRAW_VERBATIM}`,
    `It is a binding specification: ${rules}`,
    'When it finishes, reply with only the absolute path of the generated image file exactly as the tool reports it.',
    '<PROMPT>', prompt, '</PROMPT>',
  ].join('\n')
  const args = ['-p', instruction, '--output-format', 'json', '--print-timeout', `${Math.round(IMAGE_TIMEOUT_MS / 60_000)}m`]
  const result = await run(engines.gemini, args, { cwd: dir, timeoutMs: IMAGE_TIMEOUT_MS + 30_000 })
  if (result.timedOut) throw new Error('gemini image: timed out')
  let reply = ''
  try { const json = JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))); reply = `${json.response ?? ''} ${json.error ?? ''}` } catch { reply = result.stdout }
  const file = pathInText(reply) ?? findImageFile(path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'), { since: started })
  if (!file) throw new Error(`gemini image: no image (${(reply || result.stderr || `exit ${result.code}`).slice(0, 300)})`)
  return checkLandscape('gemini', file)
}

/**
 * محرّكات الـ API المدفوعة عبر OpenRouter (OPENROUTER_API_KEY): نفس وصف أوبوس ونفس الصور بترتيبها (Image 1، 2، …)،
 * بلا تجميع ولا وكيل وسيط. google = Nano Banana من جوجل، openai = gpt-image. التكلفة على رصيد OpenRouter لا الاشتراكات.
 */
const API_IMAGE_MODELS = {
  google: () => ENV.AI_BRIDGE_GOOGLE_IMAGE_MODEL || 'google/gemini-nano-banana-3',
  openai: () => ENV.AI_BRIDGE_OPENAI_IMAGE_MODEL || lib.DRESS_IMAGE_MODEL,
}

function apiImageEngine(name) {
  return async function imageViaApi(prompt, images, files, dir) {
    const model = API_IMAGE_MODELS[name]()
    // إن أُسقطت صور، تتغير مواقعها؛ سطر تعريف يربط كل مرجع برقمه في الوصف.
    const renumbered = images.some((image, index) => (image.number ?? index + 1) !== index + 1)
    const legend = images.map((image, index) => `reference ${index + 1} = Image ${image.number ?? index + 1} (${image.label})`).join('; ')
    const body = {
      model, prompt: renumbered ? `Reference images, in order: ${legend}.\n\n${prompt}` : prompt, aspect_ratio: '3:2', n: 1,
      input_references: images.map(image => ({ type: 'image_url', image_url: { url: image.data } })),
      ...(name === 'openai' ? { quality: 'high', output_format: 'jpeg', output_compression: 92 } : {}),
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS)
    let raw = ''
    let status = 0
    try {
      const response = await fetch('https://openrouter.ai/api/v1/images', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ENV.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json', 'X-Title': 'Yasmin Al-Sham dress image (bridge)' },
        body: JSON.stringify(body), signal: controller.signal,
      })
      status = response.status
      raw = await response.text()
    } catch (error) {
      throw new Error(`${name} image: ${controller.signal.aborted ? 'timed out' : String(error.message || error)}`)
    } finally { clearTimeout(timer) }
    if (status < 200 || status >= 300) throw new Error(`${name} image: HTTP ${status} ${raw.slice(0, 200)}`)
    let data = null
    try { data = JSON.parse(raw) } catch { /* يقع أدناه */ }
    const b64 = data?.data?.[0]?.b64_json
    if (typeof b64 !== 'string' || b64.length < 1000) throw new Error(`${name} image: no image (${raw.slice(0, 200)})`)
    // خارج مجلد العمل لأن generate يحذفه قبل الرفع (مثل مجلدات ~/.codex و~/.grok)؛ ما مضى عليه يوم يُحذف.
    const outDir = path.join(WORK_DIR, 'api-images')
    fs.mkdirSync(outDir, { recursive: true })
    for (const old of fs.readdirSync(outDir)) {
      const oldFile = path.join(outDir, old)
      try { if (Date.now() - fs.statSync(oldFile).mtimeMs > 86_400_000) fs.rmSync(oldFile, { force: true }) } catch { /* تجاهل */ }
    }
    const file = path.join(outDir, `${name}-${randomUUID()}.jpg`)
    await sharp(Buffer.from(b64, 'base64')).flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toFile(file)
    log('api image', name, model, `cost ${data?.usage?.cost ?? '?'}`)
    return checkLandscape(name, file)
  }
}

/**
 * Google Flow (اشتراك جوجل، Nano Banana 3، 3:2، 2K، تفكير مرتفع) بقيادة واجهته في نافذة كروم خاصة: flow-image.mjs.
 * النص كما جُرّب في مقارنة 2026-12-10 (reports/codex-vs-nano-banana-3-2026-12-10): سطر النسبة، ثم تعريف المراجع إن تغيّرت أرقامها، ثم وصف أوبوس حرفيًا.
 * طلب واحد في كل مرة داخل Flow؛ Codex يرسم في الوقت نفسه.
 */
const flowEngine = createFlowEngine({ env: ENV, log })
async function imageViaFlow(prompt, images, files) {
  const renumbered = images.some((image, index) => (image.number ?? index + 1) !== index + 1)
  const legend = images.map((image, index) => `reference ${index + 1} = Image ${image.number ?? index + 1} (${image.label})`).join('; ')
  const text = `Generate ONE landscape 3:2 image.\n\n${renumbered ? `Reference images, in order: ${legend}.\n\n` : ''}${prompt}`
  const file = await flowEngine.draw(text, files, IMAGE_TIMEOUT_MS)
  return checkLandscape('flow', file)
}

const IMAGE_ENGINES = { codex: imageViaCodex, flow: imageViaFlow, grok: imageViaGrok, gemini: imageViaGemini, google: apiImageEngine('google'), openai: apiImageEngine('openai') }

/** رسالة عربية مفهومة للنافذة، والتفاصيل التقنية تبقى في السجل. */
function friendlyError(error) {
  const text = String(error?.message || error)
  // مثال حقيقي من Claude Code (2026-11-28): «You're out of extra usage · resets 5:30pm (Asia/Riyadh)».
  if (/usage limit|out of (extra )?usage|rate limit|quota|limit reached|too many requests|429/i.test(text)) {
    const reset = /resets ([^()·|]+?)\s*(\(|$|\|)/i.exec(text)?.[1]?.trim()
    return `وصلتِ إلى حد الاشتراك مؤقتًا على الكمبيوتر${reset ? ` (يتجدد ${reset})` : ''}؛ استخدمي التوليد المدفوع أو جرّبي لاحقًا`
  }
  if (/not landscape/.test(text)) return 'رسم ChatGPT صورة غير عرضية؛ أعيدي المحاولة'
  if (/attachments|مرفقات/i.test(text)) return 'عدد الصور المرسلة أكبر مما يقبله ChatGPT؛ قلّلي الصور المرجعية وأعيدي المحاولة'
  if (/timed out/.test(text)) return 'تأخر التوليد على الكمبيوتر كثيرًا؛ أعيدي المحاولة'
  if (/safety|moderation|policy|refus/i.test(text)) return 'رفض الذكاء الاصطناعي هذا الطلب؛ جرّبي صورًا مرجعية أخرى'
  return 'تعذّر التوليد على الكمبيوتر؛ أعيدي المحاولة أو استخدمي التوليد المدفوع'
}

// ---------------------------------------------------------------- خط التوليد

/** يحوّل صور المهمة إلى ملفات JPEG مرقّمة (لـ Codex) بنفس ترتيب labelledImages. */
async function writeImageFiles(images, dir) {
  fs.mkdirSync(dir, { recursive: true })
  const files = []
  for (const [index, image] of images.entries()) {
    const buffer = Buffer.from(image.data.split(',')[1], 'base64')
    const name = `${index + 1}-${image.label.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-+$/, '')}.jpg`
    const file = path.join(dir, name)
    await sharp(buffer).flatten({ background: '#ffffff' }).jpeg({ quality: 90 }).toFile(file)
    files.push(file)
  }
  return files
}

/** الخط الكامل لمهمة واحدة. onStage يُستدعى عند كل مرحلة، وshouldStop للتوقف إن أُلغيت المهمة. */
async function generate(input, { onStage = async () => {}, shouldStop = async () => false, promptOnly = false, imageEngines = ['codex'] } = {}) {
  // تصميم جديد أو «تعديل بالذكاء الاصطناعي»: الصور والتعليمات وقواعد الرسم من lib.dressTask.
  const task = lib.dressTask(input)
  const images = task.images
  const dir = path.join(WORK_DIR, randomUUID())
  try {
    const files = await writeImageFiles(images, dir)
    let prompt = null
    let analysis = ''
    let promptEngine = null
    let useImages = []
    let fabricImage
    const failures = []
    for (const name of engines.promptEngines) {
      await onStage('prompt', name)
      try {
        const reply = name === 'claude' ? await promptViaClaude(task) : await promptViaCodex(task, files)
        prompt = reply.prompt
        analysis = reply.analysis
        useImages = reply.useImages ?? []
        fabricImage = reply.fabricImage
        promptEngine = name === 'claude' ? `claude:${reply.model || ENV.AI_BRIDGE_CLAUDE_MODEL || 'opus'}` : 'codex'
        if (name === 'claude') log('prompt model', reply.model || 'unknown')
        break
      } catch (error) {
        failures.push(String(error.message || error))
        log('prompt engine failed', name, String(error.message || error).slice(0, 300))
      }
    }
    if (!prompt) throw new Error(failures.join(' | ') || 'no prompt engine available')
    // تصميم جديد: قواعد الرسم تتبع سطر «Train» في المواصفة (بلا ذيل / ذيل مطلوب)، وتُصحَّح داخل الوصف إن نسخ الكاتب النسخة الخطأ.
    let strictRules = task.strictRules
    let hasTrain = null
    if (task.kind === 'design') {
      const final = lib.finalizeDressPrompt(prompt)
      prompt = final.prompt
      strictRules = final.strictRules
      hasTrain = final.hasTrain
    }
    // بلا صورة قماش: القماش في الصورة تقريبي (تُحمل العلامة في اسم ملف الصورة).
    const approxFabric = lib.fabricIsApproximate(input, fabricImage)
    if (promptOnly) return { prompt, analysis, promptEngine, imageEngine: null, imageFile: null, hasTrain, approxFabric }
    if (await shouldStop()) return null
    // الوصف والتحليل يُحفظان قبل الرسم، حتى يبقيا للتشخيص لو فشل الرسم.
    if (!imageEngines.length) throw new Error('no image engine available')
    // الصور التي طلبها الكاتب لمحرّك الرسم (مهم في «التوليد السريع»: صور القياسات والمكرر لا تُرسل ولا تُجمّع).
    // تحتفظ كل صورة برقمها الأصلي (Image N) لأن الوصف يشير إليها به. الرسمات تُرسل دائمًا.
    const chosen = lib.selectDrawImages(images, useImages)
    const chosenFiles = chosen.map(image => files[image.number - 1])
    await onStage('image', imageEngines.join('+'), { prompt, analysis, promptEngine, useImages: chosen.map(image => image.number), hasTrain, approxFabric })
    // الوصف نفسه لكل المحرّكات، والرسم كله في الوقت نفسه.
    const drawings = await Promise.all(imageEngines.map(async name => {
      const began = Date.now()
      try {
        const image = await IMAGE_ENGINES[name](prompt, chosen, chosenFiles, dir, strictRules)
        return { engine: name, file: image.file, seconds: Math.round((Date.now() - began) / 1000) }
      } catch (error) {
        log('image engine failed', name, String(error?.message || error).slice(0, 300))
        return { engine: name, error: String(error?.message || error), seconds: Math.round((Date.now() - began) / 1000) }
      }
    }))
    const ok = drawings.filter(item => item.file)
    if (!ok.length) throw new Error(drawings.map(item => item.error).join(' | '))
    return { prompt, analysis, promptEngine, imageEngine: ok[0].engine, imageFile: ok[0].file, drawings, hasTrain, approxFabric }
  } finally {
    // الصور المرسومة تُحفظ في مجلدات كل أداة (~/.codex، ~/.grok، ~/.gemini)، لا في مجلد العمل.
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------- قاعدة البيانات

function supabaseClient() {
  const url = ENV.NEXT_PUBLIC_SUPABASE_URL
  const key = ENV.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing in .env.local')
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: netFetch } })
}

/** مكتبة إشعارات الهاتف (من اعتماديات المشروع)؛ null إن لم تكن مثبتة. */
function loadWebPush() {
  try { return require('web-push') } catch { return null }
}

/** تجربة التقرير اليومي بلا كتابة في القاعدة ولا إشعار: يطبع الأرقام والملخص. */
async function dailyReportRun() {
  await detectEngines()
  const reporter = await createDailyReporter({ root: ROOT, db: supabaseClient(), env: ENV, host: HOST, log, askOpus: textViaClaude, webpush: null })
  const { facts, summary, model, note } = await reporter.build(reporter.lib.riyadhNow().date)
  console.log(JSON.stringify(facts, null, 2))
  console.log('\n— العنوان —\n' + reporter.lib.dailyReportHeadline(facts))
  console.log('\n— الملخص —\n' + (summary ? `${summary}\n(${model})` : note))
}

/** تجربة أسئلة الجودة بلا كتابة في القاعدة: تعديل حقيقي يُفرز ثم يُقيَّم جواب تجريبي، ويُطبع الكل. */
async function qualityDryRun(alterationNumber, sampleAnswer) {
  await detectEngines()
  const { createQualityJobs } = await import('./quality-jobs.mjs')
  const quality = await createQualityJobs({ db: supabaseClient(), log, askOpus: textViaClaude })
  const result = await quality.dryRun(alterationNumber, sampleAnswer)
  console.log('— المادة —\n' + result.text)
  console.log('\n— الفرز —\n' + JSON.stringify(result.triage, null, 2))
  console.log('\n— القرار —\n' + JSON.stringify(result.decision))
  console.log('\n— جواب تجريبي —\n' + result.answer)
  console.log('\n— تقييم الجواب —\n' + JSON.stringify(result.evaluation, null, 2) + `\n(${result.model})`)
}

/** «الاختبار الذكي»: ورقة اختبار لطلب واحد تُطبع؛ --write تحفظها جاهزة في quality_test_plans. */
async function qualityPlanRun(orderNumber, stage, write) {
  await detectEngines()
  const { createQualityPlans } = await import('./quality-plans.mjs')
  const plans = await createQualityPlans({ db: supabaseClient(), log, askOpus: textViaClaude })
  const result = await plans.dryRun(orderNumber, stage, { write }).catch(error => {
    if (error?.raw) console.error('— رد الموديل —\n' + String(error.raw).slice(0, 6000))
    throw error
  })
  console.log('— المادة —\n' + result.material.text)
  console.log('\n— الورقة —\n' + JSON.stringify(result.plan, null, 2) + `\n(${result.model} · ${result.seconds}s${write ? ' · محفوظة' : ''})`)
}

/** تجربة محادثة المساعد بلا كتابة في القاعدة: يطبع الرد والأدوات المستعملة والاقتراحات. */
async function assistantRun(question) {
  await detectEngines()
  const quiet = { from: () => ({ update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }) }) }
  const chat = await createAssistantChat({ root: ROOT, db: quiet, host: HOST, log, workDir: WORK_DIR, prewarmAgent, discardAgent, askAgent: async options => {
    console.log(options.warm ? 'warm: using the prewarmed Opus' : 'warm: none (cold start)')
    const reply = await agentViaClaude(options)
    console.log('tools visible:', reply.tools.join(', ') || 'NONE')
    for (const call of reply.calls) console.log('→', call.name, JSON.stringify(call.input).slice(0, 400))
    return reply
  } })
  // مثل الجسر الحقيقي: النسخة المسخّنة تُحضَّر قبل السؤال.
  chat.warmUp()
  await new Promise(resolve => setTimeout(resolve, 6000))
  const asked = Date.now()
  let firstText = 0
  let lastLength = 0
  const reply = await chat.answer({
    userName: 'تجربة', history: [], question,
    onText: text => {
      if (!firstText && text) { firstText = Date.now() - asked; console.log(`first words after ${firstText}ms`) }
      if (text.length - lastLength >= 80 || !text) { lastLength = text.length; console.log(`  …writing (${text.length} chars)`) }
    },
  })
  console.log(`reply after ${Date.now() - asked}ms`)
  console.log(`\n— الرد (${reply.model}) —\n${reply.text}`)
  console.log('\n— الاقتراحات —\n' + (reply.proposals.length ? JSON.stringify(reply.proposals, null, 2) : 'لا شيء'))
  console.log('\n— الفتح على الشاشة —\n' + (reply.screen ? JSON.stringify(reply.screen) : 'لا شيء'))
  console.log('\n— مسار العمل (يُحفظ في meta.trace) —\n' + JSON.stringify(reply.trace, null, 2).slice(0, 4000))
  console.log('\n— التذكيرات (لا تُحفظ في التجربة) —\n' + (reply.reminders?.length ? JSON.stringify(reply.reminders, null, 2) : 'لا شيء'))
  console.log('\n— الدروس (لا تُحفظ في التجربة) —\n' + (reply.lessons.length ? JSON.stringify(reply.lessons, null, 2) : 'لا شيء'))
  // النسخة المسخّنة التالية تُبقي البرنامج حيًّا؛ الخروج يقتلها (process.on('exit') في assistant-chat.mjs).
  process.exit(0)
}

async function heartbeat(db) {
  const { error } = await db.from('ai_bridge_status').upsert({
    id: 'main',
    last_seen: new Date().toISOString(),
    // drawEngines: ما يرسم كل طلب من الموقع (AI_BRIDGE_IMAGE_ENGINES المتاح منها)؛ imageEngines: كل ما هو مثبّت.
    info: { host: HOST, version: BRIDGE_VERSION, pid: process.pid, promptEngines: engines.promptEngines, imageEngine: imageEnginesFor(null)[0] ?? engines.imageEngine, imageEngines: engines.imageEngines, drawEngines: imageEnginesFor(null), agentEngines: agentEngineNames() },
  })
  if (error) log('heartbeat failed', error.message)
}

/** suffix: معلومات الصورة داخل اسم ملفها (لحظة قراءة التصميم، وعلامة «بلا صورة قماش») — src/lib/dress-image-meta.ts. */
async function uploadImage(db, file, suffix = '') {
  const jpeg = await sharp(file).flatten({ background: '#ffffff' }).jpeg({ quality: 90 }).toBuffer()
  const month = new Date().toISOString().slice(0, 7)
  const { data, error } = await db.storage.from(BUCKET).upload(`ai-dress/${month}/${randomUUID()}${suffix}.jpg`, jpeg, { contentType: 'image/jpeg', upsert: false })
  if (error || !data) throw new Error(`upload: ${error?.message}`)
  return db.storage.from(BUCKET).getPublicUrl(data.path).data.publicUrl
}

// ---------------------------------------------------------------- إرفاق الصورة بالطلب

const FINAL_FOLDER = 'ai-dress/final'
const ATTACH_SWEEP_MS = 10_000
const QUEUED_STAGE = jobsLib.QUEUED_STAGE

/** روابط صور مهمة منتهية: input_meta.images، وإلا image_url. */
function jobUrls(job) {
  const list = Array.isArray(job.input_meta?.images)
    ? job.input_meta.images.map(item => item?.url).filter(url => typeof url === 'string' && url.startsWith('https://'))
    : []
  return list.length ? list : (job.image_url ? [job.image_url] : [])
}

/** يقصّ الصورة العرضية (اليسار = الخلف واليمين = الأمام، مثل splitDressImage في src/lib/final-design.ts) ويرفع النصفين. */
async function uploadFinalHalves(db, url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`download ${response.status}`)
  const buffer = Buffer.from(await response.arrayBuffer())
  const { width = 0, height = 0 } = await sharp(buffer).metadata()
  const half = Math.floor(width / 2)
  if (!half || !height) throw new Error('image has no size')
  const month = new Date().toISOString().slice(0, 7)
  const put = async (view, left) => {
    const jpeg = await sharp(buffer).extract({ left, top: 0, width: half, height }).flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer()
    const { data, error } = await db.storage.from(BUCKET).upload(`${FINAL_FOLDER}/${month}/${randomUUID()}-${view}.jpg`, jpeg, { contentType: 'image/jpeg', upsert: false })
    if (error || !data) throw new Error(`upload ${view}: ${error?.message}`)
    return db.storage.from(BUCKET).getPublicUrl(data.path).data.publicUrl
  }
  const [front, back] = await Promise.all([put('front', width - half), put('back', 0)])
  return { front, back }
}

const hasFinalDesign = comments => Array.isArray(comments) && comments.some(comment => comment && (comment.compositeImage || comment.image))
/** تصميم نهائي رسمت أو علّقت عليه موظفة: لا يُستبدل أبدًا. */
const finalDesignEdited = comments => Array.isArray(comments) && comments.some(comment =>
  (comment?.drawings?.length ?? 0) > 0 || (comment?.annotations?.length ?? 0) > 0)

/**
 * «التصميم النهائي» (أمام وخلف) من الصورة حين لا يكون للطلب تصميم نهائي، فبدونه لا تظهر الصورة في طباعة الورشة.
 * لا يستبدل تصميمًا اعتمدته الموظفة، ولا يضيف تصميمًا لصورة حُذفت من الطلب. نفس بنية createFinalDesignFromImages.
 * replace (إعادة التوليد عند حفظ طلب تغيّر قماشه أو صوره): يستبدل تصميمًا نهائيًا موجودًا ما لم يُرسم أو يُعلَّق عليه.
 */
async function setFinalDesignIfMissing(db, orderId, url, { replace = false } = {}) {
  const readOrder = async () => {
    const { data, error } = await db.from('orders').select('final_design_comments, ai_generated_images, updated_at').eq('id', orderId).maybeSingle()
    if (error || !data) throw new Error(`read order: ${error?.message ?? 'not found'}`)
    return data
  }
  const wanted = order => (replace ? !finalDesignEdited(order.final_design_comments) : !hasFinalDesign(order.final_design_comments))
    && Array.isArray(order.ai_generated_images) && order.ai_generated_images.includes(url)
  if (!wanted(await readOrder())) return false
  const { front, back } = await uploadFinalHalves(db, url)
  const now = Date.now()
  const comments = [['front', front, 'أمام'], ['back', back, 'خلف']].map(([view, image, title], index) => ({
    id: `final_${view}_${now}_${index}`, timestamp: now, annotations: [], drawings: [], image, title, view, compositeImage: image, sourceImage: url,
  }))
  // updated_at: لا نكتب فوق تغيير حصل أثناء القصّ والرفع (تصميم اعتمدته موظفة من جهاز آخر)؛ نعيد القراءة ونحاول.
  for (let attempt = 0; attempt < 3; attempt++) {
    const order = await readOrder()
    if (!wanted(order)) return false
    const { data, error } = await db.from('orders').update({ final_design_comments: comments })
      .eq('id', orderId).eq('updated_at', order.updated_at).select('id').maybeSingle()
    if (error) throw new Error(`save final design: ${error.message}`)
    if (data) return true
  }
  return false
}

/**
 * يضيف صور المهمة إلى الطلب (بلا تكرار)، ومن صورة التصميم الأولى «التصميم النهائي» إن لم يكن للطلب واحد.
 * ثم يمسح علامة stage = 'attach' التي يضعها الموقع حين يربط طلبًا بمهمة انتهت قبل حفظه. لا يرمي أخطاء.
 */
async function attachToOrder(db, jobId, orderId, urls, { finalDesign, replaceFinal = false }) {
  let ok = true
  for (const url of urls) {
    try {
      await retryNet('append to order', async () => must(await db.rpc('ai_dress_job_append_image', { p_order_id: orderId, p_url: url }), 'append'))
    } catch (error) {
      ok = false
      log('append to order failed', orderId, String(error?.message || error).slice(0, 300))
    }
  }
  if (finalDesign && urls[0]) {
    try {
      if (await retryNet('final design', () => setFinalDesignIfMissing(db, orderId, urls[0], { replace: replaceFinal }))) log('final design set', orderId, 'job', jobId, replaceFinal ? '(regen)' : '')
    } catch (error) {
      ok = false
      log('final design failed', orderId, String(error?.message || error).slice(0, 300))
    }
  }
  const { error } = await db.from('ai_dress_jobs').update({ stage: null }).eq('id', jobId).eq('stage', 'attach')
  if (error) log('attach mark clear failed', jobId, error.message)
  return ok
}

/**
 * input_meta.attach: 'pending' من لحظة معرفة طلب المهمة حتى تنجح الإضافة والتصميم النهائي ('done').
 * إن انقطع النت طويلًا أو انقطع الجسر بينهما، تكمل الجولة (retryPendingAttach) لاحقًا. المهام الأقدم بلا العلامة لا تُلمس.
 */
async function setAttachMark(db, jobId, meta, value) {
  meta.attach = value
  await retryNet('attach mark', async () => must(await db.from('ai_dress_jobs').update({ input_meta: meta }).eq('id', jobId), 'attach mark'))
}

const ATTACH_RETRY_MS = 60_000
/** المهام التي يُرفقها الجسر الآن (حتى لا تكررها الجولة في الوقت نفسه). */
const attachingJobs = new Set()

/** جولة كل دقيقة: مهمة منتهية مربوطة بطلب وإرفاقها لم يكتمل (attach = 'pending') منذ دقيقة على الأقل، في آخر يومين. */
async function retryPendingAttach(db) {
  const since = new Date(Date.now() - 2 * 86_400_000).toISOString()
  const settled = new Date(Date.now() - 60_000).toISOString()
  const { data, error } = await db.from('ai_dress_jobs').select('id, order_id, image_url, input_meta')
    .eq('status', 'done').not('order_id', 'is', null).eq('input_meta->>attach', 'pending')
    .gte('finished_at', since).lte('finished_at', settled).limit(5)
  if (error) { log('attach retry sweep failed', error.message); return }
  for (const job of data ?? []) {
    if (attachingJobs.has(job.id)) continue
    attachingJobs.add(job.id)
    try {
      log('attach retry', job.id, 'order', job.order_id)
      const meta = { ...(job.input_meta ?? {}) }
      const ok = await attachToOrder(db, job.id, job.order_id, jobUrls(job), { finalDesign: meta.edit !== true, replaceFinal: meta.regen === true })
      if (ok) await setAttachMark(db, job.id, meta, 'done')
    } catch (error) {
      log('attach retry failed', job.id, String(error?.message || error).slice(0, 300))
    } finally {
      attachingJobs.delete(job.id)
    }
  }
}

/** مهام انتهت قبل حفظ طلبها ثم رُبطت به (stage = 'attach'): الموقع أضاف الصور، والجسر يكمل التصميم النهائي. */
async function attachLinkedJobs(db) {
  const { data, error } = await db.from('ai_dress_jobs').select('id, order_id, image_url, input_meta')
    .eq('status', 'done').eq('stage', 'attach').not('order_id', 'is', null).limit(5)
  if (error) { log('attach sweep failed', error.message); return }
  for (const job of data ?? []) {
    log('attach linked job', job.id, 'order', job.order_id)
    await attachToOrder(db, job.id, job.order_id, jobUrls(job), { finalDesign: job.input_meta?.edit !== true, replaceFinal: job.input_meta?.regen === true })
  }
}

async function processJob(db, job) {
  const started = Date.now()
  const update = patch => db.from('ai_dress_jobs').update(patch).eq('id', job.id)
  // kind: 'edit' = «تعديل بالذكاء الاصطناعي» على صورة مولّدة؛ غير ذلك توليد من التصميم.
  const input = lib.parseDressEditInput(job.input) ?? lib.parseDressImageInput(job.input)
  log('job start', job.id, job.order_id ? `order ${job.order_id}` : 'new order', lib.isDressEditInput(input) ? 'edit' : 'design')
  if (!input) {
    await update({ status: 'failed', error: 'بيانات المهمة غير صالحة', input: null, finished_at: new Date().toISOString() })
    return
  }
  const meta = { ...(job.input_meta ?? {}) }
  try {
    const result = await generate(input, {
      imageEngines: imageEnginesFor(job),
      onStage: async (stage, engine, extra) => {
        if (stage === 'prompt') await update({ stage, prompt_engine: engine })
        else if (extra?.prompt) {
          meta.analysis = extra.analysis || null
          meta.useImages = extra.useImages ?? null
          meta.hasTrain = extra.hasTrain ?? null
          meta.approxFabric = extra.approxFabric ?? false
          await update({ stage, prompt: extra.prompt, prompt_engine: extra.promptEngine, input_meta: meta })
        } else await update({ stage })
      },
      shouldStop: async () => {
        const { data } = await db.from('ai_dress_jobs').select('status').eq('id', job.id).maybeSingle()
        return data?.status === 'cancelled'
      },
    })
    if (!result) { log('job cancelled', job.id); return }
    await update({ stage: 'upload' })
    // كل صورة ناجحة تُرفع ثم تُضاف إلى صور الطلب؛ الأولى هي الأساسية (تُقصّ إلى «التصميم النهائي»).
    meta.images = []
    // اسم الملف يحمل لحظة قراءة التصميم (من جهاز الموظفة، وإلا وقت إنشاء المهمة) وعلامة «بلا صورة قماش».
    // التعديل بالذكاء الاصطناعي: وقته هو وقت طلب التعديل، ويرث علامة القماش من صورته الأصلية.
    const createdAt = Date.parse(job.created_at) || Date.now()
    const suffix = lib.dressImageNameSuffix(lib.isDressEditInput(input)
      ? { capturedAt: createdAt, approxFabric: lib.dressImageMeta(meta.sourceImage).approxFabric }
      : { capturedAt: lib.validCapturedAt(input.capturedAt) ?? createdAt, approxFabric: result.approxFabric })
    for (const drawing of result.drawings) {
      if (!drawing.file) { meta.images.push({ engine: drawing.engine, error: drawing.error.slice(0, 300), seconds: drawing.seconds }); continue }
      // انقطاع النت هنا كان يُفشل مهمة رسمت صورتها: يُعاد الرفع دقائق.
      const url = await retryNet('upload image', () => uploadImage(db, drawing.file, suffix))
      meta.images.push({ engine: drawing.engine, url, seconds: drawing.seconds })
    }
    const urls = meta.images.filter(item => item.url).map(item => item.url)
    // حفظ النتيجة يُعاد حتى ينجح (كان يفشل بصمت فتبقى المهمة «قيد التوليد» وتلغيها الموظفة وتضيع الصورة).
    await retryNet('save job result', async () => must(await update({
      status: 'done', stage: null, image_url: urls[0], prompt: result.prompt, input_meta: meta,
      prompt_engine: result.promptEngine, image_engine: meta.images.filter(item => item.url).map(item => item.engine).join('+'),
      input: null, finished_at: new Date().toISOString(),
    }), 'save job result'))
    log('job done', job.id, `${Math.round((Date.now() - started) / 1000)}s`, result.promptEngine,
      meta.images.map(item => `${item.engine}:${item.url ? 'ok' : 'failed'}:${item.seconds}s`).join(' '))
    // رقم الطلب يُقرأ بعد إنهاء المهمة: طلب جديد حُفظ أثناء التوليد يربطه الموقع بها (PATCH). إن ربطه بعد هذه القراءة
    // فالمهمة «منتهية» عنده، فيضيف الصور بنفسه ويترك التصميم النهائي لـ attachLinkedJobs. خطأ هنا لا يُفشل مهمة انتهت.
    // قراءة رقم الطلب تُعاد إن انقطع النت: قراءة فاشلة كانت تُفهم «بلا طلب» فلا تُرفق الصورة.
    attachingJobs.add(job.id)
    try {
      const orderId = (await retryNet('read job order', async () => must(await db.from('ai_dress_jobs').select('order_id').eq('id', job.id).maybeSingle(), 'read job order')))?.order_id ?? job.order_id
      if (orderId && urls.length) {
        await setAttachMark(db, job.id, meta, 'pending')
        const ok = await attachToOrder(db, job.id, orderId, urls, { finalDesign: !lib.isDressEditInput(input), replaceFinal: meta.regen === true })
        if (ok) await setAttachMark(db, job.id, meta, 'done')
      }
    } catch (error) {
      log('attach to order failed', job.id, String(error?.message || error).slice(0, 300))
    } finally {
      attachingJobs.delete(job.id)
    }
  } catch (error) {
    log('job failed', job.id, String(error?.message || error).slice(0, 500))
    try {
      await retryNet('save job failure', async () => must(await update({ status: 'failed', stage: null, error: friendlyError(error), input: null, finished_at: new Date().toISOString() }), 'save job failure'))
    } catch (saveError) {
      log('save job failure failed', job.id, String(saveError?.message || saveError).slice(0, 300))
    }
  }
}

/** مهمة بالدور (انحطت والكمبيوتر طافي) وما انربطت بطلب خلال هالمدة: الموظفة ما حفظت الطلب، فلا ترسم لحدا. */
const QUEUED_UNLINKED_MS = 2 * 60 * 60_000

/**
 * المهمة التالية: أولًا المهام اللي موظفة ناطرتها هلق، بعدين مهام الدور (stage = 'queued') الأقدم فالأحدث.
 * مهمة دور بلا طلب وأقدم من ساعتين تُلغى بدل ما تنرسم.
 */
async function nextPendingJobId(db) {
  const { data: live } = await db.from('ai_dress_jobs').select('id')
    .eq('status', 'pending').or(`stage.is.null,stage.neq.${QUEUED_STAGE}`).order('created_at').limit(1)
  if (live?.length) return live[0].id
  const { data: queued } = await db.from('ai_dress_jobs').select('id, order_id, created_at')
    .eq('status', 'pending').eq('stage', QUEUED_STAGE).order('created_at').limit(10)
  for (const job of queued ?? []) {
    if (job.order_id || Date.now() - Date.parse(job.created_at) < QUEUED_UNLINKED_MS) return job.id
    await db.from('ai_dress_jobs')
      .update({ status: 'cancelled', error: 'انتظرت بالدور وما انحفظ طلبها', input: null, finished_at: new Date().toISOString() })
      .eq('id', job.id).eq('status', 'pending')
    log('queued job dropped (no order)', job.id)
  }
  return null
}

async function claimNext(db) {
  const nextId = await nextPendingJobId(db)
  if (!nextId) return null
  const { data: claimed } = await db.from('ai_dress_jobs')
    .update({ status: 'processing', started_at: new Date().toISOString(), bridge_host: HOST })
    .eq('id', nextId).eq('status', 'pending')
    .select('id, order_id, input, input_meta, created_at, stage')
  const job = claimed?.[0] ?? null
  if (job?.stage === QUEUED_STAGE) log('queued job picked up', job.id, `waited ${Math.round((Date.now() - Date.parse(job.created_at)) / 60_000)} min`)
  return job
}

const FABRIC_SWEEP_MS = 5 * 60_000
const FABRIC_SWEEP_DAYS = 3
const OPEN_ORDER_STATUSES = new Set(['pending', 'in_progress'])

/**
 * قماش الطلب تغيّر بعد صورته (2215 و2225: الصورة انرسمت وخانة القماش فاضية، وانكتب القماش بعدين من تعديل الطلب،
 * فطلع الفستان عاجي بدل البرونزي والتفني). كل 5 دقائق: آخر صورة تصميم لطلب مفتوح انرسمت بقماش غير قماشه الحالي ⇒
 * مهمة «توليد سريع» جديدة من الطلب المحفوظ (regen: تستبدل التصميم النهائي ما لم ترسم أو تعلّق عليه موظفة).
 * ما بيلمس طلبًا آخر صورة فيه «تعديل بالذكاء الاصطناعي» (الموظفة اشتغلت عليها)، ولا يعيد لنفس القماش مرتين
 * (fabricRegenFor على المهمة)، وطلب واحد بكل جولة.
 */
async function regenChangedFabric(db) {
  const since = new Date(Date.now() - FABRIC_SWEEP_DAYS * 86_400_000).toISOString()
  const { data: jobs, error } = await db.from('ai_dress_jobs')
    .select('id, order_id, status, requested_by, created_at, input_meta')
    .not('order_id', 'is', null).gte('created_at', since).order('created_at', { ascending: false }).limit(400)
  if (error) { log('fabric sweep failed', error.message); return }
  const byOrder = new Map()
  for (const job of jobs ?? []) {
    if (!byOrder.has(job.order_id)) byOrder.set(job.order_id, [])
    byOrder.get(job.order_id).push(job)
  }
  const candidates = []
  for (const [orderId, list] of byOrder) {
    if (list.some(job => job.status === 'pending' || job.status === 'processing')) continue
    const latest = list.find(job => job.status === 'done')
    if (!latest || latest.input_meta?.edit === true || typeof latest.input_meta?.fabric !== 'string') continue
    candidates.push({ orderId, latest, tried: new Set(list.map(job => job.input_meta?.fabricRegenFor).filter(Boolean)) })
  }
  if (!candidates.length) return
  const { data: orders, error: ordersError } = await db.from('orders')
    .select('id, order_number, fabric, status, deleted_at').in('id', candidates.map(item => item.orderId))
  if (ordersError) { log('fabric sweep orders failed', ordersError.message); return }
  const byId = new Map((orders ?? []).map(order => [order.id, order]))
  for (const { orderId, latest, tried } of candidates) {
    const order = byId.get(orderId)
    if (!order || order.deleted_at || !OPEN_ORDER_STATUSES.has(order.status)) continue
    const wanted = fabricKey(order.fabric)
    if (!wanted || wanted === fabricKey(latest.input_meta.fabric) || tried.has(wanted)) continue
    const { data: full, error: readError } = await db.from('orders')
      .select('id, order_number, fabric, design_comments, design_summary_notes, images').eq('id', orderId).maybeSingle()
    if (readError || !full) { log('fabric sweep read order failed', order.order_number, readError?.message ?? 'not found'); return }
    const body = await buildOrderDressBody(full, { sharp, regen: true })
    const input = body && lib.parseDressImageInput(body)
    if (!input) { log('fabric sweep: no usable design', order.order_number); continue }
    const { data: created, error: insertError } = await db.from('ai_dress_jobs').insert({
      order_id: orderId, requested_by: latest.requested_by, via: 'bridge', status: 'pending', input,
      input_meta: { ...jobsLib.buildInputMeta(body, input), fabricRegenFor: wanted, fabricBefore: latest.input_meta.fabric },
    }).select('id').single()
    if (insertError) { log('fabric sweep insert failed', order.order_number, insertError.message); return }
    log('fabric changed after the image; regenerating', order.order_number, `«${latest.input_meta.fabric}» → «${order.fabric}»`, 'job', created.id)
    return
  }
}

// ---------------------------------------------------------------- نسخة واحدة فقط

function acquireLock() {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  if (fs.existsSync(LOCK_FILE)) {
    const pid = Number(fs.readFileSync(LOCK_FILE, 'utf8'))
    if (pid && pid !== process.pid) {
      try { process.kill(pid, 0); return false } catch { /* العملية القديمة انتهت */ }
    }
  }
  fs.writeFileSync(LOCK_FILE, String(process.pid))
  const release = () => { try { if (Number(fs.readFileSync(LOCK_FILE, 'utf8')) === process.pid) fs.rmSync(LOCK_FILE) } catch { /* */ } }
  process.on('exit', release)
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(signal, () => { release(); process.exit(0) })
  return true
}

// ---------------------------------------------------------------- الأوضاع

async function selfTest() {
  console.log('Yasmin AI bridge', BRIDGE_VERSION, 'on', HOST)
  console.log('codex.exe :', findCodex() ?? 'NOT FOUND')
  console.log('claude cli:', findClaudeCli() ?? 'NOT FOUND')
  const found = await detectEngines()
  console.log('prompt engines:', found.promptEngines.join(', ') || 'NONE')
  console.log('grok.exe  :', found.grok ?? 'NOT FOUND')
  console.log('agy.exe   :', found.gemini ?? 'NOT FOUND')
  console.log('image engines :', found.imageEngines.join(', ') || 'NONE', `(default: ${ENV.AI_BRIDGE_IMAGE_ENGINES || 'codex'})`)
  try {
    const db = supabaseClient()
    const { error } = await db.from('ai_bridge_status').select('id').limit(1)
    console.log('database      :', error ? `ERROR ${error.message} (apply migration 20261128150000?)` : 'OK')
  } catch (error) {
    console.log('database      :', String(error.message || error))
  }
  console.log('logs          :', LOG_DIR)
}

/**
 * تجربة محلية: <dir>/input.json بنفس جسم طلب الموقع ⇒ <dir>/bridge-prompt[-tag].txt و bridge-output[-tag].jpg.
 * --prompt-only: الوصف فقط (بلا رسم)، و --tag <اسم> لتجارب متعددة في المجلد نفسه.
 */
async function localRun(dir, { promptOnly = false, tag = '' } = {}) {
  await detectEngines()
  log('local run with', engines)
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'input.json'), 'utf8'))
  const input = lib.parseDressEditInput(raw) ?? lib.parseDressImageInput(raw)
  if (!input) throw new Error('input.json is not a valid dress image request')
  const started = Date.now()
  const suffix = tag ? `-${tag}` : ''
  const imageEngines = (ENV.AI_BRIDGE_IMAGE_ENGINES || 'codex').split(',').map(item => item.trim()).filter(name => engines.imageEngines.includes(name))
  const result = await generate(input, { onStage: async (stage, engine) => log('stage', stage, engine), promptOnly, imageEngines })
  fs.writeFileSync(path.join(dir, `bridge-prompt${suffix}.txt`), `${result.promptEngine}\n\n${result.prompt}`)
  fs.writeFileSync(path.join(dir, `bridge-analysis${suffix}.txt`), result.analysis || '')
  for (const drawing of result.drawings ?? []) {
    if (drawing.file) await sharp(drawing.file).jpeg({ quality: 90 }).toFile(path.join(dir, `bridge-output-${drawing.engine}${suffix}.jpg`))
    else log('local run', drawing.engine, 'failed:', drawing.error)
  }
  log('local run done', `${Math.round((Date.now() - started) / 1000)}s`, result.promptEngine, dir)
}

/**
 * تجربة الرسم وحده بوصف جاهز (بلا كاتب الوصف): <dir>/prompt.txt + الصور بأسماء «1-FRONT design sketch.jpg»، «2-…»
 * (الرقم = Image N في الوصف) ⇒ <dir>/bridge-output-<engine>[-tag].jpg. يفيد في اختبار قواعد الرسم على وصف حقيقي سابق.
 */
async function drawRun(dir, { tag = '' } = {}) {
  await detectEngines()
  const { prompt, strictRules, hasTrain } = lib.finalizeDressPrompt(fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8').trim())
  const names = fs.readdirSync(dir).filter(name => /^\d+-.+\.(jpe?g|png)$/i.test(name)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
  const images = names.map(name => ({ number: parseInt(name, 10), label: name.replace(/^\d+-/, '').replace(/\.\w+$/, '') }))
  const files = names.map(name => path.join(dir, name))
  const work = path.join(WORK_DIR, randomUUID())
  fs.mkdirSync(work, { recursive: true })
  const suffix = tag ? `-${tag}` : ''
  log('draw run', { hasTrain, images: images.map(image => `${image.number}:${image.label}`) })
  try {
    await Promise.all(imageEnginesFor(null).map(async name => {
      const began = Date.now()
      try {
        const image = await IMAGE_ENGINES[name](prompt, images, files, work, strictRules)
        await sharp(image.file).jpeg({ quality: 90 }).toFile(path.join(dir, `bridge-output-${name}${suffix}.jpg`))
        log('draw run', name, 'ok', `${Math.round((Date.now() - began) / 1000)}s`)
      } catch (error) {
        log('draw run', name, 'failed:', String(error?.message || error).slice(0, 300))
      }
    }))
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

async function main() {
  if (!acquireLock()) {
    log('another bridge is already running; exiting')
    process.exit(3)
  }
  // الجسر كان يتوقف فجأة بلا أثر بالسجل (3 مرات يوم 2026-12-12، منها أثناء توليد 2208). خطأ وعد غير ملتقط
  // (غالبًا انقطاع نت داخل مهمة دورية) كان يُنهي Node كله: يُسجَّل الآن ويستمر الجسر. الخطأ غير الملتقط
  // المتزامن يُسجَّل ثم يخرج، فيعيد run-bridge.cmd التشغيل وترجع مهمته للدور.
  process.on('unhandledRejection', error => log('unhandled rejection (bridge keeps running)', String(error?.stack || error?.message || error).slice(0, 600)))
  process.on('uncaughtException', error => {
    log('CRASH uncaught exception', String(error?.stack || error?.message || error).slice(0, 800))
    process.exit(1)
  })
  const db = supabaseClient()
  await detectEngines()
  log('bridge started', { version: BRIDGE_VERSION, host: HOST, promptEngines: engines.promptEngines, imageEngine: engines.imageEngine })
  if (!engines.imageEngine) log('WARNING: no image engine — the site will show the computer as offline until Codex is logged in')

  // مهام بقيت «قيد التوليد» من تشغيل سابق انقطع على هذا الكمبيوتر: ترجع للدور مرة واحدة (مدخلاتها ما زالت محفوظة)،
  // بدل «فشل» لا يعيده أحد (2208 يوم 2026-12-12). مهمة انقطعت مرتين، أو بلا مدخلات، تفشل كما كانت.
  try {
    const stuck = await retryNet('read interrupted jobs', async () => must(await db.from('ai_dress_jobs')
      .select('id, input, input_meta').eq('status', 'processing').eq('bridge_host', HOST), 'read interrupted jobs'), { tries: 4 }) ?? []
    for (const job of stuck) {
      const meta = { ...(job.input_meta ?? {}) }
      const requeued = Number(meta.requeued) || 0
      if (job.input && requeued < 1) {
        meta.requeued = requeued + 1
        const { error } = await db.from('ai_dress_jobs')
          .update({ status: 'pending', stage: null, started_at: null, bridge_host: null, input_meta: meta })
          .eq('id', job.id).eq('status', 'processing')
        log('interrupted job requeued', job.id, error ? `FAILED ${error.message}` : '')
      } else {
        await db.from('ai_dress_jobs')
          .update({ status: 'failed', stage: null, error: 'توقف الكمبيوتر أثناء التوليد؛ أعيدي المحاولة', input: null, finished_at: new Date().toISOString() })
          .eq('id', job.id).eq('status', 'processing')
        log('interrupted job failed', job.id)
      }
    }
  } catch (error) {
    log('interrupted jobs check failed', String(error?.message || error).slice(0, 300))
  }

  await heartbeat(db)
  setInterval(() => { void heartbeat(db) }, HEARTBEAT_MS)
  setInterval(() => { void detectEngines() }, ENGINE_CHECK_MS)

  // التقرير اليومي للمساعد: يبدأ من نفسه كل صباح (daily-report.mjs)، ولا يعتمد على محرّك الرسم.
  let reporter = null
  try {
    reporter = await createDailyReporter({ root: ROOT, db, env: ENV, host: HOST, log, askOpus: textViaClaude, webpush: loadWebPush() })
  } catch (error) {
    log('daily report disabled', String(error?.message || error).slice(0, 300))
  }

  // محادثة المساعد (الزر العائم): رسائل المدير تُلتقط من assistant_messages (assistant-chat.mjs).
  let assistant = null
  try {
    assistant = await createAssistantChat({
      root: ROOT, db, host: HOST, log, workDir: WORK_DIR, askAgent: agentViaClaude, prewarmAgent, discardAgent, sonioxKey: ENV.SONIOX_API_KEY,
      env: ENV, webpush: loadWebPush(),
    })
  } catch (error) {
    log('assistant chat disabled', String(error?.message || error).slice(0, 300))
  }

  // نظام الوكلاء (agents-runner.mjs): خامل حتى تُطبَّق هجرته ويُفعَّل من اللوحة؛ يفحص مرة كل دقيقة.
  let agents = null
  try {
    agents = await createAgentsRunner({
      root: ROOT, db, env: ENV, host: HOST, log, workDir: WORK_DIR, webpush: loadWebPush(),
      askAgent: agentViaClaude, engines: { claude: agentViaClaude, codex: agentViaCodex, gemini: agentViaGemini },
    })
  } catch (error) {
    log('agents disabled', String(error?.message || error).slice(0, 300))
  }

  // أسئلة الجودة (quality-jobs.mjs): خامل حتى تُطبَّق هجرته ويُفعَّل cases_enabled؛ يفحص مرة كل دقيقة.
  // استيراد وقت التشغيل: خطأ في الملف يعطّل أسئلة الجودة وحدها لا الجسر.
  let quality = null
  try {
    const { createQualityJobs } = await import('./quality-jobs.mjs')
    quality = await createQualityJobs({ db, log, askOpus: textViaClaude })
  } catch (error) {
    log('quality jobs disabled', String(error?.message || error).slice(0, 300))
  }

  // «الاختبار الذكي» (quality-plans.mjs): ورقة اختبار لكل فستان يطلبها الموقع؛ يفحص كل 10 ثوانٍ.
  let plans = null
  try {
    const { createQualityPlans } = await import('./quality-plans.mjs')
    plans = await createQualityPlans({ db, log, askOpus: textViaClaude })
  } catch (error) {
    log('quality plans disabled', String(error?.message || error).slice(0, 300))
  }

  // عدة مهام معًا (افتراضيًا 3): Opus وCodex ينتظران الشبكة أغلب الوقت، فالتوازي يختصر الانتظار.
  // لا يزيد حدود الاشتراكات؛ يصل إليها أسرع فقط. AI_BRIDGE_CONCURRENCY=1 يعيد الطابور التسلسلي.
  const concurrency = Math.max(1, Math.min(6, Number(ENV.AI_BRIDGE_CONCURRENCY) || 3))
  log('concurrency', concurrency)
  const running = new Set()
  const startStamp = codeStamp()
  let lastCodeCheck = Date.now()
  let lastAttachSweep = 0
  let lastAttachRetry = 0
  let lastFabricSweep = 0
  let restartPending = false
  // رسائل المساعد تُلتقط كل ثانية (لا تنتظر دورة الرسم كل 3 ثوانٍ): استعلام صغير على فهرس الرسائل المنتظرة.
  setInterval(() => { if (!restartPending) void assistant?.tick() }, 1000)
  for (;;) {
    if (!restartPending && Date.now() - lastCodeCheck > CODE_CHECK_MS) {
      lastCodeCheck = Date.now()
      if (codeStamp() !== startStamp) {
        restartPending = true
        log('code changed; restarting once the running jobs finish')
      }
    }
    // التحديث ينتظر انتهاء المهام الجارية، ولا تُستلم مهام جديدة حتى يعيد run-bridge.cmd التشغيل.
    if (restartPending && running.size === 0 && !reporter?.isBusy() && !assistant?.isBusy() && !agents?.isBusy() && !quality?.isBusy() && !plans?.isBusy()) process.exit(0)
    if (!restartPending) { void reporter?.tick(); void assistant?.tick(); void agents?.tick(); void quality?.tick(); void plans?.tick() }
    try {
      if (!restartPending && Date.now() - lastAttachSweep > ATTACH_SWEEP_MS) {
        lastAttachSweep = Date.now()
        await attachLinkedJobs(db)
      }
      if (!restartPending && Date.now() - lastAttachRetry > ATTACH_RETRY_MS) {
        lastAttachRetry = Date.now()
        void retryPendingAttach(db).catch(error => log('attach retry sweep crashed', String(error?.message || error).slice(0, 300)))
      }
      if (!restartPending && engines.imageEngine && Date.now() - lastFabricSweep > FABRIC_SWEEP_MS) {
        lastFabricSweep = Date.now()
        void regenChangedFabric(db).catch(error => log('fabric sweep crashed', String(error?.message || error).slice(0, 300)))
      }
      if (!restartPending && engines.imageEngine && running.size < concurrency) {
        const job = await claimNext(db)
        if (job) {
          const task = processJob(db, job)
            .catch(error => log('job crashed', job.id, String(error?.message || error).slice(0, 300)))
            .finally(() => running.delete(task))
          running.add(task)
          continue
        }
      }
    } catch (error) {
      log('loop error', String(error?.message || error).slice(0, 300))
    }
    await new Promise(resolve => setTimeout(resolve, POLL_MS))
  }
}

/**
 * تجربة نظام الوكلاء بلا أي كتابة في القاعدة: الحالة (ملاحظات، ذاكرة، تقارير) في ملف JSON محلي.
 *   --agent facts [key]            أرقام الوكيل فقط (بلا موديل)
 *   --agent <key>                  تشغيل وكيل متخصص على يوم أمس
 *   --agent ask <key> "<سؤال>"     سؤال لوكيل
 *   --agent chat <key> "<رسالة>"   محادثة المالك مع وكيل (أو المدير)
 *   --agent add <key> "<الاسم>" "<المهمة>"   إضافة وكيل مخصص في ملف التجربة
 *   --agent manager                المدير على تقارير اليوم المحفوظة في ملف التجربة
 *   --agent cycle | weekly | reset
 * خيارات: --day YYYY-MM-DD (تاريخ التشغيل؛ اليوم المراجَع = اليوم الذي قبله) · --state <file> · --dump <dir>
 *         --model <id> و --effort <low…max> و --fallback <id>: تغيّر موديل كل الوكلاء في هذه التجربة فقط
 */
async function agentsRun(argv) {
  const option = name => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : null }
  const positional = argv.filter((item, index) => !item.startsWith('--') && !(index > 0 && ['--day', '--state', '--dump', '--model', '--effort', '--fallback'].includes(argv[index - 1])))
  const target = positional[0] || 'facts'
  const stateFile = option('--state') ? path.resolve(option('--state')) : path.join(DATA_DIR, 'agents-dry-run.json')
  if (target === 'reset') { fs.rmSync(stateFile, { force: true }); console.log('cleared', stateFile); return }
  const lib = await loadAgentsLib(ROOT)
  const db = supabaseClient()
  const runDate = option('--day') || lib.types.riyadhToday().date
  if (!lib.types.isDay(runDate)) throw new Error(`bad --day ${runDate}`)
  const dumpDir = option('--dump') ? path.resolve(option('--dump')) : null
  const dump = (name, text) => { if (dumpDir && text) { fs.mkdirSync(dumpDir, { recursive: true }); fs.writeFileSync(path.join(dumpDir, name), text) } }
  const show = (title, value) => console.log(`\n— ${title} —\n${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}`)

  if (target === 'facts') {
    const day = lib.types.addDays(runDate, -1)
    for (const key of positional[1] ? [positional[1]] : lib.types.SPECIALIST_KEYS) {
      const started = Date.now()
      const facts = await lib.facts.collectAgentFacts(db, lib.specs[key], day)
      console.log(`\n=== ${key} (${day}) ${Date.now() - started}ms · ${JSON.stringify(facts).length} chars`)
      console.log(JSON.stringify(facts.metrics))
      for (const list of facts.lists) console.log(`  ${list.name}: ${list.error ? `ERROR ${list.error}` : `${list.rows.length} rows${list.truncated ? '+' : ''}`}`)
    }
    return
  }

  await detectEngines()
  const baseStore = fileStore(stateFile, lib)
  // --model/--effort/--fallback: تغيير مؤقت لكل الوكلاء في هذه التجربة (لا يُحفظ في ملف الحالة).
  const override = { ...(option('--model') ? { model: option('--model') } : {}), ...(option('--effort') ? { effort: option('--effort') } : {}), ...(option('--fallback') ? { fallback_model: option('--fallback') } : {}) }
  const store = { ...baseStore, agents: async () => (await baseStore.agents()).map(agent => ({ ...agent, ...override })) }
  const verbose = (name, engine) => async options => {
    console.log(`  [${name}] model=${options.model ?? 'default'} effort=${options.effort ?? 'default'}`)
    const reply = await engine(options)
    console.log(`  model=${reply.model} tools=${reply.toolCalls} usage=${JSON.stringify(reply.usage ?? null)}`)
    for (const step of reply.trace ?? []) if (step.tool) console.log('  →', step.tool, String(step.input ?? '').slice(0, 300))
    return reply
  }
  const runner = await createAgentsRunner({
    root: ROOT, db, env: ENV, host: HOST, log: (...parts) => console.log('·', ...parts), workDir: WORK_DIR, webpush: null, store,
    askAgent: verbose('claude', agentViaClaude), engines: { claude: verbose('claude', agentViaClaude), codex: verbose('codex', agentViaCodex), gemini: verbose('gemini', agentViaGemini) },
  })
  console.log('agent engines here:', agentEngineNames().join(', ') || 'none')
  if (target === 'add') {
    const [key, name, ...mission] = positional.slice(1)
    if (!lib.types.isAgentKey(key) || !name) throw new Error('usage: --agent add <key> "<name>" "<mission>"')
    await baseStore.addAgent({ key, name, custom: true, mission: mission.join(' '), model: lib.types.DEFAULT_SPECIALIST_MODEL })
    console.log('added', key)
    return
  }
  const agents = await store.agents()
  const newRun = async (key, kind, request) =>
    (await runner.claimRun(key, kind, runDate)) ?? store.insertRun({ agent_key: key, kind: 'task', run_date: runDate, status: 'processing', request: request ?? null })
  console.log(`run date ${runDate} · reviewing ${lib.types.addDays(runDate, -1)} · state ${stateFile}`)

  if (target === 'cycle') {
    const result = await runner.dailyCycle(runDate)
    show('تقرير المدير', result?.report ?? 'لم يُكتب تقرير')
  } else if (target === 'manager') {
    const runId = await newRun('manager', 'daily')
    const result = await runner.managerCycle(runDate, runId)
    result.rounds.forEach((round, index) => { dump(`manager-round${index + 1}-material.md`, round.material); dump('manager-system.md', round.system) })
    show('عمليات المدير', result.rounds.flatMap(round => round.ops.filter(op => op.op !== 'report')))
    show('تقرير المدير', result.report)
  } else if (target === 'weekly') {
    const runId = await newRun('manager', 'weekly')
    const result = await runner.weeklyRun(runDate, runId)
    dump('weekly-material.md', result.material)
    show('التقرير الأسبوعي', result.report)
  } else if (target === 'chat') {
    const agent = agents.find(item => item.key === positional[1])
    if (!agent) throw new Error(`unknown agent ${positional[1]}`)
    const message = positional.slice(2).join(' ')
    const runId = await baseStore.insertRun({ agent_key: agent.key, kind: 'chat', run_date: runDate, status: 'processing', request: message })
    const result = await runner.agentChat(agent, runDate, runId, message)
    dump(`${agent.key}-chat-system.md`, result.system)
    dump(`${agent.key}-chat-material.md`, result.material)
    show(`رد ${agent.name}`, result.answer)
    show('ما حفظه / رفعه', result.output)
  } else if (target === 'ask') {
    const agent = agents.find(item => item.key === positional[1])
    if (!agent || agent.role !== 'specialist') throw new Error(`unknown agent ${positional[1]}`)
    const question = positional.slice(2).join(' ')
    const runId = await store.insertRun({ agent_key: agent.key, kind: 'task', run_date: runDate, status: 'processing', request: question })
    const result = await runner.specialistAnswer(agent, runDate, runId, question, null)
    show(`جواب ${agent.name}`, result.answer)
    show('عملياته', result.ops)
  } else {
    const agent = agents.find(item => item.key === target)
    if (!agent || agent.role !== 'specialist') throw new Error(`unknown agent ${target}`)
    const runId = await newRun(agent.key, 'daily')
    const result = await runner.specialistDaily(agent, runDate, runId)
    dump(`${agent.key}-system.md`, result.system)
    dump(`${agent.key}-material.md`, result.material)
    console.log(`system ${result.system.length} chars · material ${result.material.length} chars · ${Math.round(result.durationMs / 1000)}s`)
    show(`ملخص ${agent.name} (${result.health})`, result.summary ?? '(بلا ملخص)')
    show('الملاحظات', result.ops.filter(op => op.op === 'finding'))
    show('أغلق / دروس / نقص بيانات', { closed: result.closed, lessons: result.lessons, data_gaps: result.ops.find(op => op.op === 'finish')?.data_gaps ?? [] })
  }
}

const args = process.argv.slice(2)
if (args[0] === '--self-test') await selfTest()
else if (args[0] === '--agent') await agentsRun(args.slice(1))
else if (args[0] === '--local') {
  const tagIndex = args.indexOf('--tag')
  await localRun(path.resolve(args[1] || '.'), { promptOnly: args.includes('--prompt-only'), tag: tagIndex > 0 ? args[tagIndex + 1] : '' })
}
else if (args[0] === '--draw') {
  const tagIndex = args.indexOf('--tag')
  await drawRun(path.resolve(args[1] || '.'), { tag: tagIndex > 0 ? args[tagIndex + 1] : '' })
}
else if (args[0] === '--daily-report') await dailyReportRun()
else if (args[0] === '--quality-plan') await qualityPlanRun(args[1] || '', args[2] || 'final_dress', args.includes('--write'))
else if (args[0] === '--quality-dry') await qualityDryRun(args[1] || '', args[2] || '')
else if (args[0] === '--assistant') await assistantRun(args.slice(1).join(' ') || 'كم طلبًا مفتوحًا الآن؟')
else await main()
