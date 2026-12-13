import { after, type NextRequest } from 'next/server'
import { z } from 'zod'
import { getStaffServiceClient, requireActiveStaff } from '@/lib/server/api-auth'
import { errorResponse, jsonResponse } from '@/lib/server/fabric-store/http'
import {
  allowedContacts, cleanAttachments, isMissingRelation, isThreadMember, loadMessenger, loadThreadView, staffMessageDeps,
} from '@/lib/server/staff-messages'
import { createStaffMessages, deliverStaffMessages, translateStaffMessage } from '@/lib/staff-messages/core'
import { STAFF_LANGS, STAFF_MESSAGES_BUCKET, STAFF_MESSAGE_MAX_BYTES, type StaffLang, type StaffUnreadSummary } from '@/lib/staff-messages/types'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * «الرسائل» — المراسلة الداخلية (هجرة 20261210160000_staff_messages).
 *
 * GET  ?view=unread                      ملخص خفيف للاستطلاع (عدد غير المقروء + التنويهات)
 *      ?view=threads[&all=1]             قائمة المحادثات (all = كل محادثات الموقع، للمدير الأكبر)
 *      ?view=contacts                    من أستطيع مراسلته
 *      ?view=thread&id=…[&before|after][&read=1]
 * POST { action: 'send' | 'upload-url' | 'read' | 'ack' | 'translate' | 'archive' | 'language', … }
 *
 * كل شيء بمفتاح الخدمة بعد التحقق من الحساب؛ الجداول مغلقة على المتصفح.
 */

const uuid = z.string().uuid()
const iso = z.string().datetime({ offset: true })

export async function GET(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response
  const db = getStaffServiceClient()
  if (!db) return errorResponse(500, 'server', 'server not configured')
  const params = request.nextUrl.searchParams
  const view = params.get('view') ?? 'threads'
  const me = await loadMessenger(db, auth.staff.userId, auth.staff.role)

  if (view === 'unread') {
    const { data, error } = await db.rpc('staff_message_unread', { p_user: me.userId })
    if (error) {
      if (!isMissingRelation(error)) console.error('staff messages: unread failed', error.message)
      return jsonResponse({ ok: true, enabled: !isMissingRelation(error), unread: 0, threads: 0, latest: null, important: [] } satisfies StaffUnreadSummary & { ok: true })
    }
    const summary = (data ?? {}) as Partial<StaffUnreadSummary>
    return jsonResponse({
      ok: true, enabled: true, unread: Number(summary.unread ?? 0), threads: Number(summary.threads ?? 0),
      latest: summary.latest ?? null, important: summary.important ?? [],
    })
  }

  if (view === 'threads') {
    const all = params.get('all') === '1' && me.isOwner
    const { data, error } = await db.rpc('staff_message_threads', { p_user: me.userId, p_all: all, p_limit: 300 })
    if (error) {
      if (isMissingRelation(error)) return jsonResponse({ ok: true, enabled: false, threads: [] })
      console.error('staff messages: threads failed', error.message)
      return errorResponse(503, 'unavailable', 'تعذر تحميل المحادثات')
    }
    return jsonResponse({ ok: true, enabled: true, threads: data ?? [], me: { id: me.userId, isManager: me.isManager, isOwner: me.isOwner } })
  }

  if (view === 'contacts') {
    return jsonResponse({ ok: true, contacts: await allowedContacts(db, me), me: { id: me.userId, isManager: me.isManager, isOwner: me.isOwner } })
  }

  if (view === 'thread') {
    const id = uuid.safeParse(params.get('id'))
    const before = params.get('before') ? iso.safeParse(params.get('before')) : null
    const afterParam = params.get('after') ? iso.safeParse(params.get('after')) : null
    if (!id.success || before?.success === false || afterParam?.success === false) return errorResponse(400, 'bad-request', 'bad request')
    const result = await loadThreadView(db, me, id.data, {
      before: before?.data ?? null, after: afterParam?.data ?? null, markRead: params.get('read') === '1',
    })
    if (!result) return errorResponse(404, 'not-found', 'المحادثة غير موجودة')
    return jsonResponse({ ok: true, ...result, me: { id: me.userId, isManager: me.isManager, isOwner: me.isOwner } })
  }

  return errorResponse(400, 'bad-request', 'bad request')
}

