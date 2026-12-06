'use client'

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, Loader2, Mic, Plus, Send, Sparkles, Square, Trash2, X } from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { supabase } from '@/lib/supabase'
import { pickSupportedMimeType, recordingBlobToWav } from '@/lib/audio-utils'
import {
  ASSISTANT_MAX_MESSAGE_LENGTH,
  canUseAssistant,
  type AssistantActionView,
  type AssistantMessageView,
} from '@/lib/assistant/chat'

/**
 * الزر العائم لمساعد ياسمين الشام — يظهر في كل صفحات لوحة التحكم للمدير الأكبر فقط (canUseAssistant).
 * الرسائل عبر /api/assistant/chat/، والرد يكتبه Opus على كمبيوتر المالك (الجسر)، لذلك نعيد القراءة حتى يصل.
 * اقتراحات المساعد تظهر بطاقات بزرّي «تنفيذ» و«إلغاء»؛ لا يتغير شيء في النظام قبل الضغط.
 * زر الميكروفون يسجّل صوتًا ويحوّله إلى نص عبر Soniox (/api/soniox-async-transcribe/) ويضعه في خانة الكتابة
 * للمراجعة قبل الإرسال؛ التسجيل نفسه لا يُحفظ.
 */

interface ChatPayload {
  conversationId: string | null
  messages: AssistantMessageView[]
  assistantOnline: boolean
  error?: string
}

const POLL_MS = 2500
/** أقصى مدة للتسجيل الواحد؛ يتوقف بعدها ويُحوَّل ما سُجّل. */
const MAX_RECORDING_SECONDS = 120
const TRANSCRIBE_TIMEOUT_MS = 150_000

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
const SUGGESTIONS = ['شو أهم شي اليوم؟', 'كم مبيعات الأقمشة هذا الشهر؟', 'مين الخياط اللي عليه أكثر طلبات متأخرة؟', 'شو الطلبات اللي موعدها هذا الأسبوع وبلا خياط؟']

