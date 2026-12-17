'use client'

/**
 * «مراقبة الجودة» — للمدير الأكبر فقط (صلاحية quality.monitor).
 * المرحلة 2 من docs/quality-supervisor/PLAN.md: ما لم يُختبر بعد، التغطية، وجدّية الاختبار
 * (المدة، التلاحق، الدفعات، المتروك). كل رقم من الدالة quality_monitor_overview في القاعدة.
 * المرحلة 3: الاختبار القصير بالأرقام (أرقام منسوخة، مقصودة) ومحاولات الاختبار قبل تعليم الخياط،
 * من الدالة quality_monitor_extras.
 * المرحلة 4: التنبيهات الذكية كما تُرسل لجوال المالك الآن، من الدالة quality_alerts('all').
 * المرحلة 5: قسم «أسئلة الجودة» (QualityCasesPanel) — السؤال، الجواب، تقييم الذكاء، وقرار المالك.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Clock,
  Loader2,
  Lock,
  RotateCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { useWorkerPermissions } from '@/hooks/useWorkerPermissions'
import {
  qualityMonitorService,
  type QualityMonitorExtras,
  type QualityMonitorOverview,
  type QualityQueueItem,
  type QualityQuickAttemptExtra,
  type QualityRecentAttempt,
} from '@/lib/services/quality-monitor-service'
import { QUICK_MEASURE_LABELS, type QuickMeasureKey } from '@/lib/quality/quick-test'
import QualityCasesPanel from '@/components/quality/QualityCasesPanel'
import {
  qualityAlertsService,
  type QualityOwnerAlertType,
  type QualityOwnerAlerts,
} from '@/lib/services/quality-alerts-service'
import { MEASUREMENT_LABELS } from '@/types/measurements'
import type { OrderQualityReviewStage } from '@/types/order-quality-review'

const STAGES: OrderQualityReviewStage[] = ['first_proof', 'second_proof', 'final_dress']

const STAGE_LABEL: Record<OrderQualityReviewStage, string> = {
  first_proof: 'البروفا الأولى',
  second_proof: 'البروفا الثانية',
  final_dress: 'الفستان النهائي',
  post_delivery: 'بعد التسليم',
}

const STEP_LABEL: Record<string, string> = {
  measurements: 'المقاسات',
  design: 'التصميم والتعديلات',
  discrepancy: 'تسجيل الخطأ',
  numbers: 'القياس بالأرقام',
  alterations: 'التعديلات',
  look: 'النظرة والصورة',
}

const FIELD_LABEL: Record<string, string> = {
  design: 'مطابقة التصميم',
  alterations: 'تطبيق التعديلات',
  discrepancy: 'نص الاختلاف',
  voice_note: 'ملاحظة صوتية',
  reveal: 'ضغط «قارن مع مقاس الطلب»',
  remeasure: 'أعاد القياس من جديد',
}

const OWNER_ALERT_GROUPS: Array<{ type: QualityOwnerAlertType; title: string; tone: 'bad' | 'warn' | 'info' }> = [
  { type: 'quality_test_waiting', title: 'اختبارات لم تُعمل', tone: 'bad' },
  { type: 'quality_not_ready', title: 'بروفات ثانية لم يعلّمها الخياط جاهزة', tone: 'warn' },
  { type: 'quality_behavior', title: 'إشارات على طريقة الاختبار اليوم', tone: 'info' },
]

const LOOK_LABEL: Record<string, string> = {
  design: 'مثل صورتي التصميم',
  symmetry: 'الجهتان متساويتان',
  extras: 'الإكسسوارات والحشوات',
  finish: 'البطانة والخياطة',
}

function quickMeasureLabel(key: string): string {
  return QUICK_MEASURE_LABELS[key as QuickMeasureKey]?.ar || key
}

/** متوقع الاختبار الذكي حين يكون مدى (تعديل بلا رقم). */
function formatRange(min: number | null | undefined, max: number | null | undefined): string {
  if (min == null && max == null) return '—'
  if (min == null) return `≤ ${max}`
  if (max == null) return `≥ ${min}`
  return `${min}–${max}`
}

/** التابلت كان بحساب واحد حتى هذا اليوم، فالأسماء قبله لا تدل على من اختبر. */
const NAMES_RELIABLE_FROM = '2026-12-09'
const PERIODS = [7, 14, 30]

function fieldLabel(key: string): string {
  if (FIELD_LABEL[key]) return FIELD_LABEL[key]
  if (key.startsWith('m:')) {
    const measurement = key.slice(2) as keyof typeof MEASUREMENT_LABELS
    return MEASUREMENT_LABELS[measurement]?.ar || measurement
  }
  if (key.startsWith('q:')) return `كتب رقم ${quickMeasureLabel(key.slice(2))}`
  if (key.startsWith('intent:')) return `خطأ أم مقصود: ${quickMeasureLabel(key.slice(7))}`
  if (key.startsWith('override:')) return `تجاوز: ${quickMeasureLabel(key.slice(9))}`
  if (key.startsWith('override_reason:')) return `سبب التجاوز: ${quickMeasureLabel(key.slice(16))}`
  if (key.startsWith('na:')) return `ما بينطبق: ${quickMeasureLabel(key.slice(3))}`
  if (key.startsWith('na_reason:')) return `سبب «ما بينطبق»: ${quickMeasureLabel(key.slice(10))}`
  if (key.startsWith('alt:')) return 'جواب تعديل (تم / لم يتم)'
  if (key.startsWith('look:')) return `نظرة: ${LOOK_LABEL[key.slice(5)] || key.slice(5)}`
  return key
}

