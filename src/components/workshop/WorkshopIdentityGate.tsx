'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ArrowRight, Delete, Loader2, Lock, Repeat } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuthStore, type AuthUser } from '@/store/authStore'
import { invalidateStaffPermissionsCache } from '@/hooks/useWorkerPermissions'
import { useTranslation } from '@/hooks/useTranslation'
import {
  WORKSHOP_DEVICE_CHANGE_EVENT,
  WORKSHOP_LOCK_EVENT,
  beginWorkshopIdentitySwitch,
  clearIdentity,
  clearStoredDevice,
  endWorkshopIdentitySwitch,
  fetchDeviceStatus,
  readIdentity,
  readMemberLanguage,
  readStoredDevice,
  reportWorkshopLock,
  requestIdentitySwitch,
  writeIdentity,
  writeMemberLanguage,
  writeStoredDevice,
  type StoredWorkshopDevice,
  type WorkshopLockReason,
  type WorkshopMemberCard,
} from '@/lib/workshop-device-client'

/**
 * «مين أنت؟» — بوابة الهوية على تابلت الورشة المشترك (المرحلة 1 من docs/quality-supervisor/PLAN.md).
 * ونفسها على إيبادَي الاستقبال (kind = 'reception') بسؤال «مين عم يستخدم الإيباد؟»: المدير ابو خالد
 * ووليد وعبد الرحمن، كل واحد يرجع لحسابه.
 *
 * تعمل فقط على جهاز سجّله المالك كتابلت ورشة (رمز في localStorage). على أي جهاز آخر تمرّر
 * أبناءها كما هم ولا تتصل بالخادم.
 *
 * متى تظهر الشاشة:
 *   • عند فتح الموقع (تبويب جديد، أو رجوع بعد غياب أطول من مهلة الخلفية).
 *   • عند الرجوع بعد أن بقي الموقع بالخلفية أو الشاشة مطفأة «مهلة الخلفية» (دقيقتان).
 *   • بعد «مهلة الخمول» بلا لمس (5 دقائق).
 *   • من زر «بدّل» الظاهر دائماً.
 *
 * ماذا يحدث عند الاختيار:
 *   • نفس الشخص الداخل: تحقق وتسجيل فقط، والصفحة تبقى كما تركها (اختبار مفتوح لا يضيع).
 *   • شخص آخر: تُفكّ الصفحة كلها، يخرج الحساب السابق من هذا الجهاز فقط
 *     (signOut scope local، فلا يخرج من جواله)، تدخل جلسة المختار، تُمسح مخازن السابق،
 *     ثم تُركَّب الصفحة من جديد باسم المختار.
 *
 * البوابة تحيط بـ DashboardSessionBoundary: عند القفل الأول لا يُركَّب شيء تحتها، فلا يظهر
 * شيء من بيانات السابق، ولا يحوّل فاحص الجلسة إلى صفحة الدخول إن لم تكن هناك جلسة.
 */

const USER_STORAGE_KEYS = ['yasmin-auth-user', 'yasmin-staff-permissions-cache-v2', 'yasmin-assistant-last-v1']
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll'] as const
const IDLE_CHECK_MS = 5_000
const ACTIVITY_PERSIST_MS = 3_000

const CARD_COLORS = [
  'from-pink-500 to-rose-600',
  'from-sky-500 to-indigo-600',
  'from-emerald-500 to-teal-600',
  'from-amber-500 to-orange-600',
  'from-violet-500 to-purple-600',
  'from-cyan-500 to-blue-600',
  'from-lime-500 to-green-600',
  'from-fuchsia-500 to-pink-600',
]

interface CurrentIdentity { id: string; name: string }

