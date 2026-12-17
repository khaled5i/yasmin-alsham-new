'use client'

// توليد صورة الفستان بالذكاء الاصطناعي من بيانات الطلب (تحت قسم «صور التصميم»).
// يُرسل تلقائيًا رسما الأمام والخلف وملخص التصميم، وتختار الموظفة صورة القماش والصور المرجعية
// من صور التصميم، ويمكنها إضافة ملاحظات مكتوبة أو مسجّلة بالصوت.
// طريقتان: مدفوع عبر /api/generate-dress-image، أو عبر جسر كمبيوتر المالك (/api/dress-image-jobs و scripts/ai-bridge)
// لمن يملك «إضافة طلب جديد» حين يكون الكمبيوتر متصلًا.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import toast from 'react-hot-toast'
import { AlertTriangle, Check, CheckCircle2, ChevronLeft, ChevronRight, Clock, CreditCard, Download, Laptop, Layers, Loader2, PenLine, Sparkles, Trash2, Tv, Wand2, X, Zap } from 'lucide-react'
import UnifiedNotesInput from './UnifiedNotesInput'
import type { DesignSummaryNote } from './InteractiveImageAnnotation'
import { getAuthHeader } from '@/lib/client-auth'
import { prepareDesignImages, prepareImageData, type DesignImageSource } from '@/lib/design-summary-images'
import { getSupabaseImageUrl, isVideoFile } from '@/lib/utils/media'
import { supabase } from '@/lib/supabase'
import { orderService } from '@/lib/services/order-service'
import { useTranslation } from '@/hooks/useTranslation'
import { createFinalDesignFromImages, finalDesignHasEdits, removeOrderDressImage, removesFinalDesign, type FinalDesignComment } from '@/lib/final-design'
import { dressImageMeta } from '@/lib/dress-image-meta'
import { designSummaryIsClear } from '@/lib/design-summary-words'

const MAX_REFERENCES = 4
// صورة القماش تحتاج تفاصيل النقشة (الكاتب يصفها منها والرسّام ينسخها)؛ المراجع للشكل العام فقط.
// 1536 هي أعلى دقة يقرؤها الكاتب فعلًا؛ إن كبر الطلب عن حد Vercel (4.5MB) تُعاد بـ 1280.
const FABRIC_LONG_SIDE = 1536
const FABRIC_FALLBACK_SIDE = 1280
const REFERENCE_LONG_SIDE = 1024
// الجسر: كمبيوتر المالك يولّد باشتراكاته (Opus يكتب الوصف وChatGPT يرسم). النافذة تسأل عن المهمة كل 3 ثوانٍ.
const BRIDGE_POLL_MS = 3000
const BRIDGE_TIMEOUT_MS = 12 * 60_000
const BRIDGE_OFFLINE_GRACE_MS = 75_000
// «توليد سريع»: كل صور التصميم بلا تصنيف (أوبوس يحدد القماش والمراجع). الحجم يبقي الطلب تحت حد Vercel.
const QUICK_MAX_PHOTOS = 8
// صورة القماش تكون بين هذه الصور، فتُرسل بأعلى دقة يسمح بها حجم الطلب: [الضلع الأطول، جودة JPEG] من الأكبر إلى الأصغر.
// صورة أو صورتان (الحالة الغالبة) تبدآن من 1536، والأكثر من 1280.
const QUICK_SIZES: [number, number][] = [[1536, 0.82], [1280, 0.8], [1024, 0.78], [768, 0.7]]
const MAX_BODY_CHARS = 4_200_000
// الخادم يرفض أي صورة مضمّنة أكبر من 1.5 مليون حرف.
const MAX_INLINE_IMAGE_CHARS = 1_450_000
// «توليد تلقائي»: بعد رفع صور تصميم جديدة ننتظر قليلًا (قد تُرفع صور أخرى) ثم نبدأ توليدًا سريعًا عبر الكمبيوتر.
const AUTO_KEY = 'yasmin:dress-auto-generate'
const AUTO_DELAY_MS = 10_000
/** صفحة إضافة طلب: بعد آخر تعديل على خانة القماش، والمعلومات الأساسية بدأت (الموظفة انتقلت لها، فالتصميم جاهز). */
const STAGED_DELAY_MS = 5_000

// «تعديل بالذكاء الاصطناعي»: الصورة المولّدة تُرسل بدقتها الأصلية تقريبًا حتى لا تضيع تفاصيل القماش.
const EDIT_LONG_SIDE = 1536
const MAX_EDIT_HELPERS = 3
const MAX_EDIT_IMAGE_CHARS = MAX_INLINE_IMAGE_CHARS

type Engine = 'bridge' | 'api'
/** design: من النافذة؛ quick: «توليد سريع»؛ edit: «تعديل بالذكاء الاصطناعي» على صورة مولّدة. */
type RunKind = 'design' | 'quick' | 'edit'
type EditScope = 'both' | 'front' | 'back'
interface BridgeInfo { online: boolean; allowed: boolean; promptEngines: string[]; imageEngine: string | null; drawEngines: string[] }
interface BridgeProgress { status: string; stage: string | null; ahead: number; promptEngine: string | null }
interface GeneratedImage { engine: string; url: string; label?: string }
/** نافذة اختيار الأمام والخلف: الصور المرشحة، والمختار لكل عرض. */
interface PickerState { candidates: GeneratedImage[]; front: string; back: string }

const ENGINE_NAMES: Record<string, string> = { codex: 'Codex', grok: 'Grok', gemini: 'Gemini', google: 'Google', openai: 'OpenAI', api: 'API' }
const engineName = (engine: string) => ENGINE_NAMES[engine] ?? engine

async function fetchBridgeInfo(): Promise<BridgeInfo | null> {
  try {
    const response = await fetch('/api/dress-image-jobs/', { headers: await getAuthHeader(), cache: 'no-store' })
    const data = await response.json().catch(() => null)
    if (!response.ok || !data) return null
    const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])
    return {
      online: data.online === true,
      allowed: data.allowed === true,
      promptEngines: list(data.promptEngines),
      imageEngine: typeof data.imageEngine === 'string' ? data.imageEngine : null,
      drawEngines: list(data.drawEngines),
    }
  } catch {
    return null
  }
}

/** نصف الصورة العرضية: اليسار = الخلف، واليمين = الأمام (نفس قصّ splitDressImage). */
function HalfPreview({ url, side, alt }: { url: string; side: 'front' | 'back'; alt: string }) {
  return (
    <div className="relative aspect-[3/4] w-full overflow-hidden bg-slate-100" dir="ltr">
      {/* eslint-disable-next-line @next/next/no-img-element -- generated images are Storage URLs */}
      <img
        src={getSupabaseImageUrl(url, { width: 1000, quality: 80, resize: 'contain' })}
        alt={alt}
        className="absolute top-0 h-full"
        style={{ width: '200%', maxWidth: 'none', left: side === 'back' ? '0' : '-100%' }}
      />
    </div>
  )
}

/** فشل عبر الجسر: نعرض خيار التوليد المدفوع بدل إعادة المحاولة العمياء. */
class BridgeError extends Error {}

/** حالة مهمة توليد على الكمبيوتر لطلب جديد لم يُحفظ (onBridgeJob). */
export type BridgeJobState = 'started' | 'delivered' | 'failed'

/**
 * بعد حفظ طلب جديد: يربط به مهام الصورة التي لم تصل صورتها إلى بيانات الحفظ، فيضيف الجسر الصورة
 * والتصميم النهائي إلى الطلب حين تنتهي بدل أن تضيع. keepalive: يكمل الطلب حتى لو انتقلت الصفحة.
 */
export async function linkDressJobsToOrder(jobIds: string[], orderId: string) {
  if (!jobIds.length) return
  const headers = { 'Content-Type': 'application/json', ...await getAuthHeader() }
  await Promise.all(jobIds.map(jobId => fetch(`/api/dress-image-jobs/${jobId}/`, {
    method: 'PATCH', headers, body: JSON.stringify({ orderId }), keepalive: true,
  }).catch(() => null)))
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** «اعرض عالشاشة»: يبعت الصورة لتلفزيون المحل (تطبيق displayscreen) أو يخفيها. */
async function sendToDisplayScreen(action: 'show' | 'hide', url?: string) {
  const response = await fetch('/api/display-screen/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...await getAuthHeader() },
    body: JSON.stringify({ action, url }),
  })
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw new Error(typeof data.error === 'string' ? data.error : 'تعذّر الإرسال إلى الشاشة')
  }
}

/** خانة القماش للمقارنة: فراغات زائدة لا تُعدّ تغييرًا. */
const fabricKey = (value?: string | null) => (value || '').trim().replace(/\s+/g, ' ')

type VoiceNote = { id: string; data: string; timestamp: number; duration?: number; transcription?: string; translatedText?: string; translationLanguage?: string }

export interface DressImageGeneratorProps {
  /** صور التصميم المرفوعة (روابط Storage أو data URLs؛ الفيديو يُستبعد). */
  photos: string[]
  /** الصورة المركّبة لرسم الأمام والخلف. */
  getDesignImages: () => Promise<DesignImageSource[]> | DesignImageSource[]
  summaryNotes: DesignSummaryNote[]
  fabric?: string | null
  disabled?: boolean
  className?: string
  /** طلب محفوظ: الصور تُقرأ من الطلب وتُحفظ فيه فور توليدها أو حذفها. */
  orderId?: string
  /** طلب جديد لم يُحفظ بعد: الأب يحتفظ بالروابط ويحفظها مع الطلب. */
  images?: string[]
  onImagesChange?: (images: string[]) => void
  /** تُقصّ كل صورة مولّدة إلى أمام/خلف وتُسلَّم هنا لتصبح «التصميم النهائي». */
  onFinalDesign?: (comments: FinalDesignComment[]) => void | Promise<void>
  finalDesignComments: FinalDesignComment[]
  onFinalDesignAfterRemoval: (comments: FinalDesignComment[]) => void
  /**
   * يزيد كلما رفعت المستخدمة صور تصميم جديدة (لا عند تحميل طلب أو استرجاع مسودة).
   * مع أي خط أو ملخص جديد (designChangedAt) يدل على عمل في هذه الجلسة: حين تكتمل شروط التوليد يبدأ توليد سريع.
   */
  autoGenerateSignal?: number
  /**
   * هل في التصميم رسمة فعلًا (خط مرسوم على الأمام أو الخلف، أو صورة تصميم مرفوعة)؟ شرط للتوليد مع ملخص
   * التصميم وصور التصميم. غير محدد: يُكتفى بفحص الرسمة عند التوليد.
   */
  hasDrawing?: boolean
  /**
   * طلب جديد لم يُحفظ: مهمة توليد على الكمبيوتر بدأت، أو وصلت صورها إلى النموذج، أو فشلت.
   * الصفحة تربط بالطلب بعد حفظه المهام التي لم تصل صورها (linkDressJobsToOrder).
   */
  onBridgeJob?: (jobId: string, state: BridgeJobState) => void
  /**
   * آخر تعديل على الرسمة أو الملخص (latestDesignEdit). إن كان بعد لحظة قراءة التصميم للصورة المعتمدة
   * يظهر تنبيه «تغيّر التصميم بعد توليد الصورة» حتى لا تُخاط أو تُطبع صورة قديمة.
   */
  designChangedAt?: number
  /**
   * صفحة إضافة طلب (قرار المالك 2026-12-13): المعلومات الأساسية صارت آخر قسم، فالتوليد التلقائي يبدأ حين تبدأ الموظفة
   * بتعبئتها (true) والتصميم مكتمل وخانة القماش مكتوبة، بعد ٥ ثوانٍ من آخر تعديل على القماش؛ وإن لم يبدأ فمع الحفظ.
   * غير محدد: السلوك القديم (١٠ ثوانٍ بعد آخر تعديل على التصميم).
   */
  basicInfoStarted?: boolean
  /**
   * بصمة الرسمة والملخص (عدد الخطوط والتعليقات ونصوص الملخص وآخر تعديل). إن تغيّرت بعد التوليد، أو تغيّر القماش
   * أو الصور، يُعاد التوليد مرة عند حفظ الطلب الجديد. الحذف يغيّر البصمة أيضًا (designChangedAt لا يتغيّر بالمسح).
   */
  designKey?: string
}

