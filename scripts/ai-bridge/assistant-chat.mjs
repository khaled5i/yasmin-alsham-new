// محادثة المساعد الذكي (الزر العائم) — تعمل داخل الجسر (bridge.mjs).
//
// الموقع يحفظ رسالة المدير في assistant_messages بحالة pending. الجسر يلتقطها (tick كل ثانية)، ثم:
//   1. يتحقق أن صاحب الرسالة ما زال مسموحًا له (src/lib/assistant/chat.ts: canUseAssistant).
//   2. يشغّل Opus عبر Claude Code بأدوات assistant-mcp.mjs فقط (أرقام ثابتة، قراءة القاعدة، اقتراح إجراء)،
//      مع ملاحظات المدير الدائمة (assistant_notes) وسياق الصفحة التي سأل منها (meta.context).
//      أثناء الرد يكتب في meta.progress ماذا يفعل الآن، وفي meta.partial نص الرد وهو يُكتب، فيظهران للمدير.
//      السرعة: نسخة Opus «مسخّنة» جاهزة دائمًا (prewarmAgent) بنفس التعليمات والأدوات؛ توفّر 3–4 ثوانٍ من كل رد.
//   3. يحفظ رد المساعد واقتراحاته، وأرقام الطلبات المذكورة فيه (meta.orderLinks) لتصير روابط.
//      الاقتراح لا يُنفَّذ هنا أبدًا؛ ينفّذه الخادم بعد ضغطة «تنفيذ».
//   4. الدروس التي سجّلها المساعد من أخطائه (save_lesson) تُحفظ فورًا في assistant_notes بلا created_by
//      (= «تعلّمها المساعد»)، وتظهر تحت الرد (meta.lessons). يبقى منها آخر MAX_LESSONS فقط.
//   4ب. «افتحلي…»: أمر الفتح الذي سجّله المساعد (open_on_screen) يُحفظ في meta.screen، والزر العائم ينفّذه مرة.
//   4ب2. مكالمات فقاعة الجوال (meta.call، src/lib/assistant/calls.ts): قبل Opus يُفرَّغ التسجيل بـ Soniox (مع ترقيم
//      المتحدثين)، يُحفظ النص في meta.call.transcript، ويُحذف الصوت من التخزين. السؤال يُبنى من النص (buildCallQuestion).
//      رسائل المكالمات تنتظر الكمبيوتر حتى CALL_STALE_MS بدل نصف ساعة.
//   4ج. زر «إيقاف»: الموقع يعلّم الرسالة failed (DELETE /api/assistant/chat/)؛ الجسر يفحص حالتها أثناء الرد،
//      فإن لم تعد processing يقتل Opus فورًا ولا يحفظ ردًا ولا اقتراحات ولا دروسًا.
//   5. للمراجعة: مسار العمل كاملًا (كل أداة بمدخلاتها ونتيجتها) في meta.trace، وما أُرسل من سياق
//      في meta.contextSent. لا يصل إلى المتصفح؛ يقرؤه scripts/ai-bridge/assistant-review.mjs.
//
// تجربة بلا كتابة في القاعدة: node … bridge.mjs --assistant "السؤال"

