'use client'

/**
 * «لوحة الاختبارات» — للمختبِر الشامل (صلاحية quality.tester؛ أول من يملكها: وليد، 14 ديسمبر 2026).
 *
 * طلب المالك: شخص واحد يقوم بالاختبارات الثلاثة بديلاً عن حسام وأرمان (وهما يبقيان كما هما).
 * كل يوم الساعة 4 يفتح اللوحة فيرى ما يُسلَّم غداً في ثلاثة أقسام: الفستان النهائي، البروفا الثانية،
 * البروفا الأولى. ويقدر يبحث عن أي طلب ليس في القائمة.
 *
 * الاختبار نفسه هو نافذة OrderQualityReviewModal الحالية بلا أي تغيير في أسئلتها. الجديد:
 *   • «فحص ثانٍ» على مرحلة نجّحها غيره: يُحفظ لوحده (independent) ولا يغيّر حالة الطلب.
 *   • البروفا الثانية قبل تعليم الخياط والفستان قبل أن ينهيه الخياط: لا تُفتح، يظهر «بانتظار الخياط»
 *     (فتحها كان يسجّل «محاولة قبل الجاهزية» على المختبِر في صفحة المراقبة).
 * البيانات: quality_tester_board (هجرة 20261214095608_quality_tester_panel).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Eye,
  Loader2,
  Lock,
  RotateCcw,
  RotateCw,
  Search,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { useAuthStore } from '@/store/authStore'
import { useWorkerPermissions } from '@/hooks/useWorkerPermissions'
import OrderQualityReviewModal from '@/components/OrderQualityReviewModal'
import { orderQualityReviewService } from '@/lib/services/order-quality-review-service'
import { orderService, type Order } from '@/lib/services/order-service'
import { reloadForNewBuild, useStaleBuild } from '@/lib/use-stale-build'
import {
  qualityTesterService,
  type TesterBoard,
  type TesterBoardItem,
  type TesterStage,
} from '@/lib/services/quality-tester-service'
import type { StaffPermissionKey } from '@/lib/staff-permissions'

const SECTIONS: Array<{ stage: TesterStage; title: string; hint: string; tone: string }> = [
  { stage: 'final_dress', title: 'الفستان النهائي', hint: 'تسليمه للزبونة في هذا اليوم', tone: 'from-[#6f2034] to-[#8d3249]' },
  { stage: 'second_proof', title: 'البروفا الثانية', hint: 'موعد بروفتها في هذا اليوم', tone: 'from-amber-600 to-amber-500' },
  { stage: 'first_proof', title: 'البروفا الأولى', hint: 'موعد بروفتها في هذا اليوم', tone: 'from-teal-700 to-teal-600' },
]

const STAGE_NAME: Record<TesterStage, string> = {
  first_proof: 'البروفا الأولى',
  second_proof: 'البروفا الثانية',
  final_dress: 'الفستان النهائي',
}

const TEST_PERMISSION: Record<TesterStage, StaffPermissionKey> = {
  first_proof: 'quality.test_first_proof',
  second_proof: 'quality.test_second_proof',
  final_dress: 'quality.test_final_dress',
}

const ORDER_STATUS: Record<string, string> = {
  pending: 'بالانتظار',
  in_progress: 'قيد التنفيذ',
  completed: 'منتهي',
  delivered: 'مُسلَّم',
}

/** YYYY-MM-DD + أيام (حساب تقويمي بلا منطقة زمنية) */
function shiftDay(day: string, delta: number): string {
  const date = new Date(`${day}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + delta)
  return date.toISOString().slice(0, 10)
}

function formatDay(day: string | null, withWeekday = true): string {
  if (!day) return '—'
  const date = new Date(`${day}T12:00:00Z`)
  return date.toLocaleDateString('ar-SA-u-nu-latn-ca-gregory', {
    timeZone: 'UTC',
    ...(withWeekday ? { weekday: 'long' } : {}),
    day: 'numeric',
    month: 'long',
  })
}

function formatTime(value: string | null): string {
  if (!value) return ''
  return new Date(value).toLocaleString('ar-SA-u-nu-latn-ca-gregory', {
    timeZone: 'Asia/Riyadh',
    day: 'numeric',
    month: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

type RowAction =
  | { kind: 'test'; label: string; independent: boolean; tone: 'primary' | 'danger' | 'check' }
  | { kind: 'view'; label: string; independent: boolean }
  | { kind: 'wait'; label: string }

interface RowState {
  /** لون الصف */
  tone: 'todo' | 'done' | 'bad' | 'wait'
  status: string
  detail: string | null
  action: RowAction
}

/** ماذا يرى المختبِر لكل صف، وما الزر. */
function describeRow(item: TesterBoardItem): RowState {
  const by = item.main_by || '—'
  if (item.review_status === 'passed') {
    if (item.main_by_me) {
      return { tone: 'done', status: 'نجحت باختبارك', detail: formatTime(item.main_at), action: { kind: 'view', label: 'عرض', independent: false } }
    }
    if (item.check_status === 'passed') {
      return {
        tone: 'done',
        status: 'فحصك الثاني مطابق',
        detail: `نجّحها ${by} · فحصك ${formatTime(item.check_at)}`,
        action: { kind: 'view', label: 'عرض', independent: true },
      }
    }
    if (item.check_status === 'failed') {
      return {
        tone: 'bad',
        status: 'فحصك الثاني وجد خطأ',
        detail: `نجّحها ${by}، وفحصك ${formatTime(item.check_at)} لقى خطأ. بعد التصليح أعد الفحص.`,
        action: { kind: 'test', label: 'أعد الفحص', independent: true, tone: 'danger' },
      }
    }
    return {
      tone: 'todo',
      status: `نجّحها ${by}`,
      detail: `${formatTime(item.main_at)} · ما عملت فحصك الثاني بعد`,
      action: { kind: 'test', label: 'فحص ثاني', independent: true, tone: 'check' },
    }
  }

  if (item.review_status === 'failed') {
    return {
      tone: 'bad',
      status: item.main_by_me ? 'آخر اختبار لك فشل' : `آخر اختبار فشل (${by})`,
      detail: `${formatTime(item.main_at)} · بعد ما يصلّحه الخياط أعد الاختبار`,
      action: { kind: 'test', label: 'أعد الاختبار', independent: false, tone: 'danger' },
    }
  }

  // لم يُختبر بعد
  if (!item.ready && item.stage === 'second_proof') {
    return {
      tone: 'wait',
      status: 'الخياط لسا ما علّمها «جاهزة»',
      detail: 'الاختبار ما بيفتح قبل ما يضغط الخياط «البروفا الثانية جاهزة». اطلب منه يعلّمها.',
      action: { kind: 'wait', label: 'بانتظار الخياط' },
    }
  }
  if (!item.ready && item.stage === 'final_dress') {
    return {
      tone: 'wait',
      status: 'الخياط لسا ما خلّص الفستان',
      detail: `حالته: ${ORDER_STATUS[item.order_status] || item.order_status}. تسليمه بهاليوم: تابع مع الخياط.`,
      action: { kind: 'wait', label: 'بانتظار الخياط' },
    }
  }
  return {
    tone: 'todo',
    status: 'ما انختبر',
    detail: null,
    action: { kind: 'test', label: 'اختبر الآن', independent: false, tone: 'primary' },
  }
}

/** هل الصف «منتهٍ» عند المختبِر (للعدّاد)؟ */
function isDone(item: TesterBoardItem): boolean {
  if (item.review_status !== 'passed') return false
  return item.main_by_me === true || item.check_status === 'passed'
}

export default function QualityTesterPage() {
  const router = useRouter()
  const user = useAuthStore(state => state.user)
  const { can, isLoading: permissionsLoading } = useWorkerPermissions()
  const allowed = can('quality.tester')

  const [day, setDay] = useState<string | null>(null)
  const [board, setBoard] = useState<TesterBoard | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [queryInput, setQueryInput] = useState('')
  const [query, setQuery] = useState('')
  const [searchBoard, setSearchBoard] = useState<TesterBoard | null>(null)
  const [searching, setSearching] = useState(false)
  const [openingKey, setOpeningKey] = useState<string | null>(null)
  const [target, setTarget] = useState<{ order: Order; stage: TesterStage; independent: boolean } | null>(null)
  const searchRequest = useRef(0)

  useEffect(() => {
    if (!user) { router.push('/login'); return }
    if (permissionsLoading) return
    if (!allowed) router.push('/dashboard')
  }, [user, permissionsLoading, allowed, router])

  // «الاختبار الذكي»: كل فستان جاهز للاختبار وما إله ورقة، تنطلب ورقته الحين (الجسر بيكتبها
  // بالخلفية)، فلما يفتحه المختبِر بتكون جاهزة. مرة وحدة لكل فستان ومرحلة بهالصفحة.
  const smartRequestedRef = useRef<Set<string>>(new Set())
  const prepareSmartPlans = useCallback(async (items: TesterBoardItem[]) => {
    for (const item of items) {
      if (item.smart || !item.ready || item.review_status === 'passed') continue
      if (smartRequestedRef.current.has(item.key)) continue
      smartRequestedRef.current.add(item.key)
      await orderQualityReviewService.requestSmartPlan(item.order_id, item.stage)
    }
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    const result = await qualityTesterService.getBoard({ day })
    setBoard(result.data)
    setError(result.error)
    setLoading(false)
    if (result.data?.items?.length) void prepareSmartPlans(result.data.items)
  }, [day, prepareSmartPlans])

  useEffect(() => {
    if (!user || permissionsLoading || !allowed) return
    void load()
  }, [user, permissionsLoading, allowed, load])

  // البحث بعد توقف الكتابة
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(queryInput.trim()), 350)
    return () => window.clearTimeout(timer)
  }, [queryInput])

  const runSearch = useCallback(async (value: string) => {
    const requestId = ++searchRequest.current
    if (!value) {
      setSearchBoard(null)
      setSearching(false)
      return
    }
    setSearching(true)
    const result = await qualityTesterService.getBoard({ query: value })
    if (requestId !== searchRequest.current) return
    setSearchBoard(result.data)
    setSearching(false)
    if (result.error) toast.error('تعذّر البحث')
  }, [])

  useEffect(() => {
    if (!allowed) return
    void runSearch(query)
  }, [allowed, query, runSearch])

  // تحديث عند الرجوع للصفحة (الخياط علّم البروفا جاهزة مثلاً)
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && allowed && !target) void load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [allowed, load, target])

  // الموقع انتشر من جديد والصفحة مفتوحة من قبل ⇒ تتحدّث لحالها، بس إذا ما في اختبار مفتوح
  // (مرة وحدة لكل نسخة: use-stale-build يمنع التكرار).
  const staleBuild = useStaleBuild(allowed)
  useEffect(() => {
    if (staleBuild && !target) reloadForNewBuild()
  }, [staleBuild, target])

  const sections = useMemo(() => {
    const items = board?.items || []
    return SECTIONS.map(section => {
      const rows = items.filter(item => item.stage === section.stage)
      return { ...section, rows, done: rows.filter(isDone).length }
    })
  }, [board])

  const searchOrders = useMemo(() => {
    const groups = new Map<string, TesterBoardItem[]>()
    for (const item of searchBoard?.items || []) {
      const list = groups.get(item.order_id) || []
      list.push(item)
      groups.set(item.order_id, list)
    }
    return [...groups.values()]
  }, [searchBoard])

  const openTest = async (item: TesterBoardItem, independent: boolean) => {
    if (!can(TEST_PERMISSION[item.stage])) {
      toast.error('ما عندك صلاحية هذا الاختبار')
      return
    }
    setOpeningKey(item.key)
    try {
      const result = await orderService.getById(item.order_id)
      if (!result.data) {
        toast.error('تعذّر فتح الطلب')
        return
      }
      setTarget({ order: result.data, stage: item.stage, independent })
    } finally {
      setOpeningKey(null)
    }
  }

  const refreshAll = useCallback(() => {
    void load()
    if (query) void runSearch(query)
  }, [load, query, runSearch])

  if (!user || permissionsLoading || !allowed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-stone-50">
        <Loader2 className="h-10 w-10 animate-spin text-[#6f2034]" />
      </div>
    )
  }

  const today = board?.today || null
  const shownDay = board?.day || day
  const dayTabs = today
    ? [
        { day: today, label: 'اليوم' },
        { day: shiftDay(today, 1), label: 'بكرا' },
        { day: shiftDay(today, 2), label: 'بعد بكرا' },
      ]
    : []
  const total = sections.reduce((sum, section) => sum + section.rows.length, 0)
  const doneTotal = sections.reduce((sum, section) => sum + section.done, 0)

  const renderRow = (item: TesterBoardItem, showStage: boolean) => {
    const state = describeRow(item)
    const busy = openingKey === item.key
    const rowTone = state.tone === 'done'
      ? 'border-emerald-200 bg-emerald-50/50'
      : state.tone === 'bad'
        ? 'border-red-200 bg-red-50/60'
        : state.tone === 'wait'
          ? 'border-stone-200 bg-stone-50'
          : 'border-stone-200 bg-white'
    const StatusIcon = state.tone === 'done' ? CheckCircle2 : state.tone === 'bad' ? XCircle : state.tone === 'wait' ? Lock : Clock
    const statusColor = state.tone === 'done'
      ? 'text-emerald-800'
      : state.tone === 'bad'
        ? 'text-red-800'
        : state.tone === 'wait'
          ? 'text-stone-600'
          : 'text-amber-800'

    let button: ReactNode
    if (state.action.kind === 'wait') {
      button = (
        <span className="flex flex-none items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-bold text-stone-500">
          <Lock className="h-3.5 w-3.5" />{state.action.label}
        </span>
      )
    } else {
      const action = state.action
      const style = action.kind === 'view'
        ? 'border border-stone-300 bg-white text-slate-700 hover:bg-stone-50'
        : action.tone === 'danger'
          ? 'bg-red-600 text-white hover:bg-red-700'
          : action.tone === 'check'
            ? 'bg-sky-700 text-white hover:bg-sky-800'
            : 'bg-[#6f2034] text-white hover:bg-[#541827]'
      const Icon = action.kind === 'view' ? Eye : action.tone === 'danger' ? RotateCcw : action.tone === 'check' ? ShieldCheck : ClipboardCheck
      button = (
        <button
          type="button"
          onClick={() => void openTest(item, action.independent)}
          disabled={openingKey !== null}
          className={`flex flex-none items-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-black transition disabled:opacity-60 ${style}`}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />}
          {action.label}
        </button>
      )
    }

    return (
      <li key={item.key} className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border px-3.5 py-3 ${rowTone}`}>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-mono text-base font-black text-slate-900">#{item.order_number || '—'}</span>
            {item.client_name ? <span className="text-sm font-bold text-slate-800">{item.client_name}</span> : null}
            {showStage ? (
              <span className="rounded-full bg-slate-900 px-2 py-0.5 text-[11px] font-bold text-white">{STAGE_NAME[item.stage]}</span>
            ) : null}
            {item.overdue ? (
              <span className="rounded-full bg-orange-100 px-2 py-0.5 text-[11px] font-bold text-orange-800">
                متأخر{item.due ? ` · موعده ${formatDay(item.due)}` : ''}
              </span>
            ) : null}
            {item.smart ? (
              <span className="flex items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-bold text-violet-800">
                <Sparkles className="h-3 w-3" />ذكي
              </span>
            ) : null}
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600">
            <span className={`flex items-center gap-1 font-black ${statusColor}`}>
              <StatusIcon className="h-3.5 w-3.5" />{state.status}
            </span>
            {item.tailor ? <span>الخياط: {item.tailor}</span> : null}
            {showStage && item.due ? <span>الموعد: {formatDay(item.due)}</span> : null}
            {item.main_attempts > 1 ? <span>محاولات: {item.main_attempts}</span> : null}
          </p>
          {state.detail ? <p className="mt-1 text-xs leading-5 text-slate-500">{state.detail}</p> : null}
        </div>
        {button}
      </li>
    )
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-rose-50/60 via-stone-50 to-amber-50/40" dir="rtl">
      <header className="sticky top-0 z-10 border-b border-rose-100 bg-white/85 shadow-sm backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Link href="/dashboard" className="flex items-center gap-1 text-[#6f2034] hover:text-[#541827]">
              <ArrowRight className="h-5 w-5" />
              <span className="hidden text-sm font-medium sm:inline">لوحة التحكم</span>
            </Link>
            <div className="h-5 w-px bg-gray-200" />
            <div className="flex items-center gap-2">
              <span className="rounded-lg bg-gradient-to-br from-[#6f2034] to-[#a8475f] p-1.5">
                <ClipboardCheck className="h-4 w-4 text-white" />
              </span>
              <h1 className="text-base font-black text-slate-900 sm:text-lg">لوحة الاختبارات</h1>
            </div>
          </div>
          <button
            type="button"
            onClick={refreshAll}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 transition hover:bg-stone-50 disabled:opacity-60"
          >
            <RotateCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">تحديث</span>
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-5 px-4 py-5 sm:px-6">
        {/* البحث عن أي طلب */}
        <section className="rounded-2xl border border-stone-200 bg-white p-3 shadow-sm">
          <label className="relative block">
            <Search className="pointer-events-none absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-stone-400" />
            <input
              type="search"
              value={queryInput}
              onChange={event => setQueryInput(event.target.value)}
              placeholder="ابحث عن أي طلب: رقم الطلب، اسم الزبونة، أو رقم الجوال"
              className="h-12 w-full rounded-xl border border-stone-200 bg-stone-50 pr-11 pl-10 text-sm font-semibold text-slate-900 outline-none transition focus:border-[#6f2034] focus:bg-white focus:ring-2 focus:ring-[#6f2034]/15"
            />
            {queryInput ? (
              <button
                type="button"
                onClick={() => setQueryInput('')}
                className="absolute left-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-stone-500 hover:bg-stone-100"
                aria-label="مسح البحث"
              >
                <X className="h-4 w-4" />
              </button>
            ) : null}
          </label>

          {query ? (
            <div className="mt-3">
              {searching ? (
                <p className="flex items-center gap-2 px-1 py-3 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />جاري البحث…</p>
              ) : searchOrders.length === 0 ? (
                <p className="px-1 py-3 text-sm text-slate-500">ما في طلب يطابق «{query}».</p>
              ) : (
                <div className="space-y-3">
                  {searchOrders.map(rows => (
                    <div key={rows[0].order_id} className="rounded-2xl border border-stone-200 bg-stone-50/60 p-2.5">
                      <p className="px-1 pb-2 text-xs font-bold text-slate-500">
                        حالة الطلب: {ORDER_STATUS[rows[0].order_status] || rows[0].order_status}
                      </p>
                      <ul className="space-y-2">{rows.map(row => renderRow(row, true))}</ul>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </section>

        {/* اليوم المختار */}
        <section className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-black text-slate-900">
                اختبارات {formatDay(shownDay)}
              </h2>
              <p className="mt-0.5 text-xs leading-5 text-slate-500">
                كل يوم الساعة 4: اختبر اللي تسليمه بكرا، حتى يتصلّح أي خطأ قبل ما تجي الزبونة.
              </p>
            </div>
            {total > 0 ? (
              <span className={`rounded-full px-3 py-1 text-sm font-black tabular-nums ${doneTotal === total ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}>
                {doneTotal} / {total} خلصت
              </span>
            ) : null}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {dayTabs.map(tab => {
              const active = tab.day === shownDay
              return (
                <button
                  key={tab.day}
                  type="button"
                  onClick={() => setDay(tab.day)}
                  className={`rounded-xl px-4 py-2 text-sm font-black transition ${active ? 'bg-[#6f2034] text-white shadow' : 'border border-stone-200 bg-white text-slate-700 hover:bg-stone-50'}`}
                >
                  {tab.label}
                  <span className={`mr-1.5 text-xs font-semibold ${active ? 'text-rose-100' : 'text-slate-400'}`}>{formatDay(tab.day, false)}</span>
                </button>
              )
            })}
            <input
              type="date"
              value={shownDay || ''}
              min={today ? shiftDay(today, -60) : undefined}
              max={today ? shiftDay(today, 60) : undefined}
              onChange={event => { if (event.target.value) setDay(event.target.value) }}
              className="rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700"
              aria-label="اختر يوماً"
            />
          </div>
        </section>

        {error ? (
          <div className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-800">
            <AlertTriangle className="mt-0.5 h-5 w-5 flex-none" />
            <span>تعذّر تحميل اللوحة. اضغط «تحديث». ({error})</span>
          </div>
        ) : null}

        {loading && !board ? (
          <div className="flex justify-center py-16"><Loader2 className="h-9 w-9 animate-spin text-[#6f2034]" /></div>
        ) : (
          <div className="space-y-5">
            {sections.map(section => (
              <section key={section.stage} className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-sm">
                <div className={`flex items-center justify-between gap-3 bg-gradient-to-l ${section.tone} px-4 py-3 text-white`}>
                  <div>
                    <h3 className="text-base font-black">{section.title}</h3>
                    <p className="text-[11px] text-white/80">{section.hint}</p>
                  </div>
                  <span className="rounded-full bg-white/20 px-3 py-1 text-sm font-black tabular-nums">
                    {section.done} / {section.rows.length}
                  </span>
                </div>
                {section.rows.length === 0 ? (
                  <p className="px-4 py-5 text-sm text-slate-500">ما في شي بهالقسم لهاليوم.</p>
                ) : (
                  <ul className="space-y-2 p-3">{section.rows.map(row => renderRow(row, false))}</ul>
                )}
              </section>
            ))}
          </div>
        )}
      </main>

      <OrderQualityReviewModal
        isOpen={target !== null}
        order={target?.order || null}
        stage={target?.stage || null}
        language="ar"
        onClose={() => {
          setTarget(null)
          refreshAll()
        }}
        onReviewSaved={() => refreshAll()}
        canTest={target ? can(TEST_PERMISSION[target.stage]) : true}
        independentCheck={target?.independent === true}
      />
    </div>
  )
}
