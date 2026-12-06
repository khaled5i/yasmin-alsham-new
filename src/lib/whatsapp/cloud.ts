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

// لا node:crypto هنا: الملف يصل لحزمة المتصفح (chat.ts ← actions.ts)؛ التحقق من التوقيع في route.ts.

export const WHATSAPP_MESSAGES_TABLE = 'whatsapp_messages'
export const WHATSAPP_CONTACTS_TABLE = 'whatsapp_contacts'
export const WHATSAPP_SYNC_LOG_TABLE = 'whatsapp_sync_log'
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
  /** للمحادثات القديمة الصادرة من المحل: حالتها كما في الجوال (read/delivered…). */
  delivery_status?: string | null
}

/** جهة اتصال من جوال المحل (smb_app_state_sync). removed ⇒ المحل حذفها: لا نمسح الاسم، نعلّمها فقط. */
export interface WhatsAppContactRow {
  customer_wa_id: string
  wa_user_id: string | null
  phone_number_id: string
  full_name: string | null
  first_name: string | null
  removed: boolean
  synced_at: string
  payload: Record<string, unknown>
}

/** سطر في whatsapp_sync_log: دفعة محادثات قديمة، دفعة جهات اتصال، أو رفض مشاركة المحادثات. */
export interface WhatsAppSyncLogRow {
  phone_number_id: string
  kind: 'request' | 'history' | 'contacts' | 'history_error'
  sync_type?: string | null
  request_id?: string | null
  phase?: number | null
  chunk_order?: number | null
  progress?: number | null
  item_count?: number | null
  error_code?: number | null
  error_text?: string | null
}

/** معرّفات الوسائط لرسائل قديمة وصلت أولًا كـ media_placeholder (آخر 14 يومًا قبل الربط فقط). */
export interface WhatsAppMediaUpdate {
  wa_message_id: string
  message_type: string
  body: string | null
  media: Record<string, unknown> | null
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
  // المحادثات القديمة: Meta لا تعطي محتوى الوسائط هنا (تصل معرّفاتها لاحقًا لآخر 14 يومًا فقط).
  if (type === 'media_placeholder') return { body: '[وسائط من محادثة قديمة]', media: null }
  if (type === 'revoke') return { body: '[حذف رسالة]', media: null }
  if (type === 'reaction') {
    const emoji = str(obj(message.reaction).emoji, 16)
    return { body: emoji ? `[تفاعلت بـ ${emoji}]` : '[أزالت تفاعلها]', media: null }
  }
  return { body: `[رسالة من نوع غير مدعوم: ${type || 'unknown'}]`, media: null }
}

const int = (value: unknown): number | null => {
  const number = Math.trunc(Number(value))
  return Number.isFinite(number) ? number : null
}

export interface ParsedWebhook {
  messages: WhatsAppMessageRow[]
  statuses: WhatsAppStatusUpdate[]
  contacts: WhatsAppContactRow[]
  syncLog: WhatsAppSyncLogRow[]
  mediaUpdates: WhatsAppMediaUpdate[]
}

/**
 * يحوّل حدث webhook من Meta إلى صفوف رسائل وتحديثات حالة، ومعها (بعد ربط coexistence) المحادثات القديمة
 * (حقل history) وجهات اتصال جوال المحل (حقل smb_app_state_sync).
 * allowedNumbers فارغ ⇒ كل أرقام الحساب مقبولة.
 */
