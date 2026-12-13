'use client'

/**
 * خانة كتابة الرسالة: نص، صور، تسجيل صوت يتحوّل لنص (والصوت يبقى مرفقاً)، «تنويه» للمدراء، وربط بطلب.
 * الملفات تُرفع عند الضغط على «إرسال» ثم تُرسل الرسالة مرة واحدة.
 */
import { useEffect, useRef, useState } from 'react'
import { Hash, ImagePlus, Loader2, Mic, Pin, Send, Square, Trash2, X } from 'lucide-react'
import toast from 'react-hot-toast'
import { useTranslation } from '@/hooks/useTranslation'
import {
  pickRecorderMime, transcribeStaffAudio, uploadStaffAudio, uploadStaffImage,
} from '@/lib/staff-messages/client'
import { STAFF_MESSAGE_MAX_AUDIO_MINUTES, STAFF_MESSAGE_MAX_IMAGES, type StaffAttachment } from '@/lib/staff-messages/types'

export interface ComposerPayload {
  body: string
  attachments: StaffAttachment[]
  important: boolean
  /** تنويه «لازم يرد» */
  requires_reply?: boolean
  order_number?: string
}

interface Props {
  onSend: (payload: ComposerPayload) => Promise<boolean>
  canMarkImportant: boolean
  disabled?: boolean
  placeholder?: string
  replyTo?: { sender_name: string; text: string } | null
  onCancelReply?: () => void
  autoFocus?: boolean
}

interface Recording {
  blob: Blob
  url: string
  durationMs: number
  transcript: string
  transcribing: boolean
}

