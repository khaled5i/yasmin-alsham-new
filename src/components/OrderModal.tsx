'use client'

import OrderTakerLabel from '@/components/OrderTakerLabel'
import { getAuthHeader } from '@/lib/client-auth'
import { useAssistantContextRegistration } from '@/lib/assistant/page-context'
import OrderCallsSection from '@/components/assistant/OrderCallsSection'
import { useState, useEffect, useRef, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { createPortal } from 'react-dom'
import {
  X,
  User,
  Phone,
  Calendar,
  Package,
  Ruler,
  DollarSign,
  MessageSquare,
  UserCheck,
  Clock,
  CheckCircle,
  Image as ImageIcon,
  Mail,
  Printer,
  Pencil,
  Play,
  Pause,
  Languages,
  Loader2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Wand2,
  Upload,
  AlertTriangle,
  PrinterIcon,
  Trash2,
  Download,
  Camera,
  Link2,
  Info,
  StickyNote,
  Wallet
} from 'lucide-react'
import { Order, orderService } from '@/lib/services/order-service'
import { Worker } from '@/lib/services/worker-service'
import { useAuthStore } from '@/store/authStore'
import { useOrderStore } from '@/store/orderStore' // إضافة
import { useWorkerPermissions } from '@/hooks/useWorkerPermissions' // إضافة
import { useTranslation } from '@/hooks/useTranslation'
import { toast } from 'react-hot-toast' // إضافة
import {
  autoSendOnDelivery,
  buildDeliveryUpdates,
  buildSilentOutstandingDeliveryUpdates,
} from '@/lib/services/delivery-service'
import RemainingPaymentWarningModal, { type RemainingPaymentDetails } from '@/components/RemainingPaymentWarningModal'
import { computePaymentBreakdown } from '@/lib/payment-breakdown'
import { describePriceAdjustment, formatAdjustmentDate, getOrderPriceBreakdown } from '@/lib/order-price-extras'
import VoiceNotes from './VoiceNotes'
import PrintOrderModal from './PrintOrderModal'
import { MEASUREMENT_ORDER, getMeasurementLabelWithSymbol } from '@/types/measurements'
import { ImageAnnotation, DrawingPath, SavedDesignComment, DesignSummaryNote } from './InteractiveImageAnnotation'
import DesignSummarySection from './DesignSummarySection'
import DressImageGenerator from './DressImageGenerator'
import {
  finalDesignImages, loadOrderFinalDesign, parseFinalDesignComments, saveOrderFinalDesign,
  type FinalDesignComment,
} from '@/lib/final-design'
import { designImagesFromComments } from '@/lib/design-summary-images'
import OrderAlterationsSection from './OrderAlterationsSection'
import OrderWorkerAssignmentModal from './OrderWorkerAssignmentModal'
import { renderDrawingsOnCanvas } from '@/lib/canvas-renderer'
import { isVideoFile } from '@/lib/utils/media'
import { formatGregorianDate, formatGregorianDateTime, parseDateForDisplay, shiftDate } from '@/lib/date-utils'
import { useAppResume } from '@/hooks/useAppResume'
import {
  formatAlterationDate,
  formatAlterationTimestampDate,
  getDueInfo,
  getSecondProofDate,
  type DueKind,
} from '@/components/alterations/alteration-ui'

// ============================================================================
// التصميم الحديث لنافذة تفاصيل الطلب (layout="modern")
// يُستخدم حالياً في صفحة الطلبات الحديثة فقط؛ باقي الصفحات تبقى على التصميم الكلاسيكي.
// المحتوى والصلاحيات نفسها تماماً — يتغيّر الترتيب والشكل فقط.
// ============================================================================

const MODERN_WIDE_LAYOUT_QUERY = '(min-width: 1024px)'

const MODERN_SECTION_TONES = {
  pink: 'bg-pink-100 text-pink-700',
  amber: 'bg-amber-100 text-amber-700',
  emerald: 'bg-emerald-100 text-emerald-700',
  sky: 'bg-sky-100 text-sky-700',
  violet: 'bg-violet-100 text-violet-700',
  slate: 'bg-slate-100 text-slate-700',
} as const

type ModernSectionTone = keyof typeof MODERN_SECTION_TONES

/** مبلغ بأرقام إنجليزية: 1,250.5 */
function formatModernAmount(value: unknown): string {
  const amount = Number(value) || 0
  return amount.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

/** بطاقة قسم موحّدة: أيقونة + عنوان + عدد، وتُطوى اختيارياً (للعمال). */
function ModernSection({
  sectionId,
  icon,
  title,
  count,
  tone = 'pink',
  actions,
  collapsible = false,
  open = true,
  onToggle,
  children,
  bodyClassName = 'p-3 sm:p-4',
}: {
  sectionId?: string
  icon: React.ReactNode
  title: React.ReactNode
  count?: number | null
  tone?: ModernSectionTone
  actions?: React.ReactNode
  collapsible?: boolean
  open?: boolean
  onToggle?: () => void
  children: React.ReactNode
  bodyClassName?: string
}) {
  const titleBlock = (
    <span className="flex min-w-0 items-center gap-2.5">
      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${MODERN_SECTION_TONES[tone]}`}>{icon}</span>
      <span className="min-w-0 truncate text-[15px] font-extrabold text-slate-900">{title}</span>
      {count != null && count > 0 ? (
        <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-600 tabular-nums">{count}</span>
      ) : null}
    </span>
  )

  return (
    // بدون overflow-hidden: قوائم الترجمة المنسدلة داخل تعليقات التصميم يجب ألا تُقص
    <section data-om-section={sectionId} className="rounded-2xl border border-slate-200/80 bg-white shadow-sm">
      <div className="flex min-h-14 items-center gap-2 px-3 py-2 sm:px-4">
        {collapsible ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            className="-my-1 flex min-h-12 min-w-0 flex-1 items-center justify-between gap-2 rounded-xl text-start"
          >
            {titleBlock}
            <ChevronDown className={`h-5 w-5 shrink-0 text-slate-400 transition-transform duration-300 ${open ? 'rotate-180' : ''}`} />
          </button>
        ) : (
          <div className="min-w-0 flex-1">{titleBlock}</div>
        )}
        {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
      </div>
      {open ? <div className={`border-t border-slate-100 ${bodyClassName}`}>{children}</div> : null}
    </section>
  )
}

/** عنصر معلومة: عنوان صغير فوق قيمة واضحة. */
function ModernInfoItem({ label, children, className = '' }: { label: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 rounded-xl bg-slate-50 px-3 py-2 ${className}`}>
      <dt className="text-[11px] font-bold text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-bold leading-6 text-slate-800">{children}</dd>
    </div>
  )
}

/** موعد (بروفا/تسليم) بلون يوضح قربه: اليوم، غداً، بعد أيام، متأخر. */
function ModernMilestoneTile({
  label,
  dotClass,
  date,
  relative,
  tone,
  isNext,
}: {
  label: string
  dotClass: string
  date: string
  relative: string
  tone: string
  isNext: boolean
}) {
  return (
    <div className={`min-w-0 rounded-xl border px-1.5 py-2 text-center sm:w-44 sm:flex-none sm:px-3 ${tone} ${isNext ? 'shadow-sm ring-2 ring-pink-300/70' : ''}`}>
      <p className="flex items-center justify-center gap-1 text-[11px] font-bold leading-4 opacity-80">
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} aria-hidden />
        <span className="truncate">{label}</span>
      </p>
      <p className="mt-1 text-[15px] font-extrabold leading-5 tabular-nums" dir="ltr">{date}</p>
      {relative ? <p className="mt-0.5 truncate text-xs font-bold">{relative}</p> : null}
    </div>
  )
}

/**
 * حالة الموعد بالنسبة لليوم. موعد التسليم الماضي لطلب لم يكتمل = متأخر (أحمر)،
 * أما البروفا الماضية فلا تُعدّ تأخيراً (قد تكون تمّت) فتظهر باهتة فقط.
 */
function getModernMilestoneInfo(value: string | null | undefined, orderStatus: string, isDeadline: boolean, isArabic: boolean) {
  const due = getDueInfo(value, orderStatus, isArabic)
  if (!isDeadline && due.kind === 'overdue') {
    return { ...due, relative: isArabic ? 'مضى الموعد' : 'Passed', tone: 'border-slate-200 bg-slate-50 text-slate-500' }
  }
  return due
}

const UPCOMING_MILESTONE_KINDS: DueKind[] = ['today', 'tomorrow', 'upcoming']

interface OrderModalProps {
  order: Order | null
  workers: any[] // Using any to handle WorkerWithUser and legacy Worker types
  isOpen: boolean
  onClose: () => void
  onOrderUpdated?: (order: Order) => void
  showCartoonButton?: boolean
  onStartWork?: (orderId: string) => void
  onCompleteWork?: (order: any) => void
  isProcessing?: boolean
  currentWorkerId?: string
  autoTranslateAlterationsToHindi?: boolean
  /** 'modern' = التصميم الجديد المبسّط (الحديثة، المكتملة، المسلّمة، طلباتي المكتملة). الافتراضي 'classic' لباقي الصفحات. */
  layout?: 'classic' | 'modern'
  /**
   * إخفاء رقم هاتف الزبونة داخل النافذة — يطابق قاعدة الصفحة نفسها
   * (مثلاً مدير الورشة يرى «***» في بطاقات المكتملة والمسلّمة).
   */
  hideClientPhone?: boolean
}

