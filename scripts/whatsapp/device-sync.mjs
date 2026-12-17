// جسر واتساب المؤقت — نصّ كمبيوتر المالك: النسخة الاحتياطية الليلية من جوال المحل ⇒ رسائل كاملة بالموقع.
//
// تطبيق android/whatsappbridge يرفع msgstore.db.crypt15 (مشفّرة) على أجزاء لحاوية whatsapp-device.
// هذا النص: ينزّل أحدث نسخة كاملة ⇒ يفكها بالمفتاح المحلي (Documents\whatsapp-backup\key.txt، لا يخرج من الكمبيوتر)
// ⇒ يستورد كل رسائل المحادثات الفردية من بعد آخر استيراد (phone_number_id = 'backup'، بالاتجاهين)
// ⇒ يربط الفويسات المرفوعة (voice/PTT-…opus) برسائلها ⇒ يحذف صفوف 'device' (إشعارات) اللي غطّتها النسخة
// ⇒ يحذف أجزاء النسخ الأقدم من التخزين.
//
// من ديسمبر 2026 واتساب يكتب النسخة الكاملة نادرًا، وكل ليلة msgstore-increment-<n>.db.crypt15 بتغييرات اليوم.
// التطبيق (1.1.1+) يرفعها على increments/<backupId>/increment-<nnnn>-<ثواني>.crypt15. هون: النسخة الكاملة
// تنفك مرة وحدة وتنحفظ (msgstore-base.db)، وكل مرة ناخد نسخة عنها ونطبّق عليها كل الملفات التزايدية بالترتيب، ثم نستورد.
//
// الاستعمال:
//   node scripts/whatsapp/device-sync.mjs                 ← فحص فقط: في نسخة جديدة؟ كم رسالة رح تنضاف؟ (بلا كتابة)
//   node scripts/whatsapp/device-sync.mjs --go            ← الاستيراد فعلًا
//   node scripts/whatsapp/device-sync.mjs --file <crypt15> [--go]   ← نسخة محلية بدل التخزين (تجربة)
//   node scripts/whatsapp/device-sync.mjs --status        ← آخر نبضة من التطبيق ونسخ التخزين
//   … --all   ← كل المحادثات الفردية، مش بس الزبونات المسجلات (الافتراضي: المسجلات بس، قرار المالك 2026-12-12)
//
// الحالة: Documents\whatsapp-backup\device-sync-state.json (آخر نسخة وآخر وقت مستورد).

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const WORK = 'C:\\Users\\khale\\Documents\\whatsapp-backup'
const STATE_FILE = path.join(WORK, 'device-sync-state.json')
const BUCKET = 'whatsapp-device'
const BUSINESS_NUMBER = '966598862609'
/** أول استيراد (نسخة 2026-12-07) غطّى لحد هون؛ قبله ما نعيد شي. */
const FIRST_SINCE = Date.parse('2026-12-06T00:00:00Z')
/** نعيد آخر يومين كل مرة (الإدخال بلا تكرار)، لرسائل وصلت متأخرة. */
const OVERLAP_MS = 2 * 86_400_000

const env = {}
for (const name of ['.env', '.env.local']) {
  const file = path.join(ROOT, name)
  if (!fs.existsSync(file)) continue
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match) env[match[1]] = match[2].replace(/^"|"$/g, '').trim()
  }
}
const read = name => process.env[name] || env[name]
const db = createClient(read('NEXT_PUBLIC_SUPABASE_URL'), read('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const storage = db.storage.from(BUCKET)

const args = process.argv.slice(2)
const GO = args.includes('--go')
/** قرار المالك (2026-12-12): الزبونات المسجلات بالسيستم بس. --all لكل المحادثات الفردية. */
const ALL_CHATS = args.includes('--all')
const fileArg = args.includes('--file') ? args[args.indexOf('--file') + 1] : null
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts)

const loadState = () => { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) } catch { return {} } }
const saveState = state => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2))

async function listAll(prefix) {
  const out = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await storage.list(prefix, { limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } })
    if (error) throw new Error(`list ${prefix}: ${error.message}`)
    out.push(...data)
    if (data.length < 1000) return out
  }
}

const INCREMENT_FILE_RE = /^increment-\d{4}-\d{6,12}\.crypt15$/

