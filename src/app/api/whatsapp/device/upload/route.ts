import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { getStaffServiceClient } from '@/lib/server/api-auth'
import {
  BACKUP_ID_RE,
  DEVICE_BUCKET,
  DEVICE_MAX_PARTS,
  DEVICE_PART_BYTES,
  INCREMENT_NAME_RE,
  VOICE_FILE_RE,
  backupPartPath,
  incrementPath,
  voiceStoragePath,
} from '@/lib/whatsapp/device'

/**
 * جسر واتساب المؤقت: ملفات جوال المحل (فويس، أجزاء النسخة المشفّرة) ⇒ حاوية whatsapp-device.
 * الرفع المباشر من الجوال لـ Supabase كان ينقطع («Connection reset»)، فالجوال يبعت البايتات هون
 * بقطع ≤ 4 ميغا (حدّ Vercel 4.5) والخادم يحطها بالتخزين.
 *
 * POST جسم ثنائي (application/octet-stream) مع:
 *   x-wa-kind: voice | backup-part | backup-increment
 *   x-wa-name: PTT-….opus  أو  <backupId>/<رقم الجزء>  أو  <backupId>/increment-<n>-<ثواني آخر تعديل>
 *   x-wa-device-timestamp, x-wa-device-signature = HMAC(WHATSAPP_DEVICE_SECRET, "<ts>.<kind>.<name>.<sha256 hex للجسم>")
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MAX_CLOCK_SKEW_SECONDS = 10 * 60
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function signatureOk(secret: string, message: string, provided: string) {
  const expected = createHmac('sha256', secret).update(message, 'utf8').digest()
  const normalized = provided.toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(normalized)) return false
  const given = Buffer.from(normalized, 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

export async function POST(request: Request) {
  const secret = process.env.WHATSAPP_DEVICE_SECRET
  const db = getStaffServiceClient()
  if (!secret || secret.length < 32 || !db) return reply({ error: 'جسر واتساب غير مهيأ على الخادم بعد.' }, 503)

  const timestamp = request.headers.get('x-wa-device-timestamp') ?? ''
  const signature = request.headers.get('x-wa-device-signature') ?? ''
  const kind = request.headers.get('x-wa-kind') ?? ''
  const name = request.headers.get('x-wa-name') ?? ''
  if (!/^\d{9,11}$/.test(timestamp) || !signature) return reply({ error: 'طلب غير مصرح' }, 401)
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > MAX_CLOCK_SKEW_SECONDS) {
    return reply({ error: 'ساعة الجوال غير مضبوطة' }, 401)
  }

  let path: string
  let contentType: string
  if (kind === 'voice' && VOICE_FILE_RE.test(name)) {
    path = voiceStoragePath(name)
    contentType = 'audio/ogg'
  } else if (kind === 'backup-part') {
    const [backupId, partText] = name.split('/')
    const part = Number(partText)
    if (!BACKUP_ID_RE.test(backupId ?? '') || !/^\d{1,3}$/.test(partText ?? '') || part >= DEVICE_MAX_PARTS) {
      return reply({ error: 'اسم الجزء غير صالح' }, 400)
    }
    path = backupPartPath(backupId, part)
    contentType = 'application/octet-stream'
  } else if (kind === 'backup-increment') {
    const [backupId, incrementName, extra] = name.split('/')
    const match = INCREMENT_NAME_RE.exec(incrementName ?? '')
    if (extra !== undefined || !BACKUP_ID_RE.test(backupId ?? '') || !match) return reply({ error: 'اسم الملف التزايدي غير صالح' }, 400)
    path = incrementPath(backupId, Number(match[1]), Number(match[2]))
    contentType = 'application/octet-stream'
  } else {
    return reply({ error: 'نوع الملف غير صالح' }, 400)
  }

  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > DEVICE_PART_BYTES) return reply({ error: 'القطعة أكبر من 4 ميغا' }, 413)
  const body = Buffer.from(await request.arrayBuffer())
  if (!body.length || body.length > DEVICE_PART_BYTES) return reply({ error: 'حجم القطعة غير صالح' }, 413)

  const digest = createHash('sha256').update(body).digest('hex')
  if (!signatureOk(secret, `${timestamp}.${kind}.${name}.${digest}`, signature)) return reply({ error: 'طلب غير مصرح' }, 401)

  const { error } = await db.storage.from(DEVICE_BUCKET).upload(path, body, { upsert: true, contentType })
  if (error) {
    console.error('WhatsApp device upload failed:', error.message)
    return reply({ error: /bucket/i.test(error.message) ? 'حاوية جسر واتساب غير مفعّلة.' : 'تعذر حفظ الملف، رح يعيد التطبيق المحاولة.' }, 500)
  }
  return reply({ ok: true, path, size: body.length })
}
