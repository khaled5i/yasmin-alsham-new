'use client'

import { useState, useEffect } from 'react'
import { motion } from 'framer-motion'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { useAuthStore } from '@/store/authStore'
import { useWorkerStore } from '@/store/workerStore'
import { useOrderStore } from '@/store/orderStore'
import { useTranslation } from '@/hooks/useTranslation'
import { supabase } from '@/lib/supabase'
import {
  ArrowRight,
  Users,
  Search,
  Plus,
  Edit,
  Trash2,
  Star,
  Package,
  CheckCircle,
  XCircle,
  User,
  Phone,
  Mail,
  Eye,
  EyeOff,
  Briefcase,
  ShieldCheck,
  Crown
} from 'lucide-react'
import NumericInput from '@/components/NumericInput'
import { validatePhoneLength, getValidationErrorMessage } from '@/utils/inputValidation'
import { WORKER_TYPES_OPTIONS, getWorkerTypeName, WORKER_TYPE_DESCRIPTIONS } from '@/lib/worker-types'
import type { WorkerType } from '@/lib/services/worker-service'
import StaffPermissionsEditor, { type StaffPermissionsTarget } from '@/components/workers/StaffPermissionsEditor'
import OwnerAccountsPanel from '@/components/workers/OwnerAccountsPanel'
import WorkshopDevicePanel from '@/components/workers/WorkshopDevicePanel'
import AdminDevicesPanel from '@/components/workers/AdminDevicesPanel'
import { OWNER_ROLE_LABEL, GENERAL_MANAGER_LABEL } from '@/lib/staff-permissions'

