'use client'

// التصميم النهائي: صورة الفستان المولّدة (عرضية: الخلف يسارًا والأمام يمينًا) تُقصّ إلى نصفين
// ويصبح كل نصف خلفية لعرضه في «تعليقات على التصميم» (وضع «التصميم النهائي») مع إمكانية الرسم عليه.
// التخزين: العمود orders.final_design_comments بنفس بنية design_comments، والصور روابط Storage.

import type { SavedDesignComment } from '@/components/InteractiveImageAnnotation'
import { supabase } from '@/lib/supabase'
import { uploadBase64ToStorage } from '@/lib/services/storage-service'

export interface FinalDesignComment extends SavedDesignComment {
  /** صورة الذكاء الاصطناعي الكاملة التي قُصّ منها هذا العرض. */
  sourceImage?: string | null
}

export type DesignMode = 'sketch' | 'final'

const FOLDER = 'ai-dress/final'

function storagePath(view: 'front' | 'back', suffix = '') {
  const month = new Date().toISOString().slice(0, 7)
  const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `${FOLDER}/${month}/${id}-${view}${suffix}.jpg`
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    if (!src.startsWith('data:')) image.crossOrigin = 'anonymous'
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('image load failed'))
    image.src = src
  })
}

/** يقصّ الصورة العرضية: النصف الأيسر = الخلف، والأيمن = الأمام (كما يطلب برومبت التوليد). */
export async function splitDressImage(src: string): Promise<{ front: string; back: string }> {
  const image = await loadImage(src)
  const half = Math.floor(image.naturalWidth / 2)
  const height = image.naturalHeight
  const crop = (sourceX: number) => {
    const canvas = document.createElement('canvas')
    canvas.width = half
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx || !half || !height) throw new Error('canvas unavailable')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, half, height)
    ctx.drawImage(image, sourceX, 0, half, height, 0, 0, half, height)
    return canvas.toDataURL('image/jpeg', 0.92)
  }
  return { back: crop(0), front: crop(image.naturalWidth - half) }
}

/** يقصّ صورة التوليد ويرفع النصفين، ويعيد تعليقي «أمام» و«خلف» جاهزين للرسم عليهما. */
export async function createFinalDesignFromImage(src: string): Promise<FinalDesignComment[]> {
  return createFinalDesignFromImages(src, src)
}

/**
 * الأمام من صورة والخلف من صورة أخرى (مثلًا أمام Codex وخلف Grok) حسب اختيار المستخدمة.
 * كل عرض يحفظ صورته المصدر، فحذف أي منهما من المعرض يزيل التصميم النهائي.
 */
export async function createFinalDesignFromImages(frontSrc: string, backSrc: string): Promise<FinalDesignComment[]> {
  const [frontHalves, backHalves] = frontSrc === backSrc
    ? await splitDressImage(frontSrc).then(halves => [halves, halves])
    : await Promise.all([splitDressImage(frontSrc), splitDressImage(backSrc)])
  const [frontUrl, backUrl] = await Promise.all([
    uploadBase64ToStorage(frontHalves.front, storagePath('front')),
    uploadBase64ToStorage(backHalves.back, storagePath('back')),
  ])
  if (!frontUrl || !backUrl) throw new Error('upload failed')
  const now = Date.now()
  return (['front', 'back'] as const).map((view, index) => {
    const url = view === 'front' ? frontUrl : backUrl
    return {
      id: `final_${view}_${now}_${index}`,
      timestamp: now,
      annotations: [],
      drawings: [],
      image: url,
      title: view === 'front' ? 'أمام' : 'خلف',
      view,
      compositeImage: url,
      sourceImage: view === 'front' ? frontSrc : backSrc,
    }
  })
}

/** يرفع أي صورة base64 داخل التعليقات (الخلفية أو المركّبة) ويستبدلها برابط، حتى يبقى العمود والمسودة خفيفين. */
export async function uploadFinalDesignImages(comments: FinalDesignComment[]): Promise<FinalDesignComment[]> {
  return Promise.all(comments.map(async comment => {
    const view = comment.view ?? 'front'
    const next = { ...comment }
    if (next.image?.startsWith('data:')) next.image = (await uploadBase64ToStorage(next.image, storagePath(view, '-bg'))) ?? next.image
    if (next.compositeImage?.startsWith('data:')) next.compositeImage = (await uploadBase64ToStorage(next.compositeImage, storagePath(view, '-edit'))) ?? next.compositeImage
    // الهندية لا تُولَّد للتصميم النهائي؛ لا نحتفظ بنسخة قديمة قد لا تطابق التعديلات.
    delete next.compositeImageHi
    return next
  }))
}

