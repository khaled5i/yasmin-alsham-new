'use client'

import { useState } from 'react'
import { CheckCircle, RotateCcw, Scissors, Wrench } from 'lucide-react'
import toast from 'react-hot-toast'
import type { DashboardLanguage } from '@/hooks/useTranslation'
import { alterationNeedsWorkerButton, type WorkerTaskAlteration, type WorkerTaskOrder } from '@/lib/worker-tasks'
import { ALTERATION_TYPE_COPY, TASK_COPY, pickCopy } from './worker-task-copy'

function shortDate(iso: string) {
  const d = new Date(iso)
  return `${d.getDate()}/${d.getMonth() + 1}`
}

/**
 * أزرار «انتهى التعديل» على بطاقة الطلب عند العامل: زر لكل تعديل بروفا ثانية أو تعديل بعد إنهاء
 * الفستان، وكل تعديل جديد يظهر له زر جديد. التعديل المنتهي يبقى بعلامة صح مع إمكانية التراجع.
 */
export default function WorkerAlterationTasks({
  order,
  alterations,
  language,
  returned,
  onSetDone,
}: {
  order: WorkerTaskOrder
  alterations: WorkerTaskAlteration[]
  language: DashboardLanguage
  /** طلب مكتمل عاد للقائمة بسبب تعديل */
  returned: boolean
  onSetDone: (alterationId: string, done: boolean) => Promise<{ error: string | null }>
}) {
  const [busyId, setBusyId] = useState<string | null>(null)
  const items = alterations.filter(a => alterationNeedsWorkerButton(a, order))
  if (!items.length) return null

  const toggle = async (alteration: WorkerTaskAlteration) => {
    const done = !alteration.worker_done_at
    setBusyId(alteration.id)
    try {
      const result = await onSetDone(alteration.id, done)
      if (result.error) toast.error(pickCopy(language, TASK_COPY.saveError))
      else toast.success(pickCopy(language, done ? TASK_COPY.doneSaved : TASK_COPY.undoSaved), { icon: done ? '✓' : '↩️' })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="mt-3 space-y-2 rounded-xl border-2 border-purple-200 bg-purple-50/60 p-3" onClick={e => e.stopPropagation()} dir={language === 'ar' ? 'rtl' : 'ltr'}>
      {returned && (
        <p className="flex items-start gap-2 rounded-lg bg-purple-600 px-3 py-2 text-sm font-semibold text-white">
          <Wrench className="mt-0.5 h-4 w-4 shrink-0" />
          {pickCopy(language, TASK_COPY.returnedBanner)}
        </p>
      )}
      <p className="flex items-center gap-1.5 text-sm font-bold text-purple-800">
        <Scissors className="h-4 w-4" />
        {pickCopy(language, TASK_COPY.alterationsTitle)}
      </p>
      {items.map((alteration, index) => {
        const isDone = Boolean(alteration.worker_done_at)
        const typeLabel = ALTERATION_TYPE_COPY[alteration.alteration_type]?.[language] ?? alteration.alteration_type
        return (
          <div key={alteration.id} className="rounded-lg bg-white p-2.5 shadow-sm">
            <p className="mb-2 text-xs text-gray-600">
              <span className="font-bold text-gray-800">{pickCopy(language, TASK_COPY.alterationNo)} {index + 1}</span>
              {' · '}{typeLabel}
              {' · '}{pickCopy(language, TASK_COPY.addedOn)} {shortDate(alteration.created_at)}
            </p>
            <button
              type="button"
              onClick={() => void toggle(alteration)}
              disabled={busyId === alteration.id}
              className={`flex w-full items-center justify-center gap-2 rounded-xl border-2 px-4 py-3 text-base font-semibold shadow-sm transition-colors disabled:opacity-50 ${
                isDone
                  ? 'border-green-300 bg-green-50 text-green-700 hover:bg-green-100'
                  : 'border-purple-600 bg-purple-600 text-white hover:bg-purple-700'
              }`}
            >
              {busyId === alteration.id ? (
                <span className={`h-5 w-5 animate-spin rounded-full border-2 ${isDone ? 'border-green-600' : 'border-white'} border-t-transparent`} />
              ) : isDone ? <RotateCcw className="h-5 w-5" /> : <CheckCircle className="h-5 w-5" />}
              <span>{pickCopy(language, isDone ? TASK_COPY.doneUndo : TASK_COPY.markDone)}</span>
            </button>
          </div>
        )
      })}
    </div>
  )
}
