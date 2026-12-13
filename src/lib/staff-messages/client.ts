'use client'

/**
 * «الرسائل» من المتصفح: كل شيء يمر عبر /api/staff-messages/ (الجداول مغلقة على المتصفح).
 * الملفات تُرفع مباشرة إلى التخزين برابط موقّع لمرة واحدة (لا تمر بخادم Vercel ولا بحد حجمه).
 */
import { supabase } from '@/lib/supabase'
import { getAuthHeader } from '@/lib/client-auth'
import {
  STAFF_MESSAGES_BUCKET,
  type StaffAttachment, type StaffContact, type StaffLang, type StaffThreadSummary, type StaffThreadView, type StaffUnreadSummary,
} from './types'

const API = '/api/staff-messages/'

export interface StaffMe { id: string; isManager: boolean; isOwner: boolean }

async function call<T>(init: { method: 'GET'; query: Record<string, string> } | { method: 'POST'; body: Record<string, unknown> }): Promise<T> {
  const headers = await getAuthHeader()
  const url = init.method === 'GET' ? `${API}?${new URLSearchParams(init.query)}` : API
  const response = await fetch(url, {
    method: init.method,
    cache: 'no-store',
    headers: { ...headers, ...(init.method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
    body: init.method === 'POST' ? JSON.stringify(init.body) : undefined,
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.ok) {
    const error = new Error(data?.error || 'request-failed') as Error & { code?: string; status?: number }
    error.code = data?.code
    error.status = response.status
    throw error
  }
  return data as T
}

export const staffMessagesApi = {
  unread: () => call<StaffUnreadSummary>({ method: 'GET', query: { view: 'unread' } }),
  threads: (all = false) => call<{ enabled: boolean; threads: StaffThreadSummary[]; me?: StaffMe }>({ method: 'GET', query: { view: 'threads', ...(all ? { all: '1' } : {}) } }),
  contacts: () => call<{ contacts: StaffContact[]; me: StaffMe }>({ method: 'GET', query: { view: 'contacts' } }),
  thread: (id: string, options: { before?: string; after?: string; read?: boolean } = {}) => call<StaffThreadView & { me: StaffMe }>({
    method: 'GET',
    query: {
      view: 'thread', id,
      ...(options.before ? { before: options.before } : {}),
      ...(options.after ? { after: options.after } : {}),
      ...(options.read ? { read: '1' } : {}),
    },
  }),
  send: (input: {
    thread_id?: string; to?: string[]; mode?: 'separate' | 'group'; title?: string; body?: string
    attachments?: StaffAttachment[]; important?: boolean; requires_reply?: boolean; reply_to?: string; order_number?: string
  }) => call<{ messages: Array<{ id: string; thread_id: string }> }>({ method: 'POST', body: { action: 'send', ...input } }),
  read: (threadId: string) => call<{ ok: true }>({ method: 'POST', body: { action: 'read', thread_id: threadId } }),
  /** reply: الرد المكتوب (إجباري لتنويه «لازم يرد») — ينبعت بالمحادثة كرد على التنويه ثم يُسجَّل «تم الاطلاع» */
  ack: (messageId: string, reply?: string) => call<{ ok: true }>({ method: 'POST', body: { action: 'ack', message_id: messageId, ...(reply ? { reply } : {}) } }),
  translate: (messageId: string, lang: StaffLang) => call<{ text: string }>({ method: 'POST', body: { action: 'translate', message_id: messageId, lang } }),
  archive: (threadId: string, archived: boolean) => call<{ ok: true }>({ method: 'POST', body: { action: 'archive', thread_id: threadId, archived } }),
  language: (lang: StaffLang) => call<{ ok: true }>({ method: 'POST', body: { action: 'language', lang } }),
}

const LANGUAGE_SENT_KEY = 'yasmin-staff-messages-lang-v1'

/** يحفظ لغة الواجهة للخادم (لترجمة الرسائل ونص إشعار الجوال) — مرة عند تغيّرها فقط. */
export async function syncStaffLanguage(userId: string, lang: string): Promise<void> {
  if (!['ar', 'en', 'hi', 'ur', 'bn'].includes(lang)) return
  const marker = `${userId}:${lang}`
  try { if (localStorage.getItem(LANGUAGE_SENT_KEY) === marker) return } catch { /* */ }
  try {
    await staffMessagesApi.language(lang as StaffLang)
    localStorage.setItem(LANGUAGE_SENT_KEY, marker)
  } catch { /* المرة القادمة */ }
}

async function uploadBlob(kind: 'image' | 'audio', blob: Blob, mime: string): Promise<string> {
  const { path, token } = await call<{ path: string; token: string }>({ method: 'POST', body: { action: 'upload-url', kind, mime, size: blob.size } })
  const { error } = await supabase.storage.from(STAFF_MESSAGES_BUCKET).uploadToSignedUrl(path, token, blob, { contentType: mime, upsert: false })
  if (error) throw new Error(error.message)
  return path
}

const MAX_SIDE = 1800

/** تصغير الصورة قبل الرفع (أطول ضلع 1800 بكسل، JPEG 0.82). */
export async function compressStaffImage(file: File): Promise<{ blob: Blob; mime: string; width: number; height: number }> {
  let source: Blob = file
  if (/heic|heif/i.test(file.type) || /\.(heic|heif)$/i.test(file.name)) {
    const heic2any = (await import('heic2any')).default
    const converted = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.9 })
    source = Array.isArray(converted) ? converted[0] : converted
  }
  const bitmap = await createImageBitmap(source)
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas')
  ctx.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('toBlob'))), 'image/jpeg', 0.82))
  canvas.width = 0
  canvas.height = 0
  return { blob, mime: 'image/jpeg', width, height }
}

