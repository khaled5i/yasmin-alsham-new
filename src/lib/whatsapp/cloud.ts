// واتساب المحل الرسمي (WhatsApp Cloud API من Meta): قراءة أحداث الـ webhook، التحقق من توقيعها، وإرسال رد نصي.
//
// يُحمَّل من مسار /api/whatsapp/webhook/ ومن actions.ts (الذي يحمّله الجسر أيضًا)، فلا يستورد شيئًا من المشروع
// بمسارات @/. لا يكتب في القاعدة: يرجع صفوفًا جاهزة لجدول whatsapp_messages.
//
// المتغيرات (Vercel و .env.local):
//   WHATSAPP_WEBHOOK_VERIFY_TOKEN  نص نختاره نحن ونكتبه في إعداد الـ webhook عند Meta (للتحقق الأول GET).
//   WHATSAPP_APP_SECRET            «App secret» من إعدادات تطبيق Meta: يتحقق أن كل حدث POST من Meta فعلًا.
//   WHATSAPP_ACCESS_TOKEN          رمز مستخدم النظام (System user) الدائم، لإرسال الرسائل.
//   WHATSAPP_PHONE_NUMBER_IDS      (اختياري) معرّفات أرقام المحل المسموحة مفصولة بفواصل؛ غيرها يُتجاهل.
//   WHATSAPP_GRAPH_VERSION         (اختياري) نسخة Graph API، الافتراضي v27.0.

import { createHmac, timingSafeEqual } from 'node:crypto'

export const WHATSAPP_MESSAGES_TABLE = 'whatsapp_messages'
/** نافذة خدمة العملاء عند Meta: الرد النصي الحر مسموح خلال 24 ساعة من آخر رسالة للعميلة. */
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000
const BODY_MAX = 4096

export interface WhatsAppMessageRow {
  wa_message_id: string
  phone_number_id: string
  business_number: string | null
  customer_wa_id: string
  customer_name: string | null
  direction: 'in' | 'out'
  origin: 'customer' | 'phone_app' | 'assistant'
  message_type: string
  body: string | null
  media: Record<string, unknown> | null
  reply_to_wa_message_id: string | null
  sent_at: string
  payload: Record<string, unknown>
}

export interface WhatsAppStatusUpdate {
  wa_message_id: string
  delivery_status: string
  status_updated_at: string
  error_text: string | null
}

type Json = Record<string, unknown>
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {})
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(obj) : [])
const str = (value: unknown, max = 500) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim().slice(0, max) : '')
const digits = (value: unknown) => str(value, 30).replace(/\D/g, '')

/** طابع Meta بالثواني ⇒ ISO. */
function timestamp(value: unknown): string {
  const seconds = Number(value)
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : new Date().toISOString()
}

/** يتحقق أن جسم الطلب موقّع من Meta بسر التطبيق (X-Hub-Signature-256: sha256=…). */
export function verifyWebhookSignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header || !appSecret) return false
  const expected = `sha256=${createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex')}`
  const given = Buffer.from(header.trim())
  const wanted = Buffer.from(expected)
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}

const MEDIA_LABEL: Record<string, string> = {
  image: 'صورة', video: 'فيديو', audio: 'رسالة صوتية', document: 'ملف', sticker: 'ملصق',
}

/** النص الذي يُحفظ ويقرؤه المساعد، ووصف الوسائط إن وُجدت. */
function describe(message: Json): { body: string | null; media: Json | null } {
  const type = str(message.type, 40)
  if (type === 'text') return { body: str(obj(message.text).body, BODY_MAX) || null, media: null }
  if (type in MEDIA_LABEL) {
    const part = obj(message[type])
    const caption = str(part.caption, BODY_MAX)
    const filename = str(part.filename, 200)
    const voice = type === 'audio' && part.voice === true
    const label = voice ? 'رسالة صوتية' : MEDIA_LABEL[type]
    return {
      body: caption ? `[${label}] ${caption}` : `[${label}${filename ? `: ${filename}` : ''}]`,
      media: { id: str(part.id, 100) || null, mime_type: str(part.mime_type, 100) || null, filename: filename || null, voice },
    }
  }
  if (type === 'location') {
    const place = obj(message.location)
    const name = [str(place.name, 120), str(place.address, 200)].filter(Boolean).join(' — ')
    return { body: `[موقع${name ? `: ${name}` : ''}] ${str(place.latitude, 20)},${str(place.longitude, 20)}`, media: null }
  }
  if (type === 'contacts') {
    const names = list(message.contacts).map(contact => str(obj(contact.name).formatted_name, 80)).filter(Boolean)
    return { body: `[جهة اتصال${names.length ? `: ${names.join('، ')}` : ''}]`, media: null }
  }
  if (type === 'interactive') {
    const interactive = obj(message.interactive)
    const choice = str(obj(interactive.button_reply).title, 200) || str(obj(interactive.list_reply).title, 200)
    return { body: choice ? `[اختارت: ${choice}]` : '[رد تفاعلي]', media: null }
  }
  if (type === 'button') return { body: `[ضغطت: ${str(obj(message.button).text, 200)}]`, media: null }
  if (type === 'reaction') {
    const emoji = str(obj(message.reaction).emoji, 16)
    return { body: emoji ? `[تفاعلت بـ ${emoji}]` : '[أزالت تفاعلها]', media: null }
  }
  return { body: `[رسالة من نوع غير مدعوم: ${type || 'unknown'}]`, media: null }
}

