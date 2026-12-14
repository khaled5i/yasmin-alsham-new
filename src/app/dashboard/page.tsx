'use client'

import { useEffect, useState, useCallback } from 'react'
import { motion } from 'framer-motion'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import MessagesHeaderLink from '@/components/messages/MessagesHeaderLink'
import { useAuthStore } from '@/store/authStore'
import { useOrderStore } from '@/store/orderStore'
import { useAppointmentStore } from '@/store/appointmentStore'
import { useWorkerStore } from '@/store/workerStore'
import { useTranslation } from '@/hooks/useTranslation'
import { useWorkerPermissions } from '@/hooks/useWorkerPermissions'
import { formatGregorianDate } from '@/lib/date-utils'
import { useAppResume } from '@/hooks/useAppResume'
import ProtectedRoute from '@/components/ProtectedRoute'
import OrderSearchModal from '@/components/OrderSearchModal'
import WomenWorkshopInvoiceModal from '@/components/WomenWorkshopInvoiceModal'
import TailoringInvoiceModal from '@/components/TailoringInvoiceModal'
import { Order } from '@/lib/services/order-service'
import {
  BarChart3,
  Users,
  Calendar,
  CalendarDays,
  Package,
  Settings,
  LogOut,
  TrendingUp,
  Clock,
  CheckCircle,
  Plus,
  ArrowRight,
  Languages,
  Palette,
  Loader,
  PackageCheck,
  Truck,
  Calculator,
  Wrench,
  Bell,
  Zap,
  Wallet,
  ShoppingBag,
  Boxes,
  WalletCards,
  ReceiptText,
  MessageCircle,
  ShieldCheck,
  ClipboardCheck,
  Bot,
  Smartphone
} from 'lucide-react'
import { orderService } from '@/lib/services/order-service'
import { fetchStoreAlerts } from '@/components/fabric-store/StoreAlertsPanel'
import { loadSeenAlerts, newAlertsCount } from '@/lib/fabric-store/store-alerts'
import { ACCOUNTING_HUB_KEYS, getStaffRoleLabel } from '@/lib/staff-permissions'


