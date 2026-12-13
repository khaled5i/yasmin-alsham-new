/**
 * «الرسائل» — المراسلة الداخلية بين حسابات الموقع (هجرة 20261210160000_staff_messages).
 * أنواع مشتركة بين المتصفح والخادم وجسر المساعد. لا استيراد هنا لأي شيء خادمي.
 */

export type StaffSenderKind = 'user' | 'assistant' | 'agent' | 'system'
export type StaffLang = 'ar' | 'en' | 'hi' | 'ur' | 'bn'
export const STAFF_LANGS: StaffLang[] = ['ar', 'en', 'hi', 'ur', 'bn']

export const STAFF_MESSAGES_BUCKET = 'staff-messages'
/** حد الملف الواحد (يطابق file_size_limit للحاوية). */
export const STAFF_MESSAGE_MAX_BYTES = 25 * 1024 * 1024
export const STAFF_MESSAGE_MAX_TEXT = 8000
export const STAFF_MESSAGE_MAX_IMAGES = 10
/** أطول تسجيل صوتي (دقائق) */
export const STAFF_MESSAGE_MAX_AUDIO_MINUTES = 10

export interface StaffAttachment {
  kind: 'image' | 'audio'
  path: string
  mime: string
  size: number
  width?: number
  height?: number
  duration_ms?: number
  /** نص التسجيل كما حوّلته Soniox (الصوت يبقى مرفقاً) */
  transcript?: string | null
  /** رابط موقّع للعرض (يضيفه الخادم عند القراءة فقط) */
  url?: string
}

export interface StaffMember {
  id: string
  name: string
  role: string
  last_read_at: string | null
}

export interface StaffThreadSummary {
  thread_id: string
  kind: 'direct' | 'group'
  title: string | null
  bot_key: string | null
  created_by: string | null
  last_message_at: string
  last_preview: string | null
  last_sender_kind: StaffSenderKind | null
  last_sender_id: string | null
  is_member: boolean
  archived: boolean
  unread: number
  members: StaffMember[]
}

export interface StaffMessage {
  id: string
  thread_id: string
  created_at: string
  sender_id: string | null
  sender_kind: StaffSenderKind
  sender_name: string
  requested_by: string | null
  requested_by_name: string | null
  body: string | null
  source_lang: string | null
  translations: Partial<Record<StaffLang, string>>
  attachments: StaffAttachment[]
  important: boolean
  /** تنويه «لازم يرد»: شاشة التنويه ما بتنسكر قبل رد مكتوب */
  requires_reply?: boolean
  broadcast_id: string | null
  /** عدد من وصلته نفس الرسالة الجماعية */
  broadcast_count?: number
  reply_to: string | null
  reply_preview?: { sender_name: string; text: string } | null
  order_id: string | null
  order_number: string | null
  /** للتنويه: من ضغط «تم الاطلاع» */
  acks?: Array<{ user_id: string; name: string; acked_at: string }>
}

export interface StaffThreadView {
  thread: StaffThreadSummary
  messages: StaffMessage[]
  /** هل يستطيع المستخدم الكتابة هنا (عضو) */
  can_write: boolean
  has_more: boolean
}

export interface StaffContact {
  id: string
  name: string
  role: string
  worker_type: string | null
  /** وصف قصير: المدير الأكبر، مدير الورشة، خياط… */
  label: string
}

export interface StaffUnreadSummary {
  enabled: boolean
  unread: number
  threads: number
  latest: (Pick<StaffMessage, 'id' | 'thread_id' | 'created_at' | 'body' | 'translations' | 'attachments' | 'important' | 'requires_reply' | 'sender_kind' | 'order_number'> & { sender_name: string; requested_by_name: string | null }) | null
  important: Array<Pick<StaffMessage, 'id' | 'thread_id' | 'created_at' | 'body' | 'translations' | 'attachments' | 'important' | 'requires_reply' | 'sender_kind' | 'order_number'> & { sender_name: string; requested_by_name: string | null }>
}

/** نص الرسالة الكامل (المكتوب + نصوص التسجيلات) — للترجمة والإشعار والمساعد. */
export function staffMessageText(body: string | null | undefined, attachments: StaffAttachment[] | null | undefined): string {
  const parts = [String(body ?? '').trim()]
  for (const item of attachments ?? []) {
    if (item.kind === 'audio' && item.transcript?.trim()) parts.push(item.transcript.trim())
  }
  return parts.filter(Boolean).join('\n')
}

/** لغة النص من حروفه: عربية/أوردو ⇒ ar، ديفاناغاري ⇒ hi، بنغالية ⇒ bn، لاتينية ⇒ en. */
export function detectStaffLang(text: string | null | undefined): StaffLang | null {
  const value = String(text ?? '')
  const count = (re: RegExp) => (value.match(re) ?? []).length
  const arabic = count(/[؀-ۿݐ-ݿ]/g)
  const devanagari = count(/[ऀ-ॿ]/g)
  const bengali = count(/[ঀ-৿]/g)
  const latin = count(/[A-Za-z]/g)
  const best = Math.max(arabic, devanagari, bengali, latin)
  if (best === 0) return null
  if (best === arabic) return 'ar'
  if (best === devanagari) return 'hi'
  if (best === bengali) return 'bn'
  return 'en'
}

/** معاينة قصيرة لقائمة المحادثات والإشعار. */
export function staffMessagePreview(body: string | null | undefined, attachments: StaffAttachment[] | null | undefined): string {
  const text = String(body ?? '').replace(/\s+/g, ' ').trim()
  if (text) return text.slice(0, 140)
  const audio = (attachments ?? []).find(item => item.kind === 'audio')
  if (audio) return audio.transcript?.trim() ? `🎤 ${audio.transcript.replace(/\s+/g, ' ').trim().slice(0, 130)}` : '🎤 رسالة صوتية'
  const images = (attachments ?? []).filter(item => item.kind === 'image').length
  return images > 1 ? `📷 ${images} صور` : images === 1 ? '📷 صورة' : ''
}

export const STAFF_ASSISTANT_NAME = 'المساعد الذكي'