const fmt = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export default function MessageComposer({ onSend, canMarkImportant, disabled, placeholder, replyTo, onCancelReply, autoFocus }: Props) {
  const { tr, language } = useTranslation()
  const [text, setText] = useState('')
  const [images, setImages] = useState<Array<{ file: File; url: string }>>([])
  const [recording, setRecording] = useState<Recording | null>(null)
  const [recordingNow, setRecordingNow] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [important, setImportant] = useState(false)
  const [mustReply, setMustReply] = useState(false)
  const [orderOpen, setOrderOpen] = useState(false)
  const [orderNumber, setOrderNumber] = useState('')
  const [sending, setSending] = useState(false)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const startedRef = useRef(0)
  const timerRef = useRef<number | null>(null)
  const cancelRef = useRef(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const textRef = useRef<HTMLTextAreaElement>(null)

  // تنظيف روابط المعاينة والميكروفون
  useEffect(() => () => {
    if (timerRef.current) window.clearInterval(timerRef.current)
    recorderRef.current?.stream.getTracks().forEach(track => track.stop())
  }, [])

  useEffect(() => {
    const el = textRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [text])

  useEffect(() => { if (replyTo) textRef.current?.focus() }, [replyTo])

  const addImages = (files: FileList | null) => {
    if (!files?.length) return
    const room = STAFF_MESSAGE_MAX_IMAGES - images.length
    const picked = Array.from(files).filter(f => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name)).slice(0, room)
    if (files.length > room) toast(tr(`أقصى عدد ${STAFF_MESSAGE_MAX_IMAGES} صور`, `Up to ${STAFF_MESSAGE_MAX_IMAGES} photos`))
    setImages(prev => [...prev, ...picked.map(file => ({ file, url: URL.createObjectURL(file) }))])
  }

  const removeImage = (index: number) => setImages(prev => {
    URL.revokeObjectURL(prev[index].url)
    return prev.filter((_, i) => i !== index)
  })

  const startRecording = async () => {
    if (recordingNow || recording) return
    const mime = pickRecorderMime()
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast.error(tr('المتصفح لا يدعم التسجيل', 'Recording is not supported in this browser'))
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      chunksRef.current = []
      cancelRef.current = false
      recorder.ondataavailable = event => { if (event.data.size) chunksRef.current.push(event.data) }
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop())
        if (timerRef.current) { window.clearInterval(timerRef.current); timerRef.current = null }
        setRecordingNow(false)
        const durationMs = Date.now() - startedRef.current
        if (cancelRef.current || durationMs < 700 || !chunksRef.current.length) return
        const blob = new Blob(chunksRef.current, { type: (recorder.mimeType || mime || 'audio/webm').split(';')[0] })
        const url = URL.createObjectURL(blob)
        setRecording({ blob, url, durationMs, transcript: '', transcribing: true })
        void transcribeStaffAudio(blob, language).then(result => {
          setRecording(current => (current && current.url === url ? { ...current, transcript: result, transcribing: false } : current))
          if (!result) toast(tr('ما قدرت حوّل الصوت لنص، رح ينبعت الصوت لحاله', 'Could not transcribe; the audio will be sent alone'))
        })
      }
      recorderRef.current = recorder
      startedRef.current = Date.now()
      setElapsed(0)
      recorder.start(1000)
      setRecordingNow(true)
      timerRef.current = window.setInterval(() => {
        const ms = Date.now() - startedRef.current
        setElapsed(ms)
        if (ms >= STAFF_MESSAGE_MAX_AUDIO_MINUTES * 60_000 && recorder.state === 'recording') recorder.stop()
      }, 250)
    } catch {
      toast.error(tr('اسمح للموقع باستعمال الميكروفون', 'Allow microphone access'))
    }
  }

  const stopRecording = (cancel = false) => {
    cancelRef.current = cancel
    const recorder = recorderRef.current
    if (recorder && recorder.state !== 'inactive') recorder.stop()
  }

  const discardRecording = () => {
    if (recording) URL.revokeObjectURL(recording.url)
    setRecording(null)
  }

  const canSend = !sending && !disabled && !recordingNow && !recording?.transcribing && (text.trim() || images.length || recording)

  const send = async () => {
    if (!canSend) return
    setSending(true)
    try {
      const attachments: StaffAttachment[] = []
      for (const image of images) attachments.push(await uploadStaffImage(image.file))
      if (recording) attachments.push(await uploadStaffAudio(recording.blob, recording.durationMs, recording.transcript))
      const ok = await onSend({ body: text.trim(), attachments, important, requires_reply: important && mustReply, order_number: orderNumber.trim() || undefined })
      if (ok) {
        images.forEach(image => URL.revokeObjectURL(image.url))
        if (recording) URL.revokeObjectURL(recording.url)
        setText('')
        setImages([])
        setRecording(null)
        setImportant(false)
        setMustReply(false)
        setOrderNumber('')
        setOrderOpen(false)
      }
    } catch (error) {
      console.error('staff message upload failed', error)
      toast.error(tr('تعذر رفع المرفقات، جرّب مرة ثانية', 'Upload failed, try again'))
    } finally {
      setSending(false)
    }
  }

  const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches

  return (
    <div className="border-t border-pink-100 bg-white/95 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 sm:px-3">
      {replyTo && (
        <div className="mb-2 flex items-start gap-2 rounded-xl border-r-4 border-pink-400 bg-pink-50 px-3 py-2 text-xs">
          <div className="min-w-0 flex-1">
            <p className="font-bold text-pink-700">{tr('رد على', 'Reply to', 'जवाब')} {replyTo.sender_name}</p>
            <p className="truncate text-gray-600">{replyTo.text}</p>
          </div>
          <button type="button" onClick={onCancelReply} className="rounded-full p-1 text-gray-500 hover:bg-white" aria-label={tr('إلغاء الرد', 'Cancel reply')}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {images.length > 0 && (
        <div className="mb-2 flex gap-2 overflow-x-auto pb-1">
          {images.map((image, index) => (
            <div key={image.url} className="relative h-16 w-16 flex-shrink-0 overflow-hidden rounded-xl border border-pink-100">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={image.url} alt="" className="h-full w-full object-cover" />
              <button type="button" onClick={() => removeImage(index)} className="absolute left-0.5 top-0.5 rounded-full bg-black/60 p-0.5 text-white" aria-label={tr('حذف', 'Remove')}>
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {recording && (
        <div className="mb-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-2">
          <div className="flex items-center gap-2">
            <audio src={recording.url} controls className="h-9 min-w-0 flex-1" />
            <span className="text-xs tabular-nums text-gray-500">{fmt(recording.durationMs)}</span>
            <button type="button" onClick={discardRecording} className="rounded-full p-1.5 text-red-500 hover:bg-red-50" aria-label={tr('حذف التسجيل', 'Delete recording')}>
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          {recording.transcribing ? (
            <p className="mt-1.5 flex items-center gap-1.5 text-xs text-emerald-700">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> {tr('عم حوّل الصوت لنص…', 'Transcribing…', 'टेक्स्ट बना रहे हैं…')}
            </p>
          ) : (
            <textarea
              value={recording.transcript}
              onChange={event => setRecording(current => current && { ...current, transcript: event.target.value })}
              rows={2}
              placeholder={tr('نص التسجيل (تقدر تصلّحه)', 'Transcript (editable)')}
              className="mt-1.5 w-full resize-none rounded-lg border border-emerald-200 bg-white px-2 py-1.5 text-sm focus:border-emerald-400 focus:outline-none"
            />
          )}
        </div>
      )}

      {orderOpen && (
        <div className="mb-2 flex items-center gap-2">
          <Hash className="h-4 w-4 text-gray-400" />
          <input
            value={orderNumber}
            onChange={event => setOrderNumber(event.target.value.replace(/[^\d]/g, '').slice(0, 10))}
            inputMode="numeric"
            placeholder={tr('رقم الطلب (اختياري)', 'Order number (optional)')}
            className="w-40 rounded-lg border border-gray-200 px-2 py-1 text-sm focus:border-pink-300 focus:outline-none"
          />
        </div>
      )}

      {recordingNow ? (
        <div className="flex items-center gap-2 rounded-2xl bg-red-50 px-3 py-2">
          <span className="relative flex h-3 w-3"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" /><span className="relative inline-flex h-3 w-3 rounded-full bg-red-500" /></span>
          <span className="flex-1 text-sm font-medium text-red-700">{tr('عم يسجّل…', 'Recording…', 'रिकॉर्डिंग…')} <span className="tabular-nums">{fmt(elapsed)}</span></span>
          <button type="button" onClick={() => stopRecording(true)} className="rounded-full px-3 py-1.5 text-sm text-gray-600 hover:bg-white">{tr('إلغاء', 'Cancel', 'रद्द')}</button>
          <button type="button" onClick={() => stopRecording(false)} className="flex items-center gap-1 rounded-full bg-red-500 px-3 py-1.5 text-sm font-bold text-white hover:bg-red-600">
            <Square className="h-3.5 w-3.5 fill-current" /> {tr('إيقاف', 'Stop', 'रोकें')}
          </button>
        </div>
      ) : (
        <div className="flex items-end gap-1.5">
          <div className="flex items-center">
            <button type="button" disabled={disabled || sending} onClick={() => fileRef.current?.click()} className="rounded-full p-2 text-gray-500 hover:bg-pink-50 hover:text-pink-600 disabled:opacity-40" title={tr('صور', 'Photos', 'फ़ोटो')}>
              <ImagePlus className="h-5 w-5" />
            </button>
            <button type="button" disabled={disabled || sending} onClick={() => setOrderOpen(v => !v)} className={`hidden rounded-full p-2 hover:bg-pink-50 sm:block ${orderOpen ? 'text-pink-600' : 'text-gray-500'}`} title={tr('ربط بطلب', 'Link an order')}>
              <Hash className="h-5 w-5" />
            </button>
            {canMarkImportant && (
              <button
                type="button"
                disabled={disabled || sending}
                onClick={() => setImportant(v => !v)}
                className={`rounded-full p-2 ${important ? 'bg-amber-100 text-amber-700' : 'text-gray-500 hover:bg-pink-50'}`}
                title={tr('تنويه: يظهر للمستلم ملء الشاشة حتى يضغط «تم الاطلاع»', 'Notice: full screen until acknowledged')}
              >
                <Pin className="h-5 w-5" />
              </button>
            )}
          </div>
          <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={event => { addImages(event.target.files); event.target.value = '' }} />
          <textarea
            ref={textRef}
            value={text}
            autoFocus={autoFocus && !coarse}
            disabled={disabled}
            onChange={event => setText(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !coarse && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void send()
              }
            }}
            rows={1}
            placeholder={placeholder ?? tr('اكتب رسالة…', 'Type a message…', 'संदेश लिखें…')}
            className="max-h-40 min-h-[42px] flex-1 resize-none rounded-2xl border border-pink-100 bg-pink-50/40 px-3 py-2.5 text-[15px] leading-5 focus:border-pink-300 focus:bg-white focus:outline-none"
          />
          {canSend ? (
            <button type="button" onClick={() => void send()} className="flex h-[42px] w-[42px] flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-pink-500 to-rose-500 text-white shadow-md hover:from-pink-600 hover:to-rose-600" aria-label={tr('إرسال', 'Send', 'भेजें')}>
              {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5 -scale-x-100" />}
            </button>
          ) : (
            <button
              type="button"
              disabled={disabled || sending || Boolean(recording)}
              onClick={() => void startRecording()}
              className="flex h-[42px] w-[42px] flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-md disabled:opacity-40"
              aria-label={tr('تسجيل صوت', 'Record voice', 'आवाज़ रिकॉर्ड करें')}
            >
              {sending || recording?.transcribing ? <Loader2 className="h-5 w-5 animate-spin" /> : <Mic className="h-5 w-5" />}
            </button>
          )}
        </div>
      )}
      {important && !recordingNow && (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-[11px] text-amber-700">📌 {mustReply
            ? tr('تنويه «لازم يرد»: الشاشة ما بتنسكر عند المستلم لحتى يكتب رد (مثل «فهمت»)، والرد بيوصلك هون.', 'Reply required: the notice stays until they write a reply.')
            : tr('تنويه: رح يطلع للمستلم ملء الشاشة لحتى يضغط «تم الاطلاع»، وبتشوف مين شافه.', 'Notice: shown full screen until acknowledged; you will see who read it.')}</p>
          <label className="flex cursor-pointer items-center gap-1.5 text-[12px] font-bold text-amber-800">
            <input type="checkbox" checked={mustReply} onChange={event => setMustReply(event.target.checked)} className="h-4 w-4 accent-amber-600" />
            {tr('لازم يرد', 'Reply required', 'जवाब ज़रूरी')}
          </label>
        </div>
      )}
    </div>
  )
}
