'use client'

import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import toast from 'react-hot-toast'
import {
  X,
  Save,
  User,
  MessageSquare,
  CheckCircle,
  AlertCircle,
  Image as ImageIcon,
  Ruler,
  MessageCircle,
  Download,
  BookMarked,
  Banknote,
  CreditCard,
  PlusCircle,
  WalletCards,
  Receipt,
  Trash2,
  History
} from 'lucide-react'
import { openWhatsApp } from '@/utils/whatsapp'
import { useAssistantContextRegistration } from '@/lib/assistant/page-context'
import { shiftDate, DUE_DATE_BACKDATE_DAYS } from '@/lib/date-utils'
import ImageUpload from './ImageUpload'
import UnifiedNotesInput from './UnifiedNotesInput'
import NumericInput from './NumericInput'
import DatePickerWithStats from './DatePickerWithStats'
import DatePickerForProof from './DatePickerForProof'
import DatePickerForSecondProof from './DatePickerForSecondProof'
import InteractiveImageAnnotation, { ImageAnnotation, DrawingPath, SavedDesignComment, InteractiveImageAnnotationRef, DesignSummaryNote } from './InteractiveImageAnnotation'
import DesignSummarySection from './DesignSummarySection'
import DressImageGenerator from './DressImageGenerator'
import FinalDesignEditor, { DesignLayer, DesignModeToggle, type FinalDesignEditorRef } from './FinalDesignEditor'
import {
  hasFinalDesign, parseFinalDesignComments, saveOrderFinalDesign,
  type DesignMode, type FinalDesignComment,
} from '@/lib/final-design'
import { designImagesFromComments } from '@/lib/design-summary-images'
import { latestDesignEdit } from '@/lib/dress-image-meta'
import { Order, orderService } from '@/lib/services/order-service'
import { issueOrderPaymentReceipt } from '@/lib/services/order-payment-receipt'
import { recordOrderAdditionalPayment } from '@/lib/services/simple-accounting-service'
import type { AdditionalOrderPaymentReceipt } from '@/lib/print-tailoring-receipt'
import { WorkerWithUser } from '@/lib/services/worker-service'
import { useTranslation } from '@/hooks/useTranslation'
import {
  type OrderExpense,
  createPriceExtraId,
  describePriceAdjustment,
  formatAdjustmentDate,
  getOrderPriceBreakdown,
  roundMoney,
  sumOrderExpenses
} from '@/lib/order-price-extras'