export default function WorkshopIdentityGate({ children }: { children: React.ReactNode }) {
  const { tr, language, changeLanguage } = useTranslation()
  const languageRef = useRef(language)
  languageRef.current = language

  const [device, setDevice] = useState<StoredWorkshopDevice | null>(null)
  const [locked, setLocked] = useState(false)
  const [childrenMounted, setChildrenMounted] = useState(true)
  const [epoch, setEpoch] = useState(0)
  const [current, setCurrent] = useState<CurrentIdentity | null>(null)
  const [pinFor, setPinFor] = useState<WorkshopMemberCard | null>(null)
  const [pin, setPin] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const deviceRef = useRef<StoredWorkshopDevice | null>(null)
  const lockedRef = useRef(false)
  const currentRef = useRef<CurrentIdentity | null>(null)
  /** المستخدم الذي رُكّبت الصفحة الحالية باسمه (null = لا صفحة مركّبة أو غير معروف). */
  const shownUserIdRef = useRef<string | null>(null)
  const lockReasonRef = useRef<WorkshopLockReason>('open')
  const lastActiveRef = useRef(Date.now())
  const lastPersistRef = useRef(0)
  const hiddenAtRef = useRef(0)
  const busyRef = useRef(false)
  const firstCardRef = useRef<HTMLButtonElement | null>(null)

  const applyDevice = useCallback((next: StoredWorkshopDevice | null) => {
    deviceRef.current = next
    setDevice(next)
  }, [])

  const applyCurrent = useCallback((next: CurrentIdentity | null) => {
    currentRef.current = next
    setCurrent(next)
  }, [])

  const lock = useCallback((reason: WorkshopLockReason, awaySeconds?: number) => {
    const stored = deviceRef.current
    if (!stored || lockedRef.current) return
    // اللغة التي كان يستعملها من يغادر الآن تبقى له عند رجوعه
    if (currentRef.current) writeMemberLanguage(currentRef.current.id, languageRef.current)
    lockedRef.current = true
    lockReasonRef.current = reason
    clearIdentity()
    setPinFor(null)
    setPin('')
    setMessage(null)
    setLocked(true)
    if (reason === 'idle' || reason === 'background' || reason === 'manual') {
      reportWorkshopLock({
        token: stored.token,
        event: `locked_${reason}`,
        userId: currentRef.current?.id ?? null,
        awaySeconds,
      })
    }
  }, [])

  /** الجهاز أُلغي من لوحة المالك: يرجع جهازاً عادياً. */
  const releaseDevice = useCallback(() => {
    clearStoredDevice()
    lockedRef.current = false
    shownUserIdRef.current = null
    applyDevice(null)
    applyCurrent(null)
    setLocked(false)
    setChildrenMounted(true)
  }, [applyCurrent, applyDevice])

  // ── عند الفتح: هل هذا تابلت ورشة؟ وهل تُعرض الشاشة؟ (قبل أول رسم) ─────────
  useLayoutEffect(() => {
    const stored = readStoredDevice()
    if (!stored) return
    applyDevice(stored)

    const identity = readIdentity()
    const fresh = !!identity && Date.now() - identity.lastActiveAt < stored.backgroundMinutes * 60_000
    if (identity && fresh) {
      // إعادة تحميل أثناء العمل: لا نسأل من جديد
      applyCurrent({ id: identity.userId, name: identity.name })
      shownUserIdRef.current = identity.userId
      lastActiveRef.current = Date.now()
      return
    }
    lockedRef.current = true
    lockReasonRef.current = 'open'
    clearIdentity()
    setLocked(true)
    setChildrenMounted(false)
  }, [applyCurrent, applyDevice])

  // ── بعد الفتح: تحقق أن الجلسة لصاحب السجل، وحدّث إعدادات الجهاز من الخادم ──
  useEffect(() => {
    const stored = deviceRef.current
    if (!stored) return
    let cancelled = false

    void (async () => {
      const { data: { session } } = await supabase.auth.getSession()
      const sessionUserId = session?.user?.id ?? null
      if (cancelled) return

      if (!lockedRef.current && shownUserIdRef.current && sessionUserId !== shownUserIdRef.current) {
        // السجل يقول فلان والجلسة لغيره (أو لا جلسة): لا نصدّق السجل
        shownUserIdRef.current = null
        applyCurrent(null)
        setChildrenMounted(false)
        lock('open')
      }

      const result = await fetchDeviceStatus(stored.token, {
        opened: lockedRef.current,
        currentUserId: sessionUserId,
      })
      if (cancelled) return
      if (result.state === 'revoked') {
        releaseDevice()
      } else if (result.state === 'ok') {
        writeStoredDevice(result.device)
        applyDevice(result.device)
      }
    })()

    return () => { cancelled = true }
  }, [applyCurrent, applyDevice, lock, releaseDevice])

  // ── لوحة المالك سجّلت هذا الجهاز أو ألغته، أو طُلب القفل الآن ───────────────
  useEffect(() => {
    const onDeviceChange = () => {
      const stored = readStoredDevice()
      if (!stored) {
        if (deviceRef.current) releaseDevice()
        return
      }
      lastActiveRef.current = Date.now()
      applyDevice(stored)
    }
    const onLockRequest = (event: Event) => {
      const reason = (event as CustomEvent).detail as WorkshopLockReason | undefined
      lock(reason ?? 'manual')
    }
    window.addEventListener(WORKSHOP_DEVICE_CHANGE_EVENT, onDeviceChange)
    window.addEventListener(WORKSHOP_LOCK_EVENT, onLockRequest)
    return () => {
      window.removeEventListener(WORKSHOP_DEVICE_CHANGE_EVENT, onDeviceChange)
      window.removeEventListener(WORKSHOP_LOCK_EVENT, onLockRequest)
    }
  }, [applyDevice, lock, releaseDevice])

  // ── تغيير اللغة أثناء العمل يُحفظ لصاحبه فوراً ───────────────────────────────
  useEffect(() => {
    const onLanguageChange = (event: Event) => {
      const who = currentRef.current
      if (!deviceRef.current || !who || lockedRef.current) return
      writeMemberLanguage(who.id, (event as CustomEvent).detail)
    }
    window.addEventListener('dashboard-language-change', onLanguageChange)
    return () => window.removeEventListener('dashboard-language-change', onLanguageChange)
  }, [])

  // ── الخمول والخلفية ──────────────────────────────────────────────────────────
  const idleMinutes = device?.idleMinutes ?? 0
  const backgroundMinutes = device?.backgroundMinutes ?? 0
  useEffect(() => {
    if (!idleMinutes || !backgroundMinutes) return
    const idleMs = idleMinutes * 60_000
    const backgroundMs = backgroundMinutes * 60_000

    const touch = () => {
      if (lockedRef.current) return
      const now = Date.now()
      lastActiveRef.current = now
      const who = currentRef.current
      if (who && now - lastPersistRef.current > ACTIVITY_PERSIST_MS) {
        lastPersistRef.current = now
        writeIdentity({ userId: who.id, name: who.name, lastActiveAt: now })
      }
    }

    const checkIdle = () => {
      if (lockedRef.current || document.visibilityState !== 'visible') return
      const idleFor = Date.now() - lastActiveRef.current
      if (idleFor >= idleMs) lock('idle', idleFor / 1000)
    }

    // لا ننتظر onAppResume (يتأخر ثانيتين ليتجدد الرمز): القفل يجب أن يسبق أي نظرة على الشاشة.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now()
        return
      }
      const hiddenAt = hiddenAtRef.current
      hiddenAtRef.current = 0
      if (lockedRef.current) return
      if (hiddenAt && Date.now() - hiddenAt >= backgroundMs) {
        lock('background', (Date.now() - hiddenAt) / 1000)
        return
      }
      checkIdle()
    }

    ACTIVITY_EVENTS.forEach(name => window.addEventListener(name, touch, { capture: true, passive: true }))
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pageshow', onVisibility)
    const timer = window.setInterval(checkIdle, IDLE_CHECK_MS)

    return () => {
      ACTIVITY_EVENTS.forEach(name => window.removeEventListener(name, touch, { capture: true }))
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pageshow', onVisibility)
      window.clearInterval(timer)
    }
  }, [idleMinutes, backgroundMinutes, lock])

  // التركيز يدخل الشاشة عند القفل حتى لا تبقى لوحة المفاتيح على ما تحتها
  useEffect(() => {
    if (locked && !pinFor) firstCardRef.current?.focus({ preventScroll: true })
  }, [locked, pinFor])

  const failText = useCallback((code: string, extra?: { attemptsLeft?: number | null }) => {
    switch (code) {
      case 'pin_wrong': {
        const left = extra?.attemptsLeft
        return left
          ? tr(`الرقم غلط. باقي ${left} محاولات`, `Wrong PIN. ${left} attempts left`, `पिन गलत है। ${left} मौके बचे हैं`)
          : tr('الرقم غلط', 'Wrong PIN')
      }
      case 'pin_locked':
        return tr('الرقم مقفول 5 دقائق بعد محاولات غلط. راجع المدير', 'PIN locked for 5 minutes after wrong attempts. See the manager.')
      case 'pin_not_set':
        return tr('ما في رقم سري مضبوط لهذا الاسم. راجع المدير', 'No PIN is set for this name. See the manager.')
      case 'not_member':
        return tr('هذا الاسم مو مسموح على هذا الجهاز', 'This name is not allowed on this device')
      default:
        return tr('ما زبط الاتصال، جرّب مرة ثانية', 'Could not connect. Try again.')
    }
  }, [tr])

  const enter = useCallback(async (member: WorkshopMemberCard, enteredPin?: string) => {
    const stored = deviceRef.current
    if (!stored || busyRef.current) return
    busyRef.current = true
    setBusyId(member.id)
    setMessage(null)
    const startedAt = performance.now()

    try {
      const { data: { session } } = await supabase.auth.getSession()
      const sessionUserId = session?.user?.id ?? null
      const needSession = sessionUserId !== member.id
      const needRemount = shownUserIdRef.current !== member.id

      const result = await requestIdentitySwitch({
        token: stored.token,
        userId: member.id,
        pin: enteredPin,
        needSession,
        previousUserId: sessionUserId ?? currentRef.current?.id ?? null,
        reason: lockReasonRef.current,
      })

      if (!result.ok) {
        if (result.code === 'device_unknown') {
          releaseDevice()
          return
        }
        setPin('')
        setMessage(failText(result.code, result.code === 'pin_wrong' ? { attemptsLeft: result.attemptsLeft } : undefined))
        if (result.code !== 'pin_wrong') setPinFor(null)
        return
      }

      const identity: CurrentIdentity = { id: member.id, name: result.cardName || member.name }

      if (needSession || needRemount) {
        beginWorkshopIdentitySwitch()
        try {
          // 1) لا شيء من صفحة السابق يبقى مركّباً أثناء تبديل الجلسة
          flushSync(() => setChildrenMounted(false))
          shownUserIdRef.current = null

          if (needSession) {
            // 2) السابق يخرج من هذا الجهاز فقط — جلسته على جواله تبقى
            if (session) await supabase.auth.signOut({ scope: 'local' })
            // 3) جلسة المختار: رمز لمرة واحدة أصدره الخادم
            if (!result.tokenHash) throw new Error('missing token')
            const { error } = await supabase.auth.verifyOtp({ token_hash: result.tokenHash, type: 'magiclink' })
            if (error) throw error
          }

          // 4) مخازن السابق
          USER_STORAGE_KEYS.forEach(key => window.localStorage.removeItem(key))
          invalidateStaffPermissionsCache()

          const { data: { session: fresh } } = await supabase.auth.getSession()
          if (fresh?.user?.id !== member.id) throw new Error('session mismatch')
          const user: AuthUser = { ...result.user, token: fresh.access_token }
          useAuthStore.getState().setUserWithTimestamp(user)
          useAuthStore.getState().invalidateDataCaches()
        } catch (error) {
          console.error('تبديل الهوية فشل:', error)
          applyCurrent(null)
          setPin('')
          setPinFor(null)
          setMessage(failText('network'))
          return
        } finally {
          endWorkshopIdentitySwitch()
        }
      }

      applyCurrent(identity)
      shownUserIdRef.current = member.id
      lastActiveRef.current = Date.now()
      lastPersistRef.current = Date.now()
      writeIdentity({ userId: identity.id, name: identity.name, lastActiveAt: Date.now() })
      lockedRef.current = false
      // لكل واحد لغته على هذا التابلت: آخر لغة استعملها ترجع له
      const savedLanguage = readMemberLanguage(member.id)
      if (savedLanguage && savedLanguage !== languageRef.current) changeLanguage(savedLanguage)
      setPinFor(null)
      setPin('')
      if (needSession || needRemount) setEpoch(value => value + 1)
      setChildrenMounted(true)
      setLocked(false)
      console.log(`👤 مين أنت؟ → ${identity.name} (${needSession ? 'جلسة جديدة' : 'نفس الجلسة'}) خلال ${Math.round(performance.now() - startedAt)}ms`)
    } finally {
      busyRef.current = false
      setBusyId(null)
    }
  }, [applyCurrent, failText, releaseDevice])

  const choose = (member: WorkshopMemberCard) => {
    if (busyRef.current) return
    setMessage(null)
    if (deviceRef.current?.requirePin) {
      setPin('')
      setPinFor(member)
      return
    }
    void enter(member)
  }

  const pressDigit = (digit: string) => {
    if (!pinFor || busyRef.current || pin.length >= 4) return
    const next = pin + digit
    setPin(next)
    setMessage(null)
    if (next.length === 4) void enter(pinFor, next)
  }

  const dir = language === 'ar' ? 'rtl' : 'ltr'
  // إيباد الاستقبال: نفس الشاشة، بسؤال يناسب المدراء
  const isReception = device?.kind === 'reception'
  const question = isReception
    ? tr('مين عم يستخدم الإيباد؟', 'Who is using the iPad?')
    : tr('مين أنت؟', 'Who are you?')

  return (
    <>
      {childrenMounted && (
        <div key={epoch} style={{ display: 'contents' }} inert={locked} aria-hidden={locked || undefined}>
          {children}
        </div>
      )}

      {device && !locked && (
        <div
          dir={dir}
          className="fixed bottom-3 left-3 z-[1000] flex items-center gap-2 rounded-full border border-pink-200 bg-white/95 py-1 pl-1 pr-3 shadow-lg backdrop-blur print:hidden"
        >
          <span className="max-w-[9rem] truncate text-sm font-bold text-gray-800">
            {current?.name ?? (isReception ? tr('إيباد الاستقبال', 'Reception iPad') : tr('تابلت الورشة', 'Workshop tablet'))}
          </span>
          <button
            type="button"
            onClick={() => lock('manual')}
            className="flex items-center gap-1.5 rounded-full bg-pink-600 px-3 py-2 text-sm font-bold text-white active:bg-pink-700"
          >
            <Repeat className="h-4 w-4" />
            {tr('بدّل', 'Switch')}
          </button>
        </div>
      )}

      {device && locked && (
        <div
          dir={dir}
          role="dialog"
          aria-modal="true"
          aria-label={question}
          className="fixed inset-0 z-[2147483000] overflow-y-auto overscroll-contain bg-gradient-to-br from-rose-50 via-pink-50 to-purple-50"
        >
          <div className="mx-auto flex min-h-full w-full max-w-4xl flex-col items-center justify-center px-5 py-10">
            {!pinFor ? (
              <>
                <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-white text-pink-600 shadow">
                  <Lock className="h-7 w-7" />
                </span>
                <h1 className="text-center text-4xl font-black text-gray-900 sm:text-5xl">
                  {question}
                </h1>
                <p className="mt-3 text-center text-lg font-medium text-gray-600">
                  {isReception
                    ? tr('اضغط على اسمك ليفتح حسابك', 'Tap your name to open your account')
                    : tr('اضغط على اسمك لتكمل', 'Tap your name to continue')}
                </p>

                {device.members.length === 0 ? (
                  <p className="mt-10 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-center text-base font-semibold text-amber-900">
                    {tr('ما في أسماء على هذا الجهاز. راجع المدير', 'No names on this device. See the manager.')}
                  </p>
                ) : (
                  <div className="mt-10 grid w-full gap-4 sm:grid-cols-3">
                    {device.members.map((member, index) => (
                      <button
                        key={member.id}
                        ref={index === 0 ? firstCardRef : undefined}
                        type="button"
                        disabled={busyId !== null}
                        onClick={() => choose(member)}
                        className={`flex min-h-[9.5rem] flex-col items-center justify-center gap-3 rounded-3xl bg-gradient-to-br ${CARD_COLORS[index % CARD_COLORS.length]} px-4 py-6 text-white shadow-xl transition active:scale-[0.97] disabled:opacity-60 sm:min-h-[13rem]`}
                      >
                        <span className="flex h-16 w-16 items-center justify-center rounded-full bg-white/25 text-3xl font-black">
                          {busyId === member.id
                            ? <Loader2 className="h-8 w-8 animate-spin" />
                            : member.name.trim().charAt(0).toUpperCase()}
                        </span>
                        <span className="text-center text-3xl font-black leading-tight">{member.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="w-full max-w-sm">
                <button
                  type="button"
                  onClick={() => { if (!busyRef.current) { setPinFor(null); setPin(''); setMessage(null) } }}
                  className="mb-6 flex items-center gap-2 rounded-full bg-white px-4 py-2 text-base font-bold text-gray-700 shadow"
                >
                  <ArrowRight className={`h-5 w-5 ${dir === 'ltr' ? 'rotate-180' : ''}`} />
                  {tr('رجوع', 'Back')}
                </button>
                <h1 className="text-center text-3xl font-black text-gray-900">{pinFor.name}</h1>
                <p className="mt-2 text-center text-lg font-medium text-gray-600">
                  {tr('اكتب رقمك السري', 'Enter your PIN')}
                </p>
                <div className="mt-6 flex justify-center gap-4" dir="ltr" aria-hidden="true">
                  {[0, 1, 2, 3].map(slot => (
                    <span
                      key={slot}
                      className={`h-5 w-5 rounded-full border-2 ${slot < pin.length ? 'border-pink-600 bg-pink-600' : 'border-gray-300 bg-white'}`}
                    />
                  ))}
                </div>
                <div className="mt-8 grid grid-cols-3 gap-3" dir="ltr">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(digit => (
                    <button
                      key={digit}
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => pressDigit(digit)}
                      className="h-20 rounded-2xl bg-white text-3xl font-black text-gray-900 shadow active:bg-pink-100 disabled:opacity-60"
                    >
                      {digit}
                    </button>
                  ))}
                  <span className="flex h-20 items-center justify-center">
                    {busyId !== null && <Loader2 className="h-8 w-8 animate-spin text-pink-600" />}
                  </span>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => pressDigit('0')}
                    className="h-20 rounded-2xl bg-white text-3xl font-black text-gray-900 shadow active:bg-pink-100 disabled:opacity-60"
                  >
                    0
                  </button>
                  <button
                    type="button"
                    disabled={busyId !== null || pin.length === 0}
                    onClick={() => setPin(value => value.slice(0, -1))}
                    aria-label={tr('امسح', 'Delete')}
                    className="flex h-20 items-center justify-center rounded-2xl bg-white text-gray-700 shadow active:bg-pink-100 disabled:opacity-40"
                  >
                    <Delete className="h-8 w-8" />
                  </button>
                </div>
              </div>
            )}

            {message && (
              <p role="alert" className="mt-8 rounded-2xl border border-red-200 bg-red-50 px-5 py-3 text-center text-base font-bold text-red-800">
                {message}
              </p>
            )}

            <p className="mt-10 text-center text-sm text-gray-500">
              {device.name}
              {' · '}
              {tr('كل دخول يُسجَّل بالاسم والوقت', 'Every sign-in is recorded with name and time')}
            </p>
          </div>
        </div>
      )}
    </>
  )
}
