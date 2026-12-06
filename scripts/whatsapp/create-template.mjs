// ينشئ قالب رسالة واتساب عبر Cloud API (لفيديو مراجعة Meta لإذن whatsapp_business_management، ولقوالب لاحقة).
//
// الاستعمال:
//   node scripts/whatsapp/create-template.mjs <WABA_ID> [اسم_القالب]
// يقرأ WHATSAPP_ACCESS_TOKEN من .env.local (يضعه المالك بنفسه؛ لا يُطبع أبدًا).
// القالب: تذكير بروفا (فئة UTILITY، عربي) — Meta تراجعه قبل أن يصير قابلًا للإرسال.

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
    if (match) env[match[1]] = match[2].replace(/^"|"$/g, '')
  }
}
const accessToken = process.env.WHATSAPP_ACCESS_TOKEN || env.WHATSAPP_ACCESS_TOKEN
const version = process.env.WHATSAPP_GRAPH_VERSION || env.WHATSAPP_GRAPH_VERSION || 'v27.0'
const [wabaId, name = 'fitting_reminder'] = process.argv.slice(2)

if (!/^\d{5,}$/.test(wabaId ?? '')) {
  console.error('أعطني معرّف حساب واتساب (WABA ID)، مثل: node scripts/whatsapp/create-template.mjs 1424373329476826')
  process.exit(1)
}
if (!accessToken) {
  console.error('WHATSAPP_ACCESS_TOKEN غير موجود في .env.local.')
  process.exit(1)
}

const template = {
  name,
  language: 'ar',
  category: 'UTILITY',
  components: [
    {
      type: 'BODY',
      text: 'أهلين {{1}}، معك ياسمين الشام. نذكّرك بموعد البروفا لطلبك رقم {{2}} يوم {{3}}. إذا بدك تغيّري الموعد ردّي على هالرسالة.',
      example: { body_text: [['سارة', '2166', '24 فبراير']] },
    },
  ],
}

console.log(`POST /${wabaId}/message_templates (${version})`)
console.log(JSON.stringify(template, null, 2))
const response = await fetch(`https://graph.facebook.com/${version}/${wabaId}/message_templates`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(template),
})
const data = await response.json().catch(() => ({}))
console.log(`\nHTTP ${response.status}`)
console.log(JSON.stringify(data, null, 2))
process.exit(response.ok ? 0 : 1)
