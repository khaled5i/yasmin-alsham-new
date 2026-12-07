'use client'

// سلة محذوفات الطلبات (migration 20261207091350)
// - أي حذف يدوي لطلب ينقله للسلة دون شروط؛ الحذف من داخل السلة نهائي (orderService.delete)
// - طلبات الحجز المسبق التي فات موعدها ولم يُشتغل عليها تنتقل للسلة تلقائياً كل ليلة
//   (auto_trash_expired_prebookings في migration 20261207092103)
// - TrashOrderConfirmModal: تأكيد النقل للسلة (بدون كلمة مرور لأن الطلب يُسترجع)
// - DeletedOrdersSearchHint: يُوضع تحت أي بحث عن الطلبات ليقول «هذا الطلب محذوف»

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Trash2, X, Loader } from 'lucide-react'
import { orderService, type Order } from '@/lib/services/order-service'
import { DUE_DATE_BACKDATE_DAYS, shiftDate, formatGregorianDate } from '@/lib/date-utils'

/** موعد التسليم الحقيقي للزبونة */
type TrashCandidate = Partial<Pick<Order, 'due_date' | 'customer_due_date'>> & {
  client_name?: string
  order_number?: string
}

export function customerDueDate(order: TrashCandidate | null | undefined): string {
  return order?.customer_due_date || shiftDate(order?.due_date, DUE_DATE_BACKDATE_DAYS)
}

export function TrashOrderConfirmModal({
  order,
  onClose,
  onConfirm,
}: {
  order: TrashCandidate | null
  onClose: () => void
  onConfirm: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  if (!order) return null

  const handleConfirm = async () => {
    setBusy(true)
    try {
      await onConfirm()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={busy ? undefined : onClose} dir="rtl">
      <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-red-600">
            <Trash2 className="h-5 w-5" />
            <h3 className="text-lg font-bold">نقل الطلب لسلة المحذوفات</h3>
          </div>
          <button onClick={onClose} disabled={busy} className="text-gray-400 hover:text-gray-600">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="mb-4 rounded-xl bg-gray-50 p-3 text-sm text-gray-700">
          <p className="font-semibold">{order.client_name}</p>
          <p>رقم الطلب: {order.order_number}</p>
          <p>موعد التسليم: {formatGregorianDate(customerDueDate(order))}</p>
        </div>
        <p className="mb-4 text-sm text-gray-600">
          الطلب رح يختفي من كل الصفحات ويضل بسلة المحذوفات، وبتقدري ترجعيه من هناك بأي وقت. الدفعات المسجلة عليه ما بتتأثر.
        </p>
        <div className="flex gap-2">
          <button
            onClick={handleConfirm}
            disabled={busy}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 font-medium text-white hover:bg-red-700 disabled:opacity-60"
          >
            {busy ? <Loader className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            احذف
          </button>
          <button
            onClick={onClose}
            disabled={busy}
            className="flex-1 rounded-xl border border-gray-300 px-4 py-2.5 font-medium text-gray-700 hover:bg-gray-50"
          >
            إلغاء
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * تحت أي بحث عن الطلبات: إن طابق البحث طلباً في سلة المحذوفات نُظهره بشارة «محذوف».
 * `search` يجب أن يكون نص البحث بعد التأخير (debounced) أو نصاً ثابتاً.
 */
export function DeletedOrdersSearchHint({ search, className = '' }: { search: string; className?: string }) {
  const [matches, setMatches] = useState<Order[]>([])
  const [debounced, setDebounced] = useState('')

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(search.trim().replace(/^#/, '')), 350)
    return () => clearTimeout(timer)
  }, [search])

  useEffect(() => {
    if (debounced.length < 2) {
      setMatches([])
      return
    }
    let cancelled = false
    orderService
      .getAll({ trash: true, search: debounced, pageSize: 10, orderBy: 'deleted_at' })
      .then(({ data }) => {
        if (!cancelled) setMatches(data || [])
      })
    return () => {
      cancelled = true
    }
  }, [debounced])

  if (!debounced || matches.length === 0) return null

  return (
    <div className={`rounded-xl border border-red-200 bg-red-50 p-3 ${className}`} dir="rtl">
      <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-red-700">
        <Trash2 className="h-4 w-4" />
        {matches.length === 1 ? 'في طلب محذوف يطابق البحث' : `في ${matches.length} طلبات محذوفة تطابق البحث`}
      </p>
      <div className="space-y-1.5">
        {matches.map((order) => (
          <Link
            key={order.id}
            href={`/dashboard/orders/trash?q=${encodeURIComponent(order.order_number || '')}`}
            className="flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-sm hover:bg-red-100/60"
          >
            <span className="min-w-0 truncate">
              <span className="font-medium text-gray-800">{order.client_name}</span>
              <span className="mx-1.5 text-gray-400">·</span>
              <span className="text-gray-600">#{order.order_number}</span>
            </span>
            <span className="shrink-0 rounded-full bg-red-600 px-2 py-0.5 text-xs font-bold text-white">محذوف</span>
          </Link>
        ))}
      </div>
    </div>
  )
}