export default function OrderModal({ order: initialOrder, workers, isOpen, onClose, onOrderUpdated, showCartoonButton = false, onStartWork, onCompleteWork, isProcessing, currentWorkerId, autoTranslateAlterationsToHindi = false, layout = 'classic', hideClientPhone = false }: OrderModalProps) {
  const voiceSessionRef = useRef({ id: initialOrder?.id, open: isOpen, version: 0 })
  if (voiceSessionRef.current.id !== initialOrder?.id || voiceSessionRef.current.open !== isOpen) {
    voiceSessionRef.current = { id: initialOrder?.id, open: isOpen, version: voiceSessionRef.current.version + 1 }
  }
  const voiceSessionVersion = voiceSessionRef.current.version
  const { user } = useAuthStore()
  const { t, isArabic } = useTranslation()
  // Lightbox state
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const [lightboxImages, setLightboxImages] = useState<string[]>([])
  const [isClientMounted, setIsClientMounted] = useState(false)

  useEffect(() => {
    setIsClientMounted(true)
  }, [])

  // المساعد الذكي يعرف أي طلب مفتوح أمام المدير («هالطلب»).
  useAssistantContextRegistration({ orderNumber: isOpen ? initialOrder?.order_number : null })

  const canNavigateLightbox = lightboxImages.length > 1

  const closeLightbox = useCallback(() => {
    setLightboxIndex(null)
    setLightboxImages([])
  }, [])

  const openLightbox = useCallback((index: number, images: string[]) => {
    setLightboxImages(images)
    setLightboxIndex(index)
  }, [])

  // Navigation handlers (swapped logic as requested: Right=Prev, Left=Next)
  const showPreviousImage = useCallback(() => {
    if (!canNavigateLightbox || lightboxIndex === null) return
    const previousPosition = (lightboxIndex - 1 + lightboxImages.length) % lightboxImages.length
    setLightboxIndex(previousPosition)
  }, [canNavigateLightbox, lightboxIndex, lightboxImages.length])

  const showNextImage = useCallback(() => {
    if (!canNavigateLightbox || lightboxIndex === null) return
    const nextPosition = (lightboxIndex + 1) % lightboxImages.length
    setLightboxIndex(nextPosition)
  }, [canNavigateLightbox, lightboxIndex, lightboxImages.length])

  // Swipe handling
  const touchStartX = useRef<number | null>(null)
  const touchEndX = useRef<number | null>(null)
  const minSwipeDistance = 50

  const onTouchStart = (e: React.TouchEvent) => {
    touchEndX.current = null
    touchStartX.current = e.targetTouches[0].clientX
  }

  const onTouchMove = (e: React.TouchEvent) => {
    touchEndX.current = e.targetTouches[0].clientX
  }

  const onTouchEnd = () => {
    if (!touchStartX.current || !touchEndX.current) return
    const distance = touchStartX.current - touchEndX.current
    const isLeftSwipe = distance > minSwipeDistance
    const isRightSwipe = distance < -minSwipeDistance

    if (isLeftSwipe) {
      showNextImage()
    }
    if (isRightSwipe) {
      showPreviousImage()
    }
  }

  // Keyboard navigation
  useEffect(() => {
    if (lightboxIndex === null) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeLightbox()
      if (event.key === 'ArrowLeft') showNextImage() // Left arrow -> Next (to match button swap)
      if (event.key === 'ArrowRight') showPreviousImage() // Right arrow -> Prev
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [lightboxIndex, closeLightbox, showNextImage, showPreviousImage])

  // Reset lightbox when modal closes
  useEffect(() => {
    if (!isOpen) closeLightbox()
  }, [isOpen, closeLightbox])

  const [voiceNotes, setVoiceNotes] = useState<any[]>([])
  const [showPrintModal, setShowPrintModal] = useState(false)
  // Full order data (fetched when lightweight order is missing measurements)
  const [fullOrder, setFullOrder] = useState<Order | null>(null)
  // يُعاد تهيئة حالة الكرتون عند تغيير الطلب لمنع التسريب بين الطلبات
  const prevOrderIdRef = useRef<string | null>(null)
  const [measurementsData, setMeasurementsData] = useState<Record<string, any> | null>(null)
  const [isMeasurementsLoading, setIsMeasurementsLoading] = useState(false)
  const order = fullOrder || initialOrder

  const { updateOrder } = useOrderStore()
  const { workerType, can, isGeneralManager } = useWorkerPermissions()
  // نظام الصلاحيات: الإسناد/الطباعة/الاتصال = «إدارة سير الطلب»؛ الحالة = «تعديل الطلب»؛ الأسعار = «الأسعار والدفعات»
  const canManageWorkflow = can('orders.manage_workflow')
  const canEditOrder = can('orders.edit')
  const canSeePayments = can('orders.payments')
  const canSeeErrorReason = can('alterations.error_reason')
  // من يملك «تعديل الطلب» يُسند دائماً؛ من يدير سير الطلب فقط (مدير الورشة افتراضياً) قبل اكتماله
  const canEditAssignment = canEditOrder || (canManageWorkflow && order?.status !== 'completed')

  // زر تحويل الصورة إلى كرتون: يظهر لأي طلب مكتمل للمدراء ومدراء الورشة فقط
  const canShowCartoonButton =
    (order?.status === 'completed' || order?.status === 'delivered') &&
    canManageWorkflow

  // حالات تعليقات التصميم
  const [imageAnnotations, setImageAnnotations] = useState<ImageAnnotation[]>([])
  const [imageDrawings, setImageDrawings] = useState<DrawingPath[]>([])
  const [customDesignImage, setCustomDesignImage] = useState<string | null>(null)
  const [savedDesignComments, setSavedDesignComments] = useState<SavedDesignComment[]>([])
  const [designSummaryNotes, setDesignSummaryNotes] = useState<DesignSummaryNote[]>([])
  // التصميم النهائي (أمام/خلف من صورة الذكاء الاصطناعي) — عمود مستقل يُقرأ مباشرة
  const [finalDesign, setFinalDesign] = useState<FinalDesignComment[]>([])
  const finalDesignRevision = useRef(0)
  const replaceFinalDesign = (comments: FinalDesignComment[]) => {
    finalDesignRevision.current++
    setFinalDesign(comments)
  }
  useEffect(() => {
    if (!isOpen || !initialOrder?.id) {
      setFinalDesign([])
      return
    }
    let cancelled = false
    const revision = finalDesignRevision.current
    setFinalDesign(parseFinalDesignComments((initialOrder as { final_design_comments?: unknown }).final_design_comments))
    loadOrderFinalDesign(initialOrder.id)
      .then(list => { if (!cancelled && revision === finalDesignRevision.current) setFinalDesign(list) })
      .catch(() => { /* قبل تطبيق الهجرة: لا تصميم نهائي */ })
    return () => { cancelled = true }
  }, [isOpen, initialOrder?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const handleFinalDesign = useCallback(async (comments: FinalDesignComment[]) => {
    const id = initialOrder?.id
    if (!id) return
    replaceFinalDesign(comments)
    if (!await saveOrderFinalDesign(id, comments)) toast.error('تعذّر حفظ التصميم النهائي في الطلب')
  }, [initialOrder?.id])
  const finalImages = finalDesignImages(finalDesign)
  const renderFinalDesignGrid = () => {
    const items = (['front', 'back'] as const)
      .map(view => ({ view, src: finalImages[view] }))
      .filter((item): item is { view: 'front' | 'back'; src: string } => !!item.src)
    const list = items.map(item => item.src)
    return (
      <div className="grid grid-cols-2 gap-3">
        {items.map((item, index) => (
          <button
            key={item.view}
            type="button"
            onClick={() => openLightbox(index, list)}
            className="overflow-hidden rounded-xl border border-pink-100 bg-white text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-400"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- Storage URLs */}
            <img src={item.src} alt="" loading="lazy" className="aspect-[3/4] w-full object-contain" />
            <span className="block border-t border-pink-50 py-1.5 text-xs font-bold text-slate-600">
              {item.view === 'front' ? (isArabic ? 'أمام' : 'Front') : (isArabic ? 'خلف' : 'Back')}
            </span>
          </button>
        ))}
      </div>
    )
  }
  const [designSummarySaveStatus, setDesignSummarySaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const designSummarySaveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const designSummarySaveVersionRef = useRef(0)
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null)
  const [expandedCommentId, setExpandedCommentId] = useState<string | null>(null)
  const [translatingAnnotationId, setTranslatingAnnotationId] = useState<string | null>(null)
  const [showAnnotationLanguageDropdown, setShowAnnotationLanguageDropdown] = useState<string | null>(null)
  const [showHindiComments, setShowHindiComments] = useState(false)
  const [showHindiSummary, setShowHindiSummary] = useState(autoTranslateAlterationsToHindi)
  useEffect(() => {
    setShowHindiSummary(autoTranslateAlterationsToHindi)
    setShowHindiComments(false)
  }, [initialOrder?.id, isOpen, autoTranslateAlterationsToHindi])
  const resolveCommentImageSrc = useCallback((comment: SavedDesignComment): string => {
    // البنية الجديدة: صورة العرض محفوظة داخل التعليق (base64 أو رابط Storage)
    if (comment.image && comment.image.startsWith('data:')) return comment.image
    if (comment.image && comment.image !== 'custom') return comment.image
    // البنية القديمة: الصورة الواحدة المشتركة (custom_design_image) — للطلبات القديمة فقط
    if (customDesignImage) return customDesignImage
    // افتراضي حسب العرض (أمام/خلف) بدلاً من /front2.png الثابت الذي كان يظهر للخلف خطأً
    const view = comment.view ?? (comment.title?.trim().startsWith('خلف') ? 'back' : 'front')
    return view === 'back' ? '/back2.png' : '/front2.png'
  }, [customDesignImage])

  // أدوات إضافة/استبدال/حذف صوت الملخص تخص مدير الورشة وحده.
  // الخياط والعامل العادي (وكذلك أي دور آخر) يشاهدان التسجيلات فقط.
  const canManageDesignSummary =
    user?.role === 'worker' && workerType === 'workshop_manager'

  // في صفحة العمال فقط: قسم معلومات الطلب وقسم المقاسات يصبحان قائمتين منسدلتين،
  // مع نقل قسم المقاسات إلى أسفل الصفحة. لا يتغيّر محتوى القسمين إطلاقاً.
  const isWorkerView = user?.role === 'worker' && !isGeneralManager
  const [isOrderInfoOpen, setIsOrderInfoOpen] = useState(false)
  const [isMeasurementsOpen, setIsMeasurementsOpen] = useState(false)

  // التصميم الحديث: عمود جانبي للمعلومات على الآيباد الأفقي والكمبيوتر (≥1024px)،
  // وعمود واحد مرتب على الجوال والآيباد العمودي.
  const isModernLayout = layout === 'modern'
  const [isWideLayout, setIsWideLayout] = useState(false)
  const modernBodyRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!isModernLayout || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const query = window.matchMedia(MODERN_WIDE_LAYOUT_QUERY)
    const sync = () => setIsWideLayout(query.matches)
    sync()
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', sync)
      return () => query.removeEventListener('change', sync)
    }
    // Safari القديم على الآيباد
    query.addListener(sync)
    return () => query.removeListener(sync)
  }, [isModernLayout])

  // تعليقات التصميم في التصميم الحديث: الأمام والخلف (وكل التعليقات) مفتوحة افتراضياً،
  // وكل تعليق يُفتح ويُغلق وحده دون أن يُغلق غيره. نحفظ المُغلَق فقط، فالجديد يبدأ مفتوحاً.
  // التصميم الكلاسيكي يبقى على تعليق واحد مفتوح (expandedCommentId) كما كان.
  const [collapsedCommentIds, setCollapsedCommentIds] = useState<Set<string>>(new Set())

  useEffect(() => {
    setCollapsedCommentIds(new Set())
  }, [initialOrder?.id])

  const isCommentExpanded = (commentId: string) =>
    isModernLayout ? !collapsedCommentIds.has(commentId) : expandedCommentId === commentId

  const toggleCommentExpanded = (commentId: string) => {
    if (!isModernLayout) {
      setExpandedCommentId(expandedCommentId === commentId ? null : commentId)
      return
    }
    setCollapsedCommentIds(prev => {
      const next = new Set(prev)
      if (next.has(commentId)) next.delete(commentId)
      else next.add(commentId)
      return next
    })
  }

  // تحديث ملخص التصميم (تعديل النص/حذف/تسجيل جديد) مع الحفظ المباشر في قاعدة البيانات
  const handleDesignSummaryNotesChange = useCallback((notes: DesignSummaryNote[]) => {
    if (!canManageDesignSummary) return
    setDesignSummaryNotes(notes)
    const orderId = order?.id
    if (!orderId) return

    const saveVersion = ++designSummarySaveVersionRef.current
    setDesignSummarySaveStatus('saving')

    // تسلسل عمليات الحفظ يمنع وصول حفظ قديم بعد تحويل الصوت إلى نص وطمس النص الجديد.
    const saveOperation = designSummarySaveQueueRef.current.then(async () => {
      const result = await updateOrder(orderId, { design_summary_notes: notes })
      if (!result.success) throw new Error(result.error || 'تعذّر حفظ ملخص التصميم')
    })

    designSummarySaveQueueRef.current = saveOperation.catch(() => undefined)
    void saveOperation
      .then(() => {
        if (saveVersion === designSummarySaveVersionRef.current) {
          setDesignSummarySaveStatus('saved')
        }
      })
      .catch((error: unknown) => {
        if (saveVersion === designSummarySaveVersionRef.current) {
          setDesignSummarySaveStatus('error')
        }
        toast.error(error instanceof Error ? error.message : 'تعذّر حفظ ملخص التصميم')
      })
  }, [canManageDesignSummary, order?.id, updateOrder])

  useEffect(() => {
    designSummarySaveVersionRef.current += 1
    setDesignSummarySaveStatus('idle')
  }, [order?.id])

  // حالات تحويل الصورة إلى كرتون
  const [isConvertingToCartoon, setIsConvertingToCartoon] = useState(false)
  const [cartoonImage, setCartoonImage] = useState<string | null>(null)
  const [showCartoonUploadModal, setShowCartoonUploadModal] = useState(false)
  const [cartoonUploadImage, setCartoonUploadImage] = useState<string | null>(null)
  const [cartoonNotes, setCartoonNotes] = useState('')
  const cartoonImageRef = useRef<HTMLDivElement | null>(null)

  const [showWorkerAssignment, setShowWorkerAssignment] = useState(false)

  // حالات تعديل الحالة (للمدير فقط)
  const [showStatusDropdown, setShowStatusDropdown] = useState(false)
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false)
  const [showDeliverWarning, setShowDeliverWarning] = useState(false)
  const statusDropdownRef = useRef<HTMLDivElement>(null)

  const handleStatusChange = async (updates: { status?: 'pending' | 'in_progress' | 'completed' | 'delivered' | 'cancelled'; is_pre_booking?: boolean; needs_review?: boolean; has_alterations?: boolean }) => {
    if (!order) return
    setIsUpdatingStatus(true)
    try {
      await orderService.update(order.id, updates)
      await updateOrder(order.id, updates)
      // تحديث الـ local state مباشرة لتعكس التغيير في الواجهة فوراً
      const base = fullOrder || initialOrder
      if (base) {
        setFullOrder({ ...base, ...updates } as Order)
      }
      toast.success('تم تحديث الحالة')
      setShowStatusDropdown(false)
    } catch {
      toast.error('فشل تحديث الحالة')
    } finally {
      setIsUpdatingStatus(false)
    }
  }

  // طلب التسليم: نافذة الدفعة المتبقية إجبارية عند وجود متبقٍ، وإلا تسليم مباشر
  const requestDeliver = () => {
    if (!order) return
    setShowStatusDropdown(false)
    const price = Number(order.price) || 0
    const paid = Number(order.paid_amount) || 0
    const remaining =
      (order as any).remaining_amount != null
        ? Number((order as any).remaining_amount)
        : Math.max(0, price - paid)
    if (remaining > 0) {
      setShowDeliverWarning(true)
    } else {
      void performDeliver(false)
    }
  }

  // تنفيذ التسليم موحّداً: لقطة العربون + طريقة دفع المتبقي + إرسال «مبلغ الشبكة» تلقائياً
  const performDeliver = async (markAsPaid: boolean, remainingPayment?: RemainingPaymentDetails) => {
    if (!order) return
    setShowDeliverWarning(false)
    setIsUpdatingStatus(true)
    try {
      const base = fullOrder || initialOrder || order
      const updates = buildDeliveryUpdates(base, { markAsPaid, remainingPayment })
      await orderService.update(order.id, updates)
      await updateOrder(order.id, updates)
      setFullOrder({ ...base, ...updates } as Order)
      toast.success('تم تسليم الطلب')
      setShowStatusDropdown(false)
      // إرسال «مبلغ الشبكة فقط» تلقائياً للمحاسبة (للمدير إن كان التلقائي مفعّلاً)
      await autoSendOnDelivery({ ...base, ...updates, id: order.id }, user?.role)
    } catch {
      toast.error('فشل تحديث الحالة')
    } finally {
      setIsUpdatingStatus(false)
    }
  }

  const performSilentOutstandingDelivery = async () => {
    if (!order) return
    setShowDeliverWarning(false)
    setIsUpdatingStatus(true)
    try {
      const base = fullOrder || initialOrder || order
      const updates = buildSilentOutstandingDeliveryUpdates()
      const result = await updateOrder(order.id, updates)
      if (!result.success) throw new Error(result.error)

      setFullOrder({ ...base, ...updates } as Order)
      toast.success('تم تسليم الطلب بصمت مع إبقاء الدفعة المتبقية كما هي')
      setShowStatusDropdown(false)
    } catch {
      toast.error('فشل تحديث الحالة')
    } finally {
      setIsUpdatingStatus(false)
    }
  }

  // إغلاق dropdown عند النقر خارجه
  useEffect(() => {
    if (!showStatusDropdown) return
    const handler = (e: MouseEvent) => {
      if (statusDropdownRef.current && !statusDropdownRef.current.contains(e.target as Node)) {
        setShowStatusDropdown(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [showStatusDropdown])

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const canvasRefs = useRef<Map<string, HTMLCanvasElement>>(new Map())

  // قائمة اللغات المتاحة للترجمة
  const availableLanguages = [
    { code: 'en', name: 'English', nameAr: 'الإنجليزية' },
    { code: 'hi', name: 'Hindi', nameAr: 'الهندية' },
    { code: 'bn', name: 'Bengali', nameAr: 'البنغالية' },
    { code: 'ur', name: 'Urdu', nameAr: 'الأوردو' },
    { code: 'ar', name: 'Arabic', nameAr: 'العربية' }
  ]

  // الحصول على اسم اللغة
  const getLanguageName = (code: string) => {
    const lang = availableLanguages.find(l => l.code === code)
    return lang ? lang.nameAr : code
  }

  // دالة تحويل الصورة إلى كرتون - تفتح modal الاختيار دائماً
  const handleConvertToCartoon = useCallback(async (imageToConvert?: string) => {
    if (imageToConvert) {
      // استدعاء مباشر من modal الاختيار بعد تحديد الصورة
      setIsConvertingToCartoon(true)
      try {
        const response = await fetch('/api/convert-to-cartoon', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...await getAuthHeader() },
          body: JSON.stringify({
            completedImage: imageToConvert,
            ...(cartoonNotes.trim() ? { notes: cartoonNotes.trim() } : {})
          })
        })

        const data = await response.json()
        if (!response.ok) {
          throw new Error(data.error || 'فشل تحويل الصورة')
        }

        const generatedUrl: string = data.imageUrl
        setCartoonImage(generatedUrl)

        // حفظ الصورة في قاعدة البيانات
        if (order) {
          try {
            await orderService.update(order.id, {
              measurements: {
                ...(order.measurements || {}),
                cartoon_image: generatedUrl
              }
            })
            toast.success('تم تحويل الصورة وحفظها بنجاح')
          } catch {
            toast.success('تم تحويل الصورة بنجاح')
          }
        }
      } catch (err) {
        console.error('Cartoon conversion error:', err)
        toast.error(err instanceof Error ? err.message : 'فشل تحويل الصورة إلى كرتون')
      } finally {
        setIsConvertingToCartoon(false)
      }
    } else {
      // فتح modal الاختيار دائماً
      setCartoonUploadImage(null)
      setShowCartoonUploadModal(true)
    }
  }, [order])

  // طباعة صورة الكرتون
  const handlePrintCartoonImage = useCallback((imageUrl: string) => {
    const printWindow = window.open('', '_blank')
    if (!printWindow) {
      toast.error('تعذر فتح نافذة الطباعة')
      return
    }
    const secondPageUrl = `${window.location.origin}/image.png`
    printWindow.document.write(`
      <!DOCTYPE html>
      <html dir="rtl">
        <head>
          <title>طباعة التصميم الكرتوني</title>
          <style>
            * { margin: 0; padding: 0; box-sizing: border-box; }
            body { background: white; }
            .page { display: flex; justify-content: center; align-items: center; width: 100%; height: 100vh; page-break-after: always; }
            .page:last-child { page-break-after: avoid; }
            img { max-width: 100%; max-height: 100vh; object-fit: contain; }
            @media print {
              body { margin: 0; }
              .page { height: 100vh; page-break-after: always; }
              .page:last-child { page-break-after: avoid; }
              img { width: 100%; height: auto; }
            }
          </style>
        </head>
        <body>
          <div class="page"><img id="img1" src="${imageUrl}" /></div>
          <div class="page"><img id="img2" src="${secondPageUrl}" /></div>
          <script>
            var loaded = 0;
            function onImgLoad() { loaded++; if (loaded >= 2) { window.print(); window.close(); } }
            document.getElementById('img1').onload = onImgLoad;
            document.getElementById('img2').onload = onImgLoad;
          </script>
        </body>
      </html>
    `)
    printWindow.document.close()
  }, [])

  // دالة حذف الصورة الكرتونية نهائياً
  const handleDeleteCartoonImage = useCallback(async () => {
    if (!order) return
    setCartoonImage(null)
    try {
      await orderService.update(order.id, {
        measurements: {
          ...(order.measurements || {}),
          cartoon_image: null
        }
      })
      toast.success('تم حذف الصورة الكرتونية')
    } catch {
      toast.error('فشل حذف الصورة')
    }
  }, [order])

  // Fetch full order data when opened with lightweight-loaded order
  // إعادة تهيئة حالة الكرتون عند تغيير الطلب لمنع التسريب بين الطلبات
  useEffect(() => {
    if (initialOrder?.id && initialOrder.id !== prevOrderIdRef.current) {
      prevOrderIdRef.current = initialOrder.id
      setCartoonImage(null)
      setCartoonUploadImage(null)
      setCartoonNotes('')
    }
  }, [initialOrder?.id])

  // (needed for voice_transcriptions, completed_images which aren't in list columns)
  useEffect(() => {
    if (!isOpen || !initialOrder) {
      setFullOrder(null)
      return
    }

    // If measurements is already present, the order is fully loaded
    if (initialOrder.measurements !== undefined) {
      setFullOrder(null)
      return
    }

    let cancelled = false
    orderService.getById(initialOrder.id).then(result => {
      if (!cancelled && result.data) {
        setFullOrder(result.data)
      }
    })

    return () => { cancelled = true }
  }, [isOpen, initialOrder?.id])

  // Fetch measurements separately (lighter than getById - only measurements column)
  // Design comments load from here faster than waiting for the full getById call
  useEffect(() => {
    if (!isOpen || !initialOrder) {
      setMeasurementsData(null)
      setIsMeasurementsLoading(false)
      return
    }

    // If measurements is already present in the order, use it directly
    // but merge in design_comments/image_annotations/image_drawings from their
    // independent columns (migration 30) — raw measurements column lacks them.
    if (initialOrder.measurements !== undefined) {
      const rawMeasurements = (initialOrder.measurements as any) || {}
      const orderAny = initialOrder as any
      const designComments = orderAny.design_comments
      setMeasurementsData({
        ...rawMeasurements,
        saved_design_comments: designComments?.length
          ? designComments
          : (rawMeasurements.saved_design_comments || []),
        image_annotations: orderAny.image_annotations?.length
          ? orderAny.image_annotations
          : (rawMeasurements.image_annotations || []),
        image_drawings: orderAny.image_drawings?.length
          ? orderAny.image_drawings
          : (rawMeasurements.image_drawings || []),
        design_summary_notes: orderAny.design_summary_notes?.length
          ? orderAny.design_summary_notes
          : (rawMeasurements.design_summary_notes || []),
      })
      setIsMeasurementsLoading(false)
      return
    }

    let cancelled = false
    setIsMeasurementsLoading(true)

    orderService.getMeasurements(initialOrder.id)
      .then((result) => {
        if (cancelled || result.error) return
        setMeasurementsData(result.data || {})
      })
      .finally(() => {
        if (!cancelled) setIsMeasurementsLoading(false)
      })

    return () => { cancelled = true }
  }, [isOpen, initialOrder?.id, initialOrder?.measurements])

  // تحديث الملاحظات الصوتية عند وصول بيانات الطلب الكاملة (voice_transcriptions)
  useEffect(() => {
    if (order) {
      const initialVoiceNotes = (order as any).voice_transcriptions && Array.isArray((order as any).voice_transcriptions)
        ? (order as any).voice_transcriptions
        : order.voice_notes?.map((vn, idx) => ({
          id: `vn-${idx}`,
          data: vn,
          timestamp: Date.now()
        })) || []
      setVoiceNotes(initialVoiceNotes)
    }
  }, [order])

  // استخراج تعليقات التصميم من measurementsData (أسرع - يصل قبل fullOrder)
  useEffect(() => {
    if (measurementsData) {
      setSavedDesignComments(measurementsData.saved_design_comments || [])
      setImageAnnotations(measurementsData.image_annotations || [])
      setImageDrawings(measurementsData.image_drawings || [])
      setCustomDesignImage(measurementsData.custom_design_image || null)
      setDesignSummaryNotes(measurementsData.design_summary_notes || [])
      if (measurementsData.cartoon_image) {
        setCartoonImage(measurementsData.cartoon_image)
      }
    } else {
      setSavedDesignComments([])
      setImageAnnotations([])
      setImageDrawings([])
      setCustomDesignImage(null)
      setDesignSummaryNotes([])
    }
  }, [measurementsData])

  // فتح تعليق الأمام تلقائياً للعامل + حفظ design_thumbnail تلقائياً إذا لم يكن موجوداً
  useEffect(() => {
    if (savedDesignComments.length === 0) return

    // فتح تعليق الأمام للعامل
    if (user?.role === 'worker') {
      const frontComment = savedDesignComments.find(
        c => c.view === 'front' || c.title?.startsWith('أمام')
      )
      setExpandedCommentId(frontComment ? frontComment.id : savedDesignComments[0].id)
    }

    // حفظ design_thumbnail إذا لم يكن موجوداً — عمود مستقل (migration 32)
    if (initialOrder && !initialOrder.design_thumbnail) {
      const frontComment = savedDesignComments.find(
        c => c.view === 'front' || c.title?.startsWith('أمام')
      ) || savedDesignComments[0]
      if (frontComment?.compositeImage) {
        const img = new window.Image()
        img.onload = () => {
          const TARGET_HEIGHT = 320
          const ratio = TARGET_HEIGHT / img.height
          const canvas = document.createElement('canvas')
          canvas.width = Math.round(img.width * ratio)
          canvas.height = TARGET_HEIGHT
          const ctx = canvas.getContext('2d')
          if (!ctx) return
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
          const thumbnail = canvas.toDataURL('image/jpeg', 0.55)
          // حفظ الـ thumbnail في عموده المستقل — لا يمس measurements
          if (order) {
            updateOrder(order.id, {
              design_thumbnail: thumbnail
            }).catch(() => {/* تجاهل أخطاء الحفظ الصامت */})
          }
        }
        img.src = frontComment.compositeImage
      }
    }
  }, [savedDesignComments, user?.role])

  // Re-fetch data when the app resumes from background (mobile).
  // On mobile, going to home screen and back can leave the component with
  // stale/empty data if the Supabase token was expired when the original fetch ran.
  useAppResume(() => {
    if (!isOpen || !initialOrder) return
    // Skip if measurements were already present in the initial order
    if (initialOrder.measurements !== undefined) return

    console.log('🔄 OrderModal: re-fetching data after app resume')

    // Re-fetch measurements (lightweight — only the measurements column)
    orderService.getMeasurements(initialOrder.id).then((result) => {
      if (result.data && Object.keys(result.data).length > 0) {
        setMeasurementsData(result.data)
      }
    })

    // Re-fetch full order
    orderService.getById(initialOrder.id).then((result) => {
      if (result.data) {
        setFullOrder(result.data)
      }
    })
  })

  useEffect(() => {
    setShowWorkerAssignment(false)
  }, [isOpen, initialOrder?.id])

  const handleAssignWorker = async (kind: 'cutter' | 'tailor', workerId: string) => {
    if (!order) return
    if (kind === 'tailor' && !order.cutter_id) throw new Error(t('select_cutter_first'))
    const result = await updateOrder(order.id, kind === 'cutter'
      ? (workerId ? { cutter_id: workerId } : { cutter_id: null, worker_id: null })
      : { worker_id: workerId || null })
    if (!result.success || !result.data) {
      throw new Error(result.error || (isArabic ? 'تعذّر حفظ الاختيار' : 'Unable to save assignment'))
    }
    setFullOrder(result.data)
    onOrderUpdated?.(result.data)
    toast.success(kind === 'cutter' && !workerId
      ? (isArabic ? 'تم إلغاء التعيين' : 'Assignment removed')
      : kind === 'cutter' ? t('cutter_saved') : t('worker_updated_successfully'))
  }

  // تشغيل/إيقاف الصوت للتعليق
  const toggleAnnotationAudio = (annotation: ImageAnnotation) => {
    if (!annotation.audioData) return

    if (playingAudioId === annotation.id) {
      // إيقاف الصوت
      if (audioRef.current) {
        audioRef.current.pause()
        audioRef.current = null
      }
      setPlayingAudioId(null)
    } else {
      // إيقاف أي صوت يعمل حالياً
      if (audioRef.current) {
        audioRef.current.pause()
      }

      // تشغيل الصوت الجديد
      const audio = new Audio(annotation.audioData)
      audio.onended = () => setPlayingAudioId(null)
      audio.play()
      audioRef.current = audio
      setPlayingAudioId(annotation.id)
    }
  }

  // ترجمة تعليق التصميم
  const translateAnnotation = async (commentId: string, annotationId: string, targetLang: string) => {
    const comment = savedDesignComments.find(c => c.id === commentId)
    if (!comment) return

    const annotation = comment.annotations.find(a => a.id === annotationId)
    if (!annotation || !annotation.transcription) return

    setTranslatingAnnotationId(annotationId)

    try {
      const response = await fetch('/api/translate-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...await getAuthHeader() },
        body: JSON.stringify({
          text: annotation.transcription,
          targetLanguage: targetLang
        })
      })

      if (!response.ok) throw new Error('Translation failed')

      const data = await response.json()

      // Update the comment with the translated text
      const updatedComments = savedDesignComments.map(c => {
        if (c.id === commentId) {
          return {
            ...c,
            annotations: c.annotations.map(a =>
              a.id === annotationId
                ? { ...a, translatedText: data.translatedText, translationLanguage: targetLang }
                : a
            )
          }
        }
        return c
      })
      setSavedDesignComments(updatedComments)

      // Save to localStorage
      if (user?.id) {
        try {
          const storageKey = `yasmin_annotation_trans_${user.id}_${commentId}_${annotationId}`
          localStorage.setItem(storageKey, JSON.stringify({
            translatedText: data.translatedText,
            translationLanguage: targetLang
          }))
        } catch (e) {
          console.error('Error saving translation:', e)
        }
      }

    } catch (error) {
      console.error('Translation error:', error)
    } finally {
      setTranslatingAnnotationId(null)
    }
  }

  // Load saved design comment translations
  useEffect(() => {
    if (!user?.id || savedDesignComments.length === 0) return

    let hasChanges = false
    const updatedComments = savedDesignComments.map(c => ({
      ...c,
      annotations: c.annotations.map(a => {
        const storageKey = `yasmin_annotation_trans_${user.id}_${c.id}_${a.id}`
        const saved = localStorage.getItem(storageKey)
        if (saved && !a.translatedText) {
          try {
            const parsed = JSON.parse(saved)
            hasChanges = true
            return { ...a, translatedText: parsed.translatedText, translationLanguage: parsed.translationLanguage }
          } catch { return a }
        }
        return a
      })
    }))

    if (hasChanges) {
      setSavedDesignComments(updatedComments)
    }
  }, [user?.id, savedDesignComments.length]) // Use length to avoid loop, assumes comments don't change content deeply without length change often inside modal


  // إغلاق قائمة اللغات عند النقر خارجها
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (showAnnotationLanguageDropdown) {
        const target = event.target as HTMLElement
        if (!target.closest('.annotation-language-dropdown-container')) {
          setShowAnnotationLanguageDropdown(null)
        }
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [showAnnotationLanguageDropdown])

  // دالة لرسم الخطوط على canvas (overlay فوق <img>)
  // ملاحظة: لا نمرر baseImage لأن هذا canvas شفاف فوق عنصر <img>.
  // الممحاة تستخدم destination-out لجعل البكسلات شفافة → الصورة أسفل الـ <img> تظهر بشكل طبيعي.
  // تمرير baseImage كان يسبب ظهور خطوط بيضاء بحدود واضحة لأن eraseWithBaseImage
  // يضيف بكسلات مرئية على الطبقة الشفافة.
  const drawPathsOnCanvas = async (
    canvas: HTMLCanvasElement,
    drawings: DrawingPath[],
    imageSrc: string,
    retryCount: number = 0
  ) => {
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    // تحديث أبعاد canvas لتتوافق مع حجم العرض الفعلي بعد اكتمال التحميل.
    const displayWidth = Math.round(canvas.clientWidth || canvas.parentElement?.clientWidth || 0)
    const displayHeight = Math.round(canvas.clientHeight || canvas.parentElement?.clientHeight || 0)
    if (displayWidth <= 0 || displayHeight <= 0) {
      if (retryCount < 12) {
        setTimeout(() => {
          void drawPathsOnCanvas(canvas, drawings, imageSrc, retryCount + 1)
        }, 50)
      }
      return
    }
    canvas.width = displayWidth
    canvas.height = displayHeight

    // مسح canvas
    ctx.clearRect(0, 0, canvas.width, canvas.height)

    // رسم بدون baseImage: الممحاة تستخدم destination-out (شفافية) بدلاً من clip+redraw
    renderDrawingsOnCanvas(ctx, drawings, canvas.width, canvas.height)
  }

  // رسم الخطوط على canvas للتعليقات القديمة
  useEffect(() => {
    if (!canvasRef.current || imageDrawings.length === 0) return
    const imageSrc = customDesignImage || "/front2.png"
    drawPathsOnCanvas(canvasRef.current, imageDrawings, imageSrc)
  }, [imageDrawings, customDesignImage])

  // رسم الخطوط على canvas للتعليقات المتعددة عند التوسيع
  useEffect(() => {
    if (!expandedCommentId) return

    const comment = savedDesignComments.find(c => c.id === expandedCommentId)
    if (!comment || !comment.drawings || comment.drawings.length === 0) return

    // انتظار قليلاً حتى يتم رسم Canvas في DOM
    const timer = setTimeout(() => {
      const canvas = canvasRefs.current.get(expandedCommentId)
      if (canvas) {
        const imageSrc = resolveCommentImageSrc(comment)
        drawPathsOnCanvas(canvas, comment.drawings || [], imageSrc)
      }
    }, 100)

    return () => clearTimeout(timer)
  }, [expandedCommentId, savedDesignComments, resolveCommentImageSrc])

  if (!order) return null

  const getWorkerName = (workerId?: string | null) => {
    if (!workerId) return t('not_specified')
    const worker = workers.find(w => w.id === workerId)
    return worker ? (worker.user?.full_name || worker.full_name || worker.id) : t('not_specified')
  }

  const getStatusInfo = (status: string) => {
    const statusMap = {
      pending: {
        label: t('pending'),
        color: 'text-yellow-600',
        bgColor: 'bg-yellow-100'
      },
      in_progress: {
        label: t('in_progress'),
        color: 'text-blue-600',
        bgColor: 'bg-blue-100'
      },
      completed: {
        label: t('completed'),
        color: 'text-green-600',
        bgColor: 'bg-green-100'
      },
      delivered: {
        label: t('delivered'),
        color: 'text-purple-600',
        bgColor: 'bg-purple-100'
      },
      cancelled: {
        label: t('cancelled'),
        color: 'text-red-600',
        bgColor: 'bg-red-100'
      }
    }
    return statusMap[status as keyof typeof statusMap] || statusMap.pending
  }

  const formatDate = (dateString: string) => {
    if (!dateString) return ''
    const parsed = parseDateForDisplay(dateString)
    if (!parsed) return dateString
    const day = String(parsed.getDate()).padStart(2, '0')
    const month = String(parsed.getMonth() + 1).padStart(2, '0')
    const year = parsed.getFullYear()
    return `${day}/${month}/${year}`
  }

  // قسم المقاسات: محتواه ثابت لم يتغيّر. في صفحة العمال يصبح قائمة منسدلة ويُعرض أسفل الصفحة،
  // وفي باقي الصفحات يُعرض في مكانه الأصلي كما هو.
  const hasMeasurements =
    (measurementsData || order.measurements) &&
    Object.values(measurementsData || order.measurements || {}).some(val => val !== undefined && val !== '')

  const measurementsSection = hasMeasurements ? (
    <div className={isWorkerView
      ? 'bg-gradient-to-r from-emerald-50 to-teal-50 p-3 sm:p-6 rounded-xl border border-emerald-200 space-y-4 sm:space-y-6'
      : 'space-y-4 sm:space-y-6'}>
      <h3
        className={`text-base sm:text-lg font-bold text-gray-800 flex items-center space-x-2 space-x-reverse ${isWorkerView ? 'cursor-pointer justify-between select-none' : ''}`}
        onClick={isWorkerView ? () => setIsMeasurementsOpen(v => !v) : undefined}
      >
        <span className="flex items-center space-x-2 space-x-reverse">
          <Ruler className="w-4 h-4 sm:w-5 sm:h-5 text-pink-600 flex-shrink-0" />
          <span>
            {t('measurements_cm')}
          </span>
        </span>
        {isWorkerView && (
          <ChevronDown className={`w-5 h-5 text-pink-600 flex-shrink-0 transition-transform duration-300 ${isMeasurementsOpen ? 'rotate-180' : ''}`} />
        )}
      </h3>

      {(!isWorkerView || isMeasurementsOpen) && (
        <>
          {/* المقاسات الرقمية */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
            {MEASUREMENT_ORDER.filter(key => key !== 'additional_notes').map((key) => {
              const value = (measurementsData || order.measurements as any)?.[key]
              if (!value) return null

              return (
                <div key={key} className="bg-gradient-to-br from-pink-50 to-purple-50 p-3 rounded-lg text-center border border-pink-100">
                  <p className="text-xs sm:text-sm text-gray-600 mb-1">
                    {getMeasurementLabelWithSymbol(key as any)}
                  </p>
                  <p className="text-base sm:text-lg font-bold text-gray-800">{value}</p>
                </div>
              )
            })}
          </div>

          {/* مقاسات إضافية */}
          {(measurementsData || order.measurements as any)?.additional_notes && (
            <div className="space-y-2">
              <h4 className="text-sm sm:text-base font-semibold text-gray-700 border-b border-pink-200 pb-2">
                {t('measurement_additional_notes')}
              </h4>
              <div className="bg-gradient-to-br from-blue-50 to-indigo-50 p-4 rounded-lg border border-blue-100">
                <p className="text-sm sm:text-base text-gray-700 whitespace-pre-wrap">
                  {(measurementsData || order.measurements as any)?.additional_notes}
                </p>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  ) : null

  // ── أجزاء مشتركة بين التصميم الكلاسيكي والتصميم الحديث (نفس المحتوى ونفس الصلاحيات) ──

  // قائمة تغيير الحالة — تُعرض لمن يملك «تعديل الطلب»
  const statusDropdownMenu = showStatusDropdown ? (
    <div className="absolute right-0 top-full mt-1 z-50 bg-white border border-gray-200 rounded-xl shadow-xl min-w-[180px] overflow-hidden">
      {/* الحالات الأساسية */}
      <div className="px-3 py-1.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wide border-b border-gray-100">
        الحالة الأساسية
      </div>
      {([
        { value: 'pending'     as const, label: 'في الانتظار', color: 'text-yellow-700', bg: 'hover:bg-yellow-50' },
        { value: 'in_progress' as const, label: 'قيد التنفيذ', color: 'text-blue-700',   bg: 'hover:bg-blue-50'   },
        { value: 'completed'   as const, label: 'مكتمل',        color: 'text-green-700',  bg: 'hover:bg-green-50'  },
        { value: 'delivered'   as const, label: 'تم التسليم',   color: 'text-purple-700', bg: 'hover:bg-purple-50' },
      ] as const).map(s => (
        <button
          key={s.value}
          onClick={() => s.value === 'delivered' ? requestDeliver() : handleStatusChange({ status: s.value })}
          className={`w-full text-right px-3 py-2 text-sm ${s.color} ${s.bg} flex items-center gap-2 transition-colors`}
        >
          {order.status === s.value && <CheckCircle className="w-3.5 h-3.5 flex-shrink-0" />}
          <span className={order.status === s.value ? 'font-bold' : ''}>{s.label}</span>
        </button>
      ))}

      {/* الحالات الإضافية */}
      <div className="px-3 py-1.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wide border-t border-b border-gray-100 mt-1">
        حالات إضافية
      </div>
      <button
        onClick={() => handleStatusChange({ is_pre_booking: !(order as any).is_pre_booking })}
        className="w-full text-right px-3 py-2 text-sm text-indigo-700 hover:bg-indigo-50 flex items-center gap-2 transition-colors"
      >
        {(order as any).is_pre_booking && <CheckCircle className="w-3.5 h-3.5 flex-shrink-0" />}
        <span className={(order as any).is_pre_booking ? 'font-bold' : ''}>
          حجز مسبق {(order as any).is_pre_booking ? '✓' : ''}
        </span>
      </button>
      <button
        onClick={() => handleStatusChange({ needs_review: !(order as any).needs_review })}
        className="w-full text-right px-3 py-2 text-sm text-orange-700 hover:bg-orange-50 flex items-center gap-2 transition-colors"
      >
        {(order as any).needs_review && <CheckCircle className="w-3.5 h-3.5 flex-shrink-0" />}
        <span className={(order as any).needs_review ? 'font-bold' : ''}>
          يحتاج مراجعة {(order as any).needs_review ? '✓' : ''}
        </span>
      </button>
      <button
        onClick={() => handleStatusChange({ has_alterations: !(order as any).has_alterations })}
        className="w-full text-right px-3 py-2 text-sm text-purple-700 hover:bg-purple-50 flex items-center gap-2 transition-colors"
      >
        {(order as any).has_alterations && <CheckCircle className="w-3.5 h-3.5 flex-shrink-0" />}
        <span className={(order as any).has_alterations ? 'font-bold' : ''}>
          تعديل {(order as any).has_alterations ? '✓' : ''}
        </span>
      </button>
    </div>
  ) : null

  // زر التبديل للهندية — يظهر فقط إذا وُجدت ترجمة هندية محفوظة
  const designCommentsHindiToggle = savedDesignComments.some(c => c.annotations?.some((a: any) => a.hindiText)) ? (
    <button
      onClick={() => {
        setShowHindiComments(!showHindiComments)
        setShowHindiSummary(!showHindiComments)
      }}
      className={`text-xs px-3 py-1 rounded-full border transition-colors font-medium ${
        showHindiComments
          ? 'bg-orange-500 text-white border-orange-500'
          : 'bg-orange-50 text-orange-700 border-orange-300 hover:bg-orange-100'
      }`}
      title={showHindiComments ? 'عرض النسخة العربية' : 'عرض النسخة الهندية'}
    >
      {showHindiComments ? 'العربية' : 'हिंदी में'}
    </button>
  ) : null

  // قائمة تعليقات التصميم (البنية الجديدة المتعددة + توافق البيانات القديمة)
  // في التصميم الحديث تُعرض تعليقات الأمام والخلف جنباً إلى جنب على الآيباد والشاشات الأكبر.
  const designCommentsBody = (
    <>
      {/* عرض التعليقات المتعددة المحفوظة */}
      {savedDesignComments.length > 0 && (
        <div className={isModernLayout && savedDesignComments.length > 1 ? 'grid items-start gap-3 md:grid-cols-2' : 'space-y-4'}>
          {savedDesignComments.map((comment, commentIndex) => (
            <div
              key={comment.id}
              className="bg-white rounded-xl border-2 border-pink-100 overflow-hidden"
            >
              {/* رأس التعليق */}
              <button
                onClick={() => toggleCommentExpanded(comment.id)}
                aria-expanded={isCommentExpanded(comment.id)}
                className="w-full flex items-center justify-between p-4 bg-gradient-to-r from-pink-50 to-purple-50 hover:from-pink-100 hover:to-purple-100 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 bg-pink-500 rounded-full flex items-center justify-center text-white font-bold">
                    {commentIndex + 1}
                  </div>
                  <span className="font-medium text-gray-800">
                    {comment.title
                      ? comment.title.replace(/^أمام/, t('view_front')).replace(/^خلف/, t('view_back'))
                      : `${t('comment_default_title')} ${commentIndex + 1}`}
                  </span>
                </div>
                <motion.div
                  animate={{ rotate: isCommentExpanded(comment.id) ? 180 : 0 }}
                  transition={{ duration: 0.2 }}
                >
                  <svg className="w-5 h-5 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </motion.div>
              </button>

              {/* محتوى التعليق */}
              <AnimatePresence>
                {isCommentExpanded(comment.id) && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.3 }}
                    className="overflow-hidden"
                  >
                    <div className="p-4 space-y-4">
                      {/* الصورة مع العلامات والرسومات */}
                      <div className="relative rounded-xl overflow-hidden border border-pink-200">
                        {/* إذا وجدت صورة مركّبة محفوظة، نعرضها مباشرة */}
                        {/* في وضع الهندية: نعرض compositeImageHi إذا وجدت */}
                        {(showHindiComments && (comment as any).compositeImageHi) ? (
                          <img
                            src={(comment as any).compositeImageHi}
                            alt={`${t('design_image_alt')} ${comment.title ? comment.title.replace(/^أمام/, t('view_front')).replace(/^خلف/, t('view_back')) : `${t('comment_default_title')} ${commentIndex + 1}`} (हिंदी)`}
                            className="w-full h-auto cursor-pointer"
                            onClick={() => openLightbox(0, [(comment as any).compositeImageHi])}
                          />
                        ) : comment.compositeImage ? (
                          <img
                            src={comment.compositeImage}
                            alt={`${t('design_image_alt')} ${comment.title ? comment.title.replace(/^أمام/, t('view_front')).replace(/^خلف/, t('view_back')) : `${t('comment_default_title')} ${commentIndex + 1}`}`}
                            className="w-full h-auto cursor-pointer"
                            onClick={() => openLightbox(0, [comment.compositeImage!])}
                          />
                        ) : (
                          <>
                            <img
                              src={resolveCommentImageSrc(comment)}
                              alt={`${t('design_image_alt')} ${comment.title ? comment.title.replace(/^أمام/, t('view_front')).replace(/^خلف/, t('view_back')) : `${t('comment_default_title')} ${commentIndex + 1}`}`}
                              className="w-full h-auto cursor-pointer"
                              onClick={() => openLightbox(0, [resolveCommentImageSrc(comment)])}
                              onLoad={() => {
                                const canvas = canvasRefs.current.get(comment.id)
                                if (canvas && comment.drawings && comment.drawings.length > 0) {
                                  const imageSrc = resolveCommentImageSrc(comment)
                                  void drawPathsOnCanvas(canvas, comment.drawings, imageSrc)
                                }
                              }}
                            />
                            {/* طبقة الرسومات - فقط إذا لم توجد صورة مركّبة */}
                            {comment.drawings && comment.drawings.length > 0 && (
                              <canvas
                                ref={(el) => {
                                  if (el) {
                                    canvasRefs.current.set(comment.id, el)
                                    // رسم الخطوط مباشرة عند تعيين الـ ref
                                    const imageSrc = resolveCommentImageSrc(comment)
                                    drawPathsOnCanvas(el, comment.drawings || [], imageSrc)
                                  }
                                }}
                                className="absolute inset-0 w-full h-full pointer-events-none"
                              />
                            )}
                            {/* علامات التعليقات - فقط إذا لم توجد صورة مركّبة */}
                            {comment.annotations?.map((annotation, idx) => (
                              <div
                                key={annotation.id}
                                className="absolute transform -translate-x-1/2 -translate-y-1/2"
                                style={{ left: `${annotation.x}%`, top: `${annotation.y}%` }}
                              >
                                <div className="w-6 h-6 bg-pink-500 rounded-full flex items-center justify-center text-white text-xs font-bold shadow-lg border-2 border-white">
                                  {idx + 1}
                                </div>
                              </div>
                            ))}
                          </>
                        )}
                      </div>

                      {/* قائمة التعليقات الصوتية */}
                      {comment.annotations && comment.annotations.length > 0 && (
                        <div className="bg-gray-50 rounded-lg p-3 border border-gray-200" style={{ overflow: 'visible' }}>
                          <h4 className="text-sm font-medium text-gray-700 mb-2">
                            {t('annotations_count', { count: comment.annotations.length })}
                          </h4>
                          <div className="space-y-2" style={{ overflow: 'visible' }}>
                            {comment.annotations.map((annotation, idx) => (
                              <div
                                key={annotation.id}
                                className="bg-white rounded-lg p-2 border border-gray-100 relative"
                                style={{ overflow: 'visible' }}
                              >
                                <div className="flex items-start gap-2">
                                  <div className="w-5 h-5 bg-pink-500 rounded-full flex items-center justify-center text-white text-xs font-bold flex-shrink-0">
                                    {idx + 1}
                                  </div>
                                  <div className="flex-1 min-w-0">
                                    {showHindiComments && (annotation as any).hindiText ? (
                                      <p className="text-gray-700 mb-1" dir="ltr" style={{ fontSize: '0.74rem', lineHeight: 1.5 }}>{(annotation as any).hindiText}</p>
                                    ) : annotation.transcription ? (
                                      <p className="text-sm text-gray-700 mb-1 break-words" dir="rtl">{annotation.transcription.split(/<end>|\n/gi).filter(s => s.trim()).map((line, i) => (<span key={i}>{i > 0 && <br />}{line.trim()}</span>))}</p>
                                    ) : null}
                                  </div>
                                  {/* أزرار التحكم */}
                                  <div className="flex items-center gap-1 flex-shrink-0">
                                    {/* زر تشغيل الصوت */}
                                    {annotation.audioData && (
                                      <button
                                        onClick={() => toggleAnnotationAudio(annotation)}
                                        className={`p-1.5 rounded transition-colors ${playingAudioId === annotation.id
                                          ? 'bg-green-500 text-white'
                                          : 'text-green-600 hover:bg-green-50'
                                          }`}
                                        title={playingAudioId === annotation.id ? t('stop_audio') : t('play_audio')}
                                      >
                                        {playingAudioId === annotation.id ? (
                                          <Pause className="w-4 h-4" />
                                        ) : (
                                          <Play className="w-4 h-4" />
                                        )}
                                      </button>
                                    )}
                                    {/* زر الترجمة مع dropdown */}
                                    {annotation.transcription && (
                                      <div className="relative annotation-language-dropdown-container">
                                        <button
                                          type="button"
                                          onClick={() => setShowAnnotationLanguageDropdown(
                                            showAnnotationLanguageDropdown === annotation.id ? null : annotation.id
                                          )}
                                          disabled={translatingAnnotationId === annotation.id}
                                          className="p-1.5 text-purple-600 hover:bg-purple-50 rounded transition-colors disabled:opacity-50 flex items-center gap-0.5"
                                          title={t('translate')}
                                        >
                                          {translatingAnnotationId === annotation.id ? (
                                            <Loader2 className="w-4 h-4 animate-spin" />
                                          ) : (
                                            <>
                                              <Languages className="w-4 h-4" />
                                              <ChevronDown className="w-3 h-3" />
                                            </>
                                          )}
                                        </button>
                                        <AnimatePresence>
                                          {showAnnotationLanguageDropdown === annotation.id && (
                                            <motion.div
                                              initial={{ opacity: 0, y: -5, scale: 0.95 }}
                                              animate={{ opacity: 1, y: 0, scale: 1 }}
                                              exit={{ opacity: 0, y: -5, scale: 0.95 }}
                                              transition={{ duration: 0.15 }}
                                              className="absolute left-0 top-full mt-1 bg-white border border-gray-200 rounded-lg shadow-xl z-[9999] min-w-[140px] overflow-hidden"
                                            >
                                              {availableLanguages.map((lang) => (
                                                <button
                                                  key={lang.code}
                                                  type="button"
                                                  onClick={() => {
                                                    translateAnnotation(comment.id, annotation.id, lang.code)
                                                    setShowAnnotationLanguageDropdown(null)
                                                  }}
                                                  className={`w-full px-3 py-2 text-right text-sm hover:bg-purple-50 transition-colors ${annotation.translationLanguage === lang.code
                                                    ? 'bg-purple-100 text-purple-700 font-semibold'
                                                    : 'text-gray-700'
                                                    }`}
                                                >
                                                  <div className="flex items-center justify-between gap-2">
                                                    <span className="text-xs text-gray-500">{lang.name}</span>
                                                    <span>{lang.nameAr}</span>
                                                  </div>
                                                </button>
                                              ))}
                                            </motion.div>
                                          )}
                                        </AnimatePresence>
                                      </div>
                                    )}
                                  </div>
                                </div>
                                {/* عرض الترجمة في صندوق بنفسجي */}
                                {annotation.translatedText && (
                                  <div className="mt-2 bg-purple-50 border border-purple-200 rounded-lg p-2 mr-7">
                                    <p className="text-xs text-purple-600 font-medium mb-0.5 flex items-center gap-1">
                                      <Languages className="w-3 h-3" />
                                      {t('translation_label')} ({getLanguageName(annotation.translationLanguage || 'en')})
                                    </p>
                                    <p className="text-sm text-gray-600" dir="auto">
                                      {annotation.translatedText.split(/<end>|\n/gi).filter(s => s.trim()).map((line, i) => (<span key={i}>{i > 0 && <br />}{line.trim()}</span>))}
                                    </p>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          ))}
        </div>
      )}

      {/* عرض التعليق الحالي (للتوافق مع البيانات القديمة) */}
      {savedDesignComments.length === 0 && (imageAnnotations.length > 0 || imageDrawings.length > 0 || customDesignImage) && (
        <>
          <div className="relative rounded-xl overflow-hidden border-2 border-pink-200 bg-white">
            <div className="relative">
              <img
                src={customDesignImage || "/front2.png"}
                alt={t('design_image_alt')}
                className="w-full h-auto"
                onClick={() => openLightbox(0, [customDesignImage || "/front2.png"])}
                onLoad={() => {
                  if (canvasRef.current && imageDrawings.length > 0) {
                    const imageSrc = customDesignImage || "/front2.png"
                    void drawPathsOnCanvas(canvasRef.current, imageDrawings, imageSrc)
                  }
                }}
                style={{ cursor: 'pointer' }}
              />
              {imageDrawings.length > 0 && (
                <canvas
                  ref={canvasRef}
                  className="absolute inset-0 w-full h-full pointer-events-none"
                />
              )}
              {imageAnnotations.map((annotation, index) => (
                <div
                  key={annotation.id}
                  className="absolute transform -translate-x-1/2 -translate-y-1/2"
                  style={{ left: `${annotation.x}%`, top: `${annotation.y}%` }}
                >
                  <div className="w-6 h-6 bg-pink-500 rounded-full flex items-center justify-center text-white text-xs font-bold shadow-lg border-2 border-white">
                    {index + 1}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {imageAnnotations.length > 0 && (
            <div className="bg-gray-50 rounded-lg p-4 border border-gray-200" style={{ overflow: 'visible' }}>
              <h4 className="text-sm font-medium text-gray-700 mb-3">
                {t('annotations_count', { count: imageAnnotations.length })}
              </h4>
              <div className="space-y-3" style={{ overflow: 'visible' }}>
                {imageAnnotations.map((annotation, index) => (
                  <div
                    key={annotation.id}
                    className="bg-white rounded-lg p-3 border border-gray-100 relative"
                    style={{ overflow: 'visible' }}
                  >
                    <div className="flex items-start gap-3">
                      <div className="w-6 h-6 bg-pink-500 rounded-full flex items-center justify-center text-white text-xs font-bold flex-shrink-0">
                        {index + 1}
                      </div>
                      <div className="flex-1 min-w-0">
                        {annotation.transcription && (
                          <p className="text-sm text-gray-700 mb-2 break-words" dir="rtl">{annotation.transcription.split(/<end>|\n/gi).filter(s => s.trim()).map((line, i) => (<span key={i}>{i > 0 && <br />}{line.trim()}</span>))}</p>
                        )}
                        {!annotation.transcription && !annotation.audioData && (
                          <p className="text-sm text-gray-400 italic">{t('marker_without_comment')}</p>
                        )}
                      </div>
                      {/* أزرار التحكم */}
                      <div className="flex items-center gap-1 flex-shrink-0">
                        {/* زر تشغيل الصوت */}
                        {annotation.audioData && (
                          <button
                            onClick={() => toggleAnnotationAudio(annotation)}
                            className={`p-1.5 rounded transition-colors ${playingAudioId === annotation.id
                              ? 'bg-green-500 text-white'
                              : 'text-green-600 hover:bg-green-50'
                              }`}
                            title={playingAudioId === annotation.id ? t('stop_audio') : t('play_audio')}
                          >
                            {playingAudioId === annotation.id ? (
                              <Pause className="w-4 h-4" />
                            ) : (
                              <Play className="w-4 h-4" />
                            )}
                          </button>
                        )}
                        {/* زر الترجمة مع dropdown */}
                        {annotation.transcription && (
                          <div className="relative annotation-language-dropdown-container">
                            <button
                              type="button"
                              onClick={() => setShowAnnotationLanguageDropdown(
                                showAnnotationLanguageDropdown === annotation.id ? null : annotation.id
                              )}
                              disabled={translatingAnnotationId === annotation.id}
                              className="p-1.5 text-purple-600 hover:bg-purple-50 rounded transition-colors disabled:opacity-50 flex items-center gap-0.5"
                              title={t('translate')}
                            >
                              {translatingAnnotationId === annotation.id ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                              ) : (
                                <>
                                  <Languages className="w-4 h-4" />
                                  <ChevronDown className="w-3 h-3" />
                                </>
                              )}
                            </button>
                            <AnimatePresence>
                              {showAnnotationLanguageDropdown === annotation.id && (
                                <motion.div
                                  initial={{ opacity: 0, y: -5, scale: 0.95 }}
                                  animate={{ opacity: 1, y: 0, scale: 1 }}
                                  exit={{ opacity: 0, y: -5, scale: 0.95 }}
                                  transition={{ duration: 0.15 }}
                                  className="absolute left-0 top-full mt-1 bg-white border border-gray-200 rounded-lg shadow-xl z-[9999] min-w-[140px] overflow-hidden"
                                >
                                  {availableLanguages.map((lang) => (
                                    <button
                                      key={lang.code}
                                      type="button"
                                      onClick={async () => {
                                        setShowAnnotationLanguageDropdown(null)
                                        setTranslatingAnnotationId(annotation.id)
                                        try {
                                          const response = await fetch('/api/translate', {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json' },
                                            body: JSON.stringify({
                                              text: annotation.transcription,
                                              targetLanguage: lang.code
                                            })
                                          })
                                          if (response.ok) {
                                            const data = await response.json()
                                            setImageAnnotations(prev => prev.map(a =>
                                              a.id === annotation.id
                                                ? { ...a, translatedText: data.translatedText, translationLanguage: lang.code }
                                                : a
                                            ))
                                          }
                                        } catch (error) {
                                          console.error('Translation error:', error)
                                        } finally {
                                          setTranslatingAnnotationId(null)
                                        }
                                      }}
                                      className={`w-full px-3 py-2 text-right text-sm hover:bg-purple-50 transition-colors ${annotation.translationLanguage === lang.code
                                        ? 'bg-purple-100 text-purple-700 font-semibold'
                                        : 'text-gray-700'
                                        }`}
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="text-xs text-gray-500">{lang.name}</span>
                                        <span>{lang.nameAr}</span>
                                      </div>
                                    </button>
                                  ))}
                                </motion.div>
                              )}
                            </AnimatePresence>
                          </div>
                        )}
                      </div>
                    </div>
                    {/* عرض الترجمة في صندوق بنفسجي */}
                    {annotation.translatedText && (
                      <div className="mt-2 bg-purple-50 border border-purple-200 rounded-lg p-2 mr-9">
                        <p className="text-xs text-purple-600 font-medium mb-0.5 flex items-center gap-1">
                          <Languages className="w-3 h-3" />
                          {t('translation_label')} ({getLanguageName(annotation.translationLanguage || 'en')})
                        </p>
                        <p className="text-sm text-gray-600" dir="auto">
                          {annotation.translatedText.split(/<end>|\n/gi).filter(s => s.trim()).map((line, i) => (<span key={i}>{i > 0 && <br />}{line.trim()}</span>))}
                        </p>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </>
  )

  // بطاقة الصورة الكرتونية المولدة
  const cartoonResultBody = cartoonImage ? (
    <div className="bg-purple-50 p-4 rounded-xl border border-purple-200 space-y-3">
      <div ref={cartoonImageRef} className="relative rounded-lg overflow-hidden border border-purple-300">
        <img
          src={cartoonImage}
          alt={t('cartoon_design')}
          className="w-full object-contain max-h-[500px] cursor-pointer hover:opacity-95 transition-opacity"
          onClick={() => openLightbox(0, [cartoonImage])}
        />
        {/* زر الطباعة فوق الصورة */}
        <button
          onClick={() => handlePrintCartoonImage(cartoonImage)}
          className="absolute top-3 right-3 flex items-center gap-1.5 px-3 py-1.5 bg-white/90 hover:bg-white text-purple-700 rounded-lg text-sm font-medium shadow-md border border-purple-200 transition-all duration-200"
          title={t('print_image')}
        >
          <PrinterIcon className="w-4 h-4" />
          <span>{t('print')}</span>
        </button>
      </div>
      {/* ملاحظات للإعادة */}
      <div className="space-y-1">
        <label className="text-xs font-medium text-gray-500 flex items-center gap-1">
          <MessageSquare className="w-3 h-3" />
          ملاحظات للذكاء الاصطناعي
          <span className="font-normal text-gray-400">(اختياري)</span>
        </label>
        <textarea
          value={cartoonNotes}
          onChange={e => setCartoonNotes(e.target.value)}
          placeholder="مثال: ركّز على تفاصيل التطريز، الفستان باللون الأزرق..."
          rows={2}
          className="w-full px-3 py-2 text-sm border border-purple-200 rounded-xl resize-none focus:outline-none focus:ring-2 focus:ring-purple-300 focus:border-transparent placeholder-gray-400 bg-white"
        />
      </div>
      <div className="flex gap-2 flex-wrap">
        <button
          onClick={() => handleConvertToCartoon()}
          disabled={isConvertingToCartoon}
          className="flex items-center gap-1.5 px-3 py-1.5 bg-purple-100 hover:bg-purple-200 text-purple-700 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
        >
          {isConvertingToCartoon ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
          <span>{t('regenerate')}</span>
        </button>
        <button
          onClick={() => {
            const a = document.createElement('a')
            a.href = cartoonImage
            a.download = `cartoon-${order?.client_name || 'design'}-${Date.now()}.png`
            a.click()
          }}
          className="flex items-center gap-1.5 px-3 py-1.5 bg-green-50 hover:bg-green-100 text-green-700 rounded-lg text-sm font-medium border border-green-200 transition-colors"
        >
          <Download className="w-4 h-4" />
          <span>تحميل</span>
        </button>
        <button
          onClick={() => handlePrintCartoonImage(cartoonImage)}
          className="flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-gray-50 text-gray-700 rounded-lg text-sm font-medium border border-gray-200 transition-colors"
        >
          <Printer className="w-4 h-4" />
          <span>{t('print')}</span>
        </button>
        <button
          onClick={handleDeleteCartoonImage}
          className="flex items-center gap-1.5 px-3 py-1.5 bg-red-50 hover:bg-red-100 text-red-600 rounded-lg text-sm font-medium border border-red-200 transition-colors"
        >
          <Trash2 className="w-4 h-4" />
          <span>{t('delete')}</span>
        </button>
      </div>
    </div>
  ) : null

  // ==========================================================================
  // التصميم الحديث (layout="modern") — نفس الصلاحيات حرفياً:
  // • السعر/المدفوع/المتبقي/المصروفات: لمن يملك صلاحية «الأسعار والدفعات»
  // • تغيير الحالة: للمدير فقط — والباقي يرون الحالة دون تعديل
  // • الطباعة: للمدير ومدير الورشة — اختيار العمال: canEditAssignment
  // • سبب خطأ التعديل: للمدير فقط — تسجيل ملخص التصميم: مدير الورشة فقط
  // • موعد التسليم المعروض هو due_date الداخلي؛ customer_due_date لا يظهر هنا أبداً
  // ==========================================================================
  const renderModernPanel = () => {
    const statusInfo = getStatusInfo(order.status)
    const isAdmin = canEditOrder
    const canPrint = canManageWorkflow
    // رقم الهاتف ظاهر للجميع كما كان؛ تحويله لزر اتصال مباشر لمن يدير سير الطلب.
    const canCallClient = canManageWorkflow

    // ── الشارات الإضافية (نفس الشارات الظاهرة سابقاً لكل الأدوار) ──
    const flagChips: Array<{ key: string; label: string; className: string }> = []
    if (order.is_pre_booking) flagChips.push({ key: 'pre', label: isArabic ? 'حجز مسبق' : 'Pre-booking', className: 'border-indigo-200 bg-indigo-50 text-indigo-700' })
    if (order.needs_review) flagChips.push({ key: 'review', label: isArabic ? 'يحتاج مراجعة' : 'Needs review', className: 'border-orange-200 bg-orange-50 text-orange-700' })
    if (order.is_urgent) flagChips.push({ key: 'urgent', label: isArabic ? '⚡ مستعجل' : '⚡ Urgent', className: 'border-orange-300 bg-orange-100 text-orange-800' })
    if (order.has_alterations) {
      flagChips.push({
        key: 'alterations',
        label: `${isArabic ? 'تعديل' : 'Alteration'}${order.alteration_count > 1 ? ` (${order.alteration_count})` : ''}`,
        className: 'border-purple-200 bg-purple-50 text-purple-700',
      })
    }
    if (order.has_shak_work === true) {
      flagChips.push({ key: 'shak', label: `${isArabic ? 'شك' : 'Shak'}${order.shak_completed ? ' ✓' : ''}`, className: 'border-indigo-200 bg-white text-indigo-700' })
    }
    // نفس شارة بطاقة «الطلبات المسلّمة» الظاهرة لكل من يدخلها (المبلغ نفسه للمدير فقط في قسم الدفع)
    if (order.status === 'delivered' && order.delivered_with_outstanding_balance === true) {
      flagChips.push({ key: 'silent', label: isArabic ? 'تسليم صامت' : 'Silent delivery', className: 'border-amber-200 bg-amber-50 text-amber-800' })
    }

    // ── المواعيد: البروفا الأولى ← البروفا الثانية ← التسليم ──
    const milestones = [
      order.proof_delivery_date
        ? {
            key: 'proof',
            label: order.has_second_proof ? (isArabic ? 'البروفا الأولى' : 'First proof') : (isArabic ? 'البروفا' : 'Proof'),
            value: order.proof_delivery_date,
            dotClass: 'bg-amber-400',
            isDeadline: false,
          }
        : null,
      order.has_second_proof && order.due_date
        ? { key: 'second-proof', label: isArabic ? 'البروفا الثانية' : 'Second proof', value: getSecondProofDate(order), dotClass: 'bg-emerald-500', isDeadline: false }
        : null,
      order.due_date
        ? { key: 'due', label: isArabic ? 'التسليم' : 'Delivery', value: order.due_date, dotClass: 'bg-pink-500', isDeadline: true }
        : null,
    ]
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .map(item => ({ ...item, info: getModernMilestoneInfo(item.value, order.status, item.isDeadline, isArabic) }))
      .filter(item => Boolean(item.info.date))
    // الطلب المسلَّم: تاريخ التسليم الفعلي (نفس مصدر بطاقة «الطلبات المسلّمة»: وقت إشعار التسليم ثم delivery_date)
    const actualDeliveryDate = order.status === 'delivered'
      ? (order.delivery_notified_at
          ? formatAlterationTimestampDate(order.delivery_notified_at)
          : formatAlterationDate(order.delivery_date))
      : ''
    if (actualDeliveryDate) {
      milestones.push({
        key: 'delivered',
        label: isArabic ? 'سُلّم فعلياً' : 'Delivered on',
        value: order.delivery_notified_at || order.delivery_date || '',
        dotClass: 'bg-violet-500',
        isDeadline: false,
        info: {
          kind: 'closed',
          date: actualDeliveryDate,
          relative: '',
          tone: 'border-violet-200 bg-violet-50 text-violet-800',
        },
      })
    }
    const nextMilestoneKey = milestones.find(item => UPCOMING_MILESTONE_KINDS.includes(item.info.kind))?.key
    const milestoneGridCols = milestones.length === 3 ? 'grid-cols-3' : milestones.length === 1 ? 'grid-cols-1' : 'grid-cols-2'

    const statusControl = isAdmin ? (
      <div className="relative" ref={statusDropdownRef}>
        <button
          type="button"
          onClick={() => setShowStatusDropdown(v => !v)}
          disabled={isUpdatingStatus}
          aria-haspopup="menu"
          aria-expanded={showStatusDropdown}
          className={`inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-sm font-extrabold transition hover:opacity-80 ${statusInfo.bgColor} ${statusInfo.color}`}
        >
          {isUpdatingStatus ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <span className="h-2 w-2 rounded-full bg-current opacity-70" aria-hidden />}
          {statusInfo.label}
          <ChevronDown className="h-3.5 w-3.5 opacity-70" />
        </button>
        {statusDropdownMenu}
      </div>
    ) : (
      <span className={`inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-sm font-extrabold ${statusInfo.bgColor} ${statusInfo.color}`}>
        <span className="h-2 w-2 rounded-full bg-current opacity-70" aria-hidden />
        {statusInfo.label}
      </span>
    )

    const heroSection = (
      <section className="rounded-2xl border border-pink-100 bg-gradient-to-br from-pink-50/80 via-white to-purple-50/60 p-3 shadow-sm sm:p-4">
        <div className="flex flex-wrap items-center gap-1.5">
          {statusControl}
          {flagChips.map(chip => (
            <span key={chip.key} className={`inline-flex min-h-8 items-center rounded-full border px-2.5 text-xs font-bold ${chip.className}`}>
              {chip.label}
            </span>
          ))}
        </div>
        {milestones.length > 0 ? (
          <div className={`mt-3 grid gap-2 sm:flex sm:flex-wrap ${milestoneGridCols}`}>
            {milestones.map(item => (
              <ModernMilestoneTile
                key={item.key}
                label={item.label}
                dotClass={item.dotClass}
                date={item.info.date}
                relative={item.info.relative}
                tone={item.info.tone}
                isNext={item.key === nextMilestoneKey}
              />
            ))}
          </div>
        ) : null}
      </section>
    )

    // ── معلومات الطلب + العمال (تُطوى للعمال كما كانت) ──
    const description = order.description?.trim()
    // العمال في خانة صغيرة بجانب «تاريخ استلام الطلب» وبنفس حجمها.
    // إن وُجد الهاتف أو القماش وحده يأخذ السطر كاملاً، حتى تبقى خانتا الاستلام والعمال متجاورتين.
    const showClientPhone = Boolean(order.client_phone) && !hideClientPhone
    const topDetailCount = (showClientPhone ? 1 : 0) + (order.fabric ? 1 : 0)
    const topDetailSpan = topDetailCount === 1 && order.order_received_date ? 'col-span-2' : ''
    const tailorName = getWorkerName(order.worker_id)
    const cutterName = order.cutter_name || t('not_specified')
    const shakFinishedAt = order.shak_completed && order.shak_completed_at
      ? formatGregorianDateTime(order.shak_completed_at, isArabic ? 'ar-SA-u-nu-latn' : 'en-GB', { timeZone: 'Asia/Riyadh' })
      : ''
    const workersTile = (
      <div className="min-w-0 rounded-xl bg-slate-50 px-3 py-2">
        <dt className="flex items-center justify-between gap-1 text-[11px] font-bold text-slate-500">
          <span className="flex min-w-0 items-center gap-1 whitespace-nowrap">
            <UserCheck className="h-3 w-3" />
            {t('workers')}
            <OrderTakerLabel name={order.taken_by} isArabic={isArabic} compact />
          </span>
          {canEditAssignment ? (
            <button
              type="button"
              onClick={() => setShowWorkerAssignment(true)}
              className="-my-1 -me-1.5 shrink-0 rounded-md px-1.5 py-1 text-[11px] font-bold text-pink-700 transition-colors hover:bg-pink-100"
              aria-label={isArabic ? 'اختيار العمال' : 'Assign workers'}
            >
              {isArabic ? 'اختيار' : 'Assign'}
            </button>
          ) : null}
        </dt>
        <dd className="mt-0.5 space-y-0.5 text-[13px] leading-5">
          <p className="truncate" title={tailorName}>
            <span className="text-slate-500">{isArabic ? 'خياط' : 'Tailor'}: </span>
            <span className={`font-bold ${order.worker_id ? 'text-slate-800' : 'text-slate-400'}`}>{tailorName}</span>
          </p>
          <p className="truncate" title={cutterName}>
            <span className="text-slate-500">{isArabic ? 'قصّاص' : 'Cutter'}: </span>
            <span className={`font-bold ${order.cutter_name ? 'text-slate-800' : 'text-slate-400'}`}>{cutterName}</span>
          </p>
          {order.has_shak_work === true ? (
            <p className="truncate" title={shakFinishedAt ? `${isArabic ? 'أنهى الشك' : 'Finished shak'}: ${shakFinishedAt}` : undefined}>
              <span className="text-slate-500">{isArabic ? 'شكّاك' : 'Shak'}: </span>
              {order.shak_completed ? (
                <span className="font-bold text-green-700">{order.shak_worker_name || t('not_specified')} ✓</span>
              ) : (
                <span className="font-bold text-amber-700">{isArabic ? 'لم ينتهِ بعد' : 'Not finished'}</span>
              )}
            </p>
          ) : null}
        </dd>
      </div>
    )
    const detailsSection = (
      <ModernSection
        sectionId="details"
        icon={<Info className="h-4 w-4" />}
        title={t('order_info')}
        tone="slate"
        collapsible={isWorkerView}
        open={!isWorkerView || isOrderInfoOpen}
        onToggle={() => setIsOrderInfoOpen(v => !v)}
      >
        <dl className="grid grid-cols-2 gap-2">
          {showClientPhone ? (
            <ModernInfoItem label={t('phone')} className={topDetailSpan}>
              {canCallClient ? (
                <a href={`tel:${order.client_phone}`} dir="ltr" className="inline-flex items-center gap-1.5 text-pink-700 hover:underline">
                  <Phone className="h-3.5 w-3.5 shrink-0" />
                  <span className="tabular-nums">{order.client_phone}</span>
                </a>
              ) : (
                <span dir="ltr" className="tabular-nums">{order.client_phone}</span>
              )}
            </ModernInfoItem>
          ) : null}
          {order.fabric ? <ModernInfoItem label={t('fabric_type')} className={topDetailSpan}>{order.fabric}</ModernInfoItem> : null}
          {order.order_received_date ? (
            <ModernInfoItem label={t('order_received_date')}>
              <span dir="ltr" className="tabular-nums">{formatDate(order.order_received_date)}</span>
            </ModernInfoItem>
          ) : null}
          {workersTile}
          {description ? (
            <ModernInfoItem label={t('description')} className="col-span-2">
              <span className="whitespace-pre-wrap font-semibold">{description}</span>
            </ModernInfoItem>
          ) : null}
        </dl>
      </ModernSection>
    )

    // ── الدفع: للمدير فقط ──
    const paymentSection = canSeePayments ? (() => {
      const price = Number(order.price) || 0
      const paid = Number(order.paid_amount) || 0
      const remaining = order.remaining_amount != null ? Number(order.remaining_amount) : Math.max(0, price - paid)
      const isFullyPaid = remaining <= 0
      const { expenses, adjustments, expensesTotal, basePrice } = getOrderPriceBreakdown(order)
      const breakdown = paid > 0 ? computePaymentBreakdown(order) : null
      return (
        <ModernSection sectionId="payment" icon={<Wallet className="h-4 w-4" />} title={isArabic ? 'الدفع' : 'Payment'} tone="emerald">
          <div className="grid grid-cols-3 gap-2">
            <div className="min-w-0 rounded-xl bg-slate-50 px-1.5 py-2 text-center">
              <p className="text-[11px] font-bold text-slate-500">{t('price')}</p>
              <p className="mt-0.5 truncate text-base font-extrabold text-slate-900 tabular-nums sm:text-lg" dir="ltr">{formatModernAmount(price)}</p>
              <p className="text-[10px] font-semibold text-slate-400">{t('sar')}</p>
            </div>
            <div className="min-w-0 rounded-xl bg-blue-50 px-1.5 py-2 text-center">
              <p className="text-[11px] font-bold text-blue-700/80">{isArabic ? 'المدفوع' : 'Paid'}</p>
              <p className="mt-0.5 truncate text-base font-extrabold text-blue-700 tabular-nums sm:text-lg" dir="ltr">{formatModernAmount(paid)}</p>
              <p className="text-[10px] font-semibold text-blue-400">{t('sar')}</p>
            </div>
            <div className={`min-w-0 rounded-xl px-1.5 py-2 text-center ${isFullyPaid ? 'bg-green-50' : 'bg-red-50'}`}>
              <p className={`text-[11px] font-bold ${isFullyPaid ? 'text-green-700/80' : 'text-red-700/80'}`}>{isArabic ? 'المتبقي' : 'Remaining'}</p>
              {isFullyPaid ? (
                <p className="mt-1 text-sm font-extrabold leading-5 text-green-700">{isArabic ? 'مدفوع بالكامل' : 'Fully paid'}</p>
              ) : (
                <>
                  <p className="mt-0.5 truncate text-base font-extrabold text-red-700 tabular-nums sm:text-lg" dir="ltr">{formatModernAmount(remaining)}</p>
                  <p className="text-[10px] font-semibold text-red-400">{t('sar')}</p>
                </>
              )}
            </div>
          </div>

          {order.status === 'delivered' && order.delivered_with_outstanding_balance === true && !isFullyPaid ? (
            <p className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs font-bold text-amber-800">
              {isArabic ? 'سُلّم بصمت مع إبقاء الدفعة المتبقية' : 'Delivered silently with the balance still outstanding'}
            </p>
          ) : null}

          {expensesTotal > 0 ? (
            <p className="mt-2 text-xs font-semibold text-amber-700">
              {isArabic ? 'السعر' : 'Price'}: <span dir="ltr" className="tabular-nums">{formatModernAmount(basePrice)}</span> + {isArabic ? 'مصروفات' : 'expenses'}{' '}
              <span dir="ltr" className="tabular-nums">{formatModernAmount(expensesTotal)}</span>
            </p>
          ) : null}

          {breakdown ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-lg border border-green-200 bg-green-50 px-2 py-1 text-xs font-bold text-green-700">
                {isArabic ? 'كاش' : 'Cash'}: <span dir="ltr" className="tabular-nums">{formatModernAmount(breakdown.cashTotal)}</span>
              </span>
              <span className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-xs font-bold text-blue-700">
                {isArabic ? 'شبكة' : 'Card'}: <span dir="ltr" className="tabular-nums">{formatModernAmount(breakdown.networkTotal)}</span>
              </span>
            </div>
          ) : null}

          {expenses.length > 0 ? (
            <div className="mt-3 rounded-xl border border-amber-100 bg-amber-50/50 p-2.5 text-xs sm:text-sm">
              <p className="mb-1 font-bold text-amber-800">{isArabic ? 'مصروفات الطلب' : 'Order expenses'}</p>
              <ul className="space-y-0.5 text-slate-700">
                {expenses.map(expense => (
                  <li key={expense.id} className="break-words">
                    • <span dir="ltr" className="tabular-nums">{formatModernAmount(expense.amount)}</span> {t('sar')}{expense.note ? ` — ${expense.note}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {adjustments.length > 0 ? (
            <div className="mt-3 rounded-xl border border-violet-100 bg-violet-50/50 p-2.5 text-xs sm:text-sm">
              <p className="mb-1 font-bold text-violet-800">{isArabic ? 'تنبيه: تم تعديل سعر هذا الطلب' : 'Note: this order price was changed'}</p>
              <ul className="space-y-1 text-slate-700">
                {adjustments.map(adjustment => (
                  <li key={adjustment.id} className="break-words">
                    • {describePriceAdjustment(adjustment)}
                    {adjustment.reason ? ` — السبب: ${adjustment.reason}` : ''}
                    {formatAdjustmentDate(adjustment.created_at) ? ` (${formatAdjustmentDate(adjustment.created_at)})` : ''}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </ModernSection>
      )
    })() : null

    // ── الملاحظات (نص + صوت) ──
    const notesSection = order.notes || voiceNotes.length > 0 ? (
      <ModernSection
        sectionId="notes"
        icon={<StickyNote className="h-4 w-4" />}
        title={t('notes')}
        count={(order.notes ? 1 : 0) + voiceNotes.length}
        tone="amber"
      >
        {order.notes ? (
          <p className="whitespace-pre-wrap rounded-xl border border-amber-100 bg-amber-50/60 p-3 text-[15px] leading-7 text-slate-800">
            {order.notes.replace(/<end>/gi, '\n')}
          </p>
        ) : null}
        {voiceNotes.length > 0 ? (
          <div className={order.notes ? 'mt-3' : ''}>
            <VoiceNotes
              key={`${order.id}:${voiceSessionVersion}`}
              isSessionActive={() => voiceSessionRef.current.open && voiceSessionRef.current.version === voiceSessionVersion}
              voiceNotes={voiceNotes}
              onVoiceNotesChange={setVoiceNotes}
              readOnly={true}
              orderId={order.id}
            />
          </div>
        ) : null}
      </ModernSection>
    ) : null

    // ── التعديلات (المكوّن نفسه؛ يخفي نفسه إن لم توجد تعديلات) ──
    const alterationsBlock = (
      <div data-om-section="alterations" className="empty:hidden">
        <OrderAlterationsSection
          orderId={order.id}
          autoTranslateHindi={autoTranslateAlterationsToHindi}
          onOpenImage={openLightbox}
          showErrorReason={canSeeErrorReason}
        />
      </div>
    )

    // ── التصميم: تعليقات التصميم + ملخص التصميم الصوتي ──
    const hasDesignComments = savedDesignComments.length > 0 || imageAnnotations.length > 0 || imageDrawings.length > 0 || Boolean(customDesignImage)
    const hasDesignSummary = canManageDesignSummary || designSummaryNotes.length > 0
    const designBlock = hasDesignComments || hasDesignSummary ? (
      <div data-om-section="design" className="flex flex-col gap-3 sm:gap-4">
        {hasDesignComments ? (
          <ModernSection
            icon={<Pencil className="h-4 w-4" />}
            title={t('design_comments')}
            count={savedDesignComments.length}
            actions={designCommentsHindiToggle}
          >
            <div className="space-y-4">{designCommentsBody}</div>
          </ModernSection>
        ) : null}
        {/* مدير الورشة وحده: إضافة/استبدال/حذف الصوت. البقية: عرض فقط عند وجود تسجيلات. */}
        {canManageDesignSummary ? (
          <DesignSummarySection
            notes={designSummaryNotes}
            showHindi={showHindiSummary}
            onToggleHindi={() => setShowHindiSummary(current => !current)}
            onNotesChange={handleDesignSummaryNotesChange}
            allowRecording
            getDesignImages={() => designImagesFromComments(savedDesignComments)}
            saveStatus={designSummarySaveStatus}
            variant="compact"
          />
        ) : designSummaryNotes.length > 0 ? (
          <DesignSummarySection
            notes={designSummaryNotes}
            showHindi={showHindiSummary}
            onToggleHindi={() => setShowHindiSummary(current => !current)}
            onNotesChange={() => {}}
            readOnly
            variant="compact"
          />
        ) : null}
      </div>
    ) : null

    // ── صور التصميم + الروابط ──
    const renderMediaGrid = (images: string[], altPrefix: string, frameClass: string) => (
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {images.map((image, index) => isVideoFile(image) ? (
          <div key={index} className={`col-span-full overflow-hidden rounded-xl border bg-black ${frameClass}`}>
            <video src={image} controls preload="metadata" className="max-h-[60vh] w-full object-contain" onClick={(e) => e.stopPropagation()} />
          </div>
        ) : (
          <button
            key={index}
            type="button"
            onClick={() => openLightbox(index, images)}
            aria-label={`${altPrefix} ${index + 1}`}
            className={`group relative aspect-square overflow-hidden rounded-xl border bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-400 ${frameClass}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- stored images can be data URLs */}
            <img
              src={image}
              alt={`${altPrefix} ${index + 1}`}
              loading="lazy"
              decoding="async"
              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
            />
            <span className="absolute bottom-1 end-1 rounded-md bg-slate-900/70 px-1.5 py-0.5 text-[11px] font-bold text-white tabular-nums">{index + 1}</span>
          </button>
        ))}
      </div>
    )

    const designImages = order.images || []
    const imagesSection = designImages.length > 0 ? (
      <ModernSection sectionId="images" icon={<ImageIcon className="h-4 w-4" />} title={t('design_images')} count={designImages.length}>
        {renderMediaGrid(designImages, t('design_image'), 'border-pink-100')}
      </ModernSection>
    ) : null

    // صورة الفستان بالذكاء الاصطناعي: لمن يملك «تعديل الطلب» فقط (تُحفظ في الطلب فور توليدها).
    const dressImageSection = canEditOrder ? (
      <section data-om-section="dress-image" className="rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <DressImageGenerator
          className="p-3 sm:p-4"
          orderId={order.id}
          photos={designImages}
          getDesignImages={() => designImagesFromComments(savedDesignComments)}
          summaryNotes={designSummaryNotes}
          fabric={order.fabric}
          onFinalDesign={handleFinalDesign}
          finalDesignComments={finalDesign}
          onFinalDesignAfterRemoval={replaceFinalDesign}
        />
      </section>
    ) : null

    // التصميم النهائي (أمام/خلف) للعرض — للجميع، فهو ما يُطبع للورشة في الصفحة الأخيرة.
    const finalDesignList = [finalImages.front, finalImages.back].filter((image): image is string => !!image)
    const finalDesignSection = finalDesignList.length > 0 ? (
      <ModernSection sectionId="final-design" icon={<Wand2 className="h-4 w-4" />} title={isArabic ? 'التصميم النهائي' : 'Final design'} count={finalDesignList.length}>
        {renderFinalDesignGrid()}
      </ModernSection>
    ) : null

    const designLinkLines = (order.design_links || '').split('\n').map(line => line.trim()).filter(Boolean)
    const linksSection = designLinkLines.length > 0 ? (
      <ModernSection sectionId="links" icon={<Link2 className="h-4 w-4" />} title={t('design_links')} count={designLinkLines.length} tone="sky">
        <div className="space-y-2">
          {designLinkLines.map((line, index) => /^https?:\/\//i.test(line) ? (
            <a
              key={index}
              href={line}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-11 items-center gap-2 break-all rounded-xl bg-sky-50/60 px-3 py-2 text-sm font-semibold text-sky-700 hover:underline"
            >
              <Link2 className="h-4 w-4 shrink-0" />
              {line}
            </a>
          ) : (
            <p key={index} className="break-all rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-700">{line}</p>
          ))}
        </div>
      </ModernSection>
    ) : null

    // ── المقاسات: تُطوى للعمال كما كانت ──
    const measurementSource = (measurementsData || order.measurements || {}) as Record<string, string | number | null | undefined>
    const measurementEntries = MEASUREMENT_ORDER
      .filter(key => key !== 'additional_notes')
      .map(key => ({ key, value: measurementSource[key] }))
      .filter(entry => Boolean(entry.value))
    const additionalMeasurementNotes = measurementSource.additional_notes
    const measurementsCard = measurementEntries.length > 0 || additionalMeasurementNotes ? (
      <ModernSection
        sectionId="measurements"
        icon={<Ruler className="h-4 w-4" />}
        title={t('measurements_cm')}
        count={measurementEntries.length}
        tone="emerald"
        collapsible={isWorkerView}
        open={!isWorkerView || isMeasurementsOpen}
        onToggle={() => setIsMeasurementsOpen(v => !v)}
      >
        {measurementEntries.length > 0 ? (
          <div className={`grid gap-2 ${isWideLayout ? 'grid-cols-3' : 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5'}`}>
            {measurementEntries.map(({ key, value }) => (
              <div key={key} className="min-w-0 rounded-xl border border-emerald-100 bg-emerald-50/50 px-1 py-2 text-center">
                <p className="text-[11px] font-bold leading-4 text-slate-500">{getMeasurementLabelWithSymbol(key)}</p>
                <p className="mt-0.5 text-lg font-extrabold text-slate-900 tabular-nums" dir="ltr">{value}</p>
              </div>
            ))}
          </div>
        ) : null}
        {additionalMeasurementNotes ? (
          <div className={`rounded-xl border border-blue-100 bg-blue-50/60 p-3 ${measurementEntries.length > 0 ? 'mt-3' : ''}`}>
            <p className="mb-1 text-xs font-extrabold text-blue-800">{t('measurement_additional_notes')}</p>
            <p className="whitespace-pre-wrap text-sm leading-6 text-slate-700">{additionalMeasurementNotes}</p>
          </div>
        ) : null}
      </ModernSection>
    ) : null

    // ── العمل المكتمل + الكرتون ──
    const cartoonButton = canShowCartoonButton ? (
      <button
        type="button"
        onClick={() => handleConvertToCartoon()}
        disabled={isConvertingToCartoon}
        className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-l from-teal-500 to-emerald-600 px-4 text-sm font-bold text-white shadow-sm transition hover:from-teal-600 hover:to-emerald-700 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
      >
        {isConvertingToCartoon ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
        <span>{isConvertingToCartoon ? t('converting_to_cartoon') : t('convert_to_cartoon')}</span>
      </button>
    ) : null

    const completedImages = order.completed_images || []
    const workerCompletedAtLabel = order.worker_completed_at ? (() => {
      const d = new Date(order.worker_completed_at)
      const day = String(d.getDate()).padStart(2, '0')
      const month = String(d.getMonth() + 1).padStart(2, '0')
      const hours = String(d.getHours()).padStart(2, '0')
      const minutes = String(d.getMinutes()).padStart(2, '0')
      return `${day}/${month}/${d.getFullYear()} ${hours}:${minutes}`
    })() : null
    const completedSection = completedImages.length > 0 ? (
      <ModernSection
        sectionId="completed"
        icon={<CheckCircle className="h-4 w-4" />}
        title={t('completed_work_images')}
        count={completedImages.length}
        tone="emerald"
      >
        {renderMediaGrid(completedImages, t('completed_work_image_alt'), 'border-green-200')}
        {workerCompletedAtLabel ? (
          <p className="mt-3 flex items-center gap-2 text-sm text-green-700">
            <CheckCircle className="h-4 w-4 shrink-0 text-green-500" />
            <span>
              {t('worker_completed_at_label')}: <span className="font-semibold tabular-nums" dir="ltr">{workerCompletedAtLabel}</span>
            </span>
          </p>
        ) : null}
        {cartoonButton ? <div className="mt-3 border-t border-slate-100 pt-3">{cartoonButton}</div> : null}
      </ModernSection>
    ) : cartoonButton ? (
      <div>{cartoonButton}</div>
    ) : null

    const cartoonSection = cartoonResultBody ? (
      <ModernSection sectionId="cartoon" icon={<Wand2 className="h-4 w-4" />} title={t('cartoon_design')} tone="violet">
        {cartoonResultBody}
      </ModernSection>
    ) : null

    // ── شريط التنقّل السريع بين الأقسام ──
    const jumpLinks = [
      notesSection ? { id: 'notes', label: t('notes') } : null,
      order.has_alterations || (order.alteration_count ?? 0) > 0 ? { id: 'alterations', label: isArabic ? 'التعديلات' : 'Alterations' } : null,
      designBlock ? { id: 'design', label: isArabic ? 'التصميم' : 'Design' } : null,
      imagesSection ? { id: 'images', label: isArabic ? 'الصور' : 'Images' } : null,
      measurementsCard ? { id: 'measurements', label: isArabic ? 'المقاسات' : 'Measurements' } : null,
      completedImages.length > 0 ? { id: 'completed', label: isArabic ? 'العمل المكتمل' : 'Completed work' } : null,
    ].filter((link): link is { id: string; label: string } => link !== null)

    const scrollToSection = (sectionId: string) => {
      const body = modernBodyRef.current
      const target = body?.querySelector<HTMLElement>(`[data-om-section="${sectionId}"]`)
      if (!body || !target) return
      if (sectionId === 'measurements' && isWorkerView) setIsMeasurementsOpen(true)
      const top = target.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 12
      body.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    }

    // ── أزرار العامل المكلّف (نفس شروط التصميم الكلاسيكي) ──
    const isAssignedWorker = user?.role === 'worker' && Boolean(currentWorkerId) && order.worker_id === currentWorkerId
    const showStartWork = isAssignedWorker && order.status === 'pending' && Boolean(onStartWork)
    const showCompleteWork = isAssignedWorker && order.status === 'in_progress' && Boolean(onCompleteWork)

    return (
      <motion.div
        initial={{ opacity: 0, y: 48 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 48 }}
        transition={{ duration: 0.22, ease: 'easeOut' }}
        role="dialog"
        aria-modal="true"
        aria-label={t('order_details')}
        className="relative flex max-h-[94vh] w-full flex-col overflow-hidden rounded-t-[28px] bg-slate-50 shadow-2xl supports-[max-height:1dvh]:max-h-[94dvh] sm:max-h-[92vh] sm:max-w-3xl sm:rounded-3xl supports-[max-height:1dvh]:sm:max-h-[92dvh] lg:max-w-6xl"
      >
        {/* الرأس: اسم الزبونة ورقم الطلب ثابتان دائماً، وتحتهما التنقّل السريع */}
        <div className="shrink-0 border-b border-slate-200/80 bg-white px-3 pb-2.5 pt-2 sm:px-5 sm:pb-3 sm:pt-4">
          <div className="mx-auto mb-1.5 h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" aria-hidden />
          <div className="flex items-start gap-1.5">
            <div className="min-w-0 flex-1 pt-0.5">
              <p className="text-xs font-bold text-pink-600">{t('order_details')}</p>
              <h2 className="truncate text-lg font-extrabold leading-7 text-slate-900 sm:text-xl">{order.client_name}</h2>
              <p className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-slate-500">
                <span dir="ltr" className="max-w-[60%] shrink-0 truncate tabular-nums">#{order.order_number || order.id}</span>
                {order.fabric ? (
                  <>
                    <span aria-hidden className="text-slate-300">•</span>
                    <span className="min-w-0 truncate">{order.fabric}</span>
                  </>
                ) : null}
              </p>
            </div>
            {canPrint ? (
              <button
                type="button"
                onClick={() => setShowPrintModal(true)}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-pink-600 transition hover:bg-pink-50"
                title={t('print_order')}
                aria-label={t('print_order')}
              >
                <Printer className="h-5 w-5" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-500 transition hover:bg-slate-200 hover:text-slate-700"
              aria-label={t('close')}
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          {jumpLinks.length > 1 ? (
            <nav
              aria-label={isArabic ? 'أقسام الطلب' : 'Order sections'}
              className="-mx-3 mt-2 flex gap-1.5 overflow-x-auto px-3 [scrollbar-width:none] sm:-mx-5 sm:px-5 [&::-webkit-scrollbar]:hidden"
            >
              {jumpLinks.map(link => (
                <button
                  key={link.id}
                  type="button"
                  onClick={() => scrollToSection(link.id)}
                  className="inline-flex h-8 shrink-0 items-center rounded-full border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 transition hover:border-pink-300 hover:bg-pink-50 hover:text-pink-700"
                >
                  {link.label}
                </button>
              ))}
            </nav>
          ) : null}
        </div>

        {/* المحتوى */}
        <div ref={modernBodyRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 sm:px-5 sm:py-4">
          <div className="flex flex-col gap-3 sm:gap-4">
            {heroSection}

            <div className={isWideLayout ? 'grid grid-cols-[340px_minmax(0,1fr)] items-start gap-4' : 'flex flex-col gap-3 sm:gap-4'}>
              {/* العمود الجانبي (آيباد أفقي/كمبيوتر): المعلومات والدفع والمقاسات بجانب التصميم */}
              {isWideLayout ? (
                <aside className="flex min-w-0 flex-col gap-4">
                  {detailsSection}
                  {paymentSection}
                  {measurementsCard}
                </aside>
              ) : null}

              {/* العمود الرئيسي — ترتيب العناصر ثابت حتى لا يُعاد تحميل الصوتيات عند تدوير الآيباد */}
              <div className="flex min-w-0 flex-col gap-3 sm:gap-4">
                {!isWideLayout ? detailsSection : null}
                {!isWideLayout ? paymentSection : null}
                {notesSection}
                {user?.role === 'admin' /* canUseAssistant: chat.ts يجرّ كود الخادم للمتصفح */ ? <OrderCallsSection orderId={order.id} /> : null}
                {alterationsBlock}
                {designBlock}
                {finalDesignSection}
                {imagesSection}
                {dressImageSection}
                {linksSection}
                {!isWideLayout && !isWorkerView ? measurementsCard : null}
                {completedSection}
                {cartoonSection}
                {/* للعمال: المقاسات في الأسفل (قائمة منسدلة) كما كانت */}
                {!isWideLayout && isWorkerView ? measurementsCard : null}
              </div>
            </div>
          </div>
        </div>

        {/* أزرار العامل المكلّف — شريط ثابت أسفل الشاشة */}
        {showStartWork || showCompleteWork ? (
          <div className="shrink-0 border-t border-slate-200 bg-white px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 sm:px-5 sm:pb-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
              {showStartWork && onStartWork ? (
                <button
                  type="button"
                  onClick={() => { onStartWork(order.id); onClose() }}
                  disabled={isProcessing}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-blue-600 px-8 text-base font-bold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
                >
                  {isProcessing ? <Loader2 className="h-5 w-5 animate-spin" /> : <Package className="h-5 w-5" />}
                  <span>{t('start_work') || 'بدء العمل'}</span>
                </button>
              ) : null}
              {showCompleteWork && onCompleteWork ? (
                <button
                  type="button"
                  onClick={() => { onClose(); onCompleteWork(order) }}
                  disabled={isProcessing}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-green-600 px-8 text-base font-bold text-white shadow-sm transition hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
                >
                  {isProcessing ? <Loader2 className="h-5 w-5 animate-spin" /> : <CheckCircle className="h-5 w-5" />}
                  <span>{t('complete_order') || 'إنهاء الطلب'}</span>
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="h-[env(safe-area-inset-bottom)] shrink-0" aria-hidden />
        )}
      </motion.div>
    )
  }

  return (
    <>
    <AnimatePresence>
      {isOpen && (
        <div
          key="order-modal"
          className={isModernLayout
            // الحديث: لوحة تنزلق من الأسفل على الجوال، ونافذة في الوسط على الآيباد والكمبيوتر
            ? 'fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4'
            : 'fixed inset-0 z-50 flex items-center justify-center p-4'}
        >
          {/* خلفية مظلمة */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={onClose}
          />

          {/* النافذة المنبثقة */}
          {isModernLayout ? renderModernPanel() : (
          <motion.div
            initial={{ opacity: 0, scale: 0.9, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.9, y: 20 }}
            className="relative bg-white rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-y-auto"
          >
            {/* رأس النافذة */}
            <div className="sticky top-0 bg-white border-b border-gray-200 p-4 sm:p-6 rounded-t-2xl z-10">
              <div className="flex items-center justify-between">
                <h2 className="text-xl sm:text-2xl font-bold text-gray-800">
                  {t('order_details')}
                </h2>
                <div className="flex items-center space-x-3 space-x-reverse">
                  {/* زر الطباعة - لمن يدير سير الطلب */}
                  {canManageWorkflow && (
                    <button
                      onClick={() => setShowPrintModal(true)}
                      className="p-2 text-pink-500 hover:text-pink-700 hover:bg-pink-50 rounded-full transition-colors duration-300"
                      title={t('print_order')}
                    >
                      <Printer className="w-5 h-5 sm:w-6 sm:h-6" />
                    </button>
                  )}
                  <button
                    onClick={onClose}
                    className="p-2 text-gray-400 hover:text-gray-600 transition-colors duration-300"
                  >
                    <X className="w-5 h-5 sm:w-6 sm:h-6" />
                  </button>
                </div>
              </div>
            </div>

            {/* محتوى النافذة */}
            <div className="p-4 sm:p-6 space-y-6 sm:space-y-8">
              {/* 1️⃣ القسم العلوي - معلومات الطلب الأساسية */}
              <div className="bg-gradient-to-r from-pink-50 to-purple-50 p-3 sm:p-6 rounded-xl border border-pink-200">
                <h3
                  className={`text-base sm:text-lg font-bold text-gray-800 flex items-center space-x-2 space-x-reverse ${isWorkerView ? 'cursor-pointer justify-between select-none' : ''} ${(!isWorkerView || isOrderInfoOpen) ? 'mb-3 sm:mb-4' : ''}`}
                  onClick={isWorkerView ? () => setIsOrderInfoOpen(v => !v) : undefined}
                >
                  <span className="flex items-center space-x-2 space-x-reverse">
                    <Package className="w-4 h-4 sm:w-5 sm:h-5 text-pink-600" />
                    <span>{t('order_info')}</span>
                  </span>
                  {isWorkerView && (
                    <ChevronDown className={`w-5 h-5 text-pink-600 flex-shrink-0 transition-transform duration-300 ${isOrderInfoOpen ? 'rotate-180' : ''}`} />
                  )}
                </h3>

                {(!isWorkerView || isOrderInfoOpen) && (
                <div className="grid grid-cols-3 sm:grid-cols-2 lg:grid-cols-3 gap-2 sm:gap-4">
                  {/* اسم العميل */}
                  <div className="bg-white p-2 sm:p-3 rounded-lg">
                    <div className="flex items-center space-x-1 sm:space-x-2 space-x-reverse text-gray-600 mb-0.5 sm:mb-1">
                      <User className="w-3 h-3 sm:w-4 sm:h-4 flex-shrink-0" />
                      <span className="text-xs sm:text-sm font-medium truncate">{t('name')}:</span>
                    </div>
                    <p className="text-xs sm:text-base font-semibold text-gray-800 truncate">{order.client_name}</p>
                  </div>

                  {/* رقم الطلب */}
                  <div className="bg-white p-2 sm:p-3 rounded-lg">
                    <div className="flex items-center space-x-1 sm:space-x-2 space-x-reverse text-gray-600 mb-0.5 sm:mb-1">
                      <Package className="w-3 h-3 sm:w-4 sm:h-4 flex-shrink-0" />
                      <span className="text-xs sm:text-sm font-medium truncate">{t('order_number')}:</span>
                    </div>
                    <p className="text-xs sm:text-base font-semibold text-gray-800 truncate">{order.order_number || order.id}</p>
                  </div>

                  {/* نوع القماش */}
                  {order.fabric && (
                    <div className="bg-white p-2 sm:p-3 rounded-lg">
                      <div className="flex items-center space-x-1 sm:space-x-2 space-x-reverse text-gray-600 mb-0.5 sm:mb-1">
                        <Package className="w-3 h-3 sm:w-4 sm:h-4 flex-shrink-0" />
                        <span className="text-xs sm:text-sm font-medium truncate">{t('fabric_type')}:</span>
                      </div>
                      <p className="text-xs sm:text-base font-semibold text-gray-800 truncate">{order.fabric}</p>
                    </div>
                  )}

                  {/* موعد التسليم */}
                  <div className="bg-white p-2 sm:p-3 rounded-lg">
                    <div className="flex items-center space-x-1 sm:space-x-2 space-x-reverse text-gray-600 mb-0.5 sm:mb-1">
                      <Clock className="w-3 h-3 sm:w-4 sm:h-4 flex-shrink-0" />
                      <span className="text-xs sm:text-sm font-medium truncate">{t('due_date')}:</span>
                    </div>
                    <p className="text-xs sm:text-base font-semibold text-gray-800 truncate">{formatDate(order.due_date)}</p>
                  </div>

                  {/* موعد تسليم البروفا */}
                  {order.proof_delivery_date && (
                    <div className="bg-white p-2 sm:p-3 rounded-lg">
                      <div className="flex items-center space-x-1 sm:space-x-2 space-x-reverse text-gray-600 mb-0.5 sm:mb-1">
                        <Clock className="w-3 h-3 sm:w-4 sm:h-4 flex-shrink-0" />
                        <span className="text-xs sm:text-sm font-medium truncate">{order.has_second_proof ? 'موعد البروفا الأولى' : t('proof_delivery_date')}:</span>
                      </div>
                      <p className="text-xs sm:text-base font-semibold text-green-600 truncate">{formatDate(order.proof_delivery_date)}</p>
                    </div>
                  )}

                  {/* موعد تسليم البروفا الثانية */}
                  {order.has_second_proof && order.due_date && (
                    <div className="bg-white p-2 sm:p-3 rounded-lg">
                      <div className="flex items-center space-x-1 sm:space-x-2 space-x-reverse text-gray-600 mb-0.5 sm:mb-1">
                        <Clock className="w-3 h-3 sm:w-4 sm:h-4 flex-shrink-0" />
                        <span className="text-xs sm:text-sm font-medium truncate">موعد تسليم البروفا الثانية:</span>
                      </div>
                      <p className="text-xs sm:text-base font-semibold text-yellow-600 truncate">{formatDate(order.second_proof_date || shiftDate(order.due_date, -1))}</p>
                    </div>
                  )}

                  {/* تاريخ استلام الطلب */}
                  {order.order_received_date && (
                    <div className="bg-white p-2 sm:p-3 rounded-lg">
                      <div className="flex items-center space-x-1 sm:space-x-2 space-x-reverse text-gray-600 mb-0.5 sm:mb-1">
                        <Calendar className="w-3 h-3 sm:w-4 sm:h-4 flex-shrink-0" />
                        <span className="text-xs sm:text-sm font-medium truncate">{t('order_received_date')}:</span>
                      </div>
                      <p className="text-xs sm:text-base font-semibold text-gray-800 truncate">{formatDate(order.order_received_date)}</p>
                    </div>
                  )}

                  {/* ملخص العمال مع نافذة واحدة للتعيين */}
                  <div className="bg-white p-2 sm:p-3 rounded-lg">
                    <div className="mb-1 flex items-center justify-between gap-1">
                      <span className="flex min-w-0 items-center gap-1 whitespace-nowrap text-xs font-medium text-gray-600 sm:text-sm">
                        <UserCheck className="h-3 w-3 shrink-0 sm:h-4 sm:w-4" />
                        {t('workers')}
                        <OrderTakerLabel name={order.taken_by} isArabic={isArabic} compact />
                      </span>
                      {canEditAssignment && (
                        <button type="button" onClick={() => setShowWorkerAssignment(true)} className="shrink-0 rounded-md bg-pink-50 px-2 py-1 text-xs font-medium text-pink-700 transition-colors hover:bg-pink-100">
                          {isArabic ? 'اختيار العمال' : 'Assign workers'}
                        </button>
                      )}
                    </div>
                    <p className="truncate text-xs text-gray-700 sm:text-sm" title={getWorkerName(order.worker_id)}>
                      <span className="text-gray-500">{isArabic ? 'الخياط' : 'Tailor'}: </span>{getWorkerName(order.worker_id)}
                    </p>
                    <p className="truncate text-xs text-gray-700 sm:text-sm" title={order.cutter_name || t('not_specified')}>
                      <span className="text-gray-500">{t('cutter')}: </span>{order.cutter_name || t('not_specified')}
                    </p>
                    {(order as any).has_shak_work === true && (
                      <p className="text-xs text-gray-700 sm:text-sm">
                        <span className="text-gray-500">{t('shak_worker') || (isArabic ? 'الشكّاك' : 'Shak worker')}: </span>
                        {(order as any).shak_completed ? (
                          <span className="text-green-700 font-medium">
                            {(order as any).shak_worker_name || t('not_specified')}
                            {(order as any).shak_completed_at && (
                              <>
                                {' — '}
                                {isArabic ? 'أنهى الشك' : 'finished shak'}:{' '}
                                {formatGregorianDateTime(
                                  (order as any).shak_completed_at,
                                  isArabic ? 'ar-SA-u-nu-latn' : 'en-GB',
                                  { timeZone: 'Asia/Riyadh' }
                                )}
                              </>
                            )}
                          </span>
                        ) : (
                          <span className="text-amber-700">{isArabic ? 'لم ينتهِ عمل الشك بعد' : 'Shak work not finished yet'}</span>
                        )}
                      </p>
                    )}
                  </div>

                  {/* الحالة */}
                  <div className="bg-white p-2 sm:p-3 rounded-lg">
                    <div className="flex items-center space-x-1 sm:space-x-2 space-x-reverse text-gray-600 mb-0.5 sm:mb-1">
                      <CheckCircle className="w-3 h-3 sm:w-4 sm:h-4 flex-shrink-0" />
                      <span className="text-xs sm:text-sm font-medium truncate">{t('status')}:</span>
                    </div>

                    {canEditOrder ? (
                      <div className="relative" ref={statusDropdownRef}>
                        {/* Badge قابل للنقر */}
                        <button
                          onClick={() => setShowStatusDropdown(v => !v)}
                          disabled={isUpdatingStatus}
                          className={`inline-flex items-center gap-1 px-2 sm:px-3 py-0.5 sm:py-1 rounded-full text-xs sm:text-sm font-medium transition-all ${getStatusInfo(order.status).bgColor} ${getStatusInfo(order.status).color} hover:opacity-80 cursor-pointer`}
                        >
                          {isUpdatingStatus ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                          {getStatusInfo(order.status).label}
                          <ChevronDown className="w-3 h-3 opacity-60" />
                        </button>

                        {/* Dropdown */}
                        {statusDropdownMenu}

                        {/* badges الحالات الإضافية الفعّالة */}
                        <div className="flex flex-wrap gap-1 mt-1">
                          {(order as any).is_pre_booking && (
                            <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-medium bg-indigo-100 text-indigo-700">حجز مسبق</span>
                          )}
                          {(order as any).needs_review && (
                            <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-medium bg-orange-100 text-orange-700">يحتاج مراجعة</span>
                          )}
                          {(order as any).is_urgent && (
                            <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-medium bg-orange-100 text-orange-700">⚡ مستعجل</span>
                          )}
                          {(order as any).has_alterations && (
                            <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-medium bg-purple-100 text-purple-700">
                              تعديل{(order as any).alteration_count > 1 ? ` (${(order as any).alteration_count})` : ''}
                            </span>
                          )}
                        </div>
                      </div>
                    ) : (
                      /* عرض فقط للغير مدراء */
                      <div>
                        <span className={`inline-block px-2 sm:px-3 py-0.5 sm:py-1 rounded-full text-xs sm:text-sm font-medium ${getStatusInfo(order.status).bgColor} ${getStatusInfo(order.status).color} truncate max-w-full`}>
                          {getStatusInfo(order.status).label}
                        </span>
                        <div className="flex flex-wrap gap-1 mt-1">
                          {(order as any).is_pre_booking && (
                            <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-medium bg-indigo-100 text-indigo-700">حجز مسبق</span>
                          )}
                          {(order as any).needs_review && (
                            <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-medium bg-orange-100 text-orange-700">يحتاج مراجعة</span>
                          )}
                          {(order as any).is_urgent && (
                            <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-medium bg-orange-100 text-orange-700">⚡ مستعجل</span>
                          )}
                          {(order as any).has_alterations && (
                            <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-medium bg-purple-100 text-purple-700">
                              تعديل{(order as any).alteration_count > 1 ? ` (${(order as any).alteration_count})` : ''}
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* رقم الهاتف - للجميع (إلا إذا طلبت الصفحة إخفاءه) */}
                  {order.client_phone && !hideClientPhone && (
                    <div className="bg-white p-2 sm:p-3 rounded-lg">
                      <div className="flex items-center space-x-1 sm:space-x-2 space-x-reverse text-gray-600 mb-0.5 sm:mb-1">
                        <Phone className="w-3 h-3 sm:w-4 sm:h-4 flex-shrink-0" />
                        <span className="text-xs sm:text-sm font-medium truncate">{t('phone')}:</span>
                      </div>
                      <p className="text-xs sm:text-base font-semibold text-gray-800 truncate" dir="ltr">{order.client_phone}</p>
                    </div>
                  )}

                  {/* السعر - لمن يملك الأسعار والدفعات */}
                  {canSeePayments && (
                    <div className="bg-white p-2 sm:p-3 rounded-lg">
                      <div className="flex items-center space-x-1 sm:space-x-2 space-x-reverse text-gray-600 mb-0.5 sm:mb-1">
                        <DollarSign className="w-3 h-3 sm:w-4 sm:h-4 flex-shrink-0" />
                        <span className="text-xs sm:text-sm font-medium truncate">{t('price')}:</span>
                      </div>
                      <p className="text-xs sm:text-base font-semibold text-green-600 truncate">{order.price} {t('sar')}</p>
                      {(() => {
                        const { expensesTotal, basePrice } = getOrderPriceBreakdown(order)
                        return expensesTotal > 0 ? (
                          <p className="mt-0.5 text-[10px] sm:text-xs text-amber-700">
                            {basePrice.toFixed(2)} + مصروفات {expensesTotal.toFixed(2)}
                          </p>
                        ) : null
                      })()}
                    </div>
                  )}

                  {/* مصروفات الطلب وسجل تعديل السعر - لمن يملك الأسعار والدفعات */}
                  {canSeePayments && (() => {
                    const { expenses, adjustments } = getOrderPriceBreakdown(order)
                    if (expenses.length === 0 && adjustments.length === 0) return null
                    return (
                      <div className="col-span-3 sm:col-span-2 lg:col-span-3 space-y-2 bg-white p-2 sm:p-3 rounded-lg text-xs sm:text-sm">
                        {expenses.length > 0 && (
                          <div>
                            <p className="font-medium text-amber-800 mb-1">مصروفات الطلب:</p>
                            <ul className="space-y-0.5 text-gray-700">
                              {expenses.map(expense => (
                                <li key={expense.id} className="break-words">
                                  • {expense.amount.toFixed(2)} {t('sar')}{expense.note ? ` — ${expense.note}` : ''}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {adjustments.length > 0 && (
                          <div>
                            <p className="font-medium text-violet-800 mb-1">تنبيه: تم تعديل سعر هذا الطلب</p>
                            <ul className="space-y-1 text-gray-700">
                              {adjustments.map(adjustment => (
                                <li key={adjustment.id} className="break-words">
                                  • {describePriceAdjustment(adjustment)}
                                  {adjustment.reason ? ` — السبب: ${adjustment.reason}` : ''}
                                  {formatAdjustmentDate(adjustment.created_at) ? ` (${formatAdjustmentDate(adjustment.created_at)})` : ''}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )
                  })()}

                  {/* الدفعة المستلمة - لمن يملك الأسعار والدفعات */}
                  {canSeePayments && (
                    <div className="bg-white p-2 sm:p-3 rounded-lg">
                      <div className="flex items-center space-x-1 sm:space-x-2 space-x-reverse text-gray-600 mb-0.5 sm:mb-1">
                        <DollarSign className="w-3 h-3 sm:w-4 sm:h-4 flex-shrink-0" />
                        <span className="text-xs sm:text-sm font-medium truncate">{t('paid_amount')}:</span>
                      </div>
                      <p className="text-xs sm:text-base font-semibold text-blue-600 truncate">{order.paid_amount || 0} {t('sar')}</p>
                    </div>
                  )}

                  {/* تفصيل المدفوع: كاش / شبكة - للمدراء فقط */}
                  {canSeePayments && (Number(order.paid_amount) || 0) > 0 && (() => {
                    const bd = computePaymentBreakdown(order as any)
                    return (
                      <div className="col-span-3 sm:col-span-2 lg:col-span-3 bg-white p-2 sm:p-3 rounded-lg">
                        <div className="flex items-center space-x-1 sm:space-x-2 space-x-reverse text-gray-600 mb-1">
                          <DollarSign className="w-3 h-3 sm:w-4 sm:h-4 flex-shrink-0" />
                          <span className="text-xs sm:text-sm font-medium truncate">تفصيل المدفوع:</span>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-green-700 bg-green-50 border border-green-200 px-2 py-1 rounded-lg">
                            كاش: {bd.cashTotal.toFixed(2)} {t('sar')}
                          </span>
                          <span className="inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-1 rounded-lg">
                            شبكة: {bd.networkTotal.toFixed(2)} {t('sar')}
                          </span>
                        </div>
                      </div>
                    )
                  })()}
                </div>
                )}
              </div>

              {/* 2️⃣ قسم الملاحظات - تصميم مدمج واحترافي */}
              {(order.notes || voiceNotes.length > 0) && (
                <div className="bg-gradient-to-r from-pink-50 to-purple-50 rounded-xl border border-pink-200 overflow-hidden">
                  {/* شريط العنوان المدمج */}
                  <div className="flex items-center justify-between px-4 py-3 bg-gradient-to-r from-pink-100/50 to-purple-100/50 border-b border-pink-200/50">
                    <div className="flex items-center gap-2">
                      <MessageSquare className="w-4 h-4 text-pink-600" />
                      <span className="font-semibold text-gray-800 text-sm">{t('notes')}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {order.notes && (
                        <span className="inline-flex items-center gap-1 bg-white/80 text-pink-700 text-xs px-2 py-0.5 rounded-full border border-pink-200">
                          <MessageSquare className="w-3 h-3" />
                          <span>1</span>
                        </span>
                      )}
                      {voiceNotes.length > 0 && (
                        <span className="inline-flex items-center gap-1 bg-white/80 text-purple-700 text-xs px-2 py-0.5 rounded-full border border-purple-200">
                          <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
                          </svg>
                          <span>{voiceNotes.length}</span>
                        </span>
                      )}
                    </div>
                  </div>

                  {/* المحتوى */}
                  <div className="p-3 sm:p-4 space-y-3">
                    {/* الملاحظة النصية - تصميم مضغوط */}
                    {order.notes && (
                      <div className="bg-white rounded-lg p-3 border border-pink-100/80 shadow-sm">
                        <p className="text-gray-700 text-sm leading-relaxed whitespace-pre-wrap">{order.notes.replace(/<end>/gi, '\n')}</p>
                      </div>
                    )}

                    {/* الملاحظات الصوتية - مدمجة مباشرة */}
                    {voiceNotes.length > 0 && (
                      <VoiceNotes
                        key={`${order.id}:${voiceSessionVersion}`}
                        isSessionActive={() => voiceSessionRef.current.open && voiceSessionRef.current.version === voiceSessionVersion}
                        voiceNotes={voiceNotes}
                        onVoiceNotesChange={setVoiceNotes}
                        readOnly={true}
                        orderId={order.id}
                      // workerId prop removed as we use user.id from auth store for local storage
                      />
                    )}
                  </div>
                </div>
              )}

              {user?.role === 'admin' /* canUseAssistant: chat.ts يجرّ كود الخادم للمتصفح */ ? <OrderCallsSection orderId={order.id} variant="classic" /> : null}

              <OrderAlterationsSection
                orderId={order.id}
                autoTranslateHindi={autoTranslateAlterationsToHindi}
                onOpenImage={openLightbox}
                showErrorReason={canSeeErrorReason}
              />

              {/* 3️⃣ قسم تعليقات التصميم */}
              {(savedDesignComments.length > 0 || imageAnnotations.length > 0 || imageDrawings.length > 0 || customDesignImage) && (
                <div className="space-y-4">
                  <h3 className="text-lg font-bold text-gray-800 flex items-center flex-wrap gap-2">
                    <Pencil className="w-5 h-5 text-pink-600" />
                    <span>{t('design_comments')}</span>
                    {savedDesignComments.length > 0 && (
                      <span className="bg-pink-100 text-pink-700 text-xs px-2 py-0.5 rounded-full">
                        {t('comment_badge', { count: savedDesignComments.length })}
                      </span>
                    )}
                    {/* زر التبديل للهندية - يظهر إذا وجدت ترجمة هندية */}
                    {designCommentsHindiToggle}
                  </h3>

                  {designCommentsBody}
                </div>
              )}

              {/* ملخص التصميم الصوتي */}
              {/* مدير الورشة وحده: إضافة/استبدال/حذف الصوت وتعديل النص المحوّل.
                  الخياطون والعمال العاديون وبقية الأدوار: عرض فقط عند وجود تسجيلات. */}
              {canManageDesignSummary ? (
                <DesignSummarySection
                  notes={designSummaryNotes}
                  showHindi={showHindiSummary}
                  onToggleHindi={() => setShowHindiSummary(current => !current)}
                  onNotesChange={handleDesignSummaryNotesChange}
                  allowRecording
                  getDesignImages={() => designImagesFromComments(savedDesignComments)}
                  saveStatus={designSummarySaveStatus}
                />
              ) : designSummaryNotes.length > 0 ? (
                <DesignSummarySection
                  notes={designSummaryNotes}
                  showHindi={showHindiSummary}
                  onToggleHindi={() => setShowHindiSummary(current => !current)}
                  onNotesChange={() => {}}
                  readOnly
                />
              ) : null}

              {/* 4️⃣ قسم المقاسات — في صفحة العمال يُنقل إلى أسفل الصفحة */}
              {!isWorkerView && measurementsSection}

              {/* 5️⃣ قسم صور التصميم */}
              {order.images && order.images.length > 0 && (
                <div className="space-y-4">
                  <h3 className="text-lg font-bold text-gray-800 flex items-center space-x-2 space-x-reverse">
                    <ImageIcon className="w-5 h-5 text-pink-600" />
                    <span>{t('design_images')}</span>
                  </h3>
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                    {order.images.map((image, index) => (
                      <div key={index} className="relative group">
                        <div className={`rounded-lg overflow-hidden border border-pink-200 ${isVideoFile(image) ? 'bg-black' : 'aspect-square'}`}>
                          {isVideoFile(image) ? (
                            <video
                              src={image}
                              controls
                              preload="metadata"
                              className="w-full object-contain cursor-pointer"
                              onClick={(e) => e.stopPropagation()}
                            />
                          ) : (
                            <img
                              src={image}
                              alt={`${t('design_image')} ${index + 1}`}
                              className="w-full h-full object-cover cursor-pointer hover:scale-105 transition-transform duration-300"
                              onClick={() => openLightbox(index, order.images || [])}
                            />
                          )}
                        </div>
                        <div className="absolute bottom-2 left-2 bg-pink-600/80 text-white text-xs px-2 py-1 rounded">
                          {index + 1}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* أزرار إضافية */}
                  {canShowCartoonButton && (
                  <div className="pt-4 border-t border-gray-100">
                    <div className="flex flex-wrap gap-3 items-start">
                      {/* زر تحويل الصورة إلى كرتون */}
                      {canShowCartoonButton && (
                        <button
                          onClick={() => handleConvertToCartoon()}
                          disabled={isConvertingToCartoon}
                          className="flex items-center gap-2 px-5 py-3 bg-gradient-to-l from-teal-500 to-emerald-600 hover:from-teal-600 hover:to-emerald-700 text-white rounded-xl font-bold shadow-lg hover:shadow-xl transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {isConvertingToCartoon ? (
                            <>
                              <Loader2 className="w-5 h-5 animate-spin" />
                              <span>{t('converting_to_cartoon')}</span>
                            </>
                          ) : (
                            <>
                              <Wand2 className="w-5 h-5" />
                              <span>{t('convert_to_cartoon')}</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                  )}
                </div>
              )}

              {/* التصميم النهائي (أمام/خلف) — للجميع */}
              {(finalImages.front || finalImages.back) && (
                <div className="space-y-4">
                  <h3 className="text-lg font-bold text-gray-800 flex items-center space-x-2 space-x-reverse">
                    <Wand2 className="w-5 h-5 text-pink-600" />
                    <span>{isArabic ? 'التصميم النهائي' : 'Final design'}</span>
                  </h3>
                  {renderFinalDesignGrid()}
                </div>
              )}

              {/* صورة الفستان بالذكاء الاصطناعي: لمن يملك «تعديل الطلب» فقط */}
              {canEditOrder && (
                <DressImageGenerator
                  className="rounded-xl border border-pink-100 bg-pink-50/30 p-4"
                  orderId={order.id}
                  photos={order.images || []}
                  getDesignImages={() => designImagesFromComments(savedDesignComments)}
                  summaryNotes={designSummaryNotes}
                  fabric={order.fabric}
                  onFinalDesign={handleFinalDesign}
                  finalDesignComments={finalDesign}
                  onFinalDesignAfterRemoval={replaceFinalDesign}
                />
              )}

              {/* قسم تحويل الصورة إلى كرتون - يظهر حتى لو لا توجد صور (بدون صور) */}
              {(!order.images || order.images.length === 0) && canShowCartoonButton && (
                <div className="flex flex-wrap gap-3 items-start">
                  {/* زر تحويل الصورة إلى كرتون */}
                  {canShowCartoonButton && (
                    <button
                      onClick={() => handleConvertToCartoon()}
                      disabled={isConvertingToCartoon}
                      className="flex items-center gap-2 px-5 py-3 bg-gradient-to-l from-teal-500 to-emerald-600 hover:from-teal-600 hover:to-emerald-700 text-white rounded-xl font-bold shadow-lg hover:shadow-xl transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isConvertingToCartoon ? (
                        <>
                          <Loader2 className="w-5 h-5 animate-spin" />
                          <span>جاري التحويل...</span>
                        </>
                      ) : (
                        <>
                          <Wand2 className="w-5 h-5" />
                          <span>تحويل الصورة الى كرتون</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              )}

              {/* روابط التصميم */}
              {(order as any).design_links && (order as any).design_links.trim() && (
                <div className="space-y-3">
                  <h3 className="text-lg font-bold text-gray-800 flex items-center space-x-2 space-x-reverse">
                    <Link2 className="w-5 h-5 text-pink-600" />
                    <span>{t('design_links')}</span>
                  </h3>
                  <div className="bg-gray-50 rounded-xl p-4 border border-gray-200 space-y-2">
                    {(order as any).design_links.split('\n').filter((l: string) => l.trim()).map((line: string, i: number) => {
                      const trimmed = line.trim()
                      const isUrl = /^https?:\/\//i.test(trimmed)
                      return isUrl ? (
                        <a
                          key={i}
                          href={trimmed}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-2 text-sm text-pink-600 hover:text-pink-700 hover:underline break-all"
                        >
                          <Link2 className="w-3.5 h-3.5 flex-shrink-0" />
                          {trimmed}
                        </a>
                      ) : (
                        <p key={i} className="text-sm text-gray-700 break-all">{trimmed}</p>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* صور العمل المكتمل */}
              {order.completed_images && order.completed_images.length > 0 && (
                <div className="space-y-4">
                  <h3 className="text-lg font-bold text-gray-800 flex items-center space-x-2 space-x-reverse">
                    <CheckCircle className="w-5 h-5 text-green-600" />
                    <span>{t('completed_work_images')}</span>
                  </h3>
                  <div className="bg-green-50 p-4 rounded-lg border border-green-200">
                    <div className="flex items-center space-x-2 space-x-reverse mb-3">
                      <CheckCircle className="w-4 h-4 text-green-600" />
                      <span className="text-sm font-medium text-green-800">
                        {t('completed_work_description')}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                      {order.completed_images.map((image, index) => (
                        <div key={index} className="relative group">
                          <div className={`rounded-lg overflow-hidden border border-green-300 ${isVideoFile(image) ? 'bg-black' : 'aspect-square'}`}>
                            {isVideoFile(image) ? (
                              <video
                                src={image}
                                controls
                                preload="metadata"
                                className="w-full object-contain cursor-pointer"
                                onClick={(e) => e.stopPropagation()}
                              />
                            ) : (
                              <img
                                src={image}
                                alt={`${t('completed_work_image_alt')} ${index + 1}`}
                                className="w-full h-full object-cover cursor-pointer hover:scale-105 transition-transform duration-300"
                                onClick={() => openLightbox(index, order.completed_images || [])}
                              />
                            )}
                          </div>
                          <div className="absolute bottom-2 left-2 bg-green-600/80 text-white text-xs px-2 py-1 rounded">
                            {index + 1}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  {order.worker_completed_at && (
                    <div className="flex items-center gap-2 mt-3 text-sm text-green-700">
                      <CheckCircle className="w-4 h-4 text-green-500 shrink-0" />
                      <span>
                        {t('worker_completed_at_label')}:{' '}
                        <span className="font-semibold">
                          {(() => {
                            const d = new Date(order.worker_completed_at!)
                            const day = String(d.getDate()).padStart(2, '0')
                            const month = String(d.getMonth() + 1).padStart(2, '0')
                            const year = d.getFullYear()
                            const hours = String(d.getHours()).padStart(2, '0')
                            const minutes = String(d.getMinutes()).padStart(2, '0')
                            return `${day}/${month}/${year} ${hours}:${minutes}`
                          })()}
                        </span>
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* قسم الصورة الكرتونية المولدة */}
              {cartoonImage && (
                <div className="space-y-4">
                  <h3 className="text-lg font-bold text-gray-800 flex items-center space-x-2 space-x-reverse">
                    <Wand2 className="w-5 h-5 text-purple-600" />
                    <span>{t('cartoon_design')}</span>
                  </h3>
                  {cartoonResultBody}
                </div>
              )}

              {/* قسم المقاسات (صفحة العمال فقط): قائمة منسدلة في أسفل الصفحة */}
              {isWorkerView && measurementsSection}

            </div>

            {/* تذييل النافذة */}
            <div className="sticky bottom-0 bg-white border-t border-gray-200 p-6 rounded-b-2xl">
              <div className="flex justify-end items-center gap-3">
                {/* أزرار العامل - بدء العمل وإنهاء الطلب */}
                {user?.role === 'worker' && currentWorkerId && order.worker_id === currentWorkerId && (
                  <>
                    {order.status === 'pending' && onStartWork && (
                      <button
                        onClick={() => { onStartWork(order.id); onClose() }}
                        disabled={isProcessing}
                        className="flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {isProcessing ? (
                          <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                        ) : (
                          <Package className="w-4 h-4" />
                        )}
                        <span>{t('start_work') || 'بدء العمل'}</span>
                      </button>
                    )}
                    {order.status === 'in_progress' && onCompleteWork && (
                      <button
                        onClick={() => { onClose(); onCompleteWork(order) }}
                        disabled={isProcessing}
                        className="flex items-center gap-2 px-5 py-2.5 bg-green-600 hover:bg-green-700 text-white font-medium rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {isProcessing ? (
                          <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                        ) : (
                          <CheckCircle className="w-4 h-4" />
                        )}
                        <span>{t('complete_order') || 'إنهاء الطلب'}</span>
                      </button>
                    )}
                  </>
                )}
                <button
                  onClick={onClose}
                  className="btn-secondary px-6 py-2"
                >
                  {t('close')}
                </button>
              </div>
            </div>
          </motion.div>
          )}

          {/* مودال اختيار صورة للتحويل إلى كرتون */}
          {showCartoonUploadModal && (
            <div
              className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
              onClick={() => { setShowCartoonUploadModal(false); setCartoonUploadImage(null) }}
            >
              <div
                className="bg-white rounded-2xl shadow-2xl w-full max-w-lg p-6 space-y-5 max-h-[90vh] overflow-y-auto"
                onClick={(e) => e.stopPropagation()}
                dir="rtl"
              >
                {/* العنوان */}
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                    <Wand2 className="w-5 h-5 text-purple-600" />
                    <span>اختر صورة للتحويل</span>
                  </h3>
                  <button
                    onClick={() => { setShowCartoonUploadModal(false); setCartoonUploadImage(null) }}
                    className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-gray-100 transition-colors"
                  >
                    <X className="w-4 h-4 text-gray-500" />
                  </button>
                </div>

                {/* معاينة الصورة المختارة */}
                {cartoonUploadImage && (
                  <div className="space-y-2">
                    <p className="text-xs font-medium text-gray-500">الصورة المختارة:</p>
                    <div className="relative rounded-xl overflow-hidden border-2 border-purple-400 max-h-56">
                      <img src={cartoonUploadImage} alt="الصورة المختارة" className="w-full object-contain max-h-56" />
                      <button
                        onClick={() => setCartoonUploadImage(null)}
                        className="absolute top-2 left-2 w-7 h-7 flex items-center justify-center bg-white/90 hover:bg-white rounded-full shadow-md transition-colors"
                      >
                        <X className="w-3.5 h-3.5 text-gray-600" />
                      </button>
                    </div>
                  </div>
                )}

                {/* صور العمل المكتمل الموجودة */}
                {(() => {
                  const completedImgs = (order?.completed_images || []).filter((img: string) => img && !isVideoFile(img))
                  if (completedImgs.length === 0) return null
                  return (
                    <div className="space-y-2">
                      <p className="text-sm font-semibold text-gray-700">صور العمل المكتمل:</p>
                      <div className="grid grid-cols-3 gap-2">
                        {completedImgs.map((img: string, idx: number) => (
                          <button
                            key={idx}
                            onClick={() => setCartoonUploadImage(img)}
                            className={`relative rounded-xl overflow-hidden border-2 transition-all aspect-square ${cartoonUploadImage === img ? 'border-purple-500 ring-2 ring-purple-300' : 'border-gray-200 hover:border-purple-300'}`}
                          >
                            <img src={img} alt={`صورة ${idx + 1}`} className="w-full h-full object-cover" />
                            {cartoonUploadImage === img && (
                              <div className="absolute inset-0 bg-purple-500/20 flex items-center justify-center">
                                <CheckCircle className="w-6 h-6 text-purple-600" />
                              </div>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )
                })()}

                {/* رفع صورة مختلفة */}
                <div className="space-y-2">
                  <p className="text-sm font-semibold text-gray-700">أو ارفع صورة مختلفة:</p>
                  <div className="grid grid-cols-2 gap-2">
                    {/* من المعرض */}
                    <label className="flex flex-col items-center justify-center gap-2 p-4 border-2 border-dashed border-gray-300 rounded-xl cursor-pointer hover:border-purple-400 hover:bg-purple-50 transition-colors">
                      <Upload className="w-6 h-6 text-gray-400" />
                      <span className="text-sm font-medium text-gray-600">من المعرض</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          if (!file) return
                          const reader = new FileReader()
                          reader.onload = (ev) => setCartoonUploadImage(ev.target?.result as string)
                          reader.readAsDataURL(file)
                        }}
                      />
                    </label>
                    {/* من الكاميرا */}
                    <label className="flex flex-col items-center justify-center gap-2 p-4 border-2 border-dashed border-gray-300 rounded-xl cursor-pointer hover:border-teal-400 hover:bg-teal-50 transition-colors">
                      <Camera className="w-6 h-6 text-gray-400" />
                      <span className="text-sm font-medium text-gray-600">الكاميرا</span>
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          if (!file) return
                          const reader = new FileReader()
                          reader.onload = (ev) => setCartoonUploadImage(ev.target?.result as string)
                          reader.readAsDataURL(file)
                        }}
                      />
                    </label>
                  </div>
                </div>

                {/* ملاحظات اختيارية للذكاء الاصطناعي */}
                <div className="space-y-1.5">
                  <label className="text-sm font-medium text-gray-700 flex items-center gap-1.5">
                    <MessageSquare className="w-3.5 h-3.5 text-gray-400" />
                    ملاحظات للذكاء الاصطناعي
                    <span className="text-xs font-normal text-gray-400">(اختياري)</span>
                  </label>
                  <textarea
                    value={cartoonNotes}
                    onChange={e => setCartoonNotes(e.target.value)}
                    placeholder="مثال: ركّز على تفاصيل التطريز، الفستان باللون الأزرق..."
                    rows={2}
                    className="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl resize-none focus:outline-none focus:ring-2 focus:ring-purple-300 focus:border-transparent placeholder-gray-400"
                  />
                </div>

                {/* أزرار التأكيد */}
                <div className="flex gap-3 pt-1">
                  <button
                    onClick={() => {
                      if (!cartoonUploadImage) return
                      const img = cartoonUploadImage
                      setShowCartoonUploadModal(false)
                      setCartoonUploadImage(null)
                      handleConvertToCartoon(img)
                    }}
                    disabled={!cartoonUploadImage}
                    className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-gradient-to-l from-teal-500 to-emerald-600 hover:from-teal-600 hover:to-emerald-700 text-white rounded-xl font-bold shadow-md transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Wand2 className="w-4 h-4" />
                    <span>تحويل إلى كرتون</span>
                  </button>
                  <button
                    onClick={() => { setShowCartoonUploadModal(false); setCartoonUploadImage(null) }}
                    className="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl font-medium transition-colors"
                  >
                    إلغاء
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* مودال الطباعة */}
      {showPrintModal && order && (
        <PrintOrderModal
          isOpen={showPrintModal}
          onClose={() => setShowPrintModal(false)}
          // دمج أحدث ملاحظات ملخص التصميم من الحالة المحلية حتى تظهر التسجيلات
          // الجديدة فوراً في الطباعة دون الحاجة لإغلاق الصفحة وإعادة فتحها
          order={{ ...order, design_summary_notes: designSummaryNotes, final_design_comments: finalDesign }}
          onPrint={async () => {
            try {
              // is_printed عمود مستقل (migration 29)
              if (order.is_printed !== true) {
                await updateOrder(order.id, { is_printed: true })
              }
            } catch (error) {
              console.error('Error marking order as printed:', error)
            }
          }}
        />
      )}
    </AnimatePresence>

    {/* Lightbox لعرض الصور بالحجم الكامل - خارج AnimatePresence لتجنب تداخل framer-motion */}
    {isClientMounted && lightboxIndex !== null && lightboxImages[lightboxIndex] && createPortal(
      <div
        className="fixed inset-0 z-[99999] bg-black/90 backdrop-blur-sm"
        onClick={closeLightbox}
      >
        <div
          className="relative h-full w-full flex items-center justify-center px-4 sm:px-8 py-16"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={(e) => {
              e.stopPropagation()
              closeLightbox()
            }}
            className="absolute top-4 right-4 w-11 h-11 bg-white/20 hover:bg-white/30 text-white rounded-full flex items-center justify-center transition-colors z-20"
          >
            <X className="w-6 h-6" />
          </button>

          <div className="absolute top-5 left-1/2 -translate-x-1/2 px-4 py-1.5 rounded-full bg-black/50 text-white text-sm z-20">
            {lightboxIndex + 1} / {lightboxImages.length}
          </div>

          {canNavigateLightbox && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                showNextImage()
              }}
              className="absolute left-3 sm:left-6 top-1/2 -translate-y-1/2 w-11 h-11 sm:w-12 sm:h-12 bg-white/20 hover:bg-white/30 text-white rounded-full flex items-center justify-center transition-colors z-20"
            >
              <ChevronLeft className="w-6 h-6" />
            </button>
          )}

          {canNavigateLightbox && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                showPreviousImage()
              }}
              className="absolute right-3 sm:right-6 top-1/2 -translate-y-1/2 w-11 h-11 sm:w-12 sm:h-12 bg-white/20 hover:bg-white/30 text-white rounded-full flex items-center justify-center transition-colors z-20"
            >
              <ChevronRight className="w-6 h-6" />
            </button>
          )}

          {isVideoFile(lightboxImages[lightboxIndex]) ? (
            <video
              key={lightboxImages[lightboxIndex]}
              src={lightboxImages[lightboxIndex]}
              controls
              preload="metadata"
              className="max-w-full max-h-[calc(100vh-11rem)] object-contain rounded-xl shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <img
              key={lightboxImages[lightboxIndex]}
              src={lightboxImages[lightboxIndex]}
              alt="عرض كامل"
              className="max-w-full max-h-[calc(100vh-11rem)] object-contain rounded-xl shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            />
          )}

          {canNavigateLightbox && (
            <div className="absolute bottom-4 left-1/2 -translate-x-1/2 w-[min(92vw,760px)] z-20">
              <div className="bg-black/45 backdrop-blur-md rounded-xl p-2 flex items-center gap-2 overflow-x-auto">
                {lightboxImages.map((img, thumbIndex) => (
                  <button
                    key={thumbIndex}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setLightboxIndex(thumbIndex)
                    }}
                    className={`flex-shrink-0 rounded-lg overflow-hidden border-2 transition-all ${thumbIndex === lightboxIndex
                      ? 'border-pink-400 opacity-100'
                      : 'border-transparent opacity-70 hover:opacity-100'
                    }`}
                  >
                    <img
                      src={img}
                      alt={`Thumbnail ${thumbIndex + 1}`}
                      className="w-14 h-14 sm:w-16 sm:h-16 object-cover"
                    />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>,
      document.body
    )}

    {isOpen && showWorkerAssignment && canEditAssignment && order && (
      <OrderWorkerAssignmentModal
        key={order.id}
        order={order}
        workers={workers}
        onAssign={handleAssignWorker}
        onClose={() => setShowWorkerAssignment(false)}
      />
    )}

    {/* نافذة الدفعة المتبقية (إجبارية عند التسليم مع وجود متبقٍ) — تحدّد طريقة دفع المتبقي */}
    <RemainingPaymentWarningModal
      isOpen={showDeliverWarning}
      remainingAmount={
        (order as any)?.remaining_amount != null
          ? Number((order as any).remaining_amount)
          : Math.max(0, (Number(order?.price) || 0) - (Number(order?.paid_amount) || 0))
      }
      order={order}
      onOrderUpdated={(updated) => setFullOrder(prev => ({ ...(prev || initialOrder || {}), ...updated } as Order))}
      onMarkAsPaid={(payment) => performDeliver(true, payment)}
      onIgnore={performSilentOutstandingDelivery}
      onCancel={() => setShowDeliverWarning(false)}
    />
  </>
  )
}
