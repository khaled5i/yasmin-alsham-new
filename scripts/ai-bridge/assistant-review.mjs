// مراجعة محادثات المساعد الذكي: يجمع المحادثات من assistant_messages في ملف Markdown واحد نقرؤه سوا
// ونكتشف منه الأخطاء، ويضع في أوله «نقاط تستاهل نظرة» اكتشفها تلقائيًا:
//   - رد فشل، أو إجراء ألغاه المدير أو فشل تنفيذه
//   - المدير ردّ بعدها بتصحيح («غلط»، «مو هيك»، «ليش قلت»…)
//   - أداة رجعت خطأ أثناء العمل (meta.trace)
//   - درس حفظه المساعد من خطئه، أو رد بطيء
//
// التشغيل (يقرأ فقط، لا يكتب في القاعدة):
//   node scripts/ai-bridge/assistant-review.mjs                 آخر 7 أيام
//   node scripts/ai-bridge/assistant-review.mjs --days 30
//   node scripts/ai-bridge/assistant-review.mjs --from 2026-12-01 --to 2026-12-06
// الملف يُكتب في assistant-reviews/ (خارج git: فيه أسماء عميلات وجوالات).

import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const require = createRequire(path.join(ROOT, 'package.json'))
const { createClient } = require('@supabase/supabase-js')

const OUT_DIR = path.join(ROOT, 'assistant-reviews')
const SLOW_SECONDS = 90
const CORRECTION = /غلط|خطأ|خطا|مو صح|مش صح|مو هيك|مش هيك|مو هاد|غلطان|ليش قلت|ليش حسبت|صحّح|صحح|مو دقيق|ما ظبط|مو مضبوط|الصح هو|الصحيح/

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

function parseArgs(argv) {
  const get = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
  const day = value => (/^\d{4}-\d{2}-\d{2}$/.test(value ?? '') ? value : undefined)
  const riyadhToday = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10)
  const to = day(get('--to')) ?? riyadhToday
  const days = Math.max(1, Number(get('--days')) || 7)
  const from = day(get('--from')) ?? new Date(Date.parse(`${to}T00:00:00Z`) - (days - 1) * 86400_000).toISOString().slice(0, 10)
  return { from, to }
}

/** حدود اليوم بتوقيت الرياض (+03:00). */
const startOf = date => `${date}T00:00:00+03:00`
const endOf = date => new Date(Date.parse(`${date}T00:00:00+03:00`) + 86400_000).toISOString()
const riyadhTime = iso => new Date(Date.parse(iso) + 3 * 3600_000).toISOString().replace('T', ' ').slice(0, 16)
const quote = text => String(text ?? '').trim().split('\n').map(line => `> ${line}`).join('\n')
const fence = text => `\`\`\`\n${String(text ?? '').replace(/```/g, "'''")}\n\`\`\``

const ACTION_STATUS = { proposed: 'ينتظر', executed: 'نُفّذ', rejected: 'ألغاه المدير', failed: 'فشل التنفيذ' }