/** الملفات التزايدية المرفوعة للنسخة الكاملة backupId، بالترتيب (الاسم يبدأ برقمها بأربع خانات). */
async function listIncrements(backupId) {
  const files = await listAll(`increments/${backupId}`).catch(() => [])
  return files.map(file => file.name).filter(name => INCREMENT_FILE_RE.test(name)).sort()
}

async function status() {
  const { data } = await storage.download('status/heartbeat.json')
  console.log('آخر نبضة من التطبيق:', data ? await data.text() : 'ما في')
  const folders = await listAll('backups')
  console.log('نسخ بالتخزين:', folders.map(folder => folder.name).join(', ') || 'ما في')
  for (const folder of await listAll('increments').catch(() => [])) {
    console.log(`ملفات تزايدية للنسخة ${folder.name}:`, (await listIncrements(folder.name)).join(', ') || 'ما في')
  }
  console.log('الحالة المحلية:', JSON.stringify(loadState()))
  const { count } = await db.from('whatsapp_messages').select('id', { count: 'exact', head: true }).eq('phone_number_id', 'device')
  console.log('صفوف إشعارات (device) بالجدول:', count)
}

/** أحدث نسخة اكتمل رفعها (فيها manifest.json). */
async function latestBackup() {
  const folders = (await listAll('backups')).map(folder => folder.name).filter(name => /^\d{4}-\d{2}-\d{2}-\d+$/.test(name))
  folders.sort((a, b) => Number(a.split('-')[3]) - Number(b.split('-')[3]))
  for (const id of folders.reverse()) {
    const { data } = await storage.download(`backups/${id}/manifest.json`)
    if (data) return { id, manifest: JSON.parse(await data.text()), all: folders }
  }
  return null
}

async function downloadBackup(manifest, target) {
  const out = fs.createWriteStream(target)
  for (const partPath of manifest.paths) {
    const { data, error } = await storage.download(partPath)
    if (error || !data) throw new Error(`download ${partPath}: ${error?.message ?? 'empty'}`)
    out.write(Buffer.from(await data.arrayBuffer()))
  }
  await new Promise((resolve, reject) => out.end(error => error ? reject(error) : resolve()))
  const size = fs.statSync(target).size
  if (size !== manifest.totalSize) throw new Error(`الحجم ${size} بدل ${manifest.totalSize}`)
}

function python(...pythonArgs) {
  const result = spawnSync('python', [path.join(ROOT, 'scripts', 'whatsapp', 'wa_backup.py'), ...pythonArgs], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const lines = (result.stdout || '').trim().split(/\r?\n/)
  const last = lines.at(-1) ?? ''
  if (result.status !== 0) throw new Error(`wa_backup.py ${pythonArgs[0]} failed: ${last} ${(result.stderr || '').slice(-400)}`)
  return JSON.parse(last)
}

const tail = phone => String(phone ?? '').replace(/\D/g, '').slice(-9)

/** أسماء الزبونات: من الطلبات/التعديلات/المتجر، وإلا من اسم المحادثة بإشعارات الجوال. */
async function customerNames() {
  const names = new Map()
  const registered = new Set()
  const seenAt = new Map()
  for (const [table, phoneCol, nameCol] of [['orders', 'client_phone', 'client_name'], ['alterations', 'client_phone', 'client_name'], ['fabric_store_orders', 'customer_phone', 'customer_name']]) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from(table).select(`${phoneCol}, ${nameCol}, created_at`).range(from, from + 999)
      if (error) throw new Error(`${table}: ${error.message}`)
      for (const row of data) {
        const key = tail(row[phoneCol]); const name = String(row[nameCol] ?? '').trim()
        if (key.length !== 9) continue
        registered.add(key)
        if (!name) continue
        const at = String(row.created_at ?? '')
        if (!seenAt.has(key) || at > seenAt.get(key)) { seenAt.set(key, at); names.set(key, name) }
      }
      if (data.length < 1000) break
    }
  }
  const { data: device } = await db.from('whatsapp_messages').select('customer_wa_id, customer_name')
    .eq('phone_number_id', 'device').not('customer_name', 'is', null).limit(5000)
  for (const row of device ?? []) {
    const key = tail(row.customer_wa_id)
    if (key.length === 9 && /^\d+$/.test(row.customer_wa_id) && !names.has(key)) names.set(key, row.customer_name)
  }
  return { names, registered }
}

