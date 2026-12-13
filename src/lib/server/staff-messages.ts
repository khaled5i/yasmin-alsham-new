/**
 * «الرسائل» — منطق الخادم لمسار /api/staff-messages/ (القراءة، الصلاحيات، روابط الملفات).
 * الإرسال نفسه في src/lib/staff-messages/core.ts (مشترك مع جسر المساعد).
 *
 * من يراسل من:
 *   - المدير الأكبر (role=admin) والمدير العام (worker_type=general_manager): أي موظف نشط، ورسالة جماعية،
 *     و«تنويه» ملء الشاشة. المدير الأكبر يرى أيضاً «كل المحادثات» (قراءة فقط لما ليس عضواً فيه).
 *   - بقية الموظفين: يبدؤون محادثة مع المدراء فقط، ويردّون في أي محادثة هم أعضاء فيها.
 */

import webpush from 'web-push'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { StaffDirectoryEntry, StaffMessageDeps } from '@/lib/staff-messages/core'
import { loadStaffDirectory } from '@/lib/staff-messages/core'
import {
  STAFF_ASSISTANT_NAME, STAFF_MESSAGES_BUCKET,
  type StaffAttachment, type StaffContact, type StaffMessage, type StaffThreadSummary, type StaffThreadView,
} from '@/lib/staff-messages/types'

export const SIGNED_URL_SECONDS = 3600
export const THREAD_PAGE = 60

export function staffMessageDeps(): StaffMessageDeps {
  return {
    webpush,
    vapid: {
      publicKey: (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? '').trim(),
      privateKey: (process.env.VAPID_PRIVATE_KEY ?? '').trim(),
      subject: (process.env.VAPID_SUBJECT ?? '').trim(),
    },
    openaiKey: (process.env.OPENAI_API_KEY ?? '').trim() || null,
    log: (...parts) => console.error(...parts),
  }
}

/** الجدول غير موجود بعد (الهجرة لم تُطبَّق) */
export function isMissingRelation(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  return error.code === '42P01' || error.code === 'PGRST202' || error.code === 'PGRST205' || error.code === '42883'
    || /does not exist|could not find/i.test(error.message ?? '')
}

export interface Messenger {
  userId: string
  role: string
  workerType: string | null
  /** المدير الأكبر أو المدير العام */
  isManager: boolean
  isOwner: boolean
}

export async function loadMessenger(db: SupabaseClient, userId: string, role: string): Promise<Messenger> {
  const { data } = await db.from('workers').select('worker_type').eq('user_id', userId).maybeSingle()
  const workerType = data?.worker_type ?? null
  return { userId, role, workerType, isOwner: role === 'admin', isManager: role === 'admin' || workerType === 'general_manager' }
}

const TYPE_LABELS: Record<string, string> = {
  general_manager: 'المدير العام',
  workshop_manager: 'مدير الورشة',
  tailor: 'خياط',
  shak_worker: 'شكّاك',
  fabric_store_manager: 'مدير متجر الأقمشة',
  accountant: 'محاسب',
  reception: 'الاستقبال',
}

export function contactLabel(entry: Pick<StaffDirectoryEntry, 'role' | 'worker_type'>): string {
  if (entry.role === 'admin') return 'المدير الأكبر'
  return (entry.worker_type && TYPE_LABELS[entry.worker_type]) || 'موظف'
}

const isManagerEntry = (entry: StaffDirectoryEntry) => entry.role === 'admin' || entry.worker_type === 'general_manager'

/** من يستطيع هذا الشخص أن يبدأ معه محادثة. */
export async function allowedContacts(db: SupabaseClient, me: Messenger): Promise<StaffContact[]> {
  const directory = await loadStaffDirectory(db)
  return directory
    .filter(entry => entry.id !== me.userId && (me.isManager || isManagerEntry(entry)))
    .map(entry => ({ id: entry.id, name: entry.name, role: entry.role, worker_type: entry.worker_type, label: contactLabel(entry) }))
    .sort((a, b) => Number(b.role === 'admin') - Number(a.role === 'admin') || a.name.localeCompare(b.name, 'ar'))
}

export async function isThreadMember(db: SupabaseClient, threadId: string, userId: string): Promise<boolean> {
  const { data } = await db.from('staff_thread_members').select('user_id').eq('thread_id', threadId).eq('user_id', userId).maybeSingle()
  return Boolean(data)
}