import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CHECK_MS = 1000
/** تنظيف الرسائل القديمة وفحص تحليل الأسبوع: لا داعي لهما كل ثانية. */
const MAINTENANCE_MS = 30_000
/** النسخة المسخّنة من Opus تُجدَّد بعد هذه المدة بلا استعمال (لا تبقى ساعات معلّقة). */
const WARM_MAX_AGE_MS = 20 * 60_000
/** أقصى تكرار لكتابة النص الجاري في القاعدة أثناء الرد. */
const PARTIAL_WRITE_MS = 700
const RETRY_AFTER_ERROR_MS = 60_000
/** رسالة انتظرت أطول من هذا (الكمبيوتر كان مطفأ) لا يُرد عليها؛ يعيد المدير سؤاله. */
const STALE_MS = 30 * 60_000
/** مكالمة وصلت والكمبيوتر مطفأ: تنتظره يومين. */
const CALL_STALE_MS = 2 * 24 * 60 * 60_000
const SONIOX_API = 'https://api.soniox.com/v1'
const SONIOX_MODEL = 'stt-async-v6'
const CALL_TRANSCRIBE_TIMEOUT_MS = 10 * 60_000
const REPLY_TIMEOUT_MS = 6 * 60_000
const MAX_PARALLEL = 2
const PROGRESS_CHECK_MS = 1000
/** كل كم نتحقق إن كان المدير ضغط «إيقاف». */
const STOP_CHECK_MS = 1500
const MAX_NOTES = 40
/** دروس المساعد من أخطائه: يبقى أحدثها فقط، والأقدم يُحذف حذفًا ناعمًا. */
const MAX_LESSONS = 20
/** تحليل مكالمات الأسبوع: صباح السبت (الرياض) من هذه الساعة، مرة كل 6 أيام على الأكثر. */
const DIGEST_WEEKDAY = 6
const DIGEST_HOUR = 9
const DIGEST_GAP_MS = 6 * 24 * 60 * 60_000
const DIGEST_CHECK_MS = 30 * 60_000
export const ASSISTANT_TOOLS = [
  'sales_summary', 'orders_overview', 'order_details', 'customer_profile', 'workload_forecast', 'query_database', 'propose_action', 'save_lesson',
  'whatsapp_inbox', 'whatsapp_conversation', 'open_on_screen', 'call_history',
].map(name => `mcp__yasmin__${name}`)

export async function loadAssistantLib(root) {
  const file = name => pathToFileURL(path.join(root, 'src', 'lib', 'assistant', name)).href
  const [chat, report, calls] = await Promise.all([import(file('chat.ts')), import(file('daily-report.ts')), import(file('calls.ts'))])
  return { ...chat, riyadhNow: report.riyadhNow, calls }
}

/** ملف إعداد MCP لتشغيل واحد، وملف الاقتراحات الذي يكتبه خادم الأدوات. */
function prepareRun(workDir) {
  const dir = path.join(workDir, `assistant-${randomUUID()}`)
  fs.mkdirSync(dir, { recursive: true })
  const proposalsFile = path.join(dir, 'proposals.json')
  const lessonsFile = path.join(dir, 'lessons.json')
  const progressFile = path.join(dir, 'progress.txt')
  const screenFile = path.join(dir, 'screen.json')
  const mcpConfigFile = path.join(dir, 'mcp.json')
  fs.writeFileSync(mcpConfigFile, JSON.stringify({
    mcpServers: {
      yasmin: {
        command: process.execPath,
        args: ['--no-warnings', '--experimental-strip-types', '--import', pathToFileURL(path.join(HERE, 'register-ts.mjs')).href, path.join(HERE, 'assistant-mcp.mjs')],
        env: { ASSISTANT_PROPOSALS_FILE: proposalsFile, ASSISTANT_LESSONS_FILE: lessonsFile, ASSISTANT_PROGRESS_FILE: progressFile, ASSISTANT_SCREEN_FILE: screenFile },
      },
    },
  }))
  const readProposals = () => { try { return JSON.parse(fs.readFileSync(proposalsFile, 'utf8')) } catch { return [] } }
  const readLessons = () => { try { return JSON.parse(fs.readFileSync(lessonsFile, 'utf8')) } catch { return [] } }
  const readScreen = () => { try { return JSON.parse(fs.readFileSync(screenFile, 'utf8')) } catch { return null } }
  const readProgress = () => { try { return fs.readFileSync(progressFile, 'utf8').trim().slice(0, 80) } catch { return '' } }
  const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* */ } }
  return { dir, mcpConfigFile, readProposals, readLessons, readProgress, readScreen, cleanup }
}

/**
 * db: عميل الخدمة · host: اسم الكمبيوتر · log: سجل الجسر · workDir: مجلد مؤقت
 * askAgent({ system, text, mcpConfigFile, allowedTools, cwd, timeoutMs }) ⇒ { text, model, toolCalls } (يرمي عند الفشل)
 */