const createPaymentId = () =>
  typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`

const getDesignViewLabel = (view: 'front' | 'back') => (view === 'front' ? 'أمام' : 'خلف')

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

interface EditOrderModalProps {
  order: Order | null
  workers: WorkerWithUser[]
  isOpen: boolean
  onClose: () => void
  onSave: (orderId: string, updates: any) => Promise<boolean>
}

export default function EditOrderModal({ order: initialOrder, isOpen, onClose, onSave }: EditOrderModalProps) {
  const voiceSessionRef = useRef({ id: initialOrder?.id, open: isOpen, version: 0 })
  if (voiceSessionRef.current.id !== initialOrder?.id || voiceSessionRef.current.open !== isOpen) {
    voiceSessionRef.current = { id: initialOrder?.id, open: isOpen, version: voiceSessionRef.current.version + 1 }
  }
  const voiceSessionVersion = voiceSessionRef.current.version
  const { t, isArabic } = useTranslation()
  // المساعد الذكي يعرف أي طلب مفتوح للتعديل أمام المدير («هالطلب»).
  useAssistantContextRegistration({ orderNumber: isOpen ? initialOrder?.order_number : null })
  const summaryBusyRef = useRef(false)
  const voiceBusyRef = useRef(false)
  const annotationRef = useRef<InteractiveImageAnnotationRef>(null)
  const initialDesignStateRef = useRef<{ annotations: string; drawings: string; comments: string; hasCustomImage: boolean }>({
    annotations: '[]',
    drawings: '[]',
    comments: '[]',
    hasCustomImage: false
  })
  const latestSavedCommentIdRef = useRef<string | null>(null)
  // Full order data (fetched when lightweight order is missing measurements)
  const [fullOrder, setFullOrder] = useState<Order | null>(null)
  const order = fullOrder || initialOrder
  const [annotationImageSrc, setAnnotationImageSrc] = useState('/front2.png')
  // base64 image loaded from existing order for InteractiveImageAnnotation
  const [currentImageBase64, setCurrentImageBase64] = useState<string | null>(null)

  const [formData, setFormData] = useState({
    orderNumber: '',
    clientName: '',
    clientPhone: '',
    description: '',
    fabric: '',
    price: '',
    paidAmount: '',
    paymentMethod: 'cash' as 'cash' | 'card',
    preDeliveryCashAmount: 0,
    preDeliveryNetworkAmount: 0,
    orderReceivedDate: '',
    dueDate: '',
    proofDeliveryDate: '',
    secondProofDate: '',
    notes: '',
    voiceNotes: [] as Array<{
      id: string
      data: string
      timestamp: number
      duration?: number
      transcription?: string
      translatedText?: string
      translationLanguage?: string
    }>,
    images: [] as string[],
    imageAnnotations: [] as ImageAnnotation[],
    imageDrawings: [] as DrawingPath[],
    customDesignImage: null as File | null,
    savedDesignComments: [] as SavedDesignComment[],
    hasSecondProof: null as 'yes' | 'no' | null,
    hasShakWork: null as 'yes' | 'no' | null,
    designSummaryNotes: [] as DesignSummaryNote[],
    // التصميم النهائي أمام/خلف (migration 20261128120000)
    finalDesignComments: [] as FinalDesignComment[]
  })

  // التصميم النهائي: التوليد يُحفظ فورًا، والرسم عليه يُحفظ مع «حفظ التعديلات».
  const finalEditorRef = useRef<FinalDesignEditorRef>(null)
  const initialFinalDesignRef = useRef('[]')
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
  // «رسمة فعلًا» (شرط لتوليد صورة الفستان): خط مرسوم على الأمام أو الخلف أو صورة تصميم مرفوعة.
  const hasDesignDrawing = useMemo(() => (
    formData.imageDrawings.length > 0 ||
    formData.savedDesignComments.some(comment => (comment.drawings?.length ?? 0) > 0 || !!comment.image) ||
    !!formData.customDesignImage
  ), [formData.imageDrawings.length, formData.savedDesignComments, formData.customDesignImage])
  const showFinalDesign = designMode === 'final' && hasFinalDesign(formData.finalDesignComments)

  const [isSubmitting, setIsSubmitting] = useState(false)
  const [saveSuccess, setSaveSuccess] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [showAddPaymentModal, setShowAddPaymentModal] = useState(false)
  const [newPaymentAmount, setNewPaymentAmount] = useState('')
  const [newPaymentMethod, setNewPaymentMethod] = useState<'cash' | 'card' | null>(null)
  const [pendingPayment, setPendingPayment] = useState<AdditionalOrderPaymentReceipt | null>(null)
  // مصروفات الطلب (migration 20260921120000): تُضاف فوق السعر الأساسي
  const [expenses, setExpenses] = useState<OrderExpense[]>([])
  const [showAddExpenseModal, setShowAddExpenseModal] = useState(false)
  const [newExpenseAmount, setNewExpenseAmount] = useState('')
  const [newExpenseNote, setNewExpenseNote] = useState('')

  // Fetch full order data when opened with lightweight-loaded order
  useEffect(() => {
    if (!isOpen || !initialOrder) {
      setFullOrder(null)
      return
    }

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

  // تحميل بيانات الطلب عند فتح النافذة
  useEffect(() => {
    if (order) {
      // استرجاع البيانات الكاملة من voice_transcriptions إذا كانت موجودة
      let voiceNotesData: any[] = []

      if ((order as any).voice_transcriptions && Array.isArray((order as any).voice_transcriptions)) {
        voiceNotesData = (order as any).voice_transcriptions
      } else if (order.voice_notes && Array.isArray(order.voice_notes)) {
        voiceNotesData = order.voice_notes.map((vn, idx) => ({
          id: `vn-${idx}`,
          data: vn,
          timestamp: Date.now()
        }))
      }

      // استرجاع تعليقات التصميم: أولاً من الأعمدة المستقلة (migration 30)، ثم fallback لـ measurements
      const measurements = order.measurements as any
      const orderAny = order as any
      const savedComments =
        (orderAny.design_comments?.length ? orderAny.design_comments : null) ||
        measurements?.saved_design_comments ||
        []
      // custom_design_image: أولاً من العمود المستقل (migration 33)، ثم fallback لـ measurements
      const customImage = orderAny.custom_design_image || measurements?.custom_design_image || null
      const currentPaidAmount = Number(order.paid_amount) || 0
      // حقل السعر يعرض السعر الأساسي؛ المصروفات تُجمع فوقه عند الحفظ
      const priceBreakdown = getOrderPriceBreakdown(order)
      const storedPreDeliveryCash = Math.max(0, Number(order.pre_delivery_cash_amount) || 0)
      const storedPreDeliveryNetwork = Math.max(0, Number(order.pre_delivery_network_amount) || 0)
      const hasValidStoredPreDeliveryAmounts =
        (order.pre_delivery_cash_amount != null ||
          order.pre_delivery_network_amount != null)
          ? Math.abs(storedPreDeliveryCash + storedPreDeliveryNetwork - currentPaidAmount) < 0.005
          : false
      const normalizedPaymentMethod: 'cash' | 'card' =
        order.payment_method === 'cash' ? 'cash' : 'card'
      const preDeliveryCashAmount = hasValidStoredPreDeliveryAmounts
        ? storedPreDeliveryCash
        : normalizedPaymentMethod === 'cash' ? currentPaidAmount : 0
      const preDeliveryNetworkAmount = hasValidStoredPreDeliveryAmounts
        ? storedPreDeliveryNetwork
        : normalizedPaymentMethod === 'card' ? currentPaidAmount : 0

      // تحميل slot الأمام بشكل افتراضي، أو أول slot موجود
      const frontSlot = savedComments.find((c: SavedDesignComment) => {
        const view = c.view ?? (c.title?.trim().startsWith('أمام') ? 'front' : c.title?.trim().startsWith('خلف') ? 'back' : null)
        return view === 'front'
      })
      const initialSlot = frontSlot || (savedComments.length > 0 ? savedComments[0] : null)
      const annotations =
        initialSlot?.annotations ||
        (orderAny.image_annotations?.length ? orderAny.image_annotations : null) ||
        measurements?.image_annotations ||
        []
      const drawings =
        initialSlot?.drawings ||
        (orderAny.image_drawings?.length ? orderAny.image_drawings : null) ||
        measurements?.image_drawings ||
        []

      latestSavedCommentIdRef.current = initialSlot?.id || null
      if (initialSlot?.view) {
        setAnnotationImageSrc(initialSlot.view === 'back' ? '/back2.png' : '/front2.png')
      } else {
        setAnnotationImageSrc('/front2.png')
      }

      setFormData({
        orderNumber: order.order_number || '',
        clientName: order.client_name,
        clientPhone: order.client_phone,
        description: order.description || '',
        fabric: order.fabric || '',
        price: priceBreakdown.basePrice.toString(),
        paidAmount: currentPaidAmount.toString(),
        paymentMethod: normalizedPaymentMethod,
        preDeliveryCashAmount,
        preDeliveryNetworkAmount,
        orderReceivedDate: order.order_received_date || new Date().toISOString().split('T')[0],
        // للطلبات الجديدة نستخدم customer_due_date مباشرةً؛ للطلبات القديمة نُبقي السلوك السابق (due_date + 2)
        dueDate: order.customer_due_date || shiftDate(order.due_date, DUE_DATE_BACKDATE_DAYS),
        proofDeliveryDate: order.proof_delivery_date || '',
        secondProofDate: order.second_proof_date || '',
        notes: order.notes || '',
        voiceNotes: voiceNotesData,
        images: order.images || [],
        imageAnnotations: annotations,
        imageDrawings: drawings,
        customDesignImage: null as File | null, // File objects are set via handleDesignImageChange
        savedDesignComments: savedComments,
        hasSecondProof: order.has_second_proof === true ? 'yes' : order.has_second_proof === false ? 'no' : null,
        hasShakWork: order.has_shak_work === true ? 'yes' : order.has_shak_work === false ? 'no' : null,
        // ملخص التصميم الصوتي (migration 50): من العمود المستقل، ثم fallback لـ measurements
        designSummaryNotes: (orderAny.design_summary_notes?.length ? orderAny.design_summary_notes : null) || measurements?.design_summary_notes || [],
        finalDesignComments: parseFinalDesignComments(orderAny.final_design_comments)
      })
      initialFinalDesignRef.current = JSON.stringify(parseFinalDesignComments(orderAny.final_design_comments))
      setFinalDesignVersion(version => version + 1)
      setDesignMode('sketch')
      setShowAddPaymentModal(false)
      setNewPaymentAmount('')
      setNewPaymentMethod(null)
      setPendingPayment(null)
      setExpenses(priceBreakdown.expenses)
      setShowAddExpenseModal(false)
      setNewExpenseAmount('')
      setNewExpenseNote('')

      // نحفظ نسخة من التعليقات بدون compositeImage لأنها كبيرة ولا تفيد في المقارنة
      const commentsForComparison = savedComments.map((c: any) => {
        const { compositeImage: _ci, ...rest } = c
        return rest
      })
      initialDesignStateRef.current = {
        annotations: JSON.stringify(annotations),
        drawings: JSON.stringify(drawings),
        comments: JSON.stringify(commentsForComparison),
        hasCustomImage: !!customImage
      }

      // تحميل صورة التصميم المخصصة الموجودة لتمريرها إلى InteractiveImageAnnotation.
      // البنية الجديدة: كل تعليق يحمل صورة عرضه (رابط Storage / base64) داخله، فيستعيدها
      // المكوّن لكل عرض على حدة. في هذه الحالة نُمرّر null للصورة الواحدة المشتركة حتى
      // لا تطغى على العرض الذي لا يملك صورة (فيظهر الفستان الافتراضي الصحيح بدل صورة العرض الآخر).
      // البنية القديمة (تعليقات بعلامة 'custom' فقط): نعتمد على custom_design_image الواحدة.
      const commentsHaveOwnImages = savedComments.some((c: any) =>
        typeof c?.image === 'string' &&
        (c.image.startsWith('data:') || c.image.startsWith('http') || c.image.startsWith('blob:'))
      )
      setCurrentImageBase64(commentsHaveOwnImages ? null : (customImage || null))
    }
  }, [order])

  // السعر الكلي = السعر الأساسي + المصروفات
  const expensesTotal = useMemo(() => sumOrderExpenses(expenses), [expenses])
  const totalPrice = roundMoney((Number(formData.price) || 0) + expensesTotal)
  const priceAdjustments = useMemo(() => getOrderPriceBreakdown(order).adjustments, [order])
  const canAddExpenses = order?.status !== 'delivered' && order?.status !== 'cancelled'
  const parsedNewExpenseAmount = roundMoney(Number(newExpenseAmount) || 0)

  // حساب المبلغ المتبقي
  const remainingAmount = useMemo(() => {
    const paidAmount = Number(formData.paidAmount) || 0
    return Math.max(0, totalPrice - paidAmount)
  }, [totalPrice, formData.paidAmount])
  const hasReceivedPayment = (Number(formData.paidAmount) || 0) > 0
  const parsedNewPaymentAmount =
    Math.round(((Number(newPaymentAmount) || 0) + Number.EPSILON) * 100) / 100
  const previewPaidTotal =
    Math.round((((Number(formData.paidAmount) || 0) + parsedNewPaymentAmount) + Number.EPSILON) * 100) / 100

  const openAddPaymentModal = useCallback(() => {
    if (pendingPayment) {
      toast.error('يوجد دفعة جديدة بانتظار حفظ الطلب')
      return
    }
    if (remainingAmount <= 0) {
      toast.error('تم دفع كامل قيمة الطلب ولا توجد دفعة متبقية')
      return
    }
    setNewPaymentAmount('')
    setNewPaymentMethod(null)
    setShowAddPaymentModal(true)
  }, [pendingPayment, remainingAmount])

  const confirmAddPayment = useCallback(() => {
    const amount = Math.round(((Number(newPaymentAmount) || 0) + Number.EPSILON) * 100) / 100
    if (amount <= 0) {
      toast.error('يرجى إدخال قيمة الدفعة الجديدة')
      return
    }
    if (!newPaymentMethod) {
      toast.error('يرجى تحديد طريقة دفع الدفعة الجديدة')
      return
    }
    if (amount > remainingAmount) {
      toast.error('الدفعة الجديدة لا يمكن أن تتجاوز المبلغ المتبقي')
      return
    }
    const paymentMethod = newPaymentMethod
    const payment: AdditionalOrderPaymentReceipt = {
      id: createPaymentId(),
      amount,
      method: paymentMethod,
      receivedAt: new Date().toISOString(),
    }

    setFormData(prev => {
      const currentPaid = Number(prev.paidAmount) || 0
      const nextPaid = Math.round((currentPaid + amount + Number.EPSILON) * 100) / 100
      return {
        ...prev,
        paidAmount: nextPaid.toFixed(2),
        paymentMethod: currentPaid <= 0 ? paymentMethod : prev.paymentMethod,
        preDeliveryCashAmount:
          prev.preDeliveryCashAmount + (paymentMethod === 'cash' ? amount : 0),
        preDeliveryNetworkAmount:
          prev.preDeliveryNetworkAmount + (paymentMethod === 'card' ? amount : 0),
      }
    })
    setPendingPayment(payment)

    setShowAddPaymentModal(false)
    setNewPaymentAmount('')
    setNewPaymentMethod(null)
    toast.success('تمت إضافة الدفعة؛ اضغط تحديث الطلب لحفظها وطباعة فاتورتها')
  }, [newPaymentAmount, newPaymentMethod, remainingAmount])

  const openAddExpenseModal = useCallback(() => {
    setNewExpenseAmount('')
    setNewExpenseNote('')
    setShowAddExpenseModal(true)
  }, [])

  const confirmAddExpense = useCallback(() => {
    const amount = roundMoney(Number(newExpenseAmount) || 0)
    if (amount <= 0) {
      toast.error('يرجى إدخال مبلغ المصروف')
      return
    }
    setExpenses(prev => [
      ...prev,
      { id: createPriceExtraId(), amount, note: newExpenseNote.trim(), created_at: new Date().toISOString() }
    ])
    setShowAddExpenseModal(false)
    setNewExpenseAmount('')
    setNewExpenseNote('')
    toast.success('تمت إضافة المصروف إلى سعر الطلب؛ اضغط تحديث الطلب لحفظه')
  }, [newExpenseAmount, newExpenseNote])

  const removeExpense = useCallback((expenseId: string) => {
    setExpenses(prev => prev.filter(expense => expense.id !== expenseId))
  }, [])

  // معالجة تغيير الحقول
  const handleInputChange = useCallback((field: string, value: string | string[] | DesignSummaryNote[] | null) => {
    setFormData(prev => ({
      ...prev,
      [field]: value
    }))
  }, [])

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
  }, [])

  // معالجة تغيير التعليقات على الصورة
  const handleImageAnnotationsChange = useCallback((annotations: ImageAnnotation[]) => {
    setFormData(prev => ({
      ...prev,
      imageAnnotations: annotations
    }))
  }, [])

  // معالجة تغيير الرسومات على الصورة
  const handleImageDrawingsChange = useCallback((drawings: DrawingPath[]) => {
    setFormData(prev => ({
      ...prev,
      imageDrawings: drawings
    }))
  }, [])

  // معالجة تغيير صورة التصميم المخصصة
  const handleDesignImageChange = useCallback(async (image: File | null) => {
    setFormData(prev => ({
      ...prev,
      customDesignImage: image
    }))

    if (image) {
      try {
        // على Android، ملفات الكاميرا مدعومة بـ content:// URI قد يصبح غير مستقر
        let safeBlob: Blob = image
        const isAndroid = /android/i.test(navigator.userAgent)
        if (isAndroid) {
          try {
            const buffer = await image.arrayBuffer()
            safeBlob = new Blob([buffer], { type: image.type || 'image/jpeg' })
          } catch { safeBlob = image }
        }
        const reader = new FileReader()
        const base64 = await new Promise<string>((resolve, reject) => {
          reader.onload = () => resolve(reader.result as string)
          reader.onerror = (e) => reject(new Error(`Failed to read image: ${e}`))
          reader.readAsDataURL(safeBlob)
        })
        setCurrentImageBase64(base64)
      } catch (error) {
        console.error('Error converting design image to base64:', error)
      }
    } else {
      setCurrentImageBase64(null)
    }
  }, [])

  // معالجة تغيير التعليقات المحفوظة
  const handleDesignModeChange = useCallback(async (mode: DesignMode) => {
    // تثبيت رسم العرض الحالي في التصميم النهائي قبل إخفائه
    if (mode === 'sketch') await finalEditorRef.current?.flush().catch(() => null)
    setDesignMode(mode)
  }, [])

  // صورة جديدة مولّدة (أو «اعتماد كتصميم نهائي»): تُحفظ في الطلب فورًا لأنها نتيجة مدفوعة.
  const handleFinalDesign = useCallback(async (comments: FinalDesignComment[]) => {
    setFormData(prev => ({ ...prev, finalDesignComments: comments }))
    setFinalDesignVersion(version => version + 1)
    setDesignMode('final')
    const orderId = order?.id
    if (!orderId) return
    if (await saveOrderFinalDesign(orderId, comments)) {
      initialFinalDesignRef.current = JSON.stringify(comments)
    } else {
      toast.error('تعذّر حفظ التصميم النهائي في الطلب؛ سيُحفظ عند «حفظ التعديلات»')
    }
  }, [order?.id])

  /** يُستدعى مع حفظ الطلب: يثبّت الرسم على التصميم النهائي ويحفظه إن تغيّر. */
  const saveFinalDesignIfChanged = async () => {
    if (!order) return
    let comments = formData.finalDesignComments
    if (finalEditorRef.current) {
      try { comments = await finalEditorRef.current.flush() } catch { /* نحفظ آخر نسخة معروفة */ }
    }
    if (JSON.stringify(comments) === initialFinalDesignRef.current) return
    if (await saveOrderFinalDesign(order.id, comments)) {
      initialFinalDesignRef.current = JSON.stringify(comments)
    } else {
      toast.error('تعذّر حفظ تعديلات التصميم النهائي')
    }
  }

  const handleSavedCommentsChange = useCallback((comments: SavedDesignComment[]) => {
    const latestSavedComment =
      comments.length > 0
        ? [...comments].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))[comments.length - 1]
        : null
    latestSavedCommentIdRef.current = latestSavedComment?.id || null

    setFormData(prev => ({
      ...prev,
      savedDesignComments: comments
    }))
  }, [])

  /**
   * هل تغيّر قسم تعليقات التصميم منذ تحميل الطلب؟
   * إذا لم يتغير → لا نُرسل هذه الحقول في التحديث.
   */
  const hasDesignChanged = useCallback((): boolean => {
    const init = initialDesignStateRef.current
    // صورة مخصصة جديدة رُفعت
    if (formData.customDesignImage) return true
    // تغيّر annotations أو drawings
    if (JSON.stringify(formData.imageAnnotations) !== init.annotations) return true
    if (JSON.stringify(formData.imageDrawings) !== init.drawings) return true
    // تغيّر عدد التعليقات المحفوظة
    const currentComments = formData.savedDesignComments.map((c) => {
      const { compositeImage: _ci, ...rest } = c as any
      return rest
    })
    if (JSON.stringify(currentComments) !== init.comments) return true
    return false
  }, [formData.customDesignImage, formData.imageAnnotations, formData.imageDrawings, formData.savedDesignComments])

  const buildSavedCommentsForSubmit = useCallback((customDesignImageBase64?: string, compositeImage?: string | null) => {
    // نُبقي صورة خلفية كل تعليق كما هي (base64/رابط) بدلاً من استبدالها بـ 'custom'
    // حتى تُحفظ صورة كل عرض (أمام/خلف) بشكل مستقل وتُسترجع عند التعديل لاحقاً.
    const allSavedComments = formData.savedDesignComments.map(comment => ({ ...comment }))
    const hasCurrentPayload = formData.imageAnnotations.length > 0 || formData.imageDrawings.length > 0

    if (!hasCurrentPayload) {
      return allSavedComments
    }

    const currentView = annotationRef.current?.getCurrentView() || 'front'
    const viewLabel = currentView === 'front' ? 'أمام' : 'خلف'

    // البحث عن slot العرض الحالي وتحديثه أو إنشاؤه
    const existingSlotIndex = allSavedComments.findIndex(c => {
      const commentView = c.view ?? (c.title?.trim().startsWith('أمام') ? 'front' : c.title?.trim().startsWith('خلف') ? 'back' : null)
      return commentView === currentView
    })

    if (existingSlotIndex >= 0) {
      const updatedComments = [...allSavedComments]
      updatedComments[existingSlotIndex] = {
        ...updatedComments[existingSlotIndex],
        annotations: formData.imageAnnotations,
        drawings: formData.imageDrawings,
        // صورة جديدة رُفعت لهذا العرض → استخدمها؛ وإلا نُبقي صورة العرض الموجودة (رابط/base64)
        image: customDesignImageBase64 || (updatedComments[existingSlotIndex].image || null),
        compositeImage: compositeImage || updatedComments[existingSlotIndex].compositeImage || null,
        view: currentView,
        timestamp: Date.now()
      }
      return updatedComments
    }

    const currentComment: SavedDesignComment = {
      id: `comment_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      timestamp: Date.now(),
      annotations: formData.imageAnnotations,
      drawings: formData.imageDrawings,
      image: customDesignImageBase64 || null,
      title: viewLabel,
      view: currentView,
      compositeImage: compositeImage || null
    }

    return [...allSavedComments, currentComment]
  }, [formData.imageAnnotations, formData.imageDrawings, formData.savedDesignComments])

  // تحميل صور التصاميم (أمام/خلف) إلى جهاز المستخدم
  const handleDownloadDesigns = useCallback(async () => {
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

    const clientName = formData.clientName || 'تصميم'
    const prefix = formData.orderNumber ? `${formData.orderNumber}_${clientName}` : clientName

    for (const comment of downloadable) {
      const view = comment.view ?? (comment.title?.trim().startsWith('أمام') ? 'front' : 'back')
      const viewLabel = view === 'front' ? 'أمام' : 'خلف'
      const fileName = `${prefix}_${viewLabel}.jpg`

      const link = document.createElement('a')
      link.href = comment.compositeImage!
      link.download = fileName
      link.style.display = 'none'
      document.body.appendChild(link)
      link.click()

      await new Promise(resolve => setTimeout(resolve, 1000))
      document.body.removeChild(link)
    }

    toast.success(`تم حفظ ${downloadable.length} ${downloadable.length === 1 ? 'تصميم' : 'تصميمين'}`)
  }, [formData.savedDesignComments, formData.clientName, formData.orderNumber])

  // الأعلام الآن أعمدة boolean مستقلة (migration 29)
  const isOrderNeedsReview = (o: any) => o?.needs_review === true

  const isOrderPreBooking = (o: any) => o?.is_pre_booking === true

  // إرسال النموذج
  const handleSubmit = async (e: React.FormEvent, clearReview = false, clearPreBooking = false) => {
    e.preventDefault()

    if (!order) return

    // التحقق من الحقول المطلوبة (رقم الطلب اختياري - سيتم توليده تلقائياً)
    if (!formData.clientName || !formData.clientPhone || !formData.dueDate || !formData.price) {
      setSaveError(t('fill_required_fields') || 'يرجى تعبئة الحقول المطلوبة')
      return
    }

    if (!formData.hasSecondProof) {
      setSaveError('يرجى تحديد هل يوجد بروفا ثانية أم لا')
      return
    }

    if (!formData.hasShakWork) {
      setSaveError('يرجى تحديد هل يوجد أعمال شك أم لا')
      return
    }

    if (voiceBusyRef.current || summaryBusyRef.current || annotationRef.current?.isTranscribing()) {
      setSaveError('جارٍ تحويل التسجيل الصوتي إلى نص. يرجى الانتظار لحظات حتى يظهر النص ثم احفظ الطلب.')
      return
    }

    if (totalPrice + 0.005 < (Number(formData.paidAmount) || 0)) {
      setSaveError('السعر الكلي للطلب (مع المصروفات) أقل من المبلغ المدفوع')
      return
    }

    setIsSubmitting(true)
    setSaveError(null)

    try {
      console.log('📦 Updating order...')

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
      const price = totalPrice
      const paidAmount = Number(formData.paidAmount) || 0

      // تحويل صورة التصميم المخصصة إلى base64 إذا كانت موجودة
      let customDesignImageBase64: string | undefined = undefined
      if (formData.customDesignImage) {
        try {
          // على Android، ملفات الكاميرا مدعومة بـ content:// URI قد يصبح غير مستقر
          let safeBlob: Blob = formData.customDesignImage
          const isAndroid = /android/i.test(navigator.userAgent)
          if (isAndroid) {
            try {
              const buffer = await formData.customDesignImage.arrayBuffer()
              safeBlob = new Blob([buffer], { type: formData.customDesignImage.type || 'image/jpeg' })
            } catch { safeBlob = formData.customDesignImage }
          }
          const reader = new FileReader()
          customDesignImageBase64 = await new Promise<string>((resolve, reject) => {
            reader.onload = () => resolve(reader.result as string)
            reader.onerror = (e) => reject(new Error(`Failed to read image: ${e}`))
            reader.readAsDataURL(safeBlob)
          })
          const imageSizeKB = Math.round(customDesignImageBase64.length / 1024)
          console.log(`📸 Custom design image converted to base64: ${imageSizeKB}KB`)

          // التحقق من الحجم (الحد الأقصى 10MB)
          if (imageSizeKB > 10 * 1024) {
            toast.error(`حجم الصورة كبير جداً (${Math.round(imageSizeKB / 1024)}MB). الحد الأقصى هو 10MB`)
            setIsSubmitting(false)
            return
          }
        } catch (imageError) {
          console.error('❌ Error converting image to base64:', imageError)
          toast.error('خطأ في تحويل الصورة')
          setIsSubmitting(false)
          return
        }
      }

      // توليد صورة مركّبة (compositeImage) فقط إذا تغيّر قسم التصميم
      const designChanged = hasDesignChanged()
      let compositeImage: string | null = null
      if (designChanged && (formData.imageAnnotations.length > 0 || formData.imageDrawings.length > 0)) {
        try {
          compositeImage = await annotationRef.current?.generateCompositeImage() || null
        } catch (err) {
          console.error('⚠️ Failed to generate composite image:', err)
        }
      }

      const allSavedComments = designChanged
        ? buildSavedCommentsForSubmit(customDesignImageBase64, compositeImage)
        : undefined

      // التصميم النهائي يُحفظ في عموده مباشرة (لا يمر عبر بوابة حفظ صفحة الطلبات)
      await saveFinalDesignIfChanged()

      // تحديث الطلب
      const saveSucceeded = await onSave(order.id, {
        ...(clearReview ? { needs_review: false } : {}),
        ...(clearPreBooking ? { is_pre_booking: false } : {}),
        measurements: order.measurements || {},
        // ملخص التصميم الصوتي - عمود مستقل (migration 50)
        design_summary_notes: formData.designSummaryNotes,
        order_number: formData.orderNumber && formData.orderNumber.trim() !== '' ? formData.orderNumber.trim() : undefined,
        client_name: formData.clientName,
        client_phone: formData.clientPhone,
        description: formData.description,
        has_second_proof: formData.hasSecondProof === 'yes',
        has_shak_work: formData.hasShakWork === 'yes',
        // إرسال null بدلاً من undefined للحقول النصية القابلة للحذف (للتأكد من حفظ الحذف في قاعدة البيانات)
        fabric: formData.fabric || null,
        price: price,
        order_expenses: expenses,
        payment_method: formData.paymentMethod,
        order_received_date: formData.orderReceivedDate,
        due_date: shiftDate(formData.dueDate, -DUE_DATE_BACKDATE_DAYS),
        customer_due_date: formData.dueDate,  // migration 49: التاريخ الحقيقي للزبون
        proof_delivery_date: formData.proofDeliveryDate && formData.proofDeliveryDate !== '' ? formData.proofDeliveryDate : null,
        // إبقاء NULL للطلبات القديمة إن لم يُعدّل الموعد؛ عندها يستمر العرض المحسوب القديم.
        second_proof_date: formData.hasSecondProof === 'yes' ? (formData.secondProofDate || null) : null,
        notes: formData.notes || null,
        // إرسال مصفوفة فارغة إذا تم حذف جميع العناصر (للتأكد من حفظ الحذف في قاعدة البيانات)
        voice_notes: voiceNotesData,
        voice_transcriptions: voiceTranscriptions,
        images: formData.images,
        // قسم التصميم: لا نُرسله إلا إذا تغيّر فعلاً
        ...(designChanged && {
          saved_design_comments: allSavedComments,
          image_annotations: formData.imageAnnotations,
          image_drawings: formData.imageDrawings,
          custom_design_image: customDesignImageBase64,  // عمود مستقل (migration 33)
        }),
        paid_amount: paidAmount,
        pre_delivery_cash_amount: formData.preDeliveryCashAmount,
        pre_delivery_network_amount: formData.preDeliveryNetworkAmount,
        updated_at: new Date().toISOString()
      })

      if (!saveSucceeded) {
        setSaveError(t('order_update_error') || 'حدث خطأ أثناء تحديث الطلب')
        return
      }

      if (pendingPayment) {
        try {
          const refreshedOrder = await orderService.getById(order.id)
          if (!refreshedOrder.data) {
            throw new Error(refreshedOrder.error || 'تعذّر تحميل الطلب بعد حفظ الدفعة')
          }

          // سجل الدفعة المستقل: يُظهرها بتاريخها في سجل الصندوق والواردات.
          // فشله لا يوقف الفوترة؛ يبقى المبلغ محسوباً ضمن العربون كما كان سابقاً.
          const paymentRecord = {
            paymentId: pendingPayment.id,
            orderId: order.id,
            amount: pendingPayment.amount,
            method: pendingPayment.method,
            occurredAt: pendingPayment.receivedAt,
          }
          let paymentRecorded = false
          try {
            await recordOrderAdditionalPayment(paymentRecord)
            paymentRecorded = true
          } catch (recordError) {
            console.error('⚠️ Failed to record additional payment:', recordError)
            toast(
              `حُفظت الدفعة على الطلب لكنها لم تُسجَّل كحركة مستقلة في الصندوق/الواردات: ${
                recordError instanceof Error ? recordError.message : ''
              }`,
              { icon: '⚠️' }
            )
          }

          const receiptResult = await issueOrderPaymentReceipt(
            refreshedOrder.data,
            pendingPayment
          )

          if (paymentRecorded && pendingPayment.method === 'card' && receiptResult.invoiceCode) {
            await recordOrderAdditionalPayment({
              ...paymentRecord,
              alostazInvoiceCode: receiptResult.invoiceCode,
            }).catch((codeError) => {
              console.error('⚠️ Failed to attach Alostaz code to payment:', codeError)
            })
          }

          if (receiptResult.missingQr) {
            toast('تعذّر جلب رمز QR من الأستاذ الآن؛ طُبعت فاتورة الشبكة بدونه.', { icon: '⚠️', duration: 7000 })
          }

          if (pendingPayment.method === 'card' && !receiptResult.accountingAlreadySent) {
            toast.success(`تم إرسال دفعة الشبكة للمحاسبة — ${receiptResult.invoiceCode}`)
          }
          if (receiptResult.accountingWarning) {
            toast(receiptResult.accountingWarning, { icon: '⚠️' })
          }
          toast.success(`أُضيفت فاتورة الدفعة للطلب ${receiptResult.orderNumber} إلى طابور الطباعة`, {
            icon: '🧾',
          })
          setPendingPayment(null)
        } catch (paymentError) {
          const message = paymentError instanceof Error
            ? paymentError.message
            : 'تعذّرت معالجة فاتورة الدفعة'
          setSaveError(`تم حفظ الدفعة في الطلب، لكن لم تكتمل الفوترة: ${message}. اضغط «تحديث الطلب» لإعادة المحاولة.`)
          toast.error(`تم حفظ الدفعة، لكن لم تكتمل الفوترة: ${message}`)
          return
        }
      }

      setSaveSuccess(true)
      setTimeout(() => setSaveSuccess(false), 1200)

      setTimeout(() => {
        onClose()
      }, 1500)

    } catch (error) {
      console.error('❌ Error updating order:', error)
      setSaveError(t('order_update_error') || 'حدث خطأ أثناء تحديث الطلب')
    } finally {
      setIsSubmitting(false)
    }
  }

  // حفظ التعديلات وإرسال رسالة واتساب
  const handleSubmitAndSendWhatsApp = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!order) return

    // التحقق من وجود رقم الهاتف
    if (!formData.clientPhone || formData.clientPhone.trim() === '') {
      toast.error('يجب إدخال رقم هاتف العميل لإرسال رسالة واتساب', {
        icon: '⚠️',
      })
      return
    }

    // التحقق من الحقول المطلوبة (رقم الطلب اختياري - سيتم توليده تلقائياً)
    if (!formData.clientName || !formData.clientPhone || !formData.dueDate || !formData.price) {
      setSaveError(t('fill_required_fields') || 'يرجى تعبئة الحقول المطلوبة')
      return
    }

    if (!formData.hasSecondProof) {
      setSaveError('يرجى تحديد هل يوجد بروفا ثانية أم لا')
      return
    }

    if (!formData.hasShakWork) {
      setSaveError('يرجى تحديد هل يوجد أعمال شك أم لا')
      return
    }

    if (voiceBusyRef.current || summaryBusyRef.current || annotationRef.current?.isTranscribing()) {
      setSaveError('جارٍ تحويل التسجيل الصوتي إلى نص. يرجى الانتظار لحظات حتى يظهر النص ثم احفظ الطلب.')
      return
    }

    if (totalPrice + 0.005 < (Number(formData.paidAmount) || 0)) {
      setSaveError('السعر الكلي للطلب (مع المصروفات) أقل من المبلغ المدفوع')
      return
    }

    setIsSubmitting(true)
    setSaveError(null)

    try {
      console.log('📦 Updating order and sending WhatsApp...')

      // تحويل الملاحظات الصوتية إلى مصفوفة من strings
      const voiceNotesData = formData.voiceNotes.map(vn => vn.data)

      // حفظ البيانات الكاملة للملاحظات الصوتية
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
      const price = totalPrice
      const paidAmount = Number(formData.paidAmount) || 0

      // تحويل صورة التصميم المخصصة إلى base64 إذا كانت موجودة
      let customDesignImageBase64: string | undefined = undefined
      if (formData.customDesignImage) {
        try {
          // على Android، ملفات الكاميرا مدعومة بـ content:// URI قد يصبح غير مستقر
          let safeBlob: Blob = formData.customDesignImage
          const isAndroid = /android/i.test(navigator.userAgent)
          if (isAndroid) {
            try {
              const buffer = await formData.customDesignImage.arrayBuffer()
              safeBlob = new Blob([buffer], { type: formData.customDesignImage.type || 'image/jpeg' })
            } catch { safeBlob = formData.customDesignImage }
          }
          const reader = new FileReader()
          customDesignImageBase64 = await new Promise<string>((resolve, reject) => {
            reader.onload = () => resolve(reader.result as string)
            reader.onerror = (e) => reject(new Error(`Failed to read image: ${e}`))
            reader.readAsDataURL(safeBlob)
          })
          const imageSizeKB = Math.round(customDesignImageBase64.length / 1024)
          console.log(`📸 Custom design image converted to base64: ${imageSizeKB}KB`)

          if (imageSizeKB > 10 * 1024) {
            toast.error(`حجم الصورة كبير جداً (${Math.round(imageSizeKB / 1024)}MB). الحد الأقصى هو 10MB`)
            setIsSubmitting(false)
            return
          }
        } catch (imageError) {
          console.error('❌ Error converting image to base64:', imageError)
          toast.error('خطأ في تحويل الصورة')
          setIsSubmitting(false)
          return
        }
      }

      // توليد صورة مركّبة (compositeImage) فقط إذا تغيّر قسم التصميم
      const designChanged = hasDesignChanged()
      let compositeImage: string | null = null
      if (designChanged && (formData.imageAnnotations.length > 0 || formData.imageDrawings.length > 0)) {
        try {
          compositeImage = await annotationRef.current?.generateCompositeImage() || null
        } catch (err) {
          console.error('⚠️ Failed to generate composite image:', err)
        }
      }

      const allSavedComments = designChanged
        ? buildSavedCommentsForSubmit(customDesignImageBase64, compositeImage)
        : undefined

      // التصميم النهائي يُحفظ في عموده مباشرة (لا يمر عبر بوابة حفظ صفحة الطلبات)
      await saveFinalDesignIfChanged()

      // تحديث الطلب
      const saveSucceeded = await onSave(order.id, {
        measurements: order.measurements || {},
        // ملخص التصميم الصوتي - عمود مستقل (migration 50)
        design_summary_notes: formData.designSummaryNotes,
        order_number: formData.orderNumber && formData.orderNumber.trim() !== '' ? formData.orderNumber.trim() : undefined,
        client_name: formData.clientName,
        client_phone: formData.clientPhone,
        description: formData.description,
        has_second_proof: formData.hasSecondProof === 'yes',
        has_shak_work: formData.hasShakWork === 'yes',
        // إرسال null بدلاً من undefined للحقول النصية القابلة للحذف (للتأكد من حفظ الحذف في قاعدة البيانات)
        fabric: formData.fabric || null,
        price: price,
        order_expenses: expenses,
        payment_method: formData.paymentMethod,
        order_received_date: formData.orderReceivedDate,
        due_date: shiftDate(formData.dueDate, -DUE_DATE_BACKDATE_DAYS),
        customer_due_date: formData.dueDate,  // migration 49: التاريخ الحقيقي للزبون
        proof_delivery_date: formData.proofDeliveryDate && formData.proofDeliveryDate !== '' ? formData.proofDeliveryDate : null,
        // إبقاء NULL للطلبات القديمة إن لم يُعدّل الموعد؛ عندها يستمر العرض المحسوب القديم.
        second_proof_date: formData.hasSecondProof === 'yes' ? (formData.secondProofDate || null) : null,
        notes: formData.notes || null,
        // إرسال مصفوفة فارغة إذا تم حذف جميع العناصر (للتأكد من حفظ الحذف في قاعدة البيانات)
        voice_notes: voiceNotesData,
        voice_transcriptions: voiceTranscriptions,
        images: formData.images,
        // قسم التصميم: لا نُرسله إلا إذا تغيّر فعلاً
        ...(designChanged && {
          saved_design_comments: allSavedComments,
          image_annotations: formData.imageAnnotations,
          image_drawings: formData.imageDrawings,
          custom_design_image: customDesignImageBase64,  // عمود مستقل (migration 33)
        }),
        paid_amount: paidAmount,
        pre_delivery_cash_amount: formData.preDeliveryCashAmount,
        pre_delivery_network_amount: formData.preDeliveryNetworkAmount,
        updated_at: new Date().toISOString()
      })

      if (!saveSucceeded) {
        setSaveError(t('order_update_error') || 'حدث خطأ أثناء تحديث الطلب')
        return
      }

      setSaveSuccess(true)
      setTimeout(() => setSaveSuccess(false), 1200)

      // فتح واتساب مع الرسالة المجهزة
      try {
        openWhatsApp({
          clientName: formData.clientName,
          clientPhone: formData.clientPhone,
          orderNumber: formData.orderNumber || undefined,
          proofDeliveryDate: formData.proofDeliveryDate || undefined,
          dueDate: formData.dueDate,
          hasSecondProof: formData.hasSecondProof === 'yes',
          secondProofDate: formData.hasSecondProof === 'yes'
            ? (formData.secondProofDate || shiftDate(formData.dueDate, -(DUE_DATE_BACKDATE_DAYS + 1)))
            : undefined,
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

      setTimeout(() => {
        onClose()
      }, 2000)

    } catch (error) {
      console.error('❌ Error updating order:', error)
      setSaveError(t('order_update_error') || 'حدث خطأ أثناء تحديث الطلب')
    } finally {
      setIsSubmitting(false)
    }
  }

  if (!order) return null

  return (
    <>
      <AnimatePresence>
        {isOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            {/* خلفية مظلمة */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-black/50 backdrop-blur-sm"
              onClick={onClose}
            />

            {/* النافذة المنبثقة */}
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative bg-gradient-to-br from-pink-50 via-purple-50 to-blue-50 rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-y-auto"
            >
              {/* رأس النافذة */}
              <div className="sticky top-0 bg-gradient-to-r from-pink-500 to-purple-600 border-b border-pink-200 p-6 rounded-t-2xl z-30 shadow-lg">
                <div className="flex items-center justify-between">
                  <h2 className="text-2xl font-bold text-white">{t('edit_order')}</h2>
                  <button
                    onClick={onClose}
                    className="p-2 text-white/80 hover:text-white transition-colors duration-300 hover:bg-white/10 rounded-lg"
                  >
                    <X className="w-6 h-6" />
                  </button>
                </div>
              </div>

              {/* محتوى النموذج */}
              <form id="edit-order-form" onSubmit={handleSubmit} className="p-6 space-y-6">
                {/* المعلومات الأساسية */}
                <div className="bg-white/80 backdrop-blur-sm rounded-2xl p-8 border border-pink-100">
                  <h3 className="text-xl font-bold text-gray-800 mb-6 flex items-center space-x-2 space-x-reverse">
                    <User className="w-5 h-5 text-pink-600" />
                    <span>{t('basic_information')}</span>
                  </h3>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-6">
                    {/* الصف الأول: اسم العميل | رقم الهاتف | موعد تسليم البروفا */}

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
                        disabled={isSubmitting}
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

                    {/* 3. موعد تسليم البروفا - تقويم أخضر */}
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        {isArabic
                          ? (formData.hasSecondProof === 'yes' ? 'موعد تسليم البروفا الأولى' : 'موعد تسليم البروفا')
                          : (formData.hasSecondProof === 'yes' ? 'First Proof Delivery Date' : 'Proof Delivery Date')}
                      </label>
                      <DatePickerForProof
                        selectedDate={formData.proofDeliveryDate}
                        onChange={(date) => handleInputChange('proofDeliveryDate', date)}
                        minDate={new Date()}
                        required={false}
                      />
                    </div>

                    {/* الصف الثاني: موعد التسليم | رقم الطلب | تاريخ استلام الطلب */}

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
                      />
                    </div>

                    {/* 5. نوع القماش */}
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

                    {/* 6. تاريخ استلام الطلب (تلقائي) */}
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        {t('order_received_date')}
                      </label>
                      <input
                        type="date"
                        value={formData.orderReceivedDate}
                        onChange={(e) => handleInputChange('orderReceivedDate', e.target.value)}
                        className="w-full px-4 py-3 bg-gray-50 border border-gray-300 rounded-lg text-gray-700"
                        disabled
                      />
                    </div>

                    {/* الصف الثالث: السعر | الدفعة المستلمة | الدفعة المتبقية */}

                    {/* 7. السعر */}
                    <div>
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <label className="block text-sm font-medium text-gray-700">
                          {expenses.length > 0 ? 'السعر الأساسي (ر.س) *' : t('price_sar')}
                        </label>
                        {canAddExpenses && (
                          <button
                            type="button"
                            onClick={openAddExpenseModal}
                            disabled={isSubmitting}
                            className="inline-flex items-center gap-1 text-xs font-bold text-pink-600 transition-colors hover:text-pink-700 disabled:cursor-not-allowed disabled:text-gray-400"
                          >
                            <PlusCircle className="h-4 w-4" />
                            <span>إضافة مصروفات للطلب</span>
                          </button>
                        )}
                      </div>
                      <NumericInput
                        value={formData.price}
                        onChange={(value) => handleInputChange('price', value)}
                        type="price"
                        placeholder="0"
                        required
                        disabled={isSubmitting}
                      />
                    </div>

                    {/* 8. الدفعة المستلمة */}
                    <div>
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <label className="block text-sm font-medium text-gray-700">
                          {t('paid_amount')}
                        </label>
                        <button
                          type="button"
                          onClick={openAddPaymentModal}
                          disabled={isSubmitting || !formData.price || remainingAmount <= 0 || !!pendingPayment}
                          className="inline-flex items-center gap-1 text-xs font-bold text-pink-600 transition-colors hover:text-pink-700 disabled:cursor-not-allowed disabled:text-gray-400"
                        >
                          <PlusCircle className="h-4 w-4" />
                          <span>{pendingPayment ? 'دفعة بانتظار الحفظ' : 'إضافة دفعة جديدة'}</span>
                        </button>
                      </div>
                      <NumericInput
                        value={formData.paidAmount}
                        onChange={() => undefined}
                        type="price"
                        placeholder="0"
                        disabled
                      />
                      <p className="mt-1.5 text-xs text-gray-500">
                        هذا الحقل للعرض فقط؛ تُضاف الدفعات من زر «إضافة دفعة جديدة».
                      </p>
                    </div>

                    {/* 9. الدفعة المتبقية (للعرض فقط) */}
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        {t('remaining_amount')}
                      </label>
                      <div className="w-full px-4 py-3 bg-gray-100 border border-gray-300 rounded-lg text-gray-700 font-semibold">
                        {remainingAmount.toFixed(2)} {t('sar')}
                      </div>
                    </div>

                    {/* تفصيل السعر: الأساسي + المصروفات = الكلي */}
                    {expenses.length > 0 && (
                      <div className="col-span-2 sm:col-span-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3 sm:p-4">
                        <div className="mb-3 flex items-center gap-2 text-sm font-bold text-amber-900">
                          <Receipt className="h-4 w-4" />
                          <span>مصروفات الطلب</span>
                        </div>
                        <ul className="space-y-2">
                          {expenses.map(expense => (
                            <li
                              key={expense.id}
                              className="flex items-start justify-between gap-3 rounded-lg border border-amber-100 bg-white px-3 py-2"
                            >
                              <div className="min-w-0">
                                <p className="font-semibold text-gray-800" dir="ltr">
                                  {expense.amount.toFixed(2)} {t('sar')}
                                </p>
                                {expense.note && (
                                  <p className="mt-0.5 whitespace-pre-wrap break-words text-xs text-gray-600">{expense.note}</p>
                                )}
                              </div>
                              {canAddExpenses && (
                                <button
                                  type="button"
                                  onClick={() => removeExpense(expense.id)}
                                  disabled={isSubmitting}
                                  aria-label="حذف المصروف"
                                  className="shrink-0 rounded-lg p-1.5 text-red-500 transition hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                        <div className="mt-3 grid grid-cols-3 gap-2 border-t border-amber-200 pt-3 text-center text-xs sm:text-sm">
                          <div>
                            <p className="text-gray-500">السعر الأساسي</p>
                            <p className="mt-0.5 font-bold text-gray-800" dir="ltr">
                              {(Number(formData.price) || 0).toFixed(2)} {t('sar')}
                            </p>
                          </div>
                          <div>
                            <p className="text-gray-500">المصروفات</p>
                            <p className="mt-0.5 font-bold text-amber-700" dir="ltr">
                              + {expensesTotal.toFixed(2)} {t('sar')}
                            </p>
                          </div>
                          <div>
                            <p className="text-gray-500">السعر الكلي</p>
                            <p className="mt-0.5 font-bold text-pink-700" dir="ltr">
                              {totalPrice.toFixed(2)} {t('sar')}
                            </p>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* سجل تعديل سعر الطلب (من نافذة تنبيه الدفعة المتبقية) */}
                    {priceAdjustments.length > 0 && (
                      <div className="col-span-2 sm:col-span-3 rounded-xl border border-violet-200 bg-violet-50/70 p-3 sm:p-4">
                        <div className="mb-2 flex items-center gap-2 text-sm font-bold text-violet-900">
                          <History className="h-4 w-4" />
                          <span>تنبيه: تم تعديل سعر هذا الطلب</span>
                        </div>
                        <ul className="space-y-2">
                          {priceAdjustments.map(adjustment => (
                            <li key={adjustment.id} className="rounded-lg border border-violet-100 bg-white px-3 py-2 text-xs text-gray-700">
                              <p className="font-medium">{describePriceAdjustment(adjustment)}</p>
                              {adjustment.reason && (
                                <p className="mt-1 whitespace-pre-wrap break-words text-gray-600">السبب: {adjustment.reason}</p>
                              )}
                              <p className="mt-1 text-[11px] text-gray-400">
                                {[formatAdjustmentDate(adjustment.created_at), adjustment.created_by_name].filter(Boolean).join(' • ')}
                              </p>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* الصف الأخير: طريقة الدفع | هل يوجد بروفا ثانية */}
                    <div className="col-span-2 sm:col-span-3">
                      <div className="grid grid-cols-2 gap-3 sm:gap-4">
                        {/* 10. طريقة دفع الدفعة المستلمة */}
                        <div className="rounded-xl border border-gray-200 bg-gray-50/70 p-3 sm:p-4">
                          <label className="block text-sm font-medium text-gray-700 mb-3">
                            طريقة الدفع المسجلة
                          </label>
                          <div className="flex flex-wrap gap-x-6 gap-y-2">
                            <label className="flex cursor-not-allowed items-center gap-2 opacity-60">
                              <input
                                type="radio"
                                name="paymentMethodEdit"
                                value="cash"
                                checked={hasReceivedPayment && formData.paymentMethod === 'cash'}
                                readOnly
                                className="w-5 h-5 text-green-600 border-gray-300 focus:ring-green-500 disabled:cursor-not-allowed"
                                disabled
                              />
                              <span className="flex items-center gap-1.5 text-gray-700 font-medium">
                                <Banknote className="w-4 h-4 text-green-600" />
                                كاش
                              </span>
                            </label>
                            <label className="flex cursor-not-allowed items-center gap-2 opacity-60">
                              <input
                                type="radio"
                                name="paymentMethodEdit"
                                value="card"
                                checked={hasReceivedPayment && formData.paymentMethod === 'card'}
                                readOnly
                                className="w-5 h-5 text-blue-600 border-gray-300 focus:ring-blue-500 disabled:cursor-not-allowed"
                                disabled
                              />
                              <span className="flex items-center gap-1.5 text-gray-700 font-medium">
                                <CreditCard className="w-4 h-4 text-blue-600" />
                                شبكة
                              </span>
                            </label>
                          </div>
                          <p className="mt-3 border-t border-gray-200 pt-3 text-xs text-gray-600">
                            <span className="font-medium">توزيع المدفوع الحالي: </span>
                            <span className="font-semibold text-green-700">
                              كاش {formData.preDeliveryCashAmount.toFixed(2)} {t('sar')}
                            </span>
                            <span className="mx-1.5 text-gray-400">•</span>
                            <span className="font-semibold text-blue-700">
                              شبكة {formData.preDeliveryNetworkAmount.toFixed(2)} {t('sar')}
                            </span>
                          </p>
                        </div>

                        {/* 11. هل يوجد بروفا ثانية؟ */}
                        <div className="rounded-xl border border-gray-200 bg-gray-50/70 p-3 sm:p-4">
                          <label className="block text-sm font-medium text-gray-700 mb-3">
                            هل يوجد بروفا ثانية؟ <span className="text-red-500">*</span>
                          </label>
                          <div className="flex flex-wrap gap-x-6 gap-y-2">
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="radio"
                                name="hasSecondProofEdit"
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
                                name="hasSecondProofEdit"
                                value="no"
                                checked={formData.hasSecondProof === 'no'}
                                onChange={(e) => handleInputChange('hasSecondProof', e.target.value)}
                                className="w-5 h-5 text-pink-600 border-gray-300 focus:ring-pink-500 cursor-pointer"
                                disabled={isSubmitting}
                              />
                              <span className="text-gray-700 font-medium">لا</span>
                            </label>
                          </div>

                          {formData.hasSecondProof === 'yes' && (
                            <div className="mt-4 border-t border-amber-200 pt-4">
                              <label className="block text-sm font-medium text-amber-800 mb-2">
                                {isArabic ? 'موعد تسليم البروفا الثانية' : 'Second Proof Delivery Date'}
                              </label>
                              <DatePickerForSecondProof
                                selectedDate={
                                  formData.secondProofDate ||
                                  (formData.dueDate
                                    ? shiftDate(formData.dueDate, -(DUE_DATE_BACKDATE_DAYS + 1))
                                    : '')
                                }
                                onChange={(date) => handleInputChange('secondProofDate', date)}
                                minDate={new Date()}
                              />
                              <p className="mt-1.5 text-xs text-amber-700">
                                {isArabic
                                  ? 'يمكن تعديل هذا الموعد بشكل مستقل عن موعد التسليم النهائي.'
                                  : 'This date can be changed independently from the final delivery date.'}
                              </p>
                            </div>
                          )}
                        </div>

                        {/* هل يوجد أعمال شك؟ — سحب العلم يلغي أي إنهاء شك مسجّل على الطلب */}
                        <div className="rounded-xl border border-gray-200 bg-gray-50/70 p-3 sm:p-4">
                          <label className="block text-sm font-medium text-gray-700 mb-3">
                            هل يوجد أعمال شك؟ <span className="text-red-500">*</span>
                          </label>
                          <div className="flex flex-wrap gap-x-6 gap-y-2">
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="radio"
                                name="hasShakWorkEdit"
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
                                name="hasShakWorkEdit"
                                value="no"
                                checked={formData.hasShakWork === 'no'}
                                onChange={(e) => handleInputChange('hasShakWork', e.target.value)}
                                className="w-5 h-5 text-pink-600 border-gray-300 focus:ring-pink-500 cursor-pointer"
                                disabled={isSubmitting}
                              />
                              <span className="text-gray-700 font-medium">لا</span>
                            </label>
                          </div>
                          {order?.shak_completed && formData.hasShakWork === 'no' && (
                            <p className="mt-3 text-xs text-red-700 bg-red-50 border border-red-100 rounded-lg px-3 py-2">
                              عمل الشك مُسجَّل كمنتهٍ على هذا الطلب — الحفظ بـ«لا» سيلغي هذا التسجيل.
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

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
                    imageSrc={annotationImageSrc}
                    annotations={formData.imageAnnotations}
                    onAnnotationsChange={handleImageAnnotationsChange}
                    drawings={formData.imageDrawings}
                    onDrawingsChange={handleImageDrawingsChange}
                    customImage={formData.customDesignImage}
                    onImageChange={handleDesignImageChange}
                    disabled={isSubmitting}
                    savedComments={formData.savedDesignComments}
                    onSavedCommentsChange={handleSavedCommentsChange}
                    showSaveButton={true}
                    currentImageBase64={currentImageBase64}
                    designSummaryNotes={formData.designSummaryNotes}
                    onDesignSummaryNotesChange={(notes) => handleInputChange('designSummaryNotes', notes)}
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
                        key={`${order.id}:${finalDesignVersion}`}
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
                    onNotesChange={(notes) => handleInputChange('designSummaryNotes', notes)}
                    getDesignImages={() => designImagesFromComments(formData.savedDesignComments)}
                  />
                )}

                {/* صور التصميم */}
                <div className="bg-white/80 backdrop-blur-sm rounded-2xl p-6 sm:p-8 border border-pink-100 relative z-20">
                  <h3 className="text-lg sm:text-xl font-bold text-gray-800 mb-4 sm:mb-6 flex items-center space-x-2 space-x-reverse">
                    <ImageIcon className="w-5 h-5 text-pink-600" />
                    <span>صور التصميم</span>
                  </h3>

                  <ImageUpload
                    images={formData.images}
                    onImagesChange={(images) => {
                      // رفع صور جديدة (لا حذف أو ترتيب) يطلق «التوليد التلقائي» إن كان مفعّلًا.
                      if (images.length > formData.images.length) setDesignUploadSignal(signal => signal + 1)
                      handleInputChange('images', images)
                    }}
                    alwaysShowDeleteOnMobileAndTablet={true}
                  />
                </div>

                {/* صورة الفستان بالذكاء الاصطناعي — تُحفظ في الطلب فور توليدها */}
                <DressImageGenerator
                  className="bg-white/80 backdrop-blur-sm rounded-2xl p-6 sm:p-8 border border-pink-100"
                  orderId={order.id}
                  photos={formData.images}
                  autoGenerateSignal={designUploadSignal}
                  designChangedAt={designChangedAt}
                  hasDrawing={hasDesignDrawing}
                  getDesignImages={() => designImagesFromComments(formData.savedDesignComments)}
                  summaryNotes={formData.designSummaryNotes}
                  fabric={formData.fabric}
                  onFinalDesign={handleFinalDesign}
                  finalDesignComments={formData.finalDesignComments}
                  onFinalDesignAfterRemoval={comments => {
                    initialFinalDesignRef.current = JSON.stringify(comments)
                    setFormData(prev => ({ ...prev, finalDesignComments: comments }))
                    setFinalDesignVersion(version => version + 1)
                    if (!comments.length) setDesignMode('sketch')
                  }}
                  disabled={isSubmitting}
                />

                {/* ملاحظات إضافية */}
                <div className="bg-white/80 backdrop-blur-sm rounded-2xl p-6 sm:p-8 border border-pink-100">
                  <h3 className="text-lg sm:text-xl font-bold text-gray-800 mb-4 sm:mb-6 flex items-center space-x-2 space-x-reverse">
                    <MessageSquare className="w-5 h-5 text-pink-600" />
                    <span>ملاحظات إضافية</span>
                  </h3>

                  <UnifiedNotesInput
                    key={`${order.id}:${voiceSessionVersion}`}
                    isSessionActive={() => voiceSessionRef.current.open && voiceSessionRef.current.version === voiceSessionVersion}
                    notes={formData.notes}
                    voiceNotes={formData.voiceNotes}
                    onNotesChange={(notes) => handleInputChange('notes', notes)}
                    onVoiceNotesChange={handleVoiceNotesChange}
                    onBusyChange={busy => { voiceBusyRef.current = busy }}
                    disabled={isSubmitting}
                  />
                </div>
              </form>

              {/* تذييل النافذة */}
              <div className="sticky bottom-0 bg-white/90 backdrop-blur-sm border-t border-pink-100 p-6 rounded-b-2xl z-30 shadow-lg">
                {/* رسالة الخطأ - تصميم مطابق لصفحة الأقمشة */}
                {saveError && (
                  <motion.div
                    initial={{ opacity: 0, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ duration: 0.3 }}
                    className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg"
                  >
                    <p className="font-bold">خطأ:</p>
                    <p className="text-sm">{saveError}</p>
                  </motion.div>
                )}

                <div className="flex flex-col sm:flex-row gap-4 justify-end">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-6 py-3 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors duration-300 font-medium"
                    disabled={isSubmitting}
                  >
                    {t('cancel')}
                  </button>

                  {/* زر تحديث الطلب وإزالة تأشيرة المراجعة - يظهر فقط للطلبات التي تحتاج مراجعة */}
                  {isOrderNeedsReview(order) && (
                    <button
                      type="button"
                      onClick={(e) => handleSubmit(e, true)}
                      disabled={isSubmitting}
                      className="px-6 py-3 bg-orange-500 hover:bg-orange-600 text-white rounded-lg transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center space-x-2 space-x-reverse font-medium shadow-lg"
                    >
                      {isSubmitting ? (
                        <>
                          <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                          <span>{t('saving')}</span>
                        </>
                      ) : (
                        <>
                          <AlertCircle className="w-5 h-5" />
                          <span>{isArabic ? 'تحديث وإزالة المراجعة' : 'Update & Clear Review'}</span>
                        </>
                      )}
                    </button>
                  )}

                  {/* زر تحديث الطلب وإزالة تأشيرة الحجز المسبق - يظهر فقط للحجوزات المسبقة */}
                  {isOrderPreBooking(order) && (
                    <button
                      type="button"
                      onClick={(e) => handleSubmit(e, false, true)}
                      disabled={isSubmitting}
                      className="px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center space-x-2 space-x-reverse font-medium shadow-lg"
                    >
                      {isSubmitting ? (
                        <>
                          <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                          <span>{t('saving')}</span>
                        </>
                      ) : (
                        <>
                          <BookMarked className="w-5 h-5" />
                          <span>{isArabic ? 'تحديث وإزالة الحجز المسبق' : 'Update & Clear Pre-booking'}</span>
                        </>
                      )}
                    </button>
                  )}

                  {/* زر تحديث الطلب العادي */}
                  <button
                    type="submit"
                    form="edit-order-form"
                    disabled={isSubmitting}
                    className="px-6 py-3 bg-gradient-to-r from-pink-500 to-purple-600 text-white rounded-lg hover:from-pink-600 hover:to-purple-700 transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center space-x-2 space-x-reverse font-medium shadow-lg"
                  >
                    {isSubmitting ? (
                      <>
                        <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                        <span>{t('saving')}</span>
                      </>
                    ) : (
                      <>
                        <Save className="w-5 h-5" />
                        <span>{isArabic ? 'تحديث الطلب' : 'Update Order'}</span>
                      </>
                    )}
                  </button>

                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showAddPaymentModal ? (
          <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
              onClick={() => setShowAddPaymentModal(false)}
            />
            <motion.form
              initial={{ opacity: 0, scale: 0.94, y: 18 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 18 }}
              onSubmit={(event) => {
                event.preventDefault()
                confirmAddPayment()
              }}
              role="dialog"
              aria-modal="true"
              aria-labelledby="add-payment-title"
              className="relative w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl"
            >
              <div className="bg-gradient-to-r from-emerald-600 to-teal-600 p-5 text-white">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="rounded-full bg-white/15 p-2.5">
                      <WalletCards className="h-6 w-6" />
                    </div>
                    <div>
                      <h3 id="add-payment-title" className="text-lg font-bold">إضافة دفعة جديدة</h3>
                      <p className="mt-0.5 text-xs text-emerald-50">
                        ستُضاف إلى إجمالي المبلغ المدفوع
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddPaymentModal(false)}
                    aria-label="إغلاق"
                    className="rounded-lg p-1.5 text-white/80 transition hover:bg-white/10 hover:text-white"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>

              <div className="space-y-5 p-5">
                <div className="grid grid-cols-2 gap-3 rounded-xl border border-gray-200 bg-gray-50 p-3 text-center">
                  <div>
                    <p className="text-xs text-gray-500">المدفوع حاليًا</p>
                    <p className="mt-1 font-bold text-gray-800" dir="ltr">
                      {(Number(formData.paidAmount) || 0).toFixed(2)} {t('sar')}
                    </p>
                  </div>
                  <div className="border-r border-gray-200">
                    <p className="text-xs text-gray-500">المتبقي</p>
                    <p className="mt-1 font-bold text-orange-600" dir="ltr">
                      {remainingAmount.toFixed(2)} {t('sar')}
                    </p>
                  </div>
                </div>

                <NumericInput
                  id="new-payment-amount"
                  value={newPaymentAmount}
                  onChange={setNewPaymentAmount}
                  type="price"
                  label="مقدار الدفعة الجديدة"
                  placeholder="0.00"
                />

                <div>
                  <p className="mb-2 text-sm font-semibold text-gray-700">طريقة دفع الدفعة</p>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setNewPaymentMethod('cash')}
                      aria-pressed={newPaymentMethod === 'cash'}
                      className={`flex items-center justify-center gap-2 rounded-xl border-2 px-4 py-3 font-semibold transition-all ${
                        newPaymentMethod === 'cash'
                          ? 'border-green-500 bg-green-50 text-green-700 ring-2 ring-green-200'
                          : 'border-gray-200 text-gray-600 hover:border-green-300'
                      }`}
                    >
                      <Banknote className="h-5 w-5" />
                      <span>كاش</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setNewPaymentMethod('card')}
                      aria-pressed={newPaymentMethod === 'card'}
                      className={`flex items-center justify-center gap-2 rounded-xl border-2 px-4 py-3 font-semibold transition-all ${
                        newPaymentMethod === 'card'
                          ? 'border-blue-500 bg-blue-50 text-blue-700 ring-2 ring-blue-200'
                          : 'border-gray-200 text-gray-600 hover:border-blue-300'
                      }`}
                    >
                      <CreditCard className="h-5 w-5" />
                      <span>شبكة</span>
                    </button>
                  </div>
                </div>

                {parsedNewPaymentAmount > 0 ? (
                  <div className={`rounded-xl border p-3 ${
                    parsedNewPaymentAmount <= remainingAmount
                      ? 'border-emerald-200 bg-emerald-50'
                      : 'border-red-200 bg-red-50'
                  }`}>
                    <div className="flex items-center justify-between gap-3 text-sm">
                      <span className="font-medium text-gray-600">إجمالي المدفوع بعد الإضافة</span>
                      <span className={`font-bold ${
                        parsedNewPaymentAmount <= remainingAmount ? 'text-emerald-700' : 'text-red-700'
                      }`} dir="ltr">
                        {previewPaidTotal.toFixed(2)} {t('sar')}
                      </span>
                    </div>
                    {parsedNewPaymentAmount > remainingAmount ? (
                      <p className="mt-2 text-center text-xs font-medium text-red-600">
                        قيمة الدفعة أكبر من المبلغ المتبقي
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <p className="text-center text-xs text-gray-500">
                  بعد الإضافة اضغط «تحديث الطلب» لحفظ الدفعة في الطلب.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 border-t border-gray-100 bg-gray-50 p-4">
                <button
                  type="button"
                  onClick={() => setShowAddPaymentModal(false)}
                  className="rounded-xl border border-gray-300 bg-white px-4 py-3 font-semibold text-gray-700 transition hover:bg-gray-100"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={
                    parsedNewPaymentAmount <= 0 ||
                    parsedNewPaymentAmount > remainingAmount ||
                    !newPaymentMethod
                  }
                  className="flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 font-semibold text-white shadow-md transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-gray-300 disabled:shadow-none"
                >
                  <PlusCircle className="h-5 w-5" />
                  <span>إضافة الدفعة</span>
                </button>
              </div>
            </motion.form>
          </div>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {showAddExpenseModal ? (
          <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
              onClick={() => setShowAddExpenseModal(false)}
            />
            <motion.form
              initial={{ opacity: 0, scale: 0.94, y: 18 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 18 }}
              onSubmit={(event) => {
                event.preventDefault()
                confirmAddExpense()
              }}
              role="dialog"
              aria-modal="true"
              aria-labelledby="add-expense-title"
              className="relative w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl"
            >
              <div className="bg-gradient-to-r from-amber-500 to-orange-500 p-5 text-white">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="rounded-full bg-white/15 p-2.5">
                      <Receipt className="h-6 w-6" />
                    </div>
                    <div>
                      <h3 id="add-expense-title" className="text-lg font-bold">إضافة مصروفات للطلب</h3>
                      <p className="mt-0.5 text-xs text-amber-50">
                        ستُضاف إلى السعر الإجمالي للطلب
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddExpenseModal(false)}
                    aria-label="إغلاق"
                    className="rounded-lg p-1.5 text-white/80 transition hover:bg-white/10 hover:text-white"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>

              <div className="space-y-5 p-5">
                <div className="grid grid-cols-2 gap-3 rounded-xl border border-gray-200 bg-gray-50 p-3 text-center">
                  <div>
                    <p className="text-xs text-gray-500">السعر الكلي حاليًا</p>
                    <p className="mt-1 font-bold text-gray-800" dir="ltr">
                      {totalPrice.toFixed(2)} {t('sar')}
                    </p>
                  </div>
                  <div className="border-r border-gray-200">
                    <p className="text-xs text-gray-500">المصروفات الحالية</p>
                    <p className="mt-1 font-bold text-amber-600" dir="ltr">
                      {expensesTotal.toFixed(2)} {t('sar')}
                    </p>
                  </div>
                </div>

                <NumericInput
                  id="new-expense-amount"
                  value={newExpenseAmount}
                  onChange={setNewExpenseAmount}
                  type="price"
                  label="مبلغ المصروف"
                  placeholder="0.00"
                />

                <div>
                  <label htmlFor="new-expense-note" className="mb-2 block text-sm font-semibold text-gray-700">
                    ملاحظات
                  </label>
                  <textarea
                    id="new-expense-note"
                    value={newExpenseNote}
                    onChange={(event) => setNewExpenseNote(event.target.value)}
                    rows={3}
                    maxLength={500}
                    placeholder="مثال: إكسسوارات إضافية، تطريز، توصيل..."
                    className="w-full resize-none rounded-lg border border-gray-300 px-4 py-3 text-sm focus:border-transparent focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                {parsedNewExpenseAmount > 0 ? (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-medium text-gray-600">السعر الكلي بعد الإضافة</span>
                      <span className="font-bold text-amber-700" dir="ltr">
                        {roundMoney(totalPrice + parsedNewExpenseAmount).toFixed(2)} {t('sar')}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between gap-3">
                      <span className="font-medium text-gray-600">المتبقي بعد الإضافة</span>
                      <span className="font-bold text-orange-600" dir="ltr">
                        {roundMoney(remainingAmount + parsedNewExpenseAmount).toFixed(2)} {t('sar')}
                      </span>
                    </div>
                  </div>
                ) : null}

                <p className="text-center text-xs text-gray-500">
                  بعد الإضافة اضغط «تحديث الطلب» لحفظ المصروف في الطلب.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 border-t border-gray-100 bg-gray-50 p-4">
                <button
                  type="button"
                  onClick={() => setShowAddExpenseModal(false)}
                  className="rounded-xl border border-gray-300 bg-white px-4 py-3 font-semibold text-gray-700 transition hover:bg-gray-100"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={parsedNewExpenseAmount <= 0}
                  className="flex items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-3 font-semibold text-white shadow-md transition hover:bg-amber-600 disabled:cursor-not-allowed disabled:bg-gray-300 disabled:shadow-none"
                >
                  <PlusCircle className="h-5 w-5" />
                  <span>إضافة المصروف</span>
                </button>
              </div>
            </motion.form>
          </div>
        ) : null}
      </AnimatePresence>

      {/* مودال رسالة النجاح - تصميم مطابق لصفحة الأقمشة */}
      {saveSuccess && (
        <div className="fixed inset-0 bg-black/30 backdrop-blur-sm flex items-center justify-center z-[60] p-4">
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
    </>
  )
}
