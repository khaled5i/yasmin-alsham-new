'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { CheckCircle, KeyRound, Loader2, Lock, Plus, Tablet, Trash2, XCircle } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import {
  WORKSHOP_DEVICE_CHANGE_EVENT,
  clearStoredDevice,
  mergeDevicePayload,
  readStoredDevice,
  requestWorkshopLock,
  writeStoredDevice,
} from '@/lib/workshop-device-client'

/**
 * «تابلت الورشة — مين أنت؟» داخل إدارة العمال (للمدير الأكبر فقط؛ الصفحة والمسارات تفرضان ذلك).
 *
 *   • تسجيل هذا الجهاز كتابلت ورشة واختيار من يظهر على شاشته.
 *   • إعدادات كل جهاز: طلب الرقم السري، دقائق القفل، الأعضاء، الإلغاء.
 *   • ضبط الأرقام السرية (تعمل فقط إذا شُغّل «طلب الرقم السري» على الجهاز).
 *   • آخر أحداث سجل الهوية.
 *
 * كل العمليات عبر /api/workshop-device/devices و /pins.
 */

interface DeviceMemberRow { user_id: string; full_name: string; display_name: string | null; eligible: boolean }
interface DeviceRow {
  id: string
  name: string
  require_pin: boolean
  idle_lock_minutes: number
  background_lock_minutes: number
  created_at: string
  last_seen_at: string | null
  members: DeviceMemberRow[]
}
interface Candidate {
  user_id: string
  full_name: string
  worker_type: string | null
  has_pin: boolean
  pin_locked_until: string | null
}
interface LogRow {
  id: number
  event: string
  detail: string | null
  created_at: string
  device_name: string | null
  user_name: string | null
  previous_user_name: string | null
  actor_name: string | null
}
interface PanelData { devices: DeviceRow[]; candidates: Candidate[]; log: LogRow[] }

const EVENT_LABELS: Record<string, string> = {
  device_registered: 'تسجيل جهاز',
  device_updated: 'تعديل جهاز',
  device_revoked: 'إلغاء جهاز',
  opened: 'فُتح الموقع',
  select: 'دخول',
  unlock: 'رجوع نفس الشخص',
  pin_failed: 'رقم غلط',
  pin_locked: 'قفل الرقم 5 دقائق',
  locked_idle: 'قفل: بلا لمس',
  locked_background: 'قفل: رجوع بعد غياب',
  locked_manual: 'قفل: زر «بدّل»',
  rejected: 'مرفوض',
  pin_set: 'ضبط رقم سري',
  pin_cleared: 'حذف رقم سري',
}