function DashboardContent() {
  const { user, signOut } = useAuthStore()
  const { orders, loadOrders, getStats: getOrderStats } = useOrderStore()
  const { appointments, loadAppointments } = useAppointmentStore()
  const { workers, loadWorkers } = useWorkerStore()
  const { t, language, changeLanguage, isArabic } = useTranslation()
  const { getDashboardRoute, workerType, isLoading: permissionsLoading, can, canAny, isGeneralManager } = useWorkerPermissions()
  // واجهة الإدارة: المدير الأكبر والمدير العام — كل بطاقة تظهر حسب صلاحيتها
  const isManagerView = user?.role === 'admin' || isGeneralManager
  const roleLabel = getStaffRoleLabel(user?.role, workerType, isArabic ? 'ar' : 'en')
  const canNotifications = isManagerView && can('orders.notifications')
  const canAccountingHub = canAny(ACCOUNTING_HUB_KEYS)
  const showOrdersSection = isManagerView && canAny(['alterations.view_all', 'orders.view_all', 'orders.completed', 'orders.delivered', 'orders.notifications'])
  const showGeneralSection = isManagerView && (canAccountingHub || canAny(['fabrics.manage', 'reports.view', 'workers.monitoring', 'reports.whatsapp']))
  const showQuickSection = isManagerView && canAny(['accounting.tailoring.cash_box', 'accounting.tailoring.income', 'accounting.tailoring.salaries', 'accounting.fabrics.income', 'fabrics.inventory'])
  const showActionButtons = isManagerView && canAny(['orders.create', 'alterations.create', 'invoices.women_workshop', 'invoices.tailoring', 'orders.schedule'])
  const router = useRouter()

  // States for Alteration Modals
  const [showOrderSearchModal, setShowOrderSearchModal] = useState(false)
  const [showWomenWorkshopInvoiceModal, setShowWomenWorkshopInvoiceModal] = useState(false)
  const [showTailoringInvoiceModal, setShowTailoringInvoiceModal] = useState(false)

  // عدد الإشعارات الجديدة عبر أقسام البروفا والاكتمال والتسليم — للمدير
  const [notificationsCount, setNotificationsCount] = useState(0)

  const loadNotificationsCount = useCallback(async () => {
    if (!canNotifications) return
    try {
      const [secondProof, completion, delivery] = await Promise.all([
        orderService.getAll({
          secondProofCompleted: true,
          noPagination: true,
          orderBy: 'second_proof_completed_at',
          orderAscending: false,
        }),
        orderService.getAll({
          completionPending: true,
          noPagination: true,
          orderBy: 'completion_notified_at',
          orderAscending: false,
        }),
        orderService.getAll({
          deliveryPending: true,
          noPagination: true,
          orderBy: 'delivery_notified_at',
          orderAscending: false,
        }),
      ])
      // البروفا والتسليم غير المُرسَلين + كل إشعارات الاكتمال (إرسال الواتساب يُخفيها)
      const secondProofNew = (secondProof.data || []).filter(o => o.second_proof_whatsapp_sent !== true).length
      const completionNew = (completion.data || []).length
      const deliveryNew = (delivery.data || []).filter(o => o.delivery_whatsapp_sent !== true).length
      // الدفعة D (AUD-09): تنبيهات متجر الأقمشة التي لم تُطّلع عليها في هذا المتصفح
      const storeAlerts = await fetchStoreAlerts()
      let storeNew = 0
      if (storeAlerts) {
        try { storeNew = newAlertsCount(storeAlerts, loadSeenAlerts(window.localStorage)) } catch { storeNew = storeAlerts.length }
      }
      setNotificationsCount(secondProofNew + completionNew + deliveryNew + storeNew)
    } catch {
      // تجاهل أخطاء جلب العدّاد
    }
  }, [canNotifications])

  useEffect(() => {
    loadNotificationsCount()
  }, [loadNotificationsCount])

  // إعادة توجيه العمال إلى صفحاتهم المخصصة
  useEffect(() => {
    if (!permissionsLoading && user?.role === 'worker' && workerType) {
      const correctRoute = getDashboardRoute()
      // المدير العام يبقى هنا (واجهة الإدارة حسب صلاحياته)؛ غيره إلى صفحته المخصصة
      if (workerType !== 'general_manager' && correctRoute !== '/dashboard') {
        console.log('🔀 إعادة توجيه العامل من نوع', workerType, 'إلى:', correctRoute)
        router.push(correctRoute)
      }
    }
  }, [user, workerType, permissionsLoading, getDashboardRoute, router])

  // تحميل البيانات عند تحميل الصفحة
  useEffect(() => {
    loadOrders()
    loadAppointments()
    loadWorkers()
  }, [loadOrders, loadAppointments, loadWorkers])

  // Re-fetch data when the app resumes from background (mobile)
  useAppResume(() => {
    if (!user) return
    loadOrders()
    loadAppointments()
    loadWorkers()
    loadNotificationsCount()
  })



  const handleSignOut = async () => {
    await signOut()
    router.push('/login')
  }

  // Handlers for Alteration Modals
  const handleAddNewAlteration = () => {
    // فتح البحث عن طلب مباشرة (تعديل داخلي)
    setShowOrderSearchModal(true)
  }

  const handleSelectOrder = (order: Order) => {
    // الانتقال لصفحة إضافة طلب تعديل مع بيانات الطلب الأصلي
    router.push(`/dashboard/alterations/add?orderId=${order.id}`)
  }

  // حساب الإحصائيات الحقيقية
  const realStats = getOrderStats()

  // حساب المواعيد اليوم
  const todayAppointments = appointments.filter(appointment => {
    const today = new Date().toISOString().split('T')[0]
    return appointment.appointment_date === today && appointment.status !== 'cancelled'
  }).length

  // الإحصائيات حسب الدور
  const getStatsForRole = () => {
    if (user?.role === 'worker' && !isGeneralManager) {
      // إحصائيات العامل - طلباته فقط
      // البحث عن العامل الذي user_id يطابق user.id
      const currentWorker = workers.find(w => w.user_id === user?.id)
      const workerOrders = currentWorker
        ? orders.filter(order => order.worker_id === currentWorker.id)
        : []
      const workerCompletedOrders = workerOrders.filter(order => order.status === 'completed')
      const workerActiveOrders = workerOrders.filter(order => ['pending', 'in_progress'].includes(order.status))

      return [
        {
          title: t('my_active_orders'),
          value: workerActiveOrders.length.toString(),
          change: '+0%',
          icon: Package,
          color: 'from-blue-400 to-blue-600'
        },
        {
          title: t('my_completed_orders'),
          value: workerCompletedOrders.length.toString(),
          change: '+0%',
          icon: CheckCircle,
          color: 'from-green-400 to-green-600'
        },
        {
          title: t('my_total_orders'),
          value: workerOrders.length.toString(),
          change: '+0%',
          icon: Users,
          color: 'from-purple-400 to-purple-600'
        }
      ]
    } else {
      // إحصائيات المدير - جميع البيانات
      return [
        {
          title: t('active_orders'),
          value: (realStats.activeOrders || 0).toString(),
          change: '+0%',
          icon: Package,
          color: 'from-blue-400 to-blue-600'
        },
        {
          title: t('today_appointments'),
          value: todayAppointments.toString(),
          change: '+0',
          icon: Calendar,
          color: 'from-green-400 to-green-600'
        },
        {
          title: t('completed_orders'),
          value: (realStats.completedOrders || 0).toString(),
          change: '+0%',
          icon: CheckCircle,
          color: 'from-purple-400 to-purple-600'
        },
        {
          title: t('total_orders'),
          value: (realStats.totalOrders || 0).toString(),
          change: '+0%',
          icon: Users,
          color: 'from-pink-400 to-pink-600'
        }
      ]
    }
  }

  const stats = getStatsForRole()

  // أحدث الطلبات (آخر 3 طلبات) - مفلترة حسب الدور واستبعاد الطلبات المكتملة والمسلمة
  const recentOrders = orders
    .filter(order => {
      // استبعاد الطلبات المكتملة والمسلمة من قسم الطلبات الحديثة
      if (order.status === 'completed' || order.status === 'delivered') {
        return false
      }

      // إذا كان المستخدم عامل، اعرض طلباته فقط
      if (user?.role === 'worker' && !isGeneralManager) {
        // البحث عن العامل الذي user_id يطابق user.id
        const currentWorker = workers.find(w => w.user_id === user?.id)
        if (currentWorker) {
          return order.worker_id === currentWorker.id
        }
        return false
      }
      // إذا كان مدير، اعرض جميع الطلبات
      return true
    })
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, 3)
    .map(order => ({
      id: order.id,
      client: order.client_name,
      type: order.description,
      status: order.status,
      dueDate: order.due_date
    }))

  const getStatusColor = (status: string) => {
    const colors = {
      pending: 'bg-yellow-100 text-yellow-800',
      in_progress: 'bg-blue-100 text-blue-800',
      completed: 'bg-green-100 text-green-800',
      delivered: 'bg-purple-100 text-purple-800'
    }
    return colors[status as keyof typeof colors] || 'bg-gray-100 text-gray-800'
  }

  const getStatusLabel = (status: string) => {
    const labels = {
      pending: t('pending'),
      in_progress: t('in_progress'),
      completed: t('completed'),
      delivered: t('delivered')
    }
    return labels[status as keyof typeof labels] || status
  }

  const formatDate = (dateString: string) => {
    return formatGregorianDate(dateString, 'ar-SA-u-nu-latn', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    })
  }

  const getStatusInfo = (status: string) => {
    const statusMap = {
      pending: { label: t('pending'), color: 'text-yellow-600', bgColor: 'bg-yellow-100' },
      in_progress: { label: t('in_progress'), color: 'text-blue-600', bgColor: 'bg-blue-100' },
      completed: { label: t('completed'), color: 'text-green-600', bgColor: 'bg-green-100' },
      delivered: { label: t('delivered'), color: 'text-purple-600', bgColor: 'bg-purple-100' },
      cancelled: { label: t('cancelled'), color: 'text-red-600', bgColor: 'bg-red-100' }
    }
    return statusMap[status as keyof typeof statusMap] || statusMap.pending
  }



  return (
    <>
      <style jsx global>{`
        /* ضمان ظهور زر تغيير اللغة في جميع الأوضاع */
        button[title*="تغيير اللغة"],
        button[title*="Change Language"] {
          display: block !important;
          visibility: visible !important;
          opacity: 1 !important;
          position: relative !important;
          z-index: 99999 !important;
          flex-shrink: 0 !important;
        }

        /* للشاشات الكبيرة جداً */
        @media (min-width: 1920px) {
          button[title*="تغيير اللغة"],
          button[title*="Change Language"] {
            display: block !important;
            visibility: visible !important;
            opacity: 1 !important;
          }
        }

        /* للشاشات 4K وما فوق */
        @media (min-width: 2560px) {
          button[title*="تغيير اللغة"],
          button[title*="Change Language"] {
            display: block !important;
            visibility: visible !important;
            opacity: 1 !important;
          }
        }

        /* وضع الشاشة الكاملة */
        @media (display-mode: fullscreen) {
          button[title*="تغيير اللغة"],
          button[title*="Change Language"] {
            display: block !important;
            visibility: visible !important;
            opacity: 1 !important;
          }
        }

        /* للتأكد من عدم إخفاء الزر بواسطة overflow */
        .language-btn-container {
          overflow: visible !important;
        }
      `}</style>
      <div className="min-h-screen bg-gradient-to-br from-rose-50 via-pink-50 to-purple-50">
        {/* الهيدر المحسن */}
        <header className="bg-white/80 backdrop-blur-md border-b border-pink-100 shadow-sm">
          <div className="w-full max-w-7xl mx-auto px-3 sm:px-4 md:px-6 lg:px-8">
            {/* هيدر للشاشات الكبيرة */}
            <div className="hidden lg:flex items-center justify-between h-16">
              <div className="flex items-center space-x-4 space-x-reverse">
                <Link
                  href="/"
                  className="text-pink-600 hover:text-pink-700 transition-colors duration-300 group flex items-center space-x-2 space-x-reverse"
                >
                  <ArrowRight className="w-5 h-5 group-hover:translate-x-1 transition-transform duration-300" />
                  <span className="text-sm font-medium">{t('homepage')}</span>
                </Link>
                <div className="w-px h-6 bg-gray-300"></div>
                <div className="max-w-md">
                  <h1 className="text-xl xl:text-2xl font-bold text-gray-800 truncate">
                    {t('welcome_back')}، {user?.full_name || user?.email}
                  </h1>
                  <p className="text-gray-600 text-sm">
                    {isManagerView ? `${isArabic ? 'لوحة' : 'Dashboard:'} ${roleLabel}` : t('worker_dashboard')}
                  </p>
                </div>
                <span className="px-3 py-1 bg-gradient-to-r from-pink-100 to-rose-100 text-pink-700 rounded-full text-sm font-medium whitespace-nowrap">
                  {roleLabel}
                </span>
              </div>

              <div className="flex items-center space-x-4 space-x-reverse language-btn-container">
                <div className="flex items-center space-x-3 space-x-reverse language-btn-container">
                  <div className="text-right max-w-xs">
                    <p className="font-medium text-gray-800 truncate">{user?.full_name}</p>
                    <p className="text-sm text-gray-600 truncate">{user?.email}</p>
                  </div>

                  <MessagesHeaderLink />

                  {/* أيقونة جرس الإشعارات للمدير - شاشات كبيرة */}
                  {canNotifications && (
                    <Link
                      href="/dashboard/notifications"
                      className="relative p-2 text-gray-600 hover:text-pink-600 transition-colors duration-300"
                      title={isArabic ? 'مركز الإشعارات' : 'Notification Center'}
                    >
                      <Bell className="w-5 h-5" />
                      {notificationsCount > 0 && (
                        <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 bg-red-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center border-2 border-white">
                          {notificationsCount}
                        </span>
                      )}
                    </Link>
                  )}

                  {/* زر تغيير اللغة للشاشات الكبيرة */}
                  <button
                    onClick={() => changeLanguage(language === 'ar' ? 'en' : 'ar')}
                    className="px-3 py-1.5 text-sm text-gray-600 hover:text-pink-600 bg-gray-100 hover:bg-pink-50 rounded-full transition-all duration-300 font-medium min-w-[70px] text-center"
                    title={t('change_language')}
                    style={{
                      display: 'block',
                      visibility: 'visible',
                      position: 'relative',
                      zIndex: 99999,
                      minWidth: '70px',
                      flexShrink: 0,
                      opacity: 1
                    }}
                  >
                    {language === 'ar' ? 'English' : 'عربي'}
                  </button>

                  <button
                    onClick={handleSignOut}
                    className="p-2 text-gray-600 hover:text-red-600 transition-colors duration-300"
                    title={t('logout')}
                  >
                    <LogOut className="w-5 h-5" />
                  </button>
                </div>
              </div>
            </div>

            {/* هيدر للشاشات الصغيرة والمتوسطة */}
            <div className="lg:hidden">
              {/* الصف الأول */}
              <div className="flex items-center justify-between h-14 sm:h-16">
                <div className="flex items-center space-x-2 space-x-reverse min-w-0 flex-1 overflow-hidden">
                  <Link
                    href="/"
                    className="text-pink-600 hover:text-pink-700 transition-colors duration-300 group flex items-center space-x-1 space-x-reverse flex-shrink-0"
                  >
                    <ArrowRight className="w-4 h-4 sm:w-5 sm:h-5 group-hover:translate-x-1 transition-transform duration-300" />
                    <span className="text-xs sm:text-sm font-medium hidden sm:inline whitespace-nowrap">{t('homepage')}</span>
                    <span className="text-xs font-medium sm:hidden whitespace-nowrap">{t('home')}</span>
                  </Link>
                  <div className="w-px h-4 sm:h-6 bg-gray-300 flex-shrink-0"></div>
                  <div className="min-w-0 flex-1 overflow-hidden">
                    <h1 className="text-sm sm:text-lg md:text-xl font-bold text-gray-800 truncate">
                      {t('welcome_back')}، {user?.full_name || user?.email}
                    </h1>
                  </div>
                </div>

                <div className="flex items-center space-x-1 sm:space-x-2 space-x-reverse flex-shrink-0 min-w-0 language-btn-container">
                  <span className="px-2 sm:px-3 py-1 bg-gradient-to-r from-pink-100 to-rose-100 text-pink-700 rounded-full text-xs sm:text-sm font-medium whitespace-nowrap">
                    {roleLabel}
                  </span>
                  <MessagesHeaderLink compact />
                  {/* أيقونة جرس الإشعارات للمدير - شاشات صغيرة */}
                  {canNotifications && (
                    <Link
                      href="/dashboard/notifications"
                      className="relative p-1.5 text-gray-600 hover:text-pink-600 transition-colors duration-300 flex-shrink-0"
                      title={isArabic ? 'مركز الإشعارات' : 'Notification Center'}
                    >
                      <Bell className="w-4 h-4 sm:w-5 sm:h-5" />
                      {notificationsCount > 0 && (
                        <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-[16px] px-1 bg-red-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center border border-white">
                          {notificationsCount}
                        </span>
                      )}
                    </Link>
                  )}
                  <button
                    onClick={() => changeLanguage(language === 'ar' ? 'en' : 'ar')}
                    className="px-2 sm:px-3 py-1 text-xs sm:text-sm text-gray-600 hover:text-pink-600 bg-gray-100 hover:bg-pink-50 rounded-full transition-all duration-300 flex-shrink-0 font-medium min-w-[60px] sm:min-w-[70px] text-center"
                    title={t('change_language')}
                    style={{
                      display: 'block',
                      visibility: 'visible',
                      position: 'relative',
                      zIndex: 99999,
                      minWidth: '60px',
                      flexShrink: 0,
                      opacity: 1
                    }}
                  >
                    {language === 'ar' ? 'English' : 'عربي'}
                  </button>

                  <button
                    onClick={handleSignOut}
                    className="p-1.5 sm:p-2 text-gray-600 hover:text-red-600 transition-colors duration-300 flex-shrink-0"
                    title={t('logout')}
                  >
                    <LogOut className="w-4 h-4 sm:w-5 sm:h-5" />
                  </button>
                </div>
              </div>

              {/* الصف الثاني - معلومات المستخدم */}
              <div className="pb-3 sm:pb-4 border-t border-gray-100">
                <div className="pt-2 sm:pt-3">
                  <p className="text-xs sm:text-sm text-gray-600 mb-1">
                    {t('dashboard')} - {roleLabel}
                  </p>
                  <div className="flex items-center justify-between">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-gray-800 text-sm sm:text-base truncate">{user?.full_name}</p>
                      <p className="text-xs sm:text-sm text-gray-600 truncate">{user?.email}</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </header>

        <div className="w-full max-w-7xl mx-auto px-3 sm:px-4 md:px-6 lg:px-8 py-4 sm:py-6 lg:py-8">
          {/* أزرار العمل المحسن */}
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6 }}
            className="mb-6 sm:mb-8"
          >
            <div className="flex flex-col gap-4 sm:gap-6">
              {/* لوحة الاختبارات: بطاقة كبيرة للمختبِر (المالك يصلها من «الإدارة العامة») */}
              {user?.role !== 'admin' && can('quality.tester') && (
                <Link
                  href="/dashboard/quality-tester"
                  className="group flex items-center gap-4 rounded-2xl bg-gradient-to-l from-[#6f2034] to-[#8d3249] px-5 py-4 text-white shadow-lg shadow-rose-950/10 transition hover:shadow-xl"
                >
                  <span className="flex h-12 w-12 flex-none items-center justify-center rounded-xl bg-white/15">
                    <ClipboardCheck className="h-6 w-6" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-lg font-black">لوحة الاختبارات</span>
                    <span className="block text-xs text-rose-100/90">اختبارات بكرا: الفستان النهائي، البروفا الثانية، البروفا الأولى</span>
                  </span>
                  <ArrowRight className="h-5 w-5 flex-none rotate-180 transition group-hover:-translate-x-1" />
                </Link>
              )}

              {/* أزرار العمل للمدير */}
              {showActionButtons && (
                <div className="grid w-full grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
                  {can('orders.create') && (
                  <Link
                    href="/dashboard/add-order"
                    className="btn-primary inline-flex items-center justify-center space-x-2 space-x-reverse px-2 py-3 sm:px-6 sm:py-4 group text-xs sm:text-base flex-1 min-w-0"
                  >
                    <Plus className="w-4 h-4 sm:w-5 sm:h-5 group-hover:scale-110 transition-transform duration-300 flex-shrink-0" />
                    <span className="whitespace-nowrap">{t('add_new_order')}</span>
                  </Link>
                  )}

                  {/* [HIDDEN TEMPORARILY] حجز موعد - مخفي مؤقتاً
                  <Link
                    href="/book-appointment"
                    className="btn-secondary inline-flex items-center justify-center space-x-2 space-x-reverse px-4 sm:px-6 py-3 sm:py-4 group text-sm sm:text-base w-full sm:w-auto min-w-0 flex-shrink-0"
                  >
                    <Calendar className="w-4 h-4 sm:w-5 sm:h-5 group-hover:scale-110 transition-transform duration-300 flex-shrink-0" />
                    <span className="whitespace-nowrap">{t('book_appointment')}</span>
                  </Link>
                  */}

                  {can('alterations.create') && <button
                    onClick={handleAddNewAlteration}
                    className="btn-secondary inline-flex items-center justify-center space-x-2 space-x-reverse px-2 py-3 sm:px-6 sm:py-4 group text-xs sm:text-base flex-1 min-w-0"
                  >
                    <Wrench className="w-4 h-4 sm:w-5 sm:h-5 group-hover:scale-110 transition-transform duration-300 flex-shrink-0" />
                    <span className="whitespace-nowrap">{isArabic ? 'إضافة طلب تعديل' : 'Add Alteration'}</span>
                  </button>}

                  {can('invoices.women_workshop') && <button
                    onClick={() => setShowWomenWorkshopInvoiceModal(true)}
                    className="group inline-flex min-w-0 flex-1 items-center justify-center space-x-2 space-x-reverse rounded-xl bg-gradient-to-r from-rose-500 to-fuchsia-600 px-2 py-3 text-xs font-semibold text-white shadow-md transition-all duration-300 hover:from-rose-600 hover:to-fuchsia-700 hover:shadow-lg sm:px-6 sm:py-4 sm:text-base"
                  >
                    <ReceiptText className="h-4 w-4 flex-shrink-0 transition-transform duration-300 group-hover:scale-110 sm:h-5 sm:w-5" />
                    <span className="leading-tight">
                      {isArabic ? 'إضافة فاتورة للمشغل النسائي' : 'Women Workshop Invoice'}
                    </span>
                  </button>}

                  {can('invoices.tailoring') && <button
                    onClick={() => setShowTailoringInvoiceModal(true)}
                    className="group inline-flex min-w-0 flex-1 items-center justify-center space-x-2 space-x-reverse rounded-xl bg-gradient-to-r from-violet-500 to-indigo-600 px-2 py-3 text-xs font-semibold text-white shadow-md transition-all duration-300 hover:from-violet-600 hover:to-indigo-700 hover:shadow-lg sm:px-6 sm:py-4 sm:text-base"
                  >
                    <ReceiptText className="h-4 w-4 flex-shrink-0 transition-transform duration-300 group-hover:scale-110 sm:h-5 sm:w-5" />
                    <span className="leading-tight">
                      {isArabic ? 'إضافة فاتورة لياسمين الشام للخياطة' : 'Yasmin Al-Sham Tailoring Invoice'}
                    </span>
                  </button>}

                  {can('orders.schedule') && (
                  <Link
                    href="/dashboard/order-schedule"
                    className="inline-flex items-center justify-center space-x-2 space-x-reverse px-2 py-3 sm:px-6 sm:py-4 group text-xs sm:text-base flex-1 min-w-0 bg-gradient-to-r from-teal-500 to-cyan-600 hover:from-teal-600 hover:to-cyan-700 text-white rounded-xl font-semibold shadow-md hover:shadow-lg transition-all duration-300"
                  >
                    <CalendarDays className="w-4 h-4 sm:w-5 sm:h-5 group-hover:scale-110 transition-transform duration-300 flex-shrink-0" />
                    <span className="whitespace-nowrap">{isArabic ? 'عرض مواعيد الطلبات' : 'Order Schedule'}</span>
                  </Link>
                  )}
                </div>
              )}

              {/* رسالة ترحيب للعامل */}
              {user?.role === 'worker' && !isGeneralManager && (
                <div className="bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 rounded-lg sm:rounded-xl p-4 sm:p-6 text-center sm:text-right overflow-hidden">
                  <h3 className="text-lg sm:text-xl font-semibold text-blue-800 mb-2 break-words">
                    {t('welcome_worker')}
                  </h3>
                  <p className="text-sm sm:text-base text-blue-600 break-words">
                    {t('worker_description')}
                  </p>
                  {/* رابط الطلبات المكتملة للعامل */}
                  <Link
                    href="/dashboard/worker-completed-orders"
                    className="mt-4 inline-flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-green-500 to-emerald-600 text-white rounded-lg hover:from-green-600 hover:to-emerald-700 transition-all duration-300 shadow-md hover:shadow-lg"
                  >
                    <PackageCheck className="w-5 h-5" />
                    <span>طلباتي المكتملة</span>
                  </Link>
                </div>
              )}
            </div>
          </motion.div>





          {/* ترتيب مختلف للشاشات الصغيرة والكبيرة */}
          <div className="block lg:hidden space-y-8">
            {/* قسم الطلبات - للمدير فقط في الشاشات الصغيرة */}
            {showOrdersSection && (
              <motion.div
                initial={{ opacity: 0, y: 30 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, delay: 0.6 }}
                className="bg-white/80 backdrop-blur-sm rounded-xl p-6 border border-pink-100"
              >
                <h3 className="text-xl font-bold text-gray-800 mb-6 flex items-center space-x-2 space-x-reverse">
                  <Package className="w-5 h-5 text-pink-600" />
                  <span>{isArabic ? 'إدارة الطلبات' : 'Orders Management'}</span>
                </h3>

                <div className="grid gap-4 grid-cols-2">
                  {/* الصف الأول */}
                  {can('alterations.view_all') && (
                  <Link
                    href="/dashboard/alterations"
                    className="p-4 bg-gradient-to-r from-orange-50 to-amber-100 rounded-lg border border-orange-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Wrench className="w-6 h-6 text-orange-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-orange-800">{isArabic ? 'قسم التعديلات' : 'Alterations Section'}</span>
                  </Link>
                  )}

                  {can('orders.view_all') && (
                  <Link
                    href="/dashboard/orders"
                    className="p-4 bg-gradient-to-r from-blue-50 to-blue-100 rounded-lg border border-blue-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Package className="w-6 h-6 text-blue-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-blue-800">{t('recent_orders')}</span>
                  </Link>
                  )}

                  {/* الصف الثاني */}
                  {can('orders.completed') && (
                  <Link
                    href="/dashboard/completed-orders"
                    className="p-4 bg-gradient-to-r from-green-50 to-emerald-100 rounded-lg border border-green-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <PackageCheck className="w-6 h-6 text-green-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-green-800">{t('completed_orders_management')}</span>
                  </Link>
                  )}

                  {can('orders.delivered') && (
                  <Link
                    href="/dashboard/delivered-orders"
                    className="p-4 bg-gradient-to-r from-purple-50 to-indigo-100 rounded-lg border border-purple-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Truck className="w-6 h-6 text-purple-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-purple-800">{t('delivered_orders_management')}</span>
                  </Link>
                  )}

                  {/* مركز الإشعارات - آخر بطاقة */}
                  {can('orders.notifications') && (
                  <Link
                    href="/dashboard/notifications"
                    className="relative p-4 bg-gradient-to-r from-pink-50 to-rose-100 rounded-lg border border-pink-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    {notificationsCount > 0 && (
                      <span className="absolute top-2 left-2 min-w-[20px] h-[20px] px-1 bg-red-500 text-white text-xs font-bold rounded-full flex items-center justify-center">
                        {notificationsCount}
                      </span>
                    )}
                    <Bell className="w-6 h-6 text-pink-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-pink-800">{isArabic ? 'مركز الإشعارات' : 'Notifications'}</span>
                  </Link>
                  )}
                </div>
              </motion.div>
            )}

            {/* الإدارة العامة - للمدير فقط في الشاشات الصغيرة */}
            {showGeneralSection && (
              <motion.div
                initial={{ opacity: 0, y: 30 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, delay: 0.7 }}
                className="bg-white/80 backdrop-blur-sm rounded-xl p-6 border border-pink-100"
              >
                <h3 className="text-xl font-bold text-gray-800 mb-6 flex items-center space-x-2 space-x-reverse">
                  <Settings className="w-5 h-5 text-pink-600" />
                  <span>{isArabic ? 'الإدارة العامة' : 'General Management'}</span>
                </h3>

                <div className="grid gap-4 grid-cols-2">
                  {can('fabrics.manage') && (
                  <Link
                    href="/dashboard/fabrics"
                    className="p-4 bg-gradient-to-r from-rose-50 to-rose-100 rounded-lg border border-rose-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Palette className="w-6 h-6 text-rose-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-rose-800">{t('fabrics_management')}</span>
                  </Link>
                  )}

                  {/* إدارة المواعيد - مخفي مؤقتاً
                  <Link
                    href="/dashboard/appointments"
                    className="p-4 bg-gradient-to-r from-indigo-50 to-indigo-100 rounded-lg border border-indigo-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Calendar className="w-6 h-6 text-indigo-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-indigo-800">{t('appointments_management')}</span>
                  </Link>
                  */}

                  {canAccountingHub && (
                  <Link
                    href="/dashboard/accounting"
                    className="p-4 bg-gradient-to-r from-emerald-50 to-emerald-100 rounded-lg border border-emerald-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Calculator className="w-6 h-6 text-emerald-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-emerald-800">{isArabic ? 'النظام المحاسبي' : 'Accounting'}</span>
                  </Link>
                  )}

                  {can('reports.view') && (
                  <Link
                    href="/dashboard/reports"
                    className="p-4 bg-gradient-to-r from-cyan-50 to-cyan-100 rounded-lg border border-cyan-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <BarChart3 className="w-6 h-6 text-cyan-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-cyan-800">{t('reports')}</span>
                  </Link>
                  )}

                  {can('workers.monitoring') && (
                  <Link
                    href="/dashboard/worker-monitoring"
                    className="p-4 bg-gradient-to-r from-teal-50 to-teal-100 rounded-lg border border-teal-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Users className="w-6 h-6 text-teal-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-teal-800">متابعة العمال</span>
                  </Link>
                  )}

                  {can('quality.monitor') && (
                  <Link
                    href="/dashboard/quality-monitor"
                    className="p-4 bg-gradient-to-r from-emerald-50 to-teal-100 rounded-lg border border-teal-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <ShieldCheck className="w-6 h-6 text-teal-700 mx-auto mb-2" />
                    <span className="text-sm font-medium text-teal-900">مراقبة الجودة</span>
                  </Link>
                  )}

                  {can('quality.tester') && (
                  <Link
                    href="/dashboard/quality-tester"
                    className="p-4 bg-gradient-to-r from-rose-50 to-amber-50 rounded-lg border border-rose-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <ClipboardCheck className="w-6 h-6 text-[#6f2034] mx-auto mb-2" />
                    <span className="text-sm font-medium text-[#541827]">لوحة الاختبارات</span>
                  </Link>
                  )}

                  {can('assistant.agents') && (
                  <Link
                    href="/dashboard/agents/"
                    className="p-4 bg-gradient-to-r from-lime-50 to-emerald-100 rounded-lg border border-emerald-300 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Bot className="w-6 h-6 text-emerald-800 mx-auto mb-2" />
                    <span className="text-sm font-medium text-emerald-950">مساعد ياسمين الشام</span>
                  </Link>
                  )}

                  {can('reports.view') && (
                  <Link
                    href="/dashboard/daily-report"
                    className="p-4 bg-gradient-to-r from-lime-50 to-lime-100 rounded-lg border border-lime-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Zap className="w-6 h-6 text-lime-700 mx-auto mb-2" />
                    <span className="text-sm font-medium text-lime-900">تقرير اليوم</span>
                  </Link>
                  )}

                  {can('reports.whatsapp') && (
                  <Link
                    href="/dashboard/whatsapp-stats"
                    className="p-4 bg-gradient-to-r from-green-50 to-green-100 rounded-lg border border-green-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <MessageCircle className="w-6 h-6 text-green-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-green-800">ضغطات واتساب</span>
                  </Link>
                  )}

                  {user?.role === 'admin' && (
                  <Link
                    href="/dashboard/workers"
                    className="p-4 bg-gradient-to-r from-purple-50 to-fuchsia-100 rounded-lg border border-purple-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <ShieldCheck className="w-6 h-6 text-purple-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-purple-800">{isArabic ? 'إدارة العمال والصلاحيات' : 'Workers & Permissions'}</span>
                  </Link>
                  )}

                  {user?.role === 'admin' && (
                  <Link
                    href="/dashboard/shop-devices"
                    className="p-4 bg-gradient-to-r from-rose-50 to-stone-100 rounded-lg border border-rose-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Smartphone className="w-6 h-6 text-rose-800 mx-auto mb-2" />
                    <span className="text-sm font-medium text-rose-950">{isArabic ? 'أجهزة المحل' : 'Shop devices'}</span>
                  </Link>
                  )}
                </div>
              </motion.div>
            )}

            {/* لوحة الوصول السريع - للمدير فقط في الشاشات الصغيرة */}
            {showQuickSection && (
              <motion.div
                initial={{ opacity: 0, y: 30 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, delay: 0.8 }}
                className="bg-white/80 backdrop-blur-sm rounded-xl p-6 border border-pink-100"
              >
                <h3 className="text-xl font-bold text-gray-800 mb-6 flex items-center space-x-2 space-x-reverse">
                  <Zap className="w-5 h-5 text-pink-600" />
                  <span>{isArabic ? 'لوحة الوصول السريع' : 'Quick Access'}</span>
                </h3>

                <div className="grid gap-4 grid-cols-2">
                  {can('accounting.tailoring.cash_box') && (
                  <Link
                    href="/dashboard/accounting/tailoring/cash-box"
                    className="p-4 bg-gradient-to-r from-stone-50 to-amber-100 rounded-lg border border-amber-300 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <WalletCards className="w-6 h-6 text-amber-700 mx-auto mb-2" />
                    <span className="text-sm font-medium text-amber-900">{isArabic ? 'الصندوق' : 'Cash Box'}</span>
                  </Link>
                  )}

                  {can('accounting.tailoring.income') && (
                  <Link
                    href="/dashboard/accounting/tailoring/income"
                    className="p-4 bg-gradient-to-r from-emerald-50 to-emerald-100 rounded-lg border border-emerald-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <TrendingUp className="w-6 h-6 text-emerald-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-emerald-800">{isArabic ? 'واردات قسم التفصيل' : 'Tailoring Income'}</span>
                  </Link>
                  )}

                  {can('accounting.tailoring.salaries') && (
                  <Link
                    href="/dashboard/accounting/tailoring/salaries"
                    className="p-4 bg-gradient-to-r from-amber-50 to-yellow-100 rounded-lg border border-amber-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Wallet className="w-6 h-6 text-amber-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-amber-800">{isArabic ? 'رواتب العمال' : 'Worker Salaries'}</span>
                  </Link>
                  )}

                  {can('accounting.fabrics.income') && (
                  <Link
                    href="/dashboard/accounting/fabrics/income"
                    className="p-4 bg-gradient-to-r from-rose-50 to-rose-100 rounded-lg border border-rose-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <ShoppingBag className="w-6 h-6 text-rose-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-rose-800">{isArabic ? 'مبيعات قسم الأقمشة' : 'Fabrics Sales'}</span>
                  </Link>
                  )}

                  {can('fabrics.inventory') && (
                  <Link
                    href="/dashboard/accounting/fabrics/inventory"
                    className="p-4 bg-gradient-to-r from-cyan-50 to-teal-100 rounded-lg border border-teal-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Boxes className="w-6 h-6 text-teal-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-teal-800">{isArabic ? 'مخزون متجر الأقمشة' : 'Fabric Store Inventory'}</span>
                  </Link>
                  )}


                </div>
              </motion.div>
            )}

          </div>

          {/* التخطيط الأصلي للشاشات الكبيرة */}
          <div className="hidden lg:block space-y-8">
            {/* قسم الطلبات - للمدير فقط */}
            {showOrdersSection && (
              <motion.div
                initial={{ opacity: 0, y: 30 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, delay: 0.4 }}
                className="bg-white/80 backdrop-blur-sm rounded-xl p-6 border border-pink-100"
              >
                <h3 className="text-xl font-bold text-gray-800 mb-6 flex items-center space-x-2 space-x-reverse">
                  <Package className="w-5 h-5 text-pink-600" />
                  <span>{isArabic ? 'إدارة الطلبات' : 'Orders Management'}</span>
                </h3>

                <div className="grid gap-4 grid-cols-2 lg:grid-cols-2">
                  {/* الصف الأول */}
                  {can('alterations.view_all') && (
                  <Link
                    href="/dashboard/alterations"
                    className="p-4 bg-gradient-to-r from-orange-50 to-amber-100 rounded-lg border border-orange-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Wrench className="w-6 h-6 text-orange-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-orange-800">{isArabic ? 'قسم التعديلات' : 'Alterations Section'}</span>
                  </Link>
                  )}

                  {can('orders.view_all') && (
                  <Link
                    href="/dashboard/orders"
                    className="p-4 bg-gradient-to-r from-blue-50 to-blue-100 rounded-lg border border-blue-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Package className="w-6 h-6 text-blue-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-blue-800">{t('recent_orders')}</span>
                  </Link>
                  )}

                  {/* الصف الثاني */}
                  {can('orders.completed') && (
                  <Link
                    href="/dashboard/completed-orders"
                    className="p-4 bg-gradient-to-r from-green-50 to-emerald-100 rounded-lg border border-green-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <PackageCheck className="w-6 h-6 text-green-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-green-800">{t('completed_orders_management')}</span>
                  </Link>
                  )}

                  {can('orders.delivered') && (
                  <Link
                    href="/dashboard/delivered-orders"
                    className="p-4 bg-gradient-to-r from-purple-50 to-indigo-100 rounded-lg border border-purple-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Truck className="w-6 h-6 text-purple-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-purple-800">{t('delivered_orders_management')}</span>
                  </Link>
                  )}

                  {/* مركز الإشعارات - آخر بطاقة */}
                  {can('orders.notifications') && (
                  <Link
                    href="/dashboard/notifications"
                    className="relative p-4 bg-gradient-to-r from-pink-50 to-rose-100 rounded-lg border border-pink-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    {notificationsCount > 0 && (
                      <span className="absolute top-2 left-2 min-w-[20px] h-[20px] px-1 bg-red-500 text-white text-xs font-bold rounded-full flex items-center justify-center">
                        {notificationsCount}
                      </span>
                    )}
                    <Bell className="w-6 h-6 text-pink-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-pink-800">{isArabic ? 'مركز الإشعارات' : 'Notifications'}</span>
                  </Link>
                  )}
                </div>
              </motion.div>
            )}

            {/* الإدارة العامة - للمدير فقط */}
            {showGeneralSection && (
              <motion.div
                initial={{ opacity: 0, y: 30 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, delay: 0.5 }}
                className="bg-white/80 backdrop-blur-sm rounded-xl p-6 border border-pink-100"
              >
                <h3 className="text-xl font-bold text-gray-800 mb-6 flex items-center space-x-2 space-x-reverse">
                  <Settings className="w-5 h-5 text-pink-600" />
                  <span>{isArabic ? 'الإدارة العامة' : 'General Management'}</span>
                </h3>

                <div className="grid gap-4 grid-cols-2 lg:grid-cols-2">
                  {can('fabrics.manage') && (
                  <Link
                    href="/dashboard/fabrics"
                    className="p-4 bg-gradient-to-r from-rose-50 to-rose-100 rounded-lg border border-rose-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Palette className="w-6 h-6 text-rose-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-rose-800">{t('fabrics_management')}</span>
                  </Link>
                  )}

                  {/* إدارة المواعيد - مخفي مؤقتاً
                  <Link
                    href="/dashboard/appointments"
                    className="p-4 bg-gradient-to-r from-indigo-50 to-indigo-100 rounded-lg border border-indigo-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Calendar className="w-6 h-6 text-indigo-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-indigo-800">{t('appointments_management')}</span>
                  </Link>
                  */}

                  {canAccountingHub && (
                  <Link
                    href="/dashboard/accounting"
                    className="p-4 bg-gradient-to-r from-emerald-50 to-emerald-100 rounded-lg border border-emerald-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Calculator className="w-6 h-6 text-emerald-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-emerald-800">{isArabic ? 'النظام المحاسبي' : 'Accounting'}</span>
                  </Link>
                  )}

                  {can('reports.view') && (
                  <Link
                    href="/dashboard/reports"
                    className="p-4 bg-gradient-to-r from-cyan-50 to-cyan-100 rounded-lg border border-cyan-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <BarChart3 className="w-6 h-6 text-cyan-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-cyan-800">{t('reports')}</span>
                  </Link>
                  )}

                  {can('workers.monitoring') && (
                  <Link
                    href="/dashboard/worker-monitoring"
                    className="p-4 bg-gradient-to-r from-teal-50 to-teal-100 rounded-lg border border-teal-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Users className="w-6 h-6 text-teal-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-teal-800">متابعة العمال</span>
                  </Link>
                  )}

                  {can('quality.monitor') && (
                  <Link
                    href="/dashboard/quality-monitor"
                    className="p-4 bg-gradient-to-r from-emerald-50 to-teal-100 rounded-lg border border-teal-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <ShieldCheck className="w-6 h-6 text-teal-700 mx-auto mb-2" />
                    <span className="text-sm font-medium text-teal-900">مراقبة الجودة</span>
                  </Link>
                  )}

                  {can('quality.tester') && (
                  <Link
                    href="/dashboard/quality-tester"
                    className="p-4 bg-gradient-to-r from-rose-50 to-amber-50 rounded-lg border border-rose-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <ClipboardCheck className="w-6 h-6 text-[#6f2034] mx-auto mb-2" />
                    <span className="text-sm font-medium text-[#541827]">لوحة الاختبارات</span>
                  </Link>
                  )}

                  {can('assistant.agents') && (
                  <Link
                    href="/dashboard/agents/"
                    className="p-4 bg-gradient-to-r from-lime-50 to-emerald-100 rounded-lg border border-emerald-300 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Bot className="w-6 h-6 text-emerald-800 mx-auto mb-2" />
                    <span className="text-sm font-medium text-emerald-950">مساعد ياسمين الشام</span>
                  </Link>
                  )}

                  {can('reports.view') && (
                  <Link
                    href="/dashboard/daily-report"
                    className="p-4 bg-gradient-to-r from-lime-50 to-lime-100 rounded-lg border border-lime-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Zap className="w-6 h-6 text-lime-700 mx-auto mb-2" />
                    <span className="text-sm font-medium text-lime-900">تقرير اليوم</span>
                  </Link>
                  )}

                  {can('reports.whatsapp') && (
                  <Link
                    href="/dashboard/whatsapp-stats"
                    className="p-4 bg-gradient-to-r from-green-50 to-green-100 rounded-lg border border-green-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <MessageCircle className="w-6 h-6 text-green-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-green-800">ضغطات واتساب</span>
                  </Link>
                  )}

                  {user?.role === 'admin' && (
                  <Link
                    href="/dashboard/workers"
                    className="p-4 bg-gradient-to-r from-purple-50 to-fuchsia-100 rounded-lg border border-purple-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <ShieldCheck className="w-6 h-6 text-purple-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-purple-800">{isArabic ? 'إدارة العمال والصلاحيات' : 'Workers & Permissions'}</span>
                  </Link>
                  )}

                  {user?.role === 'admin' && (
                  <Link
                    href="/dashboard/shop-devices"
                    className="p-4 bg-gradient-to-r from-rose-50 to-stone-100 rounded-lg border border-rose-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Smartphone className="w-6 h-6 text-rose-800 mx-auto mb-2" />
                    <span className="text-sm font-medium text-rose-950">{isArabic ? 'أجهزة المحل' : 'Shop devices'}</span>
                  </Link>
                  )}
                </div>
              </motion.div>
            )}

            {/* لوحة الوصول السريع - للمدير فقط */}
            {showQuickSection && (
              <motion.div
                initial={{ opacity: 0, y: 30 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, delay: 0.6 }}
                className="bg-white/80 backdrop-blur-sm rounded-xl p-6 border border-pink-100"
              >
                <h3 className="text-xl font-bold text-gray-800 mb-6 flex items-center space-x-2 space-x-reverse">
                  <Zap className="w-5 h-5 text-pink-600" />
                  <span>{isArabic ? 'لوحة الوصول السريع' : 'Quick Access'}</span>
                </h3>

                <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
                  {can('accounting.tailoring.cash_box') && (
                  <Link
                    href="/dashboard/accounting/tailoring/cash-box"
                    className="p-4 bg-gradient-to-r from-stone-50 to-amber-100 rounded-lg border border-amber-300 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <WalletCards className="w-6 h-6 text-amber-700 mx-auto mb-2" />
                    <span className="text-sm font-medium text-amber-900">{isArabic ? 'الصندوق' : 'Cash Box'}</span>
                  </Link>
                  )}

                  {can('accounting.tailoring.income') && (
                  <Link
                    href="/dashboard/accounting/tailoring/income"
                    className="p-4 bg-gradient-to-r from-emerald-50 to-emerald-100 rounded-lg border border-emerald-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <TrendingUp className="w-6 h-6 text-emerald-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-emerald-800">{isArabic ? 'واردات قسم التفصيل' : 'Tailoring Income'}</span>
                  </Link>
                  )}

                  {can('accounting.tailoring.salaries') && (
                  <Link
                    href="/dashboard/accounting/tailoring/salaries"
                    className="p-4 bg-gradient-to-r from-amber-50 to-yellow-100 rounded-lg border border-amber-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Wallet className="w-6 h-6 text-amber-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-amber-800">{isArabic ? 'رواتب العمال' : 'Worker Salaries'}</span>
                  </Link>
                  )}

                  {can('accounting.fabrics.income') && (
                  <Link
                    href="/dashboard/accounting/fabrics/income"
                    className="p-4 bg-gradient-to-r from-rose-50 to-rose-100 rounded-lg border border-rose-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <ShoppingBag className="w-6 h-6 text-rose-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-rose-800">{isArabic ? 'مبيعات قسم الأقمشة' : 'Fabrics Sales'}</span>
                  </Link>
                  )}

                  {can('fabrics.inventory') && (
                  <Link
                    href="/dashboard/accounting/fabrics/inventory"
                    className="p-4 bg-gradient-to-r from-cyan-50 to-teal-100 rounded-lg border border-teal-200 hover:shadow-md transition-all duration-300 text-center block"
                  >
                    <Boxes className="w-6 h-6 text-teal-600 mx-auto mb-2" />
                    <span className="text-sm font-medium text-teal-800">{isArabic ? 'مخزون متجر الأقمشة' : 'Fabric Store Inventory'}</span>
                  </Link>
                  )}


                </div>
              </motion.div>
            )}
          </div>
        </div>
      </div>

      {/* Modals */}
      <OrderSearchModal
        isOpen={showOrderSearchModal}
        onClose={() => setShowOrderSearchModal(false)}
        onSelectOrder={handleSelectOrder}
      />

      <WomenWorkshopInvoiceModal
        isOpen={showWomenWorkshopInvoiceModal}
        onClose={() => setShowWomenWorkshopInvoiceModal(false)}
      />

      <TailoringInvoiceModal
        isOpen={showTailoringInvoiceModal}
        onClose={() => setShowTailoringInvoiceModal(false)}
      />
    </>
  )
}

export default function DashboardPage() {
  return (
    <ProtectedRoute>
      <DashboardContent />
    </ProtectedRoute>
  )
}