/** روابط عرض موقّعة لكل المرفقات دفعة واحدة. */
async function signAttachments(db: SupabaseClient, rows: Array<{ attachments: StaffAttachment[] }>): Promise<void> {
  const paths = [...new Set(rows.flatMap(row => row.attachments.map(a => a.path)).filter(Boolean))]
  if (!paths.length) return
  const { data } = await db.storage.from(STAFF_MESSAGES_BUCKET).createSignedUrls(paths, SIGNED_URL_SECONDS)
  const urls = new Map((data ?? []).filter(item => item.signedUrl && item.path).map(item => [item.path as string, item.signedUrl]))
  for (const row of rows) for (const item of row.attachments) item.url = urls.get(item.path)
}

const userName = (u: { full_name?: string | null; email?: string | null } | undefined) =>
  String(u?.full_name ?? '').trim() || String(u?.email ?? '').split('@')[0] || '—'

/**
 * محادثة واحدة. before = صفحة أقدم؛ after = تحديث (ما بعد هذا الوقت فقط).
 * markRead = يعلّم المحادثة مقروءة للعضو.
 */
export async function loadThreadView(
  db: SupabaseClient,
  me: Messenger,
  threadId: string,
  options: { before?: string | null; after?: string | null; markRead?: boolean },
): Promise<StaffThreadView | null> {
  const { data: thread } = await db.from('staff_threads').select('*').eq('id', threadId).maybeSingle()
  if (!thread) return null
  const { data: members } = await db.from('staff_thread_members').select('user_id, last_read_at, archived_at').eq('thread_id', threadId)
  const mine = (members ?? []).find(m => m.user_id === me.userId)
  if (!mine && !me.isOwner) return null

  let query = db.from('staff_messages').select('*').eq('thread_id', threadId)
  if (options.after) query = query.gt('created_at', options.after).order('created_at', { ascending: true }).limit(200)
  else {
    if (options.before) query = query.lt('created_at', options.before)
    query = query.order('created_at', { ascending: false }).limit(THREAD_PAGE + 1)
  }
  const { data: raw } = await query
  let rows = raw ?? []
  let hasMore = false
  if (!options.after) {
    hasMore = rows.length > THREAD_PAGE
    rows = rows.slice(0, THREAD_PAGE).reverse()
  }

  const people = new Set<string>((members ?? []).map(m => m.user_id))
  for (const row of rows) { if (row.sender_id) people.add(row.sender_id); if (row.requested_by) people.add(row.requested_by) }
  const replyIds = rows.map(r => r.reply_to).filter(Boolean) as string[]
  const importantIds = rows.filter(r => r.important).map(r => r.id)
  const broadcastIds = [...new Set(rows.map(r => r.broadcast_id).filter(Boolean))] as string[]
  const [{ data: replies }, { data: acks }, { data: broadcasts }] = await Promise.all([
    replyIds.length ? db.from('staff_messages').select('id, sender_id, sender_kind, body, attachments').in('id', replyIds) : Promise.resolve({ data: [] as never[] }),
    importantIds.length ? db.from('staff_message_acks').select('message_id, user_id, acked_at').in('message_id', importantIds) : Promise.resolve({ data: [] as never[] }),
    broadcastIds.length ? db.from('staff_messages').select('broadcast_id').in('broadcast_id', broadcastIds) : Promise.resolve({ data: [] as never[] }),
  ])
  for (const r of replies ?? []) if (r.sender_id) people.add(r.sender_id)
  for (const a of acks ?? []) people.add(a.user_id)
  const { data: users } = await db.from('users').select('id, full_name, email, role').in('id', [...people])
  const byId = new Map((users ?? []).map(u => [u.id, u]))

  const senderName = (row: { sender_kind: string; sender_id: string | null }) =>
    row.sender_kind === 'assistant' ? STAFF_ASSISTANT_NAME
      : row.sender_kind === 'user' ? userName(byId.get(row.sender_id ?? ''))
      : 'النظام'

  const messages: StaffMessage[] = rows.map(row => {
    const reply = (replies ?? []).find(r => r.id === row.reply_to)
    return {
      id: row.id,
      thread_id: row.thread_id,
      created_at: row.created_at,
      sender_id: row.sender_id,
      sender_kind: row.sender_kind,
      sender_name: senderName(row),
      requested_by: row.requested_by,
      requested_by_name: row.requested_by ? userName(byId.get(row.requested_by)) : null,
      body: row.body,
      source_lang: row.source_lang,
      translations: row.translations ?? {},
      attachments: (row.attachments ?? []).map((a: StaffAttachment) => ({ ...a })),
      important: row.important,
      requires_reply: Boolean(row.requires_reply),
      broadcast_id: row.broadcast_id,
      broadcast_count: row.broadcast_id ? (broadcasts ?? []).filter(b => b.broadcast_id === row.broadcast_id).length : undefined,
      reply_to: row.reply_to,
      reply_preview: reply ? {
        sender_name: senderName(reply),
        text: (String(reply.body ?? '').trim() || ((reply.attachments ?? []).some((a: StaffAttachment) => a.kind === 'audio') ? '🎤 رسالة صوتية' : '📷 صورة')).slice(0, 160),
      } : null,
      order_id: row.order_id,
      order_number: row.order_number,
      acks: row.important
        ? (acks ?? []).filter(a => a.message_id === row.id).map(a => ({ user_id: a.user_id, name: userName(byId.get(a.user_id)), acked_at: a.acked_at }))
        : undefined,
    }
  })
  await signAttachments(db, messages)

  if (mine && options.markRead) {
    const now = new Date().toISOString()
    await db.from('staff_thread_members').update({ last_read_at: now }).eq('thread_id', threadId).eq('user_id', me.userId)
    mine.last_read_at = now
  }

  const summary: StaffThreadSummary = {
    thread_id: thread.id,
    kind: thread.kind,
    title: thread.title,
    bot_key: thread.bot_key,
    created_by: thread.created_by,
    last_message_at: thread.last_message_at,
    last_preview: thread.last_preview,
    last_sender_kind: thread.last_sender_kind,
    last_sender_id: thread.last_sender_id,
    is_member: Boolean(mine),
    archived: Boolean(mine?.archived_at),
    unread: 0,
    members: (members ?? []).map(m => ({
      id: m.user_id, name: userName(byId.get(m.user_id)), role: byId.get(m.user_id)?.role ?? 'worker', last_read_at: m.last_read_at,
    })),
  }
  return { thread: summary, messages, can_write: Boolean(mine), has_more: hasMore }
}

