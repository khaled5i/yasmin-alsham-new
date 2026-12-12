import { createHmac, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getStaffServiceClient } from '@/lib/server/api-auth'
import { WHATSAPP_MESSAGES_TABLE } from '@/lib/whatsapp/cloud'
import {
  BACKUP_ID_RE,
  DEVICE_BUCKET,
  DEVICE_MAX_PARTS,
  DEVICE_PART_BYTES,
  DEVICE_PHONE_ID,
  DEVICE_VOICE_MAX_BYTES,
  HEARTBEAT_PATH,
  SHOP_BUSINESS_NUMBER,
  VOICE_FILE_RE,
  backupManifestPath,
  backupPartPath,
  voiceStoragePath,
} from '@/lib/whatsapp/device'

/**
 * جسر واتساب المؤقت: تطبيق android/whatsappbridge على جوال المحل ⇒ هنا، لحين موافقة Meta.
 * كل طلب موقّع: x-wa-device-timestamp + x-wa-device-signature = HMAC-SHA256(WHATSAPP_DEVICE_SECRET, "<ts>.<body>").
 *
 * { step: 'messages', messages: [...] }  ⇒ رسائل من إشعارات واتساب ⇒ whatsapp_messages (phone_number_id = 'device').
 * { step: 'voice-upload', name, size }   ⇒ { path, uploadUrl } رابط رفع موقّع؛ الصوت لا يمر عبر Vercel.
 * { step: 'voice-done', name, savedAt }  ⇒ يربط الفويس بأقرب رسالة «فويس» من الإشعارات (إن وُجدت).
 * { step: 'backup-upload', backupId, part, size } ⇒ رابط رفع لجزء من النسخة المشفّرة (قديم: الجوال صار يرفع عبر upload/).
 * الملفات نفسها: POST /api/whatsapp/device/upload/ بقطع ≤ 4 ميغا (الرفع المباشر من الجوال للتخزين كان ينقطع).
 * { step: 'backup-done', backupId, parts, totalSize, modifiedAt } ⇒ manifest.json؛ جسر المالك يفكها ويستوردها.
 * { step: 'ping', stats } ⇒ status/heartbeat.json (متى آخر مرة اشتغل التطبيق).
 * النسخة تبقى مشفّرة هنا؛ مفتاحها على كمبيوتر المالك فقط.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_BODY_BYTES = 768 * 1024
const MAX_CLOCK_SKEW_SECONDS = 10 * 60
const VOICE_MATCH_BEFORE_MS = 4 * 60_000
const VOICE_MATCH_AFTER_MS = 90_000

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

const messageSchema = z.object({
  /** sha256 من الجوال (المحادثة + الاتجاه + الوقت + النص): نفس الرسالة إذا أعاد واتساب نشر الإشعار. */
  key: z.string().regex(/^[a-f0-9]{64}$/),
  /** 9665XXXXXXXX إن عُرف الرقم، وإلا فارغ. */
  phone: z.string().regex(/^\d{8,15}$/).nullable().optional(),
  /** اسم المحادثة كما يظهر بالإشعار (الاسم المحفوظ أو اسم واتساب أو الرقم). */
  title: z.string().trim().min(1).max(160),
  direction: z.enum(['in', 'out']),
  type: z.enum(['text', 'audio', 'image', 'video', 'document', 'sticker', 'location', 'contacts', 'other']),
  text: z.string().max(6000),
  sentAt: z.string().datetime({ offset: true }),
  /** للتشخيص: كيف عرفنا الرقم (tag/shortcut/person/contacts/title) ومعرّفات الإشعار. */
  debug: z.record(z.string(), z.string().max(300)).optional(),
})

const bodySchema = z.discriminatedUnion('step', [
  z.object({ step: z.literal('messages'), messages: z.array(messageSchema).max(300) }),
  z.object({ step: z.literal('voice-upload'), name: z.string().regex(VOICE_FILE_RE), size: z.number().int().positive().max(DEVICE_VOICE_MAX_BYTES) }),
  z.object({ step: z.literal('voice-done'), name: z.string().regex(VOICE_FILE_RE), savedAt: z.string().datetime({ offset: true }) }),
  z.object({ step: z.literal('backup-upload'), backupId: z.string().regex(BACKUP_ID_RE), part: z.number().int().min(0).max(DEVICE_MAX_PARTS - 1), size: z.number().int().positive().max(DEVICE_PART_BYTES) }),
  z.object({
    step: z.literal('backup-done'), backupId: z.string().regex(BACKUP_ID_RE), parts: z.number().int().min(1).max(DEVICE_MAX_PARTS),
    totalSize: z.number().int().positive(), modifiedAt: z.string().datetime({ offset: true }),
  }),
  z.object({ step: z.literal('ping'), stats: z.record(z.string(), z.union([z.string().max(200), z.number(), z.boolean()])).optional() }),
])

