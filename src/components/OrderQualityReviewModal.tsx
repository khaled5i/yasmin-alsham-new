'use client'

import Image from 'next/image'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { holdQuestionOverlay } from '@/lib/quality/question-overlay'
import { AnimatePresence, motion } from 'framer-motion'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  ImageIcon,
  Images,
  Loader2,
  Lock,
  MessageCircle,
  Mic,
  RefreshCw,
  RotateCcw,
  Ruler,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
  XCircle,
  FlaskConical,
} from 'lucide-react'
import toast from 'react-hot-toast'
import DesignSummaryRecorder from '@/components/DesignSummaryRecorder'
import { cleanTranscriptText, recordingBlobToWav } from '@/lib/audio-utils'
import { getAlterationText } from '@/lib/alteration-text'
import { alterationService, type OrderAlterationSummary } from '@/lib/services/alteration-service'
import { orderQualityReviewService } from '@/lib/services/order-quality-review-service'
import { orderService } from '@/lib/services/order-service'
import { isVideoFile } from '@/lib/utils/media'
import { useAuthStore } from '@/store/authStore'
import { sendReadyForPickupWhatsApp } from '@/utils/whatsapp'
import { MEASUREMENT_LABELS, MEASUREMENT_ORDER } from '@/types/measurements'
import type { DesignSummaryNote } from '@/types/design-comments'
import type {
  OrderQualityMeasurementCheck,
  OrderQualityReview,
  OrderQualityReviewedAlteration,
  OrderQualityReviewStage,
  QualityTestPrecheck,
  SmartTestPlanItem,
  SmartTestPlanState,
} from '@/types/order-quality-review'
import { useTranslation } from '@/hooks/useTranslation'
import { toHindi } from '@/hooks/hindi-translations'
import {
  DEFAULT_MEASURE_TOLERANCE_IN,
  formatMeasureDiff,
  formatSmartExpect,
  getQuickChecklist,
  getQuickMeasureRows,
  isQuickTestStage,
  isWithinSmartExpect,
  isWithinTolerance,
  parseMeasuredInput,
} from '@/lib/quality/quick-test'
import { getAuthHeader } from '@/lib/client-auth'
import { extractDateKey, formatGregorianDate, shiftDate } from '@/lib/date-utils'
import { QualityTestSessionTracker } from '@/lib/quality/test-session'
import { reloadForNewBuild, useStaleBuild } from '@/lib/use-stale-build'

interface ReviewOrderSummary {
  id: string
  order_number?: string | null
  client_name?: string | null
  client_phone?: string | null
  images?: string[] | null
  admin_confirmed?: boolean | null
  has_second_proof?: boolean | null
  proof_delivery_date?: string | null
  second_proof_date?: string | null
  due_date?: string | null
}

interface Props {
  isOpen: boolean
  order: ReviewOrderSummary | null
  stage: OrderQualityReviewStage | null
  language: 'ar' | 'en'
  onClose: () => void
  onReviewSaved: (review: OrderQualityReview) => Promise<void> | void
  onReadyWhatsAppSent?: (orderId: string) => void
  /**
   * هل يملك الداخل الآن صلاحية إجراء اختبار هذه المرحلة؟ (كل مرحلة لها صاحبها)
   * false ⇒ يرى نتيجة آخر اختبار فقط، بلا بدء ولا إعادة. القاعدة ترفض الحفظ على كل حال.
   */
  canTest?: boolean
  /**
   * فحص ثانٍ مستقل (لوحة الاختبارات): بعد نجاح الاختبار الأصلي، يُحفظ لوحده ولا يغيّر
   * حالة الطلب. إن لم يكن قبله اختبار ناجح تعامله القاعدة كاختبار عادي للمرحلة.
   */
  independentCheck?: boolean
}

type Screen = 'loading' | 'blocked' | 'test' | 'summary' | 'success'
type TestStep = 'measurements' | 'design' | 'discrepancy'

const REVIEW_EXCLUDED_MEASUREMENT_KEYS = new Set([
  'image_annotations',
  'image_drawings',
  'custom_design_image',
  'saved_design_comments',
  'design_comments',
  'cartoon_image',
  'ai_generated_images',
  'design_thumbnail',
  'design_summary_notes',
  'is_printed',
  'has_measurements',
  'whatsapp_sent',
  'needs_review',
  'is_pre_booking',
  'fabric_type',
])

const LEGACY_MEASUREMENT_LABELS: Record<string, { ar: string; en: string }> = {
  shoulder: { ar: 'الكتف', en: 'Shoulder' },
  shoulderCircumference: { ar: 'دوران الكتف', en: 'Shoulder Circumference' },
  chest: { ar: 'الصدر', en: 'Chest' },
  waist: { ar: 'الخصر', en: 'Waist' },
  hips: { ar: 'الأرداف', en: 'Hips' },
  dartLength: { ar: 'طول البنس', en: 'Dart Length' },
  bodiceLength: { ar: 'طول الصدرية', en: 'Bodice Length' },
  neckline: { ar: 'فتحة الصدر', en: 'Neckline' },
  armpit: { ar: 'الإبط', en: 'Armpit' },
  sleeveLength: { ar: 'طول الكم', en: 'Sleeve Length' },
  forearm: { ar: 'الزند', en: 'Forearm' },
  cuff: { ar: 'الإسوارة', en: 'Cuff' },
  frontLength: { ar: 'طول الأمام', en: 'Front Length' },
  backLength: { ar: 'طول الخلف', en: 'Back Length' },
}

const COPY = {
  ar: {
    loading: 'جارٍ تجهيز المراجعة...',
    loadError: 'تعذّر تحميل بيانات المراجعة',
    close: 'إغلاق',
    order: 'الطلب',
    firstProof: 'مراجعة البروفا الأولى',
    secondProof: 'مراجعة البروفا الثانية',
    finalDress: 'مراجعة الفستان النهائي',
    postDelivery: 'مراجعة تعديلات ما بعد التسليم',
    stepMeasurements: 'مطابقة المقاسات',
    stepDesign: 'مطابقة التصميم',
    stepDesignWithAlterations: 'مطابقة التصميم ومراجعة التعديلات',
    measurementsIntro: 'راجع كل مقاس حقيقي وحدد هل يطابق المقاس المسجل في الطلب.',
    noMeasurements: 'لا توجد مقاسات مسجلة لهذا الطلب. أضف المقاسات أولاً قبل بدء المراجعة.',
    matches: 'مطابق',
    doesNotMatch: 'غير مطابق',
    inches: 'إنش',
    next: 'التالي',
    previous: 'السابق',
    answerAll: 'يجب تحديد نتيجة كل المقاسات قبل المتابعة.',
    frontDesign: 'التصميم من الأمام',
    backDesign: 'التصميم من الخلف',
    additionalDesignImages: 'عرض الصور الإضافية للتصميم',
    designQuestion: 'هل {stage} مطابقة للصورتين الموجودتين في التصميم؟',
    yes: 'نعم، مطابقة',
    no: 'لا، يوجد اختلاف',
    discrepancyTitle: 'اذكر الاختلاف أو نوع الخطأ',
    discrepancyHelp: 'اكتب الخطأ أو سجله صوتياً. سيتم تحويل التسجيل إلى نص وحفظ الصوت والنص معاً.',
    discrepancyPlaceholder: 'مثال: فتحة الرقبة أوسع من التصميم، أو طول الكم يحتاج إلى تعديل...',
    voiceNote: 'الملاحظة الصوتية',
    transcribing: 'جارٍ تحويل الصوت إلى نص...',
    transcriptionFailed: 'تعذّر تحويل الصوت إلى نص. يمكنك إعادة المحاولة أو كتابة الخطأ يدوياً.',
    retryTranscription: 'إعادة تحويل الصوت',
    transcription: 'النص المحوّل',
    finish: 'إنهاء المراجعة',
    saving: 'جارٍ حفظ النتيجة...',
    detailsRequired: 'اكتب الاختلاف أو سجل ملاحظة صوتية واضحة.',
    passed: 'نجحت المراجعة',
    failed: 'فشلت المراجعة',
    passedHelp: 'التصميم مطابق. تم تحديث مرحلة الجاهزية، وأي مقاسات غير مطابقة باقية في الملخص للتنبيه.',
    failedHelp: 'التصميم غير مطابق. يمكن إعادة هذا الاختبار بعد تصحيح الاختلاف.',
    attempt: 'المحاولة',
    reviewSummary: 'ملخص المراجعة',
    measurementResults: 'نتائج المقاسات',
    designResult: 'مطابقة التصميم',
    discrepancy: 'الاختلاف المسجل',
    noDiscrepancy: 'لا توجد ملاحظة اختلاف',
    reviewedAt: 'وقت المراجعة',
    reviewedBy: 'تمت المراجعة بواسطة',
    retest: 'إعادة الاختبار',
    whatsappTitle: 'إرسال تذكير للزبونة',
    whatsappHelp: 'حدّد موعد حضور الزبونة ثم افتح واتساب لإرسال الرسالة.',
    appointmentTitle: 'موعد الزبونة',
    appointmentDate: 'التاريخ',
    appointmentTime: 'الساعة',
    appointmentRequired: 'حدّد التاريخ والساعة قبل إرسال الرسالة.',
    sendWhatsApp: 'فتح واتساب وإرسال التذكير',
    sendWhatsAppWithoutAppointment: 'إرسال الرسالة دون تحديد موعد',
    readyWhatsappTitle: 'إرسال رسالة جاهز للاستلام',
    readyWhatsappHelp: 'سيتم استخدام نفس قالب واتساب الموجود في صفحة الطلبات المكتملة وتسجيل الرسالة كمرسلة.',
    sendReadyWhatsApp: 'فتح واتساب وإرسال رسالة الاستلام',
    whatsappAlreadySent: 'تم تسجيل إرسال رسالة الاستلام لهذا الطلب.',
    whatsappSaveError: 'تعذّر تسجيل إرسال رسالة واتساب. لم يتم فتح واتساب لتجنب تكرار الرسالة.',
    noPhone: 'لا يوجد رقم هاتف مسجل للزبونة.',
    reviewAnotherTime: 'إغلاق والعودة للطلبات',
    firstProofNoun: 'البروفا الأولى',
    secondProofNoun: 'البروفا الثانية',
    finalDressNoun: 'الفستان النهائي',
    postDeliveryNoun: 'الفستان بعد التعديل',
    alterationsTitle: 'مراجعة التعديلات المطلوبة سابقاً',
    alterationsIntro: 'اقرأ كل تعديل مسجّل وتأكّد من تنفيذه على الفستان قبل الإجابة.',
    firstProofAlterations: 'تعديلات البروفا الأولى',
    secondProofAlterations: 'تعديلات البروفا الثانية',
    postDeliveryAlterations: 'تعديلات ما بعد التسليم',
    alterationLabel: 'تعديل',
    alterationPhotos: 'صور التعديل',
    alterationTextMissing: 'لا يوجد نص مسجل لهذا التعديل',
    alterationsLoading: 'جارٍ تحميل التعديلات السابقة...',
    alterationsQuestion: 'هل تم تطبيق التعديلات التي طلبت في المرة السابقة؟',
    alterationsApplied: 'نعم، تم تطبيقها',
    alterationsNotApplied: 'لا، لم تُطبّق',
    answerAlterations: 'أجب عن سؤال تطبيق التعديلات قبل المتابعة.',
    alterationsResult: 'تطبيق التعديلات السابقة',
    reviewedAlterations: 'التعديلات التي جرت مراجعتها',
    failureDesign: 'التصميم غير مطابق',
    failureAlterations: 'التعديلات السابقة لم تُطبّق',
  },
  en: {
    loading: 'Preparing the review...',
    loadError: 'Could not load the review data',
    close: 'Close',
    order: 'Order',
    firstProof: 'First Proof Review',
    secondProof: 'Second Proof Review',
    finalDress: 'Final Dress Review',
    postDelivery: 'Post-delivery Alterations Review',
    stepMeasurements: 'Measurement check',
    stepDesign: 'Design check',
    stepDesignWithAlterations: 'Design & alterations check',
    measurementsIntro: 'Check every actual measurement and mark whether it matches the order.',
    noMeasurements: 'This order has no saved measurements. Add measurements before starting the review.',
    matches: 'Matches',
    doesNotMatch: 'Does not match',
    inches: 'in',
    next: 'Next',
    previous: 'Previous',
    answerAll: 'Answer every measurement before continuing.',
    frontDesign: 'Front design',
    backDesign: 'Back design',
    additionalDesignImages: 'Show additional design images',
    designQuestion: 'Does the {stage} match both design images?',
    yes: 'Yes, it matches',
    no: 'No, there is a difference',
    discrepancyTitle: 'Describe the difference or error',
    discrepancyHelp: 'Type the issue or record it. The audio will be transcribed and both audio and text will be saved.',
    discrepancyPlaceholder: 'Example: the neckline is wider than the design, or the sleeve length needs adjustment...',
    voiceNote: 'Voice note',
    transcribing: 'Transcribing audio...',
    transcriptionFailed: 'Audio transcription failed. Retry or type the issue manually.',
    retryTranscription: 'Retry transcription',
    transcription: 'Transcription',
    finish: 'Finish review',
    saving: 'Saving the result...',
    detailsRequired: 'Type the difference or record a clear voice note.',
    passed: 'Review passed',
    failed: 'Review failed',
    passedHelp: 'All measurements and the design match. Customer tracking has been updated.',
    failedHelp: 'Some items do not match. This test can be repeated after they are corrected.',
    attempt: 'Attempt',
    reviewSummary: 'Review summary',
    measurementResults: 'Measurement results',
    designResult: 'Design match',
    discrepancy: 'Recorded difference',
    noDiscrepancy: 'No discrepancy note',
    reviewedAt: 'Reviewed at',
    reviewedBy: 'Reviewed by',
    retest: 'Repeat test',
    whatsappTitle: 'Send a customer reminder',
    whatsappHelp: 'Set the customer appointment, then open WhatsApp to send the message.',
    appointmentTitle: 'Customer appointment',
    appointmentDate: 'Date',
    appointmentTime: 'Time',
    appointmentRequired: 'Set the date and time before sending the message.',
    sendWhatsApp: 'Open WhatsApp and send reminder',
    sendWhatsAppWithoutAppointment: 'Send message without an appointment',
    readyWhatsappTitle: 'Send ready-for-pickup message',
    readyWhatsappHelp: 'The completed-orders WhatsApp template will be used and the message will be marked as sent.',
    sendReadyWhatsApp: 'Open WhatsApp and send pickup message',
    whatsappAlreadySent: 'The pickup message is recorded as sent for this order.',
    whatsappSaveError: 'Could not mark the WhatsApp message as sent. WhatsApp was not opened to prevent a duplicate.',
    noPhone: 'No customer phone number is saved.',
    reviewAnotherTime: 'Close and return to orders',
    firstProofNoun: 'first proof',
    secondProofNoun: 'second proof',
    finalDressNoun: 'final dress',
    postDeliveryNoun: 'altered dress',
    alterationsTitle: 'Review of previously requested alterations',
    alterationsIntro: 'Read every recorded alteration and confirm it was carried out on the dress before answering.',
    firstProofAlterations: 'First proof alterations',
    secondProofAlterations: 'Second proof alterations',
    postDeliveryAlterations: 'Post-delivery alterations',
    alterationLabel: 'Alteration',
    alterationPhotos: 'Alteration photos',
    alterationTextMissing: 'No text recorded for this alteration',
    alterationsLoading: 'Loading previous alterations...',
    alterationsQuestion: 'Were the alterations requested last time applied?',
    alterationsApplied: 'Yes, they were applied',
    alterationsNotApplied: 'No, they were not applied',
    answerAlterations: 'Answer the alterations question before continuing.',
    alterationsResult: 'Previous alterations applied',
    reviewedAlterations: 'Reviewed alterations',
    failureDesign: 'Design does not match',
    failureAlterations: 'Previous alterations were not applied',
  },
} as const

