'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { orderService, type Order } from '@/lib/services/order-service'
import { workerTaskService, type WorkerAlterationRow } from '@/lib/services/worker-task-service'
import { isOpenWorkerAlteration, type WorkerTaskAlteration } from '@/lib/worker-tasks'

/**
 * تعديلات طلبات العامل + الطلبات المكتملة التي عادت لقائمته بسبب تعديل مفتوح (8 ديسمبر 2026).
 * يتحدّث عند الرجوع للصفحة وعند وصول إشعار جوال والصفحة مفتوحة.
 */
export function useWorkerTasks(workerId: string | null, enabled: boolean) {
  const [alterations, setAlterations] = useState<WorkerAlterationRow[]>([])
  const [returnedOrders, setReturnedOrders] = useState<Order[]>([])
  const [loaded, setLoaded] = useState(false)

  const load = useCallback(async () => {
    if (!enabled || !workerId) return
    const { data } = await workerTaskService.getWorkerAlterations(workerId)
    setAlterations(data)
    const returnedIds = [...new Set(
      data
        .filter(row => row.order && ['completed', 'delivered'].includes(row.order.status) && !row.order.deleted_at)
        .filter(row => isOpenWorkerAlteration(row, row.order))
        .map(row => row.order.id)
    )]
    if (returnedIds.length) {
      const { data: orders } = await orderService.getAll({ ids: returnedIds, status: ['completed', 'delivered'], noPagination: true })
      setReturnedOrders(orders)
    } else {
      setReturnedOrders([])
    }
    setLoaded(true)
  }, [enabled, workerId])

  useEffect(() => {
    void load()
    if (!enabled) return
    const onVisible = () => { if (document.visibilityState === 'visible') void load() }
    const onMessage = (event: MessageEvent) => { if (event.data?.type === 'worker-reminder') void load() }
    document.addEventListener('visibilitychange', onVisible)
    navigator.serviceWorker?.addEventListener('message', onMessage)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      navigator.serviceWorker?.removeEventListener('message', onMessage)
    }
  }, [load, enabled])

  const alterationsByOrder = useMemo(() => {
    const map = new Map<string, WorkerTaskAlteration[]>()
    for (const row of alterations) {
      if (!row.original_order_id) continue
      map.set(row.original_order_id, [...(map.get(row.original_order_id) ?? []), row])
    }
    return map
  }, [alterations])

  /** يحدّث التعديل محلياً بعد نجاح الحفظ (ويُخرج الطلب العائد إن لم يبقَ عليه تعديل مفتوح). */
  const setAlterationDone = useCallback(async (alterationId: string, done: boolean, late = false) => {
    const result = await workerTaskService.setAlterationDone(alterationId, done, late)
    if (result.error) return result
    setAlterations(prev => prev.map(row => row.id === alterationId
      ? { ...row, worker_done_at: done ? (result.doneAt ?? new Date().toISOString()) : null, worker_done_late: done ? (row.worker_done_late || late) : false }
      : row))
    return result
  }, [])

  return { alterations, alterationsByOrder, returnedOrders, loaded, reload: load, setAlterationDone }
}
