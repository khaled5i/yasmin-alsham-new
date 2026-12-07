'use client'

// سلة محذوفات الطلبات (migration 20261207091350)
// الطلب المحذوف يظهر هنا فقط، ويمكن استرجاعه إلى الطلبات الحديثة،
// أو حذفه نهائياً (بتأكيد كلمة مرور المدير) — وهذا هو الحذف النهائي الوحيد للطلبات.

import { Suspense, useCallback, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import toast from 'react-hot-toast'
import { ArrowRight, Loader, RotateCcw, Search, Trash2, X } from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { useWorkerPermissions } from '@/hooks/useWorkerPermissions'
import { orderService, type Order } from '@/lib/services/order-service'
import { formatGregorianDate } from '@/lib/date-utils'
import { customerDueDate } from '@/components/OrderTrash'
import DeleteOrderModal from '@/components/DeleteOrderModal'

function formatDeletedAt(value?: string | null): string {
  if (!value) return ''
  return new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', {
    timeZone: 'Asia/Riyadh',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value))
}

function OrdersTrashInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { user, isLoading: authLoading } = useAuthStore()
  const { can, isLoading: permissionsLoading } = useWorkerPermissions()
  const allowed = !!user && can('orders.delete')

  const [search, setSearch] = useState(() => searchParams.get('q') || '')
  const [debounced, setDebounced] = useState(search.trim())
  const [orders, setOrders] = useState<Order[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [restoringId, setRestoringId] = useState<string | null>(null)
  const [orderToPurge, setOrderToPurge] = useState<Order | null>(null)

  useEffect(() => {
    if (authLoading) return
    if (!user) {
      router.push('/login')
      return
    }
    if (!permissionsLoading && !allowed) router.push('/dashboard')
  }, [user, authLoading, permissionsLoading, allowed, router])

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(search.trim().replace(/^#/, '')), 300)
    return () => clearTimeout(timer)
  }, [search])

  const load = useCallback(async () => {
    setIsLoading(true)
    const { data, error } = await orderService.getAll({
      trash: true,
      search: debounced || undefined,
      noPagination: true,
      orderBy: 'deleted_at',
    })
    if (error) toast.error(error)
    setOrders(data || [])
    setIsLoading(false)
  }, [debounced])

  useEffect(() => {
    if (allowed) load()
  }, [allowed, load])

  const handleRestore = async (order: Order) => {
    setRestoringId(order.id)
    const { error } = await orderService.restoreFromTrash(order.id)
    setRestoringId(null)
    if (error) {
      toast.error(error)
      return
    }
    setOrders(prev => prev.filter(o => o.id !== order.id))
    toast.success(`رجع طلب ${order.client_name} للطلبات الحديثة`)
  }

  // الحذف النهائي: بعد تأكيد كلمة المرور في DeleteOrderModal
  const handlePurge = async () => {
    const order = orderToPurge
    setOrderToPurge(null)
    if (!order) return
    const { error } = await orderService.delete(order.id)
    if (error) {
      toast.error(error)
      return
    }
    setOrders(prev => prev.filter(o => o.id !== order.id))
    toast.success(`انحذف طلب ${order.client_name} نهائياً`)
  }

  if (authLoading || permissionsLoading || !allowed) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader className="h-8 w-8 animate-spin text-pink-500" />
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-rose-50 via-pink-50 to-purple-50" dir="rtl">
      <div className="container mx-auto px-4 py-8 sm:px-6 lg:px-8">
        <Link href="/dashboard/orders" className="mb-6 inline-flex items-center gap-2 text-pink-600 hover:text-pink-700">
          <ArrowRight className="h-4 w-4" />
          <span>الرجوع للطلبات الحديثة</span>
        </Link>

        <div className="mb-6">
          <h1 className="mb-2 flex items-center gap-3 text-3xl font-bold text-red-600 sm:text-4xl">
            <Trash2 className="h-8 w-8" />
            سلة المحذوفات
          </h1>
          <p className="text-gray-600">
            كل طلب بينحذف بيجي لهون وما بيظهر بأي صفحة ثانية. طلبات الحجز المسبق اللي فات موعدها وما اشتُغل عليها بتجي لهون تلقائياً كل ليلة. بتقدري ترجعي الطلب، أو تحذفيه من هون نهائياً.
          </p>
        </div>

        <div className="relative mb-6 max-w-md">
          <Search className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="بحث (اسم، هاتف، رقم طلب، قماش...)"
            className="w-full rounded-xl border border-gray-300 bg-white py-2.5 pl-9 pr-10 text-sm focus:border-pink-400 focus:ring-2 focus:ring-pink-400"
          />
          {search && (
            <button onClick={() => setSearch('')} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {isLoading ? (
          <div className="flex justify-center py-16">
            <Loader className="h-8 w-8 animate-spin text-pink-500" />
          </div>
        ) : orders.length === 0 ? (
          <div className="rounded-2xl border border-gray-200 bg-white py-16 text-center text-gray-500">
            {debounced ? 'ما في طلبات محذوفة تطابق البحث' : 'سلة المحذوفات فاضية'}
          </div>
        ) : (
          <>
            <p className="mb-3 text-sm text-gray-500">{orders.length} طلب محذوف</p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {orders.map((order) => (
                <div key={order.id} className="rounded-2xl border border-red-100 bg-white p-4 shadow-sm">
                  <div className="mb-2 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-bold text-gray-800">{order.client_name}</p>
                      <p className="text-sm text-gray-500">#{order.order_number}</p>
                    </div>
                    <span className="shrink-0 rounded-full bg-red-600 px-2.5 py-0.5 text-xs font-bold text-white">محذوف</span>
                  </div>
                  <div className="space-y-1 text-sm text-gray-600">
                    {order.client_phone && <p dir="ltr" className="text-right">{order.client_phone}</p>}
                    <p>موعد التسليم: {formatGregorianDate(customerDueDate(order))}</p>
                    {order.fabric && <p className="truncate">القماش: {order.fabric}</p>}
                    {(Number(order.price) || 0) > 0 && (
                      <p>السعر: {Number(order.price)} ر.س · المدفوع: {Number(order.paid_amount) || 0} ر.س</p>
                    )}
                    <p className="text-xs text-red-600">
                      انحذف {formatDeletedAt(order.deleted_at)}
                      {order.deleted_by_name ? ` · بواسطة ${order.deleted_by_name}` : ''}
                    </p>
                  </div>
                  <div className="mt-3 flex gap-2">
                    <button
                      onClick={() => handleRestore(order)}
                      disabled={restoringId === order.id}
                      className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-green-200 bg-green-50 px-3 py-2 text-sm font-medium text-green-700 hover:bg-green-100 disabled:opacity-60"
                    >
                      {restoringId === order.id ? <Loader className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                      استرجاع
                    </button>
                    <button
                      onClick={() => setOrderToPurge(order)}
                      disabled={restoringId === order.id}
                      className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-100 disabled:opacity-60"
                    >
                      <Trash2 className="h-4 w-4" />
                      حذف نهائي
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      <DeleteOrderModal
        isOpen={!!orderToPurge}
        onClose={() => setOrderToPurge(null)}
        onConfirm={handlePurge}
        orderInfo={orderToPurge}
      />
    </div>
  )
}

export default function OrdersTrashPage() {
  return (
    <Suspense fallback={null}>
      <OrdersTrashInner />
    </Suspense>
  )
}