export default function WorkersPage() {
  const { user } = useAuthStore()
  const { workers, isLoading, error, loadWorkers, createWorker, updateWorker: updateWorkerSupabase, deleteWorker: deleteWorkerSupabase, clearError } = useWorkerStore()
  const { orders, loadOrders } = useOrderStore()
  const { t, isArabic } = useTranslation()
  const router = useRouter()

  // التحقق من الصلاحيات وتحميل العمال
  useEffect(() => {
    if (!user || user.role !== 'admin') {
      router.push('/dashboard')
    } else {
      // تحميل العمال والطلبات من Supabase
      loadWorkers()
      loadOrders()
    }
  }, [user, router, loadWorkers, loadOrders])

  const [searchTerm, setSearchTerm] = useState('')
  const [showAddForm, setShowAddForm] = useState(false)
  const [newWorker, setNewWorker] = useState({
    email: '',
    password: '',
    full_name: '',
    phone: '',
    specialty: '',
    worker_type: 'tailor' as WorkerType
  })
  const [editingWorker, setEditingWorker] = useState<any>(null)
  const [showEditModal, setShowEditModal] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [message, setMessage] = useState<{ type: 'success' | 'error', text: string } | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const [showEditPassword, setShowEditPassword] = useState(false)
  // الصلاحيات: العامل المفتوح في المحرر + عدد التخصيصات لكل مستخدم
  const [permissionsTarget, setPermissionsTarget] = useState<StaffPermissionsTarget | null>(null)
  const [overrideCounts, setOverrideCounts] = useState<Record<string, number>>({})

  useEffect(() => {
    if (!user || user.role !== 'admin') return
    let active = true
    void supabase
      .from('staff_permissions')
      .select('user_id, overrides')
      .then(({ data, error: loadError }) => {
        if (!active || loadError || !data) return
        const counts: Record<string, number> = {}
        for (const row of data as { user_id: string; overrides: Record<string, unknown> | null }[]) {
          counts[row.user_id] = Object.keys(row.overrides || {}).length
        }
        setOverrideCounts(counts)
      })
    return () => { active = false }
  }, [user])

  const openPermissions = (worker: any) => {
    if (!worker?.user_id) {
      setMessage({ type: 'error', text: 'هذا العامل غير مرتبط بحساب دخول' })
      return
    }
    setPermissionsTarget({
      userId: worker.user_id,
      fullName: worker.user?.full_name || 'عامل',
      workerType: (worker.worker_type || 'tailor') as WorkerType
    })
  }

  // إضافة عامل جديد
  const handleAddWorker = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!newWorker.email || !newWorker.password || !newWorker.full_name || !newWorker.phone || !newWorker.specialty || !newWorker.worker_type) {
      setMessage({ type: 'error', text: t('fill_required_fields') })
      return
    }

    // التحقق من طول رقم الهاتف
    if (!validatePhoneLength(newWorker.phone)) {
      setMessage({ type: 'error', text: getValidationErrorMessage('phoneLength') })
      return
    }

    setIsSubmitting(true)
    setMessage(null)

    try {
      // استخدام workerStore الجديد مع Supabase
      const result = await createWorker({
        email: newWorker.email,
        password: newWorker.password,
        full_name: newWorker.full_name,
        phone: newWorker.phone,
        specialty: newWorker.specialty,
        worker_type: newWorker.worker_type
      })

      if (result.success) {
        setMessage({ type: 'success', text: t('worker_added_success') || 'تم إضافة العامل بنجاح' })
        setNewWorker({
          email: '',
          password: '',
          full_name: '',
          phone: '',
          specialty: '',
          worker_type: 'tailor'
        })
        setShowAddForm(false)
      } else {
        setMessage({ type: 'error', text: result.error || t('error_adding_worker') || 'خطأ في إضافة العامل' })
      }

    } catch (error: any) {
      console.error('Error adding worker:', error)
      setMessage({ type: 'error', text: error.message || t('error_adding_worker') || 'خطأ في إضافة العامل' })
    } finally {
      setIsSubmitting(false)
    }
  }

  // تعديل عامل
  const handleEditWorker = (worker: any) => {
    setEditingWorker({
      id: worker.id || '',
      full_name: worker.user?.full_name || '',
      email: worker.user?.email || '',
      phone: worker.user?.phone || '',
      specialty: worker.specialty || '',
      worker_type: worker.worker_type || 'tailor',
      password: '', // Don't show current password
      is_available: worker.is_available ?? true,
      is_active: worker.user?.is_active ?? true,
      hourly_rate: worker.hourly_rate || 0,
      bio: worker.bio || '',
      experience_years: worker.experience_years || 0
    })
    setShowEditModal(true)
  }

  // حفظ تعديلات العامل
  const handleSaveWorker = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!editingWorker || !editingWorker.full_name || !editingWorker.specialty) {
      setMessage({ type: 'error', text: t('fill_required_fields') || 'يرجى ملء جميع الحقول المطلوبة' })
      return
    }

    // التحقق من طول رقم الهاتف إن وجد
    if (editingWorker.phone && !validatePhoneLength(editingWorker.phone)) {
      setMessage({ type: 'error', text: getValidationErrorMessage('phoneLength') })
      return
    }

    const newPassword = (editingWorker.password || '').trim()

    setIsSubmitting(true)
    setMessage(null)

    try {
      // استخدام workerStore الجديد مع Supabase
      const updates: any = {
        // حقول جدول workers
        specialty: editingWorker.specialty,
        worker_type: editingWorker.worker_type,
        is_available: editingWorker.is_available ?? true,

        // حقول جدول users
        full_name: editingWorker.full_name,
        phone: editingWorker.phone
      }

      // إضافة الحقول الاختيارية إذا كانت موجودة
      if (editingWorker.hourly_rate !== undefined) updates.hourly_rate = editingWorker.hourly_rate
      if (editingWorker.bio) updates.bio = editingWorker.bio
      if (editingWorker.experience_years !== undefined) updates.experience_years = editingWorker.experience_years

      // تحديث بيانات الدخول أولاً (البريد/كلمة المرور) لأنها الأكثر عرضة للرفض
      const worker = workers.find(w => w.id === editingWorker.id)
      const newEmail = (editingWorker.email || '').trim()
      const emailChanged = newEmail !== '' && newEmail.toLowerCase() !== (worker?.user?.email || '').toLowerCase()

      if (worker?.user_id && (emailChanged || newPassword !== '')) {
        console.log('🔐 Updating credentials...', { emailChanged, passwordChanged: newPassword !== '' })

        const { data: { session } } = await supabase.auth.getSession()

        const credentialsResponse = await fetch('/api/workers/update-credentials', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session?.access_token}`
          },
          body: JSON.stringify({
            userId: worker.user_id,
            ...(emailChanged ? { email: newEmail } : {}),
            ...(newPassword !== '' ? { password: newPassword } : {})
          })
        })

        const credentialsResult = await credentialsResponse.json()

        if (!credentialsResponse.ok) {
          console.error('❌ Error updating credentials:', credentialsResult.error)
          setMessage({ type: 'error', text: credentialsResult.error || 'فشل تحديث بيانات الدخول' })
          return
        }

        console.log('✅ Credentials updated successfully')
      }

      console.log('📝 Updating worker with data:', updates)

      const result = await updateWorkerSupabase(editingWorker.id, updates)

      if (result.success) {
        const typeChanged = !!worker && (worker.worker_type || 'tailor') !== editingWorker.worker_type
        setMessage({
          type: 'success',
          text: typeChanged
            ? 'تم تحديث العامل — تغيّر نوعه، فراجع صلاحياته الآن'
            : (t('worker_updated_success') || 'تم تحديث العامل بنجاح')
        })
        setShowEditModal(false)
        setEditingWorker(null)
        // تغيّر النوع ⇒ تتغيّر الصلاحيات الافتراضية: افتح المحرر للمراجعة
        if (typeChanged && worker?.user_id) {
          setPermissionsTarget({
            userId: worker.user_id,
            fullName: editingWorker.full_name || worker.user?.full_name || 'عامل',
            workerType: editingWorker.worker_type as WorkerType
          })
        }
      } else {
        setMessage({ type: 'error', text: result.error || t('error_updating_worker') || 'خطأ في تحديث العامل' })
      }

    } catch (error: any) {
      console.error('Error updating worker:', error)
      setMessage({ type: 'error', text: error.message || t('error_updating_worker') || 'خطأ في تحديث العامل' })
    } finally {
      setIsSubmitting(false)
    }
  }

  // حذف عامل
  const handleDeleteWorker = async (workerId: string) => {
    if (confirm(t('confirm_delete_worker') || 'هل أنت متأكد من حذف هذا العامل؟')) {
      setIsSubmitting(true)
      try {
        const result = await deleteWorkerSupabase(workerId)
        if (result.success) {
          setMessage({ type: 'success', text: t('worker_deleted_success') || 'تم حذف العامل بنجاح' })
        } else {
          setMessage({ type: 'error', text: result.error || 'خطأ في حذف العامل' })
        }
      } catch (error: any) {
        console.error('Error deleting worker:', error)
        setMessage({ type: 'error', text: error.message || 'خطأ في حذف العامل' })
      } finally {
        setIsSubmitting(false)
      }
    }
  }

  // تبديل حالة العامل
  const toggleWorkerStatus = async (workerId: string, currentStatus: boolean) => {
    setIsSubmitting(true)
    try {
      const result = await updateWorkerSupabase(workerId, { is_available: !currentStatus })
      if (result.success) {
        setMessage({
          type: 'success',
          text: currentStatus ? (t('worker_deactivated') || 'تم تعطيل العامل') : (t('worker_activated') || 'تم تفعيل العامل')
        })
      } else {
        setMessage({ type: 'error', text: result.error || 'خطأ في تحديث حالة العامل' })
      }
    } catch (error: any) {
      console.error('Error toggling worker status:', error)
      setMessage({ type: 'error', text: error.message || 'خطأ في تحديث حالة العامل' })
    } finally {
      setIsSubmitting(false)
    }
  }

  // حساب عدد الطلبات المكتملة لكل عامل
  const getWorkerCompletedOrders = (workerId: string) => {
    return orders.filter(order =>
      order.worker_id === workerId && order.status === 'completed'
    ).length
  }

  const formatDate = (dateString: string) => {
    const date = new Date(dateString)
    return date.toLocaleDateString('ar-SA-u-nu-latn', {
      calendar: 'gregory', // استخدام التقويم الميلادي
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    })
  }

  const filteredWorkers = workers
    .filter(worker =>
      worker.user?.full_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      worker.user?.email?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      worker.specialty?.toLowerCase().includes(searchTerm.toLowerCase())
    )
    .sort((a, b) => Number(b.worker_type === 'general_manager') - Number(a.worker_type === 'general_manager'))

  if (!user || user.role !== 'admin') {
    return (
      <div className="min-h-screen bg-gradient-to-br from-rose-50 via-pink-50 to-purple-50 flex items-center justify-center">
        <div className="text-center">
          <div className="w-16 h-16 border-4 border-pink-400 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-gray-600">{t('checking_permissions')}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-rose-50 via-pink-50 to-purple-50 pt-16 sm:pt-20">
      <div className="container mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-6">
        {/* التنقل */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6 }}
          className="mb-3"
        >
          <Link
            href="/dashboard"
            className="inline-flex items-center space-x-2 space-x-reverse text-pink-600 hover:text-pink-700 transition-colors duration-300"
          >
            <ArrowRight className="w-4 h-4" />
            <span>{t('back_to_dashboard')}</span>
          </Link>
        </motion.div>

        {/* العنوان والأزرار */}
        <motion.div
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8 }}
          className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 mb-8"
        >
          <div>
            <h1 className="text-3xl sm:text-4xl font-bold mb-2">
              <span className="bg-gradient-to-r from-pink-600 to-purple-600 bg-clip-text text-transparent">
                {t('workers_management')}
              </span>
            </h1>
            <p className="text-lg text-gray-600">
              {t('view_manage_team')}
            </p>
          </div>

          <button
            onClick={() => setShowAddForm(true)}
            className="btn-primary inline-flex items-center justify-center space-x-2 space-x-reverse px-6 py-3 group"
          >
            <Plus className="w-5 h-5 group-hover:scale-110 transition-transform duration-300" />
            <span>{t('add_new_worker')}</span>
          </button>
        </motion.div>

        {/* التسلسل الإداري */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="mb-6 rounded-2xl border border-amber-200 bg-gradient-to-l from-amber-50 to-white p-4"
        >
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1 font-bold text-amber-800">
              <Crown className="w-4 h-4" />
              {OWNER_ROLE_LABEL}
            </span>
            <span className="text-gray-400">←</span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-purple-100 px-3 py-1 font-bold text-purple-800">
              <ShieldCheck className="w-4 h-4" />
              {GENERAL_MANAGER_LABEL}
            </span>
            <span className="text-gray-400">←</span>
            <span className="rounded-full bg-pink-100 px-3 py-1 font-bold text-pink-800">بقية العمال</span>
          </div>
          <p className="mt-2 text-xs leading-5 text-gray-600">
            أنت {OWNER_ROLE_LABEL}: تملك كل الصلاحيات دائماً. اضغط «الصلاحيات» على أي عامل لتشغيل أو إطفاء صلاحياته في كل قسم.
            {' '}{GENERAL_MANAGER_LABEL} يبدأ بكل الصلاحيات، وبقية العمال يبدؤون بصلاحيات نوعهم المعتادة.
          </p>
        </motion.div>

        {/* حسابات المدير الأكبر: إضافة حساب جديد وحذف القديم */}
        <OwnerAccountsPanel />

        {/* تابلت الورشة المشترك: شاشة «مين أنت؟»، الأعضاء، الأرقام السرية، سجل الهوية */}
        <WorkshopDevicePanel />

        {/* أجهزة حساب المدير الأكبر: «مين أنت؟» مرتين بيومين ثم تحويل الجهاز لصاحبه */}
        <AdminDevicesPanel />

        {/* رسائل الحالة */}
        {error && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-red-50 border border-red-200 text-red-700 px-6 py-4 rounded-lg mb-6"
          >
            <p className="font-medium">⚠️ خطأ: {error}</p>
            <button
              onClick={clearError}
              className="text-sm underline mt-2"
            >
              إخفاء
            </button>
          </motion.div>
        )}

        {isLoading && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="bg-blue-50 border border-blue-200 text-blue-700 px-6 py-4 rounded-lg mb-6 flex items-center gap-3"
          >
            <div className="w-5 h-5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
            <p>جاري التحميل من Supabase...</p>
          </motion.div>
        )}

        {/* البحث */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.2 }}
          className="bg-white/80 backdrop-blur-sm rounded-2xl p-6 border border-pink-100 mb-8"
        >
          <div className="relative max-w-md">
            <Search className="absolute right-3 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pr-10 pl-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent transition-all duration-300"
              placeholder={t('search_workers_placeholder')}
            />
          </div>
        </motion.div>

        {/* رسالة النجاح/الخطأ */}
        {message && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            className={`mb-6 p-4 rounded-lg flex items-center space-x-3 space-x-reverse ${message.type === 'success'
              ? 'bg-green-50 text-green-800 border border-green-200'
              : 'bg-red-50 text-red-800 border border-red-200'
              }`}
          >
            {message.type === 'success' ? (
              <CheckCircle className="w-5 h-5 text-green-600" />
            ) : (
              <XCircle className="w-5 h-5 text-red-600" />
            )}
            <span>{message.text}</span>
          </motion.div>
        )}

        {/* نموذج إضافة عامل جديد */}
        {showAddForm && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-white/80 backdrop-blur-sm rounded-2xl p-6 border border-pink-100 mb-8"
          >
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xl font-bold text-gray-800">{t('add_new_worker_form')}</h3>
              <button
                onClick={() => setShowAddForm(false)}
                className="text-gray-500 hover:text-gray-700"
              >
                <XCircle className="w-6 h-6" />
              </button>
            </div>

            <form onSubmit={handleAddWorker} className="grid md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  {t('full_name_required')}
                </label>
                <input
                  type="text"
                  value={newWorker.full_name}
                  onChange={(e) => setNewWorker(prev => ({ ...prev, full_name: e.target.value }))}
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent"
                  placeholder={t('enter_full_name')}
                  required
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  {t('email_required')}
                </label>
                <input
                  type="email"
                  value={newWorker.email}
                  onChange={(e) => setNewWorker(prev => ({ ...prev, email: e.target.value }))}
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent"
                  placeholder={t('enter_email')}
                  required
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  {t('password_required')}
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    value={newWorker.password}
                    onChange={(e) => setNewWorker(prev => ({ ...prev, password: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent pr-12"
                    placeholder={t('enter_password')}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700 transition-colors"
                  >
                    {showPassword ? (
                      <EyeOff className="w-5 h-5" />
                    ) : (
                      <Eye className="w-5 h-5" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <NumericInput
                  value={newWorker.phone}
                  onChange={(value) => setNewWorker(prev => ({ ...prev, phone: value }))}
                  type="phone"
                  label={t('phone_required_worker')}
                  placeholder={t('enter_phone')}
                  required
                  disabled={isSubmitting}
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  {t('specialty_required')}
                </label>
                <input
                  type="text"
                  value={newWorker.specialty}
                  onChange={(e) => setNewWorker(prev => ({ ...prev, specialty: e.target.value }))}
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent"
                  placeholder={t('specialty_example')}
                  required
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2 flex items-center gap-2">
                  <Briefcase className="w-4 h-4" />
                  نوع العامل *
                </label>
                <select
                  value={newWorker.worker_type}
                  onChange={(e) => setNewWorker(prev => ({ ...prev, worker_type: e.target.value as WorkerType }))}
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent"
                  required
                >
                  {WORKER_TYPES_OPTIONS.map(option => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-gray-500 mt-1">
                  {WORKER_TYPE_DESCRIPTIONS[newWorker.worker_type]}
                </p>
              </div>

              <div className="md:col-span-2 flex gap-4 pt-4">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="btn-primary py-3 px-6 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSubmitting ? t('adding') : t('add_worker')}
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="btn-secondary py-3 px-6"
                >
                  {t('cancel')}
                </button>
              </div>
            </form>
          </motion.div>
        )}

        {/* نافذة تعديل العامل */}
        {showEditModal && editingWorker && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
          >
            <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => setShowEditModal(false)} />

            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              className="relative bg-white rounded-2xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto"
            >
              <div className="sticky top-0 bg-white border-b border-gray-200 p-6 rounded-t-2xl">
                <div className="flex items-center justify-between">
                  <h3 className="text-xl font-bold text-gray-800">{t('edit_worker')}</h3>
                  <button
                    onClick={() => setShowEditModal(false)}
                    className="text-gray-400 hover:text-gray-600"
                  >
                    <XCircle className="w-6 h-6" />
                  </button>
                </div>
              </div>

              <form onSubmit={handleSaveWorker} className="p-6 space-y-4">
                <div className="grid md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      {t('full_name_required')}
                    </label>
                    <input
                      type="text"
                      value={editingWorker.full_name || ''}
                      onChange={(e) => setEditingWorker((prev: any) => ({ ...prev, full_name: e.target.value }))}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      {t('email_required')}
                    </label>
                    <input
                      type="email"
                      value={editingWorker.email || ''}
                      onChange={(e) => setEditingWorker((prev: any) => ({ ...prev, email: e.target.value }))}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      {t('new_password')}
                    </label>
                    <div className="relative">
                      <input
                        type={showEditPassword ? "text" : "password"}
                        value={editingWorker.password || ''}
                        onChange={(e) => setEditingWorker((prev: any) => ({ ...prev, password: e.target.value }))}
                        className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent pr-12"
                        placeholder={t('leave_empty_no_change')}
                      />
                      <button
                        type="button"
                        onClick={() => setShowEditPassword(!showEditPassword)}
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700 transition-colors"
                      >
                        {showEditPassword ? (
                          <EyeOff className="w-5 h-5" />
                        ) : (
                          <Eye className="w-5 h-5" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <NumericInput
                      value={editingWorker.phone || ''}
                      onChange={(value) => setEditingWorker((prev: any) => ({ ...prev, phone: value }))}
                      type="phone"
                      label={t('phone_required_worker')}
                      placeholder={t('enter_phone')}
                      required
                      disabled={isSubmitting}
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      {t('specialty_required')}
                    </label>
                    <input
                      type="text"
                      value={editingWorker.specialty || ''}
                      onChange={(e) => setEditingWorker((prev: any) => ({ ...prev, specialty: e.target.value }))}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2 flex items-center gap-2">
                      <Briefcase className="w-4 h-4" />
                      نوع العامل *
                    </label>
                    <select
                      value={editingWorker.worker_type || 'tailor'}
                      onChange={(e) => setEditingWorker((prev: any) => ({ ...prev, worker_type: e.target.value as WorkerType }))}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent"
                      required
                    >
                      {WORKER_TYPES_OPTIONS.map(option => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    <p className="text-xs text-gray-500 mt-1">
                      {WORKER_TYPE_DESCRIPTIONS[editingWorker.worker_type || 'tailor']}
                    </p>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      {t('status')}
                    </label>
                    <select
                      value={editingWorker.is_available ? 'active' : 'inactive'}
                      onChange={(e) => setEditingWorker((prev: any) => ({ ...prev, is_available: e.target.value === 'active' }))}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent"
                    >
                      <option value="active">{t('active')}</option>
                      <option value="inactive">{t('inactive')}</option>
                    </select>
                  </div>
                </div>

                <div className="flex gap-4 pt-4">
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="btn-primary py-3 px-6 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isSubmitting ? t('saving') : t('save_changes')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowEditModal(false)}
                    className="btn-secondary py-3 px-6"
                  >
                    {t('cancel')}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}

        {/* قائمة العمال */}
        <motion.div
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8, delay: 0.4 }}
          className="grid lg:grid-cols-2 gap-6 mb-12"
        >
          {filteredWorkers.length === 0 ? (
            <div className="lg:col-span-2 text-center py-12 bg-white/80 backdrop-blur-sm rounded-2xl border border-pink-100">
              <Users className="w-16 h-16 text-gray-400 mx-auto mb-4" />
              <h3 className="text-xl font-medium text-gray-600 mb-2">{t('no_workers')}</h3>
              <p className="text-gray-500">{t('no_workers_found')}</p>
            </div>
          ) : (
            filteredWorkers.map((worker, index) => (
              <motion.div
                key={worker.id}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: index * 0.1 }}
                className={`bg-white/80 backdrop-blur-sm rounded-2xl p-6 border transition-all duration-300 hover:shadow-lg ${worker.is_active ? 'border-pink-100' : 'border-gray-200 opacity-75'
                  }`}
              >
                <div className="flex items-start justify-between mb-4">
                  <div className="flex items-center space-x-4 space-x-reverse">
                    <div className="w-12 h-12 bg-gradient-to-br from-pink-400 to-rose-400 rounded-full flex items-center justify-center">
                      <User className="w-6 h-6 text-white" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-gray-800">{worker.user?.full_name || 'غير محدد'}</h3>
                      <p className="text-sm text-pink-600 font-medium">{worker.specialty}</p>
                      <div className="flex items-center gap-1 mt-1">
                        {worker.worker_type === 'general_manager'
                          ? <ShieldCheck className="w-3 h-3 text-purple-600" />
                          : <Briefcase className="w-3 h-3 text-purple-500" />}
                        <span className={`text-xs font-medium ${worker.worker_type === 'general_manager' ? 'text-purple-700 font-bold' : 'text-purple-600'}`}>
                          {getWorkerTypeName(worker.worker_type || 'tailor')}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center space-x-2 space-x-reverse">
                    {worker.is_available ? (
                      <span className="px-2 py-1 bg-green-100 text-green-800 rounded-full text-xs font-medium flex items-center space-x-1 space-x-reverse">
                        <CheckCircle className="w-3 h-3" />
                        <span>{t('active') || 'نشط'}</span>
                      </span>
                    ) : (
                      <span className="px-2 py-1 bg-red-100 text-red-800 rounded-full text-xs font-medium flex items-center space-x-1 space-x-reverse">
                        <XCircle className="w-3 h-3" />
                        <span>{t('inactive') || 'غير نشط'}</span>
                      </span>
                    )}
                  </div>
                </div>

                <div className="space-y-3 mb-6">
                  <div className="flex items-center space-x-2 space-x-reverse text-sm text-gray-600">
                    <Mail className="w-4 h-4" />
                    <span>{worker.user?.email || 'غير محدد'}</span>
                  </div>
                  <div className="flex items-center space-x-2 space-x-reverse text-sm text-gray-600">
                    <Phone className="w-4 h-4" />
                    <span>{worker.user?.phone || 'غير محدد'}</span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4 mb-6">
                  <div className="text-center p-3 bg-gradient-to-r from-green-50 to-emerald-50 rounded-lg">
                    <div className="text-lg font-bold text-green-600">{worker.total_completed_orders || 0}</div>
                    <div className="text-xs text-gray-600">{t('completed_orders')}</div>
                  </div>
                  <div className="text-center p-3 bg-gradient-to-r from-blue-50 to-indigo-50 rounded-lg">
                    <div className="text-lg font-bold text-blue-600">{worker.experience_years || 0}</div>
                    <div className="text-xs text-gray-600">{t('experience_years')}</div>
                  </div>
                </div>

                <div className="text-xs text-gray-500 mb-4">
                  {t('joined_on') || 'انضم في'} {formatDate(worker.created_at)}
                </div>

                <button
                  type="button"
                  onClick={() => openPermissions(worker)}
                  className="mb-2 w-full inline-flex items-center justify-center gap-2 rounded-lg border border-purple-200 bg-purple-50 py-2 text-sm font-semibold text-purple-700 transition-colors hover:bg-purple-100"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>الصلاحيات</span>
                  {(overrideCounts[worker.user_id] || 0) > 0 && (
                    <span className="rounded-full bg-purple-600 px-2 py-0.5 text-[11px] font-bold text-white">
                      {overrideCounts[worker.user_id]} مخصّصة
                    </span>
                  )}
                </button>

                <div className="flex gap-2">
                  <button
                    onClick={() => handleEditWorker(worker)}
                    className="flex-1 btn-secondary py-2 text-sm inline-flex items-center justify-center space-x-1 space-x-reverse"
                  >
                    <Edit className="w-4 h-4" />
                    <span>{t('edit') || 'تعديل'}</span>
                  </button>
                  <button
                    onClick={() => toggleWorkerStatus(worker.id, worker.is_available)}
                    className={`px-3 py-2 text-sm rounded-lg transition-all duration-300 ${worker.is_available
                      ? 'bg-red-100 text-red-700 hover:bg-red-200'
                      : 'bg-green-100 text-green-700 hover:bg-green-200'
                      }`}
                  >
                    {worker.is_available ? <XCircle className="w-4 h-4" /> : <CheckCircle className="w-4 h-4" />}
                  </button>
                  <button
                    onClick={() => handleDeleteWorker(worker.id)}
                    className="px-3 py-2 text-red-600 hover:text-red-700 border border-red-200 rounded-lg hover:bg-red-50 transition-all duration-300"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </motion.div>
            ))
          )}
        </motion.div>

        {/* إحصائيات سريعة */}
        <motion.div
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8, delay: 0.6 }}
          className="grid grid-cols-2 lg:grid-cols-4 gap-6"
        >
          <div className="text-center p-6 bg-white/80 backdrop-blur-sm rounded-xl border border-pink-100">
            <div className="text-2xl font-bold text-blue-600 mb-1">
              {workers.length}
            </div>
            <div className="text-sm text-gray-600">{t('total_workers')}</div>
          </div>

          <div className="text-center p-6 bg-white/80 backdrop-blur-sm rounded-xl border border-pink-100">
            <div className="text-2xl font-bold text-green-600 mb-1">
              {workers.filter(w => w.is_active).length}
            </div>
            <div className="text-sm text-gray-600">{t('active_workers')}</div>
          </div>

          <div className="text-center p-6 bg-white/80 backdrop-blur-sm rounded-xl border border-pink-100">
            <div className="text-2xl font-bold text-purple-600 mb-1">
              {workers.reduce((sum, w) => sum + getWorkerCompletedOrders(w.id), 0)}
            </div>
            <div className="text-sm text-gray-600">{t('total_completed_orders')}</div>
          </div>

          <div className="text-center p-6 bg-white/80 backdrop-blur-sm rounded-xl border border-pink-100">
            <div className="text-2xl font-bold text-yellow-600 mb-1">
              {workers.filter(w => w.is_active).length}
            </div>
            <div className="text-sm text-gray-600">{t('active_workers')}</div>
          </div>
        </motion.div>
      </div>

      <StaffPermissionsEditor
        target={permissionsTarget}
        onClose={() => setPermissionsTarget(null)}
        onSaved={(userId, count) => setOverrideCounts(prev => ({ ...prev, [userId]: count }))}
      />
    </div>
  )
}