const attachmentsSchema = z.array(z.record(z.string(), z.unknown())).max(11).default([])

const postSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('send'),
    thread_id: uuid.optional(),
    to: z.array(uuid).max(200).optional(),
    mode: z.enum(['separate', 'group']).default('separate'),
    title: z.string().max(80).optional(),
    body: z.string().max(8000).optional(),
    attachments: attachmentsSchema,
    important: z.boolean().default(false),
    /** تنويه «لازم يرد» (مع important فقط) */
    requires_reply: z.boolean().default(false),
    reply_to: uuid.optional(),
    order_number: z.string().max(20).optional(),
  }),
  z.object({
    action: z.literal('upload-url'),
    kind: z.enum(['image', 'audio']),
    mime: z.string().max(80),
    size: z.number().int().positive().max(STAFF_MESSAGE_MAX_BYTES),
  }),
  z.object({ action: z.literal('read'), thread_id: uuid }),
  z.object({ action: z.literal('ack'), message_id: uuid, reply: z.string().max(2000).optional() }),
  z.object({ action: z.literal('translate'), message_id: uuid, lang: z.enum(STAFF_LANGS as [StaffLang, ...StaffLang[]]) }),
  z.object({ action: z.literal('archive'), thread_id: uuid, archived: z.boolean() }),
  z.object({ action: z.literal('language'), lang: z.enum(STAFF_LANGS as [StaffLang, ...StaffLang[]]) }),
])

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'image/heif': 'heif',
  'audio/webm': 'webm', 'video/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/aac': 'aac', 'audio/x-m4a': 'm4a',
}

