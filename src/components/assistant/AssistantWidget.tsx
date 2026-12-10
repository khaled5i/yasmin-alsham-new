'use client'

import { Fragment, useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import dynamic from 'next/dynamic'
import { usePathname, useRouter } from 'next/navigation'
import {
  AlertCircle, AlertTriangle, BarChart3, CalendarClock, Check, CheckCircle2, ClipboardCheck, ExternalLink, History, Info, Loader2, MessageCircle, Mic,
  MoreHorizontal, NotebookPen, Pencil, Phone, Pin, PinOff, Plus, Ruler, Scissors, Search, Send, Sparkles, Square, TrendingUp, Trash2, Undo2, UserRound,
  Wallet, Wand2, X, XCircle, Zap,
  type LucideIcon,
} from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { useWorkerStore } from '@/store/workerStore'
import { supabase } from '@/lib/supabase'
import { pickSupportedMimeType, recordingBlobToWav } from '@/lib/audio-utils'
import { orderService, type Order } from '@/lib/services/order-service'
import { useAssistantPageContext } from '@/lib/assistant/page-context'
import type { AssistantBriefingItem } from '@/lib/assistant/tools'
import { screenLabel, type AssistantScreenCommand } from '@/lib/assistant/screen'
import { pageSuggestions, type AssistantSuggestion, type SuggestionIcon, type SuggestionsFocus } from '@/lib/assistant/suggestions'
import {
  ASSISTANT_CONVERSATION_TITLE_MAX,
  ASSISTANT_MAX_MESSAGE_LENGTH,
  ASSISTANT_NOTE_MAX_LENGTH,
  canUseAssistant,
  type AssistantConversationView,
  type AssistantActionView,
  type AssistantMessageView,
  type AssistantOrderLink,
} from '@/lib/assistant/chat'

// نافذة الطلب كبيرة: تُحمَّل فقط عند الضغط على رقم طلب في رد المساعد.
const OrderModal = dynamic(() => import('@/components/OrderModal'), { ssr: false })

/**
 * الزر العائم لمساعد ياسمين الشام — يظهر في كل صفحات لوحة التحكم للمدير الأكبر فقط (canUseAssistant).
 * الرسائل عبر /api/assistant/chat/، والرد يكتبه Opus على كمبيوتر المالك (الجسر)، لذلك نعيد القراءة حتى يصل.
 * اقتراحات المساعد تظهر بطاقات بزرّي «تنفيذ» و«إلغاء»؛ لا يتغير شيء في النظام قبل الضغط.
 * زر الميكروفون يكتب مباشرة أثناء الكلام: الصوت يُبثّ إلى Soniox اللحظي (WebSocket بمفتاح مؤقت من
 * /api/soniox-token/) والنص يظهر في خانة الكتابة كلمة بكلمة للمراجعة قبل الإرسال. يُسجَّل الصوت بالتوازي
 * احتياطًا فقط: إن لم يخرج نص لحظي (انقطاع، تطبيق الأندرويد) يُرسل إلى /api/soniox-async-transcribe/.
 * التسجيل نفسه لا يُحفظ.
 * مع كل رسالة يُرسل سياق الصفحة (المسار، والطلب/التعديل المفتوح — page-context.ts) ليفهم «هالطلب».
 * المحادثة الفارغة تعرض «المهم هلق» من /api/assistant/briefing/ (أرقام مباشرة، تعمل والكمبيوتر مطفأ).
 * «افتحلي…»: إن طلب المساعد فتح طلب/تعديل/صفحة (meta.screen) يُفتح تلقائيًا مرة واحدة عند وصول رده على رسالة
 * أُرسلت من هذه النافذة (لا عند إعادة تحميل محادثة قديمة)، ويبقى تحت الرد زر لفتحه مرة أخرى.
 * زر «إيقاف» (مكان «إرسال» أثناء الرد، وداخل فقاعة الانتظار): DELETE /api/assistant/chat/ يوقف الرد؛ الجسر يقتل Opus
 * ولا يُحفظ رد ولا اقتراحات، فلا يتغيّر شيء في النظام.
 * فقاعة الجوال (android/assistantbubble): التطبيق يفتح /dashboard/assistant/ في WebView فيه window.YasminBubble؛
 * النافذة تملأ الشاشة وتُفتح فورًا، ?order=<id> يفتح طلبًا (زر «افتح طلبها» عند رنين الزبونة)، ?conversation=<id>
 * يفتح محادثة مكالمة، «إغلاق» يرجع للفقاعة، والتطبيق يُربط بالحساب مرة (/api/assistant/device-link/).
 * أرقام الطلبات في الرد روابط تفتح نافذة الطلب؛ «ملاحظاتي» تعرض ملاحظات المدير الدائمة (/api/assistant/notes/).
 * «المحادثات» (زر الساعة): سجل المحادثات السابقة مع بحث وتسمية وتثبيت وحذف (/api/assistant/conversations/)؛
 * فتح محادثة قديمة يكمّلها، والحذف يخفيها من السجل فقط.
 */

interface LiveVoice {
  stream: MediaStream
  ctx: AudioContext | null
  processor: ScriptProcessorNode | null
  ws: WebSocket | null
  queue: ArrayBuffer[]
  recorder: MediaRecorder | null
  chunks: Blob[]
  blob: Blob | null
  /** نص الخانة قبل بدء الكلام؛ النص اللحظي يُضاف بعده. */
  base: string
  finals: string
  partial: string
  wsDone: boolean
  recorderDone: boolean
  /** null = ما زال يسمع؛ true = إنهاء مع الاحتفاظ؛ false = إلغاء. */
  keep: boolean | null
}

const cleanSpeech = (text: string) => text.replace(/<end>/gi, ' ').replace(/\s+/g, ' ').trim()
const withSpeech = (base: string, text: string) => `${base} ${cleanSpeech(text)}`.trim().slice(0, ASSISTANT_MAX_MESSAGE_LENGTH)

interface ChatPayload {
  conversationId: string | null
  messages: AssistantMessageView[]
  assistantOnline: boolean
  error?: string
}

const POLL_MS = 1500
/**
 * آخر محادثة محفوظة على الجهاز لتظهر فورًا عند فتح المساعد، ثم تُحدَّث من الخادم بصمت.
 * لصاحب الحساب فقط (userId داخلها)، وتُمسح عند تسجيل الخروج (authStore.signOut).
 */
const ASSISTANT_CACHE_KEY = 'yasmin-assistant-last-v1'
const CACHE_MESSAGES = 40
interface CachedChat { userId: string; conversationId: string; messages: AssistantMessageView[] }
function readCachedChat(userId: string): CachedChat | null {
  try {
    const value = JSON.parse(localStorage.getItem(ASSISTANT_CACHE_KEY) ?? 'null') as CachedChat | null
    return value?.userId === userId && typeof value.conversationId === 'string' && Array.isArray(value.messages) ? value : null
  } catch { return null }
}
function writeCachedChat(userId: string, conversationId: string | null, messages: AssistantMessageView[]) {
  try {
    if (!conversationId || !messages.length) { localStorage.removeItem(ASSISTANT_CACHE_KEY); return }
    // ما زال قيد الرد ⇒ لا يُخزَّن نص جارٍ أو حالة مؤقتة كأنها نهائية؛ يكفي ما قبله.
    const settled = messages.filter(message => message.status !== 'pending' && message.status !== 'processing')
    localStorage.setItem(ASSISTANT_CACHE_KEY, JSON.stringify({ userId, conversationId, messages: settled.slice(-CACHE_MESSAGES) }))
  } catch { /* التخزين ممتلئ أو ممنوع: يبقى التحميل العادي */ }
}
/** أقصى مدة للتسجيل الواحد؛ يتوقف بعدها ويُحوَّل ما سُجّل. */
const MAX_RECORDING_SECONDS = 120
const TRANSCRIBE_TIMEOUT_MS = 150_000
/** بعد «إنهاء» ننتظر Soniox ليثبّت آخر الكلمات، ثم نكتفي بما وصل. */
const LIVE_FINISH_TIMEOUT_MS = 4000
const SONIOX_WS_URL = 'wss://stt-rt.soniox.com/transcribe-websocket'

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

/** أيقونة كل نوع اقتراح (المفاتيح من suggestions.ts). */
const SUGGESTION_ICONS: Record<SuggestionIcon, LucideIcon> = {
  summary: ClipboardCheck, late: AlertTriangle, tailor: Scissors, whatsapp: MessageCircle, money: Wallet,
  calendar: CalendarClock, customer: UserRound, alteration: Ruler, urgent: Zap, sales: TrendingUp,
}

interface ContextSuggestions { focus: SuggestionsFocus | null; suggestions: AssistantSuggestion[] }

/** شاشة لمس (جوال/تابلت): الكيبورد لا يُفتح وحده، ويُغلق بعد الإرسال ليظهر الرد. */
const touchScreen = () => typeof window !== 'undefined' && window.matchMedia('(hover: none), (pointer: coarse)').matches

interface VisibleArea { top: number; height: number; keyboard: boolean }

/**
 * الجزء الظاهر من الشاشة على الجوال (visualViewport). سفاري وكروم الجوال لا يقصّران الصفحة حين يُفتح الكيبورد،
 * فكانت النافذة المثبتة بأسفل الشاشة تنحشر تحته وتتحرك الصفحة كلها. هنا تُرسم في المساحة فوق الكيبورد بالضبط.
 * null على الشاشات العريضة (sm فما فوق) أو مع تكبير الصفحة بالأصابع: يبقى تنسيق CSS كما هو.
 */
function useVisibleArea(active: boolean): VisibleArea | null {
  const [area, setArea] = useState<VisibleArea | null>(null)
  useEffect(() => {
    const viewport = window.visualViewport
    if (!active || !viewport) { setArea(null); return }
    const wide = window.matchMedia('(min-width: 640px)')
    // أطول ارتفاع بهذا العرض: في تطبيق الجوال (adjustResize) تقصر الصفحة كلها مع الكيبورد، فالمقارنة به لا بـ innerHeight.
    let tallest = 0
    let width = window.innerWidth
    let frame = 0
    const measure = () => {
      frame = 0
      if (wide.matches || viewport.scale > 1.05) { setArea(null); return }
      if (window.innerWidth !== width) { width = window.innerWidth; tallest = 0 }
      tallest = Math.max(tallest, window.innerHeight, viewport.height)
      const next = { top: Math.round(viewport.offsetTop), height: Math.round(viewport.height), keyboard: tallest - viewport.height > 120 }
      setArea(prev => (prev && prev.top === next.top && prev.height === next.height && prev.keyboard === next.keyboard ? prev : next))
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure) }
    measure()
    viewport.addEventListener('resize', schedule)
    viewport.addEventListener('scroll', schedule)
    wide.addEventListener('change', schedule)
    return () => {
      cancelAnimationFrame(frame)
      viewport.removeEventListener('resize', schedule)
      viewport.removeEventListener('scroll', schedule)
      wide.removeEventListener('change', schedule)
    }
  }, [active])
  return area
}