function hasMeaningfulValue(value: unknown) {
  if (value === null || value === undefined) return false
  if (typeof value === 'string') return value.trim() !== ''
  if (typeof value === 'number') return Number.isFinite(value)
  return false
}

function getMeasurementRows(measurements: Record<string, unknown> | null) {
  if (!measurements) return []

  const knownKeys = MEASUREMENT_ORDER.filter(key => hasMeaningfulValue(measurements[key]))
  const knownKeySet = new Set<string>(knownKeys)
  const extraKeys = Object.keys(measurements).filter(
    key =>
      !knownKeySet.has(key) &&
      !REVIEW_EXCLUDED_MEASUREMENT_KEYS.has(key) &&
      hasMeaningfulValue(measurements[key])
  )

  return [...knownKeys, ...extraKeys].map(key => {
    const labels = MEASUREMENT_LABELS[key as keyof typeof MEASUREMENT_LABELS]
    const legacyLabels = LEGACY_MEASUREMENT_LABELS[key]
    return {
      key,
      labelAr: labels?.ar || legacyLabels?.ar || key,
      labelEn: labels?.en || legacyLabels?.en || key,
      value: String(measurements[key]),
      isNote: key === 'additional_notes',
    }
  })
}

function inferCommentView(comment: Record<string, unknown>, index: number): 'front' | 'back' {
  if (comment.view === 'front' || comment.view === 'back') return comment.view
  const title = String(comment.title || '').trim()
  if (/^(خلف|back)/i.test(title)) return 'back'
  if (/^(أمام|front)/i.test(title)) return 'front'
  return index === 1 ? 'back' : 'front'
}

function resolveDesignImages(data: Record<string, unknown> | null) {
  const comments = Array.isArray(data?.saved_design_comments)
    ? (data.saved_design_comments as Array<Record<string, unknown>>)
    : []
  const customImage = typeof data?.custom_design_image === 'string' ? data.custom_design_image : null

  const latestByView = new Map<'front' | 'back', Record<string, unknown>>()
  comments.forEach((comment, index) => latestByView.set(inferCommentView(comment, index), comment))

  const resolve = (view: 'front' | 'back') => {
    const comment = latestByView.get(view)
    const composite = typeof comment?.compositeImage === 'string' ? comment.compositeImage : null
    const image = typeof comment?.image === 'string' ? comment.image : null
    if (composite) return composite
    if (image && image !== 'custom') return image
    if (image === 'custom' && customImage) return customImage
    if (view === 'front' && customImage) return customImage
    return view === 'front' ? '/front2.png' : '/back2.png'
  }

  return { front: resolve('front'), back: resolve('back') }
}

function base64ToBlob(base64: string) {
  const [header, encodedData] = base64.includes(',') ? base64.split(',', 2) : ['', base64]
  const mimeType = header.match(/^data:([^;]+)/)?.[1] || 'audio/webm'
  const bytes = atob(encodedData)
  const array = new Uint8Array(bytes.length)
  for (let index = 0; index < bytes.length; index += 1) array[index] = bytes.charCodeAt(index)
  return new Blob([array], { type: mimeType })
}

function getStageNumber(stage: OrderQualityReviewStage) {
  if (stage === 'first_proof') return 1
  if (stage === 'second_proof') return 2
  if (stage === 'final_dress') return 3
  return 4
}

type PreviousAlterationType = 'first_proof' | 'second_proof' | 'after_delivery'

/**
 * التعديلات التي يجب التأكد من تطبيقها داخل كل اختبار:
 * البروفا الثانية تراجع تعديلات البروفا الأولى، والتسليم النهائي يراجع تعديلات
 * البروفا الثانية (وتعديلات الأولى للطلبات التي لا تملك بروفا ثانية)،
 * والاختبار الرابع يراجع تعديلات ما بعد التسليم نفسها.
 */
function getPreviousAlterationType(
  stage: OrderQualityReviewStage,
  hasSecondProof: boolean
): PreviousAlterationType | null {
  if (stage === 'second_proof') return 'first_proof'
  if (stage === 'final_dress') return hasSecondProof ? 'second_proof' : 'first_proof'
  if (stage === 'post_delivery') return 'after_delivery'
  return null
}

/** رسائل أخطاء triggers قاعدة البيانات كما تصل حرفياً من Postgres. */
const REVIEW_ERROR_MESSAGES: Record<string, { ar: string; en: string }> = {
  smart_test_plan_invalid: {
    ar: 'ورقة الاختبار الذكية تغيّرت أو انتهت. سكّر النافذة وافتحها من جديد.',
    en: 'The smart test sheet changed or expired. Close this window and open it again.',
  },
  independent_check_not_allowed: {
    ar: 'الفحص الثاني من لوحة الاختبارات فقط، ولمن عنده صلاحيتها.',
    en: 'A second check is only for whoever has the testing board permission.',
  },
  independent_check_already_passed: {
    ar: 'عملت فحصاً ثانياً ناجحاً لهذه المرحلة من قبل.',
    en: 'You already passed a second check for this stage.',
  },
  quality_test_stage_not_allowed: {
    ar: 'هذا الاختبار مو من مسؤوليتك.',
    en: 'This test is not assigned to you.',
  },
  passed_review_cannot_be_retested: {
    ar: 'هذا الاختبار نجح سابقاً ولا يمكن إعادته إلا بعد تسجيل تعديل جديد.',
    en: 'This test already passed and can only be repeated after a new alteration is recorded.',
  },
  post_delivery_alterations_required: {
    ar: 'لا توجد تعديلات مسجلة بعد التسليم لهذا الطلب.',
    en: 'This order has no recorded post-delivery alterations.',
  },
  second_proof_not_enabled_for_order: {
    ar: 'هذا الطلب لا يحتوي على بروفا ثانية.',
    en: 'This order does not have a second proof.',
  },
  previous_alterations_answer_required: {
    ar: 'يجب الإجابة عن سؤال تطبيق التعديلات السابقة.',
    en: 'The previous-alterations question must be answered.',
  },
  design_discrepancy_details_required: {
    ar: 'اكتب الاختلاف أو سجل ملاحظة صوتية واضحة.',
    en: 'Type the difference or record a clear voice note.',
  },
  second_proof_not_marked_ready: {
    ar: 'الخياط لم يعلّم البروفا الثانية كمنتهية. اطلب منه أن يعلّمها أولاً.',
    en: 'The tailor has not marked the second proof as finished. Ask him to mark it first.',
  },
  quality_test_outdated: {
    ar: 'هذا الاختبار تغيّر. حدّث الصفحة ثم أعد الاختبار.',
    en: 'This test has changed. Refresh the page and repeat the test.',
  },
  measured_values_required: {
    ar: 'اكتب كل الأرقام المقاسة قبل الحفظ.',
    en: 'Type every measured number before saving.',
  },
  order_measurements_required: {
    ar: 'لا توجد مقاسات مسجلة لهذا الطلب. أضف المقاسات أولاً.',
    en: 'This order has no saved measurements. Add the measurements first.',
  },
  checklist_results_required: {
    ar: 'أجب عن كل بنود النظرة قبل الحفظ.',
    en: 'Answer every look item before saving.',
  },
  alteration_results_required: {
    ar: 'حدّد لكل تعديل: تم أو لم يتم.',
    en: 'Mark every alteration as done or not done.',
  },
  quality_reason_required: {
    ar: 'اكتب سبب كل «تجاوز» وكل «ما بينطبق» (3 أحرف على الأقل).',
    en: 'Write the reason for every override and every «does not apply» (at least 3 letters).',
  },
  quality_trial_not_allowed: {
    ar: 'الاختبار التجريبي للمدير الأكبر بس.',
    en: 'Trial tests are for the top manager only.',
  },
  too_many_not_applicable: {
    ar: 'نص النقاط على الأقل لازم تنقاس فعلاً.',
    en: 'At least half of the points must actually be measured.',
  },
}

type TranslateFn = (ar: string, en: string) => string

function translateReviewError(error: string, tr: TranslateFn) {
  const match = Object.keys(REVIEW_ERROR_MESSAGES).find(key => error.includes(key))
  return match ? tr(REVIEW_ERROR_MESSAGES[match].ar, REVIEW_ERROR_MESSAGES[match].en) : error
}

/** الاختبار ممنوع الآن لأن الخياط لم يعلّم البروفا الثانية جاهزة (جواب القاعدة). */
function isBlockedUntilTailorMarks(check: QualityTestPrecheck | null) {
  return Boolean(check && !check.allowed && check.reason === 'second_proof_not_marked_ready')
}

/** الموعد المحدد مسبقاً للبروفا — القيمة الافتراضية لتاريخ موعد الزبونة */
function getScheduledProofDate(order: ReviewOrderSummary, stage: OrderQualityReviewStage): string {
  if (stage === 'first_proof') return order.proof_delivery_date ? extractDateKey(order.proof_delivery_date) : ''
  if (stage === 'second_proof') {
    // نفس الحساب المعروض في صفحة الطلبات: الموعد المُعدّل يدوياً وإلا due_date − 1
    if (order.second_proof_date) return extractDateKey(order.second_proof_date)
    return shiftDate(order.due_date, -1)
  }
  return ''
}

/** "17:30" → "5:30 مساءً" / "5:30 PM" */
function formatAppointmentTime(time: string, isArabic: boolean): string {
  const [hoursText, minutesText = '00'] = time.split(':')
  const hours = Number(hoursText)
  if (!Number.isFinite(hours)) return time
  const hour12 = hours % 12 === 0 ? 12 : hours % 12
  const period = hours < 12 ? (isArabic ? 'صباحاً' : 'AM') : (isArabic ? 'مساءً' : 'PM')
  return `${hour12}:${minutesText.padStart(2, '0')} ${period}`
}

function normalizeWhatsAppPhone(phone: string) {
  const digits = phone.replace(/\D/g, '')
  if (digits.startsWith('966')) return digits
  if (digits.startsWith('0')) return `966${digits.slice(1)}`
  return digits
}