/** النص المحسّن هو الأساس، والتفريغ الأصلي مرجع لكشف أخطاء التنقيح. الملخص الممسوح عمدًا لا يُرسل. */
function summaryTexts(notes: DesignSummaryNote[]) {
  const summary: string[] = []
  const source: string[] = []
  for (const note of notes) {
    if (note.transcription === '') continue
    const text = (note.transcription || note.sourceTranscription || '').trim()
    if (!text) continue
    summary.push(text)
    const raw = note.sourceTranscription?.trim()
    if (raw && raw !== text) source.push(raw)
  }
  return { summary: summary.join('\n'), sourceSummary: source.join('\n') }
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : []

async function readOrderImages(orderId: string): Promise<string[]> {
  const { data, error } = await supabase.from('orders').select('ai_generated_images').eq('id', orderId).maybeSingle()
  if (error) throw error
  return stringList(data?.ai_generated_images)
}

export default function DressImageGenerator({
  photos, getDesignImages, summaryNotes, fabric, disabled = false, className = '',
  orderId, images: controlledImages, onImagesChange, onFinalDesign, finalDesignComments, onFinalDesignAfterRemoval,
  autoGenerateSignal = 0, designChangedAt = 0, hasDrawing, onBridgeJob, basicInfoStarted, designKey = '',
}: DressImageGeneratorProps) {
  const { isArabic } = useTranslation()
  const tr = (ar: string, en: string) => (isArabic ? ar : en)

  const [orderImages, setOrderImages] = useState<string[]>([])
  const generated = useMemo(() => (orderId ? orderImages : (controlledImages ?? [])), [orderId, orderImages, controlledImages])

  const [isOpen, setIsOpen] = useState(false)
  const [fabricChoice, setFabricChoice] = useState<string | null>(null)
  const [references, setReferences] = useState<string[]>([])
  const [notes, setNotes] = useState('')
  const [voiceNotes, setVoiceNotes] = useState<VoiceNote[]>([])
  const [voiceBusy, setVoiceBusy] = useState(false)
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [lightbox, setLightbox] = useState<number | null>(null)
  /** الصورة المعروضة الآن على شاشة المحل (من هذا الجهاز)، وهل الإرسال جارٍ. */
  const [onScreenUrl, setOnScreenUrl] = useState<string | null>(null)
  const [screenBusy, setScreenBusy] = useState(false)
  const busyRef = useRef(false)
  const orderIdRef = useRef(orderId)
  orderIdRef.current = orderId
  const onImagesChangeRef = useRef(onImagesChange)
  onImagesChangeRef.current = onImagesChange
  const controlledRef = useRef(generated)
  controlledRef.current = generated
  const onFinalDesignRef = useRef(onFinalDesign)
  onFinalDesignRef.current = onFinalDesign
  const onBridgeJobRef = useRef(onBridgeJob)
  onBridgeJobRef.current = onBridgeJob
  /** مهمة الكمبيوتر الجارية لطلب جديد (لإبلاغ الصفحة بوصول صورها أو فشلها). */
  const reportedJobRef = useRef<string | null>(null)
  /**
   * ما قرأه آخر توليد من خانة القماش وصور التصميم. إن تغيّرت خانة القماش أو أُضيفت صورة بعده ثم حُفظ الطلب الجديد
   * يُعاد التوليد مرة واحدة تلقائيًا (قرار المالك 2026-12-12: التوليد المبكر رسم 2193 بلا لون القماش و2197 بلا المرجع).
   */
  const captureRef = useRef<{ fabric: string; photos: string[]; design: string } | null>(null)
  const designKeyRef = useRef(designKey)
  designKeyRef.current = designKey
  /** وضع صفحة إضافة طلب: التوليد مع بداية المعلومات الأساسية، وإعادته عند الحفظ إن تغيّر شي بعده. */
  const staged = basicInfoStarted !== undefined
  const stagedFabric = staged ? fabricKey(fabric) : ''
  const regenFiredRef = useRef(false)
  /** مهمة انحطت بالدور والكمبيوتر طافي (التوليد التلقائي أو الإعادة عند الحفظ): الجسر يرسمها أول ما يشتغل. */
  const queuedJobRef = useRef<string | null>(null)
  const [queuedNote, setQueuedNote] = useState(false)
  /** مهمة ألغتها إعادة التوليد عند الحفظ لأن مدخلاتها قديمة: إلغاؤها لا يُعرض خطأً. */
  const supersededRef = useRef<string | null>(null)
  const hasEditsRef = useRef(false)
  hasEditsRef.current = finalDesignHasEdits(finalDesignComments)
  const [isDeleting, setIsDeleting] = useState(false)
  const [applyingUrl, setApplyingUrl] = useState<string | null>(null)
  const [bridge, setBridge] = useState<BridgeInfo | null>(null)
  const [engine, setEngine] = useState<Engine>('api')
  const [runningEngine, setRunningEngine] = useState<Engine>('api')
  const [progress, setProgress] = useState<BridgeProgress | null>(null)
  const [fallbackOffer, setFallbackOffer] = useState(false)
  const [picker, setPicker] = useState<PickerState | null>(null)
  /** المحرّك الذي رسم كل صورة في هذه الجلسة (للتسمية في نافذة الاختيار). */
  const [engineByUrl, setEngineByUrl] = useState<Record<string, string>>({})
  const [runningKind, setRunningKind] = useState<RunKind>('design')
  const runningQuick = runningKind === 'quick'
  // نافذة التعديل: الصورة المراد تعديلها وطلب التعديل. الطلب يبقى بعد الفشل لإعادة المحاولة، ويُمسح بعد النجاح.
  const [editOpen, setEditOpen] = useState(false)
  const [editSource, setEditSource] = useState<string | null>(null)
  const [editNotes, setEditNotes] = useState('')
  const [editVoiceNotes, setEditVoiceNotes] = useState<VoiceNote[]>([])
  const [editVoiceBusy, setEditVoiceBusy] = useState(false)
  const [editScope, setEditScope] = useState<EditScope>('both')
  const [editHelpers, setEditHelpers] = useState<string[]>([])
  /** الصور الناتجة عن تعديل في هذه الجلسة (للتسمية «بعد التعديل»). */
  const [editedUrls, setEditedUrls] = useState<Record<string, true>>({})
  // التوليد التلقائي مفعّل دائمًا ولا يمكن إطفاؤه (قرار المالك 2026-12-05).
  const autoEnabled = true
  /** موعد التوليد التلقائي القادم (عدّ تنازلي)، أو null. */
  const [autoAt, setAutoAt] = useState<number | null>(null)
  const [autoNow, setAutoNow] = useState(() => Date.now())
  const lastSignalRef = useRef(autoGenerateSignal)
  const autoFireRef = useRef<(duringSave?: boolean) => void>(() => {})
  /** فتح المكوّن: تعديلات التصميم بعده فقط تدل على عمل في هذه الجلسة (المسودة المسترجعة أقدم منه). */
  const openedAtRef = useRef(Date.now())
  const touchedRef = useRef(false)
  const autoFiredRef = useRef(false)
  const mountedRef = useRef(true)
  // React في وضع التطوير يركّب المكوّن ويفكّه ثم يركّبه مجددًا: نعيد true في كل تركيب.
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const imagePhotos = useMemo(() => photos.filter(photo => photo && !isVideoFile(photo)), [photos])

  // شروط التوليد (قرار المالك 2026-12-08): رسمة فعلًا + ملخص واضح للتصميم.
  // التوليد قبلها كان يرسم فستانًا ناقصًا (الملخص أو أغلب الخطوط جاءت بعد التوليد التلقائي).
  // صور التصميم ما عادت شرطًا (قرار المالك 2026-12-17: 6 طلبات من 13–16 ديسمبر ما أخذت صورة لأنه ما إلها صور):
  // بلاها القماش بينرسم من الاسم والملخص وبتطلع علامة «القماش تقريبي».
  // التعديل بالذكاء الاصطناعي على صورة مولّدة لا يحتاجها. حد كلمات الملخص سرّي: لا يظهر رقمه.
  const hasSummary = useMemo(() => designSummaryIsClear(summaryNotes), [summaryNotes])
  const requirements = [
    { key: 'drawing', ok: hasDrawing !== false, label: tr('رسم التصميم على الأمام أو الخلف', 'A sketch on the front or back') },
    { key: 'summary', ok: hasSummary, label: tr('ملخص واضح للتصميم', 'A clear design summary') },
  ]
  const designReady = requirements.every(item => item.ok)
  const missingText = requirements.filter(item => !item.ok).map(item => item.label).join(tr('، ', ', '))

  // طلب محفوظ: الصور المولّدة سابقًا من العمود ai_generated_images.
  useEffect(() => {
    if (!orderId) return
    let cancelled = false
    setOrderImages([])
    readOrderImages(orderId).then(list => { if (!cancelled) setOrderImages(list) }).catch(() => {})
    return () => { cancelled = true }
  }, [orderId])

  // حذف صورة من صور التصميم يسقطها من الاختيار.
  useEffect(() => {
    setFabricChoice(current => (current && imagePhotos.includes(current) ? current : null))
    const keep = (current: string[]) => {
      const kept = current.filter(photo => imagePhotos.includes(photo))
      return kept.length === current.length ? current : kept
    }
    setReferences(keep)
    setEditHelpers(keep)
  }, [imagePhotos])

  // حذف الصورة المفتوحة للتعديل يغلق نافذة التعديل.
  useEffect(() => {
    if (editSource && !generated.includes(editSource)) {
      setEditSource(null)
      setEditOpen(false)
    }
  }, [editSource, generated])

  const anyDialogOpen = isOpen || editOpen

  // عند فتح نافذة التوليد أو التعديل: هل كمبيوتر المالك متصل، وهل هذا الحساب مسموح له بالتوليد عبره؟
  useEffect(() => {
    if (!anyDialogOpen) return
    let cancelled = false
    let first = true
    const load = async () => {
      const info = await fetchBridgeInfo()
      // بلا جسر: يبقى التوليد المدفوع.
      if (cancelled || !info) return
      setBridge(info)
      // الاختيار الافتراضي عند أول قراءة فقط؛ بعدها يبقى اختيار المستخدمة ما دام الجسر متصلًا.
      if (first) setEngine(info.online && info.allowed ? 'bridge' : 'api')
      else if (!info.online) setEngine('api')
      first = false
    }
    setBridge(null)
    void load()
    const timer = setInterval(load, 30_000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [anyDialogOpen])

  // حالة الجسر تُقرأ مرة عند الفتح لإظهار حالة التوليد التلقائي لأصحاب الصلاحية فقط.
  useEffect(() => {
    // مفتاح الإطفاء القديم المحفوظ على الأجهزة لم يعد له أثر.
    try { window.localStorage.removeItem(AUTO_KEY) } catch { /* تجاهل */ }
    let cancelled = false
    void fetchBridgeInfo().then(info => { if (!cancelled && info) setBridge(current => current ?? info) })
    return () => { cancelled = true }
  }, [])

  // التوليد التلقائي: يبدأ حين تكتمل شروط التوليد بعد عمل من الموظفة في هذه الجلسة (رفع صورة، خط، ملخص)،
  // لا عند فتح طلب جاهز أو استرجاع مسودة. كل تعديل أثناء العدّ يعيده من البداية، فيبدأ بعد آخر تعديل.
  // مرة واحدة لكل فتح، ولا يبدأ إن كانت للطلب صورة (يكفي حينها تنبيه «تغيّر التصميم»).
  useEffect(() => {
    if (autoGenerateSignal > lastSignalRef.current || designChangedAt > openedAtRef.current) touchedRef.current = true
    lastSignalRef.current = autoGenerateSignal
    // صفحة إضافة طلب: لا يبدأ وهي ترسم أو تسجّل الملخص (التوليد المبكر رسم 2202 قبل أي ملاحظة)، بل حين تنتقل
    // للمعلومات الأساسية وتكتب القماش.
    const ready = staged ? basicInfoStarted === true && stagedFabric !== '' : touchedRef.current
    const eligible = autoEnabled && ready && !autoFiredRef.current && designReady && generated.length === 0 && startedAt === null
    if (!eligible) setAutoAt(null)
    else if (!disabled) setAutoAt(Date.now() + (staged ? STAGED_DELAY_MS : AUTO_DELAY_MS))
  }, [autoGenerateSignal, designChangedAt, designReady, generated.length, startedAt, disabled, autoEnabled, staged, basicInfoStarted, stagedFabric])

  // الحفظ أثناء العدّ: الموظفة انتهت والتصميم مكتمل، فيبدأ التوليد فورًا وتربط الصفحة مهمته بالطلب بعد حفظه.
  useEffect(() => {
    if (!disabled || autoAt === null) return
    setAutoAt(null)
    autoFireRef.current(true)
  }, [disabled, autoAt])

  // صفحة إضافة طلب: حُفظ الطلب ولم يبدأ توليد بعد (القماش فاضي، أو لم تمرّ على المعلومات الأساسية): يبدأ مع الحفظ.
  useEffect(() => {
    if (!staged || !disabled || autoAt !== null || autoFiredRef.current || orderIdRef.current) return
    if (!designReady || generated.length > 0 || busyRef.current) return
    autoFireRef.current(true)
  }, [disabled]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (autoAt === null) return
    const tick = setInterval(() => setAutoNow(Date.now()), 1000)
    const timer = setTimeout(() => { setAutoAt(null); autoFireRef.current() }, Math.max(0, autoAt - Date.now()))
    return () => { clearInterval(tick); clearTimeout(timer) }
  }, [autoAt])

  useEffect(() => {
    if (startedAt === null) return
    setElapsed(0)
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [startedAt])

  /** يحفظ قائمة جديدة. في الطلب المحفوظ نقرأ أحدث نسخة أولًا حتى لا نمسح صورة أضافها جهاز آخر. */
  const persist = useCallback(async (change: (current: string[]) => string[]) => {
    const id = orderIdRef.current
    if (!id) {
      const next = change(controlledRef.current)
      onImagesChangeRef.current?.(next)
      return true
    }
    let current: string[]
    try { current = await readOrderImages(id) } catch { current = controlledRef.current }
    const next = change(current)
    setOrderImages(next)
    const { error: saveError } = await orderService.update(id, { ai_generated_images: next })
    return !saveError
  }, [])

  /** يقصّ الصورة إلى أمام/خلف ويجعلها «التصميم النهائي» في قسم تعليقات التصميم. */
  const applyFinalDesign = (url: string, afterGeneration: boolean) => applyFinalDesignPair(url, url, afterGeneration)

  /** الأمام من صورة والخلف من صورة (قد تكونان الصورة نفسها) ← «التصميم النهائي». */
  const applyFinalDesignPair = async (frontUrl: string, backUrl: string, afterGeneration: boolean) => {
    const apply = onFinalDesignRef.current
    if (!apply) return
    if (hasEditsRef.current && !window.confirm(afterGeneration
      ? tr('تم توليد صورة جديدة. هل تستبدلين بها التصميم النهائي الحالي مع تعديلاتك عليه؟ (الصورة محفوظة في المعرض في كل الأحوال)',
        'A new image was generated. Replace the current final design and its edits? (The image stays in the gallery either way.)')
      : tr('استبدال التصميم النهائي الحالي مع تعديلاتك عليه بهذا الاختيار؟', 'Replace the current final design and its edits with this choice?'))) return
    setApplyingUrl(frontUrl)
    try {
      await apply(await createFinalDesignFromImages(frontUrl, backUrl))
      toast.success(tr('أُضيف التصميم النهائي (أمام وخلف) إلى تعليقات التصميم', 'Final design (front & back) added to the design comments'))
    } catch {
      toast.error(tr('تعذّر قصّ الصورة إلى أمام وخلف؛ جرّبي «اعتماد كتصميم نهائي» من المعرض', 'Could not split the image; try “Use as final design” from the gallery'))
    } finally {
      setApplyingUrl(null)
    }
  }

  const toggleReference = (photo: string) => {
    setReferences(current => current.includes(photo)
      ? current.filter(item => item !== photo)
      : current.length >= MAX_REFERENCES ? current : [...current, photo])
  }

  const chooseFabric = (photo: string) => {
    setFabricChoice(current => (current === photo ? null : photo))
    setReferences(current => current.filter(item => item !== photo))
  }

  /** جسم الطلب نفسه للمسارين (الجسر والـ API). meta وorderId للسجلّ والحفظ فقط. */
  const buildRequestBody = async () => {
    // لحظة قراءة الرسمة والملخص: تُحمل في اسم ملف الصورة، وأي تعديل على التصميم بعدها يُظهر تنبيه «تغيّر التصميم».
    const capturedAt = Date.now()
    const designImages = await prepareDesignImages(await getDesignImages())
    if (designImages.length === 0) {
      throw new Error(tr('لا يوجد رسم للأمام أو الخلف بعد؛ ارسمي التصميم أولاً', 'Draw the front or back design first'))
    }
    captureRef.current = { fabric: fabricKey(fabric), photos: imagePhotos, design: designKeyRef.current }
    const [fabricLarge, ...referenceData] = await Promise.all([
      fabricChoice ? prepareImageData(fabricChoice, FABRIC_LONG_SIDE) : Promise.resolve(null),
      ...references.map(photo => prepareImageData(photo, REFERENCE_LONG_SIDE, 0.8)),
    ])
    if (fabricChoice && !fabricLarge) throw new Error(tr('تعذّر تحميل صورة القماش', 'Could not load the fabric photo'))
    const referenceImages = referenceData.filter((item): item is string => !!item)
    if (referenceImages.length < references.length) {
      throw new Error(tr('تعذّر تحميل إحدى الصور المرجعية', 'Could not load a reference photo'))
    }
    const make = (fabricImage: string | null) => ({
      designImages,
      fabricImage,
      referenceImages,
      ...summaryTexts(summaryNotes),
      fabric: (fabric || '').trim().slice(0, 300),
      notes: notes.trim().slice(0, 4000),
      capturedAt,
      orderId: orderIdRef.current ?? null,
      meta: { fabricPhoto: fabricChoice, referencePhotos: references },
    })
    const body = make(fabricLarge)
    // صورة قماش كبيرة جدًا للخادم أو لحد حجم الطلب: تُعاد بالدقة السابقة.
    if (fabricChoice && fabricLarge && (fabricLarge.length > MAX_INLINE_IMAGE_CHARS || JSON.stringify(body).length > MAX_BODY_CHARS)) {
      const smaller = await prepareImageData(fabricChoice, FABRIC_FALLBACK_SIDE)
      if (!smaller) throw new Error(tr('تعذّر تحميل صورة القماش', 'Could not load the fabric photo'))
      return make(smaller)
    }
    return body
  }

  /**
   * «توليد سريع»: الرسمات والملخص وكل صور التصميم (حتى 8) بلا تصنيف ولا ملاحظات إضافية؛
   * كاتب الوصف يحدد أيها القماش وأيها المرجع وما يُهمل.
   */
  const buildQuickBody = async () => {
    const capturedAt = Date.now()
    const designImages = await prepareDesignImages(await getDesignImages())
    if (designImages.length === 0) {
      throw new Error(tr('لا يوجد رسم للأمام أو الخلف بعد؛ ارسمي التصميم أولاً', 'Draw the front or back design first'))
    }
    captureRef.current = { fabric: fabricKey(fabric), photos: imagePhotos, design: designKeyRef.current }
    const photos = imagePhotos.slice(0, QUICK_MAX_PHOTOS)
    const prepare = async (side: number, quality: number) =>
      (await Promise.all(photos.map(photo => prepareImageData(photo, side, quality)))).filter((item): item is string => !!item)
    const make = (unclassifiedImages: string[]) => ({
      designImages,
      fabricImage: null,
      referenceImages: [],
      unclassifiedImages,
      ...summaryTexts(summaryNotes),
      fabric: (fabric || '').trim().slice(0, 300),
      notes: '',
      capturedAt,
      orderId: orderIdRef.current ?? null,
      meta: { quickPhotos: photos },
    })
    // أعلى دقة يتسع لها الطلب: صور كثيرة أو كبيرة تُصغَّر درجة درجة بدل أن يرفضها الخادم.
    let body: ReturnType<typeof make> | null = null
    for (const [side, quality] of QUICK_SIZES.slice(photos.length <= 2 ? 0 : 1)) {
      const candidate = make(await prepare(side, quality))
      if (candidate.unclassifiedImages.every(image => image.length <= MAX_INLINE_IMAGE_CHARS) && JSON.stringify(candidate).length <= MAX_BODY_CHARS) {
        body = candidate
        break
      }
    }
    if (!body) {
      throw new Error(tr('الصور كثيرة أو كبيرة جدًا للتوليد السريع؛ استخدمي «توليد صورة الفستان» واختاري الصور', 'Too many or too large photos for quick generation; use “Generate dress image” and pick the photos'))
    }
    if (body.unclassifiedImages.length < photos.length) {
      toast(tr('تعذّر تحميل بعض صور التصميم؛ أُرسلت البقية', 'Some design photos could not be loaded; sent the rest'))
    }
    return body
  }

  /** «تعديل بالذكاء الاصطناعي»: الصورة المختارة + طلب التعديل + صور مساعدة اختيارية. */
  const buildEditBody = async () => {
    const source = editSource
    if (!source) throw new Error(tr('اختاري الصورة المراد تعديلها', 'Pick the image to edit'))
    const instruction = editNotes.trim()
    if (instruction.length < 2) throw new Error(tr('اكتبي أو سجّلي المطلوب تعديله', 'Type or record what to change'))
    const [first, ...helperData] = await Promise.all([
      prepareImageData(source, EDIT_LONG_SIDE, 0.9),
      ...editHelpers.map(photo => prepareImageData(photo, REFERENCE_LONG_SIDE, 0.8)),
    ])
    // صورة كبيرة جدًا: جودة أقل بدل أن يرفضها الخادم.
    const image = first && first.length > MAX_EDIT_IMAGE_CHARS ? await prepareImageData(source, EDIT_LONG_SIDE, 0.78) : first
    if (!image) throw new Error(tr('تعذّر تحميل الصورة المراد تعديلها', 'Could not load the image to edit'))
    const helperImages = helperData.filter((item): item is string => !!item)
    if (helperImages.length < editHelpers.length) throw new Error(tr('تعذّر تحميل إحدى الصور المساعدة', 'Could not load a helper photo'))
    return {
      kind: 'edit' as const,
      image,
      helperImages,
      instruction: instruction.slice(0, 4000),
      scope: editScope,
      fabric: (fabric || '').trim().slice(0, 300),
      orderId: orderIdRef.current ?? null,
      meta: { sourceImage: source, helperPhotos: editHelpers },
    }
  }

  const generateViaApi = async (body: unknown): Promise<GeneratedImage[]> => {
    const response = await fetch('/api/generate-dress-image/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...await getAuthHeader() },
      body: JSON.stringify(body),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || typeof data.imageUrl !== 'string') {
      throw new Error(data.error || tr('تعذّر توليد صورة الفستان', 'Could not generate the dress image'))
    }
    return [{ engine: 'api', url: data.imageUrl }]
  }

  /** يرسل المهمة إلى كمبيوتر المالك ثم يتابعها حتى تنتهي. يعيد صورة لكل محرّك رسم نجح (Codex حاليًا). */
  const generateViaBridge = async (body: unknown): Promise<GeneratedImage[]> => {
    const created = await fetch('/api/dress-image-jobs/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...await getAuthHeader() },
      body: JSON.stringify(body),
    })
    const createdData = await created.json().catch(() => ({}))
    if (!created.ok || typeof createdData.jobId !== 'string') {
      throw new BridgeError(createdData.error || tr('تعذّر إرسال الطلب إلى الكمبيوتر', 'Could not send the job to the computer'))
    }
    const jobId: string = createdData.jobId
    // طلب جديد: الصفحة تتذكر المهمة لتربطها بالطلب إن حُفظ قبل انتهائها (أو بدأت مع الحفظ).
    if (!orderIdRef.current && onBridgeJobRef.current) {
      reportedJobRef.current = jobId
      onBridgeJobRef.current(jobId, 'started')
    }
    const cancel = async () => {
      await fetch(`/api/dress-image-jobs/${jobId}/`, { method: 'DELETE', headers: await getAuthHeader() }).catch(() => {})
    }
    const started = Date.now()
    let offlineSince: number | null = null
    while (mountedRef.current) {
      await sleep(BRIDGE_POLL_MS)
      if (!mountedRef.current) break
      const response = await fetch(`/api/dress-image-jobs/${jobId}/`, { headers: await getAuthHeader(), cache: 'no-store' }).catch(() => null)
      const data = response?.ok ? await response.json().catch(() => null) : null
      if (data) {
        setProgress({ status: data.status, stage: data.stage ?? null, ahead: Number(data.ahead) || 0, promptEngine: data.promptEngine ?? null })
        if (data.status === 'done' && typeof data.imageUrl === 'string') {
          const images: GeneratedImage[] = Array.isArray(data.images)
            ? data.images.filter((item: unknown): item is GeneratedImage => !!item && typeof (item as GeneratedImage).url === 'string')
            : []
          return images.length ? images : [{ engine: '', url: data.imageUrl }]
        }
        if (data.status === 'failed' || data.status === 'cancelled') {
          throw new BridgeError(data.error || tr('تعذّر التوليد على الكمبيوتر', 'The computer could not generate the image'))
        }
        offlineSince = data.bridgeOnline === false ? (offlineSince ?? Date.now()) : null
        if (offlineSince && Date.now() - offlineSince > BRIDGE_OFFLINE_GRACE_MS) {
          await cancel()
          throw new BridgeError(tr('انقطع الاتصال بالكمبيوتر أثناء التوليد', 'Lost the connection to the computer'))
        }
      }
      if (Date.now() - started > BRIDGE_TIMEOUT_MS) {
        await cancel()
        throw new BridgeError(tr('تأخر الكمبيوتر كثيرًا في التوليد', 'The computer took too long'))
      }
    }
    // أُغلقت الصفحة: الجسر يكمل ويحفظ الصورة في الطلب المحفوظ بنفسه.
    throw new Error(tr('أُغلقت الصفحة قبل انتهاء التوليد', 'The page was closed before the image was ready'))
  }

  const generate = async (mode: Engine = engine, kind: RunKind = 'design') => {
    if (busyRef.current) return
    if (kind !== 'edit' && !designReady) {
      toast.error(tr(`قبل توليد الصورة يلزم: ${missingText}`, `Before generating, add: ${missingText}`))
      return
    }
    busyRef.current = true
    reportedJobRef.current = null
    const editFrom = kind === 'edit' ? editSource : null
    const scope = editScope
    setIsOpen(false)
    setEditOpen(false)
    setPicker(null)
    setError(null)
    setFallbackOffer(false)
    setProgress(null)
    setRunningEngine(mode)
    setRunningKind(kind)
    setStartedAt(Date.now())
    try {
      // النافذة بلا صورة قماش ولا مرجع مختارة والطلب فيه صور: تُرسل كلها ويصنّفها كاتب الوصف كالتوليد السريع،
      // بدل رسم قماش تقريبي من الكلام (تجارب 2191 يوم 2026-12-10 خرجت «القماش تقريبي» والقماش مرفوع).
      const pickedNothing = kind === 'design' && !fabricChoice && references.length === 0 && imagePhotos.length > 0
      const body = kind === 'quick' || pickedNothing
        ? { ...await buildQuickBody(), notes: notes.trim().slice(0, 4000) }
        : kind === 'edit' ? await buildEditBody() : await buildRequestBody()
      const images = mode === 'bridge' ? await generateViaBridge(body) : await generateViaApi(body)
      const urls = images.map(image => image.url)
      setEngineByUrl(current => ({ ...current, ...Object.fromEntries(images.map(image => [image.url, image.engine])) }))
      if (kind === 'edit') setEditedUrls(current => ({ ...current, ...Object.fromEntries(urls.map(url => [url, true as const])) }))
      // الجسر يضيف الصور إلى الطلب المحفوظ بنفسه؛ لا نكررها.
      const saved = await persist(current => [...current, ...urls.filter(url => !current.includes(url))])
      // وصلت الصور إلى النموذج: الحفظ بعد أن يُرسم بها يحملها، فلا حاجة لربط المهمة بالطلب.
      const deliveredJob = reportedJobRef.current
      reportedJobRef.current = null
      if (deliveredJob) onBridgeJobRef.current?.(deliveredJob, 'delivered')
      if (saved) toast.success(kind === 'edit'
        ? tr('تم تعديل الصورة؛ قارني واختاري الأمام والخلف', 'Image edited; compare and pick the front and back')
        : urls.length > 1
          ? tr(`تم توليد ${urls.length} صور للفستان؛ اختاري الأمام والخلف`, `${urls.length} dress images generated; pick the front and back`)
          : tr('تم توليد صورة الفستان', 'Dress image generated'))
      else toast.error(tr('تم توليد الصورة لكن تعذّر حفظها في الطلب', 'Generated, but saving to the order failed'))
      if (kind !== 'edit' && urls.some(url => dressImageMeta(url).approxFabric)) {
        toast(tr('لا توجد صورة قماش في الطلب؛ القماش في الصورة تقريبي من الوصف. أضيفي صورة القماش وأعيدي التوليد ليطابق.',
          'No fabric photo on the order: the fabric in the image is approximate. Add the fabric photo and generate again to match it.'), { icon: '⚠️', duration: 9000 })
      }
      if (kind === 'edit' && saved && mountedRef.current) {
        setEditNotes('')
        setEditVoiceNotes([])
        setEditHelpers([])
      }
      if (saved && onFinalDesignRef.current && mountedRef.current) {
        if (kind === 'edit' && editFrom) {
          // التعديل: الصورة الأصلية بجانب المعدّلة للمقارنة. العرض الذي لم يُطلب تعديله يبقى من الأصلية.
          const edited = urls[0]
          setPicker({
            candidates: [...images, ...(urls.includes(editFrom) ? [] : [{ engine: '', url: editFrom, label: tr('قبل التعديل', 'Before the edit') }])],
            front: scope === 'back' ? editFrom : edited,
            back: scope === 'front' ? editFrom : edited,
          })
        } else if (images.length > 1) {
          // صورتان أو أكثر (إن أُعيد محرّك رسم ثانٍ للجسر): المستخدمة تختار الأمام والخلف قبل الرسم والتعليق.
          setPicker({ candidates: images, front: urls[0], back: urls[0] })
        } else await applyFinalDesign(urls[0], true)
      }
    } catch (caught) {
      // فشلت المهمة أو أُلغيت. إن أُغلقت الصفحة فالمهمة مستمرة على الكمبيوتر، والصفحة ربطتها بالطلب إن حُفظ.
      const failedJob = reportedJobRef.current
      reportedJobRef.current = null
      if (failedJob && mountedRef.current) onBridgeJobRef.current?.(failedJob, 'failed')
      // أُلغيت لأن إعادة التوليد عند الحفظ حلّت محلها: ليس خطأً.
      if (failedJob && failedJob === supersededRef.current) {
        supersededRef.current = null
        return
      }
      const message = caught instanceof Error ? caught.message : tr('تعذّر توليد صورة الفستان', 'Could not generate the dress image')
      if (mountedRef.current) {
        setError(message)
        setFallbackOffer(caught instanceof BridgeError)
      }
      toast.error(message)
    } finally {
      busyRef.current = false
      if (mountedRef.current) {
        setStartedAt(null)
        setProgress(null)
      }
    }
  }

  /** «توليد سريع»: بلا نافذة؛ عبر الكمبيوتر إن كان متصلًا ومسموحًا، وإلا التوليد المدفوع. */
  const quickGenerate = async () => {
    if (busyRef.current) return
    const info = await fetchBridgeInfo()
    if (info) setBridge(info)
    await generate(info?.online && info.allowed ? 'bridge' : 'api', 'quick')
  }

  /** يفتح نافذة التعديل على صورة؛ بلا صورة: صورة الأمام في التصميم النهائي، وإلا آخر صورة. */
  const openEdit = (url?: string) => {
    const fromFinal = finalDesignComments.find(comment => comment.view === 'front')?.sourceImage
    const source = url ?? (fromFinal && generated.includes(fromFinal) ? fromFinal : generated[generated.length - 1])
    if (!source) return
    setLightbox(null)
    setError(null)
    setEditSource(source)
    setEditOpen(true)
  }

  const toggleEditHelper = (photo: string) => {
    setEditHelpers(current => current.includes(photo)
      ? current.filter(item => item !== photo)
      : current.length >= MAX_EDIT_HELPERS ? current : [...current, photo])
  }

  /** التوليد التلقائي: عبر الكمبيوتر فقط (بلا تكلفة)؛ لا يبدأ توليدًا مدفوعًا من نفسه. duringSave: بدأ مع حفظ الطلب. */
  autoFireRef.current = async (duringSave = false) => {
    if (!mountedRef.current || (disabled && !duringSave)) return
    autoFiredRef.current = true
    if (busyRef.current) {
      toast(tr('لم يبدأ التوليد التلقائي لأن هناك توليدًا جاريًا', 'Auto-generate skipped: a generation is already running'))
      return
    }
    const info = await fetchBridgeInfo()
    if (info) setBridge(info)
    if (info && !info.allowed) return
    // الكمبيوتر طافي (أو تعذّرت قراءة حالته): المهمة بالدور بدل ما تضيع (كانت تضيع للأبد قبل 2026-12-17).
    if (!info?.online) {
      await queueWhileOffline(false)
      return
    }
    await generate('bridge', 'quick')
  }

  /**
   * ينشئ مهمة «توليد سريع» بالدور (queue: true): إن كان الكمبيوتر طافيًا تنتظره، وإن اشتغل بهالأثناء تبدأ فورًا.
   * لا متابعة هنا: الجسر يضيف الصورة والتصميم النهائي للطلب بنفسه، والصفحة تربط المهمة بالطلب الجديد عند حفظه.
   * مهمة سابقة بالدور من هالنموذج مدخلاتها صارت قديمة فتُلغى. regen: تستبدل التصميم النهائي ما لم تعدّل عليه موظفة.
   */
  const queueWhileOffline = async (regen: boolean) => {
    try {
      const quick = await buildQuickBody()
      const body = { ...quick, queue: true, meta: { ...quick.meta, ...(regen && { regen: true }) } }
      const old = queuedJobRef.current
      if (old) {
        queuedJobRef.current = null
        await fetch(`/api/dress-image-jobs/${old}/`, { method: 'DELETE', headers: await getAuthHeader() }).catch(() => {})
        onBridgeJobRef.current?.(old, 'failed')
      }
      const response = await fetch('/api/dress-image-jobs/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...await getAuthHeader() },
        body: JSON.stringify(body),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || typeof data.jobId !== 'string') {
        toast.error(data.error || tr('تعذّر إرسال الصورة إلى الدور', 'Could not queue the image'))
        return
      }
      queuedJobRef.current = data.jobId
      if (!orderIdRef.current) onBridgeJobRef.current?.(data.jobId, 'started')
      if (mountedRef.current && data.queued === true) setQueuedNote(true)
      toast(data.queued === true
        ? tr('الكمبيوتر غير متصل الآن: صورة الفستان في الدور، وستُرسم وتُضاف إلى الطلب تلقائيًا حين يعمل', 'The computer is offline: the dress image is queued and will be drawn and added to the order when it is back')
        : tr('صورة الفستان تُولَّد الآن على الكمبيوتر وتُضاف إلى الطلب', 'The dress image is being generated on the computer and added to the order'),
      { icon: '⏳', duration: 7000 })
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : tr('تعذّر إرسال الصورة إلى الدور', 'Could not queue the image')
      toast.error(message)
    }
  }

  /**
   * إعادة التوليد عند حفظ طلب جديد تغيّرت خانة قماشه أو أُضيفت له صورة بعد آخر توليد: مهمة جديدة على الكمبيوتر
   * بالمدخلات الكاملة، والصفحة تربطها بالطلب (onBridgeJob) فيضيف الجسر صورتها ويجعلها «التصميم النهائي»
   * ما لم تعدّل عليه موظفة (regen في input_meta). المهمة القديمة إن كانت جارية تُلغى. لا متابعة هنا: الصفحة تنتقل بعد الحفظ.
   */
  const regenerateOnSave = async () => {
    regenFiredRef.current = true
    const running = busyRef.current ? reportedJobRef.current : null
    // توليد جارٍ ليس على الكمبيوتر (مدفوع أو تعديل): لا نلمسه.
    if (busyRef.current && !running) return
    try {
      const info = await fetchBridgeInfo()
      if (info && !info.allowed) return
      // الكمبيوتر طافي، أو مهمة سابقة من هالنموذج ما زالت بالدور: المهمة الجديدة بالدور وتحل محلها.
      if (!info?.online || queuedJobRef.current) {
        if (running) {
          supersededRef.current = running
          await fetch(`/api/dress-image-jobs/${running}/`, { method: 'DELETE', headers: await getAuthHeader() }).catch(() => {})
        }
        await queueWhileOffline(true)
        return
      }
      const quick = await buildQuickBody()
      const body = { ...quick, meta: { ...quick.meta, regen: true } }
      if (running) {
        supersededRef.current = running
        await fetch(`/api/dress-image-jobs/${running}/`, { method: 'DELETE', headers: await getAuthHeader() }).catch(() => {})
      }
      // مهمة واحدة لكل حساب: إلغاء القديمة قد يتأخر لحظة.
      for (let attempt = 0; attempt < 3; attempt++) {
        const response = await fetch('/api/dress-image-jobs/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...await getAuthHeader() },
          body: JSON.stringify(body),
        })
        const data = await response.json().catch(() => ({}))
        if (response.ok && typeof data.jobId === 'string') {
          onBridgeJobRef.current?.(data.jobId, 'started')
          toast(tr('تغيّر التصميم أو القماش أو الصور بعد توليد الصورة: صورة جديدة تُولَّد الآن وتُضاف إلى الطلب', 'The design, fabric or photos changed after the image was made: a new image is being generated for the order'), { icon: '🔄', duration: 6000 })
          return
        }
        if (response.status !== 429) return
        await sleep(1500)
      }
    } catch (caught) {
      console.warn('dress image: regenerate on save failed', caught)
    }
  }

  // حفظ طلب جديد: إن تغيّر أي شي بعد آخر توليد (خانة القماش، صور التصميم إضافةً أو حذفًا، والرسمة أو الملخص في
  // وضع صفحة إضافة طلب)، يُعاد التوليد مرة بالمدخلات الكاملة (قرار المالك 2026-12-13: «إذا صار تعديل على أي شي
  // بعد التوليد يرجع يولّد وقت يحفظ الطلب»). العدّ التنازلي الجاري يبدأ توليدًا بالمدخلات الحالية عند الحفظ، فلا حاجة لإعادة.
  useEffect(() => {
    if (!disabled || orderIdRef.current || !onBridgeJobRef.current) return
    if (regenFiredRef.current || autoAt !== null || !designReady) return
    const captured = captureRef.current
    if (!captured) return
    const fabricChanged = fabricKey(fabric) !== captured.fabric
    const photoAdded = imagePhotos.some(photo => !captured.photos.includes(photo))
    const photoRemoved = staged && captured.photos.some(photo => !imagePhotos.includes(photo))
    const designEdited = staged && designKeyRef.current !== captured.design
    if (fabricChanged || photoAdded || photoRemoved || designEdited) void regenerateOnSave()
  }, [disabled]) // eslint-disable-line react-hooks/exhaustive-deps

  const openPicker = () => {
    const candidates = generated.map(url => ({ engine: engineByUrl[url] ?? '', url }))
    const final = finalDesignComments
    const pick = (view: 'front' | 'back') => {
      const source = final.find(comment => comment.view === view)?.sourceImage
      return source && generated.includes(source) ? source : generated[generated.length - 1]
    }
    setLightbox(null)
    setPicker({ candidates, front: pick('front'), back: pick('back') })
  }

  const confirmPicker = async () => {
    if (!picker) return
    const { front, back } = picker
    setPicker(null)
    await applyFinalDesignPair(front, back, false)
  }

  const removeImage = async (url: string) => {
    const remaining = generated.filter(image => image !== url)
    const clearLocal = removesFinalDesign(finalDesignComments, url, remaining)
    const message = clearLocal
      ? tr('حذف صورة الفستان والتصميم النهائي المرتبط بها (الأمام والخلف) من الطلب؟', 'Delete this dress image and its front and back final design views from the order?')
      : tr('حذف صورة الفستان هذه من الطلب؟', 'Delete this dress image from the order?')
    if (!window.confirm(message)) return
    setIsDeleting(true)
    try {
      if (orderId) {
        const result = await removeOrderDressImage(orderId, url)
        if (!mountedRef.current || orderId !== orderIdRef.current) return
        setOrderImages(result.images)
        if (result.clearFinal || clearLocal) onFinalDesignAfterRemoval(result.comments)
      } else {
        onImagesChange?.(remaining)
        if (clearLocal) onFinalDesignAfterRemoval([])
      }
      setLightbox(null)
    } catch {
      toast.error(tr('تعذّر حذف الصورة', 'Could not delete the image'))
    } finally {
      setIsDeleting(false)
    }
  }

  const downloadImage = async (url: string) => {
    try {
      const blob = await (await fetch(url)).blob()
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = `dress-${Date.now()}.jpg`
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 2000)
    } catch {
      window.open(url, '_blank', 'noopener')
    }
  }

  const bridgeProgressText = (state: BridgeProgress | null) => {
    if (!state || state.status === 'pending') {
      return state && state.ahead > 0
        ? tr(`بانتظار دورها على الكمبيوتر (${state.ahead} قبلها)…`, `Waiting on the computer (${state.ahead} ahead)…`)
        : tr('أُرسل الطلب إلى الكمبيوتر…', 'Sent to the computer…')
    }
    if (state.stage === 'image') {
      const drawers = (bridge?.drawEngines.length ? bridge.drawEngines : ['codex']).map(engineName)
      if (runningKind === 'edit') {
        return drawers.length > 1
          ? tr(`${drawers.join(' و')} يعدّلون الصورة معًا… عادةً دقيقة إلى دقيقتين`, `${drawers.join(' & ')} are editing the image… usually 1–2 minutes`)
          : tr(`${drawers[0]} يعدّل الصورة… عادةً دقيقة إلى دقيقتين`, `${drawers[0]} is editing the image… usually 1–2 minutes`)
      }
      return drawers.length > 1
        ? tr(`${drawers.join(' و')} يرسمون الفستان معًا… عادةً دقيقة إلى دقيقتين`, `${drawers.join(' & ')} are drawing the dress… usually 1–2 minutes`)
        : tr(`${drawers[0]} يرسم الفستان… عادةً دقيقة إلى دقيقتين`, `${drawers[0]} is drawing the dress… usually 1–2 minutes`)
    }
    if (state.stage === 'upload') return tr('حفظ الصور…', 'Saving the images…')
    const writer = state.promptEngine === 'codex' ? 'ChatGPT' : 'Opus'
    if (runningKind === 'edit') return tr(`${writer} يقرأ طلب التعديل ويكتب تعليماته…`, `${writer} is reading the edit request…`)
    return runningQuick
      ? tr(`${writer} يفرز الصور (القماش والمراجع) ويكتب الوصف…`, `${writer} is sorting the photos (fabric, references) and writing the description…`)
      : tr(`${writer} يقرأ التصميم ويكتب الوصف…`, `${writer} is reading the design and writing the description…`)
  }

  const isGenerating = startedAt !== null
  const canGenerate = !disabled && !isGenerating && !isDeleting && !applyingUrl

  /**
   * هل تغيّرت الرسمة أو الملخص بعد قراءة التصميم للصورة المعتمدة (أو لآخر صورة إن لم يُعتمد تصميم نهائي)؟
   * لحظة القراءة في اسم ملف الصورة؛ للصور القديمة بلا هذه المعلومة نقارن بوقت اعتماد التصميم النهائي، ولا تنبيه بدونه.
   */
  const designStale = useMemo(() => {
    if (!designChangedAt || generated.length === 0) return false
    const finals = finalDesignComments.filter(comment => comment.sourceImage && generated.includes(comment.sourceImage))
    const times = finals.length
      ? finals.map(comment => dressImageMeta(comment.sourceImage).capturedAt ?? comment.timestamp ?? null)
      : [dressImageMeta(generated[generated.length - 1]).capturedAt]
    if (times.some(time => typeof time !== 'number')) return false
    return designChangedAt > Math.min(...(times as number[]))
  }, [designChangedAt, generated, finalDesignComments])

  const approxFabricBadge = (url: string, className = '') => dressImageMeta(url).approxFabric ? (
    <span
      className={`block bg-amber-100 py-1 text-center text-xs font-bold text-amber-900 ${className}`}
      title={tr('لم تُرفق صورة قماش؛ القماش مرسوم من الوصف وقد لا يطابق القماش الحقيقي', 'No fabric photo was attached; the fabric is drawn from the description and may not match the real one')}
    >
      {tr('القماش تقريبي — بلا صورة قماش', 'Approximate fabric — no fabric photo')}
    </span>
  ) : null

  const photoGrid = (mode: 'fabric' | 'reference') => (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
      {imagePhotos.map((photo, index) => {
        const isFabric = fabricChoice === photo
        const referenceIndex = references.indexOf(photo)
        const selected = mode === 'fabric' ? isFabric : referenceIndex >= 0
        const blocked = mode === 'reference' && (isFabric || (!selected && references.length >= MAX_REFERENCES))
        return (
          <button
            key={`${photo}-${index}`}
            type="button"
            disabled={blocked}
            onClick={() => (mode === 'fabric' ? chooseFabric(photo) : toggleReference(photo))}
            aria-pressed={selected}
            className={`relative aspect-square overflow-hidden rounded-xl border-2 bg-slate-50 transition ${
              selected ? 'border-pink-600 ring-2 ring-pink-300' : 'border-transparent'
            } ${blocked ? 'opacity-35' : 'hover:border-pink-300'}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- stored images can be data URLs */}
            <img
              src={getSupabaseImageUrl(photo, { width: 240, height: 240 })}
              alt=""
              loading="lazy"
              className="h-full w-full object-cover"
            />
            {selected && (
              <span className="absolute top-1 end-1 flex h-6 min-w-6 items-center justify-center rounded-full bg-pink-600 px-1.5 text-xs font-bold text-white shadow">
                {mode === 'fabric' ? <Check className="h-4 w-4" /> : referenceIndex + 1}
              </span>
            )}
            {mode === 'reference' && isFabric && (
              <span className="absolute inset-x-0 bottom-0 bg-slate-900/70 py-0.5 text-center text-[11px] font-bold text-white">
                {tr('القماش', 'Fabric')}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )

  /** «عبر كمبيوتري / مدفوع عبر API» — في نافذتي التوليد والتعديل، لأصحاب صلاحية الجسر فقط. */
  const engineChooser = bridge?.allowed ? (
    <section className="space-y-3">
      <h3 className="font-bold text-gray-800">{tr('طريقة التوليد', 'How to generate')}</h3>
      <div role="radiogroup" aria-label={tr('طريقة التوليد', 'How to generate')} className="grid gap-2 sm:grid-cols-2">
        {([
          {
            value: 'bridge' as const,
            icon: <Laptop className="h-5 w-5" />,
            label: tr('عبر كمبيوتري (اشتراكاتي)', 'Via my computer (subscriptions)'),
            hint: bridge.online
              ? tr('بلا تكلفة · حوالي دقيقتين', 'No cost · about 2 minutes')
              : tr('الكمبيوتر غير متصل الآن', 'The computer is offline'),
            available: bridge.online,
          },
          {
            value: 'api' as const,
            icon: <CreditCard className="h-5 w-5" />,
            label: tr('مدفوع عبر API', 'Paid via API'),
            hint: tr('أسرع · حوالي $0.12 للصورة', 'Faster · about $0.12 per image'),
            available: true,
          },
        ]).map(option => {
          const active = engine === option.value
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={!option.available}
              onClick={() => setEngine(option.value)}
              className={`flex min-h-14 items-center gap-3 rounded-xl border-2 px-3 py-2 text-start transition ${
                active ? 'border-pink-600 bg-pink-50' : 'border-gray-200 hover:border-pink-300'
              } disabled:cursor-not-allowed disabled:opacity-50`}
            >
              <span className={active ? 'text-pink-600' : 'text-gray-500'}>{option.icon}</span>
              <span className="flex flex-col">
                <span className="text-sm font-bold text-gray-800">{option.label}</span>
                <span className="text-xs text-gray-500">{option.hint}</span>
              </span>
            </button>
          )
        })}
      </div>
    </section>
  ) : null

  const modal = isOpen && typeof document !== 'undefined' ? createPortal(
    <div className="fixed inset-0 z-[10000] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" dir={isArabic ? 'rtl' : 'ltr'} onClick={() => !voiceBusy && setIsOpen(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dress-image-title"
        className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
        onClick={event => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-pink-100 px-5 py-4">
          <h2 id="dress-image-title" className="flex items-center gap-2 text-lg font-bold text-gray-800">
            <Sparkles className="h-5 w-5 text-pink-600" />
            {tr('توليد صورة الفستان', 'Generate dress image')}
          </h2>
          <button type="button" onClick={() => setIsOpen(false)} disabled={voiceBusy} className="rounded-full p-2 text-gray-500 hover:bg-gray-100 disabled:opacity-40" aria-label={tr('إغلاق', 'Close')}>
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          <p className="rounded-xl bg-pink-50 px-4 py-3 text-sm leading-6 text-pink-900">
            {tr('يُرسل تلقائيًا: رسم الأمام والخلف وملخص التصميم. اختاري صورة القماش والصور المرجعية من صور التصميم إن وُجدت.',
              'Sent automatically: the front and back sketches and the design summary. Pick the fabric and reference photos from the design photos if any.')}
          </p>

          <section className="space-y-3">
            <h3 className="font-bold text-gray-800">
              {tr('١. صورة القماش', '1. Fabric photo')}
              <span className="ms-2 text-xs font-normal text-gray-500">{tr('اختياري — صورة واحدة', 'Optional — one photo')}</span>
            </h3>
            {imagePhotos.length > 0 ? photoGrid('fabric') : (
              <p className="text-sm text-gray-500">{tr('لا توجد صور في «صور التصميم».', 'No design photos uploaded.')}</p>
            )}
            {imagePhotos.length > 0 && !fabricChoice && (
              <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                {references.length === 0
                  ? tr('لم تختاري صورة: سيُرسل كل صور التصميم ويحدد الذكاء الاصطناعي صورة القماش بنفسه. أو اختاري صورة القماش هنا.',
                    'No photo picked: all design photos are sent and the AI finds the fabric photo itself. Or pick the fabric here.')
                  : tr('بدون صورة القماش يخترع الذكاء الاصطناعي قماشًا من الوصف. اختاري صورة القماش هنا، وليس في الصور المرجعية.',
                    'Without a fabric photo the AI invents a fabric from the text. Pick the fabric here, not under the reference photos.')}
              </p>
            )}
          </section>

          {imagePhotos.length > 0 && (
            <section className="space-y-3">
              <h3 className="font-bold text-gray-800">
                {tr('٢. الصور المرجعية', '2. Reference photos')}
                <span className="ms-2 text-xs font-normal text-gray-500">{tr(`اختياري — حتى ${MAX_REFERENCES} صور`, `Optional — up to ${MAX_REFERENCES}`)}</span>
              </h3>
              <p className="text-xs text-gray-500">
                {tr('للشكل والقصّة فقط؛ لا يُؤخذ منها القماش.', 'For shape and cut only; the fabric is not taken from them.')}
              </p>
              {photoGrid('reference')}
            </section>
          )}

          <section className="space-y-3">
            <h3 className="font-bold text-gray-800">
              {tr(imagePhotos.length > 0 ? '٣. ملاحظات للذكاء الاصطناعي' : '٢. ملاحظات للذكاء الاصطناعي', 'AI notes')}
              <span className="ms-2 text-xs font-normal text-gray-500">{tr('اختياري — اكتبي أو سجّلي بالصوت', 'Optional — type or record')}</span>
            </h3>
            <UnifiedNotesInput
              notes={notes}
              voiceNotes={voiceNotes}
              onNotesChange={setNotes}
              onVoiceNotesChange={setVoiceNotes}
              onBusyChange={setVoiceBusy}
              hideTranslation
              placeholder={tr('مثلاً: الصدر تفتة والتنورة والأكمام من قماش الشك، الأكمام أقصر… أو اضغطي المايكروفون وتكلّمي', 'e.g. taffeta bodice, beaded skirt and sleeves, shorter sleeves… or tap the mic and speak')}
            />
          </section>

          {engineChooser}
        </div>

        <div className="flex flex-col gap-2 border-t border-pink-100 px-5 py-4 sm:flex-row-reverse">
          <button
            type="button"
            onClick={() => void generate()}
            disabled={!canGenerate || voiceBusy || !designReady}
            className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-l from-pink-600 to-rose-500 px-5 font-bold text-white shadow-md transition hover:from-pink-700 hover:to-rose-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {voiceBusy ? <Loader2 className="h-5 w-5 animate-spin" /> : engine === 'bridge' ? <Laptop className="h-5 w-5" /> : <Wand2 className="h-5 w-5" />}
            {voiceBusy
              ? tr('انتظري انتهاء التسجيل…', 'Finishing the recording…')
              : engine === 'bridge' ? tr('توليد عبر كمبيوتري', 'Generate on my computer') : tr('توليد الصورة', 'Generate image')}
          </button>
          <button type="button" onClick={() => setIsOpen(false)} disabled={voiceBusy} className="min-h-12 rounded-xl bg-gray-100 px-5 font-medium text-gray-700 hover:bg-gray-200 disabled:opacity-40">
            {tr('إلغاء', 'Cancel')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  ) : null

  const editScopes: { value: EditScope; label: string }[] = [
    { value: 'both', label: tr('الأمام والخلف', 'Front & back') },
    { value: 'front', label: tr('الأمام فقط', 'Front only') },
    { value: 'back', label: tr('الخلف فقط', 'Back only') },
  ]
  const canSubmitEdit = canGenerate && !editVoiceBusy && editNotes.trim().length >= 2 && !!editSource

  const editModal = editOpen && editSource && typeof document !== 'undefined' ? createPortal(
    <div className="fixed inset-0 z-[10002] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" dir={isArabic ? 'rtl' : 'ltr'} onClick={() => !editVoiceBusy && setEditOpen(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dress-edit-title"
        className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
        onClick={event => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-pink-100 px-5 py-4">
          <h2 id="dress-edit-title" className="flex items-center gap-2 text-lg font-bold text-gray-800">
            <PenLine className="h-5 w-5 text-pink-600" />
            {tr('تعديل الصورة بالذكاء الاصطناعي', 'Edit the image with AI')}
          </h2>
          <button type="button" onClick={() => setEditOpen(false)} disabled={editVoiceBusy} className="rounded-full p-2 text-gray-500 hover:bg-gray-100 disabled:opacity-40" aria-label={tr('إغلاق', 'Close')}>
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          <section className="space-y-2">
            <div className="relative overflow-hidden rounded-xl border border-pink-100 bg-slate-50" dir="ltr">
              {/* eslint-disable-next-line @next/next/no-img-element -- generated images are Storage URLs or legacy data URLs */}
              <img src={getSupabaseImageUrl(editSource, { width: 1000, quality: 80, resize: 'contain' })} alt={tr('الصورة المراد تعديلها', 'Image to edit')} className="aspect-[3/2] w-full object-contain" />
              <span className="absolute bottom-2 left-2 rounded-full bg-slate-900/70 px-2.5 py-0.5 text-xs font-bold text-white">{tr('الخلف', 'Back')}</span>
              <span className="absolute bottom-2 right-2 rounded-full bg-slate-900/70 px-2.5 py-0.5 text-xs font-bold text-white">{tr('الأمام', 'Front')}</span>
            </div>
            {generated.length > 1 && (
              <div className="flex gap-2 overflow-x-auto pb-1" role="radiogroup" aria-label={tr('الصورة المراد تعديلها', 'Image to edit')}>
                {generated.map((url, index) => {
                  const selected = url === editSource
                  return (
                    <button
                      key={`edit-${url.slice(-40)}-${index}`}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      aria-label={`${tr('صورة', 'Image')} ${index + 1}`}
                      onClick={() => setEditSource(url)}
                      className={`w-20 shrink-0 overflow-hidden rounded-lg border-2 ${selected ? 'border-pink-600 ring-2 ring-pink-300' : 'border-transparent hover:border-pink-300'}`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- generated images are Storage URLs or legacy data URLs */}
                      <img src={getSupabaseImageUrl(url, { width: 200, quality: 70, resize: 'contain' })} alt="" loading="lazy" className="aspect-[3/2] w-full object-cover" />
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          <section className="space-y-3">
            <h3 className="font-bold text-gray-800">
              {tr('١. ماذا تريدين أن يتغيّر؟', '1. What should change?')}
              <span className="ms-2 text-xs font-normal text-gray-500">{tr('اكتبي أو سجّلي بالصوت', 'Type or record')}</span>
            </h3>
            <UnifiedNotesInput
              notes={editNotes}
              voiceNotes={editVoiceNotes}
              onNotesChange={setEditNotes}
              onVoiceNotesChange={setEditVoiceNotes}
              onBusyChange={setEditVoiceBusy}
              hideTranslation
              placeholder={tr('مثلاً: الأكمام قصيرة لفوق الكوع، شيلي الذيل، وسّعي التنورة من تحت، الصدر بدون شك… أو اضغطي المايكروفون وتكلّمي', 'e.g. short sleeves above the elbow, remove the train, wider skirt at the hem… or tap the mic and speak')}
            />
            <p className="text-xs leading-5 text-gray-500">
              {tr('اذكري التغييرات فقط؛ كل ما لا تذكرينه يبقى كما هو في الصورة.', 'Describe only the changes; everything you do not mention stays as it is.')}
            </p>
          </section>

          <section className="space-y-3">
            <h3 className="font-bold text-gray-800">{tr('٢. التعديل على', '2. Apply to')}</h3>
            <div role="radiogroup" aria-label={tr('التعديل على', 'Apply to')} className="grid grid-cols-3 gap-2">
              {editScopes.map(option => {
                const active = editScope === option.value
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setEditScope(option.value)}
                    className={`min-h-11 rounded-xl border-2 px-2 text-sm font-bold transition ${active ? 'border-pink-600 bg-pink-50 text-pink-700' : 'border-gray-200 text-gray-700 hover:border-pink-300'}`}
                  >
                    {option.label}
                  </button>
                )
              })}
            </div>
          </section>

          {imagePhotos.length > 0 && (
            <section className="space-y-3">
              <h3 className="font-bold text-gray-800">
                {tr('٣. صور مساعدة', '3. Helper photos')}
                <span className="ms-2 text-xs font-normal text-gray-500">{tr(`اختياري — حتى ${MAX_EDIT_HELPERS} صور`, `Optional — up to ${MAX_EDIT_HELPERS}`)}</span>
              </h3>
              <p className="text-xs text-gray-500">
                {tr('مثلاً صورة الكم أو الياقة المطلوبة. اذكري في الملاحظات ماذا يُؤخذ منها («الأكمام مثل الصورة»).',
                  'e.g. a photo of the wanted sleeve or collar. Say in the notes what to take from it (“sleeves like the photo”).')}
              </p>
              <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                {imagePhotos.map((photo, index) => {
                  const position = editHelpers.indexOf(photo)
                  const selected = position >= 0
                  const blocked = !selected && editHelpers.length >= MAX_EDIT_HELPERS
                  return (
                    <button
                      key={`helper-${photo}-${index}`}
                      type="button"
                      disabled={blocked}
                      aria-pressed={selected}
                      onClick={() => toggleEditHelper(photo)}
                      className={`relative aspect-square overflow-hidden rounded-xl border-2 bg-slate-50 transition ${selected ? 'border-pink-600 ring-2 ring-pink-300' : 'border-transparent'} ${blocked ? 'opacity-35' : 'hover:border-pink-300'}`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- stored images can be data URLs */}
                      <img src={getSupabaseImageUrl(photo, { width: 200, height: 200 })} alt="" loading="lazy" className="h-full w-full object-cover" />
                      {selected && (
                        <span className="absolute top-1 end-1 flex h-6 min-w-6 items-center justify-center rounded-full bg-pink-600 px-1.5 text-xs font-bold text-white shadow">{position + 1}</span>
                      )}
                    </button>
                  )
                })}
              </div>
            </section>
          )}

          {engineChooser}

          <p className="rounded-xl bg-pink-50 px-4 py-3 text-xs leading-5 text-pink-900">
            {tr('الصورة المعدّلة تُضاف إلى المعرض وتبقى الأصلية، ثم تقارنين بينهما وتختارين الأمام والخلف للتصميم النهائي.',
              'The edited image is added to the gallery next to the original; then you compare and pick the front and back for the final design.')}
          </p>
        </div>

        <div className="flex flex-col gap-2 border-t border-pink-100 px-5 py-4 sm:flex-row-reverse">
          <button
            type="button"
            onClick={() => void generate(engine, 'edit')}
            disabled={!canSubmitEdit}
            className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-l from-pink-600 to-rose-500 px-5 font-bold text-white shadow-md transition hover:from-pink-700 hover:to-rose-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {editVoiceBusy ? <Loader2 className="h-5 w-5 animate-spin" /> : engine === 'bridge' ? <Laptop className="h-5 w-5" /> : <PenLine className="h-5 w-5" />}
            {editVoiceBusy
              ? tr('انتظري انتهاء التسجيل…', 'Finishing the recording…')
              : engine === 'bridge' ? tr('تعديل عبر كمبيوتري', 'Edit on my computer') : tr('تعديل الصورة', 'Edit image')}
          </button>
          <button type="button" onClick={() => setEditOpen(false)} disabled={editVoiceBusy} className="min-h-12 rounded-xl bg-gray-100 px-5 font-medium text-gray-700 hover:bg-gray-200 disabled:opacity-40">
            {tr('إلغاء', 'Cancel')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  ) : null

  const candidateLabel = (candidate: GeneratedImage, index: number) => {
    if (candidate.label) return candidate.label
    const name = candidate.engine && candidate.engine !== 'api' ? engineName(candidate.engine) : ''
    if (editedUrls[candidate.url]) return name ? tr(`بعد التعديل · ${name}`, `Edited · ${name}`) : tr('بعد التعديل', 'Edited')
    return name || tr(`صورة ${index + 1}`, `Image ${index + 1}`)
  }

  const pickerView = picker && typeof document !== 'undefined' ? createPortal(
    <div className="fixed inset-0 z-[10000] flex items-end justify-center bg-black/60 sm:items-center sm:p-4" dir={isArabic ? 'rtl' : 'ltr'}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dress-picker-title"
        className="flex max-h-[94vh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-pink-100 px-5 py-4">
          <h2 id="dress-picker-title" className="flex items-center gap-2 text-lg font-bold text-gray-800">
            <Layers className="h-5 w-5 text-pink-600" />
            {tr('اختاري الأمام والخلف', 'Pick the front and back')}
          </h2>
          <button type="button" onClick={() => setPicker(null)} className="rounded-full p-2 text-gray-500 hover:bg-gray-100" aria-label={tr('إغلاق', 'Close')}>
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <p className="rounded-xl bg-pink-50 px-4 py-3 text-sm leading-6 text-pink-900">
            {tr('اختاري أفضل أمام وأفضل خلف، ويمكن أخذهما من صورتين مختلفتين. بعد الاعتماد يصبحان «التصميم النهائي» وتبدئين الرسم والتعليق عليهما. كل الصور تبقى في المعرض.',
              'Pick the best front and the best back; they can come from different images. Once confirmed they become the final design, ready for drawing and comments. All images stay in the gallery.')}
          </p>
          {(['front', 'back'] as const).map(view => (
            <section key={view} className="space-y-2">
              <h3 className="font-bold text-gray-800">{view === 'front' ? tr('الأمام', 'Front') : tr('الخلف', 'Back')}</h3>
              <div role="radiogroup" aria-label={view === 'front' ? tr('الأمام', 'Front') : tr('الخلف', 'Back')} className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {picker.candidates.map((candidate, index) => {
                  const selected = picker[view] === candidate.url
                  const label = candidateLabel(candidate, index)
                  return (
                    <button
                      key={`${view}-${candidate.url}`}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setPicker(state => (state ? { ...state, [view]: candidate.url } : state))}
                      className={`relative overflow-hidden rounded-xl border-2 text-start transition ${
                        selected ? 'border-pink-600 ring-2 ring-pink-300' : 'border-gray-200 hover:border-pink-300'
                      }`}
                    >
                      <HalfPreview url={candidate.url} side={view} alt={`${label} — ${view === 'front' ? tr('الأمام', 'front') : tr('الخلف', 'back')}`} />
                      <span className={`flex items-center justify-between gap-2 px-3 py-2 text-sm font-bold ${selected ? 'bg-pink-600 text-white' : 'bg-white text-gray-700'}`}>
                        {label}
                        {selected && <Check className="h-4 w-4" />}
                      </span>
                      {approxFabricBadge(candidate.url)}
                    </button>
                  )
                })}
              </div>
            </section>
          ))}
          {picker.front !== picker.back && (
            <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900" role="alert">
              <AlertTriangle className="mt-1 h-4 w-4 shrink-0 text-amber-600" />
              {tr('الأمام والخلف من صورتين مختلفتين. كل صورة رُسمت مستقلة، فقد يختلف القماش أو اللون أو الطول أو التفاصيل بينهما. تأكدي أنهما فستان واحد قبل الاعتماد؛ الخياط يخيط ما يراه.',
                'The front and back come from two different images. Each was drawn separately, so the fabric, colour, length or details may differ. Make sure they show one dress before confirming; the tailor sews what they see.')}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-2 border-t border-pink-100 px-5 py-4 sm:flex-row-reverse">
          <button
            type="button"
            onClick={() => void confirmPicker()}
            disabled={!!applyingUrl || isDeleting}
            className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-l from-pink-600 to-rose-500 px-5 font-bold text-white shadow-md transition hover:from-pink-700 hover:to-rose-600 disabled:opacity-50"
          >
            <CheckCircle2 className="h-5 w-5" />
            {tr('اعتماد كتصميم نهائي', 'Use as final design')}
          </button>
          <button type="button" onClick={() => setPicker(null)} className="min-h-12 rounded-xl bg-gray-100 px-5 font-medium text-gray-700 hover:bg-gray-200">
            {tr('لاحقًا', 'Later')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  ) : null

  const current = lightbox !== null ? generated[lightbox] : null
  const toggleDisplayScreen = async (url: string) => {
    if (screenBusy) return
    const hide = onScreenUrl === url
    setScreenBusy(true)
    try {
      await sendToDisplayScreen(hide ? 'hide' : 'show', url)
      setOnScreenUrl(hide ? null : url)
      toast.success(hide ? tr('اختفت الصورة عن الشاشة', 'Removed from the screen') : tr('انبعتت الصورة للشاشة', 'Sent to the screen'))
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : tr('تعذّر الإرسال إلى الشاشة', 'Could not reach the screen'))
    } finally {
      setScreenBusy(false)
    }
  }
  const lightboxView = current && typeof document !== 'undefined' ? createPortal(
    <div className="fixed inset-0 z-[10001] flex flex-col bg-black/95" onClick={() => setLightbox(null)}>
      <div className="flex items-center justify-between gap-2 p-3" onClick={event => event.stopPropagation()}>
        <button type="button" onClick={() => setLightbox(null)} className="rounded-full bg-white/15 p-2.5 text-white hover:bg-white/25" aria-label={tr('إغلاق', 'Close')}>
          <X className="h-5 w-5" />
        </button>
        <div className="flex flex-wrap justify-end gap-2">
          {onFinalDesign && !disabled && (
            <button
              type="button"
              onClick={() => { setLightbox(null); void applyFinalDesign(current, false) }}
              disabled={!canGenerate}
              className="flex items-center gap-1.5 rounded-full bg-emerald-500/85 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" /> {tr('اعتماد كتصميم نهائي', 'Use as final design')}
            </button>
          )}
          {!disabled && (
            <button
              type="button"
              onClick={() => openEdit(current)}
              disabled={!canGenerate}
              className="flex items-center gap-1.5 rounded-full bg-violet-500/85 px-4 py-2 text-sm font-medium text-white hover:bg-violet-600 disabled:opacity-50"
            >
              <PenLine className="h-4 w-4" /> {tr('تعديل بالذكاء الاصطناعي', 'Edit with AI')}
            </button>
          )}
          {onFinalDesign && !disabled && generated.length > 1 && (
            <button
              type="button"
              onClick={openPicker}
              disabled={!canGenerate}
              className="flex items-center gap-1.5 rounded-full bg-pink-500/85 px-4 py-2 text-sm font-medium text-white hover:bg-pink-600 disabled:opacity-50"
            >
              <Layers className="h-4 w-4" /> {tr('اختيار الأمام والخلف', 'Pick front & back')}
            </button>
          )}
          {/^https?:\/\//i.test(current) && (
            <button
              type="button"
              onClick={() => void toggleDisplayScreen(current)}
              disabled={screenBusy}
              className="flex items-center gap-1.5 rounded-full bg-sky-500/85 px-4 py-2 text-sm font-medium text-white hover:bg-sky-600 disabled:opacity-50"
            >
              {screenBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Tv className="h-4 w-4" />}
              {onScreenUrl === current ? tr('إخفاء عن الشاشة', 'Hide from screen') : tr('اعرض عالشاشة', 'Show on screen')}
            </button>
          )}
          <button type="button" onClick={() => downloadImage(current)} className="flex items-center gap-1.5 rounded-full bg-white/15 px-4 py-2 text-sm font-medium text-white hover:bg-white/25">
            <Download className="h-4 w-4" /> {tr('تنزيل', 'Download')}
          </button>
          {!disabled && (
            <button type="button" disabled={!canGenerate} onClick={() => removeImage(current)} className="flex items-center gap-1.5 rounded-full bg-red-500/80 px-4 py-2 text-sm font-medium text-white hover:bg-red-600 disabled:opacity-50">
              <Trash2 className="h-4 w-4" /> {tr('حذف', 'Delete')}
            </button>
          )}
        </div>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-6">
        {/* eslint-disable-next-line @next/next/no-img-element -- generated images are Storage URLs or legacy data URLs */}
        <img src={current} alt={tr('صورة الفستان المولّدة', 'Generated dress image')} className="max-h-full max-w-full object-contain" onClick={event => event.stopPropagation()} />
        {dressImageMeta(current).approxFabric && (
          <span className="absolute bottom-1 left-1/2 -translate-x-1/2 rounded-full bg-amber-400 px-3 py-1 text-xs font-bold text-amber-950">
            {tr('القماش تقريبي — بلا صورة قماش', 'Approximate fabric — no fabric photo')}
          </span>
        )}
        {generated.length > 1 && (
          <>
            <button type="button" onClick={event => { event.stopPropagation(); setLightbox((lightbox! - 1 + generated.length) % generated.length) }} className="absolute start-2 top-1/2 -translate-y-1/2 rounded-full bg-white/15 p-2 text-white hover:bg-white/25" aria-label={tr('السابقة', 'Previous')}>
              <ChevronRight className="h-6 w-6" />
            </button>
            <button type="button" onClick={event => { event.stopPropagation(); setLightbox((lightbox! + 1) % generated.length) }} className="absolute end-2 top-1/2 -translate-y-1/2 rounded-full bg-white/15 p-2 text-white hover:bg-white/25" aria-label={tr('التالية', 'Next')}>
              <ChevronLeft className="h-6 w-6" />
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  ) : null

  return (
    <div className={className}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-lg font-bold text-gray-800">
            <Sparkles className="h-5 w-5 text-pink-600" />
            {tr('صورة الفستان بالذكاء الاصطناعي', 'AI dress image')}
          </h3>
          <p className="mt-1 text-sm text-gray-500">
            {tr('صورة للفستان كما سيبدو من الأمام والخلف، من رسم التصميم وملخصه.', 'The finished dress, front and back, from the sketch and summary.')}
          </p>
        </div>
      </div>

      {generated.length > 0 && (
        <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {generated.map((url, index) => (
            <button
              key={`${url.slice(-40)}-${index}`}
              type="button"
              onClick={() => setLightbox(index)}
              className="overflow-hidden rounded-xl border border-pink-100 bg-slate-50 hover:border-pink-300"
              aria-label={`${tr('صورة الفستان', 'Dress image')} ${index + 1}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- generated images are Storage URLs or legacy data URLs */}
              <img src={getSupabaseImageUrl(url, { width: 600, quality: 80, resize: 'contain' })} alt="" loading="lazy" className="aspect-[3/2] w-full object-cover" />
              {((engineByUrl[url] && engineByUrl[url] !== 'api') || editedUrls[url]) && (
                <span className="block bg-white py-1 text-center text-xs font-bold text-gray-600">{candidateLabel({ engine: engineByUrl[url] ?? '', url }, index)}</span>
              )}
              {approxFabricBadge(url)}
            </button>
          ))}
        </div>
      )}

      {designStale && !isGenerating && (
        <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900" role="alert">
          <p className="flex items-start gap-2">
            <AlertTriangle className="mt-1 h-4 w-4 shrink-0 text-amber-600" />
            <span>
              <span className="font-bold">{tr('تغيّر التصميم بعد توليد الصورة. ', 'The design changed after the image was generated. ')}</span>
              {tr('أُضيف رسم أو تعليق أو ملخص بعد قراءة التصميم للصورة، فالصورة لا تعكس آخر تعديل. أعيدي التوليد قبل اعتمادها أو طباعتها.',
                'A drawing, comment or summary was added after the design was read, so the image does not show the latest change. Generate again before confirming or printing it.')}
            </span>
          </p>
          {!disabled && (
            <button
              type="button"
              onClick={() => { setError(null); void quickGenerate() }}
              disabled={!canGenerate || !designReady}
              className="mt-3 flex min-h-11 items-center gap-2 rounded-xl bg-white px-4 font-bold text-amber-900 shadow-sm ring-1 ring-amber-300 hover:bg-amber-100 disabled:opacity-50"
            >
              <Zap className="h-4 w-4" />
              {tr('إعادة التوليد الآن', 'Generate again now')}
            </button>
          )}
        </div>
      )}

      {generated.length > 1 && onFinalDesign && !disabled && (
        <button
          type="button"
          onClick={openPicker}
          disabled={!canGenerate}
          className="mb-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border-2 border-pink-200 bg-white px-4 font-bold text-pink-700 hover:bg-pink-50 disabled:opacity-50"
        >
          <Layers className="h-5 w-5" />
          {tr('اختيار الأمام والخلف للتصميم النهائي', 'Pick the front and back for the final design')}
        </button>
      )}

      {generated.length > 0 && !disabled && (
        <button
          type="button"
          onClick={() => openEdit()}
          disabled={!canGenerate}
          className="mb-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border-2 border-violet-200 bg-white px-4 font-bold text-violet-700 hover:bg-violet-50 disabled:opacity-50"
        >
          <PenLine className="h-5 w-5" />
          {tr('تعديل الصورة بالذكاء الاصطناعي', 'Edit the image with AI')}
        </button>
      )}

      {isGenerating && (
        <div className="mb-4 flex items-center gap-3 rounded-xl border border-pink-200 bg-pink-50 px-4 py-3 text-sm text-pink-900" role="status">
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-pink-600" />
          <span className="flex-1">
            {runningEngine === 'bridge'
              ? bridgeProgressText(progress)
              : runningKind === 'edit'
                ? elapsed < 15
                  ? tr('يقرأ الذكاء الاصطناعي طلب التعديل…', 'Reading the edit request…')
                  : tr('يعدّل الصورة… عادةً أقل من دقيقة', 'Editing the image… usually under a minute')
              : elapsed < 20
                ? tr('يقرأ الذكاء الاصطناعي التصميم والملاحظات…', 'Reading the design and notes…')
                : tr('يرسم الفستان… عادةً أقل من دقيقة', 'Drawing the dress… usually under a minute')}
          </span>
          <span className="tabular-nums text-pink-700">{elapsed}{tr('ث', 's')}</span>
        </div>
      )}

      {applyingUrl && !isGenerating && (
        <div className="mb-4 flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900" role="status">
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-emerald-600" />
          {tr('جاري تجهيز التصميم النهائي (أمام وخلف)…', 'Preparing the final design (front & back)…')}
        </div>
      )}

      {error && !isGenerating && (
        <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <p>{error}</p>
          {fallbackOffer && !disabled && (
            <button
              type="button"
              onClick={() => void generate('api', runningKind)}
              disabled={!canGenerate || (runningKind !== 'edit' && !designReady)}
              className="mt-3 flex min-h-11 items-center gap-2 rounded-xl bg-white px-4 font-bold text-pink-700 shadow-sm ring-1 ring-pink-200 hover:bg-pink-50"
            >
              <CreditCard className="h-4 w-4" />
              {tr('التوليد المدفوع بدلًا من ذلك (حوالي $0.12)', 'Use paid generation instead (about $0.12)')}
            </button>
          )}
        </div>
      )}

      {!designReady && !disabled && !isGenerating && (
        <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
          <p className="font-bold">{tr('قبل توليد الصورة يلزم:', 'Before generating the image, add:')}</p>
          <ul className="mt-2 space-y-1.5">
            {requirements.map(item => (
              <li key={item.key} className="flex items-center gap-2">
                {item.ok
                  ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                  : <span className="h-4 w-4 shrink-0 rounded-full border-2 border-amber-500" aria-hidden="true" />}
                <span className={item.ok ? 'text-gray-500 line-through' : 'font-medium'}>{item.label}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <button
        type="button"
        onClick={() => { setError(null); setIsOpen(true) }}
        disabled={!canGenerate || !designReady}
        className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-l from-pink-600 to-rose-500 px-5 font-bold text-white shadow-md transition hover:from-pink-700 hover:to-rose-600 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {isGenerating ? <Loader2 className="h-5 w-5 animate-spin" /> : <Sparkles className="h-5 w-5" />}
        {isGenerating
          ? runningKind === 'edit' ? tr('جاري التعديل…', 'Editing…') : tr('جاري التوليد…', 'Generating…')
          : generated.length > 0 ? tr('توليد صورة جديدة', 'Generate another image') : tr('توليد صورة الفستان', 'Generate dress image')}
      </button>

      <button
        type="button"
        onClick={() => { setError(null); void quickGenerate() }}
        disabled={!canGenerate || !designReady}
        className="mt-2 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border-2 border-pink-300 bg-white px-5 font-bold text-pink-700 transition hover:bg-pink-50 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Zap className="h-5 w-5" />
        {tr('توليد سريع', 'Quick generate')}
      </button>
      <p className="mt-1 text-center text-xs text-gray-500">
        {tr('يرسل الرسمات والملخص وكل صور التصميم مباشرة، والذكاء الاصطناعي يحدد صورة القماش والصور المرجعية بنفسه.',
          'Sends the sketches, summary and all design photos at once; the AI decides which is the fabric and which are references.')}
      </p>

      {queuedNote && generated.length === 0 && (
        <p className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
          <Clock className="mt-0.5 h-4 w-4 shrink-0" />
          {tr('صورة الفستان في الدور: الكمبيوتر غير متصل الآن، وستُرسم وتُضاف إلى الطلب تلقائيًا حين يعمل.',
            'The dress image is queued: the computer is offline, and it will be drawn and added to the order when it is back.')}
        </p>
      )}

      {bridge?.allowed && !disabled && (
        <div className="mt-3 rounded-xl border border-pink-100 bg-pink-50/60 px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <span className="flex flex-col">
              <span className="text-sm font-bold text-gray-800">{tr('توليد تلقائي حين يكتمل التصميم', 'Auto-generate once the design is complete')}</span>
              <span className="text-xs text-gray-500">{staged
                ? tr('حين تجهز الرسمة والملخص وتبدئي بالمعلومات الأساسية وتكتبي القماش: توليد سريع عبر كمبيوتري (بلا تكلفة). أي تعديل بعده يرجع يولّد عند حفظ الطلب. إن كان الكمبيوتر غير متصل تنتظر الصورة في الدور', 'Once the sketch and summary are ready and you start the basic information and type the fabric: quick generation on my computer (no cost). Any change after it regenerates when the order is saved. If the computer is offline, the image waits in the queue')
                : tr('حين تجهز الرسمة والملخص: توليد سريع عبر كمبيوتري (بلا تكلفة) بعد ١٠ ثوانٍ من آخر تعديل، أو فورًا عند حفظ الطلب. إن كان الكمبيوتر غير متصل تنتظر الصورة في الدور', 'When the sketch and summary are ready: quick generation on my computer (no cost) 10 s after the last change, or right away when the order is saved. If the computer is offline, the image waits in the queue')}</span>
            </span>
            <span className="shrink-0 rounded-full bg-pink-600 px-3 py-1 text-xs font-bold text-white">
              {tr('مفعّل دائمًا', 'Always on')}
            </span>
          </div>
          {autoAt !== null && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-pink-900" role="status">
              <Loader2 className="h-4 w-4 animate-spin text-pink-600" />
              <span className="flex-1">
                {tr(`سيبدأ التوليد التلقائي خلال ${Math.max(0, Math.ceil((autoAt - autoNow) / 1000))} ث`, `Auto-generating in ${Math.max(0, Math.ceil((autoAt - autoNow) / 1000))} s`)}
              </span>
              <button type="button" onClick={() => { setAutoAt(null); autoFireRef.current() }} className="rounded-lg bg-pink-600 px-3 py-1 text-xs font-bold text-white hover:bg-pink-700">
                {tr('ابدئي الآن', 'Start now')}
              </button>
            </div>
          )}
        </div>
      )}

      {modal}
      {editModal}
      {pickerView}
      {lightboxView}
    </div>
  )
}
