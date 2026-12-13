'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Bot, Check, CheckCheck, CornerUpLeft, Languages, Loader2, Pin, Users } from 'lucide-react'
import { useTranslation } from '@/hooks/useTranslation'
import { staffMessagesApi } from '@/lib/staff-messages/client'
import type { StaffLang, StaffMember, StaffMessage } from '@/lib/staff-messages/types'

interface Props {
  message: StaffMessage
  mine: boolean
  /** عضو المحادثة غيري (لعلامة «شافها») */
  others: StaffMember[]
  showSender: boolean
  viewerLang: StaffLang
  onReply?: (message: StaffMessage) => void
  onOpenImage: (url: string) => void
  /** يُطلب مرة لكل رسالة: ترجمة تلقائية لرسائل الآخرين بلغة غير لغتي */
  autoTranslate: boolean
  onTranslated: (id: string, lang: StaffLang, text: string) => void
}

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true })

const translateRequested = new Set<string>()

export default function MessageBubble({ message, mine, others, showSender, viewerLang, onReply, onOpenImage, autoTranslate, onTranslated }: Props) {
  const { tr } = useTranslation()
  const [showTranslation, setShowTranslation] = useState(true)
  const [translating, setTranslating] = useState(false)
  const translation = message.translations?.[viewerLang]
  const foreign = Boolean(message.source_lang && message.source_lang !== viewerLang)
  const hasText = Boolean(message.body?.trim() || message.attachments.some(a => a.kind === 'audio' && a.transcript))

  const translate = async () => {
    const key = `${message.id}:${viewerLang}`
    if (translating || translation) return
    translateRequested.add(key)
    setTranslating(true)
    try {
      const result = await staffMessagesApi.translate(message.id, viewerLang)
      onTranslated(message.id, viewerLang, result.text)
      setShowTranslation(true)
    } catch { /* الزر يبقى */ } finally {
      setTranslating(false)
    }
  }

  useEffect(() => {
    if (!autoTranslate || mine || !foreign || translation || !hasText) return
    if (translateRequested.has(`${message.id}:${viewerLang}`)) return
    void translate()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoTranslate, mine, foreign, translation, hasText, message.id, viewerLang])

  const images = message.attachments.filter(a => a.kind === 'image')
  const audio = message.attachments.find(a => a.kind === 'audio')
  const sentAt = new Date(message.created_at).getTime()
  const readByAll = others.length > 0 && others.every(m => m.last_read_at && new Date(m.last_read_at).getTime() >= sentAt)
  const isAssistant = message.sender_kind === 'assistant'

  const bubble = mine
    ? (isAssistant ? 'bg-violet-50 border border-violet-200' : 'bg-gradient-to-br from-pink-100 to-rose-100 border border-pink-200')
    : message.sender_kind === 'user' ? 'bg-white border border-gray-200' : 'bg-violet-50 border border-violet-200'

  return (
    <div className={`group flex ${mine ? 'justify-end' : 'justify-start'}`}>
      <div className={`relative max-w-[85%] rounded-2xl px-3 py-2 shadow-sm sm:max-w-[70%] ${bubble} ${message.important ? 'ring-2 ring-amber-300' : ''}`}>
        {(showSender || isAssistant) && (
          <p className={`mb-0.5 flex items-center gap-1 text-xs font-bold ${isAssistant ? 'text-violet-700' : 'text-pink-700'}`}>
            {isAssistant && <Bot className="h-3.5 w-3.5" />}
            {message.sender_name}
            {isAssistant && message.requested_by_name && <span className="font-normal text-violet-500">· {tr('بطلب', 'for', 'के लिए')} {message.requested_by_name}</span>}
          </p>
        )}
        {message.important && (
          <p className="mb-1 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
            <Pin className="h-3 w-3" /> {tr('تنويه', 'Notice', 'सूचना')}
            {message.requires_reply && <span>· {tr('لازم يرد', 'reply required', 'जवाब ज़रूरी')}</span>}
          </p>
        )}
        {message.reply_preview && (
          <div className="mb-1.5 rounded-lg border-r-4 border-pink-300 bg-black/[0.04] px-2 py-1 text-xs">
            <p className="font-bold text-pink-700">{message.reply_preview.sender_name}</p>
            <p className="line-clamp-2 text-gray-600">{message.reply_preview.text}</p>
          </div>
        )}

        {images.length > 0 && (
          <div className={`mb-1.5 grid gap-1 ${images.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
            {images.map(image => (
              <button key={image.path} type="button" onClick={() => image.url && onOpenImage(image.url)} className="overflow-hidden rounded-xl bg-gray-100">
                {image.url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={image.url} alt="" loading="lazy" className={`w-full object-cover ${images.length === 1 ? 'max-h-72' : 'h-32'}`} />
                ) : <div className="h-32" />}
              </button>
            ))}
          </div>
        )}

        {audio && (
          <div className="mb-1">
            {audio.url && <audio src={audio.url} controls preload="metadata" className="h-10 w-64 max-w-full" />}
            {audio.transcript && (
              <p className="mt-1 whitespace-pre-wrap rounded-lg bg-black/[0.04] px-2 py-1 text-[14px] leading-6 text-gray-800">
                <span className="text-[11px] text-gray-500">📝 </span>{audio.transcript}
              </p>
            )}
          </div>
        )}

        {message.body && <p className="whitespace-pre-wrap break-words text-[15px] leading-6 text-gray-900">{message.body}</p>}

        {foreign && translation && showTranslation && (
          <div className="mt-1.5 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[14px] leading-6 text-sky-900" dir={viewerLang === 'ar' || viewerLang === 'ur' ? 'rtl' : 'ltr'}>
            <p className="mb-0.5 text-[10px] font-bold text-sky-600">{tr('الترجمة', 'Translation', 'अनुवाद')}</p>
            <p className="whitespace-pre-wrap">{translation}</p>
          </div>
        )}

        {message.order_number && (
          <Link href={`/dashboard/orders/?q=${encodeURIComponent(message.order_number)}`} className="mt-1 inline-flex items-center gap-1 rounded-full bg-white/70 px-2 py-0.5 text-xs font-bold text-pink-700 ring-1 ring-pink-200 hover:bg-white">
            # {tr('طلب', 'Order', 'ऑर्डर')} {message.order_number}
          </Link>
        )}

        {mine && message.important && others.length > 0 && (
          <div className="mt-1.5 space-y-0.5 rounded-lg bg-white/60 px-2 py-1 text-[11px]">
            {others.map(member => {
              const ack = message.acks?.find(a => a.user_id === member.id)
              return (
                <p key={member.id} className={ack ? 'text-emerald-700' : 'text-gray-500'}>
                  {ack ? '✓' : '…'} {member.name}: {ack ? `${tr('تم الاطلاع', 'Acknowledged', 'देख लिया')} ${time(ack.acked_at)}` : tr('لسا ما ضغط «تم الاطلاع»', 'Not acknowledged yet')}
                </p>
              )
            })}
          </div>
        )}

        <div className="mt-0.5 flex items-center justify-end gap-1.5 text-[11px] text-gray-500">
          {message.broadcast_count && message.broadcast_count > 1 && (
            <span className="inline-flex items-center gap-0.5" title={tr('رسالة جماعية', 'Broadcast')}><Users className="h-3 w-3" />{message.broadcast_count}</span>
          )}
          {foreign && hasText && !mine && (
            translating ? <Loader2 className="h-3 w-3 animate-spin" /> : (
              <button type="button" onClick={() => (translation ? setShowTranslation(v => !v) : void translate())} className="inline-flex items-center gap-0.5 text-sky-600 hover:underline">
                <Languages className="h-3 w-3" />{translation && showTranslation ? tr('إخفاء', 'Hide', 'छिपाएँ') : tr('ترجم', 'Translate', 'अनुवाद')}
              </button>
            )
          )}
          {onReply && (
            <button type="button" onClick={() => onReply(message)} className="inline-flex items-center text-gray-400 hover:text-pink-600" aria-label={tr('رد', 'Reply', 'जवाब')}>
              <CornerUpLeft className="h-3.5 w-3.5" />
            </button>
          )}
          <span className="tabular-nums">{time(message.created_at)}</span>
          {mine && others.length > 0 && (readByAll
            ? <CheckCheck className="h-3.5 w-3.5 text-sky-500" aria-label={tr('شافها', 'Read')} />
            : <Check className="h-3.5 w-3.5" aria-label={tr('وصلت', 'Sent')} />)}
        </div>
      </div>
    </div>
  )
}