export default function OrderQualityReviewModal({
  isOpen,
  order,
  stage,
  language,
  onClose,
  onReviewSaved,
  onReadyWhatsAppSent,
  canTest = true,
  independentCheck = false,
}: Props) {
  // النصوص الجديدة عبر tr(عربي، إنجليزي) والهندية من HI_PHRASES؛ والنصوص الأقدم في COPY
  // تُعرض بالهندية لمن لغته هندية (الإنجليزي مفتاح الترجمة، والغائب يبقى إنجليزياً).
  const { tr, language: uiLanguage } = useTranslation()
  const trRef = useRef(tr)
  trRef.current = tr
  const copy = useMemo<Record<keyof typeof COPY.en, string>>(() => (
    uiLanguage === 'hi'
      ? Object.fromEntries(
          Object.entries(COPY.en).map(([key, text]) => [key, toHindi(text)])
        ) as Record<keyof typeof COPY.en, string>
      : COPY[language]
  ), [language, uiLanguage])
  const isArabic = language === 'ar'
  const currentUser = useAuthStore(state => state.user)
  const [screen, setScreen] = useState<Screen>('loading')
  const [step, setStep] = useState<TestStep>('measurements')
  const [measurementsData, setMeasurementsData] = useState<Record<string, unknown> | null>(null)
  const [answers, setAnswers] = useState<Record<string, boolean | null>>({})
  const [designMatches, setDesignMatches] = useState<boolean | null>(null)
  const [previousAlterations, setPreviousAlterations] = useState<OrderAlterationSummary[]>([])
  const [previousAlterationsApplied, setPreviousAlterationsApplied] = useState<boolean | null>(null)
  const [discrepancyText, setDiscrepancyText] = useState('')
  const [voiceNotes, setVoiceNotes] = useState<DesignSummaryNote[]>([])
  const [latestReview, setLatestReview] = useState<OrderQualityReview | null>(null)
  // الفحص الثاني: الاختبار الأصلي الناجح الذي يُفحص فوقه (للعرض فقط)
  const [mainReview, setMainReview] = useState<OrderQualityReview | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [isTranscribing, setIsTranscribing] = useState(false)
  const [transcriptionError, setTranscriptionError] = useState<string | null>(null)
  const [isSendingWhatsApp, setIsSendingWhatsApp] = useState(false)
  const [isWhatsAppSent, setIsWhatsAppSent] = useState(false)
  // موعد حضور الزبونة للبروفا — يدخل في رسالة واتساب فقط ولا يُحفظ في الطلب
  const [appointmentDate, setAppointmentDate] = useState('')
  const [appointmentTime, setAppointmentTime] = useState('')
  // جواب القاعدة قبل البدء: هل مسموح الآن، وهل المرحلة على الاختبار القصير، وهامش السماح
  const [precheck, setPrecheck] = useState<QualityTestPrecheck | null>(null)
  const [isRechecking, setIsRechecking] = useState(false)
  // الاختبار القصير بالأرقام (النسخة 2): المختبِر يكتب ما قاسه، والخادم يحسب النتيجة
  const [measuredInputs, setMeasuredInputs] = useState<Record<string, string>>({})
  const [numbersRevealed, setNumbersRevealed] = useState(false)
  const [intendedAnswers, setIntendedAnswers] = useState<Record<string, boolean | null>>({})
  // «تجاوز» (رقم مختلف يمرّقه المختبِر على مسؤوليته) و«ما بينطبق» (نقطة ما إلها معنى بهالفستان):
  // وجود المفتاح = الخيار مختار، والقيمة = السبب المكتوب (إجباري، 3 أحرف على الأقل).
  const [overrideReasons, setOverrideReasons] = useState<Record<string, string>>({})
  const [naReasons, setNaReasons] = useState<Record<string, string>>({})
  const [alterationDone, setAlterationDone] = useState<Record<string, boolean | null>>({})
  const [lookAnswers, setLookAnswers] = useState<Record<string, boolean | null>>({})
  // «الاختبار الذكي»: ورقة اختبار لهالفستان يكتبها الذكاء الاصطناعي (quality_test_plans).
  // mode: auto = الذكي إن كان جاهزاً قبل أول رقم · smart/classic = تثبّت بعد أول رقم أو باختيار المختبِر.
  const [smartPlan, setSmartPlan] = useState<SmartTestPlanState | null>(null)
  const [smartMode, setSmartMode] = useState<'auto' | 'smart' | 'classic'>('auto')
  const smartRequestedRef = useRef<string | null>(null)
  const loadRequestRef = useRef(0)
  const trackerRef = useRef<QualityTestSessionTracker | null>(null)
  // «اختبار تجريبي» (17 ديسمبر 2026): المدير الأكبر بيفتح الاختبار تجريبي تلقائياً. نفس الأسئلة والخادم
  // بيحسب النتيجة بنفس القاعدة (quality_trial_review)، بس ما بينحفظ شي: لا محاولة ولا حالة الطلب
  // ولا جلسة قياس ولا «محاولة قبل تعليم الخياط». بيقدر يحوّله لحقيقي بتأكيد.
  const isOwnerAdmin = currentUser?.role === 'admin'
  const ownerAdminRef = useRef(isOwnerAdmin)
  ownerAdminRef.current = isOwnerAdmin
  const [trialMode, setTrialMode] = useState(false)
  const [trialResult, setTrialResult] = useState<OrderQualityReview | null>(null)

  const measurementRows = useMemo(() => getMeasurementRows(measurementsData), [measurementsData])
  const designImages = useMemo(() => resolveDesignImages(measurementsData), [measurementsData])
  const isQuick = precheck?.quick === true && isQuickTestStage(stage)
  const tolerance = precheck?.tolerance ?? DEFAULT_MEASURE_TOLERANCE_IN
  const smartReady = isQuick && smartPlan?.status === 'ready' && smartPlan.plan ? smartPlan : null
  const smart = smartReady && smartMode !== 'classic' ? smartReady : null
  const classicQuickRows = useMemo(() => getQuickMeasureRows(measurementsData), [measurementsData])
  const quickRows = useMemo<Array<{ key: string; labelAr: string; labelEn: string; expected: number | null; item: SmartTestPlanItem | null }>>(
    () => (smart?.plan
      ? smart.plan.items.map(item => ({
          key: item.key,
          labelAr: item.label_ar,
          labelEn: item.label_en || item.label_ar,
          expected: item.expect.kind === 'exact' ? item.expect.value : null,
          item,
        }))
      : classicQuickRows.map(row => ({ key: row.key, labelAr: row.labelAr, labelEn: row.labelEn, expected: row.expected, item: null }))),
    [classicQuickRows, smart]
  )
  const baseQuickChecklist = useMemo(() => (stage ? getQuickChecklist(stage) : []), [stage])
  const quickChecklist = useMemo(
    () => (smart?.plan ? [...smart.plan.checks.map(check => ({ key: check.key, ar: check.ar, en: check.en || check.ar })), ...baseQuickChecklist] : baseQuickChecklist),
    [baseQuickChecklist, smart]
  )
  const additionalDesignImages = useMemo(
    () => (order?.images || []).filter(image => typeof image === 'string' && image.trim().length > 0),
    [order?.images]
  )

  const stageTitle = stage === 'first_proof'
    ? copy.firstProof
    : stage === 'second_proof'
      ? copy.secondProof
      : stage === 'final_dress'
        ? copy.finalDress
        : copy.postDelivery
  const stageNoun = stage === 'first_proof'
    ? copy.firstProofNoun
    : stage === 'second_proof'
      ? copy.secondProofNoun
      : stage === 'final_dress'
        ? copy.finalDressNoun
        : copy.postDeliveryNoun

  const previousAlterationType = stage
    ? getPreviousAlterationType(stage, order?.has_second_proof === true)
    : null
  const previousAlterationsLabel = previousAlterationType === 'first_proof'
    ? copy.firstProofAlterations
    : previousAlterationType === 'second_proof'
      ? copy.secondProofAlterations
      : copy.postDeliveryAlterations
  const hasPreviousAlterations = previousAlterations.length > 0

  const reviewedAlterationsPayload = useMemo<OrderQualityReviewedAlteration[]>(
    () => previousAlterations.map(alteration => ({
      id: alteration.id,
      alteration_number: alteration.alteration_number,
      alteration_type: alteration.alteration_type,
      text: getAlterationText(alteration),
    })),
    [previousAlterations]
  )

  // ما بعد التسليم وحده يُعاد اختباره بعد النجاح، وذلك عند تسجيل تعديل أحدث من آخر مراجعة.
  const hasAlterationNewerThanReview = useMemo(() => {
    if (!latestReview || stage !== 'post_delivery') return false
    return previousAlterations.some(
      alteration => new Date(alteration.created_at).getTime() > new Date(latestReview.created_at).getTime()
    )
  }, [latestReview, previousAlterations, stage])

  const startTestWithRows = useCallback((rows: ReturnType<typeof getMeasurementRows>) => {
    setAnswers(Object.fromEntries(rows.map(row => [row.key, null])))
    setDesignMatches(null)
    setPreviousAlterationsApplied(null)
    setDiscrepancyText('')
    setVoiceNotes([])
    setTranscriptionError(null)
    setIsTranscribing(false)
    setMeasuredInputs({})
    setNumbersRevealed(false)
    setIntendedAnswers({})
    setOverrideReasons({})
    setNaReasons({})
    setAlterationDone({})
    setLookAnswers({})
    setSmartMode('auto')
    setTrialResult(null)
    setStep('measurements')
    setScreen('test')
  }, [])

  const orderIdForCheck = order?.id ?? null
  const resetTest = useCallback(() => {
    if (orderIdForCheck && stage && !trialMode && isBlockedUntilTailorMarks(precheck)) {
      // محاولة اختبار قبل تعليم الخياط: تُسجَّل وتظهر رسالة المنع بدل الاختبار.
      void orderQualityReviewService.precheck(orderIdForCheck, stage, true)
      setScreen('blocked')
      return
    }
    startTestWithRows(measurementRows)
  }, [measurementRows, orderIdForCheck, precheck, stage, startTestWithRows, trialMode])

  useEffect(() => {
    if (!isOpen || !order || !stage) return

    const requestId = ++loadRequestRef.current
    const trial = ownerAdminRef.current
    setTrialMode(trial)
    setTrialResult(null)
    setScreen('loading')
    setLoadError(null)
    setLatestReview(null)
    setMainReview(null)
    setPreviousAlterations([])
    setPrecheck(null)
    setSmartPlan(null)
    smartRequestedRef.current = null
    setIsWhatsAppSent(order.admin_confirmed === true)
    setAppointmentDate(getScheduledProofDate(order, stage))
    setAppointmentTime('')

    const alterationTypeToReview = getPreviousAlterationType(stage, order.has_second_proof === true)

    void Promise.all([
      orderService.getMeasurements(order.id),
      orderQualityReviewService.getLatestReview(order.id, stage, { independent: independentCheck }),
      // فشل تحميل التعديلات لا يمنع الاختبار؛ تُعرض قائمة فارغة ويُسجَّل الخطأ فقط.
      alterationTypeToReview
        ? alterationService.getByOriginalOrderId(order.id)
        : Promise.resolve({ data: [], error: null }),
      // بلا تسجيل هنا: قد يكون الفتح لمجرد عرض نتيجة سابقة. فشله (هجرة غير مطبّقة) ⇒ الاختبار القديم.
      orderQualityReviewService.precheck(order.id, stage, false),
      independentCheck
        ? orderQualityReviewService.getLatestReview(order.id, stage)
        : Promise.resolve({ data: null, error: null }),
    ]).then(([measurementsResult, reviewResult, alterationsResult, precheckResult, mainResult]) => {
      if (loadRequestRef.current !== requestId) return
      if (measurementsResult.error || reviewResult.error) {
        setLoadError(measurementsResult.error || reviewResult.error || copy.loadError)
        return
      }

      if (alterationsResult.error) {
        console.error('Could not load alterations for the quality review:', alterationsResult.error)
      }

      const loadedMeasurements = (measurementsResult.data || {}) as Record<string, unknown>
      const rows = getMeasurementRows(loadedMeasurements)
      setMeasurementsData(loadedMeasurements)
      setPreviousAlterations(alterationTypeToReview
        ? (alterationsResult.data || []).filter(
            alteration => alteration.alteration_type === alterationTypeToReview
          )
        : [])
      setLatestReview(reviewResult.data)
      setMainReview(mainResult.data)
      setPrecheck(precheckResult.data)
      if (!canTest && !reviewResult.data) {
        // ليس صاحب هذه المرحلة ولا يوجد اختبار سابق يُعرض.
        setLoadError(translateReviewError('quality_test_stage_not_allowed', trRef.current))
        return
      }
      if (reviewResult.data) {
        setScreen(
          !trial && !independentCheck && canTest && stage === 'final_dress' && reviewResult.data.status === 'passed' && order.admin_confirmed !== true
            ? 'success'
            : 'summary'
        )
      } else if (!trial && isBlockedUntilTailorMarks(precheckResult.data)) {
        // اختبار بروفا ثانية قبل أن يعلّمها الخياط جاهزة: تُسجَّل المحاولة وتظهر رسالة المنع.
        void orderQualityReviewService.precheck(order.id, stage, true)
        setScreen('blocked')
      } else {
        startTestWithRows(rows)
      }
    }).catch(error => {
      if (loadRequestRef.current === requestId) {
        setLoadError(error instanceof Error ? error.message : copy.loadError)
      }
    })
  }, [canTest, copy.loadError, independentCheck, isOpen, order, stage, startTestWithRows])

  // «الاختبار الذكي»: تُطلب الورقة لما يبدأ الاختبار فعلاً (لا عند مجرد عرض نتيجة سابقة)،
  // وتُفحص كل 8 ثوانٍ ما دامت قيد التحضير على الجسر.
  const smartOrderId = order?.id ?? null
  const smartStatus = smartPlan?.status ?? null
  useEffect(() => {
    if (!isOpen || screen !== 'test' || !canTest || !isQuick || !smartOrderId || !stage) return
    const requestKey = `${smartOrderId}:${stage}`
    if (smartStatus === 'ready' || smartStatus === 'failed') return
    if (smartStatus === null && smartRequestedRef.current === requestKey) return
    let cancelled = false
    const ask = async () => {
      smartRequestedRef.current = requestKey
      const result = await orderQualityReviewService.requestSmartPlan(smartOrderId, stage)
      if (cancelled) return
      if (result.error) console.warn('Smart test plan:', result.error)
      setSmartPlan(result.data)
    }
    if (smartStatus === null) {
      void ask()
      return () => { cancelled = true }
    }
    const timer = window.setTimeout(() => { void ask() }, 8000)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [canTest, isOpen, isQuick, screen, smartOrderId, smartPlan, smartStatus, stage])

  // اختبار مفتوح ⇒ شاشة «عندك سؤال» الكاملة تنتظر حتى يُغلق (لا تقطع القياس ولا تفسد مدة الاختبار).
  useEffect(() => {
    if (!isOpen) return
    return holdQuestionOverlay()
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isSaving) onClose()
    }
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', handleEscape)
    }
  }, [isOpen, isSaving, onClose])

  const transcribeNote = useCallback(async (note: DesignSummaryNote) => {
    setIsTranscribing(true)
    setTranscriptionError(null)
    try {
      const originalBlob = base64ToBlob(note.data)
      let uploadBlob = originalBlob
      let filename = 'review-recording.webm'
      try {
        uploadBlob = await recordingBlobToWav(originalBlob)
        filename = 'review-recording.wav'
      } catch (conversionError) {
        console.warn('Review audio WAV conversion failed:', conversionError)
      }

      const form = new FormData()
      form.append('audio', uploadBlob, filename)
      const response = await fetch('/api/soniox-async-transcribe/', { method: 'POST', headers: await getAuthHeader(), body: form })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body?.message || body?.error || response.statusText)
      const transcription = cleanTranscriptText(String(body?.text || ''))
      if (!transcription) throw new Error('Empty transcription')
      setVoiceNotes(current => current.map(item => (
        item.id === note.id ? { ...item, transcription } : item
      )))
    } catch (error) {
      console.error('Review transcription failed:', error)
      setTranscriptionError(copy.transcriptionFailed)
    } finally {
      setIsTranscribing(false)
    }
  }, [copy.transcriptionFailed])

  const handleRecordingComplete = useCallback((note: DesignSummaryNote) => {
    setVoiceNotes([note])
    trackerRef.current?.touchField('voice_note')
    void transcribeNote(note)
  }, [transcribeNote])

  // قياس الاختبار: جلسة لكل بدء اختبار (من فتحه، كم أخذ، حُفظ أم تُرك). الحفظ يُقفلها في القاعدة؛
  // الإغلاق بلا حفظ أو إعادة فتح النافذة يسجّلها «متروكة». لا أثر له على الاختبار نفسه.
  const trackedOrderId = order?.id ?? null
  const testActive = isOpen && screen === 'test' && canTest && !trialMode && Boolean(trackedOrderId) && Boolean(stage)

  // «النظام تحدّث»: صفحة مفتوحة من قبل آخر نشر ⇒ تحديث قبل البدء (وإلا يطلع اختبار النسخة القديمة).
  // بعد ما يكتب أول رقم ما منقطع عليه: رسالة بس، ويحدّث بعد الحفظ.
  const staleBuild = useStaleBuild(isOpen && canTest)
  const testUntouched = step === 'measurements'
    && Object.values(measuredInputs).every(value => !String(value ?? '').trim())
  const staleBlocksTest = staleBuild && testUntouched
  useEffect(() => {
    if (!testActive || !trackedOrderId || !stage) return
    const tracker = new QualityTestSessionTracker()
    trackerRef.current = tracker
    tracker.start(trackedOrderId, stage, 'measurements', isQuick ? 2 : 1)
    return () => {
      tracker.abandon()
      if (trackerRef.current === tracker) trackerRef.current = null
    }
  }, [testActive, trackedOrderId, stage, isQuick])

  useEffect(() => {
    trackerRef.current?.enterStep(step)
  }, [step])

  if (!isOpen || !order || !stage) return null

  const allMeasurementsAnswered = measurementRows.length > 0 && measurementRows.every(
    row => typeof answers[row.key] === 'boolean'
  )
  const alterationsAnswered = !hasPreviousAlterations || typeof previousAlterationsApplied === 'boolean'

  // ----- الاختبار القصير: المقارنة هنا للعرض فقط؛ الخادم يعيد حسابها من مقاس الطلب -----
  const quickView = quickRows.map(row => {
    const na = Object.prototype.hasOwnProperty.call(naReasons, row.key)
    const measured = na ? null : parseMeasuredInput(measuredInputs[row.key])
    return {
      ...row,
      na,
      measured,
      within: !na && measured !== null && (row.item
        ? isWithinSmartExpect(measured, row.item.expect, tolerance)
        : row.expected !== null && isWithinTolerance(measured, row.expected, tolerance)),
    }
  })
  const reasonOk = (value: string | undefined) => (value ?? '').trim().length >= 3
  const naCount = quickView.filter(row => row.na).length
  // نفس قاعدة الخادم: نص النقاط على الأقل لازم تنقاس فعلاً.
  const tooManyNa = naCount > 0 && (quickView.length - naCount) * 2 < quickView.length
  const naReasonsOk = quickView.every(row => !row.na || reasonOk(naReasons[row.key]))
  const allNumbersTyped = quickView.length > 0
    && quickView.every(row => row.na || row.measured !== null)
    && naReasonsOk
    && !tooManyNa
  const quickOutRows = numbersRevealed ? quickView.filter(row => !row.na && !row.within) : []
  const isOverride = (key: string) => Object.prototype.hasOwnProperty.call(overrideReasons, key)
  const numbersStepDone = numbersRevealed && quickOutRows.every(row => (
    isOverride(row.key) ? reasonOk(overrideReasons[row.key]) : typeof intendedAnswers[row.key] === 'boolean'
  ))
  const quickAlterationsAnswered = previousAlterations.every(alteration => typeof alterationDone[alteration.id] === 'boolean')
  const quickLookAnswered = quickChecklist.every(item => typeof lookAnswers[item.key] === 'boolean')
  const quickWrongNumber = quickOutRows.some(row => intendedAnswers[row.key] === false)
  const quickIntendedNumber = quickOutRows.some(row => intendedAnswers[row.key] === true)
  const quickAlterationNotDone = previousAlterations.some(alteration => alterationDone[alteration.id] === false)
  const quickLookFailed = quickChecklist.some(item => lookAnswers[item.key] === false)

  const designStepAnswered = isQuick
    ? quickAlterationsAnswered && quickLookAnswered
    : designMatches !== null && alterationsAnswered
  // أي إجابة سلبية (أو رقم «مقصود» في الاختبار القصير) توجب تسجيل التفاصيل.
  // الاختبار الذكي: جواب «إيه» على سؤال الورقة هو التفسير نفسه (يُكتب تلقائياً)، فلا يُطلب سبب إضافي.
  const needsFailureDetails = isQuick
    ? quickWrongNumber || (quickIntendedNumber && !smart) || quickAlterationNotDone || quickLookFailed
    : designMatches === false || previousAlterationsApplied === false
  const hasDiscrepancyDetails = discrepancyText.trim().length > 0 || voiceNotes.some(
    note => Boolean(note.transcription?.trim())
  )

  const touch = (key: string) => trackerRef.current?.touchField(key)

  // جواب رقم مختلف: خطأ/مقصود يلغي «تجاوز»، و«تجاوز» يلغي خطأ/مقصود.
  const chooseIntent = (key: string, value: boolean) => {
    touch(`intent:${key}`)
    setIntendedAnswers(current => ({ ...current, [key]: value }))
    setOverrideReasons(current => {
      if (!Object.prototype.hasOwnProperty.call(current, key)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }
  const chooseOverride = (key: string) => {
    touch(`override:${key}`)
    setIntendedAnswers(current => {
      const next = { ...current }
      delete next[key]
      return next
    })
    setOverrideReasons(current => (Object.prototype.hasOwnProperty.call(current, key) ? current : { ...current, [key]: '' }))
  }
  const toggleNotApplicable = (key: string) => {
    touch(`na:${key}`)
    setNaReasons(current => {
      if (!Object.prototype.hasOwnProperty.call(current, key)) return { ...current, [key]: '' }
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  const renderOverride = (key: string) => {
    const chosen = isOverride(key)
    return (
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => chooseOverride(key)}
          className={`w-full rounded-xl border px-2 py-2.5 text-xs font-bold transition ${
            chosen ? 'border-sky-700 bg-sky-600 text-white shadow-sm' : 'border-sky-200 bg-white text-sky-800 hover:border-sky-400'
          }`}
        >
          {tr('تجاوز على مسؤوليتي (بسبب)', 'Override on my responsibility (with a reason)')}
        </button>
        {chosen ? (
          <textarea
            value={overrideReasons[key] ?? ''}
            onChange={event => {
              touch(`override_reason:${key}`)
              const value = event.target.value
              setOverrideReasons(current => ({ ...current, [key]: value }))
            }}
            rows={2}
            maxLength={300}
            placeholder={tr('ليش تجاوزته؟ مثلاً: وقت التسليم والزبونة لبسته وراضية', 'Why? e.g. delivery time, the customer wore it and is happy')}
            className={`w-full rounded-xl border-2 bg-white px-3 py-2 text-xs leading-5 outline-none transition focus:ring-4 focus:ring-sky-100 ${
              reasonOk(overrideReasons[key]) ? 'border-sky-300 focus:border-sky-500' : 'border-amber-300 focus:border-amber-500'
            }`}
          />
        ) : null}
      </div>
    )
  }

  const recheckTailorMark = async () => {
    setIsRechecking(true)
    const result = await orderQualityReviewService.precheck(order.id, stage, false)
    setIsRechecking(false)
    if (result.data) setPrecheck(result.data)
    if (result.error || isBlockedUntilTailorMarks(result.data)) {
      toast.error(result.error
        ? tr('تعذّر التحقق. حاول مرة ثانية.', 'Could not check. Try again.')
        : tr('لسا ما علّمها الخياط جاهزة', 'The tailor has still not marked it ready'))
      return
    }
    startTestWithRows(measurementRows)
  }

  const finishSavedReview = async (saved: OrderQualityReview) => {
    if (saved.trial) {
      // تجريبي: النتيجة للعرض بس. ما في تحديث للطلبات ولا واتساب.
      setTrialResult(saved)
      setIsSaving(false)
      setScreen('summary')
      return
    }
    trackerRef.current?.markSaved()
    setLatestReview(saved)
    try {
      await onReviewSaved(saved)
    } catch (refreshError) {
      console.error('Review saved but order list refresh failed:', refreshError)
    } finally {
      setIsSaving(false)
      // الفحص الثاني لا يرسل واتساب للزبونة: الاختبار الأصلي نجح وأرسل قبله.
      setScreen(saved.status === 'passed' && !saved.independent ? 'success' : 'summary')
    }
  }

  const handleSaveError = (error: string | null) => {
    setIsSaving(false)
    if (error?.includes('second_proof_not_marked_ready')) {
      // القاعدة رفضت الحفظ: الخياط تراجع عن التعليم أثناء الاختبار، أو الواجهة قديمة.
      setPrecheck(current => ({
        quick: current?.quick ?? false,
        quick_required: current?.quick_required,
        tolerance: current?.tolerance ?? DEFAULT_MEASURE_TOLERANCE_IN,
        tailor: current?.tailor ?? null,
        allowed: false,
        reason: 'second_proof_not_marked_ready',
      }))
      setScreen('blocked')
      return
    }
    toast.error(error ? translateReviewError(error, tr) : copy.loadError)
  }

  const submitQuickReview = async () => {
    if (!numbersStepDone || !designStepAnswered) return
    if (needsFailureDetails && !hasDiscrepancyDetails) {
      toast.error(copy.detailsRequired)
      return
    }

    setIsSaving(true)
    // الخط الزمني يصل قبل الحفظ، لأن القاعدة تُقفل الجلسة لحظة حفظ الاختبار.
    await trackerRef.current?.flush()
    // الاختبار الذكي: كل «إيه، الزبونة وافقت» يُكتب سطراً بالسؤال نفسه، فيبقى التفسير محفوظاً مع الاختبار.
    const smartIntendedLines = smart
      ? quickView
        .filter(row => row.item && !row.within && intendedAnswers[row.key] === true)
        .map(row => `${row.labelAr} ${row.measured}: ${row.item?.if_out_ar} ← جواب المختبِر: إيه`)
      : []
    const finalDiscrepancyText = [discrepancyText.trim(), ...smartIntendedLines].filter(Boolean).join('\n')
    const result = await orderQualityReviewService.submitQuickReview({
      orderId: order.id,
      stage,
      testPlanId: smart?.id,
      measuredValues: quickView.map(row => (row.na
        ? { key: row.key, measured: null, intended: false, not_applicable: true, reason: (naReasons[row.key] ?? '').trim() }
        : !row.within && isOverride(row.key)
          ? { key: row.key, measured: row.measured, intended: false, override: true, reason: (overrideReasons[row.key] ?? '').trim() }
          : {
              key: row.key,
              measured: row.measured,
              intended: !row.within && intendedAnswers[row.key] === true && (row.item ? row.item.allow_intended : true),
            })),
      checklistResults: quickChecklist.map(item => ({
        key: item.key,
        label_ar: item.ar,
        label_en: item.en,
        ok: lookAnswers[item.key] === true,
      })),
      reviewedAlterations: reviewedAlterationsPayload.map(alteration => ({
        ...alteration,
        done: alterationDone[alteration.id] === true,
      })),
      discrepancyText: finalDiscrepancyText,
      voiceNotes,
      independent: independentCheck,
      trial: trialMode,
    })

    if (result.error || !result.data) {
      handleSaveError(result.error)
      return
    }
    await finishSavedReview(result.data)
  }

  const submitReview = async () => {
    if (isQuick) {
      await submitQuickReview()
      return
    }
    if (!allMeasurementsAnswered || designMatches === null || !alterationsAnswered) return
    if (needsFailureDetails && !hasDiscrepancyDetails) {
      toast.error(copy.detailsRequired)
      return
    }

    const measurementChecks: OrderQualityMeasurementCheck[] = measurementRows.map(row => ({
      key: row.key,
      label_ar: row.labelAr,
      label_en: row.labelEn,
      expected_value: row.value,
      matched: answers[row.key] === true,
    }))

    setIsSaving(true)
    // الخط الزمني يصل قبل الحفظ، لأن القاعدة تُقفل الجلسة لحظة حفظ الاختبار.
    await trackerRef.current?.flush()
    const result = await orderQualityReviewService.submitReview({
      orderId: order.id,
      stage,
      measurementChecks,
      designMatches,
      previousAlterationsApplied: hasPreviousAlterations ? previousAlterationsApplied : null,
      reviewedAlterations: reviewedAlterationsPayload,
      discrepancyText,
      voiceNotes,
      independent: independentCheck,
      trial: trialMode,
    })

    if (result.error || !result.data) {
      handleSaveError(result.error)
      return
    }

    await finishSavedReview(result.data)
  }

  const openWhatsAppReminder = async (withoutAppointment = false) => {
    if (!order.client_phone) return

    // ما بعد التسليم يعيد إرسال رسالة الاستلام بلا علم admin_confirmed،
    // لأن الطلب سبق أن سُلّم مرة وسيُسلَّم مجدداً بعد التعديل.
    if (stage === 'post_delivery') {
      sendReadyForPickupWhatsApp(order.client_name || '', order.client_phone)
      return
    }

    if (stage === 'final_dress') {
      if (isWhatsAppSent) return
      setIsSendingWhatsApp(true)
      try {
        const updateResult = await orderService.update(order.id, { admin_confirmed: true })
        if (updateResult.error || !updateResult.data) {
          toast.error(copy.whatsappSaveError)
          return
        }

        setIsWhatsAppSent(true)
        onReadyWhatsAppSent?.(order.id)
        sendReadyForPickupWhatsApp(order.client_name || '', order.client_phone)
        toast.success(copy.whatsappAlreadySent, { icon: '✅', duration: 3000 })
      } catch (error) {
        console.error('Could not mark final review WhatsApp as sent:', error)
        toast.error(copy.whatsappSaveError)
      } finally {
        setIsSendingWhatsApp(false)
      }
      return
    }

    const phone = normalizeWhatsAppPhone(order.client_phone)
    if (!phone) return

    const clientName = order.client_name || ''

    // تتبع المراحل (8 ديسمبر 2026): إرسال رسالة البروفا للزبونة = علامة انتهاء البروفا الأولى
    // (قرار المالك)، ونحفظ الموعد المكتوب فيها. بلا انتظار حتى لا يمنع المتصفح فتح واتساب.
    if ((stage === 'first_proof' || stage === 'second_proof') && (withoutAppointment || (appointmentDate && appointmentTime))) {
      const appointmentIso = !withoutAppointment && appointmentDate && appointmentTime
        ? `${appointmentDate}T${appointmentTime.length === 5 ? `${appointmentTime}:00` : appointmentTime}+03:00`
        : null
      void orderService.update(order.id, {
        [`${stage}_customer_notified_at`]: new Date().toISOString(),
        [`${stage}_customer_appointment`]: appointmentIso,
      } as any).then(result => {
        if (result.error) console.error('Could not record proof message time:', result.error)
      })
    }

    // رسالة بلا موعد: نفس النص دون سطري التاريخ والالتزام بالموعد
    if (withoutAppointment) {
      const message = isArabic
        ? `السلام عليكم ${clientName}\n`
          + `بروفتك ${stage === 'first_proof' ? 'الأولى' : 'الثانية'} جاهزة في القسم النسائي\n`
          + `يرجى إحضار الكعب والمشد والستيان الخاص بك لضبط المقاسات`
        : `Hello ${clientName}\n`
          + `Your ${stage === 'first_proof' ? 'first' : 'second'} proof is ready in the women's section\n`
          + `Please bring your heels, corset and bra for accurate fitting`
      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer')
      return
    }

    if (!appointmentDate || !appointmentTime) return

    const formattedTime = formatAppointmentTime(appointmentTime, isArabic)
    const formattedDate = formatGregorianDate(
      appointmentDate,
      isArabic ? 'ar-SA-u-nu-latn' : 'en-GB',
      { weekday: 'long', day: 'numeric', month: 'long' }
    )
    const message = isArabic
      ? `السلام عليكم ${clientName}\n`
        + `بروفتك ${stage === 'first_proof' ? 'الأولى' : 'الثانية'} جاهزة في القسم النسائي\n`
        + `يرجى إحضار الكعب والمشد والستيان الخاص بك لضبط المقاسات\n`
        + `موعدك يوم ${formattedDate} في الساعة ${formattedTime}\n`
        + `يرجى الحضور في الموعد المحدد لضمان تقديم أفضل خدمة`
      : `Hello ${clientName}\n`
        + `Your ${stage === 'first_proof' ? 'first' : 'second'} proof is ready in the women's section\n`
        + `Please bring your heels, corset and bra for accurate fitting\n`
        + `Your appointment is on ${formattedDate} at ${formattedTime}\n`
        + `Please arrive on time so we can give you the best service`
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer')
  }

  const summaryReview = trialResult ?? latestReview
  // التحويل لاختبار حقيقي: بس قبل ما يحسب نتيجة تجريبية، وبتأكيد.
  const switchToRealTest = () => {
    if (!window.confirm(tr(
      'الاختبار الحقيقي بينحفظ على الطلب: إذا نجح بتنقفل المرحلة، وإذا فشل بيرجع للخياط وبتنفتح حالة. متأكد؟',
      'A real test is saved on the order: a pass locks the stage, a fail sends it back to the tailor and opens a case. Are you sure?'
    ))) return
    setTrialMode(false)
  }

  const isProofStage = stage === 'first_proof' || stage === 'second_proof'
  const directionIcon = isArabic ? ArrowLeft : ArrowRight
  const PreviousIcon = isArabic ? ArrowRight : ArrowLeft
  const NextIcon = directionIcon

  return (
    <AnimatePresence>
      <motion.div
        className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 p-2 backdrop-blur-sm sm:p-5"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onMouseDown={event => {
          if (event.target === event.currentTarget && !isSaving) onClose()
        }}
      >
        <motion.section
          role="dialog"
          aria-modal="true"
          aria-labelledby="quality-review-title"
          dir={isArabic ? 'rtl' : 'ltr'}
          initial={{ opacity: 0, y: 24, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 16, scale: 0.98 }}
          transition={{ type: 'spring', stiffness: 260, damping: 25 }}
          className="flex max-h-[96vh] w-full max-w-5xl flex-col overflow-hidden rounded-[28px] border border-white/70 bg-[#fbfaf7] shadow-2xl"
        >
          <header className="relative overflow-hidden border-b border-stone-200 bg-[#3b1721] px-5 py-5 text-white sm:px-7">
            <div className="pointer-events-none absolute inset-0 opacity-30 [background-image:radial-gradient(circle_at_15%_20%,rgba(255,255,255,.35),transparent_28%),linear-gradient(115deg,transparent_45%,rgba(219,187,133,.35))]" />
            <div className="relative flex items-center justify-between gap-4">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-12 w-12 flex-none items-center justify-center rounded-2xl border border-[#ddbf85]/50 bg-[#ddbf85]/15 text-xl font-black text-[#f3d9a5]">
                  {getStageNumber(stage)}
                </span>
                <div className="min-w-0">
                  <h2 id="quality-review-title" className="truncate text-xl font-black sm:text-2xl">
                    {stageTitle}
                    {independentCheck ? ` · ${tr('فحص ثانٍ', 'Second check')}` : ''}
                  </h2>
                  <p className="mt-1 truncate text-xs text-rose-100/80 sm:text-sm">
                    {copy.order} {order.order_number || order.id} · {order.client_name}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                disabled={isSaving}
                className="flex h-10 w-10 flex-none items-center justify-center rounded-full border border-white/20 bg-white/10 transition hover:bg-white/20 disabled:opacity-40"
                aria-label={copy.close}
                title={copy.close}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {isOwnerAdmin && canTest && screen !== 'loading' && (trialMode || screen === 'test') ? (
              <div className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-sm font-bold sm:px-7 ${
                trialMode ? 'border-violet-200 bg-violet-50 text-violet-900' : 'border-red-200 bg-red-50 text-red-900'
              }`}>
                <span className="flex items-center gap-2">
                  <FlaskConical className="h-4 w-4 flex-none" />
                  {trialMode
                    ? tr('اختبار تجريبي: بتشوف كل شي متل المختبِر والنتيجة بتنحسب، بس ما بينحفظ شي على الطلب.', 'Trial test: you see everything the tester sees and the result is computed, but nothing is saved on the order.')
                    : tr('اختبار حقيقي: الحفظ بيأثّر على الطلب.', 'Real test: saving affects the order.')}
                </span>
                {screen === 'test' ? (
                  trialMode ? (
                    <button type="button" onClick={switchToRealTest} className="rounded-lg border border-violet-300 bg-white px-3 py-1 text-xs font-black text-violet-800 transition hover:bg-violet-100">
                      {tr('بدّي اختبار حقيقي', 'Make it a real test')}
                    </button>
                  ) : (
                    <button type="button" onClick={() => setTrialMode(true)} className="rounded-lg border border-red-300 bg-white px-3 py-1 text-xs font-black text-red-800 transition hover:bg-red-100">
                      {tr('رجّعه تجريبي', 'Back to trial')}
                    </button>
                  )
                ) : null}
              </div>
            ) : null}
            {screen === 'loading' ? (
              <div className="flex min-h-[420px] flex-col items-center justify-center gap-4 px-6 py-16 text-slate-600">
                {!loadError ? <Loader2 className="h-10 w-10 animate-spin text-[#7f263b]" /> : <AlertTriangle className="h-10 w-10 text-red-600" />}
                <p className="font-semibold">{loadError ? copy.loadError : copy.loading}</p>
                {loadError ? (
                  <div className="max-w-xl rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-center text-sm text-red-700">
                    {loadError}
                  </div>
                ) : null}
              </div>
            ) : null}

            {screen === 'blocked' ? (
              <div className="flex min-h-[420px] flex-col items-center justify-center px-5 py-10 text-center">
                <span className="flex h-20 w-20 items-center justify-center rounded-full bg-amber-100 text-amber-700 ring-8 ring-amber-50">
                  <Lock className="h-9 w-9" />
                </span>
                <h3 className="mt-6 max-w-xl text-2xl font-black leading-9 text-slate-900">
                  {tr('الخياط لم يعلّم البروفا الثانية كمنتهية', 'The tailor has not marked the second proof as finished')}
                </h3>
                {precheck?.tailor ? (
                  <p className="mt-3 rounded-full border border-amber-200 bg-amber-50 px-4 py-1.5 text-sm font-black text-amber-900">
                    {tr('الخياط', 'Tailor')}: {precheck.tailor}
                  </p>
                ) : null}
                <p className="mt-4 max-w-xl text-base leading-8 text-slate-700">
                  {tr(
                    'الاختبار لا يبدأ قبل أن يضغط الخياط «البروفا الثانية جاهزة» من صفحته. اطلب منه الآن أن يعلّمها، ثم اضغط «تحقّق من جديد».',
                    'The test cannot start until the tailor presses "Second proof ready" on his page. Ask him to mark it now, then press "Check again".'
                  )}
                </p>
                <div className="mt-5 flex max-w-xl items-start gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-start text-sm font-bold leading-7 text-red-800">
                  <AlertTriangle className="mt-1 h-5 w-5 flex-none" />
                  <span>
                    {tr(
                      'لا تتساهل في هذا في المرات القادمة: كل محاولة اختبار قبل تعليم الخياط تُسجَّل وتظهر للإدارة.',
                      'Do not let this slide next time: every test attempt before the tailor marks it is recorded and shown to management.'
                    )}
                  </span>
                </div>
                <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => void recheckTailorMark()}
                    disabled={isRechecking}
                    className="flex items-center gap-2 rounded-xl bg-[#6f2034] px-6 py-3.5 text-sm font-bold text-white shadow-lg shadow-rose-950/10 transition hover:bg-[#541827] disabled:cursor-not-allowed disabled:bg-stone-300"
                  >
                    {isRechecking ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                    {tr('تحقّق من جديد', 'Check again')}
                  </button>
                  <button type="button" onClick={onClose} className="rounded-xl border border-stone-300 bg-white px-6 py-3.5 text-sm font-bold text-slate-700 transition hover:bg-stone-50">
                    {copy.close}
                  </button>
                </div>
              </div>
            ) : null}

            {screen === 'test' && staleBuild ? (
              <div className={staleBlocksTest ? 'px-4 py-6 sm:px-7 sm:py-8' : 'px-4 pt-5 sm:px-7'}>
                <div className="flex flex-col items-center gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-5 text-center text-amber-950">
                  <RefreshCw className="h-7 w-7 text-amber-700" />
                  <p className="text-lg font-black">{tr('النظام تحدّث', 'The system was updated')}</p>
                  <p className="max-w-md text-sm leading-6">
                    {staleBlocksTest
                      ? tr(
                        'حدّث الصفحة قبل ما تبدأ الاختبار، عشان يطلعلك آخر نسخة (منها الاختبار الذكي). بعد التحديث افتح الطلب من جديد.',
                        'Refresh the page before you start the test so you get the latest version (including the smart test). After refreshing, open the order again.'
                      )
                      : tr(
                        'كمّل هالاختبار واحفظه، وبعدها حدّث الصفحة قبل الاختبار الجاي.',
                        'Finish and save this test, then refresh the page before the next test.'
                      )}
                  </p>
                  {staleBlocksTest ? (
                    <button
                      type="button"
                      onClick={reloadForNewBuild}
                      className="flex items-center gap-2 rounded-xl bg-[#6f2034] px-6 py-3.5 text-sm font-bold text-white shadow-lg shadow-rose-950/10 transition hover:bg-[#541827]"
                    >
                      <RefreshCw className="h-4 w-4" />
                      {tr('حدّث الصفحة', 'Refresh the page')}
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {screen === 'test' && !staleBlocksTest ? (
              <div className="px-4 py-5 sm:px-7 sm:py-7">
                {independentCheck && mainReview?.status === 'passed' ? (
                  <div className="mb-5 flex items-start gap-3 rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm leading-7 text-sky-900">
                    <ShieldCheck className="mt-1 h-5 w-5 flex-none text-sky-700" />
                    <span>
                      <b>{tr('فحص ثانٍ مستقل.', 'Independent second check.')}</b>{' '}
                      {tr('هذه المرحلة نجّحها', 'This stage was passed by')}{' '}
                      <b>{mainReview.reviewer?.full_name || '—'}</b>{' '}
                      ({new Date(mainReview.created_at).toLocaleString(isArabic ? 'ar-SA-u-nu-latn' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' })}).{' '}
                      {tr(
                        'قِس بنفسك ولا تعتمد على نتيجته: فحصك يُحفظ لوحده ولا يغيّر حالة الطلب، وأي خطأ تجده يظهر للإدارة.',
                        'Measure yourself and do not rely on that result: your check is saved on its own and does not change the order status; any fault you find is shown to management.'
                      )}
                    </span>
                  </div>
                ) : null}
                <div className="mb-7 grid grid-cols-2 gap-2 rounded-2xl bg-stone-100 p-1.5">
                  {[
                    {
                      id: 'measurements',
                      label: isQuick ? tr('الأرقام', 'Numbers') : copy.stepMeasurements,
                      icon: Ruler,
                    },
                    {
                      id: 'design',
                      label: isQuick
                        ? (hasPreviousAlterations ? tr('التعديلات والنظرة', 'Alterations & look') : tr('النظرة', 'Look'))
                        : hasPreviousAlterations ? copy.stepDesignWithAlterations : copy.stepDesign,
                      icon: isQuick ? Eye : hasPreviousAlterations ? Wrench : Images,
                    },
                  ].map((item, index) => {
                    const active = item.id === step || (item.id === 'design' && step === 'discrepancy')
                    const complete = item.id === 'measurements' && step !== 'measurements'
                    const Icon = item.icon
                    return (
                      <div
                        key={item.id}
                        className={`flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-xs font-bold transition sm:text-sm ${
                          active ? 'bg-white text-[#6f2034] shadow-sm' : complete ? 'text-emerald-700' : 'text-stone-400'
                        }`}
                      >
                        {complete ? <CheckCircle2 className="h-4 w-4" /> : <Icon className="h-4 w-4" />}
                        <span>{index + 1}. {item.label}</span>
                      </div>
                    )
                  })}
                </div>

                {step === 'measurements' && isQuick ? (
                  <motion.div initial={{ opacity: 0, x: isArabic ? 16 : -16 }} animate={{ opacity: 1, x: 0 }}>
                    <div className="mb-5">
                      <h3 className="text-xl font-black text-slate-900">
                        {tr('اكتب الرقم اللي قسته', 'Type the number you measured')}
                      </h3>
                      <p className="mt-1 text-sm leading-6 text-slate-600">
                        {smart
                          ? tr(
                            'هالنقاط اختارها الاختبار الذكي لهالفستان. قِس كل نقطة من المكان المكتوب تحتها، والرقم المتوقع بيظهر بعد ما تكتب كل الأرقام.',
                            'The smart test picked these points for this dress. Measure each point from where it says, and the expected number shows after you type all the numbers.'
                          )
                          : tr(
                            'قِس الفستان بالمتر واكتب كل رقم بالإنش. مقاس الطلب يظهر بعد ما تكتب كل الأرقام.',
                            'Measure the dress with the tape and type each number in inches. The order measurement shows after you type all the numbers.'
                          )}
                      </p>
                    </div>

                    {smart?.plan ? (
                      <div className="mb-4 rounded-2xl border border-violet-200 bg-violet-50/70 p-4 text-sm leading-6 text-violet-950">
                        <p className="flex items-center gap-2 font-black">
                          <Sparkles className="h-4 w-4" /> {tr('الاختبار الذكي', 'Smart test')}
                        </p>
                        {smart.plan.summary_ar ? <p className="mt-1">{smart.plan.summary_ar}</p> : null}
                        {smart.plan.notes_ar.length ? (
                          <ul className="mt-2 list-disc space-y-0.5 ps-5 text-violet-900">
                            {smart.plan.notes_ar.map(note => <li key={note}>{note}</li>)}
                          </ul>
                        ) : null}
                        {smart.plan.gaps_ar.length ? (
                          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900">
                            <p className="text-xs font-black">{tr('ناقص بملف الطلب (بلّغ الاستقبال)', 'Missing from the order file (tell reception)')}</p>
                            <ul className="mt-1 list-disc space-y-0.5 ps-5 text-xs">
                              {smart.plan.gaps_ar.map(gap => <li key={gap}>{gap}</li>)}
                            </ul>
                          </div>
                        ) : null}
                        {!numbersRevealed ? (
                          <button
                            type="button"
                            onClick={() => { touch('smart:classic'); setSmartMode('classic'); setMeasuredInputs({}); setIntendedAnswers({}); setOverrideReasons({}); setNaReasons({}); setLookAnswers({}) }}
                            className="mt-3 text-xs font-bold text-violet-700 underline underline-offset-2"
                          >
                            {tr('ارجع للاختبار العادي', 'Back to the normal test')}
                          </button>
                        ) : null}
                      </div>
                    ) : isQuick && smartPlan?.status === 'pending' && smartMode !== 'classic' ? (
                      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-violet-200 bg-violet-50/70 p-4 text-sm text-violet-950">
                        <p className="flex items-center gap-2 font-bold">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          {tr('الاختبار الذكي عم يتحضّر لهالفستان (دقيقة تقريباً)…', 'The smart test is being prepared for this dress (about a minute)…')}
                        </p>
                        <button
                          type="button"
                          onClick={() => { touch('smart:classic'); setSmartMode('classic') }}
                          className="rounded-xl border border-violet-300 bg-white px-3 py-2 text-xs font-bold text-violet-800"
                        >
                          {tr('ابدأ بالاختبار العادي', 'Start the normal test')}
                        </button>
                      </div>
                    ) : isQuick && smartReady && smartMode === 'classic' && !numbersRevealed ? (
                      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-violet-200 bg-violet-50/70 p-4 text-sm text-violet-950">
                        <p className="flex items-center gap-2 font-bold">
                          <Sparkles className="h-4 w-4" /> {tr('الاختبار الذكي جاهز لهالفستان', 'The smart test is ready for this dress')}
                        </p>
                        <button
                          type="button"
                          onClick={() => { touch('smart:use'); setSmartMode('smart'); setMeasuredInputs({}); setIntendedAnswers({}); setOverrideReasons({}); setNaReasons({}); setLookAnswers({}) }}
                          className="rounded-xl bg-violet-700 px-3 py-2 text-xs font-bold text-white"
                        >
                          {tr('استعمل الاختبار الذكي', 'Use the smart test')}
                        </button>
                      </div>
                    ) : null}

                    {quickView.length === 0 ? (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm leading-6 text-amber-800">
                        <AlertTriangle className="mb-2 h-6 w-6" />
                        {copy.noMeasurements}
                      </div>
                    ) : (
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {quickView.map(row => {
                          const choice = intendedAnswers[row.key]
                          const tone = row.na
                            ? 'border-dashed border-stone-300 bg-stone-50/60'
                            : !numbersRevealed
                              ? 'border-stone-200'
                              : row.within
                                ? 'border-emerald-300 bg-emerald-50/40'
                                : isOverride(row.key)
                                  ? 'border-sky-300 bg-sky-50/50'
                                  : choice === true
                                    ? 'border-amber-300 bg-amber-50/50'
                                    : 'border-red-300 bg-red-50/40'
                          return (
                            <div key={row.key} className={`rounded-2xl border-2 bg-white p-4 shadow-[0_8px_30px_rgba(59,23,33,.04)] ${tone}`}>
                              <label htmlFor={`quick-measure-${row.key}`} className="flex items-center justify-between gap-2">
                                <span className="text-base font-black text-slate-800">{tr(row.labelAr, row.labelEn)}</span>
                                <span className="text-xs font-medium text-stone-400">{copy.inches}</span>
                              </label>
                              {row.item?.how_ar ? (
                                <p className="mt-1 text-xs leading-5 text-slate-500">{tr(row.item.how_ar, row.item.how_en || row.item.how_ar)}</p>
                              ) : null}
                              {row.na ? (
                                <div className="mt-3 space-y-2">
                                  <p className="text-xs font-black text-stone-600">{tr('ما بينطبق على هالفستان', 'Does not apply to this dress')}</p>
                                  <textarea
                                    value={naReasons[row.key] ?? ''}
                                    readOnly={numbersRevealed}
                                    onChange={event => {
                                      touch(`na_reason:${row.key}`)
                                      const value = event.target.value
                                      setNaReasons(current => ({ ...current, [row.key]: value }))
                                    }}
                                    rows={2}
                                    maxLength={300}
                                    placeholder={tr('ليش ما بينطبق؟ مثلاً: الفستان بكتافات وما في فتحة إبط تنقاس', 'Why? e.g. the dress has shoulder pieces, no armhole to measure')}
                                    className={`w-full rounded-xl border-2 bg-white px-3 py-2 text-xs leading-5 outline-none transition ${
                                      reasonOk(naReasons[row.key]) ? 'border-stone-300 focus:border-stone-500' : 'border-amber-300 focus:border-amber-500'
                                    }`}
                                  />
                                  {!numbersRevealed ? (
                                    <button
                                      type="button"
                                      onClick={() => toggleNotApplicable(row.key)}
                                      className="text-xs font-bold text-[#6f2034] underline underline-offset-2"
                                    >
                                      {tr('لا، بدي قيسها', 'No, I will measure it')}
                                    </button>
                                  ) : null}
                                </div>
                              ) : (
                              <>
                              <input
                                id={`quick-measure-${row.key}`}
                                type="text"
                                inputMode="decimal"
                                autoComplete="off"
                                dir="ltr"
                                readOnly={numbersRevealed}
                                value={measuredInputs[row.key] ?? ''}
                                onChange={event => {
                                  touch(`q:${row.key}`)
                                  // أول رقم يثبّت نوع الاختبار: ما تتبدل النقاط تحت إيد المختبِر.
                                  if (smartMode === 'auto') setSmartMode(smart ? 'smart' : 'classic')
                                  setMeasuredInputs(current => ({ ...current, [row.key]: event.target.value }))
                                }}
                                placeholder="—"
                                className={`mt-3 h-16 w-full rounded-xl border-2 text-center text-3xl font-black outline-none transition ${
                                  numbersRevealed
                                    ? 'border-transparent bg-transparent text-slate-900'
                                    : measuredInputs[row.key] && row.measured === null
                                      ? 'border-red-300 bg-red-50 text-red-700 focus:border-red-500'
                                      : 'border-stone-300 bg-stone-50 text-[#6f2034] focus:border-[#8c3048] focus:bg-white focus:ring-4 focus:ring-rose-100'
                                }`}
                              />
                              {!numbersRevealed && !measuredInputs[row.key] ? (
                                <button
                                  type="button"
                                  onClick={() => toggleNotApplicable(row.key)}
                                  className="mt-2 text-[11px] font-bold text-stone-500 underline underline-offset-2 hover:text-stone-700"
                                >
                                  {tr('ما بينطبق على هالفستان؟', 'Does not apply to this dress?')}
                                </button>
                              ) : null}
                              </>
                              )}
                              {numbersRevealed && row.measured !== null ? (
                                <div className="mt-2 flex items-center justify-between gap-2 text-sm">
                                  <span className="font-semibold text-slate-600">
                                    {row.item ? tr('المتوقع', 'Expected') : tr('مقاس الطلب', 'Order measurement')}: <b dir="ltr" className="text-slate-900">{row.item ? formatSmartExpect(row.item.expect) : row.expected}</b>
                                  </span>
                                  <span dir="ltr" className={`flex items-center gap-1 font-black ${row.within ? 'text-emerald-700' : 'text-red-700'}`}>
                                    {row.within ? <Check className="h-4 w-4" /> : <X className="h-4 w-4" />}
                                    {row.expected !== null ? formatMeasureDiff(row.measured, row.expected) : null}
                                  </span>
                                </div>
                              ) : null}
                              {numbersRevealed && row.item?.source_ar ? (
                                <p className="mt-1 text-[11px] leading-5 text-stone-500">{row.item.source_ar}</p>
                              ) : null}
                              {numbersRevealed && !row.na && !row.within && row.item ? (
                                <div className="mt-3 space-y-2">
                                  <p className="rounded-xl bg-violet-50 px-3 py-2 text-xs font-bold leading-5 text-violet-950">
                                    {tr(row.item.if_out_ar, row.item.if_out_en || row.item.if_out_ar)}
                                  </p>
                                  {row.item.allow_intended ? (
                                    <div className="grid grid-cols-2 gap-2">
                                      <button
                                        type="button"
                                        onClick={() => chooseIntent(row.key, false)}
                                        className={`rounded-xl border px-2 py-2.5 text-xs font-bold transition ${
                                          choice === false ? 'border-red-600 bg-red-600 text-white shadow-sm' : 'border-red-200 bg-white text-red-700 hover:border-red-400'
                                        }`}
                                      >
                                        {tr('لا / مو متأكد: يرجع للخياط', 'No / not sure: back to the tailor')}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => chooseIntent(row.key, true)}
                                        className={`rounded-xl border px-2 py-2.5 text-xs font-bold transition ${
                                          choice === true ? 'border-amber-600 bg-amber-500 text-white shadow-sm' : 'border-amber-200 bg-white text-amber-800 hover:border-amber-400'
                                        }`}
                                      >
                                        {tr('إيه، الزبونة جرّبت ووافقت', 'Yes, the customer tried it and agreed')}
                                      </button>
                                    </div>
                                  ) : (
                                    <>
                                      <p className="text-[11px] leading-5 text-red-700">
                                        {tr(
                                          'هالفرق ما بينقبل «مقصود» (عكس التعديل المطلوب أو التعديل ما تنفّذ). إذا شاكك بالقياس اضغط «أعد القياس»، أو تجاوزه بسبب مكتوب.',
                                          'This difference cannot be «intended» (it goes against the requested alteration, or the alteration was not done). If you doubt the measurement, press «Measure again», or override it with a written reason.'
                                        )}
                                      </p>
                                      <button
                                        type="button"
                                        onClick={() => chooseIntent(row.key, false)}
                                        className={`w-full rounded-xl border px-2 py-2.5 text-xs font-bold transition ${
                                          choice === false ? 'border-red-600 bg-red-600 text-white shadow-sm' : 'border-red-200 bg-white text-red-700 hover:border-red-400'
                                        }`}
                                      >
                                        {tr('تمام: يرجع للخياط', 'OK: back to the tailor')}
                                      </button>
                                    </>
                                  )}
                                  {renderOverride(row.key)}
                                </div>
                              ) : null}
                              {numbersRevealed && !row.na && !row.within && !row.item ? (
                                <div className="mt-3 space-y-2">
                                <div className="grid grid-cols-2 gap-2">
                                  <button
                                    type="button"
                                    onClick={() => chooseIntent(row.key, false)}
                                    className={`rounded-xl border px-2 py-2.5 text-xs font-bold transition ${
                                      choice === false
                                        ? 'border-red-600 bg-red-600 text-white shadow-sm'
                                        : 'border-red-200 bg-white text-red-700 hover:border-red-400'
                                    }`}
                                  >
                                    {tr('خطأ: يرجع للخياط', 'Wrong: back to the tailor')}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => chooseIntent(row.key, true)}
                                    className={`rounded-xl border px-2 py-2.5 text-xs font-bold transition ${
                                      choice === true
                                        ? 'border-amber-600 bg-amber-500 text-white shadow-sm'
                                        : 'border-amber-200 bg-white text-amber-800 hover:border-amber-400'
                                    }`}
                                  >
                                    {tr('مقصود (طلب الزبونة)', 'Intended (customer request)')}
                                  </button>
                                </div>
                                {renderOverride(row.key)}
                                </div>
                              ) : null}
                            </div>
                          )
                        })}
                      </div>
                    )}

                    <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
                      {numbersRevealed ? (
                        <button
                          type="button"
                          onClick={() => {
                            touch('remeasure')
                            setMeasuredInputs({})
                            setIntendedAnswers({})
                            setOverrideReasons({})
                            setNumbersRevealed(false)
                          }}
                          className="flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-bold text-slate-600 transition hover:bg-stone-100"
                        >
                          <RotateCcw className="h-4 w-4" /> {tr('أعد القياس من جديد', 'Measure again from the start')}
                        </button>
                      ) : <span />}
                      <div className="flex flex-wrap items-center justify-end gap-3">
                        {!numbersRevealed && !allNumbersTyped && quickView.length > 0 ? (
                          <p className="text-xs font-medium text-amber-700">
                            {tooManyNa
                              ? tr('نص النقاط على الأقل لازم تنقاس', 'At least half of the points must be measured')
                              : !naReasonsOk
                                ? tr('اكتب سبب كل نقطة «ما بينطبق»', 'Write the reason for every «does not apply» point')
                                : tr('اكتب كل الأرقام أولاً', 'Type all the numbers first')}
                          </p>
                        ) : null}
                        {numbersRevealed && !numbersStepDone ? (
                          <p className="text-xs font-medium text-amber-700">
                            {quickOutRows.some(row => isOverride(row.key) && !reasonOk(overrideReasons[row.key]))
                              ? tr('اكتب سبب التجاوز', 'Write the reason for the override')
                              : smart ? tr('جاوب على سؤال كل رقم مختلف', 'Answer the question on every different number') : tr('حدّد لكل رقم مختلف: خطأ أم مقصود', 'For every different number choose: wrong or intended')}
                          </p>
                        ) : null}
                        {!numbersRevealed ? (
                          <button
                            type="button"
                            onClick={() => { touch('reveal'); setNumbersRevealed(true) }}
                            disabled={!allNumbersTyped}
                            className="flex items-center gap-2 rounded-xl bg-[#6f2034] px-5 py-3 text-sm font-bold text-white shadow-lg shadow-rose-950/10 transition hover:bg-[#541827] disabled:cursor-not-allowed disabled:bg-stone-300 disabled:shadow-none"
                          >
                            <Ruler className="h-4 w-4" /> {smart ? tr('قارن مع المتوقع', 'Compare with the expected') : tr('قارن مع مقاس الطلب', 'Compare with the order measurement')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setStep('design')}
                            disabled={!numbersStepDone}
                            className="flex items-center gap-2 rounded-xl bg-[#6f2034] px-5 py-3 text-sm font-bold text-white shadow-lg shadow-rose-950/10 transition hover:bg-[#541827] disabled:cursor-not-allowed disabled:bg-stone-300 disabled:shadow-none"
                          >
                            {copy.next} <NextIcon className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  </motion.div>
                ) : null}

                {step === 'measurements' && !isQuick ? (
                  <motion.div initial={{ opacity: 0, x: isArabic ? 16 : -16 }} animate={{ opacity: 1, x: 0 }}>
                    <div className="mb-5">
                      <h3 className="text-xl font-black text-slate-900">{copy.stepMeasurements}</h3>
                      <p className="mt-1 text-sm leading-6 text-slate-600">{copy.measurementsIntro}</p>
                    </div>

                    {measurementRows.length === 0 ? (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm leading-6 text-amber-800">
                        <AlertTriangle className="mb-2 h-6 w-6" />
                        {copy.noMeasurements}
                      </div>
                    ) : (
                      <div className="grid gap-3 md:grid-cols-2">
                        {measurementRows.map(row => (
                          <div key={row.key} className="rounded-2xl border border-stone-200 bg-white p-4 shadow-[0_8px_30px_rgba(59,23,33,.04)]">
                            <div className="mb-3 flex items-start justify-between gap-3">
                              <div>
                                <p className="font-bold text-slate-800">{isArabic ? row.labelAr : row.labelEn}</p>
                                <p className={`mt-1 text-lg font-black text-[#6f2034] ${row.isNote ? 'text-sm leading-6' : ''}`}>
                                  {row.value} {!row.isNote ? <span className="text-xs font-medium text-stone-400">{copy.inches}</span> : null}
                                </p>
                              </div>
                              <span className="rounded-md bg-stone-100 px-2 py-1 font-mono text-[10px] text-stone-500">{row.key}</span>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  trackerRef.current?.touchField(`m:${row.key}`)
                                  setAnswers(current => ({ ...current, [row.key]: true }))
                                }}
                                className={`flex items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-xs font-bold transition ${
                                  answers[row.key] === true
                                    ? 'border-emerald-600 bg-emerald-600 text-white shadow-sm'
                                    : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:border-emerald-400'
                                }`}
                              >
                                <Check className="h-4 w-4" /> {copy.matches}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  trackerRef.current?.touchField(`m:${row.key}`)
                                  setAnswers(current => ({ ...current, [row.key]: false }))
                                }}
                                className={`flex items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-xs font-bold transition ${
                                  answers[row.key] === false
                                    ? 'border-red-600 bg-red-600 text-white shadow-sm'
                                    : 'border-red-200 bg-red-50 text-red-700 hover:border-red-400'
                                }`}
                              >
                                <X className="h-4 w-4" /> {copy.doesNotMatch}
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
                      {!allMeasurementsAnswered && measurementRows.length > 0 ? (
                        <p className="text-xs font-medium text-amber-700">{copy.answerAll}</p>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => setStep('design')}
                        disabled={!allMeasurementsAnswered}
                        className="flex items-center gap-2 rounded-xl bg-[#6f2034] px-5 py-3 text-sm font-bold text-white shadow-lg shadow-rose-950/10 transition hover:bg-[#541827] disabled:cursor-not-allowed disabled:bg-stone-300 disabled:shadow-none"
                      >
                        {copy.next} <NextIcon className="h-4 w-4" />
                      </button>
                    </div>
                  </motion.div>
                ) : null}

                {step === 'design' ? (
                  <motion.div initial={{ opacity: 0, x: isArabic ? 16 : -16 }} animate={{ opacity: 1, x: 0 }}>
                    <div className="grid gap-4 md:grid-cols-2">
                      {[
                        { label: copy.frontDesign, src: designImages.front },
                        { label: copy.backDesign, src: designImages.back },
                      ].map(image => (
                        <figure key={image.label} className="overflow-hidden rounded-2xl border border-stone-200 bg-white p-3 shadow-sm">
                          <div className="relative aspect-[3/4] overflow-hidden rounded-xl bg-stone-100">
                            <Image src={image.src} alt={image.label} fill unoptimized sizes="(max-width: 768px) 100vw, 50vw" className="object-contain" />
                          </div>
                          <figcaption className="pt-3 text-center text-sm font-bold text-slate-700">{image.label}</figcaption>
                        </figure>
                      ))}
                    </div>

                    {additionalDesignImages.length > 0 ? (
                      <details className="group mt-4 overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-sm">
                        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 font-black text-[#6f2034] transition hover:bg-stone-50">
                          <span className="flex items-center gap-2">
                            <Images className="h-5 w-5" />
                            {copy.additionalDesignImages}
                          </span>
                          <span className="rounded-full bg-[#6f2034]/10 px-2.5 py-1 text-xs">{additionalDesignImages.length}</span>
                        </summary>
                        <div className="grid gap-3 border-t border-stone-100 p-4 sm:grid-cols-2 lg:grid-cols-3">
                          {additionalDesignImages.map((image, index) => (
                            <figure key={index} className="overflow-hidden rounded-xl border border-stone-200 bg-stone-50">
                              <div className="relative aspect-square overflow-hidden bg-stone-100">
                                {isVideoFile(image) ? (
                                  <video src={image} controls preload="metadata" className="h-full w-full object-contain" />
                                ) : (
                                  <Image
                                    src={image}
                                    alt={`${copy.additionalDesignImages} ${index + 1}`}
                                    fill
                                    unoptimized
                                    sizes="(max-width: 640px) 100vw, 33vw"
                                    className="object-contain"
                                  />
                                )}
                              </div>
                              <figcaption className="px-3 py-2 text-center text-xs font-bold text-stone-600">{index + 1}</figcaption>
                            </figure>
                          ))}
                        </div>
                      </details>
                    ) : null}

                    {hasPreviousAlterations ? (
                      <section className="mt-5 overflow-hidden rounded-2xl border border-amber-300 bg-amber-50/50">
                        <header className="flex items-center justify-between gap-3 border-b border-amber-200 bg-white/70 px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className="flex h-9 w-9 flex-none items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                              <Wrench className="h-4 w-4" />
                            </span>
                            <div className="min-w-0">
                              <h3 className="font-black text-slate-900">{copy.alterationsTitle}</h3>
                              <p className="mt-0.5 text-[11px] font-bold text-amber-700">{previousAlterationsLabel}</p>
                            </div>
                          </div>
                          <span className="flex-none rounded-full border border-amber-200 bg-white px-2.5 py-1 text-xs font-bold text-amber-800">
                            {previousAlterations.length}
                          </span>
                        </header>

                        <p className="px-4 pt-3 text-xs leading-6 text-amber-900">{copy.alterationsIntro}</p>

                        <div className="grid gap-3 p-4 sm:grid-cols-2">
                          {previousAlterations.map((alteration, alterationIndex) => {
                            const alterationText = getAlterationText(alteration)
                            const alterationPhotos = Array.from(new Set(
                              (alteration.alteration_photos || [])
                                .map(photo => photo.trim())
                                .filter(Boolean)
                            ))

                            return (
                              <article key={alteration.id} className="flex flex-col rounded-2xl border border-amber-200 bg-white p-4 shadow-sm">
                                <div className="mb-2 flex items-start justify-between gap-2">
                                  <h4 className="text-sm font-black text-slate-900">
                                    {copy.alterationLabel} {alterationIndex + 1}
                                  </h4>
                                  <span className="flex-none rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700">
                                    {alteration.alteration_number}
                                  </span>
                                </div>
                                <p className="flex-1 whitespace-pre-wrap text-sm leading-6 text-slate-700">
                                  {alterationText || copy.alterationTextMissing}
                                </p>

                                {alterationPhotos.length > 0 ? (
                                  <div className="mt-3 border-t border-amber-100 pt-3">
                                    <p className="mb-2 flex items-center gap-1.5 text-[11px] font-extrabold text-slate-600">
                                      <ImageIcon className="h-3.5 w-3.5" />
                                      {copy.alterationPhotos}
                                    </p>
                                    <div className={`grid gap-2 ${alterationPhotos.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
                                      {alterationPhotos.map((photo, photoIndex) => (
                                        // eslint-disable-next-line @next/next/no-img-element -- صور التعديلات قد تكون data URLs
                                        <img
                                          key={photo}
                                          src={photo}
                                          alt={`${copy.alterationPhotos} ${photoIndex + 1}`}
                                          loading="lazy"
                                          decoding="async"
                                          className="aspect-[4/3] w-full rounded-xl border border-amber-100 bg-stone-50 object-contain p-1"
                                        />
                                      ))}
                                    </div>
                                  </div>
                                ) : null}

                                {isQuick ? (
                                  <div className="mt-3 grid grid-cols-2 gap-2 border-t border-amber-100 pt-3">
                                    <button
                                      type="button"
                                      onClick={() => { touch(`alt:${alteration.id}`); setAlterationDone(current => ({ ...current, [alteration.id]: true })) }}
                                      className={`flex items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-sm font-bold transition ${
                                        alterationDone[alteration.id] === true
                                          ? 'border-emerald-600 bg-emerald-600 text-white shadow-sm'
                                          : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:border-emerald-400'
                                      }`}
                                    >
                                      <Check className="h-4 w-4" /> {tr('تم', 'Done')}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => { touch(`alt:${alteration.id}`); setAlterationDone(current => ({ ...current, [alteration.id]: false })) }}
                                      className={`flex items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-sm font-bold transition ${
                                        alterationDone[alteration.id] === false
                                          ? 'border-red-600 bg-red-600 text-white shadow-sm'
                                          : 'border-red-200 bg-red-50 text-red-700 hover:border-red-400'
                                      }`}
                                    >
                                      <X className="h-4 w-4" /> {tr('لم يتم', 'Not done')}
                                    </button>
                                  </div>
                                ) : null}
                              </article>
                            )
                          })}
                        </div>

                        {isQuick ? null : (
                        <div className="border-t border-amber-200 bg-white/70 p-4">
                          <h3 className="text-center text-base font-black leading-7 text-slate-900 sm:text-lg">
                            {copy.alterationsQuestion}
                          </h3>
                          <div className="mt-4 grid gap-3 sm:grid-cols-2">
                            <button
                              type="button"
                              onClick={() => { trackerRef.current?.touchField('alterations'); setPreviousAlterationsApplied(true) }}
                              className={`flex items-center justify-center gap-2 rounded-xl border px-4 py-3.5 font-bold transition ${
                                previousAlterationsApplied === true
                                  ? 'border-emerald-600 bg-emerald-600 text-white'
                                  : 'border-emerald-200 bg-white text-emerald-700 hover:bg-emerald-50'
                              }`}
                            >
                              <CheckCircle2 className="h-5 w-5" /> {copy.alterationsApplied}
                            </button>
                            <button
                              type="button"
                              onClick={() => { trackerRef.current?.touchField('alterations'); setPreviousAlterationsApplied(false) }}
                              className={`flex items-center justify-center gap-2 rounded-xl border px-4 py-3.5 font-bold transition ${
                                previousAlterationsApplied === false
                                  ? 'border-red-600 bg-red-600 text-white'
                                  : 'border-red-200 bg-white text-red-700 hover:bg-red-50'
                              }`}
                            >
                              <XCircle className="h-5 w-5" /> {copy.alterationsNotApplied}
                            </button>
                          </div>
                        </div>
                        )}
                      </section>
                    ) : null}

                    {isQuick ? (
                      <div className="mt-5 rounded-2xl border border-[#ddbf85]/60 bg-[#fffaf0] p-5">
                        <h3 className="flex items-center gap-2 text-lg font-black leading-7 text-slate-900">
                          <Eye className="h-5 w-5 flex-none text-[#6f2034]" />
                          {tr('نظرة على الفستان', 'Look at the dress')}
                        </h3>
                        <div className="mt-4 space-y-3">
                          {quickChecklist.map(item => (
                            <div key={item.key} className="flex flex-col gap-3 rounded-xl border border-stone-200 bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
                              <p className="text-sm font-bold leading-6 text-slate-800">{tr(item.ar, item.en)}</p>
                              <div className="grid flex-none grid-cols-2 gap-2 sm:w-56">
                                <button
                                  type="button"
                                  onClick={() => { touch(`look:${item.key}`); setLookAnswers(current => ({ ...current, [item.key]: true })) }}
                                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-sm font-bold transition ${
                                    lookAnswers[item.key] === true
                                      ? 'border-emerald-600 bg-emerald-600 text-white'
                                      : 'border-emerald-200 bg-white text-emerald-700 hover:bg-emerald-50'
                                  }`}
                                >
                                  <CheckCircle2 className="h-4 w-4" /> {tr('نعم', 'Yes')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => { touch(`look:${item.key}`); setLookAnswers(current => ({ ...current, [item.key]: false })) }}
                                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-sm font-bold transition ${
                                    lookAnswers[item.key] === false
                                      ? 'border-red-600 bg-red-600 text-white'
                                      : 'border-red-200 bg-white text-red-700 hover:bg-red-50'
                                  }`}
                                >
                                  <XCircle className="h-4 w-4" /> {tr('لا', 'No')}
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                    <div className="mt-5 rounded-2xl border border-[#ddbf85]/60 bg-[#fffaf0] p-5">
                      <h3 className="text-center text-lg font-black leading-7 text-slate-900">
                        {copy.designQuestion.replace('{stage}', stageNoun)}
                      </h3>
                      <div className="mt-4 grid gap-3 sm:grid-cols-2">
                        <button
                          type="button"
                          onClick={() => { trackerRef.current?.touchField('design'); setDesignMatches(true) }}
                          className={`flex items-center justify-center gap-2 rounded-xl border px-4 py-3.5 font-bold transition ${
                            designMatches === true
                              ? 'border-emerald-600 bg-emerald-600 text-white'
                              : 'border-emerald-200 bg-white text-emerald-700 hover:bg-emerald-50'
                          }`}
                        >
                          <CheckCircle2 className="h-5 w-5" /> {copy.yes}
                        </button>
                        <button
                          type="button"
                          onClick={() => { trackerRef.current?.touchField('design'); setDesignMatches(false) }}
                          className={`flex items-center justify-center gap-2 rounded-xl border px-4 py-3.5 font-bold transition ${
                            designMatches === false
                              ? 'border-red-600 bg-red-600 text-white'
                              : 'border-red-200 bg-white text-red-700 hover:bg-red-50'
                          }`}
                        >
                          <XCircle className="h-5 w-5" /> {copy.no}
                        </button>
                      </div>
                    </div>
                    )}

                    <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
                      <button type="button" onClick={() => setStep('measurements')} className="flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-bold text-slate-600 transition hover:bg-stone-100">
                        <PreviousIcon className="h-4 w-4" /> {copy.previous}
                      </button>
                      <div className="flex flex-wrap items-center justify-end gap-3">
                        {isQuick && !designStepAnswered ? (
                          <p className="text-xs font-medium text-amber-700">
                            {tr('أجب عن كل البنود قبل المتابعة', 'Answer every item before continuing')}
                          </p>
                        ) : null}
                        {!isQuick && hasPreviousAlterations && !alterationsAnswered ? (
                          <p className="text-xs font-medium text-amber-700">{copy.answerAlterations}</p>
                        ) : null}
                        {/* أي إجابة سلبية تنقل إلى خطوة تسجيل الخطأ بدل الإنهاء مباشرة. */}
                        {needsFailureDetails ? (
                          <button
                            type="button"
                            onClick={() => setStep('discrepancy')}
                            disabled={!designStepAnswered}
                            className="flex items-center gap-2 rounded-xl bg-red-700 px-5 py-3 text-sm font-bold text-white transition hover:bg-red-800 disabled:cursor-not-allowed disabled:bg-stone-300"
                          >
                            {copy.next} <NextIcon className="h-4 w-4" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={submitReview}
                            disabled={!designStepAnswered || needsFailureDetails || isSaving}
                            className="flex items-center gap-2 rounded-xl bg-[#6f2034] px-5 py-3 text-sm font-bold text-white transition hover:bg-[#541827] disabled:cursor-not-allowed disabled:bg-stone-300"
                          >
                            {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardCheck className="h-4 w-4" />}
                            {isSaving ? copy.saving : copy.finish}
                          </button>
                        )}
                      </div>
                    </div>
                  </motion.div>
                ) : null}

                {step === 'discrepancy' ? (
                  <motion.div initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} className="mx-auto max-w-2xl">
                    <div className="rounded-3xl border border-red-200 bg-white p-5 shadow-xl shadow-red-950/5 sm:p-7">
                      <div className="mb-5 flex items-start gap-3">
                        <span className="flex h-11 w-11 flex-none items-center justify-center rounded-2xl bg-red-100 text-red-700">
                          <AlertTriangle className="h-5 w-5" />
                        </span>
                        <div>
                          <h3 className="text-xl font-black text-slate-900">{copy.discrepancyTitle}</h3>
                          <p className="mt-1 text-sm leading-6 text-slate-600">{copy.discrepancyHelp}</p>
                          {/* ما الذي أسقط الاختبار: التصميم، التعديلات غير المطبقة، أو كلاهما. */}
                          <div className="mt-3 flex flex-wrap gap-2">
                            {designMatches === false ? (
                              <span className="rounded-full bg-red-100 px-3 py-1 text-[11px] font-bold text-red-800">
                                {copy.failureDesign}
                              </span>
                            ) : null}
                            {previousAlterationsApplied === false ? (
                              <span className="rounded-full bg-amber-100 px-3 py-1 text-[11px] font-bold text-amber-900">
                                {copy.failureAlterations}
                              </span>
                            ) : null}
                            {isQuick && quickWrongNumber ? (
                              <span className="rounded-full bg-red-100 px-3 py-1 text-[11px] font-bold text-red-800">
                                {tr('رقم خارج المقاس', 'A number is off the measurement')}
                              </span>
                            ) : null}
                            {isQuick && quickIntendedNumber ? (
                              <span className="rounded-full bg-amber-100 px-3 py-1 text-[11px] font-bold text-amber-900">
                                {tr('رقم مختلف مقصود: اذكر السبب', 'Intended difference: say why')}
                              </span>
                            ) : null}
                            {isQuick && quickAlterationNotDone ? (
                              <span className="rounded-full bg-amber-100 px-3 py-1 text-[11px] font-bold text-amber-900">
                                {tr('تعديل لم يتم', 'An alteration was not done')}
                              </span>
                            ) : null}
                            {isQuick && quickLookFailed ? (
                              <span className="rounded-full bg-red-100 px-3 py-1 text-[11px] font-bold text-red-800">
                                {tr('بند نظرة غير مطابق', 'A look item does not match')}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      <textarea
                        value={discrepancyText}
                        onChange={event => { trackerRef.current?.touchField('discrepancy'); setDiscrepancyText(event.target.value) }}
                        rows={4}
                        placeholder={copy.discrepancyPlaceholder}
                        className="w-full resize-y rounded-2xl border border-stone-300 bg-stone-50 px-4 py-3 text-sm leading-6 text-slate-800 outline-none transition focus:border-[#8c3048] focus:bg-white focus:ring-4 focus:ring-rose-100"
                      />

                      <div className="mt-5 rounded-2xl border border-teal-200 bg-teal-50/70 p-4">
                        <div className="mb-3 flex items-center gap-2 text-sm font-black text-teal-900">
                          <Mic className="h-4 w-4" /> {copy.voiceNote}
                        </div>
                        <DesignSummaryRecorder
                          language={language}
                          mode={voiceNotes.length > 0 ? 'replace' : 'add'}
                          disabled={isTranscribing || isSaving}
                          onRecordingComplete={handleRecordingComplete}
                        />

                        {voiceNotes[0] ? (
                          <div className="mt-4 space-y-3 rounded-xl border border-teal-200 bg-white p-3">
                            <audio controls src={voiceNotes[0].data} className="h-10 w-full" aria-label={copy.voiceNote} />
                            {isTranscribing ? (
                              <p className="flex items-center gap-2 text-xs font-semibold text-teal-700">
                                <Loader2 className="h-4 w-4 animate-spin" /> {copy.transcribing}
                              </p>
                            ) : voiceNotes[0].transcription ? (
                              <div>
                                <p className="mb-1 text-xs font-bold text-teal-700">{copy.transcription}</p>
                                <p className="text-sm leading-6 text-slate-700">{voiceNotes[0].transcription}</p>
                              </div>
                            ) : null}
                            {transcriptionError && !isTranscribing ? (
                              <div className="space-y-2">
                                <p className="text-xs leading-5 text-red-700">{transcriptionError}</p>
                                <button type="button" onClick={() => void transcribeNote(voiceNotes[0])} className="flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-50">
                                  <RefreshCw className="h-3.5 w-3.5" /> {copy.retryTranscription}
                                </button>
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      <div className="mt-6 flex items-center justify-between gap-3">
                        <button type="button" onClick={() => setStep('design')} className="flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-bold text-slate-600 transition hover:bg-stone-100">
                          <PreviousIcon className="h-4 w-4" /> {copy.previous}
                        </button>
                        <button
                          type="button"
                          onClick={submitReview}
                          disabled={!hasDiscrepancyDetails || isTranscribing || isSaving}
                          className="flex items-center gap-2 rounded-xl bg-red-700 px-5 py-3 text-sm font-bold text-white transition hover:bg-red-800 disabled:cursor-not-allowed disabled:bg-stone-300"
                        >
                          {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardCheck className="h-4 w-4" />}
                          {isSaving ? copy.saving : copy.finish}
                        </button>
                      </div>
                    </div>
                  </motion.div>
                ) : null}
              </div>
            ) : null}

            {screen === 'summary' && summaryReview ? (
              <div className="px-4 py-6 sm:px-7 sm:py-8">
                <div className={`mb-6 rounded-3xl border p-5 ${summaryReview.status === 'passed' ? 'border-emerald-200 bg-emerald-50' : 'border-red-200 bg-red-50'}`}>
                  <div className="flex items-start gap-3">
                    {summaryReview.status === 'passed'
                      ? <CheckCircle2 className="h-9 w-9 flex-none text-emerald-700" />
                      : <XCircle className="h-9 w-9 flex-none text-red-700" />}
                    <div>
                      <h3 className={`text-xl font-black ${summaryReview.status === 'passed' ? 'text-emerald-900' : 'text-red-900'}`}>
                        {summaryReview.status === 'passed' ? copy.passed : copy.failed}
                      </h3>
                      <p className={`mt-1 text-sm leading-6 ${summaryReview.status === 'passed' ? 'text-emerald-800' : 'text-red-800'}`}>
                        {summaryReview.trial
                          ? (summaryReview.status === 'passed'
                            ? tr('لو كان حقيقي: كان نجح وانقفلت المرحلة. بس هيك تجربة وما انحفظ شي.', 'If real: it would pass and lock the stage. This was a trial; nothing was saved.')
                            : tr('لو كان حقيقي: كان رجع الفستان للخياط وانفتحت حالة. بس هيك تجربة وما انحفظ شي.', 'If real: the dress would go back to the tailor and a case would open. This was a trial; nothing was saved.'))
                          : summaryReview.independent
                          ? (summaryReview.status === 'passed'
                            ? tr('الفحص الثاني مطابق. حالة الطلب ما تغيّرت.', 'The second check matches. The order status did not change.')
                            : tr(
                              'الفحص الثاني وجد خطأ بمرحلة كانت ناجحة. الخطأ محفوظ ويظهر للإدارة: بلّغ الخياط ليصلّحه، ثم أعد الفحص.',
                              'The second check found a fault in a stage that had passed. It is saved and shown to management: tell the tailor to fix it, then check again.'
                            ))
                          : summaryReview.test_version >= 2
                          ? (summaryReview.status === 'passed'
                            ? tr('الأرقام والبنود مطابقة. تم تحديث مرحلة الجاهزية.', 'The numbers and items match. The readiness stage was updated.')
                            : tr('يوجد رقم أو بند غير مطابق. الفستان يرجع للخياط، ثم يُعاد الاختبار بعد التصحيح.', 'A number or item does not match. The dress goes back to the tailor, then the test is repeated after the fix.'))
                          : summaryReview.status === 'passed' ? copy.passedHelp : copy.failedHelp}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid gap-5 lg:grid-cols-[1.15fr_.85fr]">
                  <section className="rounded-2xl border border-stone-200 bg-white p-5">
                    <div className="mb-4 flex items-center justify-between gap-3">
                      <h4 className="font-black text-slate-900">{copy.measurementResults}</h4>
                      <span className="rounded-full bg-stone-100 px-3 py-1 text-xs font-bold text-stone-600">{copy.attempt} {summaryReview.attempt_number}</span>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {summaryReview.measured_values?.length ? summaryReview.measured_values.map(value => {
                        const labels = summaryReview.measurement_checks.find(check => check.key === value.key)
                        const accepted = value.within || value.intended || value.override === true
                        const labelAr = labels?.label_ar || value.label_ar || value.key
                        const labelEn = labels?.label_en || value.label_en || labelAr
                        if (value.not_applicable) {
                          return (
                            <div key={value.key} className="rounded-xl border border-dashed border-stone-300 bg-stone-50 px-3 py-2.5">
                              <p className="truncate text-sm font-bold text-slate-700">{tr(labelAr, labelEn)} · {tr('ما بينطبق', 'Does not apply')}</p>
                              {value.reason ? <p className="text-xs leading-5 text-slate-500">{value.reason}</p> : null}
                            </div>
                          )
                        }
                        return (
                          <div key={value.key} className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 ${value.within ? 'border-emerald-100 bg-emerald-50/60' : value.override ? 'border-sky-200 bg-sky-50/70' : value.intended ? 'border-amber-200 bg-amber-50/70' : 'border-red-100 bg-red-50/70'}`}>
                            <div className="min-w-0">
                              <p className="truncate text-sm font-bold text-slate-800">
                                {tr(labelAr, labelEn)}
                              </p>
                              <p className="text-xs leading-5 text-slate-500">
                                {value.kind ? tr('المتوقع', 'Expected') : tr('مقاس الطلب', 'Order measurement')} {value.expected ?? labels?.expected_value ?? '—'} · {tr('المقاس الفعلي', 'Measured')} <b className="text-slate-800">{value.measured}</b>
                                {value.intended ? ` · ${tr('مقصود', 'Intended')}` : ''}
                                {value.override ? ` · ${tr('تجاوز', 'Override')}` : ''}
                              </p>
                              {value.override && value.reason ? <p className="text-xs leading-5 text-sky-800">{value.reason}</p> : null}
                            </div>
                            {accepted ? <Check className={`h-5 w-5 flex-none ${value.override ? 'text-sky-700' : 'text-emerald-700'}`} /> : <X className="h-5 w-5 flex-none text-red-700" />}
                          </div>
                        )
                      }) : summaryReview.measurement_checks.map(check => (
                        <div key={check.key} className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 ${check.matched ? 'border-emerald-100 bg-emerald-50/60' : 'border-red-100 bg-red-50/70'}`}>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-bold text-slate-800">{isArabic ? check.label_ar : check.label_en}</p>
                            <p className="truncate text-xs text-slate-500">{check.expected_value}</p>
                          </div>
                          {check.matched ? <Check className="h-5 w-5 flex-none text-emerald-700" /> : <X className="h-5 w-5 flex-none text-red-700" />}
                        </div>
                      ))}
                    </div>
                  </section>

                  <section className="space-y-4 rounded-2xl border border-stone-200 bg-white p-5">
                    {summaryReview.checklist_results?.length ? (
                      <div>
                        <p className="text-xs font-bold text-stone-500">{tr('نظرة على الفستان', 'Look at the dress')}</p>
                        <ul className="mt-2 space-y-1.5">
                          {summaryReview.checklist_results.map(item => (
                            <li key={item.key} className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs font-bold leading-5 ${item.ok ? 'border-emerald-100 bg-emerald-50/60 text-emerald-900' : 'border-red-100 bg-red-50/70 text-red-900'}`}>
                              {item.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 flex-none" /> : <XCircle className="mt-0.5 h-4 w-4 flex-none" />}
                              <span>{tr(item.label_ar || item.key, item.label_en || item.key)}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                    <div>
                      <p className="text-xs font-bold text-stone-500">{copy.designResult}</p>
                      <p className={`mt-1 flex items-center gap-2 font-black ${summaryReview.design_matches ? 'text-emerald-700' : 'text-red-700'}`}>
                        {summaryReview.design_matches ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5" />}
                        {summaryReview.design_matches ? copy.yes : copy.no}
                      </p>
                    </div>
                    )}
                    {summaryReview.reviewed_alterations.length > 0 ? (
                      <div>
                        <p className="text-xs font-bold text-stone-500">{copy.alterationsResult}</p>
                        <p className={`mt-1 flex items-center gap-2 font-black ${summaryReview.previous_alterations_applied ? 'text-emerald-700' : 'text-red-700'}`}>
                          {summaryReview.previous_alterations_applied ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5" />}
                          {summaryReview.previous_alterations_applied ? copy.alterationsApplied : copy.alterationsNotApplied}
                        </p>
                        <ul className="mt-2 space-y-1.5">
                          {summaryReview.reviewed_alterations.map(reviewedAlteration => (
                            <li key={reviewedAlteration.id} className="rounded-xl border border-amber-100 bg-amber-50/70 px-3 py-2">
                              <p className="flex items-center justify-between gap-2 text-[10px] font-bold text-amber-700">
                                <span>{reviewedAlteration.alteration_number}</span>
                                {typeof reviewedAlteration.done === 'boolean' ? (
                                  <span className={`flex items-center gap-1 ${reviewedAlteration.done ? 'text-emerald-700' : 'text-red-700'}`}>
                                    {reviewedAlteration.done ? <Check className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
                                    {reviewedAlteration.done ? tr('تم', 'Done') : tr('لم يتم', 'Not done')}
                                  </span>
                                ) : null}
                              </p>
                              <p className="whitespace-pre-wrap text-xs leading-5 text-slate-700">
                                {reviewedAlteration.text || copy.alterationTextMissing}
                              </p>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    <div>
                      <p className="text-xs font-bold text-stone-500">{copy.discrepancy}</p>
                      <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-slate-700">{summaryReview.discrepancy_text || copy.noDiscrepancy}</p>
                    </div>
                    {summaryReview.voice_notes.map(note => (
                      <div key={note.id} className="rounded-xl border border-teal-100 bg-teal-50 p-3">
                        <audio controls src={note.data} className="h-9 w-full" aria-label={copy.voiceNote} />
                        {note.transcription ? <p className="mt-2 text-xs leading-5 text-teal-900">{note.transcription}</p> : null}
                      </div>
                    ))}
                    <div>
                      <p className="text-xs font-bold text-stone-500">{copy.reviewedAt}</p>
                      <p className="mt-1 text-sm font-semibold text-slate-700">
                        {new Date(summaryReview.created_at).toLocaleString(isArabic ? 'ar-SA-u-nu-latn' : 'en-GB')}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs font-bold text-stone-500">{copy.reviewedBy}</p>
                      <p className="mt-1 text-sm font-semibold text-slate-700">
                        {summaryReview.reviewer?.full_name
                          || (summaryReview.reviewed_by === currentUser?.id ? currentUser.full_name : summaryReview.reviewed_by)}
                      </p>
                    </div>
                  </section>
                </div>

                <div className="mt-6 flex justify-end gap-3">
                  {trialMode && canTest ? (
                    <button type="button" onClick={() => startTestWithRows(measurementRows)} className="flex items-center gap-2 rounded-xl bg-violet-700 px-5 py-3 text-sm font-bold text-white transition hover:bg-violet-800">
                      <RotateCcw className="h-4 w-4" /> {summaryReview.trial ? tr('جرّب مرة تانية', 'Try again') : tr('جرّب الاختبار (تجريبي)', 'Try the test (trial)')}
                    </button>
                  ) : canTest && (summaryReview.status === 'failed' || hasAlterationNewerThanReview) ? (
                    <button type="button" onClick={resetTest} className="flex items-center gap-2 rounded-xl bg-red-700 px-5 py-3 text-sm font-bold text-white transition hover:bg-red-800">
                      <RotateCcw className="h-4 w-4" /> {copy.retest}
                    </button>
                  ) : null}
                  <button type="button" onClick={onClose} className="rounded-xl border border-stone-300 bg-white px-5 py-3 text-sm font-bold text-slate-700 transition hover:bg-stone-50">
                    {copy.close}
                  </button>
                </div>
              </div>
            ) : null}

            {screen === 'success' && latestReview ? (
              <div className="flex min-h-[500px] flex-col items-center justify-center px-5 py-10 text-center">
                <motion.div initial={{ scale: 0.7 }} animate={{ scale: 1 }} className="flex h-24 w-24 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 ring-8 ring-emerald-50">
                  <CheckCircle2 className="h-12 w-12" />
                </motion.div>
                <h3 className="mt-7 text-3xl font-black text-slate-900">{copy.passed}</h3>
                <p className="mt-3 max-w-xl text-sm leading-7 text-slate-600">
                  {latestReview.test_version >= 2
                    ? tr('الأرقام والبنود مطابقة. تم تحديث مرحلة الجاهزية.', 'The numbers and items match. The readiness stage was updated.')
                    : copy.passedHelp}
                </p>

                <div className="mt-8 w-full max-w-xl rounded-3xl border border-[#ddbf85]/70 bg-[#fffaf0] p-6">
                  <MessageCircle className="mx-auto h-8 w-8 text-[#6f2034]" />
                  <h4 className="mt-3 text-lg font-black text-slate-900">
                    {stage === 'final_dress' || stage === 'post_delivery' ? copy.readyWhatsappTitle : copy.whatsappTitle}
                  </h4>
                  <p className="mt-1 text-sm text-slate-600">
                    {stage === 'final_dress' || stage === 'post_delivery' ? copy.readyWhatsappHelp : copy.whatsappHelp}
                  </p>
                  {isProofStage ? (
                    <div className="mt-5 rounded-2xl border border-stone-200 bg-white p-4 text-start">
                      <p className="flex items-center gap-2 text-sm font-black text-slate-900">
                        <CalendarClock className="h-4 w-4 text-[#6f2034]" /> {copy.appointmentTitle}
                      </p>
                      <div className="mt-3 grid gap-3 sm:grid-cols-2">
                        <label className="block">
                          <span className="text-xs font-bold text-stone-500">{copy.appointmentDate}</span>
                          <input
                            type="date"
                            value={appointmentDate}
                            onChange={event => setAppointmentDate(event.target.value)}
                            className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm font-semibold text-slate-800 focus:border-[#6f2034] focus:outline-none focus:ring-2 focus:ring-[#6f2034]/20"
                          />
                        </label>
                        <label className="block">
                          <span className="text-xs font-bold text-stone-500">{copy.appointmentTime}</span>
                          <input
                            type="time"
                            value={appointmentTime}
                            onChange={event => setAppointmentTime(event.target.value)}
                            className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm font-semibold text-slate-800 focus:border-[#6f2034] focus:outline-none focus:ring-2 focus:ring-[#6f2034]/20"
                          />
                        </label>
                      </div>
                      {!appointmentDate || !appointmentTime
                        ? <p className="mt-2 text-xs font-medium text-amber-700">{copy.appointmentRequired}</p>
                        : null}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void openWhatsAppReminder()}
                    disabled={
                      !order.client_phone
                      || isSendingWhatsApp
                      || (isWhatsAppSent && stage !== 'post_delivery')
                      || (isProofStage && (!appointmentDate || !appointmentTime))
                    }
                    className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-[#187b54] px-5 py-3.5 font-bold text-white transition hover:bg-[#126342] disabled:cursor-not-allowed disabled:bg-stone-300"
                  >
                    {isSendingWhatsApp
                      ? <Loader2 className="h-5 w-5 animate-spin" />
                      : isWhatsAppSent && stage !== 'post_delivery'
                        ? <CheckCircle2 className="h-5 w-5" />
                        : <MessageCircle className="h-5 w-5" />}
                    {isWhatsAppSent && stage !== 'post_delivery'
                      ? copy.whatsappAlreadySent
                      : stage === 'final_dress' || stage === 'post_delivery'
                        ? copy.sendReadyWhatsApp
                        : copy.sendWhatsApp}
                  </button>
                  {isProofStage ? (
                    <button
                      type="button"
                      onClick={() => void openWhatsAppReminder(true)}
                      disabled={!order.client_phone}
                      className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-[#187b54] bg-white px-5 py-3 font-bold text-[#187b54] transition hover:bg-emerald-50 disabled:cursor-not-allowed disabled:border-stone-300 disabled:text-stone-400"
                    >
                      <MessageCircle className="h-5 w-5" />
                      {copy.sendWhatsAppWithoutAppointment}
                    </button>
                  ) : null}
                  {!order.client_phone ? <p className="mt-2 text-xs font-medium text-red-700">{copy.noPhone}</p> : null}
                </div>

                <button type="button" onClick={onClose} className="mt-5 rounded-xl px-5 py-3 text-sm font-bold text-slate-600 transition hover:bg-stone-100">
                  {copy.reviewAnotherTime}
                </button>
              </div>
            ) : null}
          </div>
        </motion.section>
      </motion.div>
    </AnimatePresence>
  )
}
