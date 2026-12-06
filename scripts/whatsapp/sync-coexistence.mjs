// مزامنة ربط واتساب بزنس (coexistence) لرقم المحل: جهات الاتصال ثم المحادثات القديمة (لحد 6 أشهر).
//
// ⚠️ مرة وحدة بس، وخلال 24 ساعة من ربط الرقم. إذا فاتت أو انطلبت مرتين ما بتنعاد إلا بفك الربط وإعادته.
//
// الاستعمال:
//   node scripts/whatsapp/sync-coexistence.mjs <PHONE_NUMBER_ID>          ← فحص فقط: الرقم مربوط؟ انطلبت قبل؟
//   node scripts/whatsapp/sync-coexistence.mjs <PHONE_NUMBER_ID> --go     ← يطلب المزامنتين فعلًا
//
// يقرأ WHATSAPP_ACCESS_TOKEN و SUPABASE_SERVICE_ROLE_KEY و NEXT_PUBLIC_SUPABASE_URL من .env.local (لا يطبعها).
// النتيجة تصل لـ /api/whatsapp/webhook/ (حقول history و smb_app_state_sync؛ لازم يكون التطبيق مشترك فيها)،
// والتقدّم يُسجَّل في whatsapp_sync_log. لمتابعة التقدّم: شغّل الأمر بلا --go.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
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
const accessToken = read('WHATSAPP_ACCESS_TOKEN')
const version = read('WHATSAPP_GRAPH_VERSION') || 'v27.0'
const supabaseUrl = read('NEXT_PUBLIC_SUPABASE_URL')
const serviceKey = read('SUPABASE_SERVICE_ROLE_KEY')

const args = process.argv.slice(2)
const phoneNumberId = args.find(arg => /^\d{5,}$/.test(arg))
const go = args.includes('--go')

if (!phoneNumberId) {
  console.error('أعطني معرّف رقم المحل (Phone number ID)، مثل: node scripts/whatsapp/sync-coexistence.mjs 123456789012345')
  process.exit(1)
}
for (const [name, value] of [['WHATSAPP_ACCESS_TOKEN', accessToken], ['NEXT_PUBLIC_SUPABASE_URL', supabaseUrl], ['SUPABASE_SERVICE_ROLE_KEY', serviceKey]]) {
  if (!value) { console.error(`${name} غير موجود في .env.local.`); process.exit(1) }
}

const graph = async (method, pathname, body) => {
  const response = await fetch(`https://graph.facebook.com/${version}/${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  return { status: response.status, data: await response.json().catch(() => ({})) }
}

const rest = async (method, table, query = '', body) => {
  const response = await fetch(`${supabaseUrl}/rest/v1/${table}${query}`, {
    method,
    headers: {
      apikey: serviceKey, Authorization: `Bearer ${serviceKey}`,
      ...(body ? { 'Content-Type': 'application/json', Prefer: 'return=minimal' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${table}: HTTP ${response.status} ${text.slice(0, 200)}`)
  return text ? JSON.parse(text) : null
}

// 1) الرقم مربوط فعلًا كـ coexistence؟
const info = await graph('GET', `${phoneNumberId}?fields=display_phone_number,verified_name,is_on_biz_app,platform_type`)
if (info.status !== 200) {
  console.error(`تعذر قراءة الرقم (HTTP ${info.status}): ${info.data?.error?.message ?? ''}`)
  process.exit(1)
}
console.log(`الرقم: ${info.data.display_phone_number} (${info.data.verified_name})`)
console.log(`على تطبيق واتساب بزنس: ${info.data.is_on_biz_app} | المنصة: ${info.data.platform_type}`)

// 2) انطلبت قبل؟ وشو وصل؟
let log
try {
  log = await rest('GET', 'whatsapp_sync_log', `?phone_number_id=eq.${phoneNumberId}&order=created_at.asc&limit=1000`)
} catch (error) {
  console.error(`تعذر قراءة whatsapp_sync_log (الهجرة 20261206164452 مطبّقة؟): ${error.message}`)
  process.exit(1)
}
// طلب فشل (error_code) ما بينحسب: Meta ما قبلته، فمنقدر نعيده.
const requested = new Set(log.filter(row => row.kind === 'request' && row.error_code == null).map(row => row.sync_type))
const chunks = log.filter(row => row.kind === 'history')
const contactsCount = log.filter(row => row.kind === 'contacts').reduce((sum, row) => sum + (row.item_count ?? 0), 0)
const historyError = log.find(row => row.kind === 'history_error')
const lastProgress = chunks.reduce((max, row) => Math.max(max, row.progress ?? 0), 0)
console.log(`\nطُلبت قبل: ${[...requested].join(' + ') || 'لا'}`)
console.log(`جهات اتصال وصلت: ${contactsCount}`)
console.log(`دفعات محادثات وصلت: ${chunks.length} (رسائل: ${chunks.reduce((sum, row) => sum + (row.item_count ?? 0), 0)}، التقدّم: ${lastProgress}%)`)
if (historyError) console.log(`⚠️ رفض المحادثات: ${historyError.error_code} ${historyError.error_text ?? ''}`)

if (!go) {
  console.log('\n(فحص فقط. للطلب الفعلي: أضف --go — مرة وحدة وخلال 24 ساعة من الربط.)')
  process.exit(0)
}
if (info.data.is_on_biz_app !== true) {
  console.error('\nالرقم مش مربوط كـ coexistence (is_on_biz_app ≠ true). ما طلبت شي.')
  process.exit(1)
}

// 3) الطلب: جهات الاتصال أولًا ثم المحادثات (ترتيب Meta). كل نوع مرة وحدة.
for (const syncType of ['smb_app_state_sync', 'history']) {
  if (requested.has(syncType)) { console.log(`\n${syncType}: انطلبت قبل، ما بعيدها.`); continue }
  const result = await graph('POST', `${phoneNumberId}/smb_app_data`, { messaging_product: 'whatsapp', sync_type: syncType })
  const ok = result.status === 200
  console.log(`\n${syncType}: HTTP ${result.status} ${ok ? `request_id=${result.data.request_id ?? '—'}` : (result.data?.error?.message ?? '')}`)
  await rest('POST', 'whatsapp_sync_log', '', {
    phone_number_id: phoneNumberId,
    kind: 'request',
    sync_type: syncType,
    request_id: ok ? String(result.data.request_id ?? '') || null : null,
    error_code: ok ? null : Number(result.data?.error?.code) || result.status,
    error_text: ok ? null : String(result.data?.error?.message ?? '').slice(0, 600) || null,
  })
  if (!ok) { console.error('وقفت: الطلب فشل.'); process.exit(1) }
}
console.log('\nانطلبت. المحادثات بتوصل على دفعات؛ شغّل الأمر بلا --go لتشوف التقدّم.')
