import { NextRequest, NextResponse } from 'next/server'
import { getStaffServiceClient, requireActiveStaff } from '@/lib/server/api-auth'
import {
  ASSISTANT_CONVERSATIONS_TABLE,
  ASSISTANT_CONVERSATION_TITLE_MAX,
  ASSISTANT_MESSAGES_TABLE,
  canUseAssistant,
  type AssistantConversationKind,
  type AssistantConversationView,
} from '@/lib/assistant/chat'

/**
 * سجل محادثات المساعد (مثل تطبيقات الذكاء الاصطناعي) — المدير الأكبر فقط (canUseAssistant).
 *
 * GET ?kind=chats|calls&q=<نص> ⇒ قائمة المحادثات: المثبتة أولًا ثم الأحدث. chats = محادثات المدير، calls = مكالمات
 *     الفقاعة وتحليل الأسبوع. q يبحث في نص كل الرسائل (أسئلة المدير وردود المساعد).
 * PATCH { id, title?, pinned?, hidden? } ⇒ إعادة تسمية (title: null يرجع لأول رسالة)، تثبيت، أو إرجاع محادثة محذوفة.
 * DELETE ?id=<uuid> ⇒ يحذفها من القائمة فقط؛ الرسائل تبقى في assistant_messages للمراجعة.
 *
 * الرسائل نفسها في assistant_messages؛ الاسم والتثبيت والحذف في assistant_conversations (هجرة 20261207081616).
 * قبل تطبيق الهجرة: القائمة تعمل، و manageable=false (لا تسمية ولا تثبيت ولا حذف).
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** رسائل المدير التي تُبنى منها القائمة (الأحدث). تكفي مئات المحادثات. */
const SCAN_LIMIT = 2000
const LIST_LIMIT = 300
/** نتائج البحث: أقصى عدد محادثات (معرّفاتها تذهب في رابط الاستعلام التالي). */
const SEARCH_LIMIT = 150
const TITLE_PREVIEW = 80
const NOT_READY = 'سجل المحادثات يحتاج تفعيل (هجرة 20261207081616).'

type ServiceClient = NonNullable<ReturnType<typeof getStaffServiceClient>>

async function authorize(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return { response: auth.response }
  if (!canUseAssistant(auth.staff.role)) return { response: reply({ error: 'المساعد متاح للمدير الأكبر فقط.' }, 403) }
  const db = getStaffServiceClient()
  if (!db) return { response: reply({ error: 'خطأ في إعدادات الخادم' }, 500) }
  return { db, userId: auth.staff.userId }
}

const missingTable = (message: string) => message.includes(ASSISTANT_CONVERSATIONS_TABLE)

const previewTitle = (content: string) => {
  const text = content.replace(/\s+/g, ' ').trim()
  return !text ? 'محادثة' : text.length > TITLE_PREVIEW ? `${text.slice(0, TITLE_PREVIEW - 1).trimEnd()}…` : text
}

interface Settings { title: string | null; pinned_at: string | null; hidden_at: string | null }

async function loadSettings(db: ServiceClient, userId: string): Promise<{ map: Map<string, Settings>; ready: boolean }> {
  const { data, error } = await db.from(ASSISTANT_CONVERSATIONS_TABLE)
    .select('conversation_id, title, pinned_at, hidden_at').eq('user_id', userId)
  if (error) {
    if (missingTable(error.message)) return { map: new Map(), ready: false }
    throw new Error(error.message)
  }
  return { map: new Map((data ?? []).map(row => [String(row.conversation_id), row as Settings])), ready: true }
}

async function searchConversations(db: ServiceClient, userId: string, q: string): Promise<string[]> {
  const pattern = `%${q.replace(/[\\%_]/g, match => `\\${match}`)}%`
  const { data, error } = await db.from(ASSISTANT_MESSAGES_TABLE)
    .select('conversation_id').eq('user_id', userId).ilike('content', pattern)
    .order('created_at', { ascending: false }).limit(1000)
  if (error) throw new Error(error.message)
  return [...new Set((data ?? []).map(row => String(row.conversation_id)))].slice(0, SEARCH_LIMIT)
}

