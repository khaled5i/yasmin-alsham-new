'use client'

/**
 * «أجهزة حساب المدير الأكبر — مين أنت؟» في إدارة العمال (طلب المالك 10 ديسمبر 2026).
 * كل جهاز دخل بحساب admin: إجاباته، هل اعتُمد ولمين، وزر «أعد السؤال» يمسح الإجابات فيُسأل مرتين من جديد.
 * الخادم: src/app/api/admin-identity/route.ts (GET / DELETE)
 */

import { useCallback, useEffect, useState } from 'react'
import { Loader2, MonitorSmartphone, RotateCcw } from 'lucide-react'
import { supabase } from '@/lib/supabase'

interface DeviceRow {
  id: string
  pending_user_id: string | null
  pending_at: string | null
  last_answer_at: string | null
  confirmed_user_id: string | null
  confirmed_at: string | null
  mismatch_count: number
  last_signed_in_user_id: string | null
  user_agent: string | null
  created_at: string
  last_seen_at: string | null
}

interface LogRow {
  id: number
  device_id: string | null
  event: 'first' | 'match' | 'mismatch' | 'switch' | 'reset'
  chosen_user_id: string | null
  previous_user_id: string | null
  signed_in_user_id: string | null
  created_at: string
}

interface PanelData {
  devices: DeviceRow[]
  log: LogRow[]
  names: Record<string, string>
}

async function authHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession()
  return { Authorization: `Bearer ${session?.access_token ?? ''}` }
}

function formatWhen(value: string | null): string {
  if (!value) return '—'
  return new Date(value).toLocaleString('ar-SA-u-nu-latn', {
    calendar: 'gregory',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function deviceLabel(userAgent: string | null): string {
  const ua = userAgent ?? ''
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && /Mobile/i.test(ua))) return 'آيباد'
  if (/iPhone/i.test(ua)) return 'آيفون'
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'جوال أندرويد' : 'تابلت أندرويد'
  if (/Windows/i.test(ua)) return 'كمبيوتر ويندوز'
  if (/Macintosh/i.test(ua)) return 'ماك'
  return 'جهاز'
}

export default function AdminDevicesPanel() {
  const [data, setData] = useState<PanelData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch('/api/admin-identity/', { headers: await authHeaders(), cache: 'no-store' })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error()
      setData({ devices: json.devices ?? [], log: json.log ?? [], names: json.names ?? {} })
    } catch {
      setError('تعذّر تحميل أجهزة المدير الأكبر')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const name = (id: string | null) => (id && data?.names[id]) || '—'

  const reset = async (device: DeviceRow) => {
    if (!window.confirm('أمسح إجابات هذا الجهاز؟ رح ينسأل «مين أنت؟» مرتين من جديد عند الدخول بحساب المدير الأكبر.')) return
    setBusyId(device.id)
    try {
      const res = await fetch(`/api/admin-identity/?id=${device.id}`, { method: 'DELETE', headers: await authHeaders() })
      if (!res.ok) throw new Error()
      await load()
    } catch {
      setError('تعذّر مسح الجهاز')
    } finally {
      setBusyId(null)
    }
  }

  const stateText = (device: DeviceRow) => {
    if (device.confirmed_user_id) {
      return { text: `معتمد لـ ${name(device.confirmed_user_id)}`, tone: 'bg-emerald-100 text-emerald-800' }
    }
    if (device.pending_user_id) {
      return { text: `محوَّل لـ ${name(device.pending_user_id)} بعد إجابة واحدة — بانتظار التأكيد بيوم ثاني`, tone: 'bg-amber-100 text-amber-800' }
    }
    if (device.mismatch_count > 0) {
      return { text: `الإجابتان اختلفتا (${device.mismatch_count}) — رح ينسأل مرتين من جديد`, tone: 'bg-rose-100 text-rose-800' }
    }
    return { text: 'ما جاوب بعد', tone: 'bg-gray-100 text-gray-700' }
  }

  const eventText = (row: LogRow) => {
    switch (row.event) {
      case 'first': return `إجابة أولى: ${name(row.chosen_user_id)}`
      case 'match': return `تأكيد: ${name(row.chosen_user_id)} ✓ اعتُمد الجهاز`
      case 'mismatch': return `اختلاف: ${name(row.previous_user_id)} ثم ${name(row.chosen_user_id)}`
      case 'switch': return `تحويل تلقائي من ${name(row.signed_in_user_id)} إلى ${name(row.chosen_user_id)}`
      case 'reset': return `مسح الإجابات (${name(row.signed_in_user_id)})`
    }
  }

  const deviceNumber = new Map((data?.devices ?? []).map((device, index) => [device.id, index + 1]))

  return (
    <section className="mb-8 rounded-2xl border border-pink-200 bg-white/80 p-4 backdrop-blur-sm sm:p-6" dir="rtl">
      <div className="mb-2 flex items-center gap-2">
        <MonitorSmartphone className="h-6 w-6 text-pink-600" />
        <h2 className="text-lg font-bold text-gray-800">أجهزة حساب المدير الأكبر — «مين أنت؟»</h2>
      </div>
      <p className="mb-4 text-xs leading-5 text-gray-600">
        كل جهاز يدخل بحساب المدير الأكبر (غير تابلت الورشة وإيبادات الاستقبال) ينسأل «مين أنت؟» ويتحوّل فوراً لحساب المختار.
        بيوم ثاني ينسأل مرة ثانية للتأكيد: إذا تطابقت الإجابتان يصير الجهاز لصاحبها نهائياً، وإذا اختلفتا يطلع من الحساب وينسأل من جديد.
        وكل دخول بحساب المدير الأكبر على جهاز له صاحب يتحوّل تلقائياً لحسابه.
      </p>

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> جاري التحميل…</div>
      ) : error ? (
        <p className="text-sm text-rose-700">{error}</p>
      ) : !data || data.devices.length === 0 ? (
        <p className="text-sm text-gray-500">ما في أجهزة جاوبت بعد.</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            {data.devices.map((device, index) => {
              const state = stateText(device)
              return (
                <div key={device.id} className="rounded-xl border border-gray-200 bg-white p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="font-bold text-gray-800">{deviceLabel(device.user_agent)} #{index + 1}</span>
                    <button
                      type="button"
                      disabled={busyId === device.id}
                      onClick={() => void reset(device)}
                      className="inline-flex items-center gap-1 rounded-lg border border-gray-300 px-2 py-1 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      {busyId === device.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                      أعد السؤال
                    </button>
                  </div>
                  <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-bold ${state.tone}`}>{state.text}</span>
                  <p className="mt-2 text-xs text-gray-500">
                    آخر حساب عليه: {name(device.last_signed_in_user_id)} · آخر ظهور: {formatWhen(device.last_seen_at)}
                  </p>
                </div>
              )
            })}
          </div>

          {data.log.length > 0 && (
            <details className="mt-4">
              <summary className="cursor-pointer text-sm font-semibold text-gray-700">سجل الإجابات ({data.log.length})</summary>
              <ul className="mt-2 space-y-1 text-xs text-gray-700">
                {data.log.map(row => (
                  <li key={row.id} className="flex flex-wrap gap-x-2">
                    <span className="text-gray-400">{formatWhen(row.created_at)}</span>
                    <span>{row.device_id ? `جهاز #${deviceNumber.get(row.device_id) ?? '?'}` : ''}</span>
                    <span>{eventText(row)}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  )
}