export function parseWebhook(payload: unknown, allowedNumbers: string[] = []): ParsedWebhook {
  const messages: WhatsAppMessageRow[] = []
  const statuses: WhatsAppStatusUpdate[] = []
  const contacts: WhatsAppContactRow[] = []
  const syncLog: WhatsAppSyncLogRow[] = []
  const mediaUpdates: WhatsAppMediaUpdate[] = []
  const result = { messages, statuses, contacts, syncLog, mediaUpdates }
  const root = obj(payload)
  if (root.object !== 'whatsapp_business_account') return result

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

      // المحادثات القديمة (لحد 6 أشهر) بعد طلب المزامنة: دفعات history[] فيها threads لكل عميلة.
      if (field === 'history') {
        // دفعة لاحقة فيها معرّفات وسائط رسائل وصلت قبل كـ media_placeholder (value.messages مباشرة).
        for (const message of list(value.messages)) {
          const id = str(message.id, 200)
          const type = str(message.type, 40)
          if (!id || !(type in MEDIA_LABEL)) continue
          const { body, media } = describe(message)
          mediaUpdates.push({ wa_message_id: id, message_type: type, body, media })
        }

        for (const chunk of list(value.history)) {
          const errors = list(chunk.errors)
          if (errors.length) {
            syncLog.push({
              phone_number_id: phoneNumberId,
              kind: 'history_error',
              error_code: int(errors[0].code),
              error_text: errors.map(error => [str(error.title, 200), str(obj(error.error_data).details, 300)].filter(Boolean).join(': ')).join(' | ').slice(0, 600) || null,
            })
            continue
          }
          let count = 0
          for (const thread of list(chunk.threads)) {
            const context = obj(thread.context)
            const userId = str(context.user_id, 100)
            const customer = digits(thread.id) || digits(context.wa_id) || (userId ? `user:${userId}` : '')
            if (!customer) continue
            for (const message of list(thread.messages)) {
              const id = str(message.id, 200)
              if (!id) continue
              const from = digits(message.from)
              // from = رقم المحل ⇒ رسالة من المحل؛ غير ذلك (أو غائب) ⇒ من العميلة.
              const fromShop = Boolean(from) && (businessNumber ? from === businessNumber : from !== customer)
              const { body, media } = describe(message)
              messages.push({
                wa_message_id: id,
                phone_number_id: phoneNumberId,
                business_number: businessNumber,
                customer_wa_id: customer,
                customer_name: null,
                direction: fromShop ? 'out' : 'in',
                origin: fromShop ? 'phone_app' : 'customer',
                message_type: str(message.type, 40) || 'unknown',
                body,
                media,
                reply_to_wa_message_id: str(obj(message.context).id, 200) || null,
                sent_at: timestamp(message.timestamp),
                payload: message,
                delivery_status: fromShop ? (str(obj(message.history_context).status, 20).toLowerCase() || null) : null,
              })
              count += 1
            }
          }
          const meta = obj(chunk.metadata)
          syncLog.push({
            phone_number_id: phoneNumberId,
            kind: 'history',
            phase: int(meta.phase),
            chunk_order: int(meta.chunk_order),
            progress: int(meta.progress),
            item_count: count,
          })
        }
      }

      // جهات اتصال جوال المحل (الاسم كما حفظه المحل)، بعد طلب المزامنة ثم مع كل تعديل على الجوال.
      if (field === 'smb_app_state_sync') {
        let count = 0
        for (const item of list(value.state_sync)) {
          if (str(item.type, 30) !== 'contact') continue
          const contact = obj(item.contact)
          const userId = str(contact.user_id, 100)
          const key = digits(contact.phone_number) || (userId ? `user:${userId}` : '')
          if (!key) continue
          contacts.push({
            customer_wa_id: key,
            wa_user_id: userId || null,
            phone_number_id: phoneNumberId,
            full_name: str(contact.full_name, 120) || null,
            first_name: str(contact.first_name, 80) || null,
            removed: str(item.action, 20) === 'remove',
            synced_at: timestamp(obj(item.metadata).timestamp),
            payload: item,
          })
          count += 1
        }
        if (count) syncLog.push({ phone_number_id: phoneNumberId, kind: 'contacts', item_count: count })
      }
    }
  }
  return result
}

export type SyncRequestResult = { ok: true; requestId: string | null } | { ok: false; error: string }

/**
 * يطلب من Meta مزامنة ربط coexistence لرقم المحل: 'smb_app_state_sync' (جهات الاتصال) ثم 'history' (المحادثات).
 * مرة وحدة لكل نوع، وخلال 24 ساعة من الربط؛ بعدها لازم فك الربط وإعادته.
 */
export async function requestCoexistenceSync(input: {
  phoneNumberId: string
  syncType: 'smb_app_state_sync' | 'history'
  accessToken: string
  graphVersion?: string
}): Promise<SyncRequestResult> {
  const version = input.graphVersion || 'v27.0'
  try {
    const response = await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(input.phoneNumberId)}/smb_app_data`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${input.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: input.syncType }),
      signal: AbortSignal.timeout(20_000),
    })
    const data = obj(await response.json().catch(() => ({})))
    if (response.ok) return { ok: true, requestId: str(data.request_id, 200) || null }
    const error = obj(data.error)
    return { ok: false, error: `${str(error.code, 20) || response.status}: ${str(obj(error.error_data).details, 300) || str(error.message, 300)}` }
  } catch (error) {
    return { ok: false, error: `تعذر الاتصال بواتساب: ${String((error as Error)?.message || error).slice(0, 200)}` }
  }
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