async function authHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession()
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token ?? ''}` }
}

async function api(path: string, init: { method: string; body?: unknown }) {
  const res = await fetch(path, {
    method: init.method,
    headers: await authHeaders(),
    cache: 'no-store',
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || 'تعذّر تنفيذ الطلب')
  return json
}

function formatWhen(value: string | null): string {
  if (!value) return 'لم يتصل بعد'
  return new Date(value).toLocaleString('ar-SA-u-nu-latn', {
    calendar: 'gregory',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export default function WorkshopDevicePanel() {
  const [data, setData] = useState<PanelData | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [localDeviceId, setLocalDeviceId] = useState<string | null>(null)

  const [showForm, setShowForm] = useState(false)
  const [formName, setFormName] = useState('تابلت الورشة')
  const [formMembers, setFormMembers] = useState<string[]>([])
  const [displayNames, setDisplayNames] = useState<Record<string, string>>({})
  const [formRequirePin, setFormRequirePin] = useState(false)
  const [pinDrafts, setPinDrafts] = useState<Record<string, string>>({})

  const fail = (error: unknown, fallback: string) =>
    setMessage({ type: 'error', text: (error instanceof Error && error.message) || fallback })

  const load = useCallback(async () => {
    try {
      const json = await api('/api/workshop-device/devices/', { method: 'GET' }) as PanelData
      setData(json)
      // أول تحميل: مدراء الورشة مختارون مسبقاً
      setFormMembers(prev => prev.length > 0
        ? prev
        : json.candidates.filter(c => c.worker_type === 'workshop_manager').map(c => c.user_id))
    } catch (error) {
      fail(error, 'تعذّر تحميل أجهزة الورشة')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    setLocalDeviceId(readStoredDevice()?.id ?? null)
    void load()
  }, [load])

  const candidateName = useMemo(() => {
    const map = new Map<string, string>()
    data?.candidates.forEach(c => map.set(c.user_id, c.full_name))
    return map
  }, [data])

  /** من له بطاقة على أي جهاز (لهم تُضبط الأرقام). */
  const pinPeople = useMemo(() => {
    if (!data) return []
    const ids = new Set(data.devices.flatMap(d => d.members.map(m => m.user_id)))
    return data.candidates.filter(c => ids.has(c.user_id))
  }, [data])

  const anyDeviceRequiresPin = !!data?.devices.some(d => d.require_pin)

  const toggleMember = (userId: string) => {
    setFormMembers(prev => prev.includes(userId) ? prev.filter(id => id !== userId) : [...prev, userId])
  }

  const registerThisDevice = async () => {
    if (!formName.trim() || formMembers.length === 0) {
      setMessage({ type: 'error', text: 'اكتب اسم الجهاز واختر من يظهر على شاشته' })
      return
    }
    const ok = confirm(
      'تسجيل هذا الجهاز كتابلت الورشة؟\n\n' +
      '• سيسأل «مين أنت؟» عند كل فتح للموقع وبعد أي غياب.\n' +
      '• من يمسكه يدخل باسم أي واحد من المختارين' + (formRequirePin ? ' بعد رقمه السري.' : ' بلا كلمة مرور.') + '\n' +
      '• حسابك أنت يخرج من هذا الجهاز عند أول اختيار.\n\n' +
      'سجّله فقط إذا كنت تمسك تابلت الورشة نفسه الآن، لا جوالك ولا كمبيوترك.'
    )
    if (!ok) return

    setBusy('register')
    setMessage(null)
    try {
      const members = formMembers.map(userId => ({
        user_id: userId,
        display_name: (displayNames[userId] ?? '').trim() || null,
      }))
      const json = await api('/api/workshop-device/devices/', {
        method: 'POST',
        body: { name: formName.trim(), members, require_pin: formRequirePin },
      })
      const pinSet = new Set(data?.candidates.filter(c => c.has_pin).map(c => c.user_id))
      writeStoredDevice(mergeDevicePayload(json.token, {
        ...json.device,
        members: members.map(m => ({
          id: m.user_id,
          name: m.display_name || candidateName.get(m.user_id) || '—',
          has_pin: pinSet.has(m.user_id),
        })),
      }))
      window.dispatchEvent(new Event(WORKSHOP_DEVICE_CHANGE_EVENT))
      setLocalDeviceId(json.device.id)
      setShowForm(false)
      setMessage({
        type: 'success',
        text: 'تم تسجيل هذا الجهاز. اضغط «اقفل الآن وجرّب» لترى شاشة «مين أنت؟»، وستظهر تلقائياً عند كل فتح قادم.',
      })
      await load()
    } catch (error) {
      fail(error, 'فشل تسجيل الجهاز')
    } finally {
      setBusy(null)
    }
  }

  const patchDevice = async (device: DeviceRow, changes: Record<string, unknown>, okText: string) => {
    setBusy(device.id)
    setMessage(null)
    try {
      await api('/api/workshop-device/devices/', { method: 'PATCH', body: { id: device.id, ...changes } })
      setMessage({ type: 'success', text: okText })
      await load()
    } catch (error) {
      fail(error, 'فشل تحديث الجهاز')
    } finally {
      setBusy(null)
    }
  }

  const revokeDevice = async (device: DeviceRow) => {
    if (!confirm(`إلغاء «${device.name}»؟ يرجع جهازاً عادياً بلا شاشة «مين أنت؟»، ويبقى سجله.`)) return
    setBusy(device.id)
    setMessage(null)
    try {
      await api(`/api/workshop-device/devices/?id=${encodeURIComponent(device.id)}`, { method: 'DELETE' })
      if (device.id === localDeviceId) {
        clearStoredDevice()
        window.dispatchEvent(new Event(WORKSHOP_DEVICE_CHANGE_EVENT))
        setLocalDeviceId(null)
      }
      setMessage({ type: 'success', text: `تم إلغاء «${device.name}»` })
      await load()
    } catch (error) {
      fail(error, 'فشل إلغاء الجهاز')
    } finally {
      setBusy(null)
    }
  }

  const savePin = async (person: Candidate) => {
    const pin = pinDrafts[person.user_id] ?? ''
    if (!/^[0-9]{4}$/.test(pin)) {
      setMessage({ type: 'error', text: 'الرقم السري 4 أرقام بالضبط' })
      return
    }
    setBusy(`pin-${person.user_id}`)
    setMessage(null)
    try {
      await api('/api/workshop-device/pins/', { method: 'POST', body: { user_id: person.user_id, pin } })
      setPinDrafts(prev => ({ ...prev, [person.user_id]: '' }))
      setMessage({ type: 'success', text: `تم حفظ الرقم السري لـ ${person.full_name}. بلّغه به، فهو لا يُعرض مرة ثانية.` })
      await load()
    } catch (error) {
      fail(error, 'فشل حفظ الرقم السري')
    } finally {
      setBusy(null)
    }
  }

  const clearPin = async (person: Candidate) => {
    if (!confirm(`حذف الرقم السري لـ ${person.full_name}؟`)) return
    setBusy(`pin-${person.user_id}`)
    setMessage(null)
    try {
      await api(`/api/workshop-device/pins/?user_id=${encodeURIComponent(person.user_id)}`, { method: 'DELETE' })
      setMessage({ type: 'success', text: `تم حذف الرقم السري لـ ${person.full_name}` })
      await load()
    } catch (error) {
      fail(error, 'فشل حذف الرقم السري')
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="mb-8 rounded-2xl border border-sky-200 bg-white/80 p-4 backdrop-blur-sm sm:p-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Tablet className="h-6 w-6 text-sky-600" />
          <h2 className="text-lg font-bold text-gray-800">تابلت الورشة — «مين أنت؟»</h2>
        </div>
        {!localDeviceId && !loading && data && (
          <button
            type="button"
            onClick={() => { setShowForm(v => !v); setMessage(null) }}
            className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-l from-sky-500 to-sky-600 px-4 py-2 text-sm font-bold text-white shadow-sm transition hover:from-sky-600 hover:to-sky-700"
          >
            <Plus className="h-4 w-4" />
            <span>سجّل هذا الجهاز كتابلت الورشة</span>
          </button>
        )}
      </div>
      <p className="mb-4 text-xs leading-5 text-gray-600">
        التابلت المشترك يسأل «مين أنت؟» عند كل فتح، وبعد دقيقتين بالخلفية، وبعد 5 دقائق بلا لمس، ومن زر «بدّل».
        الاختيار يبدّل الحساب فعلياً، فكل اختبار وكل حركة تُسجَّل باسم صاحبها. الجوالات لا تتأثر.
      </p>

      {message && (
        <div
          className={`mb-4 flex items-start gap-2 rounded-lg border p-3 text-sm ${message.type === 'success'
            ? 'border-green-200 bg-green-50 text-green-800'
            : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {message.type === 'success'
            ? <CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-green-600" />
            : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />}
          <span>{message.text}</span>
        </div>
      )}

      {localDeviceId && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          <span className="font-semibold">هذا الجهاز الذي تستعمله الآن مسجّل كتابلت ورشة.</span>
          <button
            type="button"
            onClick={() => requestWorkshopLock('manual')}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 font-bold text-white hover:bg-emerald-700"
          >
            <Lock className="h-4 w-4" />
            اقفل الآن وجرّب
          </button>
        </div>
      )}

      {showForm && data && (
        <div className="mb-5 space-y-4 rounded-xl border border-sky-100 bg-sky-50/50 p-4">
          <div>
            <label className="mb-2 block text-sm font-medium text-gray-700">اسم الجهاز</label>
            <input
              type="text"
              value={formName}
              maxLength={60}
              onChange={e => setFormName(e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-4 py-3 focus:border-transparent focus:ring-2 focus:ring-sky-500 sm:max-w-sm"
            />
          </div>
          <div>
            <p className="mb-2 text-sm font-medium text-gray-700">
              من يظهر على الشاشة؟ <span className="font-normal text-gray-500">(الاسم على البطاقة يمكن تغييره، مثلاً «أرمان»)</span>
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {data.candidates.map(candidate => {
                const checked = formMembers.includes(candidate.user_id)
                return (
                  <div
                    key={candidate.user_id}
                    className={`flex items-center gap-3 rounded-lg border px-3 py-2 ${checked ? 'border-sky-300 bg-white' : 'border-gray-200 bg-white/60'}`}
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleMember(candidate.user_id)}
                        className="h-5 w-5 rounded border-gray-300 text-sky-600"
                      />
                      <span className="truncate text-sm font-semibold text-gray-800">{candidate.full_name}</span>
                    </label>
                    {checked && (
                      <input
                        type="text"
                        placeholder="الاسم على البطاقة"
                        maxLength={40}
                        value={displayNames[candidate.user_id] ?? ''}
                        onChange={e => setDisplayNames(prev => ({ ...prev, [candidate.user_id]: e.target.value }))}
                        className="w-36 rounded-md border border-gray-300 px-2 py-1.5 text-sm focus:border-transparent focus:ring-2 focus:ring-sky-500"
                      />
                    )}
                  </div>
                )
              })}
            </div>
          </div>
          <label className="flex cursor-pointer items-start gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={formRequirePin}
              onChange={e => setFormRequirePin(e.target.checked)}
              className="mt-0.5 h-5 w-5 rounded border-gray-300 text-sky-600"
            />
            <span>
              <span className="font-semibold">طلب رقم سري من 4 أرقام بعد اختيار الاسم</span>
              <span className="block text-xs text-gray-500">مطفأ: الضغط على الاسم يكفي. يمكن تشغيله لاحقاً من هنا بعد ضبط الأرقام.</span>
            </span>
          </label>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={registerThisDevice}
              disabled={busy === 'register'}
              className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === 'register' && <Loader2 className="h-4 w-4 animate-spin" />}
              سجّل هذا الجهاز
            </button>
            <button type="button" onClick={() => setShowForm(false)} className="btn-secondary px-5 py-2.5 text-sm">
              إلغاء
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-sm text-gray-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>جاري التحميل...</span>
        </div>
      ) : data && (
        <>
          {data.devices.length === 0 ? (
            <p className="rounded-xl border border-dashed border-gray-300 p-4 text-sm text-gray-500">
              لا يوجد جهاز مسجّل بعد. افتح هذه الصفحة من تابلت الورشة نفسه واضغط «سجّل هذا الجهاز كتابلت الورشة».
            </p>
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {data.devices.map(device => (
                <div key={device.id} className="rounded-xl border border-gray-200 bg-white p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate font-bold text-gray-800">{device.name}</h3>
                        {device.id === localDeviceId && (
                          <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white">هذا الجهاز</span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-gray-500">آخر اتصال: {formatWhen(device.last_seen_at)}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => revokeDevice(device)}
                      disabled={busy === device.id}
                      title="إلغاء الجهاز"
                      className="shrink-0 rounded-lg border border-red-200 px-3 py-2 text-red-600 transition hover:bg-red-50 disabled:opacity-50"
                    >
                      {busy === device.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    </button>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {device.members.map(member => (
                      <span
                        key={member.user_id}
                        className={`rounded-full px-2.5 py-1 text-xs font-bold ${member.eligible ? 'bg-sky-100 text-sky-800' : 'bg-gray-100 text-gray-400 line-through'}`}
                        title={member.eligible ? member.full_name : 'حساب موقوف: لا يظهر على الشاشة'}
                      >
                        {member.display_name || member.full_name}
                      </span>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-gray-100 pt-3 text-sm text-gray-700">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={device.require_pin}
                        disabled={busy === device.id}
                        onChange={e => patchDevice(
                          device,
                          { require_pin: e.target.checked },
                          e.target.checked ? 'صار الجهاز يطلب الرقم السري. تأكد أن لكل اسم رقماً مضبوطاً.' : 'صار الجهاز يكتفي بالاسم.'
                        )}
                        className="h-5 w-5 rounded border-gray-300 text-sky-600"
                      />
                      <span className="font-semibold">يطلب رقماً سرياً</span>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <span>قفل بلا لمس</span>
                      <select
                        value={device.idle_lock_minutes}
                        disabled={busy === device.id}
                        onChange={e => patchDevice(device, { idle_lock_minutes: Number(e.target.value) }, 'تم تحديث مدة القفل')}
                        className="rounded-md border border-gray-300 px-2 py-1 text-sm"
                      >
                        {[...new Set([2, 3, 5, 10, 15, 30, device.idle_lock_minutes])].sort((a, b) => a - b).map(m => (
                          <option key={m} value={m}>{m} د</option>
                        ))}
                      </select>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <span>قفل بعد غياب</span>
                      <select
                        value={device.background_lock_minutes}
                        disabled={busy === device.id}
                        onChange={e => patchDevice(device, { background_lock_minutes: Number(e.target.value) }, 'تم تحديث مدة القفل')}
                        className="rounded-md border border-gray-300 px-2 py-1 text-sm"
                      >
                        {[...new Set([1, 2, 3, 5, 10, device.background_lock_minutes])].sort((a, b) => a - b).map(m => (
                          <option key={m} value={m}>{m} د</option>
                        ))}
                      </select>
                    </label>
                  </div>
                </div>
              ))}
            </div>
          )}

          {pinPeople.length > 0 && (
            <details className="mt-4 rounded-xl border border-gray-200 bg-white p-4" open={anyDeviceRequiresPin}>
              <summary className="flex cursor-pointer items-center gap-2 text-sm font-bold text-gray-800">
                <KeyRound className="h-4 w-4 text-sky-600" />
                الأرقام السرية
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${anyDeviceRequiresPin ? 'bg-sky-600 text-white' : 'bg-gray-100 text-gray-500'}`}>
                  {anyDeviceRequiresPin ? 'مطلوبة' : 'مطفأة الآن'}
                </span>
              </summary>
              <p className="mt-2 text-xs leading-5 text-gray-500">
                4 أرقام لكل شخص. لا تُعرض بعد الحفظ. 5 محاولات غلط تقفل الاسم 5 دقائق وتظهر في السجل تحت.
              </p>
              <div className="mt-3 space-y-2">
                {pinPeople.map(person => (
                  <div key={person.user_id} className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-100 px-3 py-2">
                    <span className="min-w-[6rem] flex-1 text-sm font-semibold text-gray-800">{person.full_name}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${person.pin_locked_until ? 'bg-red-100 text-red-700' : person.has_pin ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-800'}`}>
                      {person.pin_locked_until ? 'مقفول مؤقتاً' : person.has_pin ? 'مضبوط' : 'بلا رقم'}
                    </span>
                    <input
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      dir="ltr"
                      maxLength={4}
                      placeholder="••••"
                      value={pinDrafts[person.user_id] ?? ''}
                      onChange={e => setPinDrafts(prev => ({ ...prev, [person.user_id]: e.target.value.replace(/\D/g, '').slice(0, 4) }))}
                      className="w-24 rounded-md border border-gray-300 px-3 py-1.5 text-center text-base tracking-widest focus:border-transparent focus:ring-2 focus:ring-sky-500"
                    />
                    <button
                      type="button"
                      onClick={() => savePin(person)}
                      disabled={busy === `pin-${person.user_id}`}
                      className="rounded-md bg-sky-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-sky-700 disabled:opacity-50"
                    >
                      {person.has_pin ? 'تغيير' : 'حفظ'}
                    </button>
                    {person.has_pin && (
                      <button
                        type="button"
                        onClick={() => clearPin(person)}
                        disabled={busy === `pin-${person.user_id}`}
                        className="rounded-md border border-red-200 px-3 py-1.5 text-sm font-bold text-red-600 hover:bg-red-50 disabled:opacity-50"
                      >
                        حذف
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </details>
          )}

          {data.log.length > 0 && (
            <details className="mt-4 rounded-xl border border-gray-200 bg-white p-4">
              <summary className="cursor-pointer text-sm font-bold text-gray-800">سجل الهوية — آخر {data.log.length} حدثاً</summary>
              <div className="mt-3 max-h-80 overflow-y-auto">
                <table className="w-full text-right text-xs">
                  <tbody>
                    {data.log.map(row => (
                      <tr key={row.id} className="border-t border-gray-100">
                        <td className="whitespace-nowrap py-1.5 pl-3 text-gray-500">{formatWhen(row.created_at)}</td>
                        <td className="py-1.5 pl-3 font-semibold text-gray-800">{EVENT_LABELS[row.event] ?? row.event}</td>
                        <td className="py-1.5 pl-3 text-gray-700">
                          {row.user_name ?? row.actor_name ?? '—'}
                          {row.previous_user_name && row.previous_user_name !== row.user_name ? ` (بعد ${row.previous_user_name})` : ''}
                        </td>
                        <td className="py-1.5 text-gray-400">{row.device_name ?? ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </>
      )}
    </section>
  )
}