export async function uploadStaffImage(file: File): Promise<StaffAttachment> {
  const { blob, mime, width, height } = await compressStaffImage(file)
  const path = await uploadBlob('image', blob, mime)
  return { kind: 'image', path, mime, size: blob.size, width, height }
}

export async function uploadStaffAudio(blob: Blob, durationMs: number, transcript: string | null): Promise<StaffAttachment> {
  const mime = (blob.type || 'audio/webm').split(';')[0]
  const path = await uploadBlob('audio', blob, mime)
  return { kind: 'audio', path, mime, size: blob.size, duration_ms: Math.round(durationMs), transcript: transcript?.trim() || null }
}

/** يحوّل التسجيل لنص (Soniox، نفس مسار المساعد). يرجع '' عند الفشل: الصوت يُرسل بلا نص. */
export async function transcribeStaffAudio(blob: Blob, lang: string): Promise<string> {
  const form = new FormData()
  const ext = /mp4|m4a/.test(blob.type) ? 'm4a' : /ogg/.test(blob.type) ? 'ogg' : 'webm'
  form.append('audio', blob, `message.${ext}`)
  form.append('purpose', 'staff-message')
  form.append('lang', lang)
  try {
    const response = await fetch('/api/soniox-async-transcribe/', { method: 'POST', headers: await getAuthHeader(), body: form })
    const data = await response.json().catch(() => null)
    return response.ok && typeof data?.text === 'string' ? data.text.trim() : ''
  } catch {
    return ''
  }
}

/** صيغة تسجيل يدعمها المتصفح (أندرويد/كروم webm، آيفون mp4). */
export function pickRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  for (const mime of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported?.(mime)) return mime
  }
  return ''
}

/** حدث داخلي: صفحة الرسائل أرسلت/قرأت ⇒ العدّاد العائم يحدّث نفسه فوراً. */
export const STAFF_MESSAGES_CHANGED = 'yasmin-staff-messages-changed'
export function notifyStaffMessagesChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(STAFF_MESSAGES_CHANGED))
}

/** آخر عدد غير مقروء عرفه العدّاد العائم: أيقونة الرسائل في رأس الصفحات تقرؤه بلا طلب إضافي. */
export const STAFF_UNREAD_EVENT = 'yasmin-staff-messages-unread'
let lastUnread = 0
export function publishStaffUnread(count: number): void {
  lastUnread = count
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(STAFF_UNREAD_EVENT, { detail: count }))
}
export function currentStaffUnread(): number {
  return lastUnread
}