/**
 * يحوّل حدث webhook من Meta إلى صفوف رسائل وتحديثات حالة.
 * allowedNumbers فارغ ⇒ كل أرقام الحساب مقبولة.
 */
export function parseWebhook(payload: unknown, allowedNumbers: string[] = []): { messages: WhatsAppMessageRow[]; statuses: WhatsAppStatusUpdate[] } {
  const messages: WhatsAppMessageRow[] = []
  const statuses: WhatsAppStatusUpdate[] = []
  const root = obj(payload)
  if (root.object !== 'whatsapp_business_account') return { messages, statuses }

  for (const entry of list(root.entry)) {
    for (const change of list(entry.changes)) {
      const field = str(change.field, 60)
      const value = obj(change.value)
      const metadata = obj(value.metadata)
      const phoneNumberId = str(metadata.phone_number_id, 40)
      if (!phoneNumberId || (allowedNumbers.length && !allowedNumbers.includes(phoneNumberId))) continue
      const businessNumber = digits(metadata.display_phone_number) || null
      const names = new Map(list(value.contacts).map(contact => [digits(contact.wa_id), str(obj(contact.profile).name, 80)]))

      if (field === 'messages') {
        for (const message of list(value.messages)) {
          const id = str(message.id, 200)
          const from = digits(message.from)
          if (!id || !from) continue
          const { body, media } = describe(message)
          messages.push({
            wa_message_id: id,
            phone_number_id: phoneNumberId,
            business_number: businessNumber,
            customer_wa_id: from,
            customer_name: names.get(from) || null,
            direction: 'in',
            origin: 'customer',
            message_type: str(message.type, 40) || 'unknown',
            body,
            media,
            reply_to_wa_message_id: str(obj(message.context).id, 200) || null,
            sent_at: timestamp(message.timestamp),
            payload: message,
          })
        }
        for (const status of list(value.statuses)) {
          const id = str(status.id, 200)
          if (!id) continue
          const errors = list(status.errors)
          statuses.push({
            wa_message_id: id,
            delivery_status: str(status.status, 20) || 'unknown',
            status_updated_at: timestamp(status.timestamp),
            error_text: errors.length
              ? errors.map(error => [str(error.title, 200), str(obj(error.error_data).details, 300)].filter(Boolean).join(': ')).join(' | ').slice(0, 600)
              : null,
          })
        }
      }

      // ما يرسله الموظفون من تطبيق واتساب بزنس على الجوال (ربط coexistence): حتى يعرف المساعد أن العميلة رُدّ عليها.
      if (field === 'smb_message_echoes') {
        for (const message of list(value.message_echoes)) {
          const id = str(message.id, 200)
          const to = digits(message.to)
          if (!id || !to) continue
          const { body, media } = describe(message)
          messages.push({
            wa_message_id: id,
            phone_number_id: phoneNumberId,
            business_number: businessNumber,
            customer_wa_id: to,
            customer_name: names.get(to) || null,
            direction: 'out',
            origin: 'phone_app',
            message_type: str(message.type, 40) || 'unknown',
            body,
            media,
            reply_to_wa_message_id: str(obj(message.context).id, 200) || null,
            sent_at: timestamp(message.timestamp),
            payload: message,
          })
        }
      }
    }
  }
  return { messages, statuses }
}

export type SendResult = { ok: true; waMessageId: string } | { ok: false; error: string }

/** رسالة خطأ عربية مفهومة من رد Meta. */
function sendError(code: number, message: string): string {
  if (code === 131047) return 'مرّ أكثر من 24 ساعة على آخر رسالة من العميلة؛ واتساب لا يسمح برد حر. أرسلها من تطبيق الجوال.'
  if (code === 190) return 'رمز الإرسال (WHATSAPP_ACCESS_TOKEN) غير صالح أو منتهي.'
  if (code === 131026) return 'الرقم غير مسجّل على واتساب أو لا يستقبل الرسائل.'
  return `رفض واتساب الإرسال: ${message || `خطأ ${code}`}`.slice(0, 300)
}

/** يرسل رسالة نصية من رقم المحل (ضمن نافذة الـ24 ساعة). */
export async function sendWhatsAppText(input: {
  phoneNumberId: string
  to: string
  body: string
  accessToken: string
  graphVersion?: string
}): Promise<SendResult> {
  const version = input.graphVersion || 'v27.0'
  try {
    const response = await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(input.phoneNumberId)}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${input.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: input.to,
        type: 'text',
        text: { preview_url: false, body: input.body.slice(0, BODY_MAX) },
      }),
      signal: AbortSignal.timeout(20_000),
    })
    const data = obj(await response.json().catch(() => ({})))
    const id = str(list(data.messages)[0]?.id, 200)
    if (response.ok && id) return { ok: true, waMessageId: id }
    const error = obj(data.error)
    return { ok: false, error: sendError(Number(error.code) || response.status, str(obj(error.error_data).details, 200) || str(error.message, 200)) }
  } catch (error) {
    return { ok: false, error: `تعذر الاتصال بواتساب: ${String((error as Error)?.message || error).slice(0, 200)}` }
  }
}
