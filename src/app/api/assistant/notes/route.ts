import { NextRequest, NextResponse } from 'next/server'
import { getStaffServiceClient, requireActiveStaff } from '@/lib/server/api-auth'
import { ASSISTANT_NOTE_MAX_LENGTH, ASSISTANT_NOTES_TABLE, canUseAssistant } from '@/lib/assistant/chat'

/**
 * ملاحظات المدير الدائمة للمساعد (جدول assistant_notes، هجرة 20261206105135).
 *
 * GET               ⇒ الملاحظات الحالية؛ learned = درس حفظه المساعد بنفسه من خطئه (created_by فارغ)
 * POST { content }  ⇒ يضيف ملاحظة
 * DELETE ?id=<uuid> ⇒ يحذفها (حذف ناعم)
 * الجسر يقرؤها مع كل رسالة، فالتغيير يسري من الرسالة التالية.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_NOTES = 40
/** دروس المساعد (يُبقي الجسر أحدث 20 منها، scripts/ai-bridge/assistant-chat.mjs) */
const MAX_LESSONS = 20

async function authorize(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return { response: auth.response }
  if (!canUseAssistant(auth.staff.role)) return { response: reply({ error: 'المساعد متاح للمدير الأكبر فقط.' }, 403) }
  const db = getStaffServiceClient()
  if (!db) return { response: reply({ error: 'خطأ في إعدادات الخادم' }, 500) }
  return { db, userId: auth.staff.userId }
}

const failure = (message: string) => {
  console.error('assistant notes:', message)
  return reply({ error: /assistant_notes/.test(message) ? 'الملاحظات الدائمة غير مفعّلة بعد (هجرة 20261206105135).' : 'تعذر حفظ الملاحظات.' }, 500)
}

type ServiceClient = NonNullable<ReturnType<typeof getStaffServiceClient>>

async function list(db: ServiceClient) {
  const { data, error } = await db.from(ASSISTANT_NOTES_TABLE).select('id, content, created_at, created_by')
    .is('deleted_at', null).order('created_at').limit(MAX_NOTES + MAX_LESSONS)
  return {
    data: (data ?? []).map(({ created_by, ...note }) => ({ ...note, learned: !created_by })),
    error,
  }
}

export async function GET(request: NextRequest) {
  const access = await authorize(request)
  if (!access.db) return access.response
  const { data, error } = await list(access.db)
  if (error) return failure(error.message)
  return reply({ notes: data ?? [] })
}

export async function POST(request: NextRequest) {
  const access = await authorize(request)
  if (!access.db) return access.response
  const body = await request.json().catch(() => null) as { content?: unknown } | null
  const content = typeof body?.content === 'string' ? body.content.replace(/\s+/g, ' ').trim() : ''
  if (content.length < 3) return reply({ error: 'اكتب الملاحظة أولًا.' }, 400)
  if (content.length > ASSISTANT_NOTE_MAX_LENGTH) return reply({ error: `الملاحظة أطول من ${ASSISTANT_NOTE_MAX_LENGTH} حرف.` }, 400)
  const { count, error: countError } = await access.db.from(ASSISTANT_NOTES_TABLE).select('id', { count: 'exact', head: true })
    .is('deleted_at', null).not('created_by', 'is', null)
  if (countError) return failure(countError.message)
  if ((count ?? 0) >= MAX_NOTES) return reply({ error: `الحد ${MAX_NOTES} ملاحظة؛ احذف ملاحظة قديمة أولًا.` }, 409)
  const { error } = await access.db.from(ASSISTANT_NOTES_TABLE).insert({ content, created_by: access.userId })
  if (error) return failure(error.message)
  const { data, error: listError } = await list(access.db)
  if (listError) return failure(listError.message)
  return reply({ notes: data ?? [] })
}

export async function DELETE(request: NextRequest) {
  const access = await authorize(request)
  if (!access.db) return access.response
  const id = request.nextUrl.searchParams.get('id') ?? ''
  if (!UUID.test(id)) return reply({ error: 'ملاحظة غير صحيحة.' }, 400)
  const { error } = await access.db.from(ASSISTANT_NOTES_TABLE).update({ deleted_at: new Date().toISOString() }).eq('id', id).is('deleted_at', null)
  if (error) return failure(error.message)
  const { data, error: listError } = await list(access.db)
  if (listError) return failure(listError.message)
  return reply({ notes: data ?? [] })
}
