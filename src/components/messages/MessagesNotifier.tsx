'use client'

/**
 * «الرسائل» في كل صفحات اللوحة:
 *  - زر عائم بعدد الرسائل غير المقروءة (يظهر فقط حين توجد رسائل جديدة).
 *  - بطاقة «رسالة جديدة من …» لثوانٍ عند وصول رسالة والموظف على صفحة أخرى.
 *  - «تنويه» ملء الشاشة حتى يضغط المستلم «تم الاطلاع» (مثل أسئلة الجودة عند أرمان).
 *    تنويه «لازم يرد»: بدل «تم الاطلاع» مربع رد، والشاشة ما بتنسكر قبل ما ينبعت الرد (الخادم كمان بيرفض).
 * الاستطلاع كل 30 ثانية والصفحة ظاهرة، وفوراً عند وصول إشعار الجوال (عامل الخدمة) أو العودة للتبويب.
 * لا يحجب زر «بدّل» على تابلت الورشة (z-[1000]) ولا شاشة «مين أنت؟».
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { Bot, Check, Loader2, MessageCircle, Pin, Send, X } from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { useTranslation } from '@/hooks/useTranslation'
import { publishStaffUnread, STAFF_MESSAGES_CHANGED, staffMessagesApi, syncStaffLanguage } from '@/lib/staff-messages/client'
import type { StaffLang, StaffUnreadSummary } from '@/lib/staff-messages/types'

const POLL_MS = 30_000

type Item = NonNullable<StaffUnreadSummary['latest']>

function senderLabel(item: Item, tr: (ar: string, en: string, hi?: string) => string): string {
  if (item.sender_kind === 'assistant') return `${tr('المساعد الذكي', 'Smart assistant', 'स्मार्ट असिस्टेंट')}${item.requested_by_name ? ` (${item.requested_by_name})` : ''}`
  if (item.sender_kind !== 'user') return tr('النظام', 'System', 'सिस्टम')
  return item.sender_name
}

function textFor(item: Item, lang: StaffLang): string {
  const translated = item.translations?.[lang]
  const transcript = item.attachments?.find(a => a.kind === 'audio')?.transcript
  return (translated || [item.body, transcript].filter(Boolean).join('\n') || '').trim()
}

export default function MessagesNotifier() {
  const router = useRouter()
  const pathname = usePathname() ?? ''
  const { user } = useAuthStore()
  const { tr, language, isArabic } = useTranslation()
  const lang = (['ar', 'en', 'hi'].includes(language) ? language : 'ar') as StaffLang
  const isStaff = user?.role === 'admin' || user?.role === 'worker'
  const onMessagesPage = pathname.startsWith('/dashboard/messages')

  const [summary, setSummary] = useState<StaffUnreadSummary | null>(null)
  const [toastItem, setToastItem] = useState<Item | null>(null)
  const [acking, setAcking] = useState(false)
  const [replyText, setReplyText] = useState('')
  const [replyError, setReplyError] = useState('')
  const lastLatest = useRef<string | null>(null)
  const first = useRef(true)

  const load = useCallback(async () => {
    if (!isStaff) return
    try {
      const result = await staffMessagesApi.unread()
      setSummary(result)
      publishStaffUnread(result.enabled ? result.unread : -1)
      const latestId = result.latest?.id ?? null
      if (!first.current && latestId && latestId !== lastLatest.current && !result.latest?.important) setToastItem(result.latest)
      lastLatest.current = latestId
      first.current = false
    } catch { /* الاستطلاع التالي */ }
  }, [isStaff])

  useEffect(() => {
    if (!isStaff) { setSummary(null); return }
    first.current = true
    void load()
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load() }, POLL_MS)
    const onVisible = () => { if (document.visibilityState === 'visible') void load() }
    const onWorker = (event: MessageEvent) => { if (event.data?.type === 'staff-message') void load() }
    const onChanged = () => void load()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener(STAFF_MESSAGES_CHANGED, onChanged)
    navigator.serviceWorker?.addEventListener('message', onWorker)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener(STAFF_MESSAGES_CHANGED, onChanged)
      navigator.serviceWorker?.removeEventListener('message', onWorker)
    }
  }, [isStaff, load, user?.id])

  // تغيير الصفحة = تحديث (قرأ المحادثة في صفحة الرسائل ثم رجع)
  useEffect(() => { if (isStaff) void load() }, [pathname, isStaff, load])
  useEffect(() => { if (user?.id && isStaff) void syncStaffLanguage(user.id, language) }, [user?.id, isStaff, language])

  useEffect(() => {
    if (!toastItem) return
    const timer = window.setTimeout(() => setToastItem(null), 8000)
    return () => window.clearTimeout(timer)
  }, [toastItem])

  if (!isStaff || !summary?.enabled) return null

  const notice = summary.important[0] ?? null
  const mustReply = Boolean(notice?.requires_reply)
  const replyReady = replyText.trim().length >= 2
  const open = (threadId: string) => {
    setToastItem(null)
    router.push(`/dashboard/messages/?t=${threadId}`)
  }

  const acknowledge = async () => {
    if (!notice || acking) return
    if (mustReply && !replyReady) return
    setAcking(true)
    setReplyError('')
    try {
      await staffMessagesApi.ack(notice.id, mustReply ? replyText.trim() : undefined)
      setReplyText('')
      setSummary(current => current && { ...current, important: current.important.filter(item => item.id !== notice.id) })
      void load()
    } catch (error) {
      if (mustReply) setReplyError((error as Error).message || tr('ما انبعت الرد، جرّب مرة تانية', 'Reply not sent, try again', 'जवाब नहीं गया, फिर से कोशिश करें'))
    } finally {
      setAcking(false)
    }
  }

  return (
    <>
      {notice && (
        <div className="fixed inset-0 z-[900] flex items-end justify-center bg-black/50 p-3 backdrop-blur-sm sm:items-center" dir={isArabic ? 'rtl' : 'ltr'} role="dialog" aria-modal="true">
          <div className="w-full max-w-lg overflow-hidden rounded-3xl bg-white shadow-2xl">
            <div className="flex items-center gap-2 bg-gradient-to-r from-amber-400 to-orange-400 px-5 py-4 text-white">
              <Pin className="h-6 w-6" />
              <div className="min-w-0 flex-1">
                <p className="text-lg font-bold">{tr('تنويه', 'Notice', 'सूचना')}</p>
                <p className="truncate text-sm text-white/90">{tr('من', 'From', 'से')} {senderLabel(notice, tr)}</p>
              </div>
              {notice.sender_kind === 'assistant' && <Bot className="h-6 w-6" />}
            </div>
            <div className="max-h-[55vh] overflow-y-auto px-5 py-4">
              <p className="whitespace-pre-wrap text-[17px] leading-8 text-gray-900" dir="auto">{textFor(notice, lang) || tr('(صورة أو تسجيل صوتي)', '(photo or voice message)')}</p>
              {notice.order_number && <p className="mt-2 text-sm font-bold text-pink-700"># {tr('طلب', 'Order', 'ऑर्डर')} {notice.order_number}</p>}
              {notice.attachments?.length > 0 && (
                <button type="button" onClick={() => open(notice.thread_id)} className="mt-3 text-sm font-bold text-pink-600 underline">
                  {tr('افتح المحادثة لتشوف المرفقات', 'Open the chat to see attachments', 'अटैचमेंट देखने के लिए चैट खोलें')}
                </button>
              )}
            </div>
            {mustReply ? (
              <div className="border-t border-gray-100 p-3">
                <p className="mb-2 text-sm font-bold text-amber-800">
                  {tr('لازم تكتب رد قبل ما تسكّر', 'Write a reply before closing', 'बंद करने से पहले जवाब लिखें')}
                </p>
                <textarea
                  value={replyText}
                  onChange={event => setReplyText(event.target.value)}
                  rows={2}
                  maxLength={2000}
                  dir="auto"
                  placeholder={tr('مثلاً: فهمت', 'e.g. Understood', 'जैसे: समझ गया')}
                  className="w-full resize-none rounded-2xl border-2 border-amber-200 bg-amber-50/40 px-3 py-2 text-[16px] leading-6 focus:border-amber-400 focus:bg-white focus:outline-none"
                />
                {replyError && <p className="mt-1 text-sm text-red-600">{replyError}</p>}
                <button type="button" onClick={() => void acknowledge()} disabled={acking || !replyReady} className="mt-2 flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-500 py-3 text-base font-bold text-white shadow hover:from-emerald-600 hover:to-teal-600 disabled:opacity-50">
                  {acking ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5 -scale-x-100" />} {tr('ابعت الرد', 'Send reply', 'जवाब भेजें')}
                </button>
              </div>
            ) : (
            <div className="flex gap-2 border-t border-gray-100 p-3">
              <button type="button" onClick={() => void acknowledge()} disabled={acking} className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-500 py-3 text-base font-bold text-white shadow hover:from-emerald-600 hover:to-teal-600 disabled:opacity-60">
                {acking ? <Loader2 className="h-5 w-5 animate-spin" /> : <Check className="h-5 w-5" />} {tr('تم الاطلاع', 'Got it', 'देख लिया')}
              </button>
              <button type="button" onClick={async () => { await acknowledge(); open(notice.thread_id) }} className="rounded-2xl px-4 py-3 text-sm font-bold text-pink-700 ring-1 ring-pink-200 hover:bg-pink-50">
                {tr('رد', 'Reply', 'जवाब')}
              </button>
            </div>
            )}
          </div>
        </div>
      )}

      {!onMessagesPage && toastItem && !notice && (
        <div className="fixed inset-x-3 top-3 z-[880] mx-auto max-w-md print:hidden" dir={isArabic ? 'rtl' : 'ltr'}>
          <div className="flex items-start gap-3 rounded-2xl bg-white p-3 shadow-2xl ring-1 ring-pink-200">
            <button type="button" onClick={() => open(toastItem.thread_id)} className="flex min-w-0 flex-1 items-start gap-3 text-right">
              <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-pink-500 to-rose-500 text-white">
                {toastItem.sender_kind === 'assistant' ? <Bot className="h-5 w-5" /> : <MessageCircle className="h-5 w-5" />}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-gray-900">{senderLabel(toastItem, tr)}</p>
                <p className="line-clamp-2 text-sm text-gray-600" dir="auto">{textFor(toastItem, lang) || (toastItem.attachments?.some(a => a.kind === 'audio') ? '🎤' : '📷')}</p>
              </div>
            </button>
            <button type="button" onClick={() => setToastItem(null)} className="rounded-full p-1 text-gray-400 hover:bg-gray-100" aria-label={tr('إغلاق', 'Close')}><X className="h-4 w-4" /></button>
          </div>
        </div>
      )}

      {!onMessagesPage && summary.unread > 0 && (
        <button
          type="button"
          onClick={() => router.push(summary.threads === 1 && summary.latest ? `/dashboard/messages/?t=${summary.latest.thread_id}` : '/dashboard/messages/')}
          className="fixed bottom-20 right-4 z-[70] flex items-center gap-2 rounded-full bg-gradient-to-r from-pink-500 to-rose-500 py-2.5 pl-4 pr-3 text-sm font-bold text-white shadow-xl shadow-pink-500/30 ring-2 ring-white transition hover:scale-105 print:hidden"
          aria-label={tr('رسائل جديدة', 'New messages', 'नए संदेश')}
        >
          <MessageCircle className="h-5 w-5" />
          <span>{summary.unread}</span>
          <span className="hidden sm:inline">{tr('رسائل جديدة', 'new messages', 'नए संदेश')}</span>
        </button>
      )}
    </>
  )
}
