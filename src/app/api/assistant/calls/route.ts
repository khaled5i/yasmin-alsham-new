import { NextRequest, NextResponse } from 'next/server'
import { getStaffServiceClient, requireActiveStaff } from '@/lib/server/api-auth'
import { ASSISTANT_MESSAGES_TABLE, canUseAssistant } from '@/lib/assistant/chat'
import {
  ASSISTANT_CALLS_BUCKET,
  ASSISTANT_CALL_MAX_BYTES,
  ASSISTANT_CALL_MAX_SECONDS,
  ASSISTANT_CALL_MIN_SECONDS,
  callHistory,
  callLabel,
  lookupCaller,
  phoneKey,
  type AssistantCallMeta,
  type CallDirection,
} from '@/lib/assistant/calls'

/**
 * تسجيلات مكالمات المدير من تطبيق الفقاعة (android/assistantbubble) ⇒ المساعد.
 * POST { step: 'upload', phone, direction, startedAt, durationSec, size, ext }
 *      ⇒ { path, uploadUrl }: رابط رفع موقّع لمرة واحدة؛ التطبيق يرفع الملف مباشرة إلى التخزين (PUT)
 *        فلا يمر الصوت عبر Vercel (حدّ 4.5 ميغابايت).
 * POST { step: 'complete', path, phone, direction, startedAt, durationSec }
 *      ⇒ { conversationId, messageId }: رسالة pending في محادثة جديدة، فيها meta.call. الجسر يفرّغها ويرد.
 *        إعادة الإرسال لنفس الملف ترجع نفس الرسالة (لا تكرار).
 * GET ?order=<id> ⇒ { calls }: مكالمات زبونة الطلب الملخّصة (قسم «المكالمات» في نافذة الطلب)، مع نص كل مكالمة.
 * الحاوية خاصة (هجرة 20261207120000)؛ لا يقرأ منها إلا مفتاح الخدمة، والجسر يحذف الصوت بعد التفريغ.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const EXTENSIONS = new Set(['m4a', 'mp3', 'amr', '3gp', 'ogg', 'wav', 'aac', 'opus'])
const PATH = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.([a-z0-9]{2,4})$/

interface CallBody {
  step?: unknown; phone?: unknown; direction?: unknown; startedAt?: unknown; durationSec?: unknown; size?: unknown; ext?: unknown; path?: unknown
}

function callFields(body: CallBody): { ok: true; value: Omit<AssistantCallMeta, 'path'> } | { ok: false; error: string } {
  const phone = typeof body.phone === 'string' ? body.phone.trim().slice(0, 30) : ''
  const direction: CallDirection = body.direction === 'out' ? 'out' : 'in'
  const started = typeof body.startedAt === 'string' ? new Date(body.startedAt) : null
  const durationSec = Math.round(Number(body.durationSec))
  if (!started || Number.isNaN(started.getTime())) return { ok: false, error: 'وقت المكالمة غير صحيح.' }
  if (!Number.isFinite(durationSec) || durationSec < ASSISTANT_CALL_MIN_SECONDS || durationSec > ASSISTANT_CALL_MAX_SECONDS) {
    return { ok: false, error: 'مدة المكالمة خارج الحدود.' }
  }
  return { ok: true, value: { phone, direction, startedAt: started.toISOString(), durationSec } }
}

export async function POST(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response
  if (!canUseAssistant(auth.staff.role)) return reply({ error: 'المساعد متاح للمدير الأكبر فقط.' }, 403)
  const db = getStaffServiceClient()
  if (!db) return reply({ error: 'خطأ في إعدادات الخادم' }, 500)
  const userId = auth.staff.userId

  const body = await request.json().catch(() => null) as CallBody | null
  if (!body) return reply({ error: 'طلب غير صحيح.' }, 400)
  const fields = callFields(body)
  if (!fields.ok) return reply({ error: fields.error }, 400)
  const storage = db.storage.from(ASSISTANT_CALLS_BUCKET)

  try {
    if (body.step === 'upload') {
      const ext = typeof body.ext === 'string' ? body.ext.toLowerCase().replace(/^\./, '') : ''
      if (!EXTENSIONS.has(ext)) return reply({ error: 'نوع التسجيل غير مدعوم.' }, 415)
      const size = Number(body.size)
      if (!Number.isFinite(size) || size <= 0 || size > ASSISTANT_CALL_MAX_BYTES) return reply({ error: 'حجم التسجيل خارج الحدود.' }, 413)
      const path = `${userId}/${crypto.randomUUID()}.${ext}`
      const { data, error } = await storage.createSignedUploadUrl(path)
      if (error || !data) throw new Error(error?.message ?? 'signed upload failed')
      return reply({ path, uploadUrl: data.signedUrl })
    }

    if (body.step === 'complete') {
      const path = typeof body.path === 'string' ? body.path : ''
      if (!PATH.test(path) || !path.startsWith(`${userId}/`)) return reply({ error: 'ملف غير صحيح.' }, 400)

      const { data: existing } = await db.from(ASSISTANT_MESSAGES_TABLE)
        .select('id, conversation_id').eq('user_id', userId).eq('meta->call->>path', path).limit(1).maybeSingle()
      if (existing) return reply({ conversationId: existing.conversation_id, messageId: existing.id })

      const name = path.slice(userId.length + 1)
      const { data: files, error: listError } = await storage.list(userId, { search: name, limit: 1 })
      if (listError) throw new Error(listError.message)
      if (!files?.some(file => file.name === name)) return reply({ error: 'التسجيل ما وصل بعد.' }, 409)

      const caller = phoneKey(fields.value.phone) ? await lookupCaller(db, fields.value.phone).catch(() => null) : null
      const call: AssistantCallMeta = {
        ...fields.value,
        path,
        phoneKey: phoneKey(fields.value.phone) || undefined,
        customerName: caller?.name ?? null,
        orderNumbers: caller?.orders.map(order => order.number) ?? [],
      }
      const conversationId = crypto.randomUUID()
      const { data: saved, error } = await db.from(ASSISTANT_MESSAGES_TABLE)
        .insert({ conversation_id: conversationId, user_id: userId, role: 'user', content: callLabel(call), status: 'pending', meta: { call } })
        .select('id').single()
      if (error) throw new Error(error.message)
      return reply({ conversationId, messageId: saved.id })
    }

    return reply({ error: 'خطوة غير معروفة.' }, 400)
  } catch (error) {
    console.error('assistant calls:', (error as Error).message)
    return reply({ error: /bucket/i.test((error as Error).message) ? 'حاوية المكالمات غير مفعّلة بعد (هجرة 20261207120000).' : 'تعذر استلام المكالمة.' }, 500)
  }
}

export async function GET(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response
  if (!canUseAssistant(auth.staff.role)) return reply({ error: 'المساعد متاح للمدير الأكبر فقط.' }, 403)
  const db = getStaffServiceClient()
  if (!db) return reply({ error: 'خطأ في إعدادات الخادم' }, 500)

  const orderId = request.nextUrl.searchParams.get('order') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return reply({ error: 'طلب غير صحيح.' }, 400)
  try {
    const { data: order, error } = await db.from('orders').select('client_phone').eq('id', orderId).maybeSingle()
    if (error) throw new Error(error.message)
    if (!order?.client_phone || !phoneKey(order.client_phone)) return reply({ calls: [] })
    const calls = await callHistory(db, { phone: order.client_phone, limit: 30, withTranscripts: true })
    // رد المساعد الكامل لا يلزم القسم: الملخص يكفي
    return reply({ calls: calls.map(call => ({ ...call, reply: undefined })) })
  } catch (error) {
    console.error('assistant calls list:', (error as Error).message)
    return reply({ error: 'تعذر تحميل المكالمات.' }, 500)
  }
}