async function main() {
  const { from, to } = parseArgs(process.argv.slice(2))
  const env = loadEnv()
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })

  const messages = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.from('assistant_messages')
      .select('id, conversation_id, user_id, role, content, status, error, model, meta, created_at, started_at, finished_at')
      .gte('created_at', startOf(from)).lt('created_at', endOf(to))
      .order('created_at').range(offset, offset + 999)
    if (error) throw new Error(error.message)
    messages.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }

  const ids = messages.filter(row => row.role === 'assistant').map(row => row.id)
  const actions = []
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db.from('assistant_actions').select('message_id, kind, summary, status, result').in('message_id', ids.slice(i, i + 200)).order('created_at')
    if (error) throw new Error(error.message)
    actions.push(...(data ?? []))
  }
  const userIds = [...new Set(messages.map(row => row.user_id))]
  const { data: users } = userIds.length ? await db.from('users').select('id, full_name').in('id', userIds) : { data: [] }
  const nameOf = id => (users ?? []).find(user => user.id === id)?.full_name || 'المدير'

  const conversations = new Map()
  for (const row of messages) {
    if (!conversations.has(row.conversation_id)) conversations.set(row.conversation_id, [])
    conversations.get(row.conversation_id).push(row)
  }

  const flags = []
  const toolUse = new Map()
  let replies = 0
  let totalSeconds = 0
  const body = []
  let number = 0

  for (const [, rows] of conversations) {
    number += 1
    const label = `محادثة ${number}`
    body.push(`## ${label} — ${nameOf(rows[0].user_id)} — ${riyadhTime(rows[0].created_at)}`, '')
    rows.forEach((row, index) => {
      const meta = row.meta && typeof row.meta === 'object' ? row.meta : {}
      const where = `${label}، ${riyadhTime(row.created_at)}`
      if (row.role === 'user') {
        const page = meta.context?.path ? ` (من ${meta.context.path}${meta.context.orderNumber ? `، الطلب ${meta.context.orderNumber}` : ''})` : ''
        body.push(`**المدير${page}:**`, quote(row.content), '')
        if (row.status === 'failed') {
          body.push(`⚠️ لم يُرد عليها: ${row.error ?? ''}`, '')
          flags.push(`${where}: رسالة لم يُرد عليها — ${row.error ?? ''}`)
        }
        const previous = rows.slice(0, index).reverse().find(item => item.role === 'assistant')
        if (previous && CORRECTION.test(row.content)) flags.push(`${where}: المدير صحّح الرد السابق — «${row.content.slice(0, 120)}»`)
        return
      }
      replies += 1
      const seconds = Number(meta.seconds) || 0
      totalSeconds += seconds
      body.push(`**المساعد** (${row.model ?? '?'}، ${seconds} ث، ${meta.toolCalls ?? 0} أداة):`, quote(row.content), '')
      if (seconds >= SLOW_SECONDS) flags.push(`${where}: رد بطيء (${seconds} ث)`)
      const trace = Array.isArray(meta.trace) ? meta.trace : []
      if (trace.length) {
        body.push('<details><summary>مسار العمل</summary>', '')
        for (const step of trace) {
          if (step.say) { body.push(`- قال: ${step.say.replace(/\n/g, ' ')}`); continue }
          toolUse.set(step.tool, (toolUse.get(step.tool) ?? 0) + 1)
          body.push(`- ${step.error ? '❌ ' : ''}**${step.tool}** \`${step.input}\``, fence(step.result), '')
          if (step.error) flags.push(`${where}: الأداة ${step.tool} رجعت خطأ — ${String(step.result).slice(0, 160)}`)
        }
        body.push('</details>', '')
      } else if (meta.toolCalls) {
        body.push('_(مسار العمل غير محفوظ: رد أقدم من تسجيل المسار)_', '')
      }
      for (const lesson of Array.isArray(meta.lessons) ? meta.lessons : []) {
        body.push(`📝 تعلّم: ${lesson}`, '')
        flags.push(`${where}: حفظ درسًا — ${lesson}`)
      }
      for (const action of actions.filter(item => item.message_id === row.id)) {
        body.push(`- إجراء: ${action.summary} — **${ACTION_STATUS[action.status] ?? action.status}**${action.result ? `: ${action.result}` : ''}`)
        if (action.status === 'rejected' || action.status === 'failed') flags.push(`${where}: إجراء ${ACTION_STATUS[action.status]} — ${action.summary}`)
      }
      body.push('')
    })
    body.push('---', '')
  }

  const head = [
    `# مراجعة محادثات المساعد — ${from} إلى ${to}`,
    '',
    `- المحادثات: ${conversations.size}، أسئلة المدير: ${messages.filter(row => row.role === 'user').length}، ردود المساعد: ${replies}`,
    `- متوسط زمن الرد: ${replies ? Math.round(totalSeconds / replies) : 0} ث`,
    `- الأدوات: ${[...toolUse].sort((a, b) => b[1] - a[1]).map(([name, count]) => `${name} ${count}`).join('، ') || '—'}`,
    '',
    '## نقاط تستاهل نظرة',
    '',
    ...(flags.length ? flags.map(flag => `- ${flag}`) : ['- لا شيء اكتُشف تلقائيًا؛ تبقى قراءة الردود نفسها.']),
    '',
    '---',
    '',
  ]

  fs.mkdirSync(OUT_DIR, { recursive: true })
  const file = path.join(OUT_DIR, `review-${from}_${to}.md`)
  fs.writeFileSync(file, [...head, ...body].join('\n'))
  console.log(`${conversations.size} محادثة، ${flags.length} نقطة ⇒ ${file}`)
}

main().catch(error => { console.error(String(error?.message || error)); process.exit(1) })