function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} ث`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (minutes < 60) return rest ? `${minutes} د ${rest} ث` : `${minutes} د`
  return `${Math.floor(minutes / 60)} س ${minutes % 60} د`
}

function formatGap(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '—'
  return formatDuration(seconds * 1000)
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('ar-SA-u-nu-latn', {
    timeZone: 'Asia/Riyadh', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  })
}

function formatDay(dateKey: string | null): string {
  if (!dateKey) return '—'
  const [year, month, day] = dateKey.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day, 12)).toLocaleDateString('ar-SA-u-nu-latn', {
    timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short',
  })
}

function percent(part: number, whole: number): string {
  if (!whole) return '—'
  return `${Math.round((part / whole) * 100)}%`
}

function shiftDayKey(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

function Tile({ label, value, hint, tone = 'neutral' }: {
  label: string
  value: string | number
  hint?: string
  tone?: 'neutral' | 'good' | 'warn' | 'bad'
}) {
  const toneClass = tone === 'good'
    ? 'border-emerald-200 text-emerald-700'
    : tone === 'warn'
      ? 'border-amber-200 text-amber-700'
      : tone === 'bad'
        ? 'border-red-200 text-red-700'
        : 'border-stone-200 text-slate-800'
  return (
    <div className={`rounded-2xl border bg-white p-4 shadow-sm ${toneClass}`}>
      <p className="text-2xl font-black tabular-nums">{value}</p>
      <p className="mt-1 text-xs font-bold text-slate-600">{label}</p>
      {hint ? <p className="mt-1 text-[11px] leading-5 text-slate-500">{hint}</p> : null}
    </div>
  )
}

function Section({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <section className="mb-8">
      <div className="mb-3">
        <h2 className="text-lg font-black text-slate-900">{title}</h2>
        {subtitle ? <p className="mt-0.5 text-xs leading-5 text-slate-500">{subtitle}</p> : null}
      </div>
      {children}
    </section>
  )
}

function Flag({ children, tone }: { children: React.ReactNode; tone: 'warn' | 'bad' | 'info' | 'good' }) {
  const toneClass = tone === 'bad'
    ? 'bg-red-100 text-red-800'
    : tone === 'warn'
      ? 'bg-amber-100 text-amber-900'
      : tone === 'good'
        ? 'bg-emerald-100 text-emerald-800'
        : 'bg-stone-100 text-stone-700'
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${toneClass}`}>{children}</span>
}

function QueueRow({ item }: { item: QualityQueueItem }) {
  const late = item.days_late ?? 0
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2.5">
      <span className="font-mono text-xs font-bold text-slate-500">#{item.order_number || '—'}</span>
      <span className="text-sm font-bold text-slate-800">{item.client_name || '—'}</span>
      {item.tailor ? <span className="text-xs text-slate-500">الخياط: {item.tailor}</span> : null}
      <span className="text-xs text-slate-500">الموعد: {formatDay(item.due)}</span>
      <span className="flex flex-wrap gap-1.5">
        {item.review_status === 'failed' ? <Flag tone="bad">فشل ولم يُعَد</Flag> : null}
        {item.stage === 'second_proof' && item.ready ? <Flag tone="good">الخياط علّمها جاهزة</Flag> : null}
        {item.stage === 'second_proof' && !item.ready ? <Flag tone="info">الخياط لم يعلّمها جاهزة</Flag> : null}
        {late > 0 ? <Flag tone="bad">فات الموعد {late} يوم</Flag> : late === 0 ? <Flag tone="warn">الموعد اليوم</Flag> : null}
      </span>
    </li>
  )
}