export function finalDesignView(comments: FinalDesignComment[] | null | undefined, view: 'front' | 'back') {
  return (comments ?? []).find(comment => (comment.view ?? (comment.title?.trim().startsWith('خلف') ? 'back' : 'front')) === view) ?? null
}

/** الصورة المعروضة/المطبوعة لكل عرض: المركّبة (مع التعديلات) وإلا الخلفية نفسها. */
export function finalDesignImages(comments: FinalDesignComment[] | null | undefined) {
  const pick = (view: 'front' | 'back') => {
    const comment = finalDesignView(comments, view)
    return comment?.compositeImage || comment?.image || null
  }
  return { front: pick('front'), back: pick('back') }
}

export function hasFinalDesign(comments: FinalDesignComment[] | null | undefined) {
  const images = finalDesignImages(comments)
  return Boolean(images.front || images.back)
}

export function finalDesignHasEdits(comments: FinalDesignComment[] | null | undefined) {
  return (comments ?? []).some(comment => (comment.annotations?.length ?? 0) > 0 || (comment.drawings?.length ?? 0) > 0)
}

export function parseFinalDesignComments(value: unknown): FinalDesignComment[] {
  return Array.isArray(value) ? value.filter((item): item is FinalDesignComment => !!item && typeof item === 'object' && 'view' in item) : []
}

export function removesFinalDesign(comments: FinalDesignComment[], url: string, remainingImages: string[]) {
  // العرضان مشتقان من صورة واحدة حتى بعد تعديل أحدهما. للنسخ القديمة بلا مصدر ننتظر حذف آخر صورة.
  const sources = comments.map(comment => comment.sourceImage).filter(Boolean)
  return sources.includes(url) || (comments.length > 0 && !sources.length && !remainingImages.length)
}

export async function removeOrderDressImage(orderId: string, url: string) {
  // أعد القراءة إذا تغيّر الطلب بين القراءة والكتابة، حتى لا نمسح تصميمًا اعتمده جهاز آخر.
  for (let attempt = 0; attempt < 3; attempt++) {
    const snapshot = await supabase.from('orders')
      .select('ai_generated_images, final_design_comments, updated_at').eq('id', orderId).single()
    // قبل إضافة عمود التصميم النهائي يمكن حذف صورة المعرض وحدها.
    const { data: order, error } = snapshot.error?.code === '42703' && snapshot.error.message.includes('final_design_comments')
      ? await supabase.from('orders').select('ai_generated_images, updated_at').eq('id', orderId).single()
      : snapshot
    if (error) throw error
    const images = (order.ai_generated_images as string[]).filter(image => image !== url)
    const comments = parseFinalDesignComments('final_design_comments' in order ? order.final_design_comments : [])
    const clearFinal = removesFinalDesign(comments, url, images)
    const { data: saved, error: saveError } = await supabase.from('orders')
      .update({ ai_generated_images: images, ...(clearFinal && { final_design_comments: [] }) })
      .eq('id', orderId).eq('updated_at', order.updated_at).select('id').maybeSingle()
    if (saveError) throw saveError
    if (saved) return { images, clearFinal, comments: clearFinal ? [] : comments }
  }
  throw new Error('Order changed during image deletion')
}

export async function loadOrderFinalDesign(orderId: string): Promise<FinalDesignComment[]> {
  const { data, error } = await supabase.from('orders').select('final_design_comments').eq('id', orderId).maybeSingle()
  if (error) throw error
  return parseFinalDesignComments(data?.final_design_comments)
}

export async function saveOrderFinalDesign(orderId: string, comments: FinalDesignComment[]): Promise<boolean> {
  const sources = [...new Set(comments.map(comment => comment.sourceImage).filter((source): source is string => !!source))]
  let update = supabase.from('orders').update({ final_design_comments: comments }).eq('id', orderId)
  // قد يكتمل رفع رسم قديم بعد حذف صورته (أو إحدى صورتيه) من جهاز آخر.
  if (sources.length) update = update.filter('ai_generated_images', 'cs', JSON.stringify(sources))
  const { data, error } = await update.select('id').maybeSingle()
  return !error && !!data
}
