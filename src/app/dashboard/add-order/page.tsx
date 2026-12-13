'use client'

import { getAuthHeader } from '@/lib/client-auth'
import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import toast from 'react-hot-toast'
import { useAuthStore } from '@/store/authStore'
import { useOrderStore } from '@/store/orderStore'
import { useWorkerStore } from '@/store/workerStore'
import { useWorkerPermissions } from '@/hooks/useWorkerPermissions'
import { useTranslation } from '@/hooks/useTranslation'
import { useFormPersistence } from '@/hooks/useFormPersistence'
import ProtectedRoute from '@/components/ProtectedRoute'
import ProtectedWorkerRoute from '@/components/ProtectedWorkerRoute'
import ImageUpload from '@/components/ImageUpload'
import InteractiveImageAnnotation, { ImageAnnotation, DrawingPath, SavedDesignComment, DesignSummaryNote, InteractiveImageAnnotationRef } from '@/components/InteractiveImageAnnotation'
import NumericInput from '@/components/NumericInput'
import DatePickerWithStats from '@/components/DatePickerWithStats'
import { shiftDate, DUE_DATE_BACKDATE_DAYS, formatGregorianDate, computeSecondProofDateFromCustomer } from '@/lib/date-utils'
import DatePickerForProof from '@/components/DatePickerForProof'
import DatePickerForSecondProof from '@/components/DatePickerForSecondProof'
import UnifiedNotesInput from '@/components/UnifiedNotesInput'
import {
  ArrowRight,
  Upload,
  Save,
  User,
  FileText,
  Calendar,
  Ruler,
  MessageSquare,
  CheckCircle,
  AlertCircle,
  Image as ImageIcon,
  MessageCircle,
  Users,
  RotateCcw,
  Info,
  Printer,
  Download,
  BookMarked,
  Mic,
  Play,
  Pause,
  Trash2,
  Loader2,
  Banknote,
  CreditCard
} from 'lucide-react'
import { useAppResume } from '@/hooks/useAppResume'
import { openWhatsApp } from '@/utils/whatsapp'
import PrintOrderModal from '@/components/PrintOrderModal'
import OrderTakenByModal from '@/components/OrderTakenByModal'
import DesignSummarySection from '@/components/DesignSummarySection'
import DressImageGenerator, { linkDressJobsToOrder, type BridgeJobState } from '@/components/DressImageGenerator'
import FinalDesignEditor, { DesignLayer, DesignModeToggle, type FinalDesignEditorRef } from '@/components/FinalDesignEditor'
import { hasFinalDesign, type DesignMode, type FinalDesignComment } from '@/lib/final-design'
import { designImagesFromComments } from '@/lib/design-summary-images'
import { latestDesignEdit } from '@/lib/dress-image-meta'
import { designSummaryIsClear } from '@/lib/design-summary-words'
import { Order } from '@/lib/services/order-service'
import { generateAnnotationCompositeImage } from '@/lib/canvas-renderer'
import { issueOrderPaymentReceipt } from '@/lib/services/order-payment-receipt'
import { computePaymentBreakdown } from '@/lib/payment-breakdown'

// مفتاح localStorage للحفظ التلقائي
const FORM_STORAGE_KEY = 'add-order-form-draft'
const DESIGN_COMMENTS_STORAGE_KEY = 'add-order-design-comments-v1'
const DESIGN_SUMMARY_STORAGE_KEY = 'add-order-design-summary-v1'
const DESIGN_ACTIVE_VIEW_STORAGE_KEY = 'add-order-design-active-view'

// نسبة ضريبة القيمة المضافة (15%)
const VAT_RATE = 0.15
const roundMoney = (n: number) => Math.round(n * 100) / 100
// السعر شامل الضريبة انطلاقاً من السعر الأساسي
const addVat = (base: number) => roundMoney(base * (1 + VAT_RATE))
// السعر الأساسي (غير شامل الضريبة) انطلاقاً من السعر النهائي شامل الضريبة
const removeVat = (withTax: number) => roundMoney(withTax / (1 + VAT_RATE))

const getDesignViewLabel = (view: 'front' | 'back') => (view === 'front' ? 'أمام' : 'خلف')

async function printNewOrderPreliminaryReceipt(
  order: Order
): Promise<void> {
  // لا فاتورة بلا مبلغ محصَّل: الطلب بدون عربون والحجز المسبق بدون دفعة لا يُطبع
  // لهما شيء. نقرأ التفصيل نفسه الذي يعتمده مسار المحاسبة، فإن كان الكاش
  // والشبكة صفرين فلا يوجد أصلاً ما يُرسل للأستاذ ولا يتغير سلوك الإرسال.
  const collected = computePaymentBreakdown(order)
  if (collected.cashTotal + collected.networkTotal < 0.005) {
    toast('لا يوجد عربون — لم تُطبع فاتورة مبدئية', { icon: '🧾' })
    return
  }

  try {
    const result = await issueOrderPaymentReceipt(order)
    if (result.accountingSynced && !result.accountingAlreadySent) {
      toast.success(`تم إرسال عربون الشبكة للمحاسبة — ${result.invoiceCode}`)
    }
    if (result.accountingWarning) toast(result.accountingWarning, { icon: '⚠️' })
    if (result.missingQr) {
      toast('تعذّر جلب رمز QR من الأستاذ الآن؛ طُبعت فاتورة الشبكة بدونه.', {
        icon: '⚠️',
        duration: 7000,
      })
    }
    toast.success(`أُضيفت أوراق العربون للطلب ${result.orderNumber} إلى طابور الطباعة`, {
      icon: '🧾',
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || '')
    toast.error(`تم حفظ الطلب، لكن تعذّرت طباعة الفاتورة المبدئية${message ? `: ${message}` : ''}`)
  }
}

// ضغط صورة data URL لتناسب حد localStorage (تصغير + JPEG جودة منخفضة)

const getDesignViewFromTitle = (title?: string | null): 'front' | 'back' | null => {
  if (!title) return null
  const trimmed = title.trim()
  if (trimmed.startsWith('أمام')) return 'front'
  if (trimmed.startsWith('خلف')) return 'back'
  return null
}

const getNextDesignViewTitle = (view: 'front' | 'back', comments: SavedDesignComment[]) => {
  const existingCount = comments.reduce((count, comment) => {
    const commentView = comment.view ?? getDesignViewFromTitle(comment.title)
    return commentView === view ? count + 1 : count
  }, 0)
  const label = getDesignViewLabel(view)
  return existingCount === 0 ? label : `${label} ${existingCount + 1}`
}

// نوع بيانات النموذج
interface FormDataType {
  orderNumber: string
  clientName: string
  clientPhone: string
  description: string
  fabric: string
  price: string
  priceWithTax: string
  paidAmount: string
  paymentMethod: 'cash' | 'card' | null
  orderReceivedDate: string
  assignedWorker: string
  assignedCutter: string
  dueDate: string
  proofDeliveryDate: string
  notes: string
  voiceNotes: Array<{
    id: string
    data: string
    timestamp: number
    duration?: number
    transcription?: string
    translatedText?: string
    translationLanguage?: string
  }>
  images: string[]
  imageAnnotations: ImageAnnotation[]
  imageDrawings: DrawingPath[]
  customDesignImage: string | null // legacy فقط؛ لا نخزن base64 جديداً في state
  savedDesignComments: SavedDesignComment[]
  designSummaryNotes: DesignSummaryNote[]
  // روابط صور الفستان المولّدة بالذكاء الاصطناعي (روابط Storage صغيرة، تُحفظ في المسودة)
  aiGeneratedImages: string[]
  // التصميم النهائي أمام/خلف (روابط Storage + الرسم عليها؛ الصور المركّبة تُرفع قبل وصولها هنا)
  finalDesignComments: FinalDesignComment[]
  hasSecondProof: 'yes' | 'no' | null
  hasShakWork: 'yes' | 'no' | null
  // موعد البروفا الثانية المُعدّل يدوياً (فارغ = يُحسب تلقائياً كـ dueDate - 3 أيام)
  secondProofDate: string
  designLinks: string
}

// القيم الأولية للنموذج
const getInitialFormData = (): FormDataType => ({
  orderNumber: '',
  clientName: '',
  clientPhone: '',
  description: '',
  fabric: '',
  price: '',
  priceWithTax: '',
  paidAmount: '',
  paymentMethod: null,
  orderReceivedDate: new Date().toISOString().split('T')[0],
  assignedWorker: '',
  assignedCutter: '',
  dueDate: '',
  proofDeliveryDate: '',
  notes: '',
  voiceNotes: [],
  images: [],
  imageAnnotations: [],
  imageDrawings: [],
  customDesignImage: null,
  savedDesignComments: [],
  designSummaryNotes: [],
  aiGeneratedImages: [],
  finalDesignComments: [],
  hasSecondProof: null,
  hasShakWork: null,
  secondProofDate: '',
  designLinks: ''
})

// دالة للتحقق من أن البيانات فارغة
const isFormDataEmpty = (data: FormDataType): boolean => {
  return (
    !data.clientName &&
    !data.clientPhone &&
    !data.description &&
    !data.fabric &&
    !data.price &&
    !data.paidAmount &&
    !data.dueDate &&
    !data.proofDeliveryDate &&
    !data.notes &&
    data.voiceNotes.length === 0 &&
    data.images.length === 0 &&
    data.imageAnnotations.length === 0 &&
    data.imageDrawings.length === 0 &&
    !data.customDesignImage &&
    data.savedDesignComments.length === 0 &&
    data.designSummaryNotes.length === 0 &&
    !data.hasSecondProof &&
    !data.hasShakWork
  )
}

async function compressFileForStorage(file: File, maxDim: number = 1920): Promise<Blob> {
  // على Android، ملفات الكاميرا مدعومة بـ content:// URI قد يصبح غير مستقر
  // بعد عودة WebView من camera intent. نقرأ الملف بالكامل إلى الذاكرة أولاً.
  let safeBlob: Blob = file
  const isAndroid = /android/i.test(navigator.userAgent)
  if (isAndroid) {
    try {
      const buffer = await file.arrayBuffer()
      safeBlob = new Blob([buffer], { type: file.type || 'image/jpeg' })
    } catch {
      // fallback: استخدام الملف الأصلي
      safeBlob = file
    }
  }

  return new Promise((resolve, reject) => {
    const sourceUrl = URL.createObjectURL(safeBlob)
    const image = new window.Image()

    image.onload = () => {
      URL.revokeObjectURL(sourceUrl)

      let width = image.naturalWidth
      let height = image.naturalHeight

      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width)
          width = maxDim
        } else {
          width = Math.round((width * maxDim) / height)
          height = maxDim
        }
      }

      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        reject(new Error('Canvas failed'))
        return
      }

      ctx.drawImage(image, 0, 0, width, height)
      canvas.toBlob(
        (blob) => {
          canvas.width = 0
          canvas.height = 0
          if (!blob) {
            reject(new Error('Blob failed'))
            return
          }
          resolve(blob)
        },
        'image/jpeg',
        0.85
      )
    }

    image.onerror = () => {
      URL.revokeObjectURL(sourceUrl)
      reject(new Error('Image load failed'))
    }

    image.src = sourceUrl
  })
}