export async function createAssistantChat({ root, db, host, log, workDir, askAgent, prewarmAgent = null, discardAgent = null, sonioxKey = '' }) {
  const lib = await loadAssistantLib(root)

  // نسخة Opus جاهزة للرد التالي (prewarmAgent في bridge.mjs): نفس التعليمات والأدوات، وملف MCP خاص بها.
  // تُستعمل مرة واحدة ثم تُحضَّر غيرها؛ وإن ماتت أو طال انتظارها تُرمى ويُرجع للتشغيل العادي.
  let spare = null
  const dropSpare = () => {
    if (!spare) return
    try { discardAgent?.(spare.proc) } catch { /* */ }
    spare.run.cleanup()
    spare = null
  }
  // Opus غير متاح (أو فشل التسخين): لا نعيد المحاولة كل ثانية.
  let nextWarmTry = 0
  const refillSpare = () => {
    if (!prewarmAgent || spare || Date.now() < nextWarmTry) return
    const run = prepareRun(workDir)
    let proc = null
    try { proc = prewarmAgent({ system: lib.ASSISTANT_SYSTEM, mcpConfigFile: run.mcpConfigFile, allowedTools: ASSISTANT_TOOLS, cwd: run.dir }) } catch { proc = null }
    if (!proc) { run.cleanup(); nextWarmTry = Date.now() + 60_000; return }
    spare = { run, proc, at: Date.now() }
  }
  const takeSpare = () => {
    const taken = spare
    spare = null
    return taken
  }
  process.on('exit', dropSpare)

  /** تسجيل مكالمة من الفقاعة ⇒ نص بأسطر «المتحدث 1: …». */
  async function transcribeCall(call, signal) {
    if (!sonioxKey) throw new Error('SONIOX_API_KEY missing in .env.local')
    const { data: signed, error } = await db.storage.from(lib.calls.ASSISTANT_CALLS_BUCKET).createSignedUrl(call.path, 15 * 60)
    if (error || !signed?.signedUrl) throw new Error(`call audio: ${error?.message ?? 'not found'}`)
    const headers = { Authorization: `Bearer ${sonioxKey}` }
    const created = await fetch(`${SONIOX_API}/transcriptions`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ model: SONIOX_MODEL, audio_url: signed.signedUrl, language_hints: ['ar', 'en'], enable_speaker_diarization: true }),
    })
    if (!created.ok) throw new Error(`soniox create: ${(await created.text()).slice(0, 200)}`)
    const { id } = await created.json()
    try {
      const deadline = Date.now() + CALL_TRANSCRIBE_TIMEOUT_MS
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 3000))
        if (signal?.aborted) throw new Error('claude: stopped')
        const status = await fetch(`${SONIOX_API}/transcriptions/${id}`, { headers }).then(r => (r.ok ? r.json() : null)).catch(() => null)
        if (status?.status === 'failed') throw new Error(`soniox: ${status.error_message ?? 'failed'}`)
        if (status?.status !== 'completed') continue
        const result = await fetch(`${SONIOX_API}/transcriptions/${id}/transcript`, { headers }).then(r => r.json())
        return lib.calls.formatCallTranscript(Array.isArray(result?.tokens) ? result.tokens : [], String(result?.text ?? ''))
      }
      throw new Error('call transcription timed out')
    } finally {
      fetch(`${SONIOX_API}/transcriptions/${id}`, { method: 'DELETE', headers }).catch(() => {})
    }
  }

  const removeCallAudio = call => db.storage.from(lib.calls.ASSISTANT_CALLS_BUCKET).remove([call.path])
    .then(({ error }) => { if (error) log('assistant: call audio not removed', call.path, error.message) })
    .catch(() => {})
  const messages = lib.ASSISTANT_MESSAGES_TABLE
  const actionsTable = lib.ASSISTANT_ACTIONS_TABLE
  const running = new Set()
  let nextCheck = 0
  let checking = false

  /** سؤال واحد ⇒ رد واقتراحات. لا يكتب في القاعدة (onProgress يُستدعى عند تغيّر ما يفعله المساعد). */
  async function answer({ userName, history, question, context = null, notes = [], lessons = [], onProgress, onText, signal }) {
    const warm = takeSpare()
    const run = warm?.run ?? prepareRun(workDir)
    let shown = ''
    const watcher = onProgress ? setInterval(() => {
      const current = run.readProgress()
      if (current && current !== shown) { shown = current; Promise.resolve(onProgress(current)).catch(() => {}) }
    }, PROGRESS_CHECK_MS) : null
    try {
      const reply = await askAgent({
        system: lib.ASSISTANT_SYSTEM,
        text: lib.assistantMaterial({ userName, today: lib.riyadhNow().date, history, question, context, notes, lessons }),
        mcpConfigFile: run.mcpConfigFile,
        allowedTools: ASSISTANT_TOOLS,
        cwd: run.dir,
        timeoutMs: REPLY_TIMEOUT_MS,
        signal,
        warm: warm?.proc,
        onText,
      })
      return { text: lib.cleanAssistantReply(reply.text), model: reply.model, toolCalls: reply.toolCalls, trace: reply.trace ?? [], proposals: run.readProposals(), lessons: run.readLessons(), screen: run.readScreen() }
    } finally {
      if (watcher) clearInterval(watcher)
      run.cleanup()
      refillSpare()
    }
  }

  const notesTable = lib.ASSISTANT_NOTES_TABLE ?? 'assistant_notes'

  /** ملاحظات المدير الدائمة (لها created_by) ودروس المساعد من أخطائه (بلا created_by). قبل هجرة 20261206105135 ترجع فارغة. */
  async function loadNotes() {
    const { data, error } = await db.from(notesTable)
      .select('content, created_by').is('deleted_at', null).order('created_at').limit(MAX_NOTES + MAX_LESSONS)
    if (error) return { notes: [], lessons: [] }
    const text = row => String(row.content ?? '').trim()
    return {
      notes: (data ?? []).filter(row => row.created_by).map(text).filter(Boolean),
      lessons: (data ?? []).filter(row => !row.created_by).map(text).filter(Boolean),
    }
  }

  /** يحفظ دروس الرد (بلا تكرار) ثم يُبقي أحدث MAX_LESSONS درسًا. يرجع ما حُفظ فعلًا. */
  async function saveLessons(lessons, known, messageId) {
    const seen = new Set(known)
    const fresh = []
    for (const item of lessons) {
      const lesson = String(item?.lesson ?? '').trim()
      if (!lesson || seen.has(lesson)) continue
      seen.add(lesson)
      fresh.push(lesson)
    }
    if (!fresh.length) return []
    const { error } = await db.from(notesTable).insert(fresh.map(content => ({ content, created_by: null })))
    if (error) { log('assistant: saving lessons failed', error.message.slice(0, 200)); return [] }
    for (const item of lessons) log('assistant learned', messageId, item?.lesson, item?.mistake ? `(خطأ: ${item.mistake})` : '')
    const { data: all } = await db.from(notesTable).select('id').is('deleted_at', null).is('created_by', null).order('created_at', { ascending: false })
    const extra = (all ?? []).slice(MAX_LESSONS).map(row => row.id)
    if (extra.length) await db.from(notesTable).update({ deleted_at: new Date().toISOString() }).in('id', extra)
    return fresh
  }

  /** أرقام الطلبات المذكورة في الرد والموجودة فعلًا ⇒ روابط. */
  async function orderLinks(reply) {
    const numbers = lib.orderNumbersInReply(reply)
    if (!numbers.length) return []
    const { data, error } = await db.from('orders').select('id, order_number').in('order_number', numbers)
    if (error) return []
    return (data ?? []).map(row => ({ number: String(row.order_number), id: row.id }))
  }

  async function loadHistory(message) {
    const { data: rows } = await db.from(messages)
      .select('id, role, content, status')
      .eq('user_id', message.user_id).eq('conversation_id', message.conversation_id)
      .lt('created_at', message.created_at).order('created_at', { ascending: false }).limit(lib.ASSISTANT_HISTORY_LIMIT)
    const history = (rows ?? []).reverse().filter(row => row.role === 'assistant' || row.status === 'done')
    const assistantIds = history.filter(row => row.role === 'assistant').map(row => row.id)
    const { data: actions } = assistantIds.length
      ? await db.from(actionsTable).select('message_id, summary, status, result').in('message_id', assistantIds).order('created_at')
      : { data: [] }
    return history.map(row => ({
      role: row.role,
      content: row.content,
      actions: (actions ?? []).filter(action => action.message_id === row.id),
    }))
  }

  async function processMessage(message) {
    const started = Date.now()
    // الإنهاء فقط إن بقيت «قيد الرد»: إن أوقفها المدير لا نكتب فوق قراره.
    const finish = patch => db.from(messages).update({ ...patch, finished_at: new Date().toISOString() }).eq('id', message.id).eq('status', 'processing')
    const stop = new AbortController()
    const stillWanted = async () => {
      const { data, error } = await db.from(messages).select('status').eq('id', message.id).maybeSingle()
      return error ? true : data?.status === 'processing'
    }
    const stopWatcher = setInterval(() => {
      stillWanted().then(wanted => { if (!wanted && !stop.signal.aborted) { log('assistant stopped by user', message.id); stop.abort() } }).catch(() => {})
    }, STOP_CHECK_MS)
    try {
      const { data: user } = await db.from('users').select('full_name, role, is_active').eq('id', message.user_id).maybeSingle()
      if (!user?.is_active || !lib.canUseAssistant(user.role)) {
        await finish({ status: 'failed', error: 'المساعد متاح للمدير الأكبر فقط.' })
        return
      }
      const [history, { notes, lessons }] = await Promise.all([loadHistory(message), loadNotes()])
      let meta = message.meta && typeof message.meta === 'object' ? message.meta : {}
      let question = message.content
      if (meta.call && typeof meta.call === 'object') {
        let transcript = typeof meta.call.transcript === 'string' ? meta.call.transcript : ''
        if (!transcript) {
          await db.from(messages).update({ meta: { ...meta, progress: 'يفرّغ المكالمة…' } }).eq('id', message.id).eq('status', 'processing')
          try {
            transcript = await transcribeCall(meta.call, stop.signal)
          } catch (error) {
            if (stop.signal.aborted) return
            log('assistant call transcription failed', message.id, String(error?.message || error).slice(0, 300))
            await removeCallAudio(meta.call)
            await finish({ status: 'failed', error: 'تعذر تفريغ المكالمة.' })
            return
          }
          meta = { ...meta, call: { ...meta.call, transcript } }
          await db.from(messages).update({ meta }).eq('id', message.id)
          await removeCallAudio(meta.call)
          log('assistant call transcribed', message.id, `${transcript.length} chars`)
        }
        if (!transcript.trim()) {
          await finish({ status: 'failed', error: 'ما في كلام واضح بالمكالمة.' })
          return
        }
        question = lib.calls.buildCallQuestion(meta.call, transcript)
      } else if (meta.digest && typeof meta.digest === 'object') {
        question = lib.calls.buildDigestQuestion(String(meta.digest.from ?? ''), String(meta.digest.to ?? ''))
      }
      // ما يفعله المساعد الآن (progress) ونص الرد وهو يُكتب (partial): يقرؤهما الزر العائم أثناء الانتظار.
      const live = { progress: '', partial: '' }
      const writeLive = () => db.from(messages).update({ meta: { ...meta, ...live } }).eq('id', message.id).eq('status', 'processing')
      let partialTimer = null
      let lastPartialWrite = 0
      const flushPartial = () => {
        partialTimer = null
        lastPartialWrite = Date.now()
        Promise.resolve(writeLive()).catch(() => {})
      }
      const reply = await answer({
        userName: String(user.full_name ?? '').trim(), history, question, context: meta.context ?? null, notes, lessons,
        onProgress: progress => { live.progress = progress; return writeLive() },
        onText: text => {
          live.partial = lib.cleanAssistantReply(text).slice(0, lib.ASSISTANT_MAX_MESSAGE_LENGTH * 4)
          if (partialTimer) return
          partialTimer = setTimeout(flushPartial, Math.max(0, PARTIAL_WRITE_MS - (Date.now() - lastPartialWrite)))
        },
        signal: stop.signal,
      })
      if (partialTimer) { clearTimeout(partialTimer); partialTimer = null }
      // أُوقف بعد أن أنهى Opus وقبل الحفظ: لا رد ولا اقتراحات ولا دروس.
      if (stop.signal.aborted || !(await stillWanted())) return
      const links = await orderLinks(reply.text)
      const learned = reply.lessons.length ? await saveLessons(reply.lessons, [...notes, ...lessons], message.id) : []
      const { data: saved, error } = await db.from(messages).insert({
        conversation_id: message.conversation_id, user_id: message.user_id, role: 'assistant', status: 'done',
        content: reply.text || 'لم أستطع صياغة رد. أعد صياغة السؤال.', reply_to: message.id, model: reply.model,
        meta: { toolCalls: reply.toolCalls, seconds: Math.round((Date.now() - started) / 1000), ...(links.length ? { orderLinks: links } : {}), ...(learned.length ? { lessons: learned } : {}),
          ...(reply.screen ? { screen: reply.screen } : {}),
          trace: reply.trace, contextSent: { notes: notes.length, lessons: lessons.length, history: history.length, page: meta.context?.path ?? null } },
        bridge_host: host, finished_at: new Date().toISOString(),
      }).select('id').single()
      if (error) throw new Error(error.message)
      if (reply.proposals.length) {
        const { error: actionsError } = await db.from(actionsTable).insert(reply.proposals.map(proposal => ({
          message_id: saved.id, user_id: message.user_id, kind: proposal.kind, params: proposal.params, summary: proposal.summary,
        })))
        if (actionsError) log('assistant: saving proposals failed', actionsError.message)
      }
      // النص الجاري وما كان يفعله لا حاجة لهما بعد الرد (الرد محفوظ كاملًا في رسالته).
      await finish({ status: 'done', meta })
      log('assistant reply', message.id, `${Math.round((Date.now() - started) / 1000)}s`, `${reply.toolCalls} tool call(s)`, `${reply.proposals.length} proposal(s)`, `${learned.length} lesson(s)`, reply.screen ? `screen ${reply.screen.kind}` : '')
    } catch (error) {
      if (stop.signal.aborted) return
      const detail = String(error?.message || error).slice(0, 300)
      log('assistant failed', message.id, detail)
      const friendly = /timed out/.test(detail) ? 'أخذ الرد وقتًا أطول من المسموح. جرّب سؤالًا أبسط.'
        : /غير متاح/.test(detail) ? 'Opus غير متاح على كمبيوتر المساعد الآن.'
        : 'تعذر الرد الآن. أعد المحاولة بعد قليل.'
      await finish({ status: 'failed', error: friendly })
    } finally {
      clearInterval(stopWatcher)
    }
  }

  // تحليل مكالمات الأسبوع: رسالة pending باسم صاحب آخر مكالمة، فيظهر بمحادثاته ويُنبَّه عليه بالفقاعة.
  let nextDigestCheck = 0
  async function maybeQueueDigest() {
    if (Date.now() < nextDigestCheck) return
    nextDigestCheck = Date.now() + DIGEST_CHECK_MS
    const now = lib.riyadhNow()
    if (new Date(`${now.date}T12:00:00Z`).getUTCDay() !== DIGEST_WEEKDAY || now.hour < DIGEST_HOUR) return
    const { data: last, error } = await db.from(messages).select('id').eq('role', 'user').not('meta->digest', 'is', null)
      .gte('created_at', new Date(Date.now() - DIGEST_GAP_MS).toISOString()).limit(1)
    if (error || last?.length) return
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60_000)
    const { data: calls } = await db.from(messages).select('user_id').eq('role', 'user').eq('status', 'done').not('meta->call', 'is', null)
      .gte('created_at', weekAgo.toISOString()).order('created_at', { ascending: false }).limit(1)
    if (!calls?.length) return
    const from = weekAgo.toLocaleDateString('en-CA', { timeZone: 'Asia/Riyadh' })
    const { error: insertError } = await db.from(messages).insert({
      conversation_id: randomUUID(), user_id: calls[0].user_id, role: 'user', status: 'pending',
      content: lib.calls.CALLS_DIGEST_LABEL, meta: { digest: { from, to: now.date } },
    })
    if (insertError) log('assistant: weekly calls digest not queued', insertError.message)
    else log('assistant: weekly calls digest queued', from, now.date)
  }

  let nextMaintenance = 0
  async function check() {
    if (Date.now() >= nextMaintenance) {
      nextMaintenance = Date.now() + MAINTENANCE_MS
      await maybeQueueDigest().catch(error => log('assistant: digest check failed', String(error?.message || error).slice(0, 200)))
      // رسائل قديمة انتظرت والكمبيوتر مطفأ: تُعلَّم فاشلة بدل الرد بعد ساعات.
      const stale = new Date(Date.now() - STALE_MS).toISOString()
      await db.from(messages).update({ status: 'failed', error: 'لم يكن كمبيوتر المساعد شغالًا وقت السؤال. أعد إرساله.', finished_at: new Date().toISOString() })
        .eq('status', 'pending').eq('role', 'user').lt('created_at', stale).is('meta->call', null).is('meta->digest', null)
      await db.from(messages).update({ status: 'failed', error: 'كمبيوتر المساعد كان مطفأ يومين؛ المكالمة ما انفرّغت.', finished_at: new Date().toISOString() })
        .eq('status', 'pending').eq('role', 'user').lt('created_at', new Date(Date.now() - CALL_STALE_MS).toISOString()).not('meta->call', 'is', null)
    }
    // النسخة المسخّنة: تُجدَّد إن ماتت أو طال انتظارها، وتُحضَّر إن لم توجد (مثلًا بعد تشغيل الجسر أو ظهور Opus).
    if (spare && (spare.proc.child.exitCode !== null || Date.now() - spare.at > WARM_MAX_AGE_MS)) dropSpare()
    refillSpare()

    while (running.size < MAX_PARALLEL) {
      const { data: next, error } = await db.from(messages).select('id').eq('status', 'pending').eq('role', 'user').order('created_at').limit(1)
      if (error) throw new Error(error.message)
      if (!next?.length) return
      const { data: claimed } = await db.from(messages)
        .update({ status: 'processing', started_at: new Date().toISOString(), bridge_host: host })
        .eq('id', next[0].id).eq('status', 'pending')
        .select('id, conversation_id, user_id, content, created_at, meta')
      if (!claimed?.length) continue
      const task = processMessage(claimed[0]).finally(() => running.delete(task))
      running.add(task)
    }
  }

  // رسائل بقيت «قيد الرد» من تشغيل سابق انقطع على هذا الكمبيوتر: تعاد إلى الطابور.
  const { error: resetError } = await db.from(messages).update({ status: 'pending' }).eq('status', 'processing').eq('bridge_host', host)
  if (resetError) log('assistant: table not ready (apply migration 20261205140000?)', resetError.message.slice(0, 200))

  return {
    isBusy: () => running.size > 0,
    answer,
    /** للتجربة (bridge.mjs --assistant): يحضّر النسخة المسخّنة الآن. */
    warmUp: refillSpare,
    async tick() {
      if (checking || Date.now() < nextCheck) return
      nextCheck = Date.now() + CHECK_MS
      checking = true
      try {
        await check()
      } catch (error) {
        nextCheck = Date.now() + RETRY_AFTER_ERROR_MS
        log('assistant: check failed', String(error?.message || error).slice(0, 300))
      } finally {
        checking = false
      }
    },
  }
}