export async function GET(request: NextRequest) {
  const access = await authorize(request)
  if (!access.db) return access.response
  const { db, userId } = access
  const wanted = request.nextUrl.searchParams.get('kind') === 'calls' ? 'calls' : 'chats'
  const q = (request.nextUrl.searchParams.get('q') ?? '').replace(/\s+/g, ' ').trim().slice(0, 100)

  try {
    const matches = q ? await searchConversations(db, userId, q) : null
    if (matches && matches.length === 0) return reply({ conversations: [], manageable: (await loadSettings(db, userId)).ready })

    let query = db.from(ASSISTANT_MESSAGES_TABLE)
      .select('conversation_id, content, created_at, callPath:meta->call->>path, digestFrom:meta->digest->>from')
      .eq('user_id', userId).eq('role', 'user')
      .order('created_at', { ascending: false }).limit(SCAN_LIMIT)
    if (matches) query = query.in('conversation_id', matches)
    const [{ data: rows, error }, settings] = await Promise.all([query, loadSettings(db, userId)])
    if (error) throw new Error(error.message)

    // الأحدث أولًا: أول سطر لكل محادثة = آخر نشاط، وآخر سطر = أول رسالة (الاسم).
    const groups = new Map<string, { first: string; lastAt: string; count: number; kind: AssistantConversationKind }>()
    for (const row of rows ?? []) {
      const id = String(row.conversation_id)
      const kind: AssistantConversationKind = row.callPath ? 'call' : row.digestFrom ? 'digest' : 'chat'
      const group = groups.get(id)
      if (!group) { groups.set(id, { first: String(row.content ?? ''), lastAt: String(row.created_at), count: 1, kind }); continue }
      group.first = String(row.content ?? '')
      group.count++
      // متابعة المدير داخل محادثة مكالمة تبقى «مكالمة».
      if (kind !== 'chat') group.kind = kind
    }

    const conversations: AssistantConversationView[] = []
    for (const [id, group] of groups) {
      const saved = settings.map.get(id)
      if (saved?.hidden_at) continue
      if ((wanted === 'chats') !== (group.kind === 'chat')) continue
      conversations.push({
        id,
        title: saved?.title || previewTitle(group.first),
        renamed: !!saved?.title,
        kind: group.kind,
        lastAt: group.lastAt,
        messageCount: group.count,
        pinned: !!saved?.pinned_at,
      })
    }
    const pinnedAt = (id: string) => settings.map.get(id)?.pinned_at ?? ''
    conversations.sort((a, b) => (a.pinned !== b.pinned ? (a.pinned ? -1 : 1)
      : a.pinned ? pinnedAt(b.id).localeCompare(pinnedAt(a.id)) : b.lastAt.localeCompare(a.lastAt)))
    return reply({ conversations: conversations.slice(0, LIST_LIMIT), manageable: settings.ready })
  } catch (error) {
    console.error('assistant conversations:', (error as Error).message)
    return reply({ error: 'تعذر تحميل المحادثات.' }, 500)
  }
}

async function saveSettings(db: ServiceClient, userId: string, id: string, changes: Partial<Settings>) {
  const { data: owned, error: ownError } = await db.from(ASSISTANT_MESSAGES_TABLE)
    .select('id').eq('user_id', userId).eq('conversation_id', id).limit(1)
  if (ownError) throw new Error(ownError.message)
  if (!owned?.length) return reply({ error: 'المحادثة غير موجودة.' }, 404)
  const { error } = await db.from(ASSISTANT_CONVERSATIONS_TABLE)
    .upsert({ conversation_id: id, user_id: userId, ...changes, updated_at: new Date().toISOString() }, { onConflict: 'conversation_id' })
  if (error) {
    if (missingTable(error.message)) return reply({ error: NOT_READY }, 503)
    throw new Error(error.message)
  }
  return reply({ ok: true })
}

export async function PATCH(request: NextRequest) {
  const access = await authorize(request)
  if (!access.db) return access.response
  const body = await request.json().catch(() => null) as { id?: unknown; title?: unknown; pinned?: unknown; hidden?: unknown } | null
  const id = typeof body?.id === 'string' ? body.id : ''
  if (!UUID.test(id)) return reply({ error: 'محادثة غير صحيحة.' }, 400)

  const changes: Partial<Settings> = {}
  if (body && 'title' in body) {
    if (body.title !== null && typeof body.title !== 'string') return reply({ error: 'اسم غير صحيح.' }, 400)
    const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : ''
    if (title.length > ASSISTANT_CONVERSATION_TITLE_MAX) return reply({ error: 'الاسم أطول من المسموح.' }, 400)
    changes.title = title || null
  }
  const now = new Date().toISOString()
  if (typeof body?.pinned === 'boolean') changes.pinned_at = body.pinned ? now : null
  if (typeof body?.hidden === 'boolean') changes.hidden_at = body.hidden ? now : null
  if (!Object.keys(changes).length) return reply({ error: 'لا يوجد تغيير.' }, 400)

  try {
    return await saveSettings(access.db, access.userId, id, changes)
  } catch (error) {
    console.error('assistant conversations save:', (error as Error).message)
    return reply({ error: 'تعذر حفظ التغيير.' }, 500)
  }
}

export async function DELETE(request: NextRequest) {
  const access = await authorize(request)
  if (!access.db) return access.response
  const id = request.nextUrl.searchParams.get('id') ?? ''
  if (!UUID.test(id)) return reply({ error: 'محادثة غير صحيحة.' }, 400)
  try {
    return await saveSettings(access.db, access.userId, id, { hidden_at: new Date().toISOString(), pinned_at: null })
  } catch (error) {
    console.error('assistant conversations hide:', (error as Error).message)
    return reply({ error: 'تعذر حذف المحادثة.' }, 500)
  }
}