function AddOrderContent() {
  const { user } = useAuthStore()
  const { createOrder } = useOrderStore()
  const { workers, loadWorkers } = useWorkerStore()
  const { workerType } = useWorkerPermissions()
  const { t, isArabic } = useTranslation()
  const router = useRouter()

  // حالة مودال تأكيد الخروج
  const [showExitConfirm, setShowExitConfirm] = useState(false)
  const pendingExitRef = useRef<string | null>(null)

  // استخدام hook الحفظ التلقائي
  const {
    data: formData,
    setData: setFormData,
    clearSavedData,
    hasRestoredData,
    resetToInitial
  } = useFormPersistence<FormDataType>({
    key: FORM_STORAGE_KEY,
    initialData: getInitialFormData(),
    debounceMs: 1000,
    isDataEmpty: isFormDataEmpty,
    // استبعاد الحقول الكبيرة (الصور والملاحظات الصوتية) من الحفظ التلقائي
    // لتجنب تجاوز حد localStorage
    excludeFields: ['images', 'customDesignImage', 'voiceNotes', 'savedDesignComments', 'designSummaryNotes']
  })

  // حالة لتتبع ملف الصورة المخصصة (File object لا يمكن حفظه في localStorage)
  const [customDesignImageFile, setCustomDesignImageFile] = useState<File | null>(null)

  // ref للوصول إلى دوال InteractiveImageAnnotation
  const summaryBusyRef = useRef(false)
  const voiceBusyRef = useRef(false)
  const annotationRef = useRef<InteractiveImageAnnotationRef>(null)

  // حالات modal الطباعة
  const [showPrintModal, setShowPrintModal] = useState(false)
  const [savedOrderForPrint, setSavedOrderForPrint] = useState<Order | null>(null)

  // تحميل العمال عند تحميل الصفحة
  useEffect(() => {
    loadWorkers()
  }, [loadWorkers])

  // Re-fetch workers when the app resumes from background (mobile)
  useAppResume(() => {
    loadWorkers()
  })

  // اعتراض زر الرجوع في المتصفح/الجهاز عند وجود بيانات في النموذج
  useEffect(() => {
    if (isFormDataEmpty(formData)) return
    // إضافة entry وهمي لاعتراض popstate
    window.history.pushState(null, '', window.location.href)
    const handlePopState = () => {
      // إعادة الـ entry حتى لا ينتقل المتصفح للخلف فعلياً
      window.history.pushState(null, '', window.location.href)
      pendingExitRef.current = null
      setShowExitConfirm(true)
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [formData])

  // دالة الخروج المشروط: تتحقق من البيانات قبل التنقل
  const handleExitAttempt = useCallback((destination: string) => {
    if (isFormDataEmpty(formData)) {
      router.push(destination)
      return
    }
    pendingExitRef.current = destination
    setShowExitConfirm(true)
  }, [formData, router])

  // تأكيد الخروج: الانتقال مع الإبقاء على البيانات المحفوظة مؤقتاً
  const confirmExit = useCallback(() => {
    setShowExitConfirm(false)
    router.push(pendingExitRef.current ?? '/dashboard')
  }, [router])

  // إظهار رسالة عند استرجاع البيانات المحفوظة
  useEffect(() => {
    if (hasRestoredData) {
      toast.success(
        isArabic
          ? 'تم استرجاع البيانات المحفوظة من الجلسة السابقة'
          : 'Restored saved data from previous session',
        {
          icon: '📂',
          duration: 4000,
        }
      )
    }
  }, [hasRestoredData, isArabic])

  // حفظ واسترجاع تعليقات التصميم في localStorage منفصل (بدون compositeImage لتوفير المساحة)
  const [hasLoadedComments, setHasLoadedComments] = useState(false)

  // حالة العرض النشط (أمام/خلف) - لاستعادتها عند العودة للصفحة
  const [restoredActiveView, setRestoredActiveView] = useState<'front' | 'back' | undefined>(undefined)

  useEffect(() => {
    // الانتظار حتى يتم تهيئة formData من useFormPersistence
    // ثم استرجاع التعليقات المحفوظة والعرض النشط
    if (hasLoadedComments) return

    // تأخير بسيط للسماح لـ useFormPersistence بالتنفيذ أولاً
    const timer = setTimeout(() => {
      try {
        const savedCommentsJson = localStorage.getItem(DESIGN_COMMENTS_STORAGE_KEY)
        if (savedCommentsJson) {
          const savedComments = JSON.parse(savedCommentsJson) as SavedDesignComment[]
          if (savedComments.length > 0) {
            setFormData(prev => ({
              ...prev,
              savedDesignComments: savedComments
            }))
            console.log(`📂 Restored ${savedComments.length} design comments from localStorage`)
          }
        }
      } catch (error) {
        console.error('Error restoring design comments:', error)
        localStorage.removeItem(DESIGN_COMMENTS_STORAGE_KEY)
        localStorage.removeItem(DESIGN_SUMMARY_STORAGE_KEY)
      }

      // استرجاع العرض النشط الأخير (أمام/خلف)
      try {
        const savedView = localStorage.getItem(DESIGN_ACTIVE_VIEW_STORAGE_KEY) as 'front' | 'back' | null
        if (savedView === 'front' || savedView === 'back') {
          setRestoredActiveView(savedView)
          console.log(`📂 Restored active design view: ${savedView}`)
        }
      } catch (error) {
        console.error('Error restoring active view:', error)
      }

      setHasLoadedComments(true)
    }, 100)

    return () => clearTimeout(timer)
  }, [hasLoadedComments, setFormData])

  // حفظ التعليقات عند تغييرها (بدون compositeImage)
  useEffect(() => {
    // لا تحفظ/تحذف قبل تحميل التعليقات المحفوظة من localStorage
    // لتجنب حالة السباق حيث يتم حذف التعليقات قبل استرجاعها
    if (!hasLoadedComments) return

    if (formData.savedDesignComments.length > 0) {
      try {

        // إزالة compositeImage من التعليقات قبل الحفظ الرئيسي لتوفير المساحة
        const commentsForStorage = formData.savedDesignComments.map(comment => {
          const { compositeImage, ...rest } = comment as any
          return rest
        })
        localStorage.setItem(DESIGN_COMMENTS_STORAGE_KEY, JSON.stringify(commentsForStorage))
        console.log(`💾 Saved ${formData.savedDesignComments.length} design comments to localStorage`)
      } catch (error) {
        // إذا فشل الحفظ بسبب حجم localStorage، نحاول بدون الصور المخصصة
        console.error('Error saving design comments:', error)
        try {
          const commentsMinimal = formData.savedDesignComments.map(comment => {
            const { compositeImage, image, ...rest } = comment as any
            return { ...rest, image: (image && image.startsWith('data:')) ? 'custom' : image }
          })
          localStorage.setItem(DESIGN_COMMENTS_STORAGE_KEY, JSON.stringify(commentsMinimal))
          console.log('💾 Saved design comments without custom images (fallback)')
        } catch (fallbackError) {
          console.error('Error saving design comments (fallback):', fallbackError)
        }
      }
    } else {
      // حذف التعليقات من localStorage إذا كانت فارغة
      localStorage.removeItem(DESIGN_COMMENTS_STORAGE_KEY)
      localStorage.removeItem(DESIGN_SUMMARY_STORAGE_KEY)
    }
  }, [formData.savedDesignComments, hasLoadedComments])

  // حفظ واسترجاع ملخص التصميم الصوتي
  const [hasLoadedSummary, setHasLoadedSummary] = useState(false)
  useEffect(() => {
    if (hasLoadedSummary) return
    const saved = localStorage.getItem(DESIGN_SUMMARY_STORAGE_KEY)
    if (saved) {
      try {
        const notes = JSON.parse(saved)
        if (Array.isArray(notes) && notes.length > 0) {
          setFormData(prev => ({ ...prev, designSummaryNotes: notes }))
        }
      } catch { /* ignore */ }
    }
    setHasLoadedSummary(true)
  }, [hasLoadedSummary, setFormData])

  useEffect(() => {
    if (!hasLoadedSummary) return
    if (formData.designSummaryNotes.length > 0) {
      try {
        localStorage.setItem(DESIGN_SUMMARY_STORAGE_KEY, JSON.stringify(formData.designSummaryNotes))
      } catch { /* quota exceeded - skip */ }
    } else {
      localStorage.removeItem(DESIGN_SUMMARY_STORAGE_KEY)
    }
  }, [formData.designSummaryNotes, hasLoadedSummary])

  // رسالة تحذيرية عند محاولة إغلاق الصفحة مع بيانات غير محفوظة
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      // التحقق من وجود بيانات غير محفوظة
      const hasUnsavedData = !isFormDataEmpty(formData)

      if (hasUnsavedData) {
        // رسالة التحذير
        const message = isArabic
          ? 'لديك بيانات غير محفوظة. هل أنت متأكد من الخروج?'
          : 'You have unsaved data. Are you sure you want to leave?'

        e.preventDefault()
        e.returnValue = message // للمتصفحات القديمة
        return message
      }
    }

    window.addEventListener('beforeunload', handleBeforeUnload)

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
    }
  }, [formData, isArabic])


  const [isSubmitting, setIsSubmitting] = useState(false)
  const isSubmittingRef = useRef(false)
  // نافذة «مين أخذ الطلب؟» — تظهر قبل الحفظ، والاسم المختار يُرسل في taken_by
  const [takenByAction, setTakenByAction] = useState<'submit' | 'preBooking' | null>(null)
  const takenByRef = useRef('')
  const [saveSuccess, setSaveSuccess] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  // التحقق الموحّد من الحقول الإجبارية في قسم المعلومات الأساسية.
  // عند وجود نقص، نمرّر الشاشة لقسم المعلومات الأساسية (صار آخر قسم بالصفحة).
  const requireBasicInformation = useCallback((): boolean => {
    let errorMessage: string | null = null

    if (!formData.clientName || !formData.clientPhone || !formData.dueDate || !formData.price) {
      errorMessage = t('fill_required_fields') || 'يرجى تعبئة الحقول المطلوبة'
    } else if (!formData.hasSecondProof) {
      errorMessage = 'يرجى تحديد هل يوجد بروفا ثانية أم لا'
    } else if (!formData.hasShakWork) {
      errorMessage = 'يرجى تحديد هل يوجد أعمال شك أم لا'
    } else if ((Number(formData.paidAmount) || 0) > 0 && !formData.paymentMethod) {
      errorMessage = 'يرجى تحديد طريقة دفع العربون'
    }

    if (!errorMessage) return true

    setSaveError(errorMessage)
    document.getElementById('basic-information-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    return false
  }, [
    formData.clientName,
    formData.clientPhone,
    formData.dueDate,
    formData.hasSecondProof,
    formData.hasShakWork,
    formData.paidAmount,
    formData.paymentMethod,
    formData.price,
    t
  ])

  // إظهار تقويم تعديل موعد البروفا الثانية عند الضغط على زر "تعديل التاريخ"
  const [showSecondProofCalendar, setShowSecondProofCalendar] = useState(false)
  // إبراز زر ملخص التصميم بسهم متحرك عند محاولة الحفظ بدون ملخص
  const [highlightSummary, setHighlightSummary] = useState(false)
  // علامة على أن خطأ الحفظ الحالي بسبب غياب ملخص التصميم (لتمرير الشاشة عند الإغلاق)
  const summaryErrorPendingRef = useRef(false)
  const highlightTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // يوجد محتوى في قسم تعليقات التصميم عند وجود تعليق أو رسم، سواء كان حالياً أو محفوظاً.
  const hasDesignComments = useMemo(() => (
    formData.imageAnnotations.length > 0 ||
    formData.imageDrawings.length > 0 ||
    formData.savedDesignComments.some(
      comment => (comment.annotations?.length ?? 0) > 0 || (comment.drawings?.length ?? 0) > 0
    )
  ), [
    formData.imageAnnotations.length,
    formData.imageDrawings.length,
    formData.savedDesignComments
  ])

  // ملخص التصميم إجباري عند وجود تعليقات على التصميم أو تسجيل ملخص (عدا الحجز المسبق)،
  // ويجب أن يتجاوز الكلام المنطوق فيه حدًّا من الكلمات حتى لا يكفي تسجيل فارغ (design-summary-words.ts).
  // حد الكلمات سرّي: الرسالة لا تذكره (قرار المالك 2026-12-05).
  const requireDesignSummary = useCallback((): boolean => {
    const notes = formData.designSummaryNotes
    if (!hasDesignComments && notes.length === 0) return true
    if (designSummaryIsClear(notes)) return true
    setSaveError('الرجاء تسجيل ملخص واضح للطلب حتى يتمكن الذكاء الاصطناعي من توليد صور واضحة وصحيحة للتصميم')
    summaryErrorPendingRef.current = true
    return false
  }, [formData.designSummaryNotes, hasDesignComments])

  // منع الحفظ أثناء وجود تسجيل صوتي جارٍ أو تحويل صوت→نص لم يكتمل بعد.
  // الحفظ في هذه اللحظة يخزّن الملاحظة بدون نص (تظهر "جاري التحويل" للأبد في صفحة الطلب)
  // ويضيع ناتج التحويل لأن الصفحة تُغادر قبل اكتماله.
  const requireTranscriptionDone = useCallback((): boolean => {
    if (voiceBusyRef.current || summaryBusyRef.current || annotationRef.current?.isTranscribing()) {
      setSaveError('جارٍ تحويل التسجيل الصوتي إلى نص. يرجى الانتظار لحظات حتى يظهر النص ثم احفظ الطلب.')
      return false
    }
    return true
  }, [])

  // إغلاق رسالة الخطأ، ومع غياب ملخص التصميم: تمرير الشاشة وإظهار السهم
  const handleCloseSaveError = useCallback(() => {
    setSaveError(null)
    if (summaryErrorPendingRef.current) {
      summaryErrorPendingRef.current = false
      // زر الملخص في الرسمة الأصلية؛ إن كان «التصميم النهائي» ظاهرًا نرجع إليها أولًا.
      setDesignMode('sketch')
      requestAnimationFrame(() => {
        document.getElementById('design-summary-record-button')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      })
      setHighlightSummary(true)
      if (highlightTimeoutRef.current) clearTimeout(highlightTimeoutRef.current)
      highlightTimeoutRef.current = setTimeout(() => setHighlightSummary(false), 6000)
    }
  }, [])

  // إيقاف السهم بمجرد تسجيل أول ملخص
  useEffect(() => {
    if (formData.designSummaryNotes.length > 0 && highlightSummary) {
      setHighlightSummary(false)
      if (highlightTimeoutRef.current) clearTimeout(highlightTimeoutRef.current)
    }
  }, [formData.designSummaryNotes.length, highlightSummary])

  // السعر النهائي المعتمد في كل الحسابات هو السعر شامل الضريبة
  // (يُشتق من السعر الأساسي عند غيابه للتوافق مع المسودات القديمة)
  const finalPrice = useMemo(() => {
    if (formData.priceWithTax !== '') return Number(formData.priceWithTax) || 0
    return addVat(Number(formData.price) || 0)
  }, [formData.priceWithTax, formData.price])

  // حساب المبلغ المتبقي (من السعر شامل الضريبة)
  const remainingAmount = useMemo(() => {
    const paidAmount = Number(formData.paidAmount) || 0
    return Math.max(0, finalPrice - paidAmount)
  }, [finalPrice, formData.paidAmount])

  // لا يمكن اختيار طريقة دفع عربون ما لم تكن هناك دفعة مستلمة فعلية.
  const hasReceivedDeposit = (Number(formData.paidAmount) || 0) > 0

  // معالجة تغيير الحقول
  const handleInputChange = useCallback((field: string, value: string | string[] | null) => {
    setFormData(prev => ({
      ...prev,
      [field]: value
    }))
  }, [setFormData])

  // تغيير السعر الأساسي → يُحدّث تلقائياً السعر شامل الضريبة (+15%)
  const handlePriceChange = useCallback((value: string) => {
    setFormData(prev => ({
      ...prev,
      price: value,
      priceWithTax: value === '' ? '' : String(addVat(Number(value) || 0))
    }))
  }, [setFormData])

  // تغيير السعر شامل الضريبة يدوياً → حساب عكسي للسعر الأساسي (−15%)
  const handlePriceWithTaxChange = useCallback((value: string) => {
    setFormData(prev => ({
      ...prev,
      priceWithTax: value,
      price: value === '' ? '' : String(removeVat(Number(value) || 0))
    }))
  }, [setFormData])

  // معالجة تغيير الملاحظات الصوتية
  const handleVoiceNotesChange = useCallback((voiceNotes: Array<{
    id: string
    data: string
    timestamp: number
    duration?: number
    transcription?: string
    translatedText?: string
    translationLanguage?: string
  }>) => {
    setFormData(prev => ({
      ...prev,
      voiceNotes
    }))
  }, [setFormData])

  // معالجة تغيير ملخص التصميم الصوتي
  const handleDesignSummaryNotesChange = useCallback((notes: DesignSummaryNote[]) => {
    setFormData(prev => ({ ...prev, designSummaryNotes: notes }))
  }, [setFormData])

  // صورتا الأمام والخلف لتنقيح ملخص التصميم. يُقرأ أحدث state عبر ref لأن التنقيح
  // يبدأ بعد انتهاء التفريغ، وقد يكون المستخدم رسم شيئًا جديدًا في هذه الأثناء.
  const designImageStateRef = useRef({ comments: formData.savedDesignComments, live: false })
  designImageStateRef.current = {
    comments: formData.savedDesignComments,
    live: formData.imageAnnotations.length > 0 || formData.imageDrawings.length > 0 || !!customDesignImageFile,
  }
  const getDesignImagesForSummary = useCallback(async () => {
    const { comments, live } = designImageStateRef.current
    const views = new Map(designImagesFromComments(comments).map(({ view, src }) => [view, src]))
    // العرض الظاهر الآن قد لا يكون محفوظًا بعد في التعليقات، فنولّد صورته المركّبة الحالية.
    if (live && annotationRef.current) {
      const composite = await annotationRef.current.generateCompositeImage().catch(() => null)
      if (composite) views.set(annotationRef.current.getCurrentView(), composite)
    }
    return [...views].map(([view, src]) => ({ view, src }))
  }, [])

  // التصميم النهائي: نصفا صورة الفستان المولّدة كخلفيتين قابلتين للرسم (وضع مستقل عن الرسمة الأصلية)
  const finalEditorRef = useRef<FinalDesignEditorRef>(null)
  const [designMode, setDesignMode] = useState<DesignMode>('sketch')
  const [finalDesignVersion, setFinalDesignVersion] = useState(0)
  /** يزيد مع كل رفع لصور تصميم جديدة → «التوليد التلقائي» في DressImageGenerator. */
  const [designUploadSignal, setDesignUploadSignal] = useState(0)
  // آخر خط أو تعليق على الرسمة أو تسجيل ملخص → تنبيه «تغيّر التصميم بعد توليد الصورة» في DressImageGenerator.
  const designChangedAt = useMemo(() => latestDesignEdit({
    comments: formData.savedDesignComments,
    annotations: formData.imageAnnotations,
    drawings: formData.imageDrawings,
    notes: formData.designSummaryNotes,
  }), [formData.savedDesignComments, formData.imageAnnotations, formData.imageDrawings, formData.designSummaryNotes])
  // بصمة الرسمة والملخص: تغيّرها بعد توليد الصورة (خط جديد أو ممسوح، تعليق، ملخص) يعيد التوليد عند الحفظ.
  const designKey = useMemo(() => {
    const strokes = formData.savedDesignComments.reduce((sum, comment) => sum + (comment.drawings?.length ?? 0) + (comment.annotations?.length ?? 0), 0)
    const summary = formData.designSummaryNotes.map(note => `${note.transcription ?? ''}|${note.sourceTranscription ?? ''}`).join('\n')
    return [designChangedAt, strokes, formData.imageDrawings.length, formData.imageAnnotations.length,
      formData.savedDesignComments.map(comment => comment.image ? comment.view ?? '1' : '').join(','),
      formData.customDesignImage ? 1 : 0, customDesignImageFile ? 1 : 0, summary].join(':')
  }, [designChangedAt, formData.savedDesignComments, formData.designSummaryNotes, formData.imageDrawings.length, formData.imageAnnotations.length, formData.customDesignImage, customDesignImageFile])
  // الموظفة بدأت بالمعلومات الأساسية (آخر قسم): التصميم خلص، فيبدأ التوليد التلقائي حين يُكتب القماش (قرار المالك 2026-12-13).
  const [basicInfoStarted, setBasicInfoStarted] = useState(false)
  const markBasicInfoStarted = useCallback(() => setBasicInfoStarted(true), [])
  // «رسمة فعلًا» (شرط لتوليد صورة الفستان): خط مرسوم على الأمام أو الخلف، الظاهر الآن أو المحفوظ، أو صورة تصميم مرفوعة.
  const hasDesignDrawing = useMemo(() => (
    formData.imageDrawings.length > 0 ||
    formData.savedDesignComments.some(comment => (comment.drawings?.length ?? 0) > 0 || !!comment.image) ||
    !!customDesignImageFile || !!formData.customDesignImage
  ), [formData.imageDrawings.length, formData.savedDesignComments, customDesignImageFile, formData.customDesignImage])

  // مهام صورة الفستان على الكمبيوتر التي لم تصل صورتها إلى النموذج بعد. إن حُفظ الطلب قبل انتهائها تُربط به،
  // فيضيف الجسر الصورة والتصميم النهائي إليه (كانت الصورة تضيع). المهمة التي وصلت صورها تُنسى بعد أن يُرسم
  // النموذج بها، فالحفظ في تلك اللحظة يحمل الصورة أو يربط المهمة (والإضافة إلى الطلب لا تتكرر).
  const dressJobsRef = useRef(new Map<string, 'running' | 'delivered'>())
  const savedOrderIdRef = useRef<string | null>(null)
  const handleDressJob = useCallback((jobId: string, state: BridgeJobState) => {
    if (state === 'failed') { dressJobsRef.current.delete(jobId); return }
    // مهمة بدأت بعد حفظ الطلب (التوليد التلقائي يبدأ مع الحفظ): تُربط فورًا.
    if (state === 'started' && savedOrderIdRef.current) { void linkDressJobsToOrder([jobId], savedOrderIdRef.current); return }
    dressJobsRef.current.set(jobId, state === 'started' ? 'running' : 'delivered')
  }, [])
  useEffect(() => {
    for (const [jobId, state] of dressJobsRef.current) if (state === 'delivered') dressJobsRef.current.delete(jobId)
  }, [formData.aiGeneratedImages])
  /** لحظة الحفظ: المهام التي لم تصل صورتها إلى بيانات هذا الحفظ. */
  const takeDressJobs = () => [...dressJobsRef.current.keys()]
  /** بعد حفظ الطلب: تلك المهام، والمهام التي بدأت أثناء الحفظ. */
  const linkDressJobs = (atSave: string[], orderId: string) => {
    savedOrderIdRef.current = orderId
    const running = [...dressJobsRef.current].filter(([, state]) => state === 'running').map(([jobId]) => jobId)
    void linkDressJobsToOrder([...new Set([...atSave, ...running])], orderId)
  }
  const showFinalDesign = designMode === 'final' && hasFinalDesign(formData.finalDesignComments)

  const handleDesignModeChange = useCallback(async (mode: DesignMode) => {
    // تثبيت رسم العرض الحالي في التصميم النهائي قبل إخفائه
    if (mode === 'sketch') await finalEditorRef.current?.flush().catch(() => null)
    setDesignMode(mode)
  }, [])

  const handleFinalDesign = useCallback((comments: FinalDesignComment[]) => {
    setFormData(prev => ({ ...prev, finalDesignComments: comments }))
    setFinalDesignVersion(version => version + 1)
    setDesignMode(comments.length ? 'final' : 'sketch')
  }, [setFormData])

  /** للإرسال: يثبّت آخر رسم على التصميم النهائي ويعيده بروابط (أو undefined إن لم يوجد). */
  const finalDesignForSubmit = async (): Promise<FinalDesignComment[] | undefined> => {
    let comments = formData.finalDesignComments
    if (finalEditorRef.current) {
      try { comments = await finalEditorRef.current.flush() } catch { /* نرسل آخر نسخة محفوظة */ }
    }
    return comments.length > 0 ? comments : undefined
  }

  // معالجة تغيير التعليقات على الصورة
  const handleImageAnnotationsChange = useCallback((annotations: ImageAnnotation[]) => {
    setFormData(prev => ({
      ...prev,
      imageAnnotations: annotations
    }))
  }, [setFormData])

  // معالجة تغيير الرسومات على الصورة
  const handleImageDrawingsChange = useCallback((drawings: DrawingPath[]) => {
    setFormData(prev => ({
      ...prev,
      imageDrawings: drawings
    }))
  }, [setFormData])

  // معالجة تغيير صورة التصميم المخصصة
  const handleDesignImageChange = useCallback((image: File | null) => {
    // حفظ ملف الصورة للاستخدام في الإرسال
    setCustomDesignImageFile(image)

    // لا نخزن base64 ضخم في React state لتجنب الضغط على الذاكرة وإعادة الرسم
    setFormData(prev => ({
      ...prev,
      customDesignImage: null
    }))
  }, [setFormData])

  // معالجة تغيير التعليقات المحفوظة
  const handleSavedCommentsChange = useCallback((comments: SavedDesignComment[]) => {
    setFormData(prev => ({
      ...prev,
      savedDesignComments: comments
    }))
  }, [setFormData])

  // معالجة تغيير العرض النشط (أمام/خلف) - لحفظه في localStorage
  const handleViewChange = useCallback((view: 'front' | 'back') => {
    try {
      localStorage.setItem(DESIGN_ACTIVE_VIEW_STORAGE_KEY, view)
    } catch (error) {
      console.error('Error saving active view:', error)
    }
  }, [])

  // تحميل صور التصاميم (أمام/خلف) إلى جهاز المستخدم
  const handleDownloadDesigns = useCallback(async () => {
    // حفظ التعليق الحالي أولاً إن وجد
    let comments = [...formData.savedDesignComments]
    if (annotationRef.current) {
      const currentView = annotationRef.current.getCurrentView()
      const compositeImage = await annotationRef.current.generateCompositeImage()
      if (compositeImage) {
        const viewLabel = currentView === 'front' ? 'أمام' : 'خلف'
        const existingIndex = comments.findIndex(c => {
          const v = c.view ?? (c.title?.trim().startsWith('أمام') ? 'front' : c.title?.trim().startsWith('خلف') ? 'back' : null)
          return v === currentView
        })
        if (existingIndex >= 0) {
          comments[existingIndex] = { ...comments[existingIndex], compositeImage, view: currentView }
        } else {
          comments.push({ id: `dl_${Date.now()}`, timestamp: Date.now(), annotations: [], drawings: [], image: null, title: viewLabel, view: currentView, compositeImage })
        }
      }
    }

    const downloadable = comments.filter(c => c.compositeImage)
    if (downloadable.length === 0) {
      toast.error('لا توجد تصاميم للحفظ')
      return
    }

    for (const comment of downloadable) {
      const view = comment.view ?? (comment.title?.trim().startsWith('أمام') ? 'front' : 'back')
      const viewLabel = view === 'front' ? 'أمام' : 'خلف'
      const clientName = formData.clientName || 'تصميم'
      const fileName = `${clientName}_${viewLabel}.jpg`

      const link = document.createElement('a')
      link.href = comment.compositeImage!
      link.download = fileName
      link.style.display = 'none'
      document.body.appendChild(link)
      link.click()

      // انتظار قبل التحميل التالي (للتوافق مع الهواتف)
      await new Promise(resolve => setTimeout(resolve, 1000))
      document.body.removeChild(link)
    }

    toast.success(`تم حفظ ${downloadable.length} ${downloadable.length === 1 ? 'تصميم' : 'تصميمين'}`)
  }, [formData.savedDesignComments, formData.clientName])

  // مسح جميع الحقول
  const handleClearAllFields = useCallback(() => {
    resetToInitial()
    setCustomDesignImageFile(null)
    setBasicInfoStarted(false)
    setDesignMode('sketch')
    // حذف تعليقات التصميم والعرض النشط من localStorage
    localStorage.removeItem(DESIGN_COMMENTS_STORAGE_KEY)
    localStorage.removeItem(DESIGN_SUMMARY_STORAGE_KEY)
    localStorage.removeItem(DESIGN_ACTIVE_VIEW_STORAGE_KEY)
    setHasLoadedComments(false)
    setRestoredActiveView(undefined)
    toast.success(
      isArabic ? 'تم مسح جميع الحقول' : 'All fields cleared',
      { icon: '🗑️', duration: 2000 }
    )
  }, [resetToInitial, isArabic])

  // دالة مساعدة لتحديث أو إنشاء slot (أمام/خلف) في التعليقات
  const upsertSlotComment = (
    comments: SavedDesignComment[],
    currentView: 'front' | 'back',
    newAnnotations: ImageAnnotation[],
    newDrawings: DrawingPath[],
    image: string | null | undefined,
    compositeImage: string | null | undefined
  ): SavedDesignComment[] => {
    const viewLabel = currentView === 'front' ? 'أمام' : 'خلف'
    const existingIndex = comments.findIndex(c => {
      const v = c.view ?? (c.title?.trim().startsWith('أمام') ? 'front' : c.title?.trim().startsWith('خلف') ? 'back' : null)
      return v === currentView
    })
    if (existingIndex >= 0) {
      const updated = [...comments]
      updated[existingIndex] = {
        ...updated[existingIndex],
        annotations: newAnnotations,
        drawings: newDrawings,
        // نُبقي base64/رابط صورة العرض كما هو (يُرفع لاحقاً إلى Storage) بدلاً من 'custom'
        image: image || (updated[existingIndex].image || null),
        compositeImage: compositeImage || updated[existingIndex].compositeImage || null,
        view: currentView,
        timestamp: Date.now()
      }
      return updated
    }
    return [...comments, {
      id: `comment_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      timestamp: Date.now(),
      annotations: newAnnotations,
      drawings: newDrawings,
      image: image || null,
      title: viewLabel,
      view: currentView,
      compositeImage
    }]
  }


  // إرسال النموذج
  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    const dressJobs = takeDressJobs()

    if (isSubmittingRef.current) return

    if (!requireBasicInformation()) return

    // التحويل إلى نص أولًا: عدّ كلمات الملخص يحتاج النص كاملًا.
    if (!requireTranscriptionDone()) return
    if (!requireDesignSummary()) return

    isSubmittingRef.current = true
    setIsSubmitting(true)
    setSaveError(null)

    try {
      console.log('📦 Submitting order...')

      // تحويل الملاحظات الصوتية إلى مصفوفة من strings (للتوافق مع voice_notes القديم)
      const voiceNotesData = formData.voiceNotes.map(vn => vn.data)

      // حفظ البيانات الكاملة للملاحظات الصوتية (مع النصوص المحولة) في voice_transcriptions
      const voiceTranscriptions = formData.voiceNotes.map(vn => ({
        id: vn.id,
        data: vn.data,
        timestamp: vn.timestamp,
        duration: vn.duration,
        transcription: vn.transcription,
        translatedText: vn.translatedText,
        translationLanguage: vn.translationLanguage
      }))

      // تحويل السعر والدفعة المستلمة إلى أرقام
      const price = finalPrice
      const paidAmount = Number(formData.paidAmount) || 0

      // استخدام الصورة المحفوظة في localStorage (base64) أو تحويل ملف الصورة
      let customDesignImageBase64: string | undefined = undefined

      // إذا كانت الصورة محفوظة كـ base64 في formData
      if (formData.customDesignImage) {
        customDesignImageBase64 = formData.customDesignImage
        const imageSizeKB = Math.round(customDesignImageBase64.length / 1024)
        console.log(`📸 Using saved custom design image: ${imageSizeKB}KB`)

        // التحقق من الحجم (الحد الأقصى 10MB)
        if (imageSizeKB > 10 * 1024) {
          toast.error(`حجم الصورة كبير جداً (${Math.round(imageSizeKB / 1024)}MB). الحد الأقصى هو 10MB`)
          return
        }
      } else if (customDesignImageFile) {
        // ضغط ملف الصورة ثم تحويله إلى base64
        try {
          const compressedBlob = await compressFileForStorage(customDesignImageFile, 1920)
          const reader = new FileReader()
          customDesignImageBase64 = await new Promise<string>((resolve, reject) => {
            reader.onload = () => resolve(reader.result as string)
            reader.onerror = (e) => reject(new Error(`Failed to read image: ${e}`))
            reader.readAsDataURL(compressedBlob)
          })
          const imageSizeKB = Math.round(customDesignImageBase64.length / 1024)
          console.log(`📸 Custom design image compressed and converted to base64: ${imageSizeKB}KB`)

          // التحقق من الحجم (الحد الأقصى 10MB)
          if (imageSizeKB > 10 * 1024) {
            toast.error(`حجم الصورة كبير جداً (${Math.round(imageSizeKB / 1024)}MB). الحد الأقصى هو 10MB`)
            return
          }
        } catch (imageError) {
          console.error('❌ Error converting image to base64:', imageError)
          toast.error('خطأ في تحويل الصورة')
          return
        }
      }

      // ملاحظة: payment_status و remaining_amount سيتم حسابهما تلقائياً بواسطة trigger في قاعدة البيانات

      // الاحتفاظ بـ base64 الأصلي لكل تعليق (لكل واجهة) قبل تحويله إلى 'custom'
      // ضروري لتوليد compositeImageHi بالصورة الصحيحة لكل عرض (أمام/خلف)
      // وإلا فإن النسخة الهندية تستخدم صورة العرض الحالي فقط لكلا الواجهتين أو تعود للصورة الافتراضية
      const commentImageMap = new Map<string, string>()
      formData.savedDesignComments.forEach(comment => {
        if (comment.image && comment.image.startsWith('data:')) {
          commentImageMap.set(comment.id, comment.image)
        }
      })

      // تجميع جميع التعليقات المحفوظة
      let allSavedComments = formData.savedDesignComments.map(comment => ({ ...comment }))

      // حفظ التعليق الحالي في slot العرض الحالي
      if (formData.imageAnnotations.length > 0 || formData.imageDrawings.length > 0) {
        let compositeImage: string | null = null
        if (annotationRef.current) {
          compositeImage = await annotationRef.current.generateCompositeImage()
        }
        const currentView = annotationRef.current?.getCurrentView() || 'front'
        allSavedComments = upsertSlotComment(allSavedComments, currentView, formData.imageAnnotations, formData.imageDrawings, customDesignImageBase64, compositeImage)

        // ربط صورة العرض الحالي (base64) بالـ slot الذي تم upsert-ه لاستخدامها في توليد النسخة الهندية
        if (customDesignImageBase64) {
          const upsertedSlot = allSavedComments.find(c => {
            const v = (c as any).view ?? (c.title?.trim().startsWith('أمام') ? 'front' : c.title?.trim().startsWith('خلف') ? 'back' : null)
            return v === currentView
          })
          if (upsertedSlot) commentImageMap.set(upsertedSlot.id, customDesignImageBase64)
        }
      }

      // توليد صورة مصغرة من تعليق الأمام لعرضها في بطاقة العامل
      let designThumbnail: string | undefined
      if (allSavedComments.length > 0) {
        const frontComment = allSavedComments.find(
          (c: any) => c.view === 'front' || c.title?.startsWith('أمام')
        ) || allSavedComments[0]
        if (frontComment?.compositeImage) {
          try {
            designThumbnail = await new Promise<string>((resolve) => {
              const img = new window.Image()
              img.onload = () => {
                const TARGET_HEIGHT = 320
                const ratio = TARGET_HEIGHT / img.height
                const canvas = document.createElement('canvas')
                canvas.width = Math.round(img.width * ratio)
                canvas.height = TARGET_HEIGHT
                const ctx = canvas.getContext('2d')
                if (ctx) { ctx.drawImage(img, 0, 0, canvas.width, canvas.height); resolve(canvas.toDataURL('image/jpeg', 0.55)) }
                else resolve(frontComment.compositeImage as string)
              }
              img.onerror = () => resolve(frontComment.compositeImage as string)
              img.src = frontComment.compositeImage as string
            })
          } catch { /* تجاهل */ }
        }
      }

      // ترجمة تعليقات التصميم إلى الهندية تلقائياً وتوليد compositeImageHi
      const hasAnyTranscription = allSavedComments.some(
        (c: any) => c.annotations?.some((a: any) => a.transcription)
      )
      if (hasAnyTranscription) {
        try {
          const commentPromises = allSavedComments.map(async (comment: any) => {
            // ترجمة كل annotation يحتوي على نص
            const annotationPromises = (comment.annotations || []).map(async (ann: any) => {
              if (!ann.transcription) return ann
              try {
                const resp = await fetch('/api/translate-text', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', ...await getAuthHeader() },
                  body: JSON.stringify({ text: ann.transcription, targetLanguage: 'hi' })
                })
                if (resp.ok) {
                  const data = await resp.json()
                  return { ...ann, hindiText: data.translatedText }
                }
              } catch { /* تجاهل */ }
              return ann
            })
            const translatedAnnotations = await Promise.all(annotationPromises)
            const commentWithHindi = { ...comment, annotations: translatedAnnotations }

            // توليد compositeImageHi إذا كانت هناك ترجمة هندية
            const hasHindi = translatedAnnotations.some((a: any) => a.hindiText)
            if (hasHindi && comment.compositeImage) {
              try {
                // تحديد العرض (أمام/خلف) للحصول على الصورة الصحيحة
                const commentView: 'front' | 'back' =
                  (comment as any).view ??
                  (comment.title?.trim().startsWith('أمام') ? 'front' :
                   comment.title?.trim().startsWith('خلف') ? 'back' : 'front')
                const defaultImage = commentView === 'back' ? '/back2.png' : '/front2.png'

                // الأولوية: 1) صورة base64 الفعلية المحفوظة لهذا التعليق
                //          2) الصورة الافتراضية المطابقة للعرض (front2.png أو back2.png)
                // لا نستخدم customDesignImageBase64 كاحتياطي لأنه صورة عرض واحد فقط وقد لا تطابق هذا التعليق
                const baseImgSrc = commentImageMap.get(comment.id) || defaultImage

                const compositeImageHi = await generateAnnotationCompositeImage(
                  translatedAnnotations,
                  comment.drawings || [],
                  baseImgSrc,
                  (ann: any) => ann.hindiText || undefined
                )
                return { ...commentWithHindi, compositeImageHi }
              } catch { /* تجاهل */ }
            }
            return commentWithHindi
          })
          allSavedComments = await Promise.all(commentPromises)
        } catch { /* تجاهل أخطاء الترجمة الكاملة */ }
      }

      // إنشاء الطلب باستخدام Supabase
      // رقم الطلب سيتم توليده تلقائياً من قاعدة البيانات
      const result = await createOrder({
        client_name: formData.clientName,
        client_phone: formData.clientPhone,
        description: formData.description,
        fabric: formData.fabric || undefined,
        measurements: {}, // المقاسات فارغة - سيتم إضافتها لاحقاً من صفحة الطلبات
        design_thumbnail: designThumbnail || undefined, // عمود مستقل (migration 32)
        // عمود مستقل (migration 36)
        design_links: formData.designLinks.trim() || undefined,
        price: price,
        payment_method: (formData.paymentMethod || 'cash'),
        order_received_date: formData.orderReceivedDate,
        worker_id: formData.assignedWorker && formData.assignedWorker !== '' ? formData.assignedWorker : undefined,
        cutter_id: formData.assignedCutter || undefined,
        due_date: shiftDate(formData.dueDate, -DUE_DATE_BACKDATE_DAYS),
        customer_due_date: formData.dueDate,  // migration 49: التاريخ الحقيقي للزبون
        has_second_proof: formData.hasSecondProof === 'yes',
        has_shak_work: formData.hasShakWork === 'yes',
        proof_delivery_date: formData.proofDeliveryDate && formData.proofDeliveryDate !== '' ? formData.proofDeliveryDate : undefined,
        // البروفا الثانية: يُحفظ الموعد المُعدّل يدوياً فقط؛ غيابه يعني الحساب التلقائي (due_date - 1)
        // الطلبات الجديدة: نُخزّن موعد البروفا الثانية صراحةً (يدوي أو محسوب مع تفادي الجمعة)
        // حتى لا يتأثر العرض المحسوب للطلبات القديمة (التي تبقى second_proof_date = NULL)
        second_proof_date: formData.hasSecondProof === 'yes' ? (formData.secondProofDate || computeSecondProofDateFromCustomer(formData.dueDate)) : undefined,
        notes: formData.notes || undefined,
        voice_notes: voiceNotesData.length > 0 ? voiceNotesData : undefined,
        voice_transcriptions: voiceTranscriptions.length > 0 ? voiceTranscriptions : undefined,
        images: formData.images.length > 0 ? formData.images : undefined,
        // استخدام البنية الجديدة للتعليقات المتعددة
        saved_design_comments: allSavedComments.length > 0 ? allSavedComments : undefined,
        design_summary_notes: formData.designSummaryNotes.length > 0 ? formData.designSummaryNotes : undefined,
        ai_generated_images: formData.aiGeneratedImages.length > 0 ? formData.aiGeneratedImages : undefined,
        final_design_comments: await finalDesignForSubmit(),
        // للتوافق مع الكود القديم - سنحتفظ بهذه الحقول أيضاً
        image_annotations: formData.imageAnnotations.length > 0 ? formData.imageAnnotations : undefined,
        image_drawings: formData.imageDrawings.length > 0 ? formData.imageDrawings : undefined,
        custom_design_image: customDesignImageBase64,
        status: 'pending',
        paid_amount: paidAmount,
        taken_by: takenByRef.current || undefined
        // payment_status سيتم حسابه تلقائياً بواسطة trigger
      })

      if (!result.success) {
        setSaveError(result.error || t('order_add_error') || 'حدث خطأ أثناء إضافة الطلب')
        return
      }
      // صورة الفستان التي ما زالت تُولَّد على الكمبيوتر تُضاف إلى هذا الطلب حين تنتهي.
      if (result.data?.id) linkDressJobs(dressJobs, result.data.id)

      console.log('✅ Order created successfully:', result.data?.id)

      if (result.data) {
        await printNewOrderPreliminaryReceipt(result.data)
      }

      // مسح البيانات المحفوظة من localStorage بعد النجاح
      clearSavedData()
      localStorage.removeItem(DESIGN_COMMENTS_STORAGE_KEY)
      localStorage.removeItem(DESIGN_SUMMARY_STORAGE_KEY)
      localStorage.removeItem(DESIGN_ACTIVE_VIEW_STORAGE_KEY)

      // إظهار رسالة النجاح
      setSaveSuccess(true)
      setTimeout(() => setSaveSuccess(false), 1200)

      // التوجيه بعد 2 ثانية
      setTimeout(() => {
        router.push('/dashboard/orders')
      }, 2000)

    } catch (error) {
      console.error('❌ Error adding order:', error)
      setSaveError(t('order_add_error') || 'حدث خطأ أثناء إضافة الطلب')
    } finally {
      isSubmittingRef.current = false
      setIsSubmitting(false)
    }
  }

  // حفظ الطلب وإرسال رسالة واتساب
  const handleSubmitAndSendWhatsApp = async (e: React.FormEvent) => {
    e.preventDefault()
    const dressJobs = takeDressJobs()

    if (isSubmittingRef.current) return

    if (!requireBasicInformation()) return

    // التحويل إلى نص أولًا: عدّ كلمات الملخص يحتاج النص كاملًا.
    if (!requireTranscriptionDone()) return
    if (!requireDesignSummary()) return

    isSubmittingRef.current = true
    setIsSubmitting(true)
    setSaveError(null)

    try {
      console.log('📦 Submitting order and sending WhatsApp...')

      // تحويل الملاحظات الصوتية إلى مصفوفة من strings (للتوافق مع voice_notes القديم)
      const voiceNotesData = formData.voiceNotes.map(vn => vn.data)

      // حفظ البيانات الكاملة للملاحظات الصوتية (مع النصوص المحولة) في voice_transcriptions
      const voiceTranscriptions = formData.voiceNotes.map(vn => ({
        id: vn.id,
        data: vn.data,
        timestamp: vn.timestamp,
        duration: vn.duration,
        transcription: vn.transcription,
        translatedText: vn.translatedText,
        translationLanguage: vn.translationLanguage
      }))

      // تحويل السعر والدفعة المستلمة إلى أرقام
      const price = finalPrice
      const paidAmount = Number(formData.paidAmount) || 0

      // استخدام الصورة المحفوظة في localStorage (base64) أو تحويل ملف الصورة
      let customDesignImageBase64: string | undefined = undefined

      // إذا كانت الصورة محفوظة كـ base64 في formData
      if (formData.customDesignImage) {
        customDesignImageBase64 = formData.customDesignImage
        const imageSizeKB = Math.round(customDesignImageBase64.length / 1024)
        console.log(`📸 Using saved custom design image: ${imageSizeKB}KB`)

        // التحقق من الحجم (الحد الأقصى 10MB)
        if (imageSizeKB > 10 * 1024) {
          toast.error(`حجم الصورة كبير جداً (${Math.round(imageSizeKB / 1024)}MB). الحد الأقصى هو 10MB`)
          return
        }
      } else if (customDesignImageFile) {
        // ضغط ملف الصورة ثم تحويله إلى base64
        try {
          const compressedBlob = await compressFileForStorage(customDesignImageFile, 1920)
          const reader = new FileReader()
          customDesignImageBase64 = await new Promise<string>((resolve, reject) => {
            reader.onload = () => resolve(reader.result as string)
            reader.onerror = (e) => reject(new Error(`Failed to read image: ${e}`))
            reader.readAsDataURL(compressedBlob)
          })
          const imageSizeKB = Math.round(customDesignImageBase64.length / 1024)
          console.log(`📸 Custom design image compressed and converted to base64: ${imageSizeKB}KB`)

          // التحقق من الحجم (الحد الأقصى 10MB)
          if (imageSizeKB > 10 * 1024) {
            toast.error(`حجم الصورة كبير جداً (${Math.round(imageSizeKB / 1024)}MB). الحد الأقصى هو 10MB`)
            return
          }
        } catch (imageError) {
          console.error('❌ Error converting image to base64:', imageError)
          toast.error('خطأ في تحويل الصورة')
          return
        }
      }

      // تجميع جميع التعليقات المحفوظة
      let allSavedComments = formData.savedDesignComments.map(comment => ({ ...comment }))

      // حفظ التعليق الحالي في slot العرض الحالي
      if (formData.imageAnnotations.length > 0 || formData.imageDrawings.length > 0) {
        let compositeImage: string | null = null
        if (annotationRef.current) {
          compositeImage = await annotationRef.current.generateCompositeImage()
        }
        const currentView = annotationRef.current?.getCurrentView() || 'front'
        allSavedComments = upsertSlotComment(allSavedComments, currentView, formData.imageAnnotations, formData.imageDrawings, customDesignImageBase64, compositeImage)
      }

      // إنشاء الطلب باستخدام Supabase
      const result = await createOrder({
        client_name: formData.clientName,
        client_phone: formData.clientPhone,
        description: formData.description,
        fabric: formData.fabric || undefined,
        measurements: {},
        // عمود مستقل (migration 36)
        design_links: formData.designLinks.trim() || undefined,
        price: price,
        payment_method: (formData.paymentMethod || 'cash'),
        order_received_date: formData.orderReceivedDate,
        worker_id: formData.assignedWorker && formData.assignedWorker !== '' ? formData.assignedWorker : undefined,
        cutter_id: formData.assignedCutter || undefined,
        due_date: shiftDate(formData.dueDate, -DUE_DATE_BACKDATE_DAYS),
        customer_due_date: formData.dueDate,  // migration 49: التاريخ الحقيقي للزبون
        has_second_proof: formData.hasSecondProof === 'yes',
        has_shak_work: formData.hasShakWork === 'yes',
        proof_delivery_date: formData.proofDeliveryDate && formData.proofDeliveryDate !== '' ? formData.proofDeliveryDate : undefined,
        // البروفا الثانية: يُحفظ الموعد المُعدّل يدوياً فقط؛ غيابه يعني الحساب التلقائي (due_date - 1)
        // الطلبات الجديدة: نُخزّن موعد البروفا الثانية صراحةً (يدوي أو محسوب مع تفادي الجمعة)
        // حتى لا يتأثر العرض المحسوب للطلبات القديمة (التي تبقى second_proof_date = NULL)
        second_proof_date: formData.hasSecondProof === 'yes' ? (formData.secondProofDate || computeSecondProofDateFromCustomer(formData.dueDate)) : undefined,
        notes: formData.notes || undefined,
        voice_notes: voiceNotesData.length > 0 ? voiceNotesData : undefined,
        voice_transcriptions: voiceTranscriptions.length > 0 ? voiceTranscriptions : undefined,
        images: formData.images.length > 0 ? formData.images : undefined,
        saved_design_comments: allSavedComments.length > 0 ? allSavedComments : undefined,
        design_summary_notes: formData.designSummaryNotes.length > 0 ? formData.designSummaryNotes : undefined,
        ai_generated_images: formData.aiGeneratedImages.length > 0 ? formData.aiGeneratedImages : undefined,
        final_design_comments: await finalDesignForSubmit(),
        image_annotations: formData.imageAnnotations.length > 0 ? formData.imageAnnotations : undefined,
        image_drawings: formData.imageDrawings.length > 0 ? formData.imageDrawings : undefined,
        custom_design_image: customDesignImageBase64,
        status: 'pending',
        paid_amount: paidAmount,
        taken_by: takenByRef.current || undefined
      })

      if (!result.success) {
        setSaveError(result.error || t('order_add_error') || 'حدث خطأ أثناء إضافة الطلب')
        return
      }
      // صورة الفستان التي ما زالت تُولَّد على الكمبيوتر تُضاف إلى هذا الطلب حين تنتهي.
      if (result.data?.id) linkDressJobs(dressJobs, result.data.id)

      console.log('✅ Order created successfully:', result.data?.id)

      if (result.data) {
        await printNewOrderPreliminaryReceipt(result.data)
      }

      // مسح البيانات المحفوظة من localStorage بعد النجاح
      clearSavedData()
      localStorage.removeItem(DESIGN_COMMENTS_STORAGE_KEY)
      localStorage.removeItem(DESIGN_SUMMARY_STORAGE_KEY)
      localStorage.removeItem(DESIGN_ACTIVE_VIEW_STORAGE_KEY)

      // إظهار رسالة النجاح
      setSaveSuccess(true)
      setTimeout(() => setSaveSuccess(false), 1200)

      // فتح واتساب مع الرسالة المجهزة
      try {
        openWhatsApp({
          clientName: formData.clientName,
          clientPhone: formData.clientPhone,
          orderNumber: result.data?.order_number || undefined,
          proofDeliveryDate: formData.proofDeliveryDate || undefined,
          dueDate: formData.dueDate,
          hasSecondProof: formData.hasSecondProof === 'yes',
          secondProofDate: formData.hasSecondProof === 'yes' ? (formData.secondProofDate || computeSecondProofDateFromCustomer(formData.dueDate)) : undefined,
          totalPrice: price,
          remainingAmount: Math.max(0, price - paidAmount)
        })

        toast.success('تم فتح واتساب لإرسال رسالة التأكيد للعميل', {
          icon: '📱',
          duration: 3000,
        })
      } catch (whatsappError) {
        console.error('❌ Error opening WhatsApp:', whatsappError)
        toast.error('حدث خطأ أثناء فتح واتساب', {
          icon: '⚠️',
        })
      }

      // التوجيه بعد 3 ثوانٍ
      setTimeout(() => {
        router.push('/dashboard/orders')
      }, 3000)

    } catch (error) {
      console.error('❌ Error adding order:', error)
      setSaveError(t('order_add_error') || 'حدث خطأ أثناء إضافة الطلب')
    } finally {
      isSubmittingRef.current = false
      setIsSubmitting(false)
    }
  }

  // حفظ الطلب كحجز مسبق
  const handleSubmitAsPreBooking = async (e?: React.MouseEvent) => {
    e?.preventDefault()
    const dressJobs = takeDressJobs()
    if (!requireTranscriptionDone()) return

    if (isSubmittingRef.current) return

    if (!requireBasicInformation()) return

    isSubmittingRef.current = true
    setIsSubmitting(true)
    setSaveError(null)

    try {
      const voiceNotesData = formData.voiceNotes.map(vn => vn.data)
      const voiceTranscriptions = formData.voiceNotes.map(vn => ({
        id: vn.id, data: vn.data, timestamp: vn.timestamp, duration: vn.duration,
        transcription: vn.transcription, translatedText: vn.translatedText, translationLanguage: vn.translationLanguage
      }))

      const price = finalPrice
      const paidAmount = Number(formData.paidAmount) || 0

      let customDesignImageBase64: string | undefined = undefined
      if (formData.customDesignImage) {
        customDesignImageBase64 = formData.customDesignImage
        if (Math.round(customDesignImageBase64.length / 1024) > 10 * 1024) {
          toast.error('حجم الصورة كبير جداً. الحد الأقصى هو 10MB')
          return
        }
      } else if (customDesignImageFile) {
        try {
          const compressedBlob = await compressFileForStorage(customDesignImageFile, 1920)
          const reader = new FileReader()
          customDesignImageBase64 = await new Promise<string>((resolve, reject) => {
            reader.onload = () => resolve(reader.result as string)
            reader.onerror = (e) => reject(new Error(`Failed to read image: ${e}`))
            reader.readAsDataURL(compressedBlob)
          })
          if (Math.round(customDesignImageBase64.length / 1024) > 10 * 1024) {
            toast.error('حجم الصورة كبير جداً. الحد الأقصى هو 10MB')
            return
          }
        } catch {
          toast.error('خطأ في تحويل الصورة')
          return
        }
      }

      let allSavedComments = formData.savedDesignComments.map(comment => ({ ...comment }))

      if (formData.imageAnnotations.length > 0 || formData.imageDrawings.length > 0) {
        let compositeImage: string | null = null
        if (annotationRef.current) {
          compositeImage = await annotationRef.current.generateCompositeImage()
        }
        const currentView = annotationRef.current?.getCurrentView() || 'front'
        allSavedComments = upsertSlotComment(allSavedComments, currentView, formData.imageAnnotations, formData.imageDrawings, customDesignImageBase64, compositeImage)
      }

      const result = await createOrder({
        client_name: formData.clientName, client_phone: formData.clientPhone, description: formData.description,
        fabric: formData.fabric || undefined,
        is_pre_booking: true,
        measurements: {},
        // عمود مستقل (migration 36)
        design_links: formData.designLinks.trim() || undefined,
        price: price, payment_method: (formData.paymentMethod || 'cash'),
        order_received_date: formData.orderReceivedDate,
        worker_id: formData.assignedWorker && formData.assignedWorker !== '' ? formData.assignedWorker : undefined,
        cutter_id: formData.assignedCutter || undefined,
        due_date: shiftDate(formData.dueDate, -DUE_DATE_BACKDATE_DAYS),
        customer_due_date: formData.dueDate,  // migration 49: التاريخ الحقيقي للزبون
        has_second_proof: formData.hasSecondProof === 'yes',
        has_shak_work: formData.hasShakWork === 'yes',
        proof_delivery_date: formData.proofDeliveryDate && formData.proofDeliveryDate !== '' ? formData.proofDeliveryDate : undefined,
        // البروفا الثانية: يُحفظ الموعد المُعدّل يدوياً فقط؛ غيابه يعني الحساب التلقائي (due_date - 1)
        // الطلبات الجديدة: نُخزّن موعد البروفا الثانية صراحةً (يدوي أو محسوب مع تفادي الجمعة)
        // حتى لا يتأثر العرض المحسوب للطلبات القديمة (التي تبقى second_proof_date = NULL)
        second_proof_date: formData.hasSecondProof === 'yes' ? (formData.secondProofDate || computeSecondProofDateFromCustomer(formData.dueDate)) : undefined,
        notes: formData.notes || undefined,
        voice_notes: voiceNotesData.length > 0 ? voiceNotesData : undefined,
        voice_transcriptions: voiceTranscriptions.length > 0 ? voiceTranscriptions : undefined,
        images: formData.images.length > 0 ? formData.images : undefined,
        saved_design_comments: allSavedComments.length > 0 ? allSavedComments : undefined,
        design_summary_notes: formData.designSummaryNotes.length > 0 ? formData.designSummaryNotes : undefined,
        ai_generated_images: formData.aiGeneratedImages.length > 0 ? formData.aiGeneratedImages : undefined,
        final_design_comments: await finalDesignForSubmit(),
        image_annotations: formData.imageAnnotations.length > 0 ? formData.imageAnnotations : undefined,
        image_drawings: formData.imageDrawings.length > 0 ? formData.imageDrawings : undefined,
        custom_design_image: customDesignImageBase64, status: 'pending', paid_amount: paidAmount,
        taken_by: takenByRef.current || undefined
      })

      if (!result.success) {
        setSaveError(result.error || t('order_add_error') || 'حدث خطأ أثناء إضافة الطلب')
        return
      }
      // صورة الفستان التي ما زالت تُولَّد على الكمبيوتر تُضاف إلى هذا الطلب حين تنتهي.
      if (result.data?.id) linkDressJobs(dressJobs, result.data.id)

      if (result.data) {
        await printNewOrderPreliminaryReceipt(result.data)
      }

      clearSavedData()
      localStorage.removeItem(DESIGN_COMMENTS_STORAGE_KEY)
      localStorage.removeItem(DESIGN_SUMMARY_STORAGE_KEY)
      localStorage.removeItem(DESIGN_ACTIVE_VIEW_STORAGE_KEY)

      setSaveSuccess(true)
      toast.success('تم حفظ الطلب كحجز مسبق', { icon: '📅', duration: 3000 })
      setTimeout(() => {
        setSaveSuccess(false)
        router.push('/dashboard/orders')
      }, 1500)

    } catch (error) {
      console.error('❌ Error adding order:', error)
      setSaveError(t('order_add_error') || 'حدث خطأ أثناء إضافة الطلب')
    } finally {
      isSubmittingRef.current = false
      setIsSubmitting(false)
    }
  }

  // حفظ الطلب وفتح صفحة الطباعة
  const handleSubmitAndPrint = async (e: React.MouseEvent) => {
    e.preventDefault()
    const dressJobs = takeDressJobs()

    if (isSubmittingRef.current) return

    if (!requireBasicInformation()) return

    // التحويل إلى نص أولًا: عدّ كلمات الملخص يحتاج النص كاملًا.
    if (!requireTranscriptionDone()) return
    if (!requireDesignSummary()) return

    isSubmittingRef.current = true
    setIsSubmitting(true)
    setSaveError(null)

    try {
      console.log('📦 Submitting order and opening print...')

      const voiceNotesData = formData.voiceNotes.map(vn => vn.data)
      const voiceTranscriptions = formData.voiceNotes.map(vn => ({
        id: vn.id, data: vn.data, timestamp: vn.timestamp, duration: vn.duration,
        transcription: vn.transcription, translatedText: vn.translatedText, translationLanguage: vn.translationLanguage
      }))

      const price = finalPrice
      const paidAmount = Number(formData.paidAmount) || 0

      let customDesignImageBase64: string | undefined = undefined
      if (formData.customDesignImage) {
        customDesignImageBase64 = formData.customDesignImage
        if (Math.round(customDesignImageBase64.length / 1024) > 10 * 1024) {
          toast.error('حجم الصورة كبير جداً. الحد الأقصى هو 10MB')
          return
        }
      } else if (customDesignImageFile) {
        try {
          const compressedBlob = await compressFileForStorage(customDesignImageFile, 1920)
          const reader = new FileReader()
          customDesignImageBase64 = await new Promise<string>((resolve, reject) => {
            reader.onload = () => resolve(reader.result as string)
            reader.onerror = (e) => reject(new Error(`Failed to read image: ${e}`))
            reader.readAsDataURL(compressedBlob)
          })
          if (Math.round(customDesignImageBase64.length / 1024) > 10 * 1024) {
            toast.error('حجم الصورة كبير جداً. الحد الأقصى هو 10MB')
            return
          }
        } catch {
          toast.error('خطأ في تحويل الصورة')
          return
        }
      }

      let allSavedComments = formData.savedDesignComments.map(comment => ({ ...comment }))

      if (formData.imageAnnotations.length > 0 || formData.imageDrawings.length > 0) {
        let compositeImage: string | null = null
        if (annotationRef.current) {
          compositeImage = await annotationRef.current.generateCompositeImage()
        }
        const currentView = annotationRef.current?.getCurrentView() || 'front'
        allSavedComments = upsertSlotComment(allSavedComments, currentView, formData.imageAnnotations, formData.imageDrawings, customDesignImageBase64, compositeImage)
      }

      const result = await createOrder({
        client_name: formData.clientName, client_phone: formData.clientPhone, description: formData.description,
        fabric: formData.fabric || undefined,
        measurements: {},
        // عمود مستقل (migration 36)
        design_links: formData.designLinks.trim() || undefined,
        price: price, payment_method: (formData.paymentMethod || 'cash'),
        order_received_date: formData.orderReceivedDate,
        worker_id: formData.assignedWorker && formData.assignedWorker !== '' ? formData.assignedWorker : undefined,
        cutter_id: formData.assignedCutter || undefined,
        due_date: shiftDate(formData.dueDate, -DUE_DATE_BACKDATE_DAYS),
        customer_due_date: formData.dueDate,  // migration 49: التاريخ الحقيقي للزبون
        has_second_proof: formData.hasSecondProof === 'yes',
        has_shak_work: formData.hasShakWork === 'yes',
        proof_delivery_date: formData.proofDeliveryDate && formData.proofDeliveryDate !== '' ? formData.proofDeliveryDate : undefined,
        // البروفا الثانية: يُحفظ الموعد المُعدّل يدوياً فقط؛ غيابه يعني الحساب التلقائي (due_date - 1)
        // الطلبات الجديدة: نُخزّن موعد البروفا الثانية صراحةً (يدوي أو محسوب مع تفادي الجمعة)
        // حتى لا يتأثر العرض المحسوب للطلبات القديمة (التي تبقى second_proof_date = NULL)
        second_proof_date: formData.hasSecondProof === 'yes' ? (formData.secondProofDate || computeSecondProofDateFromCustomer(formData.dueDate)) : undefined,
        notes: formData.notes || undefined,
        voice_notes: voiceNotesData.length > 0 ? voiceNotesData : undefined,
        voice_transcriptions: voiceTranscriptions.length > 0 ? voiceTranscriptions : undefined,
        images: formData.images.length > 0 ? formData.images : undefined,
        saved_design_comments: allSavedComments.length > 0 ? allSavedComments : undefined,
        design_summary_notes: formData.designSummaryNotes.length > 0 ? formData.designSummaryNotes : undefined,
        ai_generated_images: formData.aiGeneratedImages.length > 0 ? formData.aiGeneratedImages : undefined,
        final_design_comments: await finalDesignForSubmit(),
        image_annotations: formData.imageAnnotations.length > 0 ? formData.imageAnnotations : undefined,
        image_drawings: formData.imageDrawings.length > 0 ? formData.imageDrawings : undefined,
        custom_design_image: customDesignImageBase64, status: 'pending', paid_amount: paidAmount,
        taken_by: takenByRef.current || undefined
      })

      if (!result.success) {
        setSaveError(result.error || t('order_add_error') || 'حدث خطأ أثناء إضافة الطلب')
        return
      }
      // صورة الفستان التي ما زالت تُولَّد على الكمبيوتر تُضاف إلى هذا الطلب حين تنتهي.
      if (result.data?.id) linkDressJobs(dressJobs, result.data.id)

      if (result.data) {
        await printNewOrderPreliminaryReceipt(result.data)
      }

      clearSavedData()
      localStorage.removeItem(DESIGN_COMMENTS_STORAGE_KEY)
      localStorage.removeItem(DESIGN_SUMMARY_STORAGE_KEY)
      localStorage.removeItem(DESIGN_ACTIVE_VIEW_STORAGE_KEY)

      setSaveSuccess(true)
      setTimeout(() => setSaveSuccess(false), 1200)

      // فتح modal الطباعة مع بيانات الطلب المحفوظ
      if (result.data) {
        setSavedOrderForPrint(result.data)
        setShowPrintModal(true)
      }

    } catch (error) {
      console.error('❌ Error adding order:', error)
      setSaveError(t('order_add_error') || 'حدث خطأ أثناء إضافة الطلب')
    } finally {
      isSubmittingRef.current = false
      setIsSubmitting(false)
    }
  }

  // زرّا الحفظ يتحققان من النموذج أولاً، ثم يفتحان نافذة «مين أخذ الطلب؟»،
  // والحفظ الفعلي يبدأ فقط بعد اختيار الاسم.
  const requestSaveOrder = (e: React.FormEvent) => {
    e.preventDefault()
    if (isSubmittingRef.current) return
    if (!requireBasicInformation()) return
    // التحويل إلى نص أولًا: عدّ كلمات الملخص يحتاج النص كاملًا.
    if (!requireTranscriptionDone()) return
    if (!requireDesignSummary()) return
    setTakenByAction('submit')
  }

  const requestSavePreBooking = (e: React.MouseEvent) => {
    e.preventDefault()
    if (!requireTranscriptionDone()) return
    if (isSubmittingRef.current) return
    if (!requireBasicInformation()) return
    setTakenByAction('preBooking')
  }

  const handleTakenByConfirm = (name: string) => {
    const action = takenByAction
    setTakenByAction(null)
    takenByRef.current = name
    if (action === 'preBooking') void handleSubmitAsPreBooking()
    else if (action === 'submit') void handleSubmit()
  }

  const handleTakenByCancel = useCallback(() => setTakenByAction(null), [])

  return (
    <div className="min-h-screen bg-gradient-to-br from-rose-50 via-pink-50 to-purple-50 pt-20">
      <div className="container mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* التنقل */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6 }}
          className="mb-8"
        >
          <button
            type="button"
            onClick={() => handleExitAttempt('/dashboard')}
            className="inline-flex items-center space-x-2 space-x-reverse text-pink-600 hover:text-pink-700 transition-colors duration-300"
          >
            <ArrowRight className="w-4 h-4" />
            <span>{t('back_to_dashboard')}</span>
          </button>
        </motion.div>

        {/* رسالة الخطأ - تصميم مطابق لصفحة الأقمشة */}
        {saveError && (
          <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 w-full max-w-lg px-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.3 }}
              className="bg-white rounded-2xl p-8 shadow-2xl text-center"
            >
              <div className="w-20 h-20 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <svg className="w-12 h-12 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </div>
              <h3 className="text-xl font-bold text-gray-800 mb-2">{saveError}</h3>
              <button
                onClick={handleCloseSaveError}
                className="mt-4 px-6 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg font-medium transition-colors"
              >
                حسناً
              </button>
            </motion.div>
          </div>
        )}
        {saveError && (
          <div className="fixed inset-0 bg-black/30 backdrop-blur-sm z-40" onClick={handleCloseSaveError} />
        )}

        {/* مودال رسالة النجاح - تصميم مطابق لصفحة الأقمشة */}
        {saveSuccess && (
          <div className="fixed inset-0 bg-black/30 backdrop-blur-sm flex items-center justify-center z-50 p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.3 }}
              className="bg-white rounded-2xl p-8 max-w-md w-full shadow-2xl text-center"
            >
              <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <svg className="w-12 h-12 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                </svg>
              </div>
              <h3 className="text-2xl font-bold text-gray-800 mb-2">تم إتمام الإجراء بنجاح</h3>
            </motion.div>
          </div>
        )}

        {/* النموذج */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.2 }}
          className="max-w-4xl mx-auto"
        >
          <form onSubmit={requestSaveOrder} className="space-y-8" noValidate>
            {/* التعليقات الصوتية على صورة الفستان */}
            <div className="bg-white/80 backdrop-blur-sm rounded-2xl p-6 sm:p-8 border border-pink-100">
              <h3 className="text-lg sm:text-xl font-bold text-gray-800 mb-4 sm:mb-6 flex items-center space-x-2 space-x-reverse">
                <Ruler className="w-5 h-5 text-pink-600" />
                <span>تعليقات على التصميم</span>
              </h3>

              {/* التبديل بين الرسمة الأصلية والتصميم النهائي (نصفا صورة الفستان المولّدة) */}
              <DesignModeToggle
                mode={showFinalDesign ? 'final' : 'sketch'}
                onChange={handleDesignModeChange}
                finalAvailable={hasFinalDesign(formData.finalDesignComments)}
                disabled={isSubmitting}
              />

              <div className="relative">
              <DesignLayer active={!showFinalDesign}>
              <InteractiveImageAnnotation
                ref={annotationRef}
                imageSrc="/front2.png"
                annotations={formData.imageAnnotations}
                onAnnotationsChange={handleImageAnnotationsChange}
                drawings={formData.imageDrawings}
                onDrawingsChange={handleImageDrawingsChange}
                customImage={customDesignImageFile}
                onImageChange={handleDesignImageChange}
                disabled={isSubmitting}
                savedComments={formData.savedDesignComments}
                onSavedCommentsChange={handleSavedCommentsChange}
                showSaveButton={true}
                currentImageBase64={formData.customDesignImage}
                initialView={restoredActiveView}
                onViewChange={handleViewChange}
                designSummaryNotes={formData.designSummaryNotes}
                onDesignSummaryNotesChange={handleDesignSummaryNotesChange}
                highlightSummaryButton={highlightSummary}
              />

              {/* زر حفظ التصاميم على الجهاز */}
              {(formData.savedDesignComments.some(c => c.compositeImage) || formData.imageAnnotations.length > 0 || formData.imageDrawings.length > 0) && (
                <button
                  type="button"
                  onClick={handleDownloadDesigns}
                  className="mt-4 w-full flex items-center justify-center gap-2 px-4 py-3 bg-gradient-to-r from-blue-500 to-blue-600 text-white rounded-xl hover:from-blue-600 hover:to-blue-700 transition-all duration-200 shadow-md hover:shadow-lg"
                >
                  <Download className="w-5 h-5" />
                  <span className="font-medium">حفظ التصاميم</span>
                </button>
              )}
              </DesignLayer>

              {hasFinalDesign(formData.finalDesignComments) && (
                <DesignLayer active={showFinalDesign}>
                  <FinalDesignEditor
                    key={finalDesignVersion}
                    ref={finalEditorRef}
                    comments={formData.finalDesignComments}
                    onCommentsChange={comments => setFormData(prev => ({ ...prev, finalDesignComments: comments }))}
                    disabled={isSubmitting}
                  />
                </DesignLayer>
              )}
              </div>
            </div>

            {/* ملخص التصميم الصوتي */}
            {formData.designSummaryNotes.length > 0 && (
              <DesignSummarySection
                notes={formData.designSummaryNotes}
                onBusyChange={busy => { summaryBusyRef.current = busy }}
                onNotesChange={handleDesignSummaryNotesChange}
                getDesignImages={getDesignImagesForSummary}
              />
            )}

            {/* صور التصميم */}
            <div className="bg-white/80 backdrop-blur-sm rounded-2xl p-8 border border-pink-100 relative z-20">
              <h3 className="text-xl font-bold text-gray-800 mb-6 flex items-center space-x-2 space-x-reverse">
                <ImageIcon className="w-5 h-5 text-pink-600" />
                <span>{t('design_images')}</span>
              </h3>

              <ImageUpload
                images={formData.images}
                onImagesChange={(images) => {
                  // رفع صور جديدة (لا حذف أو ترتيب) يطلق «التوليد التلقائي» إن كان مفعّلًا.
                  if (images.length > formData.images.length) setDesignUploadSignal(signal => signal + 1)
                  handleInputChange('images', images)
                }}
                maxImages={999}
                acceptVideo={true}
                alwaysShowDeleteOnMobileAndTablet={true}
              />

              {/* روابط التصميم */}
              <div className="mt-6 pt-6 border-t border-pink-100">
                <label className="block text-sm font-semibold text-gray-700 mb-2">
                  {t('design_links_label')}
                </label>
                <textarea
                  value={formData.designLinks}
                  onChange={(e) => handleInputChange('designLinks', e.target.value)}
                  placeholder={t('design_links_placeholder')}
                  rows={3}
                  disabled={isSubmitting}
                  className="w-full px-4 py-3 text-sm border border-gray-300 rounded-xl focus:ring-2 focus:ring-pink-400 focus:border-pink-400 transition-all resize-none disabled:opacity-50 disabled:cursor-not-allowed"
                  dir="ltr"
                />
              </div>

            </div>

            {/* صورة الفستان بالذكاء الاصطناعي — تُحفظ روابطها مع الطلب عند الإرسال */}
            <DressImageGenerator
              className="bg-white/80 backdrop-blur-sm rounded-2xl p-8 border border-pink-100"
              photos={formData.images}
              autoGenerateSignal={designUploadSignal}
              designChangedAt={designChangedAt}
              hasDrawing={hasDesignDrawing}
              basicInfoStarted={basicInfoStarted}
              designKey={designKey}
              onBridgeJob={handleDressJob}
              getDesignImages={getDesignImagesForSummary}
              summaryNotes={formData.designSummaryNotes}
              fabric={formData.fabric}
              images={formData.aiGeneratedImages}
              onImagesChange={images => setFormData(prev => ({ ...prev, aiGeneratedImages: images }))}
              onFinalDesign={handleFinalDesign}
              finalDesignComments={formData.finalDesignComments}
              onFinalDesignAfterRemoval={handleFinalDesign}
              disabled={isSubmitting}
            />

            {/* ملاحظات إضافية */}
            <div className="bg-white/80 backdrop-blur-sm rounded-2xl p-8 border border-pink-100">
              <h3 className="text-xl font-bold text-gray-800 mb-6 flex items-center space-x-2 space-x-reverse">
                <MessageSquare className="w-5 h-5 text-pink-600" />
                <span>ملاحظات إضافية</span>
              </h3>

              <UnifiedNotesInput
                notes={formData.notes}
                voiceNotes={formData.voiceNotes}
                onNotesChange={(notes) => handleInputChange('notes', notes)}
                onVoiceNotesChange={handleVoiceNotesChange}
                onBusyChange={busy => { voiceBusyRef.current = busy }}
                disabled={isSubmitting}
              />
            </div>

            {/* المعلومات الأساسية — آخر قسم قبل أزرار الحفظ (طلب المالك 2026-12-12): الرسم أول شي */}
            <div id="basic-information-section" onFocusCapture={markBasicInfoStarted} onClickCapture={markBasicInfoStarted} className="bg-white/80 backdrop-blur-sm rounded-2xl p-8 border border-pink-100 scroll-mt-24">
              <div className="flex items-center justify-between mb-6">
                <h3 className="text-xl font-bold text-gray-800 flex items-center space-x-2 space-x-reverse">
                  <User className="w-5 h-5 text-pink-600" />
                  <span>{t('basic_information')}</span>
                </h3>

                {/* زر مسح جميع الحقول - يظهر فقط عند استرجاع بيانات محفوظة */}
                {hasRestoredData && (
                  <button
                    type="button"
                    onClick={handleClearAllFields}
                    className="flex items-center gap-2 px-3 py-2 text-sm font-medium text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg transition-all duration-200"
                    title={isArabic ? 'مسح جميع الحقول والبدء من جديد' : 'Clear all fields and start fresh'}
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>{isArabic ? 'مسح جميع الحقول' : 'Clear All Fields'}</span>
                  </button>
                )}
              </div>

              {/* رسالة تنبيه عند استرجاع البيانات */}
              {hasRestoredData && (
                <div className="mb-6 p-3 bg-blue-50 border border-blue-200 rounded-lg flex items-start gap-2">
                  <Info className="w-5 h-5 text-blue-600 flex-shrink-0 mt-0.5" />
                  <p className="text-sm text-blue-700">
                    {isArabic
                      ? 'تم استرجاع بياناتك النصية من الجلسة السابقة (معلومات العميل، التواريخ، الملاحظات). الصور والملاحظات الصوتية لا تُحفظ تلقائياً.'
                      : 'Restored your text data from previous session (client info, dates, notes). Images and voice notes are not auto-saved.'}
                  </p>
                </div>
              )}

              {/* رسالة تنبيه عامة عن الحفظ التلقائي */}


              <div className="grid grid-cols-2 sm:grid-cols-3 gap-6">
                {/* الصف الأول: اسم العميل | رقم الهاتف | رقم الطلب */}

                {/* 1. اسم العميل */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    {t('client_name_required')}
                  </label>
                  <input
                    type="text"
                    value={formData.clientName}
                    onChange={(e) => handleInputChange('clientName', e.target.value)}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent transition-all duration-300"
                    placeholder={t('enter_client_name')}
                    required
                  />
                </div>

                {/* 2. رقم الهاتف */}
                <div>
                  <NumericInput
                    value={formData.clientPhone}
                    onChange={(value) => handleInputChange('clientPhone', value)}
                    type="phone"
                    label={t('phone_required')}
                    placeholder={t('enter_phone')}
                    required
                    disabled={isSubmitting}
                  />
                </div>

                {/* الصف الثاني: موعد التسليم | موعد تسليم البروفا | تاريخ استلام الطلب */}

                {/* 4. موعد التسليم - تقويم ذكي */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    {t('delivery_date_required')}
                  </label>
                  <DatePickerWithStats
                    selectedDate={formData.dueDate}
                    onChange={(date) => handleInputChange('dueDate', date)}
                    minDate={new Date()}
                    required={true}
                    useCustomerDueDate={true}
                    excludeCompleted={true}
                  />
                </div>

                {/* 5. موعد تسليم البروفا - تقويم أخضر */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    {isArabic ? 'موعد تسليم البروفا' : 'Proof Delivery Date'}
                  </label>
                  <DatePickerForProof
                    selectedDate={formData.proofDeliveryDate}
                    onChange={(date) => handleInputChange('proofDeliveryDate', date)}
                    minDate={new Date()}
                    required={false}
                  />
                </div>


                {/* الصف الثالث: السعر | الدفعة المستلمة | الدفعة المتبقية */}

                {/* 7. السعر (غير شامل الضريبة) */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    {t('price_sar')} <span className="text-red-500">*</span>
                  </label>
                  <NumericInput
                    value={formData.price}
                    onChange={handlePriceChange}
                    type="price"
                    placeholder="0"
                    required
                    disabled={isSubmitting}
                  />
                </div>

                {/* 7.1 السعر شامل الضريبة (السعر النهائي المعتمد) */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    السعر شامل الضريبة (15%)
                  </label>
                  <NumericInput
                    value={formData.priceWithTax}
                    onChange={handlePriceWithTaxChange}
                    type="price"
                    placeholder="0"
                    disabled={isSubmitting}
                  />
                </div>


                {/* 8. الدفعة المستلمة */}
                <div>
                  <NumericInput
                    value={formData.paidAmount}
                    onChange={(value) => {
                      const effectivePrice = finalPrice
                      const paid = Number(value) || 0
                      // التحقق من أن الدفعة المستلمة لا تتجاوز السعر النهائي (شامل الضريبة)
                      if (paid > effectivePrice) {
                        toast.error('الدفعة المستلمة لا يمكن أن تتجاوز السعر الكلي', {
                          icon: '⚠️',
                        })
                        return
                      }
                      setFormData(prev => ({
                        ...prev,
                        paidAmount: value,
                        // مسح طريقة الدفع عند تفريغ الدفعة، وعدم استعادة اختيار قديم
                        // تلقائياً عند إدخال أول دفعة جديدة.
                        paymentMethod:
                          paid > 0 && (Number(prev.paidAmount) || 0) > 0
                            ? prev.paymentMethod
                            : null
                      }))
                    }}
                    type="price"
                    label={t('paid_amount')}
                    placeholder="0"
                    disabled={isSubmitting || !formData.priceWithTax}
                  />
                </div>

                {/* 9. الدفعة المتبقية (للعرض فقط) */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    {t('remaining_amount')}
                  </label>
                  <div className="w-full px-4 py-3 bg-gray-100 border border-gray-300 rounded-lg text-gray-700 font-semibold">
                    {(Math.max(0, finalPrice - (Number(formData.paidAmount) || 0))).toFixed(2)} {t('sar')}
                  </div>
                </div>

                {/* نوع القماش */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    نوع القماش
                  </label>
                  <input
                    type="text"
                    value={formData.fabric || ''}
                    onChange={(e) => handleInputChange('fabric', e.target.value)}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent transition-all duration-300"
                    placeholder="أدخل نوع القماش..."
                    disabled={isSubmitting}
                  />
                </div>


                {/* 11. تحديد العامل المسؤول - يظهر فقط لمدير الورشة */}
                {workerType === 'workshop_manager' && (
                  <div className="col-span-2 sm:col-span-1">
                    <label htmlFor="assigned-cutter" className="mb-2 block text-sm font-medium text-gray-700">
                      {isArabic ? 'القصّاص' : 'Cutter'}
                    </label>
                    <select
                      id="assigned-cutter"
                      value={formData.assignedCutter}
                      onChange={(event) => handleInputChange('assignedCutter', event.target.value)}
                      disabled={isSubmitting}
                      className="mb-3 w-full rounded-lg border border-teal-300 bg-white px-4 py-3 focus:ring-2 focus:ring-teal-500"
                    >
                      <option value="" disabled>{isArabic ? 'اختر القصّاص أولاً...' : 'Select cutter first...'}</option>
                      {workers.filter(w => w.worker_type === 'workshop_manager' && w.is_available && w.user?.is_active !== false).map(w => (
                        <option key={w.id} value={w.id}>{w.user?.full_name}</option>
                      ))}
                    </select>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      {isArabic ? 'العامل المسؤول' : 'Assigned Worker'}
                    </label>
                    <select
                      value={formData.assignedWorker}
                      onChange={(e) => handleInputChange('assignedWorker', e.target.value)}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent transition-all duration-300 bg-white"
                      disabled={isSubmitting || !formData.assignedCutter}
                    >
                      <option value="">{isArabic ? 'اختر العامل المسؤول...' : 'Select worker...'}</option>
                      {workers.filter(w => w.worker_type === 'tailor' && w.is_available && w.user?.is_active !== false).map((worker) => (
                        <option key={worker.id} value={worker.id}>
                          {worker.user.full_name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* الصف الأخير: أسئلة الخيارات (طريقة دفع العربون | هل يوجد بروفا ثانية) */}
                <div className="col-span-2 sm:col-span-3">
                  <div className="grid grid-cols-2 gap-3 sm:gap-4">

                    {/* 12. طريقة دفع العربون (كاش / شبكة) - بدون اختيار افتراضي */}
                    <div className={`rounded-xl border p-3 sm:p-4 transition-colors ${
                      hasReceivedDeposit
                        ? 'border-gray-200 bg-gray-50/70'
                        : 'border-gray-200 bg-gray-100/80'
                    }`}>
                      <label className="block text-sm font-medium text-gray-700 mb-3">
                        طريقة دفع العربون
                      </label>
                      <div className="flex flex-wrap gap-x-6 gap-y-2">
                        <label className={`flex items-center gap-2 ${
                          hasReceivedDeposit ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'
                        }`}>
                          <input
                            type="radio"
                            name="paymentMethod"
                            value="cash"
                            checked={hasReceivedDeposit && formData.paymentMethod === 'cash'}
                            onChange={(e) => handleInputChange('paymentMethod', e.target.value)}
                            className="w-5 h-5 text-green-600 border-gray-300 focus:ring-green-500 disabled:cursor-not-allowed"
                            disabled={isSubmitting || !hasReceivedDeposit}
                          />
                          <span className="flex items-center gap-1.5 text-gray-700 font-medium">
                            <Banknote className="w-4 h-4 text-green-600" />
                            كاش
                          </span>
                        </label>
                        <label className={`flex items-center gap-2 ${
                          hasReceivedDeposit ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'
                        }`}>
                          <input
                            type="radio"
                            name="paymentMethod"
                            value="card"
                            checked={hasReceivedDeposit && formData.paymentMethod === 'card'}
                            onChange={(e) => handleInputChange('paymentMethod', e.target.value)}
                            className="w-5 h-5 text-blue-600 border-gray-300 focus:ring-blue-500 disabled:cursor-not-allowed"
                            disabled={isSubmitting || !hasReceivedDeposit}
                          />
                          <span className="flex items-center gap-1.5 text-gray-700 font-medium">
                            <CreditCard className="w-4 h-4 text-blue-600" />
                            شبكة
                          </span>
                        </label>
                      </div>
                      {!hasReceivedDeposit && (
                        <p className="mt-2 text-xs text-gray-500">
                          أدخل قيمة الدفعة المستلمة أولاً لاختيار طريقة الدفع
                        </p>
                      )}
                    </div>

                    {/* 13. هل يوجد بروفا ثانية؟ / هل يوجد أعمال شك؟ */}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-4 items-start">
                    <div className="rounded-xl border border-gray-200 bg-gray-50/70 p-3 sm:p-4">
                      <label className="block text-sm font-medium text-gray-700 mb-3">
                        هل يوجد بروفا ثانية؟ <span className="text-red-500">*</span>
                      </label>
                      <div className="flex flex-wrap gap-x-6 gap-y-2">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="radio"
                            name="hasSecondProof"
                            value="yes"
                            checked={formData.hasSecondProof === 'yes'}
                            onChange={(e) => handleInputChange('hasSecondProof', e.target.value)}
                            className="w-5 h-5 text-pink-600 border-gray-300 focus:ring-pink-500 cursor-pointer"
                            disabled={isSubmitting}
                          />
                          <span className="text-gray-700 font-medium">نعم</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="radio"
                            name="hasSecondProof"
                            value="no"
                            checked={formData.hasSecondProof === 'no'}
                            onChange={(e) => handleInputChange('hasSecondProof', e.target.value)}
                            className="w-5 h-5 text-pink-600 border-gray-300 focus:ring-pink-500 cursor-pointer"
                            disabled={isSubmitting}
                          />
                          <span className="text-gray-700 font-medium">لا</span>
                        </label>
                      </div>

                      {/* زر تعديل تاريخ البروفا الثانية - يظهر فقط عند اختيار "نعم" */}
                      {formData.hasSecondProof === 'yes' && (() => {
                        // التاريخ الافتراضي: قبل تاريخ التسليم الحقيقي للزبون بثلاثة أيام (= due_date - 1)
                        // مع تفادي يوم الجمعة (المحل مغلق) فيُزاح للخميس → العميل − 4
                        const effectiveSecondProofDate =
                          formData.secondProofDate || (formData.dueDate ? computeSecondProofDateFromCustomer(formData.dueDate) : '')
                        return (
                          <div className="mt-3">
                            <div className="flex items-center gap-3 flex-wrap">
                              <div className="text-sm text-gray-600">
                                موعد البروفا الثانية:{' '}
                                <span className="font-semibold text-amber-700">
                                  {effectiveSecondProofDate
                                    ? formatGregorianDate(effectiveSecondProofDate, 'ar-SA-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric' })
                                    : 'حدد موعد التسليم أولاً'}
                                </span>
                              </div>
                              {formData.dueDate && (
                                <button
                                  type="button"
                                  onClick={() => setShowSecondProofCalendar((prev) => !prev)}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-300 rounded-lg hover:bg-amber-100 transition-colors"
                                  disabled={isSubmitting}
                                >
                                  <Calendar className="w-3.5 h-3.5" />
                                  تعديل التاريخ
                                </button>
                              )}
                            </div>
                            {showSecondProofCalendar && formData.dueDate && (
                              <div className="mt-2">
                                <DatePickerForSecondProof
                                  selectedDate={effectiveSecondProofDate}
                                  onChange={(date) => {
                                    handleInputChange('secondProofDate', date)
                                    setShowSecondProofCalendar(false)
                                  }}
                                  minDate={new Date()}
                                  autoOpen
                                  onClose={() => setShowSecondProofCalendar(false)}
                                />
                              </div>
                            )}
                          </div>
                        )
                      })()}
                    </div>

                    {/* هل يوجد أعمال شك؟ — الطلب ينتقل تلقائياً إلى الشكّاكين عند اختيار «نعم» */}
                    <div className="rounded-xl border border-gray-200 bg-gray-50/70 p-3 sm:p-4">
                      <label className="block text-sm font-medium text-gray-700 mb-3">
                        هل يوجد أعمال شك؟ <span className="text-red-500">*</span>
                      </label>
                      <div className="flex flex-wrap gap-x-6 gap-y-2">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="radio"
                            name="hasShakWork"
                            value="yes"
                            checked={formData.hasShakWork === 'yes'}
                            onChange={(e) => handleInputChange('hasShakWork', e.target.value)}
                            className="w-5 h-5 text-pink-600 border-gray-300 focus:ring-pink-500 cursor-pointer"
                            disabled={isSubmitting}
                          />
                          <span className="text-gray-700 font-medium">نعم</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="radio"
                            name="hasShakWork"
                            value="no"
                            checked={formData.hasShakWork === 'no'}
                            onChange={(e) => handleInputChange('hasShakWork', e.target.value)}
                            className="w-5 h-5 text-pink-600 border-gray-300 focus:ring-pink-500 cursor-pointer"
                            disabled={isSubmitting}
                          />
                          <span className="text-gray-700 font-medium">لا</span>
                        </label>
                      </div>
                      {formData.hasShakWork === 'yes' && (
                        <p className="mt-3 text-xs text-indigo-700 bg-indigo-50 border border-indigo-100 rounded-lg px-3 py-2">
                          سينتقل هذا الطلب تلقائياً إلى لوحة الشكّاك.
                        </p>
                      )}
                    </div>
                    </div>

                  </div>
                </div>
              </div>
            </div>

            {/* Action buttons */}
            <div className="flex flex-col sm:flex-row gap-4 justify-center">
              {/* زر حفظ الطلب العادي */}
              <button
                type="submit"
                disabled={isSubmitting}
                className="bg-gradient-to-r from-pink-400 to-rose-400 hover:from-pink-500 hover:to-rose-500 text-white py-4 px-8 text-lg rounded-lg font-semibold transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center space-x-2 space-x-reverse"
              >
                {isSubmitting ? (
                  <div className="flex items-center justify-center space-x-2 space-x-reverse">
                    <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                    <span>{t('saving')}</span>
                  </div>
                ) : (
                  <div className="flex items-center justify-center space-x-2 space-x-reverse">
                    <Save className="w-5 h-5" />
                    <span>{t('save_order')}</span>
                  </div>
                )}
              </button>

              {/* زر حفظ الطلب كحجز مسبق */}
              <button
                type="button"
                onClick={requestSavePreBooking}
                disabled={isSubmitting}
                className="bg-blue-600 hover:bg-blue-700 text-white py-4 px-8 text-lg rounded-lg font-semibold transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center space-x-2 space-x-reverse"
              >
                {isSubmitting ? (
                  <div className="flex items-center justify-center space-x-2 space-x-reverse">
                    <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                    <span>{t('saving')}</span>
                  </div>
                ) : (
                  <div className="flex items-center justify-center space-x-2 space-x-reverse">
                    <BookMarked className="w-5 h-5" />
                    <span>{isArabic ? 'حفظ كحجز مسبق' : 'Save as Pre-booking'}</span>
                  </div>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleExitAttempt('/dashboard')}
                className="bg-gradient-to-r from-purple-100 to-pink-100 hover:from-purple-200 hover:to-pink-200 text-purple-800 py-4 px-8 text-lg rounded-lg font-semibold border border-purple-200 hover:border-purple-300 transition-all duration-300 inline-flex items-center justify-center"
              >
                {t('cancel')}
              </button>
            </div>
          </form >
        </motion.div >
      </div >

      {/* مودال تأكيد الخروج */}
      {showExitConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => setShowExitConfirm(false)} />
          <div className="relative bg-white rounded-2xl shadow-2xl p-6 w-full max-w-sm mx-auto">
            <div className="text-center mb-5">
              <div className="w-14 h-14 bg-amber-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <AlertCircle className="w-7 h-7 text-amber-500" />
              </div>
              <h3 className="text-lg font-bold text-gray-900 mb-2">
                {isArabic ? 'هل تريد الخروج؟' : 'Are you sure you want to leave?'}
              </h3>
              <p className="text-sm text-gray-500">
                {isArabic
                  ? 'لديك بيانات غير محفوظة في النموذج. هل تريد الخروج وفقدان هذه البيانات؟'
                  : 'You have unsaved data in the form. Do you want to leave and lose this data?'}
              </p>
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={confirmExit}
                className="flex-1 bg-red-500 hover:bg-red-600 text-white py-2.5 px-4 rounded-xl font-semibold text-sm transition-colors"
              >
                {isArabic ? 'نعم، خروج' : 'Yes, leave'}
              </button>
              <button
                type="button"
                onClick={() => setShowExitConfirm(false)}
                className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-700 py-2.5 px-4 rounded-xl font-semibold text-sm transition-colors"
              >
                {isArabic ? 'البقاء في الصفحة' : 'Stay on page'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* نافذة «مين أخذ الطلب؟» */}
      <OrderTakenByModal
        isOpen={takenByAction !== null}
        onCancel={handleTakenByCancel}
        onConfirm={handleTakenByConfirm}
      />

      {/* مودال الطباعة */}
      {savedOrderForPrint && (
        <PrintOrderModal
          isOpen={showPrintModal}
          onClose={() => {
            setShowPrintModal(false)
            setSavedOrderForPrint(null)
            // التوجيه لصفحة الطلبات بعد إغلاق الطباعة
            router.push('/dashboard/orders')
          }}
          order={savedOrderForPrint}
        />
      )}
    </div >
  )
}

export default function AddOrderPage() {
  return (
    <ProtectedRoute>
      <ProtectedWorkerRoute staffPermission="orders.create">
      <AddOrderContent />
      </ProtectedWorkerRoute>
    </ProtectedRoute>
  )
}