export async function POST(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response
  const db = getStaffServiceClient()
  if (!db) return errorResponse(500, 'server', 'server not configured')
  const parsed = postSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return errorResponse(400, 'bad-request', 'bad request')
  const body = parsed.data
  const me = await loadMessenger(db, auth.staff.userId, auth.staff.role)

  if (body.action === 'upload-url') {
    const mime = body.mime.split(';')[0].trim().toLowerCase()
    const ext = EXT[mime]
    if (!ext || (body.kind === 'image') !== mime.startsWith('image/')) return errorResponse(415, 'bad-type', 'نوع الملف غير مدعوم')
    const month = new Date().toISOString().slice(0, 7)
    const path = `u/${me.userId}/${month}/${crypto.randomUUID()}.${ext}`
    const { data, error } = await db.storage.from(STAFF_MESSAGES_BUCKET).createSignedUploadUrl(path)
    if (error || !data) {
      console.error('staff messages: upload url failed', error?.message)
      return errorResponse(503, 'unavailable', 'تعذر تجهيز الرفع')
    }
    return jsonResponse({ ok: true, path: data.path, token: data.token })
  }

  if (body.action === 'send') {
    const attachments = cleanAttachments(body.attachments, me.userId)
    if (!attachments) return errorResponse(400, 'bad-attachments', 'مرفقات غير صالحة')
    const text = (body.body ?? '').trim()
    if (!text && !attachments.length) return errorResponse(400, 'empty', 'الرسالة فارغة')
    if (body.important && !me.isManager) return errorResponse(403, 'forbidden', 'التنويه للمدراء فقط')

    let replyTo: string | null = null
    if (body.thread_id) {
      if (!(await isThreadMember(db, body.thread_id, me.userId))) return errorResponse(403, 'forbidden', 'لست عضواً في هذه المحادثة')
      if (body.reply_to) {
        const { data } = await db.from('staff_messages').select('id').eq('id', body.reply_to).eq('thread_id', body.thread_id).maybeSingle()
        replyTo = data?.id ?? null
      }
    } else {
      const to = [...new Set(body.to ?? [])]
      if (!to.length) return errorResponse(400, 'no-recipients', 'اختر لمن ترسل')
      if (to.length > 1 && !me.isManager) return errorResponse(403, 'forbidden', 'الرسالة الجماعية للمدراء فقط')
      const allowed = new Set((await allowedContacts(db, me)).map(contact => contact.id))
      if (to.some(id => !allowed.has(id))) return errorResponse(403, 'forbidden', 'لا يمكنك مراسلة هذا الشخص')
    }

    let orderId: string | null = null
    let orderNumber: string | null = null
    if (body.order_number?.trim()) {
      const { data } = await db.from('orders').select('id, order_number').eq('order_number', body.order_number.trim()).is('deleted_at', null).maybeSingle()
      if (data) { orderId = data.id; orderNumber = String(data.order_number) }
    }

    try {
      const created = await createStaffMessages(db, {
        senderKind: 'user', senderId: me.userId,
        threadId: body.thread_id ?? null, to: body.thread_id ? undefined : body.to,
        mode: body.mode, title: body.title ?? null, body: text || null, attachments,
        important: body.important, requiresReply: body.important && body.requires_reply, replyTo, orderId, orderNumber,
      })
      // الترجمة والإشعار بعد الرد على المرسل (لا ينتظرهما)
      after(() => deliverStaffMessages(db, created, staffMessageDeps()))
      return jsonResponse({ ok: true, messages: created.map(item => ({ id: item.id, thread_id: item.threadId })) })
    } catch (error) {
      const message = (error as Error).message ?? ''
      console.error('staff messages: send failed', message)
      if (isMissingRelation({ message })) return errorResponse(503, 'not-enabled', 'نظام الرسائل غير مفعّل بعد')
      return errorResponse(500, 'send-failed', 'تعذر الإرسال')
    }
  }

  if (body.action === 'read') {
    await db.from('staff_thread_members').update({ last_read_at: new Date().toISOString() })
      .eq('thread_id', body.thread_id).eq('user_id', me.userId)
    return jsonResponse({ ok: true })
  }

  if (body.action === 'archive') {
    await db.from('staff_thread_members').update({ archived_at: body.archived ? new Date().toISOString() : null })
      .eq('thread_id', body.thread_id).eq('user_id', me.userId)
    return jsonResponse({ ok: true })
  }

  if (body.action === 'language') {
    const { error } = await db.from('staff_message_prefs').upsert({ user_id: me.userId, language: body.lang, updated_at: new Date().toISOString() })
    if (error && !isMissingRelation(error)) console.error('staff messages: language failed', error.message)
    return jsonResponse({ ok: true })
  }

  // ack / translate: الرسالة في محادثة أنا عضو فيها (أو المدير الأكبر للترجمة)
  const { data: message } = await db.from('staff_messages').select('*').eq('id', body.message_id).maybeSingle()
  if (!message) return errorResponse(404, 'not-found', 'غير موجود')
  const member = await isThreadMember(db, message.thread_id, me.userId)

  if (body.action === 'ack') {
    if (!member) return errorResponse(403, 'forbidden', 'غير مسموح')
    // الرد المكتوب يدخل المحادثة كرد على التنويه. تنويه «لازم يرد» ما بينسكر بلاه.
    const reply = (body.reply ?? '').trim()
    if (reply) {
      try {
        const created = await createStaffMessages(db, {
          senderKind: 'user', senderId: me.userId, threadId: message.thread_id, body: reply, replyTo: message.id,
        })
        after(() => deliverStaffMessages(db, created, staffMessageDeps()))
      } catch (error) {
        console.error('staff messages: ack reply failed', (error as Error).message)
        return errorResponse(500, 'send-failed', 'تعذر إرسال الرد')
      }
    } else if (message.requires_reply) {
      const { data: earlier } = await db.from('staff_messages').select('id')
        .eq('thread_id', message.thread_id).eq('sender_id', me.userId).gt('created_at', message.created_at).limit(1)
      if (!earlier?.length) return errorResponse(400, 'reply-required', 'اكتب ردك أول، وبعدين بتنسكر الشاشة')
    }
    await db.from('staff_message_acks').upsert({ message_id: message.id, user_id: me.userId }, { onConflict: 'message_id,user_id', ignoreDuplicates: true })
    return jsonResponse({ ok: true })
  }

  if (!member && !me.isOwner) return errorResponse(403, 'forbidden', 'غير مسموح')
  const translated = await translateStaffMessage(db, message.id, body.lang, staffMessageDeps())
  if (!translated) return errorResponse(503, 'not-translated', 'تعذرت الترجمة')
  return jsonResponse({ ok: true, text: translated })
}
