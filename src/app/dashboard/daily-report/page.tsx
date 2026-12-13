'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowRight, Loader2, RefreshCw, Sparkles } from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { supabase } from '@/lib/supabase'
import { useWorkerPermissions } from '@/hooks/useWorkerPermissions'
import { dailyReportHeadline, type DailyOrderRow, type DailyReportFacts, type DailyReportRecord } from '@/lib/assistant/daily-report'

/**
 * تقرير اليوم — المساعد الذكي (المرحلة 1). صلاحية «التقارير».
 * الأرقام والقوائم من النظام مباشرة؛ فقرة «أهم ما يحتاج انتباهك» يكتبها Opus على كمبيوتر المالك.
 * البيانات عبر /api/assistant/daily-report/.
 */

interface Payload {
  report: DailyReportRecord | null
  dates?: string[]
  today: string
  assistantOnline: boolean
  error?: string
}

const POLL_MS = 8000
const POLL_LIMIT = 40

const number = (value: number) => new Intl.NumberFormat('ar-SA').format(value)
const longDate = (date: string) =>
  new Intl.DateTimeFormat('ar-SA-u-ca-gregory', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
const shortDate = (date: string) =>
  new Intl.DateTimeFormat('ar-SA-u-ca-gregory', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
const clock = (iso: string) =>
  new Intl.DateTimeFormat('ar-SA', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Riyadh' }).format(new Date(iso))

function Stat({ value, label, tone = 'plain' }: { value: number; label: string; tone?: 'plain' | 'alert' | 'warn' }) {
  const color = value === 0 || tone === 'plain' ? 'text-[#183d32]' : tone === 'alert' ? 'text-[#b3261e]' : 'text-[#a15c00]'
  return (
    <div className="rounded-xl border border-[#ced7c8] bg-white p-4">
      <p className={`text-3xl font-bold tabular-nums ${color}`}>{number(value)}</p>
      <p className="mt-1 text-xs leading-5 text-[#627367]">{label}</p>
    </div>
  )
}

function Section({ title, count, note, href, hrefLabel, children }: {
  title: string; count?: number; note?: string; href?: string; hrefLabel?: string; children: ReactNode
}) {
  return (
    <section className="overflow-hidden rounded-2xl border border-[#ced7c8] bg-white" aria-label={title}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e2e7dc] bg-[#edf1e7] px-5 py-4">
        <div>
          <h2 className="text-lg font-bold">{title}{count !== undefined && <span className="mr-2 text-base font-semibold tabular-nums text-[#527367]">({number(count)})</span>}</h2>
          {note && <p className="mt-1 text-xs leading-5 text-[#627367]">{note}</p>}
        </div>
        {href && <Link href={href} className="text-sm font-semibold text-[#2f7a55] hover:underline">{hrefLabel}</Link>}
      </header>
      {children}
    </section>
  )
}

const Empty = ({ children }: { children: ReactNode }) => <p className="px-5 py-4 text-sm text-[#627367]">{children}</p>
const Tag = ({ children, tone = 'plain' }: { children: ReactNode; tone?: 'plain' | 'alert' }) => (
  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${tone === 'alert' ? 'bg-red-50 text-[#b3261e]' : 'bg-[#edf1e7] text-[#527367]'}`}>{children}</span>
)
const More = ({ shown, total }: { shown: number; total: number }) =>
  total > shown ? <p className="border-t border-[#e2e7dc] px-5 py-3 text-xs text-[#627367]">يظهر أول {number(shown)} من {number(total)}.</p> : null

function OrderList({ rows, total, mode, customerBasis = false }: { rows: DailyOrderRow[]; total: number; mode: 'late' | 'workshop' | 'upcoming'; customerBasis?: boolean }) {
  return (
    <>
      <ul className="divide-y divide-[#e2e7dc]">
        {rows.map(row => (
          <li key={row.number} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-sm">
            <span className="w-16 shrink-0 font-bold tabular-nums" dir="ltr">{row.number}</span>
            <span className="min-w-0 flex-1 truncate">{row.client}</span>
            <span className="flex flex-wrap items-center gap-1.5">
              {row.urgent && <Tag tone="alert">مستعجل</Tag>}
              {mode === 'late' && !customerBasis && row.pastCustomerDate && <Tag tone="alert">تجاوز موعد العميلة</Tag>}
              {row.preBooking && <Tag>حجز مسبق</Tag>}
              {!row.cut && <Tag>لم يُقص</Tag>}
              {row.worker ? <Tag>{row.worker}</Tag> : <Tag tone="alert">بلا خياط</Tag>}
            </span>
            <span className={`w-24 shrink-0 text-left text-xs font-semibold tabular-nums ${mode === 'late' ? 'text-[#b3261e]' : mode === 'workshop' ? 'text-[#9a5b00]' : 'text-[#527367]'}`}>
              {mode === 'late' ? `متأخر ${number(row.days)} يوم` : mode === 'workshop' ? `فات الورشة بـ${number(row.days)} يوم` : row.days === 0 ? 'اليوم' : shortDate(row.due)}
            </span>
          </li>
        ))}
      </ul>
      <More shown={rows.length} total={total} />
    </>
  )
}

function Facts({ facts }: { facts: DailyReportFacts }) {
  const maxOpen = Math.max(1, ...facts.workers.map(worker => worker.open))
  // منذ 13 ديسمبر 2026: «متأخر» = فات موعد الزبونة؛ التقارير الأقدم محسوبة على موعد الورشة
  const customerBasis = facts.lateBasis === 'customer'
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat value={facts.late.total} label={customerBasis ? 'طلب فات موعد الزبونة' : 'طلب متأخر عن موعد الورشة'} tone="alert" />
        <Stat value={facts.dueToday.total} label="موعدها اليوم" tone="warn" />
        <Stat value={facts.proofsToday.length} label="بروفا اليوم" />
        <Stat value={facts.appointmentsToday.length} label="موعد اليوم" />
        <Stat value={facts.storeOrders.total} label="طلب متجر ينتظر التجهيز" tone="warn" />
        <Stat value={facts.ready.total} label="جاهز لم يُستلم" />
      </div>

      <Section
        title="الطلبات المتأخرة" count={facts.late.total} href="/dashboard/orders" hrefLabel="فتح الطلبات"
        note={facts.late.total
          ? customerBasis
            ? `فات موعد الزبونة نفسه · ${number(facts.late.unassigned)} بلا خياط · ${number(facts.late.preBooking)} حجز مسبق`
            : `${number(facts.late.pastCustomerDate)} تجاوزت موعد العميلة · ${number(facts.late.unassigned)} بلا خياط · ${number(facts.late.preBooking)} حجز مسبق`
          : undefined}
      >
        {facts.late.total ? <OrderList rows={facts.late.rows} total={facts.late.total} mode="late" customerBasis={customerBasis} /> : <Empty>لا توجد طلبات متأخرة.</Empty>}
      </Section>

      {facts.pastWorkshop?.total ? (
        <Section title="فات موعد الورشة — الزبونة لسا موعدها ما إجا" count={facts.pastWorkshop.total} note="مو تأخير: تنبيه للورشة بس، لأن موعد الورشة قبل موعد الزبونة بيومين.">
          <OrderList rows={facts.pastWorkshop.rows} total={facts.pastWorkshop.total} mode="workshop" />
        </Section>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="موعدها اليوم" count={facts.dueToday.total}>
          {facts.dueToday.total ? <OrderList rows={facts.dueToday.rows} total={facts.dueToday.total} mode="upcoming" /> : <Empty>لا طلبات موعدها اليوم.</Empty>}
        </Section>
        <Section title={`خلال ${number(facts.dueSoon.days)} أيام`} count={facts.dueSoon.total}>
          {facts.dueSoon.total ? <OrderList rows={facts.dueSoon.rows} total={facts.dueSoon.total} mode="upcoming" /> : <Empty>لا طلبات قريبة.</Empty>}
        </Section>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="بروفات اليوم" count={facts.proofsToday.length} href="/dashboard/order-schedule" hrefLabel="مواعيد الطلبات">
          {facts.proofsToday.length ? (
            <ul className="divide-y divide-[#e2e7dc]">
              {facts.proofsToday.map(row => (
                <li key={`${row.number}-${row.kind}`} className="flex items-center gap-4 px-5 py-3 text-sm">
                  <span className="w-16 shrink-0 font-bold tabular-nums" dir="ltr">{row.number}</span>
                  <span className="min-w-0 flex-1 truncate">{row.client}</span>
                  <Tag>{row.kind === 'first' ? 'بروفا أولى' : 'بروفا ثانية'}</Tag>
                  {row.worker ? <Tag>{row.worker}</Tag> : <Tag tone="alert">بلا خياط</Tag>}
                </li>
              ))}
            </ul>
          ) : <Empty>لا بروفات اليوم.</Empty>}
        </Section>
        <Section title="مواعيد اليوم" count={facts.appointmentsToday.length} href="/dashboard/appointments" hrefLabel="المواعيد">
          {facts.appointmentsToday.length ? (
            <ul className="divide-y divide-[#e2e7dc]">
              {facts.appointmentsToday.map((row, index) => (
                <li key={index} className="flex items-center gap-4 px-5 py-3 text-sm">
                  <span className="w-14 shrink-0 font-bold tabular-nums" dir="ltr">{row.time}</span>
                  <span className="min-w-0 flex-1 truncate">{row.client}</span>
                  <span className="shrink-0 text-xs text-[#627367]">{row.service}</span>
                </li>
              ))}
            </ul>
          ) : <Empty>لا مواعيد محجوزة اليوم.</Empty>}
        </Section>
      </div>

      <Section title="حمل الخياطين" note={`${number(facts.openTotal)} طلب مفتوح، منها ${number(facts.unassignedTotal)} بلا خياط و${number(facts.unprinted)} لم يُطبع`}>
        {facts.workers.length ? (
          <ul className="divide-y divide-[#e2e7dc]">
            {facts.workers.map(worker => (
              <li key={worker.name} className="flex items-center gap-4 px-5 py-3 text-sm">
                <span className="w-28 shrink-0 truncate font-semibold">{worker.name}</span>
                <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-[#e7ece2]">
                  <span className="block h-full rounded-full bg-[#2f7a55]" style={{ width: `${Math.round((worker.open / maxOpen) * 100)}%` }} />
                </span>
                <span className="w-44 shrink-0 text-left text-xs tabular-nums text-[#627367]">
                  <b className="text-sm text-[#183d32]">{number(worker.open)}</b> مفتوح
                  {worker.late > 0 && <span className="font-semibold text-[#b3261e]"> · {number(worker.late)} متأخر</span>}
                  {worker.dueThisWeek > 0 && <span> · {number(worker.dueThisWeek)} هذا الأسبوع</span>}
                </span>
              </li>
            ))}
          </ul>
        ) : <Empty>لا طلبات مسندة لخياطين.</Empty>}
      </Section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section
          title="جاهزة لم تُستلم" count={facts.ready.total} href="/dashboard/completed-orders" hrefLabel="الطلبات المكتملة"
          note={facts.ready.total ? `${number(facts.ready.over30Days)} منذ أكثر من شهر · المتبقي عليها ${number(facts.ready.remainingTotal)} ر.س` : undefined}
        >
          {facts.ready.total ? (
            <>
              <ul className="divide-y divide-[#e2e7dc]">
                {facts.ready.rows.map(row => (
                  <li key={row.number} className="flex items-center gap-4 px-5 py-3 text-sm">
                    <span className="w-16 shrink-0 font-bold tabular-nums" dir="ltr">{row.number}</span>
                    <span className="min-w-0 flex-1 truncate">{row.client}</span>
                    {row.remaining > 0 && <span className="shrink-0 text-xs tabular-nums text-[#627367]">متبقٍ {number(row.remaining)}</span>}
                    <span className="w-20 shrink-0 text-left text-xs font-semibold tabular-nums text-[#a15c00]">منذ {number(row.days)} يوم</span>
                  </li>
                ))}
              </ul>
              <p className="border-t border-[#e2e7dc] px-5 py-3 text-xs text-[#627367]">الأقدم أولاً{facts.ready.total > facts.ready.rows.length ? `، أول ${number(facts.ready.rows.length)} من ${number(facts.ready.total)}` : ''}.</p>
            </>
          ) : <Empty>لا طلبات جاهزة تنتظر الاستلام.</Empty>}
        </Section>

        <div className="space-y-6">
          <Section title="طلبات المتجر تنتظر التجهيز" count={facts.storeOrders.total} href="/dashboard/accounting/fabrics/online-orders" hrefLabel="طلبات المتجر">
            {facts.storeOrders.total ? (
              <ul className="divide-y divide-[#e2e7dc]">
                {facts.storeOrders.rows.map(row => (
                  <li key={row.number} className="flex items-center gap-4 px-5 py-3 text-sm">
                    <span className="w-24 shrink-0 font-bold tabular-nums" dir="ltr">{row.number}</span>
                    <span className="min-w-0 flex-1 truncate">{row.client}</span>
                    <span className="shrink-0 text-xs font-semibold tabular-nums text-[#a15c00]">{row.days === 0 ? 'اليوم' : `منذ ${number(row.days)} يوم`}</span>
                  </li>
                ))}
              </ul>
            ) : <Empty>لا طلبات مدفوعة تنتظر التجهيز.</Empty>}
          </Section>

          <Section title="أمس">
            <ul className="divide-y divide-[#e2e7dc] text-sm">
              <li className="flex justify-between px-5 py-3"><span>طلبات جديدة</span><b className="tabular-nums">{number(facts.yesterday.newOrders)}</b></li>
              <li className="flex justify-between px-5 py-3"><span>طلبات سُلّمت</span><b className="tabular-nums">{number(facts.yesterday.delivered)}</b></li>
              <li className="flex justify-between px-5 py-3"><span>تعديلات استُلمت</span><b className="tabular-nums">{number(facts.alterations.yesterday)}</b></li>
              <li className="flex justify-between px-5 py-3"><span>تعديلات آخر 7 أيام</span><b className="tabular-nums">{number(facts.alterations.last7Days)}</b></li>
            </ul>
          </Section>
        </div>
      </div>
    </div>
  )
}

export default function DailyReportPage() {
  const router = useRouter()
  const { user, isLoading: authLoading } = useAuthStore()
  const { can, isLoading: permissionsLoading } = useWorkerPermissions()
  const isLoading = authLoading || permissionsLoading
  const allowed = !!user && can('reports.view')
  const [payload, setPayload] = useState<Payload | null>(null)
  const [date, setDate] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const polls = useRef(0)

  useEffect(() => {
    if (!isLoading && !user) router.replace('/login')
    else if (!isLoading && !allowed) router.replace('/dashboard')
  }, [user, isLoading, allowed, router])

  const call = useCallback(async (method: 'GET' | 'POST', forDate = '', quiet = false) => {
    if (!quiet) { setLoading(true); setError('') }
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('انتهت الجلسة؛ سجل الدخول من جديد.')
      const response = await fetch(`/api/assistant/daily-report/${method === 'GET' && forDate ? `?date=${forDate}` : ''}`, {
        method, headers: { Authorization: `Bearer ${session.access_token}` }, cache: 'no-store',
      })
      const body = await response.json() as Payload
      if (!response.ok) throw new Error(body.error ?? 'تعذر تحميل التقرير.')
      // رد «تحديث» لا يحمل قائمة التواريخ: تبقى القائمة السابقة ويُضاف اليوم إن لم يكن فيها.
      setPayload(previous => {
        const dates = body.dates ?? previous?.dates ?? []
        const reportDate = body.report?.report_date
        return { ...body, dates: reportDate && !dates.includes(reportDate) ? [reportDate, ...dates] : dates }
      })
      if (body.report) setDate(body.report.report_date)
    } catch (e) {
      if (!quiet) setError(e instanceof Error ? e.message : 'تعذر تحميل التقرير.')
    } finally {
      if (!quiet) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (allowed) void call('GET')
  }, [allowed, call])

  // الملخص يُكتب على كمبيوتر المساعد: نعيد القراءة حتى يصل (ما دام الكمبيوتر متصلاً).
  const report = payload?.report ?? null
  const waiting = !!report && (report.status === 'pending' || report.status === 'processing') && !!payload?.assistantOnline
  useEffect(() => {
    if (!waiting) { polls.current = 0; return }
    const timer = window.setInterval(() => {
      if (polls.current++ >= POLL_LIMIT) { window.clearInterval(timer); return }
      void call('GET', report?.report_date, true)
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [waiting, report?.report_date, call])

  if (isLoading || !allowed) return <div className="p-12 text-center text-gray-500">جاري التحقق من الصلاحية…</div>

  const facts = report?.facts ?? null
  const isToday = !!report && report.report_date === payload?.today
  const summaryLines = report?.summary?.split('\n').filter(Boolean) ?? []

  return (
    <main dir="rtl" className="min-h-screen bg-[#f4f5ef] text-[#183d32]">
      <div className="mx-auto max-w-6xl px-4 py-8 md:px-8">
        <Link href="/dashboard" className="mb-8 inline-flex items-center gap-2 text-sm text-[#527367] hover:text-[#183d32]"><ArrowRight size={18} />لوحة التحكم</Link>

        <header className="mb-7 flex flex-wrap items-end justify-between gap-5 border-b border-[#cbd4c7] pb-7">
          <div>
            <p className="mb-2 text-xs font-bold tracking-wide text-[#62786b]">المساعد الذكي</p>
            <h1 className="text-3xl font-bold md:text-4xl">تقرير اليوم</h1>
            <p className="mt-3 text-sm leading-7 text-[#627367]">
              {report ? `${longDate(report.report_date)}${report.finished_at ? ` · آخر تحديث ${clock(report.finished_at)}` : ''}` : 'ما يحتاج انتباهك اليوم في الطلبات والمواعيد والمتجر.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {(payload?.dates?.length ?? 0) > 1 && (
              <select
                value={date} aria-label="تاريخ التقرير"
                onChange={event => { setDate(event.target.value); void call('GET', event.target.value) }}
                className="rounded-lg border border-[#cbd4c7] bg-white px-3 py-2.5 text-sm font-semibold"
              >
                {payload?.dates?.map(item => <option key={item} value={item}>{item === payload.today ? 'اليوم' : longDate(item)}</option>)}
              </select>
            )}
            <button type="button" onClick={() => void call('POST')} disabled={loading} className="inline-flex items-center gap-2 rounded-lg bg-[#183d32] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#245345] disabled:opacity-50">
              {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}تحديث الآن
            </button>
          </div>
        </header>

        {error && <p role="alert" className="mb-6 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error}</p>}

        {payload === null && loading ? (
          <div className="flex justify-center p-12"><Loader2 className="animate-spin text-[#527367]" size={28} /></div>
        ) : !report ? (
          !error && (
            <div className="rounded-2xl border border-[#ced7c8] bg-white p-8 text-center">
              <p className="text-lg font-bold">لا يوجد تقرير بعد</p>
              <p className="mt-2 text-sm leading-7 text-[#627367]">يُنشأ التقرير تلقائياً كل صباح. اضغط «تحديث الآن» لإنشاء تقرير اليوم.</p>
            </div>
          )
        ) : (
          <>
            {!isToday && (
              <p className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                هذا تقرير {longDate(report.report_date)}، وأرقامه كما كانت يومها. اضغط «تحديث الآن» لتقرير اليوم.
              </p>
            )}

            <section className="mb-6 rounded-2xl border border-[#b9cdbd] bg-[#e9f2ea] p-5 md:p-6" aria-label="أهم ما يحتاج انتباهك">
              <h2 className="mb-3 flex items-center gap-2 text-lg font-bold"><Sparkles size={18} aria-hidden="true" />أهم ما يحتاج انتباهك</h2>
              {summaryLines.length > 0 ? (
                <ul className="space-y-2.5 text-[15px] leading-7">
                  {summaryLines.map((line, index) => (
                    <li key={index} className="flex gap-3"><span className="mt-3 h-1.5 w-1.5 shrink-0 rounded-full bg-[#2f7a55]" aria-hidden="true" /><span>{line}</span></li>
                  ))}
                </ul>
              ) : (
                <>
                  {facts && <p className="text-[15px] font-semibold leading-7">{dailyReportHeadline(facts)}</p>}
                  <p className="mt-2 flex items-center gap-2 text-sm text-[#527367]">
                    {waiting && <Loader2 size={14} className="animate-spin" />}
                    {report.status === 'failed' ? 'تعذر إنشاء التقرير؛ اضغط «تحديث الآن».'
                      : waiting ? 'المساعد يكتب الملخص الآن…'
                      : report.status === 'done' ? 'لم يُكتب ملخص لهذا التقرير؛ الأرقام تحته كاملة.'
                      : 'الملخص يُكتب عندما يكون كمبيوتر المساعد شغالاً؛ الأرقام تحته محدّثة.'}
                  </p>
                </>
              )}
            </section>

            {facts && <Facts facts={facts} />}
          </>
        )}
      </div>
    </main>
  )
}
