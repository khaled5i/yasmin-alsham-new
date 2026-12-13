// ينشر نسخة جديدة من تطبيق أندرويد للمحل، فبتوصل للجوالات كإشعار «تحديث جديد — اضغط للتثبيت»
// (src/lib/app-updates.ts، android/selfupdate). بعد بناء الـ APK على هالكمبيوتر:
//
//   node scripts/app-updates/publish.mjs assistantbubble [--apk <مسار>] [--notes "شو الجديد"]
//   node scripts/app-updates/publish.mjs whatsappbridge
//   node scripts/app-updates/publish.mjs yasmin --apk C:\ybuild\yasmin\outputs\apk\release\yasmin-release.apk
//   node scripts/app-updates/publish.mjs --status          ← آخر نسخة منشورة لكل تطبيق
//
// رقم النسخة واسمها من android/<app>/build.gradle (versionCode / versionName)، فلازم يكون الـ APK
// مبني من نفس الملف. الملف بيتقسّم قطع 4 ميغا بحاوية app-updates الخاصة، و latest.json آخر شي.

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const require = createRequire(path.join(ROOT, 'package.json'))
const { createClient } = require('@supabase/supabase-js')

const BUCKET = 'app-updates'
const PART_BYTES = 4 * 1024 * 1024
const APPS = ['assistantbubble', 'whatsappbridge', 'yasmin']
// التطبيق الموحّد كمان بيترفع كامل (yasmin.apk): «رابط تنزيل التطبيق» بصفحة «أجهزة المحل» لأول تركيب.
const FULL_APK_APPS = ['yasmin']

const env = Object.fromEntries(fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8').split(/\r?\n/)
  .map(line => /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())).filter(Boolean).map(match => [match[1], match[2].replace(/^"|"$/g, '')]))
const storage = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } }).storage.from(BUCKET)

const args = process.argv.slice(2)
const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined }

async function latest(app) {
  const { data } = await storage.download(`${app}/latest.json`)
  return data ? JSON.parse(await data.text()) : null
}

if (args.includes('--status')) {
  for (const app of APPS) {
    const manifest = await latest(app)
    console.log(app.padEnd(16), manifest ? `${manifest.versionName} (${manifest.versionCode}) · ${(manifest.size / 1048576).toFixed(1)} ميغا · ${manifest.publishedAt}` : '— ما في نسخة منشورة')
  }
  process.exit(0)
}

const app = args[0]
if (!APPS.includes(app)) {
  console.error(`اكتب اسم التطبيق: ${APPS.join(' | ')}`)
  process.exit(1)
}
const gradle = fs.readFileSync(path.join(ROOT, 'android', app, 'build.gradle'), 'utf8')
const versionCode = Number(/versionCode\s+(\d+)/.exec(gradle)?.[1])
const versionName = /versionName\s+"([^"]+)"/.exec(gradle)?.[1]
if (!versionCode || !versionName) throw new Error('ما لقيت versionCode / versionName بـ build.gradle')
const apkPath = option('--apk') ?? path.join(ROOT, 'android', app, 'build', 'outputs', 'apk', 'release', `${app}-release.apk`)
const apk = fs.readFileSync(apkPath)
if (apk.subarray(0, 2).toString() !== 'PK') throw new Error(`${apkPath} مش ملف APK`)
const ageHours = (Date.now() - fs.statSync(apkPath).mtimeMs) / 36e5
if (ageHours > 6 && !args.includes('--old-ok')) throw new Error(`الـ APK عمره ${ageHours.toFixed(0)} ساعة: ابنيه من جديد، أو أضف --old-ok إذا متأكد إنه ${versionName}.`)

const current = await latest(app)
if (current && current.versionCode >= versionCode && !args.includes('--force')) {
  throw new Error(`المنشور حاليًا ${current.versionName} (${current.versionCode}): ارفع versionCode بـ build.gradle وابنِ من جديد.`)
}

const sha256 = createHash('sha256').update(apk).digest('hex')
const parts = Math.ceil(apk.length / PART_BYTES)
for (let part = 0; part < parts; part++) {
  const body = apk.subarray(part * PART_BYTES, (part + 1) * PART_BYTES)
  const { error } = await storage.upload(`${app}/${versionCode}/part-${String(part).padStart(3, '0')}`, body, { upsert: true, contentType: 'application/octet-stream' })
  if (error) throw new Error(`رفع القطعة ${part}: ${error.message}`)
}
if (FULL_APK_APPS.includes(app)) {
  const { error } = await storage.upload(`${app}/${versionCode}/${app}.apk`, apk, { upsert: true, contentType: 'application/octet-stream' }) // الحاوية بتقبل octet-stream بس؛ اسم الملف .apk من رابط التنزيل
  if (error) throw new Error(`رفع الملف الكامل: ${error.message}`)
}
const manifest = { app, versionCode, versionName, size: apk.length, sha256, parts, notes: option('--notes') ?? '', publishedAt: new Date().toISOString() }
const { error } = await storage.upload(`${app}/latest.json`, Buffer.from(JSON.stringify(manifest, null, 2)), { upsert: true, contentType: 'application/json' })
if (error) throw new Error(`latest.json: ${error.message}`)

// النسخ الأقدم من اللي قبل الحالية ما إلها لزوم.
const { data: folders } = await storage.list(app, { limit: 100 })
for (const folder of folders ?? []) {
  const code = Number(folder.name)
  if (!Number.isInteger(code) || code >= (current?.versionCode ?? versionCode) || code === versionCode) continue
  const { data: files } = await storage.list(`${app}/${code}`, { limit: 100 })
  if (files?.length) await storage.remove(files.map(file => `${app}/${code}/${file.name}`))
}
console.log(`نُشرت ${app} ${versionName} (${versionCode}): ${(apk.length / 1048576).toFixed(1)} ميغا بـ ${parts} قطعة. الجوالات بتشوفها خلال ساعات، أو فورًا من «شيّك على تحديث».`)