/** حركات الواجهة (محلية هنا حتى لا نلمس globals.css)؛ تتوقف مع «تقليل الحركة». */
const ANIMATIONS = `
@keyframes yaPanelIn { from { opacity: 0; transform: translateY(16px) scale(.98) } to { opacity: 1; transform: none } }
@keyframes yaMsgIn { from { opacity: 0; transform: translateY(6px) } to { opacity: 1; transform: none } }
@keyframes yaDot { 0%, 80%, 100% { opacity: .25; transform: translateY(0) } 40% { opacity: 1; transform: translateY(-3px) } }
@keyframes yaRing { 0% { transform: scale(1); opacity: .45 } 100% { transform: scale(1.6); opacity: 0 } }
@keyframes yaWave { 0%, 100% { transform: scaleY(.35) } 50% { transform: scaleY(1) } }
.ya-panel { animation: yaPanelIn .22s cubic-bezier(.2,.8,.2,1) }
.ya-msg { animation: yaMsgIn .2s ease-out }
.ya-dot { animation: yaDot 1.2s infinite ease-in-out }
.ya-ring { animation: yaRing 2.4s infinite ease-out }
.ya-wave { animation: yaWave .9s infinite ease-in-out; transform-origin: center }
@media (prefers-reduced-motion: reduce) { .ya-panel, .ya-msg, .ya-dot, .ya-ring, .ya-wave { animation: none } }
`

const timeOf = (iso: string) => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('ar-SA-u-nu-latn', { hour: 'numeric', minute: '2-digit' })
}

const MONEY_AFTER = /^\s*(?:ريال|ر\.?\s?س|﷼|%|متر|م\b)/

/** أرقام الطلبات في السطر أزرارًا تفتح الطلب (إلا إن كان بعد الرقم «ريال» أو «%»). */
function linkOrders(text: string, links: AssistantOrderLink[] | undefined, onOpenOrder: (link: AssistantOrderLink) => void): ReactNode {
  if (!links?.length) return text
  const byNumber = new Map(links.map(link => [link.number, link]))
  const parts: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(/\d{3,6}/g)) {
    const index = match.index ?? 0
    const link = byNumber.get(match[0])
    if (!link || /\d$/.test(text.slice(0, index)) || MONEY_AFTER.test(text.slice(index + match[0].length))) continue
    parts.push(text.slice(last, index))
    parts.push(
      <button
        key={index} type="button" onClick={() => onOpenOrder(link)} title={`افتح الطلب ${link.number}`}
        className="rounded-md bg-[#edf3ee] px-1 font-bold text-[#2f7a55] underline decoration-dotted underline-offset-4 transition hover:bg-[#183d32] hover:text-[#f1dcb2]"
      >
        {match[0]}
      </button>,
    )
    last = index + match[0].length
  }
  if (!parts.length) return text
  parts.push(text.slice(last))
  return parts
}

/** نص الرد عادي (cleanAssistantReply يزيل التنسيق)؛ نعرض أسطر «- » كنقاط مرتبة، وأرقام الطلبات روابط. */
function MessageText({ content, links, onOpenOrder }: { content: string; links?: AssistantOrderLink[]; onOpenOrder?: (link: AssistantOrderLink) => void }) {
  const lines = content.split('\n')
  const show = (text: string) => (onOpenOrder ? linkOrders(text, links, onOpenOrder) : text)
  return (
    <>
      {lines.map((line, index) => {
        const bullet = /^\s*-\s+/.test(line)
        if (bullet) {
          return (
            <span key={index} className="flex gap-2">
              <span className="mt-[0.7rem] h-1.5 w-1.5 shrink-0 rounded-full bg-[#b8925a]" aria-hidden="true" />
              <span className="min-w-0 flex-1">{show(line.replace(/^\s*-\s+/, ''))}</span>
            </span>
          )
        }
        return (
          <Fragment key={index}>
            {show(line)}
            {index < lines.length - 1 && !/^\s*-\s+/.test(lines[index + 1]) ? '\n' : null}
          </Fragment>
        )
      })}
    </>
  )
}

/** واجهة تطبيق الفقاعة داخل الـ WebView (android/assistantbubble: BubbleJsBridge). */
interface YasminBubbleBridge {
  close(): void
  needsLink(): boolean
  link(email: string, tokenHash: string): void
}
const bubbleBridge = (): YasminBubbleBridge | null =>
  typeof window !== 'undefined' ? (window as unknown as { YasminBubble?: YasminBubbleBridge }).YasminBubble ?? null : null
export const ASSISTANT_BUBBLE_PATH = '/dashboard/assistant'

function CallTranscript({ text }: { text: string | null }) {
  if (text === null) return <p className="mt-1 text-[11px] text-[#7c8f86]">يفرّغ المكالمة…</p>
  return (
    <details className="mt-1 w-full max-w-full text-xs text-[#3c5a4e]">
      <summary className="cursor-pointer select-none font-semibold text-[#2f7a55]">نص المكالمة</summary>
      <p className="mt-1 max-h-64 overflow-y-auto whitespace-pre-wrap rounded-xl border border-[#e1e6dc] bg-white px-3 py-2 leading-6">{text}</p>
    </details>
  )
}