function AttemptRow({ attempt, namesReliable, extra }: {
  attempt: QualityRecentAttempt
  namesReliable: boolean
  /** موجود فقط للاختبار القصير بالأرقام (النسخة 2). */
  extra?: QualityQuickAttemptExtra
}) {
  const [open, setOpen] = useState(false)
  const steps = Array.isArray(attempt.steps) ? attempt.steps : []
  const fields = attempt.fields && typeof attempt.fields === 'object' ? Object.entries(attempt.fields) : []
  const measuredValues = Array.isArray(extra?.measured_values) ? extra.measured_values : []
  const remeasured = attempt.fields?.remeasure?.n ?? 0
  const hasTimeline = (attempt.has_session && (steps.length > 0 || fields.length > 0)) || measuredValues.length > 0
  const backToBack = attempt.gap_seconds !== null && attempt.gap_seconds < 180
  const quickRetry = attempt.retry_after_fail_seconds !== null && attempt.retry_after_fail_seconds < 300

  return (
    <li className="rounded-xl border border-stone-200 bg-white">
      <button
        type="button"
        onClick={() => hasTimeline && setOpen(value => !value)}
        className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 text-start ${hasTimeline ? 'cursor-pointer' : 'cursor-default'}`}
      >
        {attempt.status === 'passed'
          ? <CheckCircle2 className="h-4 w-4 flex-none text-emerald-600" />
          : <XCircle className="h-4 w-4 flex-none text-red-600" />}
        <span className="text-sm font-bold text-slate-800">{STAGE_LABEL[attempt.stage]}</span>
        <span className="font-mono text-xs font-bold text-slate-500">#{attempt.order_number || '—'}</span>
        <span className="text-sm text-slate-700">{attempt.client_name || '—'}</span>
        <span className="text-xs text-slate-500">{formatDateTime(attempt.created_at)}</span>
        <span className={`text-xs font-bold ${namesReliable ? 'text-slate-700' : 'text-slate-400'}`}>{attempt.reviewer}</span>
        <span className="flex flex-wrap gap-1.5">
          {attempt.has_session
            ? <Flag tone="info">المدة {formatDuration(attempt.duration_ms)}</Flag>
            : <Flag tone="info">بلا قياس مدة</Flag>}
          {backToBack ? <Flag tone="warn">بعد السابق بـ{formatGap(attempt.gap_seconds)}</Flag> : null}
          {attempt.in_batch ? <Flag tone="bad">ضمن دفعة</Flag> : null}
          {attempt.before_ready ? <Flag tone="bad">قبل جاهزية الفستان</Flag> : null}
          {quickRetry ? <Flag tone="bad">إعادة بعد فشل بـ{formatGap(attempt.retry_after_fail_seconds)}</Flag> : null}
          {(attempt.hidden_count ?? 0) > 0 ? <Flag tone="warn">خرج من الصفحة {attempt.hidden_count}×</Flag> : null}
          {attempt.attempt_number > 1 ? <Flag tone="info">المحاولة {attempt.attempt_number}</Flag> : null}
          {extra ? <Flag tone="good">بالأرقام</Flag> : null}
          {extra?.all_exact ? <Flag tone="bad">أرقام مطابقة حرفياً</Flag> : null}
          {extra && extra.intended > 0 ? <Flag tone="warn">{extra.intended} رقم «مقصود»</Flag> : null}
          {extra && (extra.override ?? 0) > 0 ? <Flag tone="bad">{extra.override} «تجاوز» من المختبِر</Flag> : null}
          {extra && (extra.not_applicable ?? 0) > 0 ? <Flag tone="warn">{extra.not_applicable} «ما بينطبق»</Flag> : null}
          {remeasured > 0 ? <Flag tone="warn">أعاد القياس {remeasured}×</Flag> : null}
        </span>
        {hasTimeline ? <ChevronDown className={`ms-auto h-4 w-4 flex-none text-slate-400 transition ${open ? 'rotate-180' : ''}`} /> : null}
      </button>
      {open && measuredValues.length > 0 ? (
        <div className="border-t border-stone-100 px-3 py-3">
          <p className="mb-1.5 text-xs font-black text-slate-700">الأرقام التي كتبها مقابل مقاس الطلب (بالإنش)</p>
          <ul className="flex flex-wrap gap-1.5 text-xs">
            {measuredValues.map(value => (
              <li
                key={value.key}
                className={`rounded-lg border px-2 py-1 tabular-nums ${value.not_applicable ? 'border-dashed border-stone-300 bg-stone-50 text-stone-700' : value.within ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : value.override ? 'border-sky-200 bg-sky-50 text-sky-900' : value.intended ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-red-200 bg-red-50 text-red-900'}`}
              >
                <b>{value.label_ar || quickMeasureLabel(value.key)}</b>{' '}
                {value.not_applicable ? 'ما بينطبق' : <>{value.measured} / {value.expected ?? formatRange(value.min, value.max)}</>}
                {value.intended ? ' · مقصود' : ''}
                {value.override ? ' · تجاوز' : ''}
                {(value.override || value.not_applicable) && value.reason ? <span className="block text-[11px] font-normal">{value.reason}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {open && attempt.has_session && (steps.length > 0 || fields.length > 0) ? (
        <div className="grid gap-4 border-t border-stone-100 px-3 py-3 sm:grid-cols-2">
          <div>
            <p className="mb-1.5 text-xs font-black text-slate-700">الخطوات</p>
            <ul className="space-y-1 text-xs text-slate-600">
              {steps.map((stepEntry, index) => (
                <li key={`${stepEntry.k}-${index}`} className="flex justify-between gap-3">
                  <span>{STEP_LABEL[stepEntry.k] || stepEntry.k}</span>
                  <span className="tabular-nums">
                    {formatDuration((stepEntry.out ?? attempt.duration_ms ?? stepEntry.in) - stepEntry.in)}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] text-slate-500">
              الوقت والصفحة ظاهرة: {formatDuration(attempt.active_ms)} · {attempt.on_tablet ? 'من تابلت الورشة' : 'من جهاز آخر'}
            </p>
          </div>
          <div>
            <p className="mb-1.5 text-xs font-black text-slate-700">أول إدخال في كل بند (من فتح الاختبار)</p>
            <ul className="space-y-1 text-xs text-slate-600">
              {fields
                .sort((a, b) => a[1].first - b[1].first)
                .map(([key, entry]) => (
                  <li key={key} className="flex justify-between gap-3">
                    <span>{fieldLabel(key)}{entry.n > 1 ? ` (غُيّر ${entry.n}×)` : ''}</span>
                    <span className="tabular-nums">{formatDuration(entry.first)}</span>
                  </li>
                ))}
            </ul>
          </div>
        </div>
      ) : null}
    </li>
  )
}

export default function QualityMonitorPage() {
  const router = useRouter()
  const { user } = useAuthStore()
  const { can, isLoading: permissionsLoading } = useWorkerPermissions()
  const allowed = can('quality.monitor')

  const [days, setDays] = useState(14)
  const [overview, setOverview] = useState<QualityMonitorOverview | null>(null)
  const [extras, setExtras] = useState<QualityMonitorExtras | null>(null)
  const [ownerAlerts, setOwnerAlerts] = useState<QualityOwnerAlerts | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notInstalled, setNotInstalled] = useState(false)
  const [loading, setLoading] = useState(true)
  const [expandedStage, setExpandedStage] = useState<OrderQualityReviewStage | null>(null)

  useEffect(() => {
    if (!user) { router.push('/login'); return }
    if (permissionsLoading) return
    if (!allowed) router.push('/dashboard')
  }, [user, permissionsLoading, allowed, router])

  const load = useCallback(async () => {
    setLoading(true)
    const [result, extrasResult, alertsResult] = await Promise.all([
      qualityMonitorService.getOverview(days),
      qualityMonitorService.getExtras(days),
      qualityAlertsService.getOwnerAlerts(),
    ])
    setOverview(result.data)
    setExtras(extrasResult)
    setOwnerAlerts(alertsResult)
    setError(result.error)
    setNotInstalled(result.notInstalled === true)
    setLoading(false)
  }, [days])

  useEffect(() => {
    if (!user || permissionsLoading || !allowed) return
    void load()
  }, [user, permissionsLoading, allowed, load])

  const queueByStage = useMemo(() => {
    const map: Record<string, QualityQueueItem[]> = {}
    for (const item of overview?.queue || []) (map[item.stage] ||= []).push(item)
    return map
  }, [overview])

  const coverage = useMemo(() => {
    const map: Record<string, { current?: { reached: number; tested: number }; previous?: { reached: number; tested: number } }> = {}
    for (const row of overview?.coverage || []) {
      (map[row.stage] ||= {})[row.window] = { reached: row.reached, tested: row.tested }
    }
    return map
  }, [overview])

  if (!user || permissionsLoading || !allowed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-stone-50">
        <Loader2 className="h-10 w-10 animate-spin text-teal-600" />
      </div>
    )
  }

  const totals = overview?.totals
  const periodStart = overview ? shiftDayKey(overview.today, -(overview.days - 1)) : null
  const namesReliable = periodStart !== null && periodStart >= NAMES_RELIABLE_FROM
  const durationBuckets = totals ? [
    { label: 'أقل من 30 ث', value: totals.under_30s, tone: 'bg-red-500' },
    { label: '30 ث – دقيقة', value: totals.from_30s_to_1m, tone: 'bg-amber-500' },
    { label: '1 – 3 د', value: totals.from_1m_to_3m, tone: 'bg-teal-500' },
    { label: '3 – 10 د', value: totals.from_3m_to_10m, tone: 'bg-teal-600' },
    { label: 'أكثر من 10 د', value: totals.over_10m, tone: 'bg-slate-500' },
  ] : []
  const maxBucket = Math.max(1, ...durationBuckets.map(bucket => bucket.value))

  return (
    <div className="min-h-screen bg-gradient-to-br from-teal-50 via-stone-50 to-slate-50" dir="rtl">
      <header className="sticky top-0 z-10 border-b border-teal-100 bg-white/85 shadow-sm backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Link href="/dashboard" className="flex items-center gap-1 text-teal-700 hover:text-teal-800">
              <ArrowRight className="h-5 w-5" />
              <span className="hidden text-sm font-medium sm:inline">لوحة التحكم</span>
            </Link>
            <div className="h-5 w-px bg-gray-200" />
            <div className="flex items-center gap-2">
              <span className="rounded-lg bg-gradient-to-br from-teal-500 to-emerald-500 p-1.5">
                <ShieldCheck className="h-4 w-4 text-white" />
              </span>
              <h1 className="text-base font-black text-slate-900 sm:text-lg">مراقبة الجودة</h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex rounded-xl bg-stone-100 p-1">
              {PERIODS.map(period => (
                <button
                  key={period}
                  type="button"
                  onClick={() => setDays(period)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${days === period ? 'bg-white text-teal-800 shadow-sm' : 'text-slate-500'}`}
                >
                  {period} يوم
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="rounded-xl border border-stone-200 bg-white p-2 text-slate-600 hover:bg-stone-50 disabled:opacity-50"
              title="تحديث"
              aria-label="تحديث"
            >
              <RotateCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        {notInstalled ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm leading-7 text-amber-900">
            <AlertTriangle className="mb-2 h-6 w-6" />
            صفحة المراقبة جاهزة في الكود، لكن هجرة القاعدة الخاصة بها (quality_test_sessions) لم تُطبَّق بعد.
          </div>
        ) : error && !overview ? (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm leading-7 text-red-800">
            <AlertTriangle className="mb-2 h-6 w-6" />
            {error}
          </div>
        ) : !overview ? (
          <div className="flex min-h-[300px] items-center justify-center">
            <Loader2 className="h-10 w-10 animate-spin text-teal-600" />
          </div>
        ) : (
          <>
            {!overview.sessions_since ? (
              <div className="mb-6 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm leading-7 text-sky-900">
                <Clock className="mb-1 inline h-4 w-4" /> قياس مدة الاختبار يبدأ مع أول اختبار يُفتح بعد نشر هذا التحديث.
                الأرقام التي لا تحتاج قياساً (ما لم يُختبر، التغطية، الاختبارات المتلاحقة والدفعات) ظاهرة من الآن.
              </div>
            ) : null}
            {!namesReliable ? (
              <p className="mb-6 rounded-xl bg-stone-100 px-4 py-2.5 text-xs leading-6 text-stone-600">
                الأسماء قبل 9 ديسمبر 2026 لا تدل على من اختبر فعلاً: تابلت الورشة كان يعمل بحساب واحد. الأرقام قبله أرقام «الورشة».
              </p>
            ) : null}

            <Section title="اليوم" subtitle={`${formatDay(overview.today)} — ما ينتظر الاختبار الآن وما اختُبر اليوم`}>
              <div className="grid gap-3 sm:grid-cols-3">
                {STAGES.map(stage => {
                  const waiting = queueByStage[stage] || []
                  const late = waiting.filter(item => (item.days_late ?? 0) > 0).length
                  const failed = waiting.filter(item => item.review_status === 'failed').length
                  const done = overview.today_done[stage]
                  return (
                    <div key={stage} className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
                      <p className="text-sm font-black text-slate-900">{STAGE_LABEL[stage]}</p>
                      <div className="mt-3 flex items-end justify-between gap-3">
                        <div>
                          <p className={`text-3xl font-black tabular-nums ${waiting.length > 0 ? 'text-amber-600' : 'text-emerald-600'}`}>{waiting.length}</p>
                          <p className="text-xs font-bold text-slate-600">بانتظار الاختبار</p>
                        </div>
                        <div className="text-end">
                          <p className="text-xl font-black tabular-nums text-slate-800">{done?.total ?? 0}</p>
                          <p className="text-xs font-bold text-slate-600">اختُبر اليوم</p>
                        </div>
                      </div>
                      <p className="mt-2 text-[11px] leading-5 text-slate-500">
                        {late > 0 ? `${late} فات موعدها` : 'لا شيء فات موعده'}
                        {failed > 0 ? ` · ${failed} فشل ولم يُعَد` : ''}
                        {done ? ` · اليوم: ${done.passed} ناجح، ${done.failed} فاشل` : ''}
                      </p>
                    </div>
                  )
                })}
              </div>
            </Section>

            <Section title="بانتظار الاختبار الآن" subtitle="الطلبات التي وصلت للمرحلة ولم تأخذ اختباراً ناجحاً بعد">
              {overview.queue.length === 0 ? (
                <p className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-bold text-emerald-800">
                  لا يوجد شيء بانتظار الاختبار.
                </p>
              ) : (
                <div className="space-y-4">
                  {STAGES.filter(stage => (queueByStage[stage] || []).length > 0).map(stage => {
                    const items = queueByStage[stage]
                    const expanded = expandedStage === stage
                    const shown = expanded ? items : items.slice(0, 6)
                    return (
                      <div key={stage}>
                        <p className="mb-2 text-sm font-black text-slate-800">{STAGE_LABEL[stage]} <span className="text-slate-400">({items.length})</span></p>
                        <ul className="space-y-1.5">
                          {shown.map(item => <QueueRow key={`${item.stage}-${item.order_id}`} item={item} />)}
                        </ul>
                        {items.length > 6 ? (
                          <button
                            type="button"
                            onClick={() => setExpandedStage(expanded ? null : stage)}
                            className="mt-2 text-xs font-bold text-teal-700 hover:underline"
                          >
                            {expanded ? 'عرض أقل' : `عرض الكل (${items.length})`}
                          </button>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}
            </Section>

            <Section title="التغطية" subtitle="من كل الطلبات التي وصلت للمرحلة، كم أخذ اختباراً (ناجحاً أو فاشلاً)">
              <div className="overflow-x-auto rounded-2xl border border-stone-200 bg-white shadow-sm">
                <table className="w-full min-w-[420px] text-sm">
                  <thead>
                    <tr className="border-b border-stone-200 text-xs text-slate-500">
                      <th className="px-4 py-3 text-start font-bold">المرحلة</th>
                      <th className="px-4 py-3 text-start font-bold">آخر 7 أيام</th>
                      <th className="px-4 py-3 text-start font-bold">السبعة قبلها</th>
                    </tr>
                  </thead>
                  <tbody>
                    {STAGES.map(stage => {
                      const row = coverage[stage] || {}
                      const cell = (value?: { reached: number; tested: number }) => value
                        ? <><span className="font-black tabular-nums text-slate-900">{percent(value.tested, value.reached)}</span> <span className="text-xs text-slate-500">({value.tested} من {value.reached})</span></>
                        : '—'
                      return (
                        <tr key={stage} className="border-b border-stone-100 last:border-0">
                          <td className="px-4 py-3 font-bold text-slate-800">{STAGE_LABEL[stage]}</td>
                          <td className="px-4 py-3">{cell(row.current)}</td>
                          <td className="px-4 py-3">{cell(row.previous)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </Section>

            {ownerAlerts ? (
              <Section
                title="التنبيهات الآن"
                subtitle={ownerAlerts.enabled && ownerAlerts.owner_enabled
                  ? 'نفس ما يصل لجوالك من المساعد (من 9 صباحاً إلى 11 مساءً). كل تنبيه يختفي لوحده حين يزول سببه'
                  : 'تنبيهات الجودة مطفأة من الإعدادات'}
              >
                {ownerAlerts.candidates.length === 0 ? (
                  <p className="flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-bold text-emerald-800">
                    <CheckCircle2 className="h-4 w-4" /> لا تنبيهات الآن.
                  </p>
                ) : (
                  <div className="grid gap-3 lg:grid-cols-3">
                    {OWNER_ALERT_GROUPS.map(group => {
                      const list = ownerAlerts.candidates.filter(alert => alert.type === group.type)
                      if (list.length === 0) return null
                      return (
                        <div key={group.type} className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
                          <p className="mb-2 flex items-center justify-between gap-2 text-sm font-black text-slate-800">
                            <span className="flex items-center gap-2">
                              <BellRing className={`h-4 w-4 ${group.tone === 'bad' ? 'text-red-600' : group.tone === 'warn' ? 'text-amber-600' : 'text-sky-600'}`} />
                              {group.title}
                            </span>
                            <Flag tone={group.tone}>{list.length}</Flag>
                          </p>
                          <ul className="space-y-2">
                            {list.map(alert => (
                              <li key={alert.key} className="rounded-xl border border-stone-100 bg-stone-50 px-3 py-2">
                                <p className="text-xs font-black leading-5 text-slate-800">{alert.title}</p>
                                {alert.body ? <p className="mt-0.5 text-[11px] leading-5 text-slate-600">{alert.body}</p> : null}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )
                    })}
                  </div>
                )}
              </Section>
            ) : null}

            <QualityCasesPanel days={days} />

            {totals ? (
              <Section title="جدّية الاختبار" subtitle={`آخر ${overview.days} يوم — إشارات تفرّق بين فحص فستان و«تمشية»`}>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Tile label="اختبارات محفوظة" value={totals.attempts} hint={`${totals.passed} ناجح · ${totals.failed} فاشل`} />
                  <Tile
                    label="فاشل (الاختبار كشف شيئاً)"
                    value={totals.failed}
                    tone={totals.attempts > 0 && totals.failed === 0 ? 'bad' : 'neutral'}
                    hint="صفر فاشل من عشرات الاختبارات يعني أن الاختبار لا يكشف"
                  />
                  <Tile label="متلاحقة" value={totals.back_to_back} tone={totals.back_to_back > 0 ? 'warn' : 'good'} hint="أقل من 3 دقائق بعد اختباره السابق" />
                  <Tile label="ضمن دفعة" value={totals.in_batch} tone={totals.in_batch > 0 ? 'bad' : 'good'} hint="ثالث اختبار أو أكثر خلال 10 دقائق" />
                  <Tile label="قبل جاهزية الفستان" value={totals.before_ready} tone={totals.before_ready > 0 ? 'bad' : 'good'} hint="بروفا ثانية اختُبرت قبل أن يعلّمها الخياط جاهزة" />
                  <Tile label="إعادة سريعة بعد فشل" value={totals.quick_retry} tone={totals.quick_retry > 0 ? 'bad' : 'good'} hint="نجح بأقل من 5 دقائق بعد فشله" />
                  <Tile label="فُتحت وتُركت" value={totals.abandoned} tone={totals.abandoned > 0 ? 'warn' : 'good'} hint="اختبار بدأ ولم يُحفظ" />
                  <Tile label="المدة الوسطى" value={formatDuration(totals.median_duration_ms)} hint={`من ${totals.with_session} اختبار مقيس`} />
                  {extras ? (
                    <>
                      <Tile label="اختبار قصير بالأرقام" value={extras.quick_attempts} hint={`هامش السماح ${extras.tolerance} إنش`} />
                      <Tile label="أرقام منسوخة" value={extras.all_exact} tone={extras.all_exact > 0 ? 'bad' : 'good'} hint="كل أرقامه مطابقة حرفياً لمقاس الطلب" />
                      <Tile label="فيها رقم «مقصود»" value={extras.with_intended} tone={extras.with_intended > 0 ? 'warn' : 'good'} hint="رقم خارج الهامش قال إنه مقصود وكتب السبب" />
                      <Tile label="فيها «تجاوز»" value={extras.with_override ?? 0} tone={(extras.with_override ?? 0) > 0 ? 'bad' : 'good'} hint="رقم خارج الهامش مرّقه المختبِر على مسؤوليته بسبب مكتوب" />
                      <Tile label="فيها «ما بينطبق»" value={extras.with_not_applicable ?? 0} tone={(extras.with_not_applicable ?? 0) > 0 ? 'warn' : 'good'} hint="نقطة ما انقاست لأن المختبِر قال إنها ما إلها معنى بهالفستان" />
                      <Tile label="محاولة قبل تعليم الخياط" value={extras.blocked} tone={extras.blocked > 0 ? 'bad' : 'good'} hint="فتح اختبار بروفا ثانية لم يعلّمها الخياط جاهزة، ومُنع" />
                    </>
                  ) : null}
                </div>

                {totals.with_session > 0 ? (
                  <div className="mt-4 rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
                    <p className="mb-3 text-xs font-black text-slate-700">توزيع مدة الاختبار (من الفتح إلى الحفظ)</p>
                    <ul className="space-y-2">
                      {durationBuckets.map(bucket => (
                        <li key={bucket.label} className="flex items-center gap-3 text-xs">
                          <span className="w-24 flex-none text-slate-600">{bucket.label}</span>
                          <span className="h-3 flex-1 overflow-hidden rounded-full bg-stone-100">
                            <span className={`block h-full rounded-full ${bucket.tone}`} style={{ width: `${(bucket.value / maxBucket) * 100}%` }} />
                          </span>
                          <span className="w-8 flex-none text-end font-black tabular-nums text-slate-800">{bucket.value}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-3 text-[11px] leading-5 text-slate-500">
                      لا يوجد حد «سريع جداً» بعد: يُضبط من هذه الأرقام بعد أسبوعين من القياس.
                    </p>
                  </div>
                ) : null}
              </Section>
            ) : null}

            <Section title="لكل شخص" subtitle={`آخر ${overview.days} يوم`}>
              {overview.people.length === 0 ? (
                <p className="rounded-2xl border border-stone-200 bg-white p-4 text-sm text-slate-500">لا اختبارات في هذه الفترة.</p>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-stone-200 bg-white shadow-sm">
                  <table className="w-full min-w-[720px] text-sm">
                    <thead>
                      <tr className="border-b border-stone-200 text-xs text-slate-500">
                        {['الاسم', 'اختبارات', 'أولى / ثانية / نهائي', 'فاشل', 'المدة الوسطى', 'أقل من دقيقة', 'متلاحقة', 'ضمن دفعة', 'قبل الجاهزية', 'متروكة'].map(head => (
                          <th key={head} className="px-3 py-3 text-start font-bold">{head}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {overview.people.map(person => (
                        <tr key={person.user_id} className="border-b border-stone-100 last:border-0">
                          <td className="px-3 py-3 font-bold text-slate-800">{person.name}</td>
                          <td className="px-3 py-3 font-black tabular-nums">{person.attempts}</td>
                          <td className="px-3 py-3 tabular-nums text-slate-600">{person.first_proof} / {person.second_proof} / {person.final_dress}</td>
                          <td className="px-3 py-3 tabular-nums">{person.failed}</td>
                          <td className="px-3 py-3 tabular-nums">{formatDuration(person.median_duration_ms)}</td>
                          <td className="px-3 py-3 tabular-nums">{person.with_session > 0 ? person.under_1m : '—'}</td>
                          <td className={`px-3 py-3 tabular-nums ${person.back_to_back > 0 ? 'font-bold text-amber-700' : ''}`}>{person.back_to_back}</td>
                          <td className={`px-3 py-3 tabular-nums ${person.in_batch > 0 ? 'font-bold text-red-700' : ''}`}>{person.in_batch}</td>
                          <td className={`px-3 py-3 tabular-nums ${person.before_ready > 0 ? 'font-bold text-red-700' : ''}`}>{person.before_ready}</td>
                          <td className="px-3 py-3 tabular-nums">{person.abandoned}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>

            <Section title="آخر الاختبارات" subtitle="اضغط على اختبار مقيس لترى خطه الزمني: كم بقي في كل خطوة ومتى لمس كل بند">
              {overview.recent.length === 0 ? (
                <p className="rounded-2xl border border-stone-200 bg-white p-4 text-sm text-slate-500">لا اختبارات في هذه الفترة.</p>
              ) : (
                <ul className="space-y-1.5">
                  {overview.recent.map(attempt => (
                    <AttemptRow key={attempt.id} attempt={attempt} namesReliable={namesReliable} extra={extras?.attempts?.[attempt.id]} />
                  ))}
                </ul>
              )}
            </Section>

            {overview.abandoned.length > 0 ? (
              <Section title="اختبارات فُتحت وتُركت" subtitle="بدأ الاختبار ثم أُغلق بلا حفظ، أو بقي مفتوحاً أكثر من نصف ساعة">
                <ul className="space-y-1.5">
                  {overview.abandoned.map(session => (
                    <li key={session.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2.5">
                      <ClipboardCheck className="h-4 w-4 flex-none text-amber-600" />
                      <span className="text-sm font-bold text-slate-800">{STAGE_LABEL[session.stage]}</span>
                      <span className="font-mono text-xs font-bold text-slate-500">#{session.order_number || '—'}</span>
                      <span className="text-sm text-slate-700">{session.client_name || '—'}</span>
                      <span className="text-xs text-slate-500">{formatDateTime(session.opened_at)}</span>
                      <span className="text-xs font-bold text-slate-700">{session.name}</span>
                      <Flag tone="warn">{session.still_open ? 'ما زال مفتوحاً' : `تُرك بعد ${formatDuration(session.duration_ms)}`}</Flag>
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}

            {extras && extras.blocks.length > 0 ? (
              <Section title="محاولات اختبار قبل تعليم الخياط" subtitle="فتح اختبار البروفا الثانية والخياط لم يضغط «البروفا الثانية جاهزة». النظام منع الاختبار وطلب منه أن يطلب من الخياط تعليمها">
                <ul className="space-y-1.5">
                  {extras.blocks.map(block => (
                    <li key={block.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2.5">
                      <Lock className="h-4 w-4 flex-none text-red-600" />
                      <span className="text-sm font-bold text-slate-800">{STAGE_LABEL[block.stage]}</span>
                      <span className="font-mono text-xs font-bold text-slate-500">#{block.order_number || '—'}</span>
                      <span className="text-sm text-slate-700">{block.client_name || '—'}</span>
                      <span className="text-xs text-slate-500">{formatDateTime(block.created_at)}</span>
                      <span className="text-xs font-bold text-slate-700">{block.name}</span>
                      <span className="text-xs text-slate-500">الخياط: {block.tailor || 'غير محدد'}</span>
                      {block.now_ready ? <Flag tone="good">علّمها الخياط بعدها</Flag> : <Flag tone="warn">لم تُعلَّم بعد</Flag>}
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}

            <details className="rounded-2xl border border-stone-200 bg-white p-4 text-xs leading-7 text-slate-600">
              <summary className="cursor-pointer text-sm font-black text-slate-800">كيف تُحسب هذه الأرقام؟</summary>
              <ul className="mt-3 list-disc space-y-1 ps-5">
                <li>كل الأرقام من استعلام ثابت في القاعدة، بلا ذكاء اصطناعي. وقت فتح الاختبار ووقت حفظه من ساعة القاعدة لا من التابلت.</li>
                <li><b>وصل للمرحلة:</b> البروفا الأولى بموعد بروفتها، البروفا الثانية بموعدها (المعدّل وإلا قبل التسليم بيوم)، والنهائي بيوم إنهاء الخياط للفستان. بلا المحذوف والملغى والحجز المسبق.</li>
                <li><b>بانتظار الاختبار:</b> الأولى: طلب مفتوح لم يُقص وموعد بروفته اليوم أو فات (آخر 21 يوماً). الثانية: الخياط علّمها جاهزة أو موعدها اليوم أو فات. النهائي: طلب مكتمل لم يُسلَّم أنهاه الخياط خلال 30 يوماً.</li>
                <li><b>متلاحق:</b> حُفظ بأقل من 3 دقائق بعد اختبار نفس الشخص السابق. <b>ضمن دفعة:</b> ثالث اختبار أو أكثر لنفس الشخص خلال 10 دقائق.</li>
                <li><b>قبل جاهزية الفستان:</b> اختبار بروفا ثانية حُفظ قبل أن يضغط الخياط «البروفا الثانية جاهزة».</li>
                <li><b>متروك:</b> اختبار فُتح وأُغلق بلا حفظ، أو بقي مفتوحاً أكثر من 30 دقيقة.</li>
                <li><b>الاختبار القصير بالأرقام:</b> المختبِر يكتب ما قاسه، والقاعدة هي التي تقارنه بمقاس الطلب وتحسب النتيجة. يفشل إذا رقم خارج هامش السماح ولم يُعلَّم «مقصود»، أو تعديل سابق «لم يتم»، أو بند نظرة «لا».</li>
                <li><b>أرقام منسوخة:</b> اختبار قصير كل أرقامه (3 فأكثر) مطابقة حرفياً لمقاس الطلب. القياس الحقيقي يختلف غالباً بربع أو نصف إنش، فتكراره إشارة لنسخ الأرقام لا دليل قاطع.</li>
                <li><b>التنبيهات:</b> قاعدة ثابتة تُحسب كل 5 دقائق. «اختبار لم يُعمل»: بروفا ثانية علّمها الخياط جاهزة وموعدها اليوم أو فات، أو فستان منتهٍ موعد تسليمه غداً أو أقرب. الأقدم يأتي في ملخص واحد باليوم. «لم تُعلَّم جاهزة»: موعد البروفا الثانية اليوم (بعد 4 العصر) أو فات. والإشارات: أرقام منسوخة، 3 اختبارات خلال 10 دقائق، ومحاولة اختبار قبل تعليم الخياط.</li>
                <li><b>أسئلة الجودة:</b> يُفتح السؤال حين يسجّل الاستقبال تعديل «بروفا ثانية» على فستان آخر اختبار بروفا ثانية له ناجح، أو تعديل «بعد التسليم» على فستان اختباره النهائي ناجح. الذكاء يحدد هل كان الاختبار يقدر يكشف المطلوب: إن نعم يذهب السؤال للمختبِر، وإن لا يُغلق على مصدره، وإن لم يتأكد يأتيك. إن لم يفرز خلال 6 ساعات يخرج السؤال بنص ثابت. بعد 24 ساعة بلا جواب يصلك تنبيه.</li>
                <li><b>محاولة قبل تعليم الخياط:</b> فتح اختبار بروفا ثانية لطلب لم يضغط خياطه «البروفا الثانية جاهزة». تُحسب مرة واحدة لكل طلب كل نصف ساعة.</li>
              </ul>
            </details>
          </>
        )}
      </main>
    </div>
  )
}
