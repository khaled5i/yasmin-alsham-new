// يبني مدخلات «توليد سريع» من طلب محفوظ، كما يبنيها الموقع (DressImageGenerator.buildQuickBody):
// الرسمات (الصورة المركّبة لكل عرض)، كل صور التصميم بلا تصنيف (حتى 8)، الملخص، واسم القماش.
// يستعمله الجسر لإعادة التوليد حين يتغيّر قماش الطلب بعد صورته (2215 و2225 يوم 2026-12-14/15).

const VIDEO = /\.(mp4|mov|webm|m4v|3gp)(\?|$)/i
const MAX_PHOTOS = 8

/** مفتاح مقارنة اسم القماش: بلا تشكيل ولا تطويل ولا فراغات زائدة. */
export function fabricKey(value) {
  return String(value ?? '')
    .replace(/[ً-ْـ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

async function loadImage(src) {
  if (src.startsWith('data:')) return Buffer.from(src.split(',')[1] ?? '', 'base64')
  const response = await fetch(src)
  if (!response.ok) throw new Error(`image ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

async function toJpeg(sharp, src, side, quality) {
  try {
    const out = await sharp(await loadImage(src)).rotate().flatten({ background: '#ffffff' })
      .resize({ width: side, height: side, fit: 'inside' }).jpeg({ quality: Math.round(quality * 100) }).toBuffer()
    return `data:image/jpeg;base64,${out.toString('base64')}`
  } catch {
    return null
  }
}

/** جسم الطلب نفسه الذي يرسله «توليد سريع» من الموقع؛ null إن لم يكن للطلب رسم أمام أو خلف. */
export async function buildOrderDressBody(order, { sharp, regen = false } = {}) {
  // الرسمات: نفس designImagesFromComments في الموقع.
  const views = new Map()
  for (const comment of Array.isArray(order.design_comments) ? order.design_comments : []) {
    const title = typeof comment?.title === 'string' ? comment.title.trim() : ''
    const view = comment?.view ?? (title.startsWith('خلف') ? 'back' : title.startsWith('أمام') ? 'front' : null)
    const src = comment?.compositeImage || (typeof comment?.image === 'string' && /^(data:image|https?:)/.test(comment.image) ? comment.image : null)
    if ((view === 'front' || view === 'back') && typeof src === 'string') views.set(view, src)
  }
  const designImages = (await Promise.all([...views].map(async ([view, src]) => ({ view, data: await toJpeg(sharp, src, 1536, 0.82) }))))
    .filter(item => item.data)
  if (!designImages.length) return null

  const photos = (Array.isArray(order.images) ? order.images : [])
    .filter(photo => typeof photo === 'string' && photo && !VIDEO.test(photo)).slice(0, MAX_PHOTOS)
  const [side, quality] = photos.length <= 2 ? [1536, 0.82] : [1280, 0.8]
  const unclassifiedImages = (await Promise.all(photos.map(photo => toJpeg(sharp, photo, side, quality)))).filter(Boolean)

  // الملخص: نفس summaryTexts في الموقع.
  const summary = []
  const source = []
  for (const note of Array.isArray(order.design_summary_notes) ? order.design_summary_notes : []) {
    if (note?.transcription === '') continue
    const text = String(note?.transcription || note?.sourceTranscription || '').trim()
    if (!text) continue
    summary.push(text)
    const raw = typeof note?.sourceTranscription === 'string' ? note.sourceTranscription.trim() : ''
    if (raw && raw !== text) source.push(raw)
  }

  return {
    designImages, fabricImage: null, referenceImages: [], unclassifiedImages,
    summary: summary.join('\n'), sourceSummary: source.join('\n'),
    fabric: String(order.fabric || '').trim().slice(0, 300), notes: '', capturedAt: Date.now(), orderId: order.id,
    meta: { quickPhotos: photos, ...(regen && { regen: true }) },
  }
}