async function api<T>(path: string, init?: { method: 'POST'; body: unknown }): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('انتهت الجلسة؛ سجل الدخول من جديد.')
  const response = await fetch(path, {
    method: init?.method ?? 'GET',
    headers: { Authorization: `Bearer ${session.access_token}`, ...(init ? { 'Content-Type': 'application/json' } : {}) },
    body: init ? JSON.stringify(init.body) : undefined,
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

  return (
    <div className="mt-2 rounded-xl border border-[#cbd4c7] bg-white p-3 text-sm">
      <p className="text-xs font-bold text-[#62786b]">إجراء مقترح</p>
      <p className="mt-1 leading-6">{action.summary}</p>
      {action.status === 'proposed' ? (
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={() => void decide('execute')} disabled={busy !== null} className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#183d32] px-3 py-2 font-semibold text-white hover:bg-[#245345] disabled:opacity-50">
            {busy === 'execute' ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}تنفيذ
          </button>
          <button type="button" onClick={() => void decide('reject')} disabled={busy !== null} className="rounded-lg border border-[#cbd4c7] px-4 py-2 font-semibold hover:bg-[#edf1e7] disabled:opacity-50">
            إلغاء
          </button>
        </div>
      ) : (
        <p className={`mt-2 text-xs font-semibold ${action.status === 'executed' ? 'text-[#2f7a55]' : action.status === 'failed' ? 'text-[#b3261e]' : 'text-[#627367]'}`}>
          {action.status === 'executed' ? `تم التنفيذ. ${action.result ?? ''}` : action.status === 'failed' ? `لم يُنفَّذ: ${action.result ?? ''}` : 'أُلغي.'}
        </p>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-[#b3261e]">{error}</p>}
    </div>
  )
}

export default function AssistantWidget() {
  const { user } = useAuthStore()
  const allowed = canUseAssistant(user?.role)
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<AssistantMessageView[]>([])
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [online, setOnline] = useState(true)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  // «محادثة جديدة» أثناء قراءة جارية: نتجاهل ردّ المحادثة القديمة عند وصوله.
  const generation = useRef(0)
  // التسجيل الصوتي: idle ← recording ← transcribing ← idle
  const [voice, setVoice] = useState<'idle' | 'recording' | 'transcribing'>('idle')
  const [seconds, setSeconds] = useState(0)
  const recorder = useRef<MediaRecorder | null>(null)
  const chunks = useRef<Blob[]>([])
  const discard = useRef(false)
  const transcription = useRef<AbortController | null>(null)

  const apply = useCallback((payload: ChatPayload) => {
    setMessages(payload.messages)
    setConversationId(payload.conversationId)
    setOnline(payload.assistantOnline)
  }, [])

  const refresh = useCallback(async (conversation: string | null) => {
    const current = generation.current
    try {
      const payload = await api<ChatPayload>(`/api/assistant/chat/${conversation ? `?conversation=${conversation}` : ''}`)
      if (current === generation.current) { apply(payload); setError('') }
    } catch (e) {
      if (current === generation.current) setError(e instanceof Error ? e.message : 'تعذر تحميل المحادثة.')
    } finally {
      setLoaded(true)
    }
  }, [apply])

  useEffect(() => {
    if (open && allowed && !loaded) void refresh(null)
  }, [open, allowed, loaded, refresh])

  const last = messages[messages.length - 1]
  const waiting = !!last && last.role === 'user' && (last.status === 'pending' || last.status === 'processing')
  useEffect(() => {
    if (!open || !waiting) return
    const timer = window.setInterval(() => { void refresh(conversationId) }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [open, waiting, conversationId, refresh])

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [messages, waiting, open])

  useEffect(() => {
    if (open) inputRef.current?.focus()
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
      inputRef.current?.focus()
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'تعذر تحويل الصوت إلى نص.')
      else if (transcription.current === controller) setError('أخذ تحويل الصوت وقتًا أطول من المسموح.')
    } finally {
      window.clearTimeout(timeout)
      if (transcription.current === controller) { transcription.current = null; setVoice('idle') }
    }
  }, [])

  const startRecording = async () => {
    if (voice !== 'idle') return
    setError('')
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('المتصفح لا يدعم التسجيل الصوتي.')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      const mimeType = pickSupportedMimeType()
      const media = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      recorder.current = media
      chunks.current = []
      discard.current = false
      media.ondataavailable = event => { if (event.data.size > 0) chunks.current.push(event.data) }
      media.onstop = () => {
        stream.getTracks().forEach(track => track.stop())
        recorder.current = null
        const blob = new Blob(chunks.current, { type: media.mimeType || 'audio/webm' })
        chunks.current = []
        if (discard.current || blob.size === 0) { setVoice('idle'); return }
        void transcribe(blob)
      }
      media.start()
      setSeconds(0)
      setVoice('recording')
    } catch {
      setError('لم يُسمح باستعمال الميكروفون. فعّله من إعدادات المتصفح.')
    }
  }

  const stopRecording = (keep: boolean) => {
    discard.current = !keep
    if (recorder.current?.state === 'recording') recorder.current.stop()
  }

  // عدّاد التسجيل، وإيقاف تلقائي عند الحد الأقصى.
  useEffect(() => {
    if (voice !== 'recording') return
    const timer = window.setInterval(() => setSeconds(value => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [voice])
  useEffect(() => {
    if (voice === 'recording' && seconds >= MAX_RECORDING_SECONDS) stopRecording(true)
  }, [voice, seconds])

  // إغلاق النافذة أو مغادرة الصفحة أثناء التسجيل: يُلغى ويُطفأ الميكروفون.
  useEffect(() => {
    if (open) return
    stopRecording(false)
    if (transcription.current) { transcription.current.abort(); transcription.current = null; setVoice('idle') }
  }, [open])
  useEffect(() => () => {
    discard.current = true
    if (recorder.current?.state === 'recording') recorder.current.stop()
    transcription.current?.abort()
  }, [])

  const send = async (text: string) => {
    const content = text.trim()
    if (!content || sending || waiting) return
    setSending(true)
    setError('')
    try {
      apply(await api<ChatPayload>('/api/assistant/chat/', { method: 'POST', body: { text: content, conversationId } }))
      setDraft('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر إرسال الرسالة.')
    } finally {
      setSending(false)
    }
  }

  const startNew = () => {
    generation.current++
    setMessages([])
    setConversationId(null)
    setError('')
    setDraft('')
    inputRef.current?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void send(draft)
    }
  }

  const updateAction = (messageId: string, next: AssistantActionView) =>
    setMessages(list => list.map(message => message.id === messageId
      ? { ...message, actions: message.actions.map(action => (action.id === next.id ? next : action)) }
      : message))

  if (!allowed) return null

  return (
    <div dir="rtl" className="print:hidden">
      {!open && (
        <button
          type="button" onClick={() => setOpen(true)} aria-label="افتح المساعد"
          className="fixed bottom-5 left-5 z-[60] flex h-14 w-14 items-center justify-center rounded-full bg-[#183d32] text-white shadow-lg shadow-black/25 transition hover:scale-105 hover:bg-[#245345] focus:outline-none focus-visible:ring-4 focus-visible:ring-[#2f7a55]/40"
        >
          <Sparkles size={24} aria-hidden="true" />
        </button>
      )}

      {open && (
        <section
          role="dialog" aria-label="مساعد ياسمين الشام"
          className="fixed inset-x-0 bottom-0 z-[60] flex h-[85dvh] flex-col overflow-hidden rounded-t-2xl border border-[#cbd4c7] bg-[#f4f5ef] text-[#183d32] shadow-2xl sm:inset-x-auto sm:bottom-5 sm:left-5 sm:h-[min(640px,calc(100dvh-2.5rem))] sm:w-[400px] sm:rounded-2xl"
        >
          <header className="flex items-center gap-3 bg-[#183d32] px-4 py-3 text-white">
            <Sparkles size={20} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-bold">مساعد ياسمين الشام</h2>
              <p className="flex items-center gap-1.5 text-xs text-white/75">
                <span className={`h-2 w-2 rounded-full ${online ? 'bg-emerald-400' : 'bg-amber-400'}`} aria-hidden="true" />
                {online ? 'متصل' : 'كمبيوتر المساعد غير متصل'}
              </p>
            </div>
            <button type="button" onClick={startNew} title="محادثة جديدة" aria-label="محادثة جديدة" className="rounded-lg p-2 hover:bg-white/15"><Plus size={18} /></button>
            <button type="button" onClick={() => setOpen(false)} title="إغلاق" aria-label="إغلاق" className="rounded-lg p-2 hover:bg-white/15"><X size={18} /></button>
          </header>

          <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
            {!loaded ? (
              <div className="flex justify-center py-10"><Loader2 className="animate-spin text-[#527367]" size={24} /></div>
            ) : messages.length === 0 ? (
              <div className="py-4">
                <p className="text-sm leading-7 text-[#527367]">اسألني عن الطلبات والمبيعات والعمال والمخزون، أو اطلب تغييرًا على طلب (إسناد خياط، تغيير موعد، ملاحظة) وسأعرضه عليك للتأكيد قبل التنفيذ.</p>
                <div className="mt-4 space-y-2">
                  {SUGGESTIONS.map(item => (
                    <button key={item} type="button" onClick={() => void send(item)} disabled={sending} className="block w-full rounded-xl border border-[#cbd4c7] bg-white px-3 py-2.5 text-right text-sm hover:bg-[#edf1e7] disabled:opacity-50">
                      {item}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map(message => (
                <div key={message.id} className={message.role === 'user' ? 'flex justify-start' : 'flex justify-end'}>
                  <div className={`max-w-[88%] ${message.role === 'user' ? '' : 'w-full max-w-[94%]'}`}>
                    <div className={`whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-sm leading-7 ${message.role === 'user' ? 'rounded-tr-sm bg-[#183d32] text-white' : 'rounded-tl-sm border border-[#d9e0d3] bg-white'}`}>
                      {message.content}
                    </div>
                    {message.actions.map(action => <ActionCard key={action.id} action={action} onDecided={next => updateAction(message.id, next)} />)}
                    {message.status === 'failed' && <p className="mt-1 text-xs text-[#b3261e]">{message.error ?? 'تعذر الرد.'}</p>}
                  </div>
                </div>
              ))
            )}
            {waiting && (
              <p className="flex items-center gap-2 text-xs text-[#527367]">
                <Loader2 size={14} className="animate-spin" />
                {online ? 'المساعد يراجع بيانات النظام…' : 'رسالتك محفوظة؛ يرد المساعد عند تشغيل كمبيوتره.'}
              </p>
            )}
          </div>

          {error && <p role="alert" className="border-t border-red-200 bg-red-50 px-4 py-2 text-xs text-red-800">{error}</p>}

          <form
            onSubmit={event => { event.preventDefault(); void send(draft) }}
            className="flex items-end gap-2 border-t border-[#d9e0d3] bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          >
            {voice === 'recording' ? (
              <div className="flex min-h-[44px] flex-1 items-center gap-3 rounded-xl border border-red-200 bg-red-50 px-3" role="status">
                <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-600" aria-hidden="true" />
                <span className="flex-1 text-sm font-semibold text-red-800">يسجّل… <span className="tabular-nums" dir="ltr">{clock(seconds)}</span></span>
                <button type="button" onClick={() => stopRecording(false)} aria-label="إلغاء التسجيل" title="إلغاء التسجيل" className="rounded-lg p-2 text-red-800 hover:bg-red-100"><Trash2 size={18} /></button>
              </div>
            ) : voice === 'transcribing' ? (
              <div className="flex min-h-[44px] flex-1 items-center gap-2 rounded-xl border border-[#cbd4c7] bg-[#fafbf8] px-3 text-sm text-[#527367]" role="status">
                <Loader2 size={16} className="animate-spin" />يحوّل الصوت إلى نص…
              </div>
            ) : (
            <textarea
              ref={inputRef} value={draft} rows={1} maxLength={ASSISTANT_MAX_MESSAGE_LENGTH}
              onChange={event => setDraft(event.target.value)} onKeyDown={onKeyDown}
              placeholder="اكتب سؤالك أو طلبك…" aria-label="رسالتك للمساعد"
              className="max-h-32 min-h-[44px] flex-1 resize-none rounded-xl border border-[#cbd4c7] bg-[#fafbf8] px-3 py-2.5 text-base leading-6 focus:border-[#2f7a55] focus:outline-none"
            />
            )}
            {voice === 'recording' ? (
              <button type="button" onClick={() => stopRecording(true)} aria-label="إنهاء التسجيل وتحويله إلى نص" title="إنهاء التسجيل" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-red-600 text-white hover:bg-red-700">
                <Square size={16} fill="currentColor" />
              </button>
            ) : draft.trim() || voice === 'transcribing' ? (
              <button type="submit" disabled={!draft.trim() || sending || waiting || voice !== 'idle'} aria-label="إرسال" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#183d32] text-white hover:bg-[#245345] disabled:opacity-40">
                {sending ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} className="-scale-x-100" />}
              </button>
            ) : (
              <button type="button" onClick={() => void startRecording()} aria-label="تسجيل صوتي" title="تسجيل صوتي" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#183d32] text-white hover:bg-[#245345]">
                <Mic size={19} />
              </button>
            )}
          </form>
        </section>
      )}
    </div>
  )
}
