'use client'

import { useEffect, useState } from 'react'
import { PhoneCall, PhoneIncoming, PhoneOutgoing } from 'lucide-react'
import { getAuthHeader } from '@/lib/client-auth'

/**
 * قسم «المكالمات» في نافذة تفاصيل الطلب (المدير الأكبر فقط): مكالمات زبونة الطلب التي سجّلتها فقاعة الجوال
 * ولخّصها المساعد، الأحدث أولًا، مع نص كل مكالمة. لا يظهر شيء إن لم تكن هناك مكالمات.
 * المصدر: GET /api/assistant/calls/?order=<id>
 */

interface OrderCall {
  conversationId: string
  at: string
  direction: 'in' | 'out'
  durationSec: number
  summary: string | null
  transcript: string | null
  status: string
}

const when = (iso: string) => {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('ar-SA-u-nu-latn', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
}
const length = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

export default function OrderCallsSection({ orderId, variant = 'modern' }: { orderId: string; variant?: 'modern' | 'classic' }) {
  const [calls, setCalls] = useState<OrderCall[]>([])

  useEffect(() => {
    let alive = true
    setCalls([])
    void (async () => {
      try {
        const response = await fetch(`/api/assistant/calls/?order=${encodeURIComponent(orderId)}`, { headers: await getAuthHeader(), cache: 'no-store' })
        if (!response.ok) return
        const payload = await response.json() as { calls?: OrderCall[] }
        if (alive) setCalls(payload.calls ?? [])
      } catch { /* القسم اختياري: الفشل يخفيه فقط */ }
    })()
    return () => { alive = false }
  }, [orderId])

  if (!calls.length) return null

  const list = (
    <ul className="space-y-2.5">
      {calls.map(call => (
        <li key={call.conversationId} className="rounded-xl border border-teal-100 bg-teal-50/50 p-3">
          <div className="flex items-center gap-2 text-xs font-bold text-teal-800">
            {call.direction === 'out' ? <PhoneOutgoing className="h-3.5 w-3.5" /> : <PhoneIncoming className="h-3.5 w-3.5" />}
            <span>{call.direction === 'out' ? 'صادرة' : 'واردة'}</span>
            <span className="text-teal-300">•</span>
            <span dir="ltr" className="tabular-nums">{length(call.durationSec)}</span>
            <span className="ms-auto font-semibold text-slate-500">{when(call.at)}</span>
          </div>
          <p className="mt-1.5 text-sm leading-6 text-slate-800">
            {call.summary ?? (call.status === 'failed' ? 'تعذر تلخيص هذه المكالمة.' : 'المساعد عم يلخّصها…')}
          </p>
          {call.transcript ? (
            <details className="mt-1.5 text-xs text-slate-600">
              <summary className="cursor-pointer select-none font-semibold text-teal-700">نص المكالمة</summary>
              <p className="mt-1 max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-white px-3 py-2 leading-6">{call.transcript}</p>
            </details>
          ) : null}
        </li>
      ))}
    </ul>
  )

  if (variant === 'classic') {
    return (
      <div className="space-y-3">
        <h3 className="flex items-center gap-2 text-lg font-bold text-gray-800">
          <PhoneCall className="h-5 w-5 text-teal-600" />
          <span>المكالمات</span>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-600">{calls.length}</span>
        </h3>
        {list}
      </div>
    )
  }

  return (
    <section data-om-section="calls" className="rounded-2xl border border-slate-200/80 bg-white shadow-sm">
      <div className="flex min-h-14 items-center gap-2.5 px-3 py-2 sm:px-4">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-teal-100 text-teal-700"><PhoneCall className="h-4 w-4" /></span>
        <span className="text-[15px] font-extrabold text-slate-900">المكالمات</span>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-600 tabular-nums">{calls.length}</span>
      </div>
      <div className="border-t border-slate-100 p-3 sm:p-4">{list}</div>
    </section>
  )
}
