'use client'

/**
 * «الرسائل» — صفحة المراسلة الداخلية: قائمة المحادثات، المحادثة كاملة، ورسالة جديدة (لشخص، لعدة أشخاص، أو للكل).
 * رسائل المساعد الذكي تظهر في نفس المحادثة باسم «المساعد الذكي · بطلب …».
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Archive, ArchiveRestore, ArrowRight, Bell, Bot, CheckSquare, Loader2, MessageSquarePlus, Search, Square, Users, X,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { useAuthStore } from '@/store/authStore'
import { useTranslation } from '@/hooks/useTranslation'
import { enableWorkerPush, getWorkerPushState, type WorkerPushState } from '@/lib/worker-push-client'
import {
  notifyStaffMessagesChanged, STAFF_MESSAGES_CHANGED, staffMessagesApi, syncStaffLanguage, type StaffMe,
} from '@/lib/staff-messages/client'
import type { StaffContact, StaffLang, StaffMessage, StaffThreadSummary } from '@/lib/staff-messages/types'
import MessageBubble from './MessageBubble'
import MessageComposer, { type ComposerPayload } from './MessageComposer'

const THREAD_POLL_MS = 5000
const LIST_POLL_MS = 20_000

const dayLabel = (iso: string, isArabic: boolean) => {
  const date = new Date(iso)
  const today = new Date()
  const yesterday = new Date(Date.now() - 86400_000)
  if (date.toDateString() === today.toDateString()) return isArabic ? 'اليوم' : 'Today'
  if (date.toDateString() === yesterday.toDateString()) return isArabic ? 'مبارح' : 'Yesterday'
  return date.toLocaleDateString(isArabic ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
}

const listTime = (iso: string) => {
  const date = new Date(iso)
  if (date.toDateString() === new Date().toDateString()) return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true })
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

function threadName(thread: StaffThreadSummary, meId: string | null, tr: (ar: string, en: string, hi?: string) => string): string {
  if (thread.bot_key) return tr('النظام', 'System', 'सिस्टम')
  if (thread.kind === 'group') return thread.title || thread.members.filter(m => m.id !== meId).map(m => m.name).join('، ')
  const others = thread.members.filter(m => m.id !== meId)
  if (!thread.is_member) return thread.members.map(m => m.name).join(' ↔ ')
  return others.map(m => m.name).join('، ') || tr('أنا', 'Me')
}

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase()
const AVATAR_COLORS = ['from-pink-400 to-rose-500', 'from-violet-400 to-purple-500', 'from-emerald-400 to-teal-500', 'from-amber-400 to-orange-500', 'from-sky-400 to-blue-500']
const colorOf = (id: string) => AVATAR_COLORS[[...id].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % AVATAR_COLORS.length]

function Avatar({ thread, name }: { thread: StaffThreadSummary; name: string }) {
  if (thread.bot_key) return <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-400 to-purple-600 text-white"><Bot className="h-5 w-5" /></div>
  if (thread.kind === 'group') return <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-amber-400 to-orange-500 text-white"><Users className="h-5 w-5" /></div>
  return <div className={`flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${colorOf(thread.thread_id)} text-lg font-bold text-white`}>{initial(name)}</div>
}

export default function MessagesApp() {
  const router = useRouter()
  const params = useSearchParams()
  const { user } = useAuthStore()
  const { tr, isArabic, language } = useTranslation()
  const viewerLang = (['ar', 'en', 'hi'].includes(language) ? language : 'ar') as StaffLang
  const openId = params.get('t')
  const composing = params.get('new') === '1'

  const [me, setMe] = useState<StaffMe | null>(null)
  const [enabled, setEnabled] = useState(true)
  const [threads, setThreads] = useState<StaffThreadSummary[] | null>(null)
  const [scope, setScope] = useState<'mine' | 'all' | 'archived'>('mine')
  const [search, setSearch] = useState('')
  const [push, setPush] = useState<WorkerPushState | null>(null)

  const go = useCallback((query: Record<string, string> | null) => {
    router.push(query ? `/dashboard/messages/?${new URLSearchParams(query)}` : '/dashboard/messages/', { scroll: false })
  }, [router])

  const loadThreads = useCallback(async () => {
    try {
      const result = await staffMessagesApi.threads(scope === 'all')
      setEnabled(result.enabled)
      setThreads(result.threads)
      if (result.me) setMe(result.me)
    } catch {
      setThreads(current => current ?? [])
    }
  }, [scope])

  useEffect(() => {
    void loadThreads()
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void loadThreads() }, LIST_POLL_MS)
    const onChange = () => void loadThreads()
    window.addEventListener(STAFF_MESSAGES_CHANGED, onChange)
    const onWorker = (event: MessageEvent) => { if (event.data?.type === 'staff-message') void loadThreads() }
    navigator.serviceWorker?.addEventListener('message', onWorker)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener(STAFF_MESSAGES_CHANGED, onChange)
      navigator.serviceWorker?.removeEventListener('message', onWorker)
    }
  }, [loadThreads])

  useEffect(() => { if (user?.id) void syncStaffLanguage(user.id, language) }, [user?.id, language])
  useEffect(() => { void getWorkerPushState().then(setPush).catch(() => setPush('unsupported')) }, [])

  const visible = useMemo(() => {
    const wanted = search.trim().toLowerCase()
    return (threads ?? [])
      .filter(t => (scope === 'archived' ? t.archived : !t.archived || scope === 'all'))
      .filter(t => !wanted || threadName(t, me?.id ?? null, tr).toLowerCase().includes(wanted) || (t.last_preview ?? '').toLowerCase().includes(wanted))
  }, [threads, scope, search, me?.id, tr])

  const totalUnread = (threads ?? []).reduce((sum, t) => sum + (t.unread || 0), 0)
  const showList = !openId && !composing

  return (
    <div className="flex h-[100dvh] flex-col bg-gradient-to-br from-rose-50 via-pink-50 to-purple-50" dir={isArabic ? 'rtl' : 'ltr'}>
      <div className="mx-auto flex h-full w-full max-w-6xl overflow-hidden md:p-4">
        <div className="flex h-full w-full overflow-hidden bg-white/80 shadow-xl backdrop-blur md:rounded-3xl md:border md:border-pink-100">
          {/* القائمة */}
          <aside className={`${showList ? 'flex' : 'hidden'} h-full w-full flex-col border-pink-100 md:flex md:w-[360px] md:flex-shrink-0 md:border-l`}>
            <header className="flex items-center gap-2 border-b border-pink-100 px-3 py-3">
              <Link href="/dashboard/" className="rounded-full p-2 text-gray-500 hover:bg-pink-50 hover:text-pink-600" aria-label={tr('رجوع', 'Back')}>
                <ArrowRight className={`h-5 w-5 ${isArabic ? '' : 'rotate-180'}`} />
              </Link>
              <h1 className="flex-1 text-lg font-bold text-gray-800">
                {tr('الرسائل', 'Messages', 'संदेश')}
                {totalUnread > 0 && <span className="mr-2 rounded-full bg-rose-500 px-2 py-0.5 text-xs text-white">{totalUnread}</span>}
              </h1>
              <button type="button" onClick={() => go({ new: '1' })} disabled={!enabled} className="flex items-center gap-1.5 rounded-full bg-gradient-to-r from-pink-500 to-rose-500 px-3 py-2 text-sm font-bold text-white shadow hover:from-pink-600 hover:to-rose-600 disabled:opacity-50">
                <MessageSquarePlus className="h-4 w-4" /> {tr('رسالة جديدة', 'New', 'नया संदेश')}
              </button>
            </header>

            {push === 'off' && (
              <button
                type="button"
                onClick={async () => {
                  const state = await enableWorkerPush().catch(() => 'off' as const)
                  setPush(state)
                  if (state === 'on') toast.success(tr('رح توصلك إشعارات الرسائل على هالجهاز', 'Message notifications are on'))
                  else if (state === 'denied') toast.error(tr('الإشعارات ممنوعة من إعدادات المتصفح لهالموقع', 'Notifications are blocked in browser settings'))
                }}
                className="mx-3 mt-2 flex items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-right text-xs text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100"
              >
                <Bell className="h-4 w-4 flex-shrink-0" />
                {tr('فعّل إشعارات الرسائل على هالجهاز حتى توصلك وإنت برا الموقع', 'Turn on message notifications on this device', 'इस फ़ोन पर संदेश की सूचना चालू करें')}
              </button>
            )}

            <div className="space-y-2 px-3 pt-3">
              <div className="relative">
                <Search className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                <input value={search} onChange={e => setSearch(e.target.value)} placeholder={tr('بحث', 'Search', 'खोजें')} className="w-full rounded-full border border-pink-100 bg-pink-50/50 py-2 pl-3 pr-9 text-sm focus:border-pink-300 focus:bg-white focus:outline-none" />
              </div>
              <div className="flex gap-1 text-xs">
                {([['mine', tr('محادثاتي', 'Mine', 'मेरे')], ...(me?.isOwner ? [['all', tr('كل المحادثات', 'All')]] : []), ['archived', tr('المؤرشفة', 'Archived', 'संग्रह')]] as Array<[typeof scope, string]>).map(([key, label]) => (
                  <button key={key} type="button" onClick={() => { setScope(key); setThreads(null) }} className={`rounded-full px-3 py-1 font-medium ${scope === key ? 'bg-pink-500 text-white' : 'bg-white text-gray-600 ring-1 ring-pink-100 hover:bg-pink-50'}`}>{label}</button>
                ))}
              </div>
            </div>

            <div className="mt-2 flex-1 overflow-y-auto">
              {!enabled ? (
                <p className="p-6 text-center text-sm text-gray-500">{tr('نظام الرسائل لسا ما تفعّل على قاعدة البيانات.', 'Messaging is not enabled yet.')}</p>
              ) : threads === null ? (
                <div className="flex justify-center p-8"><Loader2 className="h-6 w-6 animate-spin text-pink-400" /></div>
              ) : visible.length === 0 ? (
                <div className="p-8 text-center text-sm text-gray-500">
                  <p>{scope === 'archived' ? tr('ما في محادثات مؤرشفة', 'No archived chats') : tr('لسا ما في رسائل', 'No messages yet', 'अभी कोई संदेश नहीं')}</p>
                </div>
              ) : visible.map(thread => {
                const name = threadName(thread, me?.id ?? null, tr)
                const active = thread.thread_id === openId
                return (
                  <button key={thread.thread_id} type="button" onClick={() => go({ t: thread.thread_id })} className={`flex w-full items-center gap-3 border-b border-pink-50 px-3 py-3 text-right transition ${active ? 'bg-pink-100/70' : 'hover:bg-pink-50/70'}`}>
                    <Avatar thread={thread} name={name} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className={`min-w-0 flex-1 truncate text-[15px] ${thread.unread ? 'font-bold text-gray-900' : 'font-semibold text-gray-800'}`}>{name}</p>
                        <span className={`flex-shrink-0 text-[11px] ${thread.unread ? 'font-bold text-rose-500' : 'text-gray-400'}`}>{listTime(thread.last_message_at)}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <p className={`min-w-0 flex-1 truncate text-[13px] ${thread.unread ? 'text-gray-800' : 'text-gray-500'}`}>
                          {thread.last_sender_kind === 'assistant' && <Bot className="ml-1 inline h-3.5 w-3.5 text-violet-500" />}
                          {thread.last_sender_id === me?.id && <span className="text-gray-400">{tr('إنت: ', 'You: ', 'आप: ')}</span>}
                          {thread.last_preview}
                        </p>
                        {thread.unread > 0 && <span className="flex h-5 min-w-[20px] flex-shrink-0 items-center justify-center rounded-full bg-rose-500 px-1.5 text-[11px] font-bold text-white">{thread.unread}</span>}
                        {!thread.is_member && <span className="flex-shrink-0 rounded bg-gray-100 px-1.5 text-[10px] text-gray-500">{tr('اطلاع', 'View')}</span>}
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          </aside>

          {/* المحادثة أو رسالة جديدة */}
          <main className={`${showList ? 'hidden md:flex' : 'flex'} h-full min-w-0 flex-1 flex-col`}>
            {composing ? (
              <NewMessage me={me} onDone={threadId => { void loadThreads(); go(threadId ? { t: threadId } : null) }} onCancel={() => go(null)} />
            ) : openId ? (
              <ThreadPane
                key={openId}
                threadId={openId}
                viewerLang={viewerLang}
                onBack={() => go(null)}
                onChanged={() => { void loadThreads(); notifyStaffMessagesChanged() }}
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-gray-500">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-pink-100 text-pink-500"><MessageSquarePlus className="h-8 w-8" /></div>
                <p className="text-sm">{tr('اختار محادثة، أو ابعت رسالة جديدة لأي حدا بالموقع.', 'Pick a conversation or start a new one.')}</p>
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ المحادثة

function ThreadPane({ threadId, viewerLang, onBack, onChanged }: { threadId: string; viewerLang: StaffLang; onBack: () => void; onChanged: () => void }) {
  const { tr, isArabic } = useTranslation()
  const [view, setView] = useState<{ thread: StaffThreadSummary; can_write: boolean; me: StaffMe } | null>(null)
  const [messages, setMessages] = useState<StaffMessage[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [replyTo, setReplyTo] = useState<StaffMessage | null>(null)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickBottom = useRef(true)
  const lastAt = useRef<string | null>(null)

  const merge = useCallback((incoming: StaffMessage[], mode: 'replace' | 'append' | 'prepend') => {
    setMessages(current => {
      if (mode === 'replace') return incoming
      const byId = new Map(current.map(m => [m.id, m]))
      for (const message of incoming) {
        const old = byId.get(message.id)
        // نحافظ على روابط الصور القديمة حتى لا تومض الصورة مع كل تحديث
        byId.set(message.id, old ? { ...message, attachments: message.attachments.map(a => ({ ...a, url: old.attachments.find(o => o.path === a.path)?.url ?? a.url })), translations: { ...old.translations, ...message.translations } } : message)
      }
      return [...byId.values()].sort((a, b) => a.created_at.localeCompare(b.created_at))
    })
  }, [])

  const load = useCallback(async (initialLoad: boolean) => {
    try {
      // التحديث: آخر دقيقتين أيضاً (ترجمة وصلت بعد الإرسال)
      const after = !initialLoad && lastAt.current ? new Date(new Date(lastAt.current).getTime() - 120_000).toISOString() : undefined
      const result = await staffMessagesApi.thread(threadId, { after, read: true })
      setView({ thread: result.thread, can_write: result.can_write, me: result.me })
      if (initialLoad) { merge(result.messages, 'replace'); setHasMore(result.has_more) } else merge(result.messages, 'append')
      const newest = result.messages[result.messages.length - 1]?.created_at
      if (newest && (!lastAt.current || newest > lastAt.current)) {
        const hadNewFromOthers = !initialLoad && result.messages.some(m => m.created_at > (lastAt.current ?? '') && m.sender_id !== result.me.id)
        lastAt.current = newest
        if (initialLoad || hadNewFromOthers) onChanged()
      }
      setError(false)
    } catch {
      if (initialLoad) setError(true)
    }
  }, [threadId, merge, onChanged])

  useEffect(() => {
    lastAt.current = null
    stickBottom.current = true
    void load(true)
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load(false) }, THREAD_POLL_MS)
    const onWorker = (event: MessageEvent) => { if (event.data?.type === 'staff-message') void load(false) }
    navigator.serviceWorker?.addEventListener('message', onWorker)
    return () => { window.clearInterval(timer); navigator.serviceWorker?.removeEventListener('message', onWorker) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId])

  useEffect(() => {
    const el = scrollRef.current
    if (el && stickBottom.current) el.scrollTop = el.scrollHeight
  }, [messages])

  const loadOlder = async () => {
    const oldest = messages[0]?.created_at
    if (!oldest || loadingMore) return
    setLoadingMore(true)
    const el = scrollRef.current
    const before = el?.scrollHeight ?? 0
    try {
      const result = await staffMessagesApi.thread(threadId, { before: oldest })
      stickBottom.current = false
      merge(result.messages, 'prepend')
      setHasMore(result.has_more)
      requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - before })
    } finally {
      setLoadingMore(false)
    }
  }

  const send = async (payload: ComposerPayload): Promise<boolean> => {
    try {
      await staffMessagesApi.send({ thread_id: threadId, ...payload, reply_to: replyTo?.id })
      setReplyTo(null)
      stickBottom.current = true
      await load(false)
      onChanged()
      return true
    } catch (err) {
      toast.error((err as Error).message || tr('تعذر الإرسال', 'Send failed'))
      return false
    }
  }

  if (error) return <div className="flex h-full items-center justify-center p-6 text-sm text-gray-500">{tr('تعذر فتح المحادثة', 'Could not open this conversation')}</div>
  if (!view) return <div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-pink-400" /></div>

  const meId = view.me.id
  const others = view.thread.members.filter(m => m.id !== meId)
  const name = threadName(view.thread, meId, tr)
  const isGroup = view.thread.kind === 'group' || !view.thread.is_member

  return (
    <>
      <header className="flex items-center gap-2 border-b border-pink-100 bg-white/90 px-2 py-2.5">
        <button type="button" onClick={onBack} className="rounded-full p-2 text-gray-500 hover:bg-pink-50 md:hidden" aria-label={tr('رجوع', 'Back')}>
          <ArrowRight className={`h-5 w-5 ${isArabic ? '' : 'rotate-180'}`} />
        </button>
        <Avatar thread={view.thread} name={name} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-bold text-gray-800">{name}</p>
          {view.thread.kind === 'group' && <p className="truncate text-xs text-gray-500">{view.thread.members.map(m => m.name).join('، ')}</p>}
          {!view.thread.is_member && <p className="text-xs text-gray-500">{tr('إنت مش عضو بهالمحادثة: اطلاع فقط', 'View only')}</p>}
        </div>
        {view.thread.is_member && (
          <button
            type="button"
            onClick={async () => {
              await staffMessagesApi.archive(threadId, !view.thread.archived).catch(() => null)
              toast.success(view.thread.archived ? tr('رجعت للمحادثات', 'Unarchived') : tr('انأرشفت، وبترجع لحالها إذا وصلت رسالة جديدة', 'Archived'))
              onChanged()
              if (!view.thread.archived) onBack()
            }}
            className="rounded-full p-2 text-gray-400 hover:bg-pink-50 hover:text-pink-600"
            title={view.thread.archived ? tr('إلغاء الأرشفة', 'Unarchive') : tr('أرشفة', 'Archive')}
          >
            {view.thread.archived ? <ArchiveRestore className="h-5 w-5" /> : <Archive className="h-5 w-5" />}
          </button>
        )}
      </header>

      <div
        ref={scrollRef}
        onScroll={event => {
          const el = event.currentTarget
          stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
        className="flex-1 space-y-1.5 overflow-y-auto bg-[radial-gradient(circle_at_1px_1px,rgba(236,72,153,0.07)_1px,transparent_0)] bg-[length:18px_18px] px-3 py-3"
      >
        {hasMore && (
          <div className="flex justify-center pb-2">
            <button type="button" onClick={() => void loadOlder()} className="rounded-full bg-white px-3 py-1 text-xs text-pink-700 shadow ring-1 ring-pink-100">
              {loadingMore ? <Loader2 className="h-4 w-4 animate-spin" /> : tr('رسائل أقدم', 'Older messages', 'पुराने संदेश')}
            </button>
          </div>
        )}
        {messages.length === 0 && <p className="py-8 text-center text-sm text-gray-400">{tr('ابدأ المحادثة', 'Say hello', 'बातचीत शुरू करें')}</p>}
        {messages.map((message, index) => {
          const previous = messages[index - 1]
          const newDay = !previous || new Date(previous.created_at).toDateString() !== new Date(message.created_at).toDateString()
          const mine = message.sender_id === meId || (message.sender_kind === 'assistant' && message.requested_by === meId)
          const senderKey = `${message.sender_kind}:${message.sender_id ?? message.requested_by ?? ''}`
          const prevKey = previous ? `${previous.sender_kind}:${previous.sender_id ?? previous.requested_by ?? ''}` : ''
          return (
            <div key={message.id}>
              {newDay && (
                <div className="my-2 flex justify-center">
                  <span className="rounded-full bg-white/90 px-3 py-0.5 text-[11px] font-medium text-gray-500 shadow-sm ring-1 ring-pink-100">{dayLabel(message.created_at, isArabic)}</span>
                </div>
              )}
              <MessageBubble
                message={message}
                mine={mine}
                others={view.thread.members.filter(m => m.id !== message.sender_id && m.id !== message.requested_by)}
                showSender={!mine && isGroup && (newDay || senderKey !== prevKey)}
                viewerLang={viewerLang}
                onReply={view.can_write ? setReplyTo : undefined}
                onOpenImage={setLightbox}
                autoTranslate={index >= messages.length - 30}
                onTranslated={(id, lang, text) => setMessages(current => current.map(m => (m.id === id ? { ...m, translations: { ...m.translations, [lang]: text } } : m)))}
              />
            </div>
          )
        })}
      </div>

      {view.can_write ? (
        <MessageComposer
          onSend={send}
          canMarkImportant={view.me.isManager}
          replyTo={replyTo ? { sender_name: replyTo.sender_name, text: replyTo.body || replyTo.attachments.find(a => a.transcript)?.transcript || (replyTo.attachments.some(a => a.kind === 'audio') ? '🎤' : '📷') } : null}
          onCancelReply={() => setReplyTo(null)}
          placeholder={others.length === 1 ? `${tr('رسالة لـ', 'Message', 'संदेश')} ${others[0].name}…` : undefined}
        />
      ) : (
        <p className="border-t border-pink-100 bg-white p-3 text-center text-xs text-gray-500">{tr('اطلاع فقط', 'View only')}</p>
      )}

      {lightbox && (
        <div className="fixed inset-0 z-[950] flex items-center justify-center bg-black/90 p-4" onClick={() => setLightbox(null)} role="dialog" aria-modal="true">
          <button type="button" className="absolute left-4 top-4 rounded-full bg-white/15 p-2 text-white" aria-label={tr('إغلاق', 'Close')}><X className="h-6 w-6" /></button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={lightbox} alt="" className="max-h-full max-w-full rounded-lg object-contain" onClick={event => event.stopPropagation()} />
        </div>
      )}
    </>
  )
}

// ------------------------------------------------------------------ رسالة جديدة

function NewMessage({ me, onDone, onCancel }: { me: StaffMe | null; onDone: (threadId: string | null) => void; onCancel: () => void }) {
  const { tr } = useTranslation()
  const params = useSearchParams()
  const [contacts, setContacts] = useState<StaffContact[] | null>(null)
  const [selected, setSelected] = useState<string[]>(() => (params.get('to') ? [params.get('to') as string] : []))
  const [filter, setFilter] = useState('')
  const [mode, setMode] = useState<'separate' | 'group'>('separate')
  const [title, setTitle] = useState('')
  const [isManager, setIsManager] = useState(Boolean(me?.isManager))

  useEffect(() => {
    staffMessagesApi.contacts()
      .then(result => { setContacts(result.contacts); setIsManager(result.me.isManager) })
      .catch(() => setContacts([]))
  }, [])

  const shown = (contacts ?? []).filter(c => !filter.trim() || `${c.name} ${c.label}`.toLowerCase().includes(filter.trim().toLowerCase()))
  const toggle = (id: string) => setSelected(current => (current.includes(id)
    ? current.filter(x => x !== id)
    : isManager ? [...current, id] : [id]))
  const allSelected = contacts !== null && contacts.length > 0 && selected.length === contacts.length

  const send = async (payload: ComposerPayload): Promise<boolean> => {
    if (!selected.length) {
      toast.error(tr('اختار لمين بدك تبعت', 'Pick who to send to', 'किसे भेजना है चुनें'))
      return false
    }
    try {
      const result = await staffMessagesApi.send({ to: selected, mode: selected.length > 1 ? mode : 'separate', title: title.trim() || undefined, ...payload })
      notifyStaffMessagesChanged()
      if (result.messages.length === 1) onDone(result.messages[0].thread_id)
      else {
        toast.success(tr(`انبعتت لـ ${result.messages.length} أشخاص، وكل واحد رده بيوصلك لحاله`, `Sent to ${result.messages.length} people`))
        onDone(null)
      }
      return true
    } catch (err) {
      toast.error((err as Error).message || tr('تعذر الإرسال', 'Send failed'))
      return false
    }
  }

  return (
    <>
      <header className="flex items-center gap-2 border-b border-pink-100 bg-white/90 px-3 py-3">
        <button type="button" onClick={onCancel} className="rounded-full p-2 text-gray-500 hover:bg-pink-50" aria-label={tr('إلغاء', 'Cancel')}><X className="h-5 w-5" /></button>
        <h2 className="flex-1 font-bold text-gray-800">{tr('رسالة جديدة', 'New message', 'नया संदेश')}</h2>
        {selected.length > 0 && <span className="rounded-full bg-pink-100 px-2.5 py-0.5 text-xs font-bold text-pink-700">{selected.length}</span>}
      </header>
      <div className="flex-1 overflow-y-auto p-3">
        <div className="mb-2 flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input value={filter} onChange={e => setFilter(e.target.value)} placeholder={tr('ابحث عن اسم', 'Search a name', 'नाम खोजें')} className="w-full rounded-full border border-pink-100 bg-pink-50/50 py-2 pl-3 pr-9 text-sm focus:border-pink-300 focus:bg-white focus:outline-none" />
          </div>
          {isManager && contacts && contacts.length > 1 && (
            <button type="button" onClick={() => setSelected(allSelected ? [] : contacts.map(c => c.id))} className="flex items-center gap-1 rounded-full bg-white px-3 py-2 text-xs font-bold text-pink-700 ring-1 ring-pink-200">
              {allSelected ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />} {tr('الكل', 'All', 'सभी')}
            </button>
          )}
        </div>
        {contacts === null ? (
          <div className="flex justify-center p-6"><Loader2 className="h-6 w-6 animate-spin text-pink-400" /></div>
        ) : (
          <div className="grid gap-1.5 sm:grid-cols-2">
            {shown.map(contact => {
              const on = selected.includes(contact.id)
              return (
                <button key={contact.id} type="button" onClick={() => toggle(contact.id)} className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-right ring-1 transition ${on ? 'bg-pink-100 ring-pink-300' : 'bg-white ring-pink-100 hover:bg-pink-50'}`}>
                  <div className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${colorOf(contact.id)} font-bold text-white`}>{initial(contact.name)}</div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-gray-800">{contact.name}</p>
                    <p className="truncate text-[11px] text-gray-500">{contact.label}</p>
                  </div>
                  {on && <CheckSquare className="h-4 w-4 flex-shrink-0 text-pink-600" />}
                </button>
              )
            })}
          </div>
        )}
        {selected.length > 1 && (
          <div className="mt-3 space-y-2 rounded-xl bg-white p-3 text-sm ring-1 ring-pink-100">
            <label className="flex items-start gap-2">
              <input type="radio" checked={mode === 'separate'} onChange={() => setMode('separate')} className="mt-1 accent-pink-500" />
              <span><b>{tr('كل واحد لحاله', 'Separately')}</b> <span className="text-gray-500">— {tr('بتوصل لكل شخص بمحادثتك معه، والردود خاصة', 'each in your own chat; replies stay private')}</span></span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" checked={mode === 'group'} onChange={() => setMode('group')} className="mt-1 accent-pink-500" />
              <span><b>{tr('مجموعة', 'Group')}</b> <span className="text-gray-500">— {tr('محادثة وحدة الكل بيشوف فيها ردود الكل', 'one chat where everyone sees all replies')}</span></span>
            </label>
            {mode === 'group' && (
              <input value={title} onChange={e => setTitle(e.target.value.slice(0, 80))} placeholder={tr('اسم المجموعة (مثلاً: الورشة)', 'Group name')} className="w-full rounded-lg border border-pink-100 px-3 py-2 focus:border-pink-300 focus:outline-none" />
            )}
          </div>
        )}
      </div>
      <MessageComposer onSend={send} canMarkImportant={isManager} autoFocus placeholder={tr('اكتب رسالتك…', 'Write your message…', 'अपना संदेश लिखें…')} />
    </>
  )
}
