import { createHmac, timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { getStaffServiceClient } from '@/lib/server/api-auth'
import {
  parseWebhook, WHATSAPP_CONTACTS_TABLE, WHATSAPP_MESSAGES_TABLE, WHATSAPP_SYNC_LOG_TABLE,
} from '@/lib/whatsapp/cloud'

/** يتحقق أن جسم الطلب موقّع من Meta بسر التطبيق (X-Hub-Signature-256: sha256=…).
 *  هنا لا في cloud.ts: cloud.ts يصل لحزمة المتصفح عبر chat.ts ← actions.ts، و node:crypto للخادم فقط. */
function verifyWebhookSignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header || !appSecret) return false
  const expected = `sha256=${createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex')}`
  const given = Buffer.from(header.trim())
  const wanted = Buffer.from(expected)
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}

/**
 * Webhook واتساب المحل الرسمي (Meta → هنا). العنوان في إعداد Meta: https://<الموقع>/api/whatsapp/webhook/
 * (بالشرطة الأخيرة: الموقع trailingSlash، وMeta لا تتبع التحويل).
 *
 * GET : تحقق Meta الأول (hub.verify_token يجب أن يساوي WHATSAPP_WEBHOOK_VERIFY_TOKEN).
 * POST: رسائل واردة، نسخ ما يُرسل من تطبيق الجوال، وحالات التسليم. يُرفض أي حدث غير موقّع بسر التطبيق.
 *       وبعد ربط coexistence وطلب المزامنة (scripts/whatsapp/sync-coexistence.mjs): المحادثات القديمة (history)
 *       ← whatsapp_messages، وجهات اتصال الجوال (smb_app_state_sync) ← whatsapp_contacts، وتقدّمها ← whatsapp_sync_log.
 *
 * لا يُرسل شيء ولا يُستدعى المساعد من هنا.
 * عند فشل حفظ رسائل أو جهات اتصال نرجع 500 فتعيد Meta الإرسال لاحقًا (المزامنة مرة وحدة، فلا نضيّعها)؛
 * الحفظ لا يكرر (wa_message_id و customer_wa_id فريدان). فشل سجل المزامنة لا يوقف شيئًا.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

// دفعات المحادثات القديمة أكبر من الرسائل العادية؛ Vercel يقبل لحد ~4.5MB.
const MAX_BODY_BYTES = 4_000_000
const CHUNK = 500

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const expected = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN
  if (!expected) return new NextResponse('not configured', { status: 503 })
  if (params.get('hub.mode') === 'subscribe' && params.get('hub.verify_token') === expected) {
    return new NextResponse(params.get('hub.challenge') ?? '', { status: 200, headers: { 'Content-Type': 'text/plain' } })
  }
  return new NextResponse('forbidden', { status: 403 })
}

export async function POST(request: NextRequest) {
  const appSecret = process.env.WHATSAPP_APP_SECRET
  if (!appSecret) return new NextResponse('not configured', { status: 503 })

  const raw = await request.text()
  if (raw.length > MAX_BODY_BYTES) return new NextResponse('too large', { status: 413 })
  if (!verifyWebhookSignature(raw, request.headers.get('x-hub-signature-256'), appSecret)) {
    return new NextResponse('bad signature', { status: 401 })
  }

  let payload: unknown
  try { payload = JSON.parse(raw) } catch { return new NextResponse('bad json', { status: 400 }) }

  const allowed = (process.env.WHATSAPP_PHONE_NUMBER_IDS ?? '').split(',').map(value => value.trim()).filter(Boolean)
  const { messages, statuses, contacts, syncLog, mediaUpdates } = parseWebhook(payload, allowed)
  if (!messages.length && !statuses.length && !contacts.length && !syncLog.length && !mediaUpdates.length) {
    return new NextResponse('ok', { status: 200 })
  }

  const db = getStaffServiceClient()
  if (!db) return new NextResponse('server misconfigured', { status: 500 })

  for (let start = 0; start < messages.length; start += CHUNK) {
    const { error } = await db.from(WHATSAPP_MESSAGES_TABLE)
      .upsert(messages.slice(start, start + CHUNK), { onConflict: 'wa_message_id', ignoreDuplicates: true })
    if (error) {
      console.error('whatsapp webhook: saving messages failed:', error.message)
      return new NextResponse('retry', { status: 500 })
    }
  }

  // جهات الاتصال: الإضافة/التعديل تحدّث الاسم؛ الحذف يعلّمها removed فقط ولا يمسح الاسم.
  // نفس الرقم مرتين بالدفعة يكسر upsert؛ نبقي آخر نسخة.
  const kept = [...new Map(contacts.filter(contact => !contact.removed).map(contact => [contact.customer_wa_id, contact])).values()]
  for (let start = 0; start < kept.length; start += CHUNK) {
    const rows = kept.slice(start, start + CHUNK).map(contact => ({ ...contact, updated_at: new Date().toISOString() }))
    const { error } = await db.from(WHATSAPP_CONTACTS_TABLE).upsert(rows, { onConflict: 'customer_wa_id' })
    if (error) {
      console.error('whatsapp webhook: saving contacts failed:', error.message)
      return new NextResponse('retry', { status: 500 })
    }
  }
  for (const contact of contacts.filter(item => item.removed)) {
    const { error } = await db.from(WHATSAPP_CONTACTS_TABLE)
      .update({ removed: true, synced_at: contact.synced_at, updated_at: new Date().toISOString() })
      .eq('customer_wa_id', contact.customer_wa_id)
    if (error) console.error('whatsapp webhook: contact removal failed:', error.message)
  }

  // وسائط رسائل قديمة: تُكمل صفًا موجودًا (وصل كـ media_placeholder) ولا تنشئ جديدًا.
  for (const update of mediaUpdates) {
    const { wa_message_id: id, ...patch } = update
    const { error } = await db.from(WHATSAPP_MESSAGES_TABLE).update(patch).eq('wa_message_id', id)
    if (error) console.error('whatsapp webhook: history media update failed:', error.message)
  }

  if (syncLog.length) {
    const { error } = await db.from(WHATSAPP_SYNC_LOG_TABLE).insert(syncLog)
    if (error) console.error('whatsapp webhook: sync log failed:', error.message)
  }

  for (const status of statuses) {
    const { wa_message_id: id, ...patch } = status
    const { error } = await db.from(WHATSAPP_MESSAGES_TABLE).update(patch).eq('wa_message_id', id)
    if (error) console.error('whatsapp webhook: status update failed:', error.message)
  }

  return new NextResponse('ok', { status: 200 })
}
