'use client'

/**
 * «مين أنت؟» لأجهزة حساب المدير الأكبر (طلب المالك 10 ديسمبر 2026).
 *
 * يعمل فقط إذا كان الداخل بالحساب المشترك القديم admin@yasminalsh.com (تعديل المالك 13 ديسمبر 2026)؛
 * باقي حسابات الأدمن وباقي الحسابات ما تنسأل. لا يعمل على تابلت الورشة ولا إيباد الاستقبال
 * (تلك لها شاشتها WorkshopIdentityGate). السؤال الثاني للتأكيد يطلع أيضاً من الحساب المشترك فقط.
 *
 *  • السؤال يطلع مرة باليوم على الأكثر. الإجابة الأولى تحوّل الجهاز فوراً لحساب المختار (تعديل المالك
 *    10 ديسمبر 2026)، والثانية بيوم آخر للتأكيد: تطابقتا ⇒ الجهاز لصاحبه نهائياً؛ اختلفتا ⇒ يخرج الحساب
 *    من الجهاز (إن لم يكن admin) ويُعاد السؤال مرتين من جديد.
 *  • كل دخول بحساب admin على جهاز له صاحب يتحوّل تلقائياً لحساب صاحبه (جلسة جديدة، ثم إعادة تحميل).
 *    إذا صاحبه هو نفس الحساب الداخل (المدير ابو خالد على حسابه) لا يتغير شيء.
 *  • صفحة إدارة العمال لا يُعرض فوقها السؤال (حتى يمكن تسجيل إيباد استقبال جديد منها)، لكن التحويل
 *    لجهاز معتمد يحدث فيها أيضاً.
 *
 * الخادم: src/app/api/admin-identity/route.ts — الخيارات: src/lib/admin-identity.ts
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { Loader2, UserRound } from 'lucide-react'
import toast from 'react-hot-toast'
import { supabase } from '@/lib/supabase'
import { useAuthStore, type AuthUser } from '@/store/authStore'
import { invalidateStaffPermissionsCache } from '@/hooks/useWorkerPermissions'
import {
  beginWorkshopIdentitySwitch,
  endWorkshopIdentitySwitch,
  readStoredDevice,
} from '@/lib/workshop-device-client'
import { ADMIN_DEVICE_STORAGE_KEY, SHARED_ADMIN_ACCOUNT_ID, type AdminIdentityOption } from '@/lib/admin-identity'

const API = '/api/admin-identity/'
const USER_STORAGE_KEYS = ['yasmin-auth-user', 'yasmin-staff-permissions-cache-v2', 'yasmin-assistant-last-v1']

const CARD_COLORS = [
  'from-sky-500 to-indigo-600',
  'from-emerald-500 to-teal-600',
  'from-pink-500 to-rose-600',
  'from-amber-500 to-orange-600',
  'from-violet-500 to-purple-600',
]

function readDeviceKey(): string | null {
  try {
    const existing = window.localStorage.getItem(ADMIN_DEVICE_STORAGE_KEY)
    return existing && /^[A-Za-z0-9_-]{43}$/.test(existing) ? existing : null
  } catch {
    return null
  }
}

function readOrCreateDeviceKey(): string | null {
  try {
    const existing = readDeviceKey()
    if (existing) return existing
    const bytes = new Uint8Array(32)
    crypto.getRandomValues(bytes)
    const key = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    window.localStorage.setItem(ADMIN_DEVICE_STORAGE_KEY, key)
    return key
  } catch {
    return null
  }
}

interface AdminIdentityResponse {
  ok: true
  state?: 'ask' | 'switch' | 'none' | 'provisional' | 'confirmed' | 'mismatch'
  needs_switch?: boolean
  sign_out?: boolean
  owner?: { id: string; name: string }
  options?: AdminIdentityOption[]
  token_hash?: string
  user?: AuthUser
}

async function call(body: Record<string, unknown>): Promise<AdminIdentityResponse | null> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) return null
  const response = await fetch(API, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => null)
  return response.ok && data?.ok ? (data as AdminIdentityResponse) : null
}

export default function AdminIdentityQuestion() {
  const pathname = usePathname()
  const user = useAuthStore(state => state.user)
  // تعديل المالك 13 ديسمبر 2026: الشاشة للحساب المشترك القديم فقط (admin@yasminalsh.com)
  const isSharedAdmin = user?.role === 'admin' && user?.id === SHARED_ADMIN_ACCOUNT_ID
  const userId = user?.id ?? null

  const [options, setOptions] = useState<AdminIdentityOption[]>([])
  const [asking, setAsking] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [switchingTo, setSwitchingTo] = useState<string | null>(null)
  const keyRef = useRef<string | null>(null)
  const switchStartedRef = useRef(false)

  const switchToOwner = useCallback(async (ownerName: string) => {
    const key = keyRef.current
    if (!key || switchStartedRef.current) return
    switchStartedRef.current = true
    setAsking(false)
    setSwitchingTo(ownerName || '…')

    const result = await call({ action: 'switch', device_key: key }).catch(() => null)
    if (!result?.token_hash || !result.user) {
      switchStartedRef.current = false
      setSwitchingTo(null)
      toast.error('ما زبط التحويل للحساب، رح نجرب بالمرة الجاية')
      return
    }

    beginWorkshopIdentitySwitch()
    try {
      const { data: { session } } = await supabase.auth.getSession()
      // الحساب المشترك يخرج من هذا الجهاز فقط (scope local) — باقي الأجهزة لا تتأثر
      if (session) await supabase.auth.signOut({ scope: 'local' })
      const { error } = await supabase.auth.verifyOtp({ token_hash: result.token_hash, type: 'magiclink' })
      if (error) throw error
      USER_STORAGE_KEYS.forEach(storageKey => window.localStorage.removeItem(storageKey))
      invalidateStaffPermissionsCache()
      const { data: { session: fresh } } = await supabase.auth.getSession()
      if (!fresh || fresh.user.id !== result.user.id) throw new Error('session mismatch')
      const nextUser: AuthUser = { ...result.user, token: fresh.access_token }
      useAuthStore.getState().setUserWithTimestamp(nextUser)
      useAuthStore.getState().invalidateDataCaches()
      window.location.replace('/dashboard/')
    } catch (error) {
      console.error('مين أنت؟ (أجهزة المدير): التحويل فشل', error)
      endWorkshopIdentitySwitch()
      window.location.replace('/login/')
    }
  }, [])

  // الإجابتان اختلفتا والجهاز على حساب ليس admin: يخرج هذا الحساب من هذا الجهاز فقط
  const signOutHere = useCallback(async () => {
    beginWorkshopIdentitySwitch()
    try {
      await supabase.auth.signOut({ scope: 'local' })
    } catch { /* نكمل للخروج على أي حال */ }
    USER_STORAGE_KEYS.forEach(storageKey => window.localStorage.removeItem(storageKey))
    invalidateStaffPermissionsCache()
    useAuthStore.setState({ user: null, lastVerifiedAt: null })
    window.location.replace('/login/')
  }, [])

  useEffect(() => {
    if (!userId || !isSharedAdmin) return
    if (readStoredDevice()) return // تابلت الورشة / إيباد الاستقبال: لها شاشتها
    const key = readOrCreateDeviceKey()
    if (!key) return
    keyRef.current = key
    let cancelled = false

    void call({ action: 'status', device_key: key })
      .then(result => {
        if (cancelled || !result) return
        if (Array.isArray(result.options)) setOptions(result.options)
        if (result.state === 'switch') {
          void switchToOwner(String(result.owner?.name ?? ''))
        } else {
          setAsking(result.state === 'ask')
        }
      })
      .catch(() => undefined)

    return () => { cancelled = true }
  }, [isSharedAdmin, userId, switchToOwner])

  const answer = async (option: AdminIdentityOption) => {
    const key = keyRef.current
    if (!key || busyId) return
    setBusyId(option.id)
    try {
      const result = await call({ action: 'answer', device_key: key, user_id: option.id })
      if (!result) {
        toast.error('ما زبط الاتصال، جرّب مرة ثانية')
        return
      }
      setAsking(false)
      if ((result.state === 'provisional' || result.state === 'confirmed') && result.needs_switch) {
        void switchToOwner(String(result.owner?.name ?? option.name))
      } else if (result.state === 'mismatch') {
        toast.error('الإجابة ما طابقت المرة الماضية، رح ننسأل من جديد')
        if (result.sign_out) await signOutHere()
      } else {
        toast.success(`شكراً ${option.name}`)
      }
    } catch {
      toast.error('ما زبط الاتصال، جرّب مرة ثانية')
    } finally {
      setBusyId(null)
    }
  }

  if (switchingTo) {
    return (
      <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-slate-900/80 p-6 backdrop-blur-sm" dir="rtl">
        <div className="flex flex-col items-center gap-3 rounded-3xl bg-white px-8 py-7 text-center shadow-2xl">
          <Loader2 className="h-8 w-8 animate-spin text-pink-600" />
          <p className="text-lg font-bold text-gray-900">جاري التحويل لحساب {switchingTo}…</p>
        </div>
      </div>
    )
  }

  if (!asking || options.length === 0 || pathname?.startsWith('/dashboard/workers')) return null

  return (
    <div
      className="fixed inset-0 z-[1100] flex items-center justify-center bg-slate-900/80 p-4 backdrop-blur-sm"
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-identity-title"
    >
      <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl">
        <div className="mb-5 flex flex-col items-center gap-2 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-pink-100 text-pink-600">
            <UserRound className="h-7 w-7" />
          </div>
          <h2 id="admin-identity-title" className="text-2xl font-extrabold text-gray-900">مين أنت؟</h2>
          <p className="text-sm leading-6 text-gray-600">اختر اسمك ليصير هذا الجهاز على حسابك</p>
        </div>

        <div className="grid grid-cols-1 gap-3">
          {options.map((option, index) => (
            <button
              key={option.id}
              type="button"
              disabled={busyId !== null}
              onClick={() => void answer(option)}
              className={`flex min-h-[56px] items-center justify-center gap-2 rounded-2xl bg-gradient-to-l ${CARD_COLORS[index % CARD_COLORS.length]} px-4 text-lg font-bold text-white shadow-md transition active:scale-[0.98] disabled:opacity-60`}
            >
              {busyId === option.id && <Loader2 className="h-5 w-5 animate-spin" />}
              {option.name}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
