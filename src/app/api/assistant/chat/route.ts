import { NextRequest, NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getStaffServiceClient, requireActiveStaff } from '@/lib/server/api-auth'
import {
  ASSISTANT_ACTIONS_TABLE,
  ASSISTANT_MAX_MESSAGE_LENGTH,
  ASSISTANT_MESSAGES_TABLE,
  canUseAssistant,
  sanitizePageContext,
  type AssistantActionView,
  type AssistantOrderLink,
  type AssistantMessageView,
} from '@/lib/assistant/chat'
import { whatsappLink } from '@/lib/assistant/actions'
import { sanitizeScreen } from '@/lib/assistant/screen'

/**
 * محادثة المساعد الذكي (الزر العائم) — المدير الأكبر فقط الآن (canUseAssistant).
 *
 * GET  ?conversation=<uuid> (اختياري) ⇒ رسائل تلك المحادثة، وإلا آخر محادثة للمستخدم؛ مع حالة كمبيوتر المساعد.
 * POST { text, conversationId?, context? } ⇒ يحفظ رسالة المستخدم بحالة pending؛ الجسر على كمبيوتر المالك يرد عليها.
 *      بلا conversationId تبدأ محادثة جديدة.
 * DELETE ?conversation=<uuid> ⇒ زر «إيقاف»: رسالة المستخدم التي تنتظر الرد أو قيد الرد تصير failed؛ الجسر يلاحظ
 *      خلال ثانية ونصف فيقتل Opus ولا يحفظ ردًا ولا اقتراحات. لا شيء يتغيّر في النظام (الاقتراحات تُحفظ مع الرد فقط).
 * الرسائل تُقرأ وتُكتب بمفتاح الخدمة، ودائمًا مقيّدة بمعرّف صاحب الجلسة.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MESSAGE_COLUMNS = 'id, role, content, status, error, created_at, meta'
const MESSAGES_LIMIT = 80
const BRIDGE_ONLINE_MS = 90_000

async function authorize(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return { response: auth.response }
  if (!canUseAssistant(auth.staff.role)) return { response: reply({ error: 'المساعد متاح للمدير الأكبر فقط.' }, 403) }
  const db = getStaffServiceClient()
  if (!db) return { response: reply({ error: 'خطأ في إعدادات الخادم' }, 500) }
  return { db, userId: auth.staff.userId }
}

const tableError = (message: string) =>
  /assistant_(messages|actions)/.test(message) ? 'المساعد غير مفعّل بعد (هجرة 20261205140000).' : 'تعذر تحميل المحادثة.'

async function assistantOnline(db: SupabaseClient): Promise<boolean> {
  const { data } = await db.from('ai_bridge_status').select('last_seen, info').eq('id', 'main').maybeSingle()
  if (!data?.last_seen) return false
  const engines = (data.info as { promptEngines?: unknown } | null)?.promptEngines
  return Date.now() - new Date(data.last_seen).getTime() < BRIDGE_ONLINE_MS && Array.isArray(engines) && engines.includes('claude')
}

async function loadConversation(db: SupabaseClient, userId: string, conversationId: string): Promise<AssistantMessageView[]> {
  const { data: rows, error } = await db.from(ASSISTANT_MESSAGES_TABLE)
    .select(MESSAGE_COLUMNS).eq('user_id', userId).eq('conversation_id', conversationId)
    .order('created_at', { ascending: false }).limit(MESSAGES_LIMIT)
  if (error) throw new Error(error.message)
  const messages = (rows ?? []).reverse()
  const assistantIds = messages.filter(row => row.role === 'assistant').map(row => row.id)
  const { data: actions, error: actionsError } = assistantIds.length
    ? await db.from(ASSISTANT_ACTIONS_TABLE).select('id, message_id, kind, params, summary, status, result').in('message_id', assistantIds).order('created_at')
    : { data: [], error: null }
  if (actionsError) throw new Error(actionsError.message)
  return messages.map(({ meta, ...row }) => {
    const info = (meta && typeof meta === 'object' ? meta : {}) as { progress?: unknown; orderLinks?: unknown; lessons?: unknown; screen?: unknown; call?: { transcript?: unknown } }
    return {
      ...(row as Omit<AssistantMessageView, 'actions'>),
      progress: row.role === 'user' && row.status === 'processing' && typeof info.progress === 'string' ? info.progress : null,
      orderLinks: row.role === 'assistant' && Array.isArray(info.orderLinks) ? info.orderLinks as AssistantOrderLink[] : undefined,
      lessons: row.role === 'assistant' && Array.isArray(info.lessons) ? info.lessons.filter((item): item is string => typeof item === 'string') : undefined,
      screen: row.role === 'assistant' ? sanitizeScreen(info.screen) : undefined,
      callTranscript: row.role === 'user' && info.call && typeof info.call === 'object'
        ? (typeof info.call.transcript === 'string' ? info.call.transcript : null) : undefined,
      actions: (actions ?? []).filter(action => action.message_id === row.id)
        .map(({ id, kind, params, summary, status, result }) => ({
          id, kind, summary, status, result,
          link: kind === 'whatsapp_message' ? whatsappLink((params ?? {}) as Record<string, unknown>) : undefined,
        }) as AssistantActionView),
    }
  })
}

export async function GET(request: NextRequest) {
  const access = await authorize(request)
  if (!access.db) return access.response
  const { db, userId } = access

  let conversationId = request.nextUrl.searchParams.get('conversation') ?? ''
  if (conversationId && !UUID.test(conversationId)) return reply({ error: 'محادثة غير صحيحة.' }, 400)
  try {
    if (!conversationId) {
      const { data, error } = await db.from(ASSISTANT_MESSAGES_TABLE)
        .select('conversation_id').eq('user_id', userId).order('created_at', { ascending: false }).limit(1).maybeSingle()
      if (error) throw new Error(error.message)
      conversationId = data?.conversation_id ?? ''
    }
    const [messages, online] = await Promise.all([
      conversationId ? loadConversation(db, userId, conversationId) : Promise.resolve([]),
      assistantOnline(db),
    ])
    return reply({ conversationId: conversationId || null, messages, assistantOnline: online })
  } catch (error) {
    console.error('assistant chat:', (error as Error).message)
    return reply({ error: tableError((error as Error).message) }, 500)
  }
}

export async function POST(request: NextRequest) {
  const access = await authorize(request)
  if (!access.db) return access.response
  const { db, userId } = access

  const body = await request.json().catch(() => null) as { text?: unknown; conversationId?: unknown; context?: unknown } | null
  const text = typeof body?.text === 'string' ? body.text.trim() : ''
  if (!text) return reply({ error: 'اكتب رسالتك أولًا.' }, 400)
  if (text.length > ASSISTANT_MAX_MESSAGE_LENGTH) return reply({ error: 'الرسالة أطول من المسموح.' }, 400)
  const given = typeof body?.conversationId === 'string' ? body.conversationId : ''
  if (given && !UUID.test(given)) return reply({ error: 'محادثة غير صحيحة.' }, 400)
  const conversationId = given || crypto.randomUUID()
  const context = sanitizePageContext(body?.context)

  try {
    // رسالة واحدة في كل مرة: السؤال التالي يعتمد على رد السابق.
    const { count, error: busyError } = await db.from(ASSISTANT_MESSAGES_TABLE)
      .select('id', { count: 'exact', head: true }).eq('user_id', userId).in('status', ['pending', 'processing'])
      // مكالمات الفقاعة تُعالج بمحادثاتها الخاصة، فلا تمنع المدير من السؤال أثناءها.
      .is('meta->call', null)
    if (busyError) throw new Error(busyError.message)
    if (count) return reply({ error: 'المساعد ما زال يرد على رسالتك السابقة.' }, 409)

    const { error } = await db.from(ASSISTANT_MESSAGES_TABLE)
      .insert({ conversation_id: conversationId, user_id: userId, role: 'user', content: text, status: 'pending', meta: context ? { context } : {} })
    if (error) throw new Error(error.message)
    const [messages, online] = await Promise.all([loadConversation(db, userId, conversationId), assistantOnline(db)])
    return reply({ conversationId, messages, assistantOnline: online })
  } catch (error) {
    console.error('assistant chat send:', (error as Error).message)
    return reply({ error: tableError((error as Error).message) }, 500)
  }
}

const STOPPED_ERROR = 'أوقفته قبل ما يكمّل.'

export async function DELETE(request: NextRequest) {
  const access = await authorize(request)
  if (!access.db) return access.response
  const { db, userId } = access
  const conversationId = request.nextUrl.searchParams.get('conversation') ?? ''
  if (!UUID.test(conversationId)) return reply({ error: 'محادثة غير صحيحة.' }, 400)

  try {
    const { error } = await db.from(ASSISTANT_MESSAGES_TABLE)
      .update({ status: 'failed', error: STOPPED_ERROR, finished_at: new Date().toISOString() })
      .eq('user_id', userId).eq('conversation_id', conversationId).eq('role', 'user').in('status', ['pending', 'processing'])
    if (error) throw new Error(error.message)
    const [messages, online] = await Promise.all([loadConversation(db, userId, conversationId), assistantOnline(db)])
    return reply({ conversationId, messages, assistantOnline: online })
  } catch (error) {
    console.error('assistant chat stop:', (error as Error).message)
    return reply({ error: tableError((error as Error).message) }, 500)
  }
}
