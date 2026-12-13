'use client'

import OrderCutterInfo from '@/components/OrderCutterInfo'

import { useEffect, useState, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { motion } from 'framer-motion'
import {
  ArrowRight,
  Truck,
  Calendar,
  X,
  Package,
  Trash2,
  MessageCircle, // Import MessageCircle
  Loader,
  CheckCircle2,
  Calculator,
  Banknote,
  CreditCard,
  Printer,
  AlertTriangle
} from 'lucide-react'
import toast from 'react-hot-toast' // Import toast
import { useOrderStore } from '@/store/orderStore'
import { useWorkerStore } from '@/store/workerStore'
import { useAuthStore } from '@/store/authStore'
import { useWorkerPermissions } from '@/hooks/useWorkerPermissions'
import { useTranslation } from '@/hooks/useTranslation'
import { formatGregorianDate } from '@/lib/date-utils'
import { useAppResume } from '@/hooks/useAppResume'
import OrderModal from '@/components/OrderModal'
import DirectPrinterSetup from '@/components/DirectPrinterSetup'
import {
  fetchAlostazPrintableInvoice,
  sendInvoiceToAlostaz,
  getAutoSendEnabled,
  setAutoSendEnabled,
} from '@/lib/services/alostaz-client'
import { computePaymentBreakdown } from '@/lib/payment-breakdown'
import {
  createDeliveryReceiptPayloads,
  isFullyNetworkPaid,
} from '@/lib/print-tailoring-receipt'
import { dispatchTailoringReceiptPrint } from '@/lib/services/tailoring-receipt-printer'
import type { Order } from '@/lib/services/order-service'
import { isAlostazDeliverySyncEligible } from '@/lib/alostaz-delivery-eligibility'
import { sendDeliveredWhatsApp } from '@/utils/whatsapp'
import { DeletedOrdersSearchHint, TrashOrderConfirmModal } from '@/components/OrderTrash'

const PAGE_SIZE = 50

export default function DeliveredOrdersPage() {
  const router = useRouter()
  const { t, isArabic } = useTranslation() // Add translation hook
  const { user, isLoading: authLoading } = useAuthStore()
  const { orders, loadOrders, loadMoreOrders, deleteOrder, hasMore, isLoadingMore, isLoading: ordersLoading } = useOrderStore()
  const { workers, loadWorkers } = useWorkerStore()
  const { workerType, isLoading: permissionsLoading, getDashboardRoute, can } = useWorkerPermissions()
  const [showViewModal, setShowViewModal] = useState(false)

  // Delete modal state
  const [deleteModalOpen, setDeleteModalOpen] = useState(false)
  const [orderToDelete, setOrderToDelete] = useState<Order | null>(null)

  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null)
  const [searchTerm, setSearchTerm] = useState('')
  const [dateFilter, setDateFilter] = useState('')
  const [lightboxImage, setLightboxImage] = useState<string | null>(null)
  const [currentPage, setCurrentPage] = useState(0)
  const sentinelRef = useRef<HTMLDivElement>(null)

  // ── الربط مع الأستاذ للمحاسبة ──────────────────────────────
  const [sendingId, setSendingId] = useState<string | null>(null)
  const [printingId, setPrintingId] = useState<string | null>(null)
  const [sentMap, setSentMap] = useState<Record<string, { code?: string }>>({})
  const [autoSend, setAutoSend] = useState(false)
  const [autoSendBusy, setAutoSendBusy] = useState(false)
  // الطلب المطروح عليه سؤال «ماذا نُرسِل؟» عند وجود كاش وشبكة معاً (الزر اليدوي)
  const [sendChoiceOrder, setSendChoiceOrder] = useState<Order | null>(null)

  // OPTIMIZATION: Load data immediately, don't wait for permissions
  useEffect(() => {
    if (authLoading) return
    if (!user) {
      router.push('/login')
      return
    }
    // دائماً نبدأ من الصفحة الأولى عند التحميل الأولي
    setCurrentPage(0)
    loadOrders({
      status: 'delivered',
      page: 0,
      pageSize: PAGE_SIZE,
      orderBy: 'delivery_date',
      orderAscending: false,
    })
    loadWorkers()
  }, [user, authLoading, router, loadOrders, loadWorkers])

  // تحميل المزيد عند تغيير currentPage (يُفعَّل من IntersectionObserver)
  useEffect(() => {
    if (currentPage === 0) return
    loadMoreOrders({
      status: 'delivered',
      page: currentPage,
      pageSize: PAGE_SIZE,
      orderBy: 'delivery_date',
      orderAscending: false,
    })
  }, [currentPage, loadMoreOrders])

  // IntersectionObserver: عند الوصول لآخر العناصر يتم تحميل الدفعة التالية
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel) return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasMore && !isLoadingMore && !ordersLoading) {
          setCurrentPage(prev => prev + 1)
        }
      },
      { threshold: 0.1 }
    )

    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, isLoadingMore, ordersLoading])

  // Re-fetch data when the app resumes from background (mobile)
  useAppResume(() => {
    if (!user) return
    setCurrentPage(0)
    loadOrders({
      status: 'delivered',
      page: 0,
      pageSize: PAGE_SIZE,
      orderBy: 'delivery_date',
      orderAscending: false,
    })
    loadWorkers()
  })

  // تحميل حالة «الإرسال التلقائي» للمحاسبة (للمدير فقط)
  useEffect(() => {
    if (user?.role === 'admin') {
      getAutoSendEnabled().then(setAutoSend).catch(() => {})
    }
  }, [user])

  // إرسال فاتورة الطلب إلى الأستاذ للمحاسبة (الزر اليدوي)
  // عند وجود كاش وشبكة معاً نسأل ماذا نُرسِل؛ خلاف ذلك نُرسِل المتاح مباشرة.
  const handleSendToAccounting = async (order: Order, e: React.MouseEvent) => {
    e.stopPropagation()
    if (sendingId) return
    if (isAlostazDeliverySyncEligible(order)) {
      await performManualSend(order, 'network')
      return
    }
    const bd = computePaymentBreakdown(order)
    if (bd.cashTotal > 0 && bd.networkTotal > 0) {
      setSendChoiceOrder(order)
      return
    }
    await performManualSend(order, 'both')
  }

  // تنفيذ الإرسال اليدوي بالوضع المختار: 'both' (كاش+شبكة) | 'cash' | 'network'
  const performManualSend = async (order: Order, mode: 'both' | 'cash' | 'network') => {
    setSendChoiceOrder(null)
    if (sendingId) return
    setSendingId(order.id)
    const deliverySyncEligible = isAlostazDeliverySyncEligible(order)
    const res = await sendInvoiceToAlostaz(
      order.id,
      deliverySyncEligible ? { phase: 'delivery' } : { phase: 'manual', mode }
    )
    setSendingId(null)

    if (res.success) {
      if (res.inProgress) {
        toast('الفاتورة قيد الإرسال بالفعل؛ تم منع محاولة مكررة.', { icon: '🛡️' })
        return
      }
      if (res.skipped) {
        toast('لا توجد دفعة شبكة متبقية لإرسالها لهذا الطلب', { icon: 'ℹ️' })
        return
      }
      // يُعلَّم الطلب كمُرسَل حتى في وضع المسودة (منع إعادة الإرسال)
      setSentMap(prev => ({ ...prev, [order.id]: { code: res.invoice_code } }))
      if (res.alreadySent) {
        toast('هذا الطلب مُرسَل مسبقاً إلى المحاسبة')
      } else if (res.isDraft) {
        toast(`مسودة أُنشئت في الأستاذ${res.invoice_code ? ' — ' + res.invoice_code : ''} (وضع تجريب)`, { icon: '🧪', duration: 6000 })
      } else {
        toast.success(`تم إرسال الفاتورة للمحاسبة${res.invoice_code ? ' — ' + res.invoice_code : ''}`)
      }
      if (res.warning) toast(res.warning, { icon: '⚠️' })
    } else {
      toast.error(res.error || 'فشل إرسال الفاتورة للمحاسبة')
    }
  }

  // تفعيل/إيقاف الإرسال التلقائي
  const handleToggleAutoSend = async () => {
    if (autoSendBusy) return
    const next = !autoSend
    setAutoSend(next) // تفاؤلي
    setAutoSendBusy(true)
    const { error } = await setAutoSendEnabled(next)
    setAutoSendBusy(false)
    if (error) {
      setAutoSend(!next) // تراجع عند الفشل
      toast.error('تعذّر تحديث الإعداد: ' + error)
    } else {
      toast.success(next ? 'تم تفعيل إرسال شبكة المتبقي للطلبات الجديدة' : 'تم إيقاف الإرسال التلقائي')
    }
  }

  // هل أُرسِل الطلب للمحاسبة؟ (من قاعدة البيانات أو من الحالة المحلية)
  const isOrderSent = (order: Order) => {
    if (order.alostaz_invoice_id || sentMap[order.id]) return true
    if (Number(order.alostaz_billing_version) < 2 || !order.alostaz_deposit_invoice_id) return false
    return computePaymentBreakdown(order).remainingNetwork < 0.005
  }
  const getSentCode = (order: Order) =>
    order.alostaz_invoice_code || order.alostaz_deposit_invoice_code || sentMap[order.id]?.code

  // إعادة طباعة إيصال الطلب بنفس قواعد الطباعة التلقائية، دون تغيير بيانات الطلب.
  const handlePrintReceipt = async (order: Order, event: React.MouseEvent) => {
    event.stopPropagation()
    if (printingId) return

    setPrintingId(order.id)
    try {
      // أوراق التسليم وحدها (المتبقي)؛ فاتورة الشبكة تأخذ رقم فاتورة التسليم في الأستاذ.
      const deliveryCode = String(order.alostaz_invoice_code || sentMap[order.id]?.code || '').trim()
      const isLegacy = Number(order.alostaz_billing_version) < 2
      const needsNetworkInvoice = isLegacy
        ? isFullyNetworkPaid(order)
        : computePaymentBreakdown(order).remainingNetwork >= 0.005
      const printable = needsNetworkInvoice && deliveryCode
        ? await fetchAlostazPrintableInvoice('order_delivery', order.id)
        : null
      const matchingPrintable = printable && printable.invoice_code === deliveryCode
        ? printable
        : null
      const papers = createDeliveryReceiptPayloads(
        order,
        deliveryCode ? { code: deliveryCode, printable: matchingPrintable } : null
      )
      // بلا رقم أستاذ لا نطبع ورقة شبكة (ولا نضع رقماً محلياً على فاتورة ضريبية).
      const printablePapers = needsNetworkInvoice && !deliveryCode
        ? papers.filter((paper) => paper.document_kind !== 'tax_invoice')
        : papers
      for (const paper of printablePapers) {
        await dispatchTailoringReceiptPrint(paper, {
          // كل ضغطة هنا إعادة طباعة مقصودة، لذلك تحصل على مهمة جديدة بمفتاح UUID.
          forceNewJob: true,
        })
      }
      if (printablePapers.length > 0) {
        toast.success(`أُضيفت إعادة طباعة الطلب ${printablePapers[0].order_number} إلى طابور الطباعة`, {
          icon: '🧾',
        })
      }

      if (needsNetworkInvoice && !deliveryCode) {
        toast('فاتورة شبكة المتبقي لم تُرسل للأستاذ بعد، فلم تُطبع — أرسليها للمحاسبة أولاً.', {
          icon: '⚠️',
          duration: 6000,
        })
      } else if (needsNetworkInvoice && !matchingPrintable) {
        toast('تعذّر جلب رمز QR من الأستاذ الآن؛ طُبعت فاتورة الشبكة بدونه.', {
          icon: '⚠️',
          duration: 6000,
        })
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error || '')
      toast.error('تعذّرت طباعة الإيصال: ' + message)
    } finally {
      setPrintingId(null)
    }
  }

  // Separate effect for permission-based redirect (runs in parallel)
  useEffect(() => {
    if (authLoading || permissionsLoading || !user) return

    // حسب صلاحية «الطلبات المسلّمة»
    if (!can('orders.delivered')) {
      router.push('/dashboard')
    }
  }, [user, authLoading, can, permissionsLoading, router])

  // فلترة الطلبات المسلمة فقط
  const deliveredOrders = orders.filter(order => {
    if (order.status !== 'delivered') return false

    const searchLower = searchTerm.toLowerCase()
    const matchesSearch = !searchTerm ||
      (order.client_name || '').toLowerCase().includes(searchLower) ||
      (order.client_phone || '').toLowerCase().includes(searchLower) ||
      (order.order_number || '').toLowerCase().includes(searchLower)

    const matchesDate = !dateFilter || order.created_at.startsWith(dateFilter)

    return matchesSearch && matchesDate
  })

  // الحصول على اسم العامل
  const getWorkerName = (workerId: string | null | undefined) => {
    if (!workerId) return 'غير محدد'
    const worker = workers.find(w => w.id === workerId)
    return worker?.user?.full_name || 'غير محدد'
  }

  // تنسيق التاريخ
  const formatDate = (dateString: string) => {
    return formatGregorianDate(dateString, 'ar-SA-u-nu-latn', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    })
  }

  const formatDateTime = (dateString: string) => {
    return formatGregorianDate(dateString, 'ar-SA-u-nu-latn', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Asia/Riyadh'
    })
  }

  const formatActualDeliveryDate = (order: Order) => {
    if (order.delivery_notified_at) {
      return formatDateTime(order.delivery_notified_at)
    }

    if (order.delivery_date) {
      return `${formatDate(order.delivery_date)} — ${isArabic ? 'الوقت غير مسجل' : 'Time not recorded'}`
    }

    return isArabic ? 'غير مسجل' : 'Not recorded'
  }

  // View Order
  const handleViewOrder = (order: Order) => {
    setSelectedOrder(order)
    setShowViewModal(true)
  }

  // Send Thank You WhatsApp Message
  // نستخدم الرسالة الموحّدة كي تحمل كود خصم الهدية مثل بقية مسارات التسليم.
  // إعادة الإرسال تُعيد الكود نفسه ما دام سارياً وغير مستخدَم.
  const handleSendThankYouMessage = async (order: Order) => {
    if (!order.client_phone) {
      toast.error('لا يوجد رقم هاتف للعميل')
      return
    }

    const coupon = await sendDeliveredWhatsApp(order.client_name, order.client_phone, order.id)
    if (coupon?.code) {
      toast.success(`تم إرفاق كود الخصم ${coupon.code} برسالة العميلة`, { icon: '🎁' })
    }
  }

  // Delete Order Handlers
  const handleDeleteOrder = (order: Order, e: React.MouseEvent) => {
    e.stopPropagation()
    setOrderToDelete(order)
    setDeleteModalOpen(true)
  }

  const confirmDeleteOrder = async () => {
    if (orderToDelete) {
      const result = await deleteOrder(orderToDelete.id)
      if (result.success) {
        toast.success('انحذف الطلب وصار بسلة المحذوفات', { icon: '🗑️' })
      } else {
        toast.error(result.error || 'ما قدرنا نحذف الطلب', { icon: '✗' })
      }
      setDeleteModalOpen(false)
      setOrderToDelete(null)
    }
  }

  const closeDeleteModal = () => {
    setDeleteModalOpen(false)
    setOrderToDelete(null)
  }

  const handleCloseViewModal = () => {
    setShowViewModal(false)
    setSelectedOrder(null)
  }

  // التحقق من الصلاحيات قبل العرض
  if (!user) {
    return null
  }

  if (permissionsLoading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-rose-50 via-pink-50 to-purple-50 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-pink-600 mx-auto mb-4"></div>
          <p className="text-gray-600">جاري التحميل...</p>
        </div>
      </div>
    )
  }

  // مفتاح «الإرسال التلقائي» إعداد عام للمدير الأكبر وحده
  const isAdmin = user.role === 'admin'
  const canSendToAccounting = can('orders.payments')

  if (!can('orders.delivered')) {
    return null
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-purple-50 via-white to-indigo-50 p-4 md:p-8">
      {/* رأس الصفحة */}
      <div className="max-w-7xl mx-auto mb-8">
        <div className="mb-6 flex items-center justify-between gap-3">
          <button
            onClick={() => router.push(getDashboardRoute())}
            aria-label="العودة إلى لوحة التحكم"
            className="flex items-center space-x-2 space-x-reverse text-purple-600 hover:text-purple-800 transition-colors"
          >
            <ArrowRight className="w-5 h-5" />
            <span className="hidden sm:inline">العودة إلى لوحة التحكم</span>
          </button>
          <DirectPrinterSetup />
        </div>

        <div className="flex items-center space-x-4 space-x-reverse mb-6">
          <div className="w-12 h-12 bg-gradient-to-br from-purple-500 to-indigo-600 rounded-xl flex items-center justify-center">
            <Truck className="w-6 h-6 text-white" />
          </div>
          <div>
            <h1 className="text-3xl font-bold text-gray-800">الطلبات المسلمة</h1>
            <p className="text-gray-600">عرض جميع الطلبات التي تم تسليمها للعملاء</p>
          </div>
        </div>

        {/* البحث والفلاتر - تصميم محسّن */}
        <div className="bg-white rounded-xl p-4 shadow-sm border border-gray-200 mb-6">
          {/* صف واحد: حقل البحث والفلاتر - عرض أفقي حتى في الجوال */}
          <div className="grid grid-cols-2 gap-2 sm:gap-3 overflow-x-auto">
            {/* حقل البحث الشامل */}
            <div className="relative min-w-0">
              <Package className="absolute right-2 sm:right-3 top-1/2 transform -translate-y-1/2 w-3 h-3 sm:w-4 sm:h-4 text-gray-400" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pr-7 sm:pr-10 pl-2 sm:pl-3 py-1.5 sm:py-2 text-xs sm:text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500 transition-all"
                placeholder="البحث بالاسم، رقم الهاتف، أو رقم الطلب..."
              />
            </div>

            {/* فلتر التاريخ */}
            <div className="relative min-w-0">
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="w-full px-2 sm:px-3 py-1.5 sm:py-2 text-xs sm:text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500 transition-all"
              />
              <Calendar className="absolute left-2 sm:left-3 top-1/2 transform -translate-y-1/2 w-3 h-3 sm:w-4 sm:h-4 text-gray-400 pointer-events-none" />
            </div>
          </div>

          {/* طلبات في سلة المحذوفات تطابق البحث */}
          {searchTerm.trim() && <DeletedOrdersSearchHint search={searchTerm} className="mt-3" />}

          {/* زر إعادة تعيين الفلاتر */}
          {(searchTerm || dateFilter) && (
            <div className="mt-3 flex justify-between items-center">
              <div className="text-xs sm:text-sm text-gray-600">
                عرض {deliveredOrders.length} طلب
              </div>
              <button
                onClick={() => {
                  setSearchTerm('')
                  setDateFilter('')
                }}
                className="inline-flex items-center gap-2 px-3 py-1.5 text-xs sm:text-sm bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg transition-all duration-300"
              >
                <X className="w-3 h-3 sm:w-4 sm:h-4" />
                <span>إعادة تعيين</span>
              </button>
            </div>
          )}
        </div>


      </div>

      {/* مفتاح الإرسال التلقائي للمحاسبة (للمدير فقط) */}
      {isAdmin && (
        <div className="max-w-7xl mx-auto mb-6">
          <div className="bg-white rounded-xl p-4 shadow-sm border border-gray-200 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-gradient-to-br from-emerald-500 to-green-600 rounded-lg flex items-center justify-center shrink-0">
                <Calculator className="w-5 h-5 text-white" />
              </div>
              <div>
                <p className="font-semibold text-gray-800 text-sm">الإرسال التلقائي للمحاسبة (الأستاذ)</p>
                <p className="text-xs text-gray-500">عند التفعيل تُرسل شبكة الدفعة المتبقية للطلبات الجديدة عند التسليم</p>
              </div>
            </div>
            <button
              onClick={handleToggleAutoSend}
              disabled={autoSendBusy}
              role="switch"
              aria-checked={autoSend}
              dir="ltr"
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${autoSend ? 'bg-emerald-500' : 'bg-gray-300'}`}
              title={autoSend ? 'إيقاف الإرسال التلقائي' : 'تفعيل الإرسال التلقائي'}
            >
              <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${autoSend ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
        </div>
      )}

      {/* قائمة الطلبات المسلمة */}
      <div className="max-w-7xl mx-auto">
        {deliveredOrders.length === 0 ? (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-white/80 backdrop-blur-sm rounded-xl p-12 text-center border border-purple-100"
          >
            <Truck className="w-16 h-16 text-purple-300 mx-auto mb-4" />
            <h3 className="text-xl font-bold text-gray-800 mb-2">لا توجد طلبات مسلمة</h3>
            <p className="text-gray-600">لم يتم تسليم أي طلبات حتى الآن</p>
          </motion.div>
        ) : (
          <div className={deliveredOrders.length === 0 ? "space-y-6" : "grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6"}>
            {deliveredOrders.map((order, index) => {
              const paymentBreakdown = computePaymentBreakdown(order)
              // paid_off_system: اندفع كامل برا السيستم، فلا باقي عليه
              const outstandingBalance = order.paid_off_system
                ? 0
                : Math.max(
                    0,
                    (Number(order.price) || 0) - (Number(order.paid_amount) || 0),
                  )
              const isSilentDelivery = order.delivered_with_outstanding_balance === true
              const hasOutstandingBalance = outstandingBalance >= 0.005

              return (
                <motion.div
                  key={order.id}
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.5, delay: index * 0.1 }}
                  className={`overflow-hidden rounded-xl bg-white p-6 shadow-sm transition-all hover:shadow-lg ${
                    isSilentDelivery
                      ? 'border-2 border-amber-300 ring-2 ring-amber-100'
                      : 'border border-gray-200'
                  }`}
                >
                {isSilentDelivery ? (
                  <div
                    className="-mx-6 -mt-6 mb-4 flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-3 text-amber-900"
                    role="note"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-100">
                      <AlertTriangle className="h-4 w-4 text-amber-700" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-bold">
                        {hasOutstandingBalance
                          ? isArabic ? 'تسليم صامت — دفعة متبقية' : 'Silent delivery — balance outstanding'
                          : isArabic ? 'تسليم صامت' : 'Silent delivery'}
                      </p>
                      <p className="text-xs text-amber-700">
                        {workerType === 'workshop_manager'
                          ? isArabic
                            ? 'تم التسليم دون إجراءات تلقائية'
                            : 'Delivered without automatic actions'
                          : hasOutstandingBalance
                            ? isArabic
                              ? `المتبقي: ${outstandingBalance.toFixed(2)} ر.س`
                              : `Outstanding: ${outstandingBalance.toFixed(2)} SAR`
                            : isArabic
                              ? 'بدون واتساب أو طباعة أو إرسال للمحاسبة'
                              : 'No WhatsApp, printing, or accounting sync'}
                      </p>
                    </div>
                  </div>
                ) : null}
                {/* Container for Main Content (Left) and Actions (Right) */}
                <div className="flex items-start justify-between mb-2">
                  {/* Left Side: Info & Details */}
                  <div className="flex-1 cursor-pointer" onClick={() => handleViewOrder(order)}>
                    {/* Basic Info */}
                    <h3 className="font-semibold text-gray-900 mb-1">
                      {order.client_name}
                    </h3>
                    <p className="text-sm text-gray-500 mb-2">
                      <span className="font-medium">{t('order_number') || (isArabic ? 'رقم الطلب:' : 'Order #')}</span> {order.order_number || order.id}
                    </p>

                    {/* Fabric Label */}
                    {order.fabric && (
                      <div className="mb-3">
                        <span className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-medium bg-gray-100 text-gray-800">
                          {order.fabric}
                        </span>
                      </div>
                    )}

                    {/* Details - integrated here to avoid specific gap from right column height */}
                    <div className="space-y-2">
                      <p className="text-sm text-gray-600">
                        <span className="font-medium">{t('phone') || (isArabic ? 'الهاتف:' : 'Phone:')}</span> <span dir="ltr">{!can('orders.client_phone') ? '***' : order.client_phone}</span>
                      </p>
                      {order.description && (
                        <p className="text-sm text-gray-600 line-clamp-2">
                          <span className="font-medium">{t('description') || (isArabic ? 'الوصف:' : 'Description:')}</span> {order.description}
                        </p>
                      )}
                      <div className="flex flex-col gap-1">
                        <p className="text-sm text-gray-600">
                          <span className="font-medium">{isArabic ? 'تاريخ التسليم:' : 'Delivery Date:'}</span>{' '}
                          {formatDate(order.due_date)}
                        </p>
                        <p className="text-sm text-purple-700">
                          <span className="font-medium">{isArabic ? 'تاريخ التسليم الفعلي:' : 'Actual Delivery Date:'}</span>{' '}
                          {formatActualDeliveryDate(order)}
                        </p>
                      </div>
                      <OrderCutterInfo order={order} />
                      {order.worker_id && (
                        <p className="text-sm text-gray-600">
                          <span className="font-medium">{t('worker') || (isArabic ? 'العامل:' : 'Worker:')}</span>{' '}
                          {getWorkerName(order.worker_id)}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Right Side: Status & Buttons */}
                  <div className="flex flex-col items-end gap-3 ml-4">
                    <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-purple-100 text-purple-600">
                      <Truck className="w-3.5 h-3.5" />
                      <span className="text-xs font-medium">
                        {t('delivered') || 'تم التسليم'}
                      </span>
                    </div>

                    {/* Action Buttons Stack */}
                    <div className="flex flex-col gap-2 mt-1">
                      {/* إرسال للمحاسبة (الأستاذ) — لمن يملك الأسعار والدفعات */}
                      {canSendToAccounting && (
                        isOrderSent(order) ? (
                          <div
                            className="p-2 text-emerald-600 rounded-lg border border-emerald-100 bg-emerald-50 cursor-default"
                            title={`تم الإرسال للمحاسبة${getSentCode(order) ? ' — ' + getSentCode(order) : ''}`}
                          >
                            <CheckCircle2 className="w-4 h-4" />
                          </div>
                        ) : (
                          <button
                            onClick={(e) => handleSendToAccounting(order, e)}
                            disabled={sendingId === order.id}
                            className="p-2 text-gray-600 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed border border-transparent hover:border-emerald-100"
                            title="إرسال للمحاسبة (الأستاذ)"
                          >
                            {sendingId === order.id
                              ? <Loader className="w-4 h-4 animate-spin" />
                              : <Calculator className="w-4 h-4" />}
                          </button>
                        )
                      )}

                      <button
                        type="button"
                        onClick={(event) => { void handlePrintReceipt(order, event) }}
                        disabled={printingId !== null}
                        className="p-2 text-gray-600 hover:text-amber-700 hover:bg-amber-50 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed border border-transparent hover:border-amber-100"
                        title="طباعة إيصال الطلب على الطابعة الحرارية"
                      >
                        {printingId === order.id ? (
                          <Loader className="w-4 h-4 animate-spin" />
                        ) : (
                          <Printer className="w-4 h-4" />
                        )}
                      </button>

                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          handleSendThankYouMessage(order)
                        }}
                        disabled={!order.client_phone}
                        className="p-2 text-gray-600 hover:text-green-600 hover:bg-green-50 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed border border-transparent hover:border-green-100"
                        title="إرسال رسالة شكر"
                      >
                        <MessageCircle className="w-4 h-4" />
                      </button>

                      {can('orders.delete') && <button
                        onClick={(e) => handleDeleteOrder(order, e)}
                        className="p-2 text-gray-600 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors border border-transparent hover:border-red-100"
                        title={t('delete_order') || 'حذف الطلب'}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>}
                    </div>
                  </div>
                </div>

                {can('orders.payments') && (
                  <>
                    <div className="grid grid-cols-2 gap-2 pt-4 border-t border-gray-200 mt-4">
                      <div className="flex items-start gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-emerald-800">
                        <Banknote className="w-4 h-4 shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <p className="text-[11px] font-medium">{isArabic ? 'الكاش المدفوع' : 'Cash Paid'}</p>
                          <p className="text-sm font-bold">
                            {paymentBreakdown.cashTotal.toFixed(2)} {t('sar') || (isArabic ? 'ر.س' : 'SAR')}
                          </p>
                          {/* تفصيل: كم من الكاش عربون وكم دُفع عند التسليم */}
                          <div className="mt-1 pt-1 border-t border-emerald-200/70 space-y-0.5 text-[10px] text-emerald-700">
                            <div className="flex items-center justify-between gap-2">
                              <span>{isArabic ? 'عربون' : 'Deposit'}</span>
                              <span className="font-semibold">{paymentBreakdown.preDeliveryCash.toFixed(2)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span>{isArabic ? 'عند التسليم' : 'On delivery'}</span>
                              <span className="font-semibold">{paymentBreakdown.remainingCash.toFixed(2)}</span>
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="flex items-start gap-2 rounded-lg bg-blue-50 px-3 py-2 text-blue-800">
                        <CreditCard className="w-4 h-4 shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <p className="text-[11px] font-medium">{isArabic ? 'الشبكة المدفوعة' : 'Network Paid'}</p>
                          <p className="text-sm font-bold">
                            {paymentBreakdown.networkTotal.toFixed(2)} {t('sar') || (isArabic ? 'ر.س' : 'SAR')}
                          </p>
                          {/* تفصيل: كم من الشبكة عربون وكم دُفع عند التسليم */}
                          <div className="mt-1 pt-1 border-t border-blue-200/70 space-y-0.5 text-[10px] text-blue-700">
                            <div className="flex items-center justify-between gap-2">
                              <span>{isArabic ? 'عربون' : 'Deposit'}</span>
                              <span className="font-semibold">{paymentBreakdown.preDeliveryNetwork.toFixed(2)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span>{isArabic ? 'عند التسليم' : 'On delivery'}</span>
                              <span className="font-semibold">{paymentBreakdown.remainingNetwork.toFixed(2)}</span>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Footer - Price */}
                    <div className="flex items-center justify-between mt-3 cursor-pointer" onClick={() => handleViewOrder(order)}>
                      <div>
                        <p className="text-xs text-gray-500">{t('price_label') || (isArabic ? 'السعر' : 'Price')}</p>
                        <p className="text-lg font-bold text-gray-900">
                          {order.price?.toFixed(2)} {t('sar') || (isArabic ? 'ر.س' : 'SAR')}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs text-gray-500">{t('paid') || (isArabic ? 'المدفوع' : 'Paid')}</p>
                        <p className="text-sm font-semibold text-green-600">
                          {(Number(order.paid_amount) || 0).toFixed(2)} {t('sar') || (isArabic ? 'ر.س' : 'SAR')}
                        </p>
                      </div>
                    </div>
                  </>
                )}
                </motion.div>
              )
            })}
          </div>
        )}
      </div>

      {/* عنصر نهاية القائمة - يُراقبه IntersectionObserver لتحميل المزيد */}
      <div ref={sentinelRef} className="py-4 flex justify-center">
        {isLoadingMore && (
          <div className="flex items-center gap-2 text-gray-500 text-sm">
            <Loader className="w-4 h-4 animate-spin" />
            <span>جارٍ تحميل المزيد...</span>
          </div>
        )}
      </div>

      <OrderModal
        order={selectedOrder}
        workers={workers}
        isOpen={showViewModal}
        onClose={handleCloseViewModal}
        showCartoonButton={true}
        layout="modern"
        // نفس قاعدة البطاقات هنا: مدير الورشة يرى «***» بدل رقم الزبونة
        hideClientPhone={!can('orders.client_phone')}
      />

      {/* مودال الحذف الموحد */}
      {/* الحذف ينقل الطلب لسلة المحذوفات؛ الحذف النهائي من داخل السلة فقط */}
      <TrashOrderConfirmModal
        order={deleteModalOpen ? orderToDelete : null}
        onClose={closeDeleteModal}
        onConfirm={confirmDeleteOrder}
      />

      {/* Lightbox لعرض الصور بالحجم الكامل */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/90 p-4"
          onClick={() => setLightboxImage(null)}
        >
          <button
            onClick={() => setLightboxImage(null)}
            className="absolute top-4 right-4 text-white hover:text-gray-300 transition-colors z-10"
          >
            <X className="w-8 h-8" />
          </button>
          <img
            src={lightboxImage}
            alt="صورة مكبرة"
            className="max-w-full max-h-[90vh] object-contain rounded-lg"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      {/* اختيار ما يُرسَل للمحاسبة عند وجود كاش وشبكة معاً (الزر اليدوي) */}
      {sendChoiceOrder && (() => {
        const bd = computePaymentBreakdown(sendChoiceOrder)
        return (
          <div
            className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
            onClick={() => setSendChoiceOrder(null)}
          >
            <div
              className="relative bg-white rounded-2xl shadow-2xl max-w-md w-full overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="bg-gradient-to-r from-pink-500 to-purple-600 p-5">
                <h3 className="text-lg font-bold text-white">إرسال للمحاسبة</h3>
                <p className="text-white/80 text-sm mt-1">
                  هذا الطلب يحتوي على دفعات كاش وشبكة. ماذا تريد أن تُرسِل؟
                </p>
              </div>
              <div className="p-5 space-y-3">
                <button
                  onClick={() => performManualSend(sendChoiceOrder, 'both')}
                  className="w-full flex items-center justify-between gap-2 py-3 px-4 rounded-xl border-2 border-purple-200 bg-purple-50 hover:bg-purple-100 text-purple-800 font-semibold transition-all"
                >
                  <span className="flex items-center gap-2">
                    <Banknote className="w-5 h-5" />
                    <CreditCard className="w-5 h-5" />
                    الكاش والشبكة معاً
                  </span>
                  <span className="text-sm">{(bd.cashTotal + bd.networkTotal).toFixed(2)} ر.س</span>
                </button>
                <button
                  onClick={() => performManualSend(sendChoiceOrder, 'network')}
                  className="w-full flex items-center justify-between gap-2 py-3 px-4 rounded-xl border-2 border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-800 font-semibold transition-all"
                >
                  <span className="flex items-center gap-2">
                    <CreditCard className="w-5 h-5" />
                    الشبكة فقط
                  </span>
                  <span className="text-sm">{bd.networkTotal.toFixed(2)} ر.س</span>
                </button>
                <button
                  onClick={() => performManualSend(sendChoiceOrder, 'cash')}
                  className="w-full flex items-center justify-between gap-2 py-3 px-4 rounded-xl border-2 border-green-200 bg-green-50 hover:bg-green-100 text-green-800 font-semibold transition-all"
                >
                  <span className="flex items-center gap-2">
                    <Banknote className="w-5 h-5" />
                    الكاش فقط
                  </span>
                  <span className="text-sm">{bd.cashTotal.toFixed(2)} ر.س</span>
                </button>
                <button
                  onClick={() => setSendChoiceOrder(null)}
                  className="w-full py-2.5 px-4 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-600 font-medium transition-all"
                >
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        )
      })()}
    </div>
  )
}