async function api<T>(path: string, init?: { method: 'POST' | 'PATCH' | 'DELETE'; body?: unknown }): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('انتهت الجلسة؛ سجل الدخول من جديد.')
  const response = await fetch(path, {
    method: init?.method ?? 'GET',
    headers: { Authorization: `Bearer ${session.access_token}`, ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload.error ?? 'تعذر الاتصال بالمساعد.')
  return payload as T
}

function ActionCard({ action, onDecided }: { action: AssistantActionView; onDecided: (next: AssistantActionView) => void }) {
  const [busy, setBusy] = useState<'execute' | 'reject' | null>(null)
  const [error, setError] = useState('')

  const decide = async (decision: 'execute' | 'reject') => {
    setBusy(decision)
    setError('')
    try {
      const payload = await api<{ action: Pick<AssistantActionView, 'status' | 'result'> }>(`/api/assistant/actions/${action.id}/`, { method: 'POST', body: { decision } })
      onDecided({ ...action, ...payload.action })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تسجيل القرار.')
    } finally {
      setBusy(null)
    }
  }

  const proposed = action.status === 'proposed'

  if (action.kind === 'whatsapp_message') {
    const [title, ...body] = action.summary.split('\n')
    return (
      <div className="mt-2 overflow-hidden rounded-2xl border border-[#bfe3cc] bg-gradient-to-b from-[#f1fbf5] to-white p-3 text-sm shadow-sm">
        <p className="flex items-center gap-1.5 text-xs font-bold text-[#1f7a4a]">
          <MessageCircle size={14} aria-hidden="true" /><span className="min-w-0 flex-1">{title}</span>
        </p>
        <p className="mt-2 whitespace-pre-wrap rounded-xl border border-[#dcefe3] bg-white p-2.5 leading-6 text-[#183d32]">{body.join('\n')}</p>
        {action.link ? (
          <div className="mt-3 flex gap-2">
            <a
              href={action.link} target="_blank" rel="noopener noreferrer"
              onClick={() => { if (proposed) void decide('execute') }}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#25d366] px-3 py-2 font-semibold text-white shadow-sm transition hover:bg-[#1ebe5a] active:scale-[.98]"
            >
              <MessageCircle size={15} />{proposed ? 'افتح واتساب وأرسلها' : 'افتح واتساب مرة ثانية'}
            </a>
            {proposed && (
              <button type="button" onClick={() => void decide('reject')} disabled={busy !== null} className="inline-flex items-center gap-1.5 rounded-xl border border-[#d6dccf] bg-white px-4 py-2 font-semibold text-[#3d5a4e] transition hover:bg-[#f1f3ec] active:scale-[.98] disabled:opacity-50">
                {busy === 'reject' && <Loader2 size={15} className="animate-spin" />}إلغاء
              </button>
            )}
          </div>
        ) : <p className="mt-2 text-xs text-[#b3261e]">رقم الجوال غير صالح.</p>}
        {action.status === 'rejected' && <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-[#627367]"><XCircle size={15} />أُلغيت.</p>}
        {error && <p role="alert" className="mt-2 text-xs text-[#b3261e]">{error}</p>}
      </div>
    )
  }

  const isNote = action.kind === 'save_note'
  // رد واتساب من رقم المحل: يُرسل فعلًا بضغطة «أرسل» (لا يفتح واتساب).
  const isReply = action.kind === 'whatsapp_reply'
  // رواتب العمال: تُسجَّل بجلستك بنفس دوال صفحة الرواتب.
  const isPayroll = action.kind.startsWith('payroll_')
  const tone = proposed
    ? 'border-[#e3cfa8] bg-gradient-to-b from-[#fffaf0] to-white'
    : action.status === 'executed' ? 'border-[#bfe0cb] bg-[#f3faf5]'
      : action.status === 'failed' ? 'border-[#f1c4c0] bg-[#fdf5f4]' : 'border-[#dde3d8] bg-[#f7f8f4]'

  return (
    <div className={`mt-2 overflow-hidden rounded-2xl border p-3 text-sm shadow-sm ${tone}`}>
      <p className="flex items-center gap-1.5 text-xs font-bold text-[#8a6a35]">
        {isNote ? <NotebookPen size={14} aria-hidden="true" /> : isReply ? <MessageCircle size={14} aria-hidden="true" /> : isPayroll ? <Wallet size={14} aria-hidden="true" /> : <Wand2 size={14} aria-hidden="true" />}
        {isNote ? 'ملاحظة دائمة' : isReply ? 'رد واتساب من رقم المحل' : isPayroll ? 'رواتب العمال' : 'إجراء مقترح'}
        {proposed && <span className="ms-auto rounded-full bg-[#f5e7cc] px-2 py-0.5 text-[10px] font-semibold text-[#8a6a35]">بانتظار موافقتك</span>}
      </p>
      <p className="mt-1.5 whitespace-pre-wrap leading-6 text-[#183d32]">{action.summary}</p>
      {proposed ? (
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={() => void decide('execute')} disabled={busy !== null} className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#183d32] px-3 py-2 font-semibold text-white shadow-sm transition hover:bg-[#245345] active:scale-[.98] disabled:opacity-50">
            {busy === 'execute' ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}{isNote ? 'احفظها' : isReply ? 'أرسل' : isPayroll ? 'سجّل' : 'تنفيذ'}
          </button>
          <button type="button" onClick={() => void decide('reject')} disabled={busy !== null} className="inline-flex items-center gap-1.5 rounded-xl border border-[#d6dccf] bg-white px-4 py-2 font-semibold text-[#3d5a4e] transition hover:bg-[#f1f3ec] active:scale-[.98] disabled:opacity-50">
            {busy === 'reject' && <Loader2 size={15} className="animate-spin" />}إلغاء
          </button>
        </div>
      ) : (
        <p className={`mt-2 flex items-start gap-1.5 text-xs font-semibold leading-5 ${action.status === 'executed' ? 'text-[#2f7a55]' : action.status === 'failed' ? 'text-[#b3261e]' : 'text-[#627367]'}`}>
          {action.status === 'executed' ? <CheckCircle2 size={15} className="shrink-0" /> : action.status === 'failed' ? <AlertCircle size={15} className="shrink-0" /> : <XCircle size={15} className="shrink-0" />}
          <span>{action.status === 'executed' ? `تم التنفيذ. ${action.result ?? ''}` : action.status === 'failed' ? `لم يُنفَّذ: ${action.result ?? ''}` : 'أُلغي.'}</span>
        </p>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-[#b3261e]">{error}</p>}
    </div>
  )
}

interface NoteRow { id: string; content: string; created_at: string; learned?: boolean }

/** «ملاحظاتي»: قواعد دائمة يتذكرها المساعد في كل المحادثات. */
function NotesPanel() {
  const [notes, setNotes] = useState<NoteRow[] | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const run = useCallback(async (request: () => Promise<{ notes: NoteRow[] }>) => {
    setBusy(true)
    setError('')
    try { setNotes((await request()).notes); return true } catch (e) { setError(e instanceof Error ? e.message : 'تعذر تحميل الملاحظات.'); return false } finally { setBusy(false) }
  }, [])

  useEffect(() => { void run(() => api('/api/assistant/notes/')) }, [run])

  const add = async () => {
    const content = draft.trim()
    if (!content || busy) return
    if (await run(() => api('/api/assistant/notes/', { method: 'POST', body: { content } }))) setDraft('')
  }

  return (
    <div className="ya-msg flex-1 overflow-y-auto overscroll-contain px-4 py-5 [scrollbar-width:thin]">
      <p className="flex items-center gap-2 text-sm font-bold"><NotebookPen size={16} className="text-[#2f7a55]" />ملاحظاتي للمساعد</p>
      <p className="mt-1 text-[13px] leading-6 text-[#527367]">قواعد بيتذكرها المساعد بكل المحادثات. فيك تكتبها هون، أو تقلّه بالمحادثة «تذكّر إنه…». ولما يغلط ويتصحّح، بيسجّل الدرس لحاله تحت «تعلّمها المساعد»؛ احذف أي درس ما عجبك.</p>
      <div className="mt-3 flex items-end gap-2 rounded-2xl border border-[#d6dccf] bg-white p-1.5 focus-within:border-[#2f7a55] focus-within:shadow-[0_0_0_4px_rgba(47,122,85,.12)]">
        <textarea
          value={draft} rows={2} maxLength={ASSISTANT_NOTE_MAX_LENGTH} onChange={event => setDraft(event.target.value)}
          placeholder="مثال: المواعيد يوم الجمعة ما بتنحسب" aria-label="ملاحظة جديدة"
          className="min-h-[44px] flex-1 resize-none bg-transparent px-2 py-1.5 text-base leading-6 placeholder:text-[#9aa79e] focus:outline-none"
        />
        <button type="button" onClick={() => void add()} disabled={!draft.trim() || busy} className="h-10 shrink-0 rounded-xl bg-gradient-to-br from-[#245345] to-[#183d32] px-4 text-sm font-semibold text-white shadow-sm transition hover:brightness-110 active:scale-95 disabled:opacity-40">أضف</button>
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-[#b3261e]">{error}</p>}
      {notes === null ? (
        <div className="flex justify-center py-8"><Loader2 className="animate-spin text-[#2f7a55]" size={22} /></div>
      ) : notes.length === 0 ? (
        <p className="mt-8 text-center text-sm text-[#8a9a8f]">ما في ملاحظات لسا.</p>
      ) : (
        <>
        {[{ title: 'ملاحظاتك', items: notes.filter(note => !note.learned) }, { title: 'تعلّمها المساعد من أخطائه', items: notes.filter(note => note.learned) }]
          .filter(group => group.items.length > 0).map(group => (
        <div key={group.title}>
        <p className="mt-5 text-xs font-semibold text-[#527367]">{group.title}</p>
        <ul className="mt-2 space-y-2">
          {group.items.map(note => (
            <li key={note.id} className="flex items-start gap-2 rounded-2xl border border-[#e1e6dc] bg-white px-3 py-2.5 text-sm leading-6 shadow-sm">
              <span className={`mt-[0.6rem] h-1.5 w-1.5 shrink-0 rounded-full ${note.learned ? 'bg-[#2f7a55]' : 'bg-[#b8925a]'}`} aria-hidden="true" />
              <span className="min-w-0 flex-1">{note.content}</span>
              <button
                type="button" disabled={busy} aria-label="احذف الملاحظة" title="احذف"
                onClick={() => void run(() => api(`/api/assistant/notes/?id=${note.id}`, { method: 'DELETE' }))}
                className="rounded-lg p-1.5 text-[#8a6d6d] transition hover:bg-red-50 hover:text-[#b3261e] disabled:opacity-40"
              ><Trash2 size={16} /></button>
            </li>
          ))}
        </ul>
        </div>
        ))}
        </>
      )}
    </div>
  )
}

const DAY_MS = 86_400_000
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

/** عنوان مجموعة المحادثة في السجل حسب آخر نشاط فيها. */
function historyGroup(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'أقدم'
  const days = Math.round((startOfDay(new Date()) - startOfDay(date)) / DAY_MS)
  if (days <= 0) return 'اليوم'
  if (days === 1) return 'أمس'
  if (days < 7) return 'آخر ٧ أيام'
  if (days < 30) return 'آخر ٣٠ يوم'
  return date.toLocaleDateString('ar-SA-u-nu-latn-ca-gregory', { month: 'long', year: 'numeric' })
}

function historyTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  if (startOfDay(date) === startOfDay(new Date())) return timeOf(iso)
  return date.toLocaleDateString('ar-SA-u-nu-latn-ca-gregory', { day: 'numeric', month: 'short' })
}

/**
 * «المحادثات»: سجل المحادثات السابقة مثل تطبيقات الذكاء الاصطناعي (/api/assistant/conversations/).
 * فتح محادثة يكمّلها من حيث توقفت (المساعد يقرأ رسائلها السابقة). الحذف يخفيها من السجل فقط.
 */
function HistoryPanel({ currentId, onOpen, onNew, onCurrentHidden }: {
  currentId: string | null
  onOpen: (id: string) => void
  onNew: () => void
  onCurrentHidden: () => void
}) {
  const [kind, setKind] = useState<'chats' | 'calls'>('chats')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [list, setList] = useState<AssistantConversationView[] | null>(null)
  const [manageable, setManageable] = useState(true)
  const [error, setError] = useState('')
  const [menu, setMenu] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [undo, setUndo] = useState<{ id: string; title: string } | null>(null)
  const loadId = useRef(0)

  // البحث بعد توقف الكتابة.
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [search])

  const load = useCallback(async () => {
    const current = ++loadId.current
    setError('')
    try {
      const params = new URLSearchParams({ kind })
      if (query) params.set('q', query)
      const payload = await api<{ conversations: AssistantConversationView[]; manageable: boolean }>(`/api/assistant/conversations/?${params}`)
      if (current !== loadId.current) return
      setList(payload.conversations)
      setManageable(payload.manageable)
    } catch (e) {
      if (current === loadId.current) { setList(previous => previous ?? []); setError(e instanceof Error ? e.message : 'تعذر تحميل المحادثات.') }
    }
  }, [kind, query])

  useEffect(() => { setList(null); void load() }, [load])

  const change = async (id: string, request: () => Promise<unknown>) => {
    setBusy(id)
    setError('')
    try { await request(); await load(); return true } catch (e) { setError(e instanceof Error ? e.message : 'تعذر حفظ التغيير.'); return false } finally { setBusy(null) }
  }

  const rename = async () => {
    if (!editing) return
    const { id, title } = editing
    if (await change(id, () => api('/api/assistant/conversations/', { method: 'PATCH', body: { id, title: title.trim() || null } }))) setEditing(null)
  }

  const hide = async (conversation: AssistantConversationView) => {
    setConfirming(null)
    setMenu(null)
    if (await change(conversation.id, () => api(`/api/assistant/conversations/?id=${conversation.id}`, { method: 'DELETE' }))) {
      setUndo({ id: conversation.id, title: conversation.title })
      if (conversation.id === currentId) onCurrentHidden()
    }
  }

  const restore = async () => {
    if (!undo) return
    const { id } = undo
    setUndo(null)
    await change(id, () => api('/api/assistant/conversations/', { method: 'PATCH', body: { id, hidden: false } }))
  }

  useEffect(() => {
    if (!undo) return
    const timer = window.setTimeout(() => setUndo(null), 6000)
    return () => window.clearTimeout(timer)
  }, [undo])

  const groups: { label: string; items: AssistantConversationView[] }[] = []
  for (const conversation of list ?? []) {
    const label = conversation.pinned ? 'المثبّتة' : historyGroup(conversation.lastAt)
    const group = groups[groups.length - 1]
    if (group?.label === label) group.items.push(conversation)
    else groups.push({ label, items: [conversation] })
  }

  return (
    <div className="ya-msg flex min-h-0 flex-1 flex-col">
      <div className="space-y-2.5 border-b border-[#e1e6dc] bg-white/70 px-4 pb-3 pt-4">
        <button
          type="button" onClick={onNew}
          className="flex w-full items-center justify-center gap-1.5 rounded-2xl bg-gradient-to-br from-[#245345] to-[#183d32] px-3 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:brightness-110 active:scale-[.99]"
        ><Plus size={16} />محادثة جديدة</button>
        <label className="flex items-center gap-2 rounded-xl border border-[#d6dccf] bg-white px-3 focus-within:border-[#2f7a55] focus-within:shadow-[0_0_0_4px_rgba(47,122,85,.12)]">
          <Search size={15} className="shrink-0 text-[#7c8f86]" aria-hidden="true" />
          <input
            type="search" value={search} onChange={event => setSearch(event.target.value)} maxLength={100}
            placeholder="دوّر بالمحادثات…" aria-label="بحث في المحادثات"
            className="h-10 min-w-0 flex-1 bg-transparent text-base placeholder:text-[#9aa79e] focus:outline-none"
          />
          {search && <button type="button" onClick={() => setSearch('')} aria-label="مسح البحث" className="rounded p-1 text-[#7c8f86] hover:bg-[#f1f3ec]"><X size={14} /></button>}
        </label>
        <div className="flex gap-1.5" role="tablist">
          {([['chats', 'محادثاتي', MessageCircle], ['calls', 'المكالمات', Phone]] as const).map(([value, label, Icon]) => (
            <button
              key={value} type="button" role="tab" aria-selected={kind === value} onClick={() => { setKind(value); setMenu(null); setEditing(null) }}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition ${kind === value ? 'bg-[#183d32] text-[#f1dcb2]' : 'bg-[#edf3ee] text-[#2f5b48] hover:bg-[#dfe9e1]'}`}
            ><Icon size={13} aria-hidden="true" />{label}</button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 [scrollbar-width:thin]">
        {error && <p role="alert" className="mb-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">{error}</p>}
        {list === null ? (
          <div className="flex justify-center py-10"><Loader2 className="animate-spin text-[#2f7a55]" size={22} /></div>
        ) : list.length === 0 ? (
          <p className="mt-10 text-center text-sm text-[#8a9a8f]">
            {query ? `ما لقيت شي فيه «${query}».` : kind === 'calls' ? 'ما في مكالمات محفوظة.' : 'ما في محادثات لسا.'}
          </p>
        ) : groups.map(group => (
          <div key={group.label} className="mb-3">
            <p className="flex items-center gap-1 px-2 pb-1 text-[11px] font-semibold text-[#8a9a8f]">
              {group.label === 'المثبّتة' && <Pin size={11} aria-hidden="true" />}{group.label}
            </p>
            <ul className="space-y-0.5">
              {group.items.map(conversation => {
                const active = conversation.id === currentId
                const KindIcon = conversation.kind === 'call' ? Phone : conversation.kind === 'digest' ? BarChart3 : null
                if (editing?.id === conversation.id) {
                  return (
                    <li key={conversation.id} className="flex items-center gap-1.5 rounded-xl border border-[#2f7a55] bg-white p-1.5">
                      <input
                        autoFocus value={editing.title} maxLength={ASSISTANT_CONVERSATION_TITLE_MAX} aria-label="اسم المحادثة"
                        onChange={event => setEditing({ id: conversation.id, title: event.target.value })}
                        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void rename() } if (event.key === 'Escape') { event.stopPropagation(); setEditing(null) } }}
                        className="h-9 min-w-0 flex-1 bg-transparent px-2 text-base focus:outline-none"
                      />
                      <button type="button" onClick={() => void rename()} disabled={busy !== null} aria-label="احفظ الاسم" className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#183d32] text-white disabled:opacity-50">
                        {busy === conversation.id ? <Loader2 size={14} className="animate-spin" /> : <Check size={15} />}
                      </button>
                      <button type="button" onClick={() => setEditing(null)} aria-label="إلغاء" className="flex h-8 w-8 items-center justify-center rounded-lg text-[#527367] hover:bg-[#f1f3ec]"><X size={15} /></button>
                    </li>
                  )
                }
                return (
                  <li key={conversation.id} className={`rounded-xl transition ${active ? 'bg-[#e3ede5]' : menu === conversation.id ? 'bg-white shadow-sm' : 'hover:bg-white'}`}>
                    <div className="flex items-center gap-1">
                      <button
                        type="button" onClick={() => onOpen(conversation.id)} title={conversation.title}
                        className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2.5 text-right"
                      >
                        {KindIcon && <KindIcon size={14} className="shrink-0 text-[#2f7a55]" aria-hidden="true" />}
                        <span className={`min-w-0 flex-1 truncate text-sm ${active ? 'font-semibold text-[#183d32]' : 'text-[#24443a]'}`}>{conversation.title.replace(/^📞\s*|^📊\s*/u, '')}</span>
                        <span className="shrink-0 text-[10px] text-[#97a59b]">{historyTime(conversation.lastAt)}</span>
                      </button>
                      {manageable && (
                        <button
                          type="button" onClick={() => { setMenu(current => (current === conversation.id ? null : conversation.id)); setConfirming(null) }}
                          aria-label="خيارات المحادثة" aria-expanded={menu === conversation.id}
                          className="me-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#7c8f86] transition hover:bg-[#edf3ee] hover:text-[#183d32]"
                        ><MoreHorizontal size={16} /></button>
                      )}
                    </div>
                    {menu === conversation.id && (
                      <div className="flex flex-wrap gap-1.5 px-2 pb-2">
                        <button
                          type="button" onClick={() => { setEditing({ id: conversation.id, title: conversation.renamed ? conversation.title : '' }); setMenu(null) }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#d6dccf] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#2f5b48] hover:bg-[#f1f3ec]"
                        ><Pencil size={13} />إعادة تسمية</button>
                        <button
                          type="button" disabled={busy !== null}
                          onClick={() => void change(conversation.id, () => api('/api/assistant/conversations/', { method: 'PATCH', body: { id: conversation.id, pinned: !conversation.pinned } })).then(() => setMenu(null))}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#d6dccf] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#2f5b48] hover:bg-[#f1f3ec] disabled:opacity-50"
                        >
                          {busy === conversation.id ? <Loader2 size={13} className="animate-spin" /> : conversation.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                          {conversation.pinned ? 'إلغاء التثبيت' : 'تثبيت'}
                        </button>
                        {confirming === conversation.id ? (
                          <button
                            type="button" disabled={busy !== null} onClick={() => void hide(conversation)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#b3261e] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#9a1f18] disabled:opacity-50"
                          ><Trash2 size={13} />متأكد؟ احذفها</button>
                        ) : (
                          <button
                            type="button" onClick={() => setConfirming(conversation.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-[#b3261e] hover:bg-red-50"
                          ><Trash2 size={13} />حذف</button>
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
        {!manageable && list !== null && list.length > 0 && (
          <p className="mt-2 px-2 text-center text-[11px] text-[#9aa79e]">التسمية والتثبيت والحذف بيشتغلوا بعد تفعيل سجل المحادثات.</p>
        )}
      </div>

      {undo && (
        <div role="status" className="mx-3 mb-3 flex items-center gap-2 rounded-xl bg-[#183d32] px-3 py-2 text-xs text-white shadow-lg">
          <span className="min-w-0 flex-1 truncate">انحذفت «{undo.title}»</span>
          <button type="button" onClick={() => void restore()} className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white/15 px-2 py-1 font-semibold text-[#f1dcb2] hover:bg-white/25">
            <Undo2 size={13} />تراجع
          </button>
        </div>
      )}
    </div>
  )
}

function AssistantAvatar({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#245345] to-[#0f2a22] text-[#e9d3a6] ring-2 ring-white ${size === 'lg' ? 'h-16 w-16 shadow-lg shadow-[#183d32]/25' : 'h-7 w-7 shadow-sm'}`}
    >
      <Sparkles size={size === 'lg' ? 28 : 14} />
    </span>
  )
}

export default function AssistantWidget() {
  const { user } = useAuthStore()
  const allowed = canUseAssistant(user?.role)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'chat' | 'notes' | 'history'>('chat')
  const pathname = usePathname()
  const router = useRouter()
  const contextOrder = useAssistantPageContext(state => state.orderNumber)
  const contextAlteration = useAssistantPageContext(state => state.alterationNumber)
  const { workers, loadWorkers } = useWorkerStore()
  const [openedOrder, setOpenedOrder] = useState<Order | null>(null)
  const [orderLoading, setOrderLoading] = useState<string | null>(null)
  const [briefing, setBriefing] = useState<AssistantBriefingItem[] | null>(null)
  const [messages, setMessages] = useState<AssistantMessageView[]>([])
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [online, setOnline] = useState(true)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [loaded, setLoaded] = useState(false)
  // فتح محادثة من «المحادثات» أثناء تحميلها
  const [switching, setSwitching] = useState(false)
  const [error, setError] = useState('')
  // فقاعة الجوال: تُعرف بعد التحميل فقط (window.YasminBubble) حتى لا يختلف عرض الخادم عن المتصفح.
  const [bubble, setBubble] = useState(false)
  const bubbleStart = useRef<{ order: string | null; conversation: string | null } | null>(null)
  useEffect(() => {
    if (!bubbleBridge()) return
    const params = new URLSearchParams(window.location.search)
    bubbleStart.current = { order: params.get('order'), conversation: params.get('conversation') }
    setBubble(true)
    if (window.location.pathname.replace(/\/$/, '') === ASSISTANT_BUBBLE_PATH) setOpen(true)
  }, [])
  const closePanel = () => {
    setOpen(false)
    if (bubble && pathname?.replace(/\/$/, '') === ASSISTANT_BUBBLE_PATH) bubbleBridge()?.close()
  }

  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  // «محادثة جديدة» أثناء قراءة جارية: نتجاهل ردّ المحادثة القديمة عند وصوله.
  const generation = useRef(0)
  // الكتابة بالصوت: idle ← live (النص يظهر أثناء الكلام) ← finishing ← idle
  //   وإن لم يخرج نص لحظي: finishing ← transcribing (التفريغ الاحتياطي) ← idle
  const [voice, setVoice] = useState<'idle' | 'live' | 'finishing' | 'transcribing'>('idle')
  const [seconds, setSeconds] = useState(0)
  const live = useRef<LiveVoice | null>(null)
  const transcription = useRef<AbortController | null>(null)

  const apply = useCallback((payload: ChatPayload) => {
    setMessages(payload.messages)
    setConversationId(payload.conversationId)
    setOnline(payload.assistantOnline)
  }, [])

  // طلب واحد في كل مرة (الانتظار يعيد القراءة كل POLL_MS؛ لا تتراكم الطلبات إن تأخر الخادم).
  const fetching = useRef(false)
  const lastFetch = useRef(0)
  // force: فتح محادثة من السجل لا يُتخطّى بسبب قراءة جارية (generation يتجاهل نتيجتها القديمة).
  const refresh = useCallback(async (conversation: string | null, force = false) => {
    if (fetching.current && !force) return
    fetching.current = true
    lastFetch.current = Date.now()
    const current = generation.current
    try {
      const payload = await api<ChatPayload>(`/api/assistant/chat/${conversation ? `?conversation=${conversation}` : ''}`)
      if (current === generation.current) { apply(payload); setError('') }
    } catch (e) {
      if (current === generation.current) setError(e instanceof Error ? e.message : 'تعذر تحميل المحادثة.')
    } finally {
      fetching.current = false
      setLoaded(true)
    }
  }, [apply])

  // فتح فوري: آخر محادثة من الجهاز تظهر مباشرة، ويُجلب الجديد مسبقًا بعد تحميل الصفحة بقليل (أو فورًا عند الفتح).
  const userId = user?.id ?? null
  const initialLoad = useRef(false)
  const cacheShown = useRef(false)
  useEffect(() => {
    if (!allowed || !userId || initialLoad.current) return
    const requested = bubbleStart.current?.conversation ?? null
    const chosen = requested && /^[0-9a-f-]{36}$/i.test(requested) ? requested : null
    if (!chosen && !cacheShown.current) {
      cacheShown.current = true
      const cached = readCachedChat(userId)
      if (cached) { setMessages(cached.messages); setConversationId(cached.conversationId); setLoaded(true) }
    }
    const start = () => { if (initialLoad.current) return; initialLoad.current = true; void refresh(chosen) }
    if (open) { start(); return }
    const timer = window.setTimeout(start, 1500)
    return () => window.clearTimeout(timer)
  }, [allowed, userId, open, refresh])

  // كل فتح لاحق للنافذة: تحديث صامت للمحادثة المعروضة (قد تكون تغيّرت من جهاز آخر).
  useEffect(() => {
    if (!open || !initialLoad.current || !conversationId || Date.now() - lastFetch.current < 5000) return
    void refresh(conversationId)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- عند الفتح فقط
  }, [open])

  // حفظ المحادثة المعروضة على الجهاز (للفتح الفوري التالي).
  useEffect(() => {
    if (!userId || !loaded) return
    if (!switching) writeCachedChat(userId, conversationId, messages)
  }, [userId, loaded, switching, conversationId, messages])

  // فقاعة الجوال: ربط التطبيق بالحساب مرة واحدة (جلسة مستقلة للتطبيق، لا كلمة سر ثانية).
  useEffect(() => {
    if (!bubble || !allowed) return
    const bridge = bubbleBridge()
    if (!bridge?.needsLink()) return
    api<{ email: string; tokenHash: string }>('/api/assistant/device-link/', { method: 'POST' })
      .then(({ email, tokenHash }) => bridge.link(email, tokenHash))
      .catch(e => setError(e instanceof Error ? e.message : 'تعذر ربط الجوال.'))
  }, [bubble, allowed])

  // «المهم هلق»: مرة عند كل فتح لمحادثة فارغة.
  const emptyChat = loaded && !switching && messages.length === 0
  useEffect(() => {
    if (!open || !emptyChat) return
    let cancelled = false
    setBriefing(null)
    api<{ items: AssistantBriefingItem[] }>('/api/assistant/briefing/')
      .then(payload => { if (!cancelled) setBriefing(payload.items) })
      .catch(() => { if (!cancelled) setBriefing([]) })
    return () => { cancelled = true }
  }, [open, emptyChat])

  // «جرّب تسأل» حسب ما هو مفتوح: طلب/تعديل ⇒ من حالته الحقيقية (الخادم)؛ غير ذلك ⇒ حسب الصفحة (فورًا).
  const [contextSuggestions, setContextSuggestions] = useState<ContextSuggestions | null>(null)
  const [suggestionsLoading, setSuggestionsLoading] = useState(false)
  useEffect(() => {
    if (!open || !emptyChat || (!contextOrder && !contextAlteration)) { setContextSuggestions(null); setSuggestionsLoading(false); return }
    let cancelled = false
    setSuggestionsLoading(true)
    const query = new URLSearchParams()
    if (contextOrder) query.set('order', contextOrder)
    if (contextAlteration) query.set('alteration', contextAlteration)
    if (pathname) query.set('path', pathname)
    api<ContextSuggestions>(`/api/assistant/suggestions/?${query}`)
      .then(payload => { if (!cancelled) setContextSuggestions(payload.suggestions?.length ? payload : null) })
      .catch(() => { if (!cancelled) setContextSuggestions(null) })
      .finally(() => { if (!cancelled) setSuggestionsLoading(false) })
    return () => { cancelled = true }
  }, [open, emptyChat, contextOrder, contextAlteration, pathname])
  const suggestions = contextSuggestions?.suggestions ?? pageSuggestions(pathname)
  const suggestionsFocus = contextSuggestions?.focus ?? null

  const openOrder = async (link: AssistantOrderLink) => {
    if (orderLoading) return
    setOrderLoading(link.number)
    setError('')
    try {
      if (!workers.length) void loadWorkers()
      const { data, error: loadError } = await orderService.getById(link.id)
      if (!data) throw new Error(loadError ?? 'تعذر فتح الطلب.')
      setOpenedOrder(data)
      setOpen(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر فتح الطلب.')
    } finally {
      setOrderLoading(null)
    }
  }

  // «افتحلي…»: كل رد مساعد يُرى مرة؛ الفتح التلقائي فقط لأول رد بعد «إرسال» من هنا (screenArmed).
  const seenReplies = useRef<Set<string>>(new Set())
  const screenArmed = useRef(false)
  const runScreen = (command: AssistantScreenCommand) => {
    setError('')
    if (command.kind === 'order') { void openOrder({ number: command.number, id: command.id }); return }
    setOpen(false)
    router.push(command.href)
  }
  const runScreenRef = useRef(runScreen)
  runScreenRef.current = runScreen
  // «افتح طلبها» من الفقاعة عند رنين الزبونة: مرة واحدة عند فتح الصفحة.
  useEffect(() => {
    const id = bubbleStart.current?.order
    if (!bubble || !allowed || !id || !/^[0-9a-f-]{36}$/i.test(id)) return
    bubbleStart.current = { ...bubbleStart.current!, order: null }
    runScreenRef.current({ kind: 'order', id, number: '…' })
  }, [bubble, allowed])
  useEffect(() => {
    let fresh: AssistantMessageView | null = null
    for (const message of messages) {
      if (message.role !== 'assistant' || seenReplies.current.has(message.id)) continue
      seenReplies.current.add(message.id)
      fresh = message
    }
    if (!fresh || !screenArmed.current) return
    screenArmed.current = false
    if (fresh.screen) runScreenRef.current(fresh.screen)
  }, [messages])

  const last = messages[messages.length - 1]
  const waiting = !!last && last.role === 'user' && (last.status === 'pending' || last.status === 'processing')
  useEffect(() => {
    if (!open || !waiting) return
    const timer = window.setInterval(() => { void refresh(conversationId) }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [open, waiting, conversationId, refresh])

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, waiting, open])

  // على الكمبيوتر يُجهّز المؤشر في خانة الكتابة؛ على الجوال لا يُفتح الكيبورد إلا بلمسة الخانة.
  const focusInput = useCallback(() => { if (!touchScreen()) inputRef.current?.focus() }, [])
  useEffect(() => {
    if (open) focusInput()
  }, [open, focusInput])

  // الجوال: النافذة في المساحة الظاهرة فوق الكيبورد، والصفحة خلفها لا تتحرك.
  const area = useVisibleArea(open)
  const keyboard = !!area?.keyboard
  useEffect(() => {
    if (!open || !window.matchMedia('(max-width: 639px)').matches) return
    const root = document.documentElement
    const before = [root.style.overflow, document.body.style.overflow]
    root.style.overflow = 'hidden'
    document.body.style.overflow = 'hidden'
    return () => { root.style.overflow = before[0]; document.body.style.overflow = before[1] }
  }, [open])
  // فتح الكيبورد يقصّر قائمة الرسائل: آخر رسالة تبقى ظاهرة فوق خانة الكتابة.
  useEffect(() => {
    if (keyboard && messages.length) listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- عند فتح الكيبورد فقط
  }, [keyboard])

  // خانة الكتابة تكبر مع النص (حتى حدّ max-h) وترجع صغيرة بعد الإرسال.
  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.style.height = 'auto'
    input.style.height = `${input.scrollHeight}px`
    // أثناء الكتابة بالصوت تبقى آخر كلمة ظاهرة.
    input.scrollTop = input.scrollHeight
  }, [draft, voice])

  // Esc يغلق النافذة.
  useEffect(() => {
    if (!open) return
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const transcribe = useCallback(async (blob: Blob) => {
    const controller = new AbortController()
    transcription.current = controller
    const timeout = window.setTimeout(() => controller.abort(), TRANSCRIBE_TIMEOUT_MS)
    setVoice('transcribing')
    try {
      // webm الخام من MediaRecorder يجعل Soniox يتوقف؛ نحوّله إلى WAV، وإن تعذّر نرسل الأصل.
      let upload = blob
      let filename = /mp4|m4a|aac/.test(blob.type) ? 'recording.mp4' : /ogg/.test(blob.type) ? 'recording.ogg' : 'recording.webm'
      try { upload = await recordingBlobToWav(blob); filename = 'recording.wav' } catch { /* الأصل */ }
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('انتهت الجلسة؛ سجل الدخول من جديد.')
      const form = new FormData()
      form.append('audio', upload, filename)
      form.append('purpose', 'assistant')
      const response = await fetch('/api/soniox-async-transcribe/', {
        method: 'POST', headers: { Authorization: `Bearer ${session.access_token}` }, body: form, signal: controller.signal,
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error('تعذر تحويل الصوت إلى نص. أعد المحاولة أو اكتب سؤالك.')
      const text = typeof body.text === 'string' ? body.text.replace(/<end>/gi, ' ').replace(/\s+/g, ' ').trim() : ''
      if (!text) throw new Error('لم يُسمع كلام في التسجيل.')
      setDraft(previous => `${previous.trim()} ${text}`.trim().slice(0, ASSISTANT_MAX_MESSAGE_LENGTH))
      focusInput()
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'تعذر تحويل الصوت إلى نص.')
      else if (transcription.current === controller) setError('أخذ تحويل الصوت وقتًا أطول من المسموح.')
    } finally {
      window.clearTimeout(timeout)
      if (transcription.current === controller) { transcription.current = null; setVoice('idle') }
    }
  }, [focusInput])

  /** يطفئ الميكروفون ويغلق كل ما فُتح لجلسة الكلام. */
  const teardown = (session: LiveVoice) => {
    session.processor?.disconnect()
    session.processor = null
    if (session.ctx) { void session.ctx.close().catch(() => {}); session.ctx = null }
    if (session.recorder?.state === 'recording') session.recorder.stop()
    session.stream.getTracks().forEach(track => track.stop())
    // لا نمسح session.queue هنا: إن ضُغط «إنهاء» قبل فتح الاتصال، هذا الصوت هو كل الكلام ويُرسل عند الفتح.
  }

  /** بعد «إنهاء»: حين يُغلق الاتصال اللحظي ويكتمل التسجيل الاحتياطي، نثبّت النص أو نلجأ للتفريغ. */
  const settle = (session: LiveVoice) => {
    if (session.keep !== true || !session.wsDone || !session.recorderDone || live.current !== session) return
    live.current = null
    const text = cleanSpeech(session.finals + session.partial)
    if (text) {
      setDraft(withSpeech(session.base, text))
      setVoice('idle')
      inputRef.current?.focus()
      return
    }
    setDraft(session.base)
    if (session.blob && session.blob.size > 0) { void transcribe(session.blob); return }
    setVoice('idle')
    setError('لم يُسمع كلام.')
  }

  const connectLive = async (session: LiveVoice) => {
    try {
      const { data: { session: auth } } = await supabase.auth.getSession()
      if (!auth) throw new Error('no session')
      const response = await fetch('/api/soniox-token/', {
        method: 'POST', headers: { Authorization: `Bearer ${auth.access_token}` }, signal: AbortSignal.timeout(15_000),
      })
      if (!response.ok) throw new Error(`token ${response.status}`)
      const { apiKey } = await response.json() as { apiKey?: string }
      if (!apiKey) throw new Error('token empty')
      // أُلغي أو انتهت مهلة الإنهاء قبل وصول المفتاح: يكفي التسجيل الاحتياطي.
      if (session.wsDone || session.keep === false || live.current !== session) return

      const ws = new WebSocket(SONIOX_WS_URL, ['soniox-api-key', apiKey])
      session.ws = ws
      const finish = () => {
        if (session.wsDone) return
        session.wsDone = true
        session.queue = []
        settle(session)
      }
      ws.onopen = () => {
        ws.send(JSON.stringify({
          model: 'stt-rt-v6',
          language_hints: ['ar'],
          audio_format: 'pcm_s16le',
          sample_rate: session.ctx?.sampleRate ?? 48_000,
          num_channels: 1,
          enable_endpoint_detection: true,
        }))
        session.queue.splice(0).forEach(chunk => ws.send(chunk))
        // ضغط «إنهاء» أثناء الاتصال: الصوت المخزَّن أُرسل للتو، فنطلب تثبيت النص.
        if (session.keep === true) ws.send('')
      }
      ws.onmessage = event => {
        try {
          const result = JSON.parse(event.data as string) as {
            tokens?: { text: string; is_final: boolean }[]; finished?: boolean; error_code?: number; error_message?: string
          }
          if (result.error_code) {
            console.warn('Soniox error, using the recording instead:', result.error_code, result.error_message)
            finish()
            ws.close()
            return
          }
          let partial = ''
          for (const token of result.tokens ?? []) {
            if (token.is_final) session.finals += token.text
            else partial += token.text
          }
          session.partial = partial
          if (session.keep !== false && live.current === session) setDraft(withSpeech(session.base, session.finals + partial))
          if (result.finished) { finish(); ws.close() }
        } catch (e) {
          console.error('Soniox parse error:', e)
        }
      }
      ws.onerror = () => finish()
      ws.onclose = () => finish()
    } catch (e) {
      console.warn('Live dictation unavailable, using the recording instead:', e)
      session.wsDone = true
      session.queue = []
      settle(session)
    }
  }

  const startRecording = async () => {
    if (voice !== 'idle') return
    setError('')
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('المتصفح لا يدعم التسجيل الصوتي.')
      return
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    } catch {
      setError('لم يُسمح باستعمال الميكروفون. فعّله من إعدادات المتصفح.')
      return
    }

    const session: LiveVoice = {
      stream, ctx: null, processor: null, ws: null, queue: [], recorder: null, chunks: [], blob: null,
      base: draft.trim(), finals: '', partial: '', wsDone: false, recorderDone: false, keep: null,
    }
    live.current = session
    setSeconds(0)
    setVoice('live')

    // التسجيل الاحتياطي: لا يُستعمل إلا إن لم يخرج نص لحظي.
    if (typeof MediaRecorder !== 'undefined') {
      try {
        const mimeType = pickSupportedMimeType()
        const media = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
        session.recorder = media
        media.ondataavailable = event => { if (event.data.size > 0) session.chunks.push(event.data) }
        media.onstop = () => {
          session.blob = new Blob(session.chunks, { type: media.mimeType || 'audio/webm' })
          session.chunks = []
          session.recorderDone = true
          settle(session)
        }
        media.start()
      } catch {
        session.recorder = null
        session.recorderDone = true
      }
    } else {
      session.recorderDone = true
    }

    // تطبيق الأندرويد (Capacitor) لا يستعمل البث اللحظي في باقي النظام أيضًا؛ يكفيه التسجيل.
    const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if ((window as unknown as { Capacitor?: unknown }).Capacitor || !AudioContextClass) {
      session.wsDone = true
      return
    }

    // نلتقط الصوت فورًا ونخزّنه حتى يفتح الاتصال، فلا تضيع أول كلمة.
    try {
      const ctx = new AudioContextClass()
      session.ctx = ctx
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
      const source = ctx.createMediaStreamSource(stream)
      const processor = ctx.createScriptProcessor(1024, 1, 1)
      session.processor = processor
      source.connect(processor)
      processor.connect(ctx.destination)
      processor.onaudioprocess = event => {
        if (session.keep !== null || session.wsDone) return
        const float32 = event.inputBuffer.getChannelData(0)
        const int16 = new Int16Array(float32.length)
        for (let i = 0; i < float32.length; i++) {
          const s = Math.max(-1, Math.min(1, float32[i]))
          int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff
        }
        if (session.ws?.readyState === WebSocket.OPEN) session.ws.send(int16.buffer)
        else session.queue.push(int16.buffer)
      }
    } catch (e) {
      console.warn('Audio capture for live dictation failed:', e)
      session.wsDone = true
      return
    }
    void connectLive(session)
  }

  const stopRecording = (keep: boolean) => {
    const session = live.current
    if (!session || session.keep !== null) return
    session.keep = keep
    teardown(session)
    if (!session.recorder) session.recorderDone = true

    if (!keep) {
      session.queue = []
      session.wsDone = true
      session.ws?.close()
      live.current = null
      setDraft(session.base)
      setVoice('idle')
      return
    }

    setVoice('finishing')
    const ws = session.ws
    if (ws?.readyState === WebSocket.OPEN && !session.wsDone) ws.send('')
    window.setTimeout(() => {
      if (session.wsDone) return
      session.wsDone = true
      session.ws?.close()
      settle(session)
    }, LIVE_FINISH_TIMEOUT_MS)
    settle(session)
  }

  // عدّاد الكلام، وإنهاء تلقائي عند الحد الأقصى.
  useEffect(() => {
    if (voice !== 'live') return
    const timer = window.setInterval(() => setSeconds(value => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [voice])
  useEffect(() => {
    if (voice === 'live' && seconds >= MAX_RECORDING_SECONDS) stopRecording(true)
  }, [voice, seconds])

  // إغلاق النافذة أثناء الكلام: يُلغى ويُطفأ الميكروفون.
  useEffect(() => {
    if (open) return
    stopRecording(false)
    if (transcription.current) { transcription.current.abort(); transcription.current = null; setVoice('idle') }
  }, [open])
  useEffect(() => () => {
    const session = live.current
    if (session) {
      session.keep = false
      session.wsDone = true
      teardown(session)
      session.ws?.close()
      live.current = null
    }
    transcription.current?.abort()
  }, [])

  const send = async (text: string) => {
    const content = text.trim()
    if (!content || sending || waiting) return
    setSending(true)
    setError('')
    try {
      const context = { path: pathname ?? undefined, orderNumber: contextOrder ?? undefined, alterationNumber: contextAlteration ?? undefined }
      const payload = await api<ChatPayload>('/api/assistant/chat/', { method: 'POST', body: { text: content, conversationId, context } })
      // قراءة سابقة ما زالت في الطريق لا تكتب فوق المحادثة بعد هذه الرسالة.
      generation.current++
      // ردود موجودة مسبقًا لا تُفتح؛ أول رد جديد بعد هذه الرسالة فقط.
      for (const message of payload.messages) if (message.role === 'assistant') seenReplies.current.add(message.id)
      screenArmed.current = true
      apply(payload)
      setDraft('')
      // الجوال: يُغلق الكيبورد بعد الإرسال فيظهر الرد بكامل المساحة.
      if (touchScreen()) inputRef.current?.blur()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر إرسال الرسالة.')
    } finally {
      setSending(false)
    }
  }

  const [stopping, setStopping] = useState(false)
  const stopReply = async () => {
    if (!conversationId || stopping) return
    setStopping(true)
    setError('')
    screenArmed.current = false
    try {
      apply(await api<ChatPayload>(`/api/assistant/chat/?conversation=${conversationId}`, { method: 'DELETE' }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر إيقاف الرد.')
    } finally {
      setStopping(false)
    }
  }

  /** يفرّغ النافذة لمحادثة جديدة (أول رسالة تنشئها). */
  const clearConversation = () => {
    generation.current++
    screenArmed.current = false
    setSwitching(false)
    setMessages([])
    setConversationId(null)
    setError('')
  }
  const startNew = () => {
    clearConversation()
    setView('chat')
    setDraft('')
    focusInput()
  }

  // فتح محادثة من «المحادثات»: تُكمَل من حيث توقفت (الجسر يقرأ رسائلها السابقة). ردودها القديمة لا تفتح شاشات.
  const openConversation = async (id: string) => {
    setView('chat')
    if (id === conversationId) return
    generation.current++
    screenArmed.current = false
    setSwitching(true)
    setMessages([])
    setConversationId(id)
    setError('')
    await refresh(id, true)
    setSwitching(false)
    focusInput()
  }

  const openLabel = contextAlteration ? `التعديل ${contextAlteration}` : contextOrder ? `الطلب ${contextOrder}` : ''
  const suggestionBlock = suggestionsLoading ? (
    <p className="mt-5 flex items-center gap-2 self-start text-xs text-[#527367]"><Loader2 size={14} className="animate-spin text-[#2f7a55]" />عم جهّز أسئلة عن {openLabel}…</p>
  ) : (
    <div className="mt-5 w-full text-right">
      {suggestionsFocus ? (
        <div className="flex items-baseline gap-2">
          <p className="shrink-0 text-xs font-semibold text-[#8a9a8f]">عن {suggestionsFocus.kind === 'order' ? 'الطلب' : 'التعديل'} {suggestionsFocus.number}:</p>
          {suggestionsFocus.subtitle && <p className="min-w-0 truncate text-[11px] text-[#9aa79e]">{suggestionsFocus.subtitle}</p>}
        </div>
      ) : (
        <p className="text-xs font-semibold text-[#8a9a8f]">جرّب تسأل:</p>
      )}
      <div className="mt-2 grid w-full grid-cols-1 gap-2 min-[380px]:grid-cols-2">
        {suggestions.map(({ text, ask, icon, tone }) => {
          const Icon = SUGGESTION_ICONS[icon] ?? Sparkles
          const alert = tone === 'alert'
          return (
            <button
              key={text} type="button" onClick={() => void send(ask)} disabled={sending} title={ask}
              className={`group flex items-start gap-2.5 rounded-2xl border p-3 text-right text-[13px] leading-6 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 disabled:opacity-50 ${alert ? 'border-[#f0d3b4] bg-[#fff8f0] hover:border-[#e6b98a]' : 'border-[#dde3d8] bg-white hover:border-[#b9c8bd]'}`}
            >
              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition ${alert ? 'bg-[#fde9d4] text-[#b8641b]' : 'bg-[#edf3ee] text-[#2f7a55] group-hover:bg-[#183d32] group-hover:text-[#f1dcb2]'}`}>
                <Icon size={15} aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">{text}</span>
            </button>
          )
        })}
      </div>
    </div>
  )

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (voice === 'idle') void send(draft)
    }
  }

  const updateAction = (messageId: string, next: AssistantActionView) =>
    setMessages(list => list.map(message => message.id === messageId
      ? { ...message, actions: message.actions.map(action => (action.id === next.id ? next : action)) }
      : message))

  if (!allowed) return null

  const firstName = user?.full_name?.trim().split(/\s+/)[0] ?? ''
  const pending = waiting ? last : null
  const pendingActions = messages.reduce((count, message) => count + message.actions.filter(action => action.status === 'proposed').length, 0)
  // الجوال: ورقة من الأسفل بارتفاع 90% من المساحة الظاهرة، ومع الكيبورد (أو في الفقاعة) تملأ ما فوقه كله.
  const fullSheet = bubble || keyboard
  let panelStyle: CSSProperties | undefined
  if (area) {
    const height = fullSheet ? area.height : Math.round(area.height * 0.9)
    panelStyle = { top: area.top + area.height - height, bottom: 'auto', height }
  }
  const panelPlace = bubble
    ? 'inset-0'
    : `inset-x-0 bottom-0 h-[88dvh] sm:inset-x-auto sm:bottom-5 sm:left-5 sm:h-[min(680px,calc(100dvh-2.5rem))] sm:w-[420px] sm:rounded-3xl sm:border ${fullSheet ? '' : 'rounded-t-3xl border-x border-t'}`

  return (
    <div dir="rtl" className="print:hidden">
      <style>{ANIMATIONS}</style>

      {openedOrder && (
        <OrderModal
          order={openedOrder} workers={workers} isOpen layout="modern"
          onClose={() => { setOpenedOrder(null); setOpen(true) }}
          onOrderUpdated={updated => setOpenedOrder(updated)}
        />
      )}

      {!open && !openedOrder && (
        <button
          type="button" onClick={() => setOpen(true)} aria-label="افتح المساعد" title="مساعد ياسمين الشام"
          className="group fixed bottom-5 left-5 z-[60] flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-[#2a5c4c] via-[#183d32] to-[#0f2a22] text-[#f1dcb2] shadow-xl shadow-[#183d32]/35 ring-1 ring-white/20 transition duration-200 hover:scale-105 hover:shadow-2xl active:scale-95 focus:outline-none focus-visible:ring-4 focus-visible:ring-[#2f7a55]/40"
        >
          <span className="ya-ring pointer-events-none absolute inset-0 rounded-full bg-[#2f7a55]" aria-hidden="true" />
          <Sparkles size={24} aria-hidden="true" className="relative transition-transform duration-300 group-hover:rotate-12" />
          {pendingActions > 0 && (
            <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#c8963e] px-1 text-[11px] font-bold text-white ring-2 ring-white">{pendingActions}</span>
          )}
        </button>
      )}

      {open && (
        <>
          {/* خلفية معتمة على الجوال فقط، تُغلق بالضغط */}
          {!bubble && <div className="fixed inset-0 z-[59] bg-black/30 backdrop-blur-[2px] sm:hidden" onClick={() => setOpen(false)} aria-hidden="true" />}
          <section
            role="dialog" aria-label="مساعد ياسمين الشام" style={panelStyle}
            className={`ya-panel fixed z-[60] flex flex-col ${panelPlace} overflow-hidden border-[#cbd4c7]/70 bg-[#f6f7f2] text-[#183d32] shadow-[0_24px_60px_-12px_rgba(15,42,34,.45)]`}
          >
            {/* مع الكيبورد يصغر الرأس لسطر واحد فتبقى المحادثة ظاهرة */}
            <header className={`relative shrink-0 overflow-hidden bg-gradient-to-l from-[#0f2a22] via-[#183d32] to-[#245345] px-4 text-white ${keyboard ? 'py-2' : 'pb-3.5 pt-3'}`}>
              {/* زخرفة خفيفة */}
              <span className="pointer-events-none absolute -left-10 -top-12 h-32 w-32 rounded-full bg-[#e9d3a6]/10 blur-2xl" aria-hidden="true" />
              <span className="pointer-events-none absolute -bottom-16 right-10 h-32 w-32 rounded-full bg-[#2f7a55]/30 blur-2xl" aria-hidden="true" />
              {!fullSheet && <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-white/30 sm:hidden" aria-hidden="true" />}
              <div className="relative flex items-center gap-3">
                <span className={`h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white/10 text-[#f1dcb2] ring-1 ring-white/15 ${keyboard ? 'hidden' : 'flex'}`}>
                  <Sparkles size={20} aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="flex items-center gap-2 truncate text-base font-bold leading-6">
                    {keyboard && <span className={`h-2 w-2 shrink-0 rounded-full ${online ? 'bg-emerald-400' : 'bg-amber-400'}`} aria-hidden="true" />}
                    مساعد ياسمين الشام
                  </h2>
                  <p className={`mt-0.5 items-center gap-1.5 rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-white/85 ${keyboard ? 'hidden' : 'inline-flex'}`}>
                    <span className="relative flex h-2 w-2" aria-hidden="true">
                      {online && <span className="absolute inset-0 animate-ping rounded-full bg-emerald-400/70" />}
                      <span className={`relative h-2 w-2 rounded-full ${online ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                    </span>
                    {online ? 'متصل وجاهز' : 'كمبيوتر المساعد غير متصل'}
                  </p>
                </div>
                <button
                  type="button" onClick={() => setView(current => (current === 'history' ? 'chat' : 'history'))}
                  title="المحادثات" aria-label="المحادثات" aria-pressed={view === 'history'}
                  className={`flex h-9 w-9 items-center justify-center rounded-xl ring-1 ring-white/10 transition hover:bg-white/20 ${view === 'history' ? 'bg-white/25' : 'bg-white/10'}`}
                ><History size={16} /></button>
                <button
                  type="button" onClick={() => setView(current => (current === 'notes' ? 'chat' : 'notes'))}
                  title="ملاحظاتي للمساعد" aria-label="ملاحظاتي للمساعد" aria-pressed={view === 'notes'}
                  className={`flex h-9 w-9 items-center justify-center rounded-xl ring-1 ring-white/10 transition hover:bg-white/20 ${view === 'notes' ? 'bg-white/25' : 'bg-white/10'}`}
                ><NotebookPen size={16} /></button>
                <button type="button" onClick={startNew} title="محادثة جديدة" aria-label="محادثة جديدة" className="flex h-9 items-center gap-1 rounded-xl bg-white/10 px-2.5 text-xs font-semibold ring-1 ring-white/10 transition hover:bg-white/20">
                  <Plus size={16} /><span className="hidden sm:inline">جديدة</span>
                </button>
                <button type="button" onClick={closePanel} title="إغلاق" aria-label="إغلاق" className="flex h-9 w-9 items-center justify-center rounded-xl transition hover:bg-white/15"><X size={18} /></button>
              </div>
            </header>

            {view === 'notes' ? <NotesPanel /> : view === 'history' ? (
              <HistoryPanel currentId={conversationId} onOpen={id => void openConversation(id)} onNew={startNew} onCurrentHidden={clearConversation} />
            ) : (<>
            <div ref={listRef} className="flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-5 [scrollbar-width:thin]">
              {!loaded || switching ? (
                <div className="flex flex-col items-center gap-3 py-16 text-sm text-[#527367]">
                  <Loader2 className="animate-spin text-[#2f7a55]" size={26} />
                  يحمّل المحادثة…
                </div>
              ) : messages.length === 0 ? (
                <div className="ya-msg flex flex-col items-center pt-2 text-center">
                  <AssistantAvatar size="lg" />
                  <p className="mt-4 text-lg font-bold">{firstName ? `أهلًا ${firstName} 👋` : 'أهلًا 👋'}</p>
                  <p className="mt-1.5 max-w-[320px] text-sm leading-7 text-[#527367]">
                    اسألني عن الطلبات والمبيعات والعمال والعميلات، أو اطلب تغييرًا على طلب (إسناد خياط، تغيير موعد، ملاحظة) أو رسالة واتساب لعميلة، وبعرضه عليك قبل التنفيذ.
                  </p>
                  {(contextOrder || contextAlteration) && suggestionBlock}
                  {briefing === null ? (
                    <p className="mt-5 flex items-center gap-2 self-start text-xs text-[#527367]"><Loader2 size={14} className="animate-spin text-[#2f7a55]" />عم شوف شو المهم هلق…</p>
                  ) : briefing.length > 0 ? (
                    <div className="mt-5 w-full text-right">
                      <p className="text-xs font-semibold text-[#8a9a8f]">المهم هلق:</p>
                      <div className="mt-2 space-y-2">
                        {briefing.map(item => (
                          <button
                            key={item.text} type="button" onClick={() => void send(item.ask)} disabled={sending}
                            className={`flex w-full items-start gap-2.5 rounded-2xl border p-3 text-right text-[13px] leading-6 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 disabled:opacity-50 ${item.tone === 'alert' ? 'border-[#f0d3b4] bg-[#fff8f0] hover:border-[#e6b98a]' : 'border-[#dde3d8] bg-white hover:border-[#b9c8bd]'}`}
                          >
                            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${item.tone === 'alert' ? 'bg-[#fde9d4] text-[#b8641b]' : 'bg-[#edf3ee] text-[#2f7a55]'}`}>
                              {item.tone === 'alert' ? <AlertTriangle size={15} aria-hidden="true" /> : <Info size={15} aria-hidden="true" />}
                            </span>
                            <span className="min-w-0 flex-1">{item.text}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {!(contextOrder || contextAlteration) && suggestionBlock}
                </div>
              ) : (
                messages.map(message => {
                  const mine = message.role === 'user'
                  return (
                    <div key={message.id} className={`ya-msg flex items-end gap-2 ${mine ? 'justify-start' : 'flex-row-reverse justify-start'}`}>
                      {!mine && <AssistantAvatar />}
                      <div className={mine ? 'flex max-w-[85%] flex-col items-start' : 'flex min-w-0 max-w-[92%] flex-1 flex-col items-end'}>
                        <div
                          className={`whitespace-pre-wrap break-words px-3.5 py-2.5 text-sm leading-7 ${mine
                            ? 'rounded-2xl rounded-br-md bg-gradient-to-br from-[#245345] to-[#183d32] text-white shadow-md shadow-[#183d32]/15'
                            : 'w-full rounded-2xl rounded-bl-md border border-[#e1e6dc] bg-white text-[#1d3a30] shadow-sm'}`}
                        >
                          <MessageText content={message.content} links={mine ? undefined : message.orderLinks} onOpenOrder={mine ? undefined : link => void openOrder(link)} />
                        </div>
                        {mine && message.callTranscript !== undefined && <CallTranscript text={message.callTranscript} />}
                        {!mine && message.screen && (
                          <button
                            type="button" onClick={() => runScreen(message.screen as AssistantScreenCommand)} disabled={orderLoading !== null}
                            className="mt-1.5 inline-flex max-w-full items-center gap-1.5 self-end rounded-xl border border-[#cfe0d4] bg-white px-3 py-1.5 text-xs font-semibold text-[#2f7a55] shadow-sm transition hover:bg-[#183d32] hover:text-[#f1dcb2] active:scale-[.98] disabled:opacity-50"
                          >
                            <ExternalLink size={13} className="shrink-0" aria-hidden="true" />
                            <span className="truncate">افتح {screenLabel(message.screen)}</span>
                          </button>
                        )}
                        {!mine && message.staffMessages?.map((sent, index) => (
                          <a
                            key={`${index}-${sent.to}`}
                            href={sent.threadId ? `/dashboard/messages/?t=${sent.threadId}` : '/dashboard/messages/'}
                            className={`mt-1.5 flex w-full items-start gap-1.5 rounded-xl px-3 py-2 text-xs leading-5 ${sent.failed ? 'bg-[#fdecea] text-[#b3261e]' : 'bg-[#f3eefb] text-[#5b3f8c] hover:bg-[#ebe3f7]'}`}
                          >
                            <Send size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                            <span className="min-w-0 flex-1">
                              <b>{sent.failed ? 'ما انبعتت' : sent.important ? 'تنويه انبعت' : 'انبعتت'} لـ {sent.to}:</b> {sent.text}
                            </span>
                          </a>
                        ))}
                        {!mine && message.lessons?.map(lesson => (
                          <p key={lesson} className="mt-1.5 flex w-full items-start gap-1.5 rounded-xl bg-[#eef5ef] px-3 py-2 text-xs leading-5 text-[#2f5b48]">
                            <NotebookPen size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                            <span className="min-w-0 flex-1">تعلّمت: {lesson}</span>
                          </p>
                        ))}
                        {message.actions.length > 0 && (
                          <div className="w-full">
                            {message.actions.map(action => <ActionCard key={action.id} action={action} onDecided={next => updateAction(message.id, next)} />)}
                          </div>
                        )}
                        {message.status === 'failed' ? (
                          <p className="mt-1 flex items-center gap-1 px-1 text-xs text-[#b3261e]"><AlertCircle size={13} />{message.error ?? 'تعذر الرد.'}</p>
                        ) : (
                          <span className="mt-1 px-1 text-[10px] text-[#97a59b]">{timeOf(message.created_at)}</span>
                        )}
                      </div>
                    </div>
                  )
                })
              )}
              {waiting && (
                <div className="ya-msg flex flex-row-reverse items-end justify-start gap-2" role="status">
                  <AssistantAvatar />
                  <div className={`rounded-2xl rounded-bl-md border border-[#e1e6dc] bg-white px-3.5 py-2.5 shadow-sm ${pending?.partial ? 'min-w-0 max-w-[92%] flex-1' : ''}`}>
                    {/* نص الرد وهو يُكتب (يتحدث كل ثانية ونص تقريبًا) */}
                    {online && pending?.partial && (
                      <div className="mb-2 whitespace-pre-wrap break-words text-sm leading-7 text-[#1d3a30]"><MessageText content={pending.partial} /></div>
                    )}
                    {online ? (
                      <div className="flex items-center gap-2.5 text-xs text-[#527367]">
                        <span className="flex gap-1" aria-hidden="true">
                          {[0, 1, 2].map(i => <span key={i} className="ya-dot h-1.5 w-1.5 rounded-full bg-[#2f7a55]" style={{ animationDelay: `${i * 0.16}s` }} />)}
                        </span>
                        <span className="flex-1">{pending?.partial ? 'يكتب…' : pending?.progress ?? (pending?.status === 'processing' ? 'المساعد يفكّر…' : 'وصلت رسالتك للمساعد…')}</span>
                        <button
                          type="button" onClick={() => void stopReply()} disabled={stopping}
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-red-200 px-2 py-1 font-semibold text-red-700 transition hover:bg-red-50 disabled:opacity-50"
                        >
                          {stopping ? <Loader2 size={12} className="animate-spin" /> : <Square size={10} fill="currentColor" />}إيقاف
                        </button>
                      </div>
                    ) : (
                      <p className="flex items-center gap-2 text-xs text-[#8a6a35]">
                        <CalendarClock size={14} />رسالتك محفوظة؛ يرد المساعد عند تشغيل كمبيوتره.
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>

            {orderLoading && (
              <p role="status" className="mx-3 mb-2 flex items-center gap-2 rounded-xl border border-[#dde3d8] bg-white px-3 py-2 text-xs text-[#527367]">
                <Loader2 size={14} className="animate-spin text-[#2f7a55]" />عم افتح الطلب {orderLoading}…
              </p>
            )}

            {error && (
              <p role="alert" className="mx-3 mb-2 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs leading-5 text-red-800">
                <AlertCircle size={15} className="mt-0.5 shrink-0" />
                <span className="flex-1">{error}</span>
                <button type="button" onClick={() => setError('')} aria-label="إخفاء الخطأ" className="rounded p-0.5 hover:bg-red-100"><X size={13} /></button>
              </p>
            )}

            <form
              onSubmit={event => { event.preventDefault(); void send(draft) }}
              className={`shrink-0 border-t border-[#e1e6dc] bg-white/90 px-3 backdrop-blur ${keyboard ? 'py-2' : 'pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]'}`}
            >
              {(voice === 'live' || voice === 'finishing') && (
                <div className="mb-2 flex items-center gap-2.5 px-1 text-xs font-semibold text-red-800" role="status">
                  {voice === 'live' ? (
                    <>
                      <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-600" aria-hidden="true" />
                      <span className="flex h-4 items-center gap-[3px]" aria-hidden="true">
                        {[0, 1, 2, 3, 4].map(i => <span key={i} className="ya-wave h-full w-[3px] rounded-full bg-red-400" style={{ animationDelay: `${i * 0.12}s` }} />)}
                      </span>
                      <span className="flex-1">تكلّم… والكلام ينكتب مباشرة <span className="tabular-nums" dir="ltr">{clock(seconds)}</span></span>
                      <button type="button" onClick={() => stopRecording(false)} aria-label="إلغاء الكلام" title="إلغاء" className="rounded-lg p-1.5 transition hover:bg-red-100"><Trash2 size={16} /></button>
                    </>
                  ) : (
                    <><Loader2 size={14} className="animate-spin" /><span className="flex-1">يثبّت آخر الكلمات…</span></>
                  )}
                </div>
              )}
              <div className={`flex items-end gap-2 rounded-2xl border bg-[#f8f9f5] p-1.5 transition ${voice === 'live' || voice === 'finishing' ? 'border-red-200 bg-red-50' : 'border-[#d6dccf] focus-within:border-[#2f7a55] focus-within:bg-white focus-within:shadow-[0_0_0_4px_rgba(47,122,85,.12)]'}`}>
                {voice === 'transcribing' ? (
                  <div className="flex min-h-[40px] flex-1 items-center gap-2 px-2 text-sm text-[#527367]" role="status">
                    <Loader2 size={16} className="animate-spin text-[#2f7a55]" />يحوّل الصوت إلى نص…
                  </div>
                ) : (
                  <textarea
                    ref={inputRef} value={draft} rows={1} maxLength={ASSISTANT_MAX_MESSAGE_LENGTH}
                    onChange={event => setDraft(event.target.value)} onKeyDown={onKeyDown}
                    readOnly={voice !== 'idle'} enterKeyHint="send"
                    placeholder={voice === 'idle' ? 'اكتب سؤالك أو طلبك…' : 'تكلّم… الكلام يظهر هنا'} aria-label="رسالتك للمساعد"
                    className="max-h-32 min-h-[40px] flex-1 resize-none bg-transparent px-2 py-2 text-base leading-6 placeholder:text-[#9aa79e] focus:outline-none"
                  />
                )}
                {voice === 'live' || voice === 'finishing' ? (
                  <button type="button" onClick={() => stopRecording(true)} disabled={voice === 'finishing'} aria-label="إنهاء الكلام" title="إنهاء" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-600 text-white shadow-sm transition hover:bg-red-700 active:scale-95 disabled:opacity-60">
                    {voice === 'finishing' ? <Loader2 size={18} className="animate-spin" /> : <Square size={15} fill="currentColor" />}
                  </button>
                ) : waiting && voice === 'idle' ? (
                  <button type="button" onClick={() => void stopReply()} disabled={stopping} aria-label="إيقاف الرد" title="إيقاف" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border-2 border-red-600 bg-white text-red-600 shadow-sm transition hover:bg-red-600 hover:text-white active:scale-95 disabled:opacity-50">
                    {stopping ? <Loader2 size={18} className="animate-spin" /> : <Square size={14} fill="currentColor" />}
                  </button>
                ) : draft.trim() || voice === 'transcribing' ? (
                  <button type="submit" disabled={!draft.trim() || sending || waiting || voice !== 'idle'} aria-label="إرسال" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#245345] to-[#183d32] text-white shadow-sm transition hover:brightness-110 active:scale-95 disabled:opacity-40">
                    {sending ? <Loader2 size={18} className="animate-spin" /> : <Send size={17} className="-scale-x-100" />}
                  </button>
                ) : (
                  <button type="button" onClick={() => void startRecording()} aria-label="كتابة بالصوت" title="كتابة بالصوت" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#edf3ee] text-[#183d32] transition hover:bg-[#183d32] hover:text-[#f1dcb2] active:scale-95">
                    <Mic size={19} />
                  </button>
                )}
              </div>
              <p className="mt-1.5 hidden text-center text-[10px] text-[#9aa79e] sm:block">Enter للإرسال · Shift+Enter لسطر جديد · Esc للإغلاق</p>
            </form>
            </>)}
          </section>
        </>
      )}
    </div>
  )
}