function signatureOk(secret: string, timestamp: string, rawBody: string, provided: string) {
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest()
  const normalized = provided.replace(/^sha256=/i, '').toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(normalized)) return false
  const given = Buffer.from(normalized, 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

const PLACEHOLDER: Record<string, string> = {
  audio: '[فويس]', image: '[صورة]', video: '[فيديو]', document: '[ملف]', sticker: '[ملصق]', location: '[موقع]', contacts: '[جهة اتصال]',
}

const MEDIA_LABEL = /^(رسالة صوتي[ةّ]+|مقطع صوتي|voice message|audio|صورة|photo|فيديو|video|ملصق|sticker|مستند|ملف|document|الموقع|موقع|location|جهة اتصال|contact|gif)\s*/i

/** نص الإشعار ⇒ نص الرسالة: «🎤 رسالة صوتية (0:12)» ⇒ «[فويس] (0:12)»، مثل صفوف النسخة الاحتياطية. */
function bodyOf(type: string, text: string) {
  const clean = text.trim()
  if (type === 'text' || type === 'other') return clean
  const rest = clean.replace(/^[\p{Extended_Pictographic}️\s]+/u, '').trim()
  const duration = /\(\d{1,2}:\d{2}\)/.exec(rest)?.[0]
  // «رسالة صوتية» / «صورة» / «Photo» نفسها لا تضيف شيئًا: يبقى المدة والتعليق فقط.
  const caption = rest.replace(MEDIA_LABEL, '').replace(/\(\d{1,2}:\d{2}\)/, '').trim()
  return [PLACEHOLDER[type] ?? `[${type}]`, duration, caption].filter(Boolean).join(' ')
}

export async function POST(request: Request) {
  const secret = process.env.WHATSAPP_DEVICE_SECRET
  const db = getStaffServiceClient()
  if (!secret || secret.length < 32 || !db) return reply({ error: 'جسر واتساب غير مهيأ على الخادم بعد.' }, 503)

  const timestamp = request.headers.get('x-wa-device-timestamp') ?? ''
  const signature = request.headers.get('x-wa-device-signature') ?? ''
  if (!/^\d{9,11}$/.test(timestamp) || !signature) return reply({ error: 'طلب غير مصرح' }, 401)
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > MAX_CLOCK_SKEW_SECONDS) {
    return reply({ error: 'ساعة الجوال غير مضبوطة' }, 401)
  }
  const rawBody = await request.text()
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) return reply({ error: 'الدفعة كبيرة' }, 413)
  if (!signatureOk(secret, timestamp, rawBody, signature)) return reply({ error: 'طلب غير مصرح' }, 401)

  let body: z.infer<typeof bodySchema>
  try {
    body = bodySchema.parse(JSON.parse(rawBody))
  } catch (error) {
    const details = error instanceof z.ZodError ? error.issues.slice(0, 3).map(issue => `${issue.path.join('.')}: ${issue.message}`) : undefined
    return reply({ error: 'بيانات غير صالحة', details }, 400)
  }

  const storage = db.storage.from(DEVICE_BUCKET)
  const bucketError = (message: string) => /bucket/i.test(message)
    ? reply({ error: 'حاوية جسر واتساب غير مفعّلة بعد (هجرة 20261212091342).' }, 500)
    : reply({ error: message }, 500)

  try {
    switch (body.step) {
      case 'messages': {
        if (!body.messages.length) return reply({ ok: true, received: 0 })
        const rows = body.messages.map(message => ({
          wa_message_id: `device:${message.key}`,
          phone_number_id: DEVICE_PHONE_ID,
          business_number: SHOP_BUSINESS_NUMBER,
          // بلا رقم معروف: «name:<الاسم>» — أدوات المساعد تعرضها بلا رقم، والاستيراد الليلي يصحّحها.
          customer_wa_id: message.phone || `name:${message.title}`,
          customer_name: message.title,
          direction: message.direction,
          origin: message.direction === 'in' ? 'customer' : 'phone_app',
          message_type: message.type === 'other' ? 'text' : message.type,
          body: bodyOf(message.type, message.text) || PLACEHOLDER[message.type] || '[رسالة]',
          sent_at: new Date(message.sentAt).toISOString(),
          payload: { source: 'device_notification', title: message.title, ...(message.debug ? { debug: message.debug } : {}) },
        }))
        const { error } = await db.from(WHATSAPP_MESSAGES_TABLE).upsert(rows, { onConflict: 'wa_message_id', ignoreDuplicates: true })
        if (error) throw new Error(error.message)
        return reply({ ok: true, received: rows.length })
      }

      case 'voice-upload': {
        const path = voiceStoragePath(body.name)
        const { data, error } = await storage.createSignedUploadUrl(path, { upsert: true })
        if (error || !data) return bucketError(error?.message ?? 'signed upload failed')
        return reply({ ok: true, path, uploadUrl: data.signedUrl })
      }

      case 'voice-done': {
        const path = voiceStoragePath(body.name)
        const savedAt = Date.parse(body.savedAt)
        const { data: candidates, error } = await db.from(WHATSAPP_MESSAGES_TABLE)
          .select('id, sent_at, media')
          .eq('phone_number_id', DEVICE_PHONE_ID).eq('message_type', 'audio').is('media', null)
          .gte('sent_at', new Date(savedAt - VOICE_MATCH_BEFORE_MS).toISOString())
          .lte('sent_at', new Date(savedAt + VOICE_MATCH_AFTER_MS).toISOString())
          .limit(20)
        if (error) throw new Error(error.message)
        const nearest = (candidates ?? [])
          .map(row => ({ row, gap: Math.abs(Date.parse(String(row.sent_at)) - savedAt) }))
          .sort((a, b) => a.gap - b.gap)[0]?.row
        if (nearest) {
          const { error: updateError } = await db.from(WHATSAPP_MESSAGES_TABLE)
            .update({ media: { voice: true, bucket: DEVICE_BUCKET, storage_path: path, file_name: body.name, linked_by: 'device_time' } })
            .eq('id', nearest.id)
          if (updateError) throw new Error(updateError.message)
        }
        return reply({ ok: true, linked: Boolean(nearest) })
      }

      case 'backup-upload': {
        const path = backupPartPath(body.backupId, body.part)
        const { data, error } = await storage.createSignedUploadUrl(path, { upsert: true })
        if (error || !data) return bucketError(error?.message ?? 'signed upload failed')
        return reply({ ok: true, path, uploadUrl: data.signedUrl })
      }

      case 'backup-done': {
        const { data: files, error: listError } = await storage.list(`backups/${body.backupId}`, { limit: 1000 })
        if (listError) return bucketError(listError.message)
        const parts = (files ?? []).filter(file => /^part-\d{3}$/.test(file.name))
        if (parts.length !== body.parts) return reply({ error: `وصل ${parts.length} من ${body.parts} أجزاء.` }, 409)
        const manifest = {
          backupId: body.backupId, parts: body.parts, totalSize: body.totalSize, modifiedAt: body.modifiedAt,
          completedAt: new Date().toISOString(), paths: Array.from({ length: body.parts }, (_, part) => backupPartPath(body.backupId, part)),
        }
        const { error } = await storage.upload(backupManifestPath(body.backupId), JSON.stringify(manifest), {
          upsert: true, contentType: 'application/json',
        })
        if (error) return bucketError(error.message)
        return reply({ ok: true })
      }

      case 'ping': {
        const heartbeat = { at: new Date().toISOString(), stats: body.stats ?? {} }
        const { error } = await storage.upload(HEARTBEAT_PATH, JSON.stringify(heartbeat), { upsert: true, contentType: 'application/json' })
        if (error) return bucketError(error.message)
        return reply({ ok: true, serverTime: heartbeat.at })
      }
    }
  } catch (error) {
    console.error('WhatsApp device bridge failed:', (error as Error).message)
    return reply({ error: 'تعذر الحفظ، رح يعيد التطبيق المحاولة.' }, 500)
  }
}