const PLACEHOLDER = { image: '[صورة]', audio: '[فويس]', video: '[فيديو]', document: '[ملف]', sticker: '[ملصق]', location: '[موقع]', contacts: '[جهة اتصال]' }
const idOf = (phone, fromMe, key) => `backup:${phone}:${fromMe ? 1 : 0}:${key}`
const clock = seconds => `(${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')})`

async function main() {
  if (args.includes('--status')) return status()
  fs.mkdirSync(WORK, { recursive: true })
  const state = loadState()

  let source = fileArg
  let backup = null
  let increments = []
  const dbFile = path.join(WORK, 'msgstore-device.db')
  if (source) {
    log('عم فك التشفير…')
    python('decrypt', source, dbFile)
  } else {
    backup = await latestBackup()
    if (!backup) { log('ما في نسخة كاملة مرفوعة من الجوال بعد.'); return }
    increments = await listIncrements(backup.id)
    const lastIncrement = increments.at(-1) ?? null
    if (backup.id === state.lastBackupId && lastIncrement === (state.lastIncrement ?? null)) {
      log(`النسخة ${backup.id}${lastIncrement ? ` وآخر ملف تزايدي ${lastIncrement}` : ''} انستوردوا قبل. ما في جديد.`)
      return
    }
    // النسخة الكاملة المفكوكة تنحفظ محليًا (كاش، مش استيراد): الملفات التزايدية كلها مبنية عليها.
    const baseDb = path.join(WORK, 'msgstore-base.db')
    if (state.baseDbId !== backup.id || !fs.existsSync(baseDb)) {
      source = path.join(WORK, 'device-incoming.crypt15')
      log(`عم نزّل النسخة الكاملة ${backup.id} (${(backup.manifest.totalSize / 1048576).toFixed(0)} ميغا، ${backup.manifest.parts} أجزاء)…`)
      await downloadBackup(backup.manifest, source)
      log('عم فك التشفير…')
      python('decrypt', source, baseDb)
      fs.rmSync(source, { force: true })
      saveState({ ...loadState(), baseDbId: backup.id })
    }
    fs.copyFileSync(baseDb, dbFile)
    const incomingFile = path.join(WORK, 'increment-incoming.crypt15')
    const incrementDb = path.join(WORK, 'increment.db')
    for (const name of increments) {
      const { data, error } = await storage.download(`increments/${backup.id}/${name}`)
      if (error || !data) throw new Error(`download ${name}: ${error?.message ?? 'empty'}`)
      fs.writeFileSync(incomingFile, Buffer.from(await data.arrayBuffer()))
      fs.rmSync(incrementDb, { force: true })
      python('decrypt', incomingFile, incrementDb)
      const result = python('merge', dbFile, incrementDb)
      const failed = Object.entries(result.failed ?? {})
      log(`${name}: ${Object.entries(result.merged).map(([table, n]) => `${table} ${n}`).join('، ') || 'فاضي'}${result.skipped.length ? ` · ما انطبق: ${result.skipped.join('، ')}` : ''}${failed.length ? ` · فشل: ${failed.map(([table, why]) => `${table} (${why})`).join('، ')}` : ''}`)
      if (failed.some(([table]) => ['message', 'chat', 'jid'].includes(table))) throw new Error(`${name}: ما انطبقت جداول الرسائل`)
    }
    fs.rmSync(incomingFile, { force: true })
    fs.rmSync(incrementDb, { force: true })
  }
  const since = Math.max(FIRST_SINCE, (state.lastImportedTs ?? FIRST_SINCE) - OVERLAP_MS)
  const jsonl = path.join(WORK, 'device-messages.jsonl')
  const { extracted, max_ts: maxTs } = python('extract', dbFile, jsonl, '--since-ms', String(since))
  log(`رسائل من ${new Date(since).toISOString().slice(0, 10)}: ${extracted}، وآخر رسالة بالنسخة ${new Date(maxTs).toISOString()}`)

  const voiceFiles = new Set((await listAll('voice').catch(error => { log(`ما قدرت اقرأ الفويسات (${error.message})`); return [] })).map(file => file.name))
  const { names, registered } = await customerNames()
  const rows = []
  for (const line of fs.readFileSync(jsonl, 'utf8').split('\n')) {
    if (!line) continue
    const message = JSON.parse(line)
    if (!ALL_CHATS && !registered.has(tail(message.phone))) continue
    const text = typeof message.text === 'string' ? message.text.trim() : ''
    const body = message.type === 'text'
      ? text
      : [PLACEHOLDER[message.type] ?? `[${message.type}]`, message.type === 'audio' && message.duration ? clock(message.duration) : '', text].filter(Boolean).join(' ')
    if (!body) continue
    const voice = message.type === 'audio' && message.file && voiceFiles.has(message.file)
    rows.push({
      wa_message_id: idOf(message.phone, message.from_me, message.key_id),
      phone_number_id: 'backup',
      business_number: BUSINESS_NUMBER,
      customer_wa_id: message.phone,
      customer_name: names.get(tail(message.phone)) ?? null,
      direction: message.from_me ? 'out' : 'in',
      origin: message.from_me ? 'phone_app' : 'customer',
      message_type: message.type,
      body,
      media: voice ? { voice: true, bucket: BUCKET, storage_path: `voice/${message.file}`, file_name: message.file, duration: message.duration ?? null, linked_by: 'backup_file' } : null,
      reply_to_wa_message_id: message.quoted_key ? idOf(message.phone, message.quoted_from_me, message.quoted_key) : null,
      sent_at: new Date(message.ts).toISOString(),
      payload: { source: 'phone_backup', backup_id: backup?.id ?? 'local-file', increment: increments.at(-1) ?? null },
    })
  }
  const chats = new Set(rows.map(row => row.customer_wa_id))
  const voices = rows.filter(row => row.media).length
  const { count: deviceCovered } = await db.from('whatsapp_messages').select('id', { count: 'exact', head: true })
    .eq('phone_number_id', 'device').lte('sent_at', new Date(maxTs).toISOString())
  log(`للإدخال${ALL_CHATS ? " (كل المحادثات)" : " (الزبونات المسجلات بس)"}: ${rows.length} رسالة من ${chats.size} محادثة؛ فويسات مربوطة بملفها: ${voices}؛ صفوف إشعارات رح تنشال: ${deviceCovered ?? 0}`)
  if (!GO) { log('فحص بس، ما انكتب شي. (--go للاستيراد)'); return }

  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500)
    let error = null
    for (let attempt = 1; attempt <= 5; attempt++) {
      ({ error } = await db.from('whatsapp_messages').upsert(batch, { onConflict: 'wa_message_id', ignoreDuplicates: true }))
      if (!error) break
      await new Promise(resolve => setTimeout(resolve, attempt * 2000))
    }
    if (error) throw new Error(`الإدخال عند ${i}: ${error.message}`)
  }
  // رسائل موجودة من قبل (التداخل) وفويسها انرفع بعدين: نربطه.
  for (const row of rows.filter(item => item.media)) {
    await db.from('whatsapp_messages').update({ media: row.media }).eq('wa_message_id', row.wa_message_id).is('media', null)
  }
  // النسخة الكاملة صارت تغطي هالفترة: صفوف الإشعارات (واردة بس، وأرقام ناقصة أحيانًا) ما عاد إلها لزوم.
  const { error: deleteError } = await db.from('whatsapp_messages').delete()
    .eq('phone_number_id', 'device').lte('sent_at', new Date(maxTs).toISOString())
  if (deleteError) throw new Error(`حذف صفوف الإشعارات: ${deleteError.message}`)

  if (backup) {
    // النسخة الحالية تبقى (الملفات التزايدية الجاية مبنية عليها)؛ الأقدم منها تنشال مع ملفاتها التزايدية.
    for (const id of backup.all.filter(name => Number(name.split('-')[3]) < Number(backup.id.split('-')[3]))) {
      const files = await listAll(`backups/${id}`)
      if (files.length) await storage.remove(files.map(file => `backups/${id}/${file.name}`))
      const old = await listAll(`increments/${id}`).catch(() => [])
      if (old.length) await storage.remove(old.map(file => `increments/${id}/${file.name}`))
    }
  }
  saveState({
    ...loadState(),
    lastBackupId: backup?.id ?? state.lastBackupId ?? null,
    lastIncrement: backup ? increments.at(-1) ?? null : state.lastIncrement ?? null,
    lastImportedTs: maxTs, lastRunAt: new Date().toISOString(), lastInserted: rows.length,
  })
  log(`تم: ${rows.length} رسالة (بلا تكرار)، ${voices} فويس مربوط، وانشالت ${deviceCovered ?? 0} من صفوف الإشعارات.`)
}

main().then(() => process.exit(0), error => { console.error('فشل:', error.message); process.exit(1) })