const AUDIO_MIME = /^audio\/[a-z0-9.+-]+(;.*)?$|^video\/webm(;.*)?$/i
const IMAGE_MIME = /^image\/(jpeg|png|webp|gif|heic|heif)$/i

/** يتحقق من مرفقات أرسلها المتصفح: المسار في مجلد المرسل نفسه، والنوع والحجم معقولان. */
export function cleanAttachments(input: unknown, userId: string): StaffAttachment[] | null {
  if (!Array.isArray(input)) return []
  if (input.length > 11) return null
  const out: StaffAttachment[] = []
  for (const item of input) {
    if (!item || typeof item !== 'object') return null
    const a = item as Record<string, unknown>
    const kind = a.kind === 'image' || a.kind === 'audio' ? a.kind : null
    const path = typeof a.path === 'string' ? a.path : ''
    const mime = typeof a.mime === 'string' ? a.mime.slice(0, 80) : ''
    const size = Number(a.size)
    if (!kind || !path.startsWith(`u/${userId}/`) || !/^[\w/.-]{10,200}$/.test(path) || path.includes('..')) return null
    if (kind === 'image' && !IMAGE_MIME.test(mime)) return null
    if (kind === 'audio' && !AUDIO_MIME.test(mime)) return null
    if (!Number.isFinite(size) || size <= 0 || size > 25 * 1024 * 1024) return null
    const attachment: StaffAttachment = { kind, path, mime, size: Math.round(size) }
    for (const key of ['width', 'height', 'duration_ms'] as const) {
      const value = Number(a[key])
      if (Number.isFinite(value) && value > 0 && value < 10_000_000) attachment[key] = Math.round(value)
    }
    if (kind === 'audio' && typeof a.transcript === 'string') attachment.transcript = a.transcript.trim().slice(0, 8000) || null
    out.push(attachment)
  }
  if (out.filter(a => a.kind === 'audio').length > 1) return null
  if (out.filter(a => a.kind === 'image').length > 10) return null
  return out
}
