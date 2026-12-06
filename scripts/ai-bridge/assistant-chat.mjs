// محادثة المساعد الذكي (الزر العائم) — تعمل داخل الجسر (bridge.mjs).
//
// الموقع يحفظ رسالة المدير في assistant_messages بحالة pending. الجسر يلتقطها (tick كل ثانيتين)، ثم:
//   1. يتحقق أن صاحب الرسالة ما زال مسموحًا له (src/lib/assistant/chat.ts: canUseAssistant).
//   2. يشغّل Opus عبر Claude Code بأداتين فقط من assistant-mcp.mjs: قراءة القاعدة، واقتراح إجراء.
//   3. يحفظ رد المساعد واقتراحاته. الاقتراح لا يُنفَّذ هنا أبدًا؛ ينفّذه الخادم بعد ضغطة «تنفيذ».
//
// تجربة بلا كتابة في القاعدة: node … bridge.mjs --assistant "السؤال"

import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CHECK_MS = 2000
const RETRY_AFTER_ERROR_MS = 60_000
/** رسالة انتظرت أطول من هذا (الكمبيوتر كان مطفأ) لا يُرد عليها؛ يعيد المدير سؤاله. */
const STALE_MS = 30 * 60_000
const REPLY_TIMEOUT_MS = 6 * 60_000
const MAX_PARALLEL = 2
export const ASSISTANT_TOOLS = ['mcp__yasmin__query_database', 'mcp__yasmin__propose_action']

export async function loadAssistantLib(root) {
  const file = name => pathToFileURL(path.join(root, 'src', 'lib', 'assistant', name)).href
  const [chat, report] = await Promise.all([import(file('chat.ts')), import(file('daily-report.ts'))])
  return { ...chat, riyadhNow: report.riyadhNow }
}

/** ملف إعداد MCP لتشغيل واحد، وملف الاقتراحات الذي يكتبه خادم الأدوات. */
function prepareRun(workDir) {
  const dir = path.join(workDir, `assistant-${randomUUID()}`)
  fs.mkdirSync(dir, { recursive: true })
  const proposalsFile = path.join(dir, 'proposals.json')
  const mcpConfigFile = path.join(dir, 'mcp.json')
  fs.writeFileSync(mcpConfigFile, JSON.stringify({
    mcpServers: {
      yasmin: {
        command: process.execPath,
        args: ['--no-warnings', '--experimental-strip-types', '--import', pathToFileURL(path.join(HERE, 'register-ts.mjs')).href, path.join(HERE, 'assistant-mcp.mjs')],
        env: { ASSISTANT_PROPOSALS_FILE: proposalsFile },
      },
    },
  }))
  const readProposals = () => { try { return JSON.parse(fs.readFileSync(proposalsFile, 'utf8')) } catch { return [] } }
  const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* */ } }
  return { dir, mcpConfigFile, readProposals, cleanup }
}

/**
 * db: عميل الخدمة · host: اسم الكمبيوتر · log: سجل الجسر · workDir: مجلد مؤقت
 * askAgent({ system, text, mcpConfigFile, allowedTools, cwd, timeoutMs }) ⇒ { text, model, toolCalls } (يرمي عند الفشل)
 */
export async function createAssistantChat({ root, db, host, log, workDir, askAgent }) {
  const lib = await loadAssistantLib(root)
  const messages = lib.ASSISTANT_MESSAGES_TABLE
  const actionsTable = lib.ASSISTANT_ACTIONS_TABLE
  const running = new Set()
  let nextCheck = 0
  let checking = false

  /** سؤال واحد ⇒ رد واقتراحات. لا يكتب في القاعدة. */
  async function answer({ userName, history, question }) {
    const run = prepareRun(workDir)
    try {
      const reply = await askAgent({
        system: lib.ASSISTANT_SYSTEM,
        text: lib.assistantMaterial({ userName, today: lib.riyadhNow().date, history, question }),
        mcpConfigFile: run.mcpConfigFile,
        allowedTools: ASSISTANT_TOOLS,
        cwd: run.dir,
        timeoutMs: REPLY_TIMEOUT_MS,
      })
      return { text: lib.cleanAssistantReply(reply.text), model: reply.model, toolCalls: reply.toolCalls, proposals: run.readProposals() }
    } finally {
      run.cleanup()
    }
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
    const finish = patch => db.from(messages).update({ ...patch, finished_at: new Date().toISOString() }).eq('id', message.id)
    try {
      const { data: user } = await db.from('users').select('full_name, role, is_active').eq('id', message.user_id).maybeSingle()
      if (!user?.is_active || !lib.canUseAssistant(user.role)) {
        await finish({ status: 'failed', error: 'المساعد متاح للمدير الأكبر فقط.' })
        return
      }
      const history = await loadHistory(message)
      const reply = await answer({ userName: String(user.full_name ?? '').trim(), history, question: message.content })
      const { data: saved, error } = await db.from(messages).insert({
        conversation_id: message.conversation_id, user_id: message.user_id, role: 'assistant', status: 'done',
        content: reply.text || 'لم أستطع صياغة رد. أعد صياغة السؤال.', reply_to: message.id, model: reply.model,
        meta: { toolCalls: reply.toolCalls, seconds: Math.round((Date.now() - started) / 1000) },
        bridge_host: host, finished_at: new Date().toISOString(),
      }).select('id').single()
      if (error) throw new Error(error.message)
      if (reply.proposals.length) {
        const { error: actionsError } = await db.from(actionsTable).insert(reply.proposals.map(proposal => ({
          message_id: saved.id, user_id: message.user_id, kind: proposal.kind, params: proposal.params, summary: proposal.summary,
        })))
        if (actionsError) log('assistant: saving proposals failed', actionsError.message)
      }
      await finish({ status: 'done' })
      log('assistant reply', message.id, `${Math.round((Date.now() - started) / 1000)}s`, `${reply.toolCalls} tool call(s)`, `${reply.proposals.length} proposal(s)`)
    } catch (error) {
      const detail = String(error?.message || error).slice(0, 300)
      log('assistant failed', message.id, detail)
      const friendly = /timed out/.test(detail) ? 'أخذ الرد وقتًا أطول من المسموح. جرّب سؤالًا أبسط.'
        : /غير متاح/.test(detail) ? 'Opus غير متاح على كمبيوتر المساعد الآن.'
        : 'تعذر الرد الآن. أعد المحاولة بعد قليل.'
      await finish({ status: 'failed', error: friendly })
    }
  }

  async function check() {
    // رسائل قديمة انتظرت والكمبيوتر مطفأ: تُعلَّم فاشلة بدل الرد بعد ساعات.
    const stale = new Date(Date.now() - STALE_MS).toISOString()
    await db.from(messages).update({ status: 'failed', error: 'لم يكن كمبيوتر المساعد شغالًا وقت السؤال. أعد إرساله.', finished_at: new Date().toISOString() })
      .eq('status', 'pending').eq('role', 'user').lt('created_at', stale)

    while (running.size < MAX_PARALLEL) {
      const { data: next, error } = await db.from(messages).select('id').eq('status', 'pending').eq('role', 'user').order('created_at').limit(1)
      if (error) throw new Error(error.message)
      if (!next?.length) return
      const { data: claimed } = await db.from(messages)
        .update({ status: 'processing', started_at: new Date().toISOString(), bridge_host: host })
        .eq('id', next[0].id).eq('status', 'pending')
        .select('id, conversation_id, user_id, content, created_at')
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
