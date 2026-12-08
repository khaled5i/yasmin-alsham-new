'use client'

import { toHindi } from '@/hooks/hindi-translations'
import { useCallback, useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { AlertCircle, BadgeCheck, ChevronDown, Eye, EyeOff, RefreshCw, Wallet } from 'lucide-react'
import { payrollMoney, payrollMonth, shiftPayrollMonth } from '@/lib/payroll-display'
import {
  getMyWorkerSalarySummary,
  type WorkerSalarySummary as WorkerSalarySummaryData
} from '@/lib/services/worker-salary-summary-service'

interface WorkerSalarySummaryProps {
  userId: string
  language: 'ar' | 'en' | 'hi'
}

const HIDE_KEY = 'worker-salary-hidden'
const EPS = 0.009
const MONTH_OPTIONS = 12

export default function WorkerSalarySummary({ userId, language }: WorkerSalarySummaryProps) {
  const ar = language === 'ar'
  const tx = (arabic: string, english: string) => (ar ? arabic : language === 'hi' ? toHindi(english) : english)
  const currentMonth = payrollMonth()
  const [month, setMonth] = useState(currentMonth)
  const [summary, setSummary] = useState<WorkerSalarySummaryData | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [hasError, setHasError] = useState(false)
  const [hidden, setHidden] = useState(false)
  const [showDetails, setShowDetails] = useState(false)
  const request = useRef(0)

  useEffect(() => {
    try {
      setHidden(localStorage.getItem(HIDE_KEY) === '1')
    } catch {
      /* التخزين غير متاح: تبقى المبالغ ظاهرة */
    }
  }, [])

  const toggleHidden = () => {
    setHidden((value) => {
      try {
        localStorage.setItem(HIDE_KEY, value ? '0' : '1')
      } catch {
        /* يكفي تغيير العرض الحالي */
      }
      return !value
    })
  }

  const load = useCallback(async () => {
    const id = ++request.current
    setIsLoading(true)
    setHasError(false)
    try {
      const data = await getMyWorkerSalarySummary(userId, month)
      if (id === request.current) setSummary(data)
    } catch (error) {
      console.error('Failed to load worker salary summary:', error)
      if (id === request.current) setHasError(true)
    } finally {
      if (id === request.current) setIsLoading(false)
    }
  }, [userId, month])

  useEffect(() => {
    void load()
  }, [load])

  const money = (value: number) => (hidden ? '••••' : payrollMoney(value, ar))
  const show = (value: number) => (isLoading && !summary ? '...' : money(value))

  const monthLabel = (value: string) =>
    new Date(`${value}-15T12:00:00+03:00`).toLocaleDateString(ar ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', {
      month: 'long',
      year: 'numeric'
    })
  const monthOptions = Array.from({ length: MONTH_OPTIONS }, (_, index) => shiftPayrollMonth(currentMonth, -index))
  const paymentDate = (date: string) =>
    new Date(`${date}T12:00:00+03:00`).toLocaleDateString(ar ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', {
      day: 'numeric',
      month: 'short'
    })

  const isCurrent = month === currentMonth
  const s = summary && summary.month === month ? summary : null
  const remaining = s?.remaining ?? 0
  const overpaid = remaining < -EPS
  const fullyPaid = !!s && s.due > EPS && Math.abs(remaining) <= EPS
  const hasDebt = (s?.debt ?? 0) > EPS

  const breakdown = s
    ? [
        {
          label: s.salaryType === 'piecework' ? tx('قيمة الأعمال المسعّرة', 'Priced work') : tx('الراتب الثابت', 'Fixed salary'),
          value: s.base,
          sign: 1
        },
        { label: tx('عمل إضافي', 'Overtime'), value: s.overtime, sign: 1 },
        { label: tx('بدلات', 'Allowances'), value: s.allowances, sign: 1 },
        { label: tx('سلف مخصومة', 'Advances deducted'), value: s.advances, sign: -1 },
        { label: tx('خصم من الراتب', 'Salary deduction'), value: s.salaryDeductions, sign: -1 }
      ].filter((line, index) => index === 0 || Math.abs(line.value) > EPS)
    : []

  // الرقم الكبير: كم باقي له — أو أنه استلم كل شي — أو أنه أخذ زيادة مقدّماً
  const hero = overpaid
    ? { tone: 'sky', label: tx('أخذت زيادة مقدّماً', 'You took extra in advance'), value: show(Math.abs(remaining)) }
    : fullyPaid
      ? { tone: 'green', label: tx('استلمت راتبك كامل', 'You received your full salary'), value: null }
      : { tone: 'indigo', label: tx('باقي لك', 'Remaining for you'), value: show(Math.max(0, remaining)) }
  const heroClass =
    hero.tone === 'green'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
      : hero.tone === 'sky'
        ? 'border-sky-200 bg-sky-50 text-sky-800'
        : 'border-indigo-200 bg-indigo-50 text-indigo-800'

  return (
    <motion.section
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, delay: 0.05 }}
      className="mb-6 rounded-2xl border border-indigo-200 bg-white p-4 shadow-sm sm:mb-8 sm:p-6"
      aria-labelledby="worker-salary-title"
      dir={ar ? 'rtl' : 'ltr'}
    >
      {/* العنوان + زر إخفاء المبالغ */}
      <div className="flex items-center justify-between gap-3">
        <h2 id="worker-salary-title" className="flex items-center gap-2 text-xl font-black text-slate-900 sm:text-2xl">
          <Wallet className="h-6 w-6 shrink-0 text-indigo-600" />
          {tx('راتبي', 'My salary')}
        </h2>
        <button
          type="button"
          onClick={toggleHidden}
          className="grid h-11 w-11 place-items-center rounded-xl border border-indigo-200 text-indigo-700 transition hover:bg-indigo-50"
          title={hidden ? tx('إظهار المبالغ', 'Show amounts') : tx('إخفاء المبالغ', 'Hide amounts')}
          aria-label={hidden ? tx('إظهار المبالغ', 'Show amounts') : tx('إخفاء المبالغ', 'Hide amounts')}
          aria-pressed={hidden}
        >
          {hidden ? <Eye className="h-5 w-5" /> : <EyeOff className="h-5 w-5" />}
        </button>
      </div>

      {/* الشهر: قائمة بآخر 12 شهراً */}
      <label className="relative mt-4 block">
        <span className="sr-only">{tx('الشهر', 'Month')}</span>
        <select
          value={month}
          onChange={(event) => setMonth(event.target.value)}
          className="h-12 w-full cursor-pointer appearance-none rounded-xl border-2 border-indigo-200 bg-white pe-10 ps-4 text-base font-bold text-indigo-950 outline-none focus:border-indigo-500"
        >
          {monthOptions.map((value) => (
            <option key={value} value={value}>
              {monthLabel(value)}
              {value === currentMonth ? ` — ${tx('الشهر الحالي', 'current')}` : ''}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute end-3 top-1/2 h-5 w-5 -translate-y-1/2 text-indigo-600" />
      </label>

      {hasError ? (
        <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-rose-700" role="alert">
          <p className="flex items-center gap-2 font-bold">
            <AlertCircle className="h-5 w-5 shrink-0" />
            {tx('ما قدرنا نجيب الراتب', 'Salary summary could not be loaded')}
          </p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-3 inline-flex h-11 items-center gap-2 rounded-xl border border-rose-200 bg-white px-4 font-bold"
          >
            <RefreshCw className="h-4 w-4" /> {tx('حاول مرة ثانية', 'Try again')}
          </button>
        </div>
      ) : s && !s.hasSalary && !hasDebt ? (
        <p className="mt-4 rounded-xl bg-slate-50 px-4 py-4 text-center text-base text-slate-600">
          {tx('ما في راتب مسجّل لك بهذا الشهر', 'No salary recorded for you this month')}
        </p>
      ) : (
        <div aria-live="polite" aria-busy={isLoading}>
          {s?.suspended && (
            <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-900">
              {tx('راتبك موقوف هذا الشهر. اسأل الإدارة.', 'Your salary is on hold this month. Please contact management.')}
            </p>
          )}

          {/* الرقم الأهم بخط كبير */}
          <div className={`mt-4 rounded-2xl border-2 px-4 py-5 text-center ${heroClass}`}>
            {hero.value === null ? (
              <p className="flex items-center justify-center gap-2 text-xl font-black sm:text-2xl">
                <BadgeCheck className="h-7 w-7 shrink-0" />
                {hero.label}
              </p>
            ) : (
              <>
                <p className="text-base font-bold">{hero.label}</p>
                <p className="mt-1 text-4xl font-black tabular-nums text-slate-950 sm:text-5xl">{hero.value}</p>
              </>
            )}
          </div>

          {/* سطرين بس: كم راتبه وكم استلم — والدين إذا في */}
          <dl className="mt-3 divide-y divide-slate-100 rounded-2xl border border-slate-100 text-base">
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <dt className="font-bold text-slate-600">{tx('راتبك', 'Total salary')}</dt>
              <dd className="text-lg font-black tabular-nums text-slate-900">{show(s?.due ?? 0)}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <dt className="font-bold text-slate-600">{tx('استلمت', 'Paid to you')}</dt>
              <dd className="text-lg font-black tabular-nums text-emerald-700">{show(s?.paid ?? 0)}</dd>
            </div>
            {hasDebt && (
              <div className="flex items-center justify-between gap-3 bg-amber-50 px-4 py-3">
                <dt className="font-bold text-amber-800">{tx('عليك دين', 'Your debt')}</dt>
                <dd className="text-lg font-black tabular-nums text-amber-900">{show(s?.debt ?? 0)}</dd>
              </div>
            )}
          </dl>

          {/* التفاصيل مخفية حتى يضغط عليها */}
          {s && (s.hasSalary || s.payments.length > 0) && (
            <div className="mt-3">
              <button
                type="button"
                aria-expanded={showDetails}
                onClick={() => setShowDetails((value) => !value)}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
              >
                {showDetails ? tx('إخفاء التفاصيل', 'Hide details') : tx('شوف التفاصيل', 'Show details')}
                <ChevronDown className={`h-4 w-4 transition-transform ${showDetails ? 'rotate-180' : ''}`} />
              </button>

              {showDetails && (
                <div className="mt-3 space-y-3 text-sm">
                  <dl className="space-y-2 rounded-xl bg-slate-50 p-4">
                    {breakdown.map((line) => (
                      <div key={line.label} className="flex items-center justify-between gap-3">
                        <dt className="text-slate-600">{line.label}</dt>
                        <dd className={`font-bold tabular-nums ${line.sign < 0 ? 'text-rose-700' : 'text-slate-900'}`}>
                          {line.sign < 0 && !hidden ? '− ' : ''}
                          {money(line.value)}
                        </dd>
                      </div>
                    ))}
                  </dl>

                  <div className="rounded-xl bg-slate-50 p-4">
                    <h3 className="font-black text-slate-800">{tx('الدفعات', 'Payments')}</h3>
                    {s.payments.length === 0 ? (
                      <p className="mt-2 text-slate-500">{tx('لسا ما في دفعات', 'No payments yet')}</p>
                    ) : (
                      <ul className="mt-2 space-y-2">
                        {s.payments.map((payment) => (
                          <li key={payment.id} className="flex items-center justify-between gap-3">
                            <span className="text-slate-600">
                              {paymentDate(payment.date)}
                              {payment.isDebtSettlement && (
                                <span className="ms-2 rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-bold text-teal-700">
                                  {tx('تسوية دين', 'Debt settlement')}
                                </span>
                              )}
                            </span>
                            <span className="font-bold tabular-nums text-emerald-800">{money(payment.amount)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {s.salaryType === 'piecework' && isCurrent && (
                    <p className="text-xs text-slate-500">
                      {tx('راتبك بيزيد مع كل قطعة بتتسعّر لك هذا الشهر.', 'Your salary grows with every piece priced this month.')}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </motion.section>
  )
}
