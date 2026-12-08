'use client'

import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, BellRing, X } from 'lucide-react'
import toast from 'react-hot-toast'
import type { DashboardLanguage } from '@/hooks/useTranslation'
import type { WorkerPrompt, WorkerTaskAlteration, WorkerTaskOrder } from '@/lib/worker-tasks'
import { TASK_COPY, TASK_FN, pickCopy } from './worker-task-copy'

const SESSION_KEY = 'worker-task-prompts-dismissed'

function readDismissed(): Set<string> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(SESSION_KEY) || '[]') as string[])
  } catch {
    return new Set()
  }
}

/**
 * نوافذ التذكير عند فتح صفحة الطلبات (العامل): واحدة كل مرة، الأشد أولاً.
 * «لسا» يخفي السؤال حتى الفتح التالي للنظام (الجلسة)؛ التحذيرات لا «لسا» فيها —
 * الإغلاق يخفيها لهذه الزيارة فقط فتعود في المرة القادمة حتى يعلّم العامل الزر.
 */
export default function WorkerTaskPrompts({
  prompts,
  language,
  onMarkSecondProof,
  onMarkSecondProofLate,
  onSetAlterationDone,
}: {
  prompts: WorkerPrompt[]
  language: DashboardLanguage
  onMarkSecondProof: (order: WorkerTaskOrder) => Promise<boolean>
  onMarkSecondProofLate: (order: WorkerTaskOrder, alteration: WorkerTaskAlteration) => Promise<boolean>
  onSetAlterationDone: (alterationId: string, done: boolean, late: boolean) => Promise<{ error: string | null }>
}) {
  const [sessionDismissed, setSessionDismissed] = useState<Set<string>>(() => new Set())
  const [viewDismissed, setViewDismissed] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)

  useEffect(() => { setSessionDismissed(readDismissed()) }, [])

  const current = useMemo(
    () => prompts.find(p => !sessionDismissed.has(p.key) && !viewDismissed.has(p.key)) ?? null,
    [prompts, sessionDismissed, viewDismissed],
  )
  if (!current) return null

  const c = (copy: Record<DashboardLanguage, string>) => pickCopy(language, copy)
  const isWarning = current.kind === 'second_proof_unmarked' || current.kind === 'alteration_superseded'

  const hideForView = () => setViewDismissed(prev => new Set(prev).add(current.key))
  const notYet = () => {
    const next = new Set(sessionDismissed).add(current.key)
    setSessionDismissed(next)
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify([...next])) } catch { /* ignore */ }
  }

  const run = async (action: () => Promise<boolean>) => {
    setBusy(true)
    try {
      const ok = await action()
      if (ok) hideForView()
      else toast.error(c(TASK_COPY.saveError))
    } finally {
      setBusy(false)
    }
  }

  let title = ''
  let body = ''
  let primary: { label: string; action: () => Promise<boolean> } | null = null
  let allowNotYet = false

  switch (current.kind) {
    case 'second_proof_unmarked':
      title = c(TASK_COPY.spuTitle)
      body = c(TASK_COPY.spuBody)
      primary = { label: c(TASK_COPY.spuAction), action: () => onMarkSecondProofLate(current.order, current.alteration) }
      break
    case 'second_proof_due':
      title = current.daysLate > 0 ? c(TASK_COPY.spdLateTitle) : c(TASK_COPY.spdTodayTitle)
      body = c(TASK_COPY.spdBody) + (current.daysLate > 0 ? ` (${TASK_FN.lateDays[language](current.daysLate)})` : '')
      primary = { label: c(TASK_COPY.spdYes), action: () => onMarkSecondProof(current.order) }
      allowNotYet = true
      break
    case 'alteration_superseded':
      title = c(TASK_COPY.altsTitle)
      body = c(TASK_COPY.altsBody)
      primary = {
        label: c(TASK_COPY.altsAction),
        action: async () => !(await onSetAlterationDone(current.alteration.id, true, true)).error,
      }
      break
    case 'alteration_open':
      title = c(TASK_COPY.altoTitle)
      body = TASK_FN.altoBody[language](current.days)
      primary = {
        label: c(TASK_COPY.altoYes),
        action: async () => !(await onSetAlterationDone(current.alteration.id, true, false)).error,
      }
      allowNotYet = true
      break
  }

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/50 p-3 sm:items-center" role="dialog" aria-modal="true">
      <div dir={language === 'ar' ? 'rtl' : 'ltr'} className={`relative w-full max-w-md rounded-2xl border-t-8 bg-white p-5 shadow-2xl ${isWarning ? 'border-red-600' : 'border-amber-500'}`}>
        <button type="button" onClick={hideForView} className="absolute top-3 end-3 rounded-full p-1.5 text-gray-400 hover:bg-gray-100" aria-label={c(TASK_COPY.close)}>
          <X className="h-5 w-5" />
        </button>
        <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${isWarning ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800'}`}>
          {isWarning ? <AlertTriangle className="h-3.5 w-3.5" /> : <BellRing className="h-3.5 w-3.5" />}
          {c(isWarning ? TASK_COPY.warningBadge : TASK_COPY.reminderBadge)}
        </span>
        <h2 className={`mt-3 text-xl font-black leading-snug ${isWarning ? 'text-red-700' : 'text-gray-900'}`}>{title}</h2>
        <p className="mt-2 rounded-lg bg-gray-50 px-3 py-2 text-base font-bold text-gray-900">
          {current.order.client_name}
          {current.order.order_number ? <span className="text-sm font-medium text-gray-500"> · {c(TASK_COPY.order)} #{current.order.order_number}</span> : null}
        </p>
        <p className="mt-3 text-base leading-relaxed text-gray-700">{body}</p>
        <div className="mt-5 flex flex-col gap-2">
          {primary && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(primary!.action)}
              className={`w-full rounded-xl px-4 py-3.5 text-base font-bold text-white shadow-sm disabled:opacity-50 ${isWarning ? 'bg-red-600 hover:bg-red-700' : 'bg-green-600 hover:bg-green-700'}`}
            >
              {primary.label}
            </button>
          )}
          {allowNotYet && (
            <button type="button" disabled={busy} onClick={notYet} className="w-full rounded-xl border-2 border-gray-200 px-4 py-3 text-base font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
              {c(TASK_COPY.notYet)}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
