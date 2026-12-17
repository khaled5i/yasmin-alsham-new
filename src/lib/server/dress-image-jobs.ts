// مهام توليد صورة الفستان عبر جسر كمبيوتر المالك، وسجلّ كل توليد (جسر أو API).
// الجداول: ai_dress_jobs و ai_bridge_status (migration 20261128150000). الوصول بمفتاح الخدمة فقط.
// قبل تطبيق الهجرة: الجسر يظهر «غير متصل» والتسجيل يُتجاهل بصمت، فالتوليد المدفوع يعمل كما هو.

import type { SupabaseClient } from '@supabase/supabase-js'

export const DRESS_JOBS_TABLE = 'ai_dress_jobs'
export const BRIDGE_STATUS_TABLE = 'ai_bridge_status'
export const BRIDGE_ID = 'main'
/** الجسر يرسل نبضة كل 30 ثانية؛ نعدّه متصلًا ما دامت آخر نبضة خلال 90 ثانية. */
export const BRIDGE_ONLINE_MS = 90_000
/** مهمة أُنشئت والكمبيوتر طافي: تنتظر بالدور حتى يشتغل الجسر (stage يبقى 'queued' حتى يستلمها). */
export const QUEUED_STAGE = 'queued'
/** فلتر PostgREST: المهام غير المنتظرة بالدور. */
export const NOT_QUEUED = `stage.is.null,stage.neq.${QUEUED_STAGE}`

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

export interface BridgeState {
  online: boolean
  lastSeen: string | null
  /** ما يستطيعه الجسر الآن (يرسلها مع النبضة): كاتب الوصف ورسّام الصورة. */
  promptEngines: string[]
  imageEngine: string | null
  /** محرّكات الرسم التي تعمل لكل طلب (codex، grok…)؛ كل واحد يعيد صورة. */
  drawEngines: string[]
}

const strings = (value: unknown) => Array.isArray(value) ? value.filter((e): e is string => typeof e === 'string') : []

export async function readBridgeState(client: SupabaseClient): Promise<BridgeState> {
  const offline: BridgeState = { online: false, lastSeen: null, promptEngines: [], imageEngine: null, drawEngines: [] }
  const { data, error } = await client.from(BRIDGE_STATUS_TABLE).select('last_seen, info').eq('id', BRIDGE_ID).maybeSingle()
  if (error || !data?.last_seen) return offline
  const info = (data.info ?? {}) as { promptEngines?: unknown; imageEngine?: unknown; drawEngines?: unknown }
  const promptEngines = strings(info.promptEngines)
  const imageEngine = typeof info.imageEngine === 'string' ? info.imageEngine : null
  const drawEngines = strings(info.drawEngines)
  const fresh = Date.now() - new Date(data.last_seen).getTime() < BRIDGE_ONLINE_MS
  return {
    online: fresh && promptEngines.length > 0 && !!imageEngine, lastSeen: data.last_seen, promptEngines, imageEngine,
    drawEngines: drawEngines.length ? drawEngines : imageEngine ? [imageEngine] : [],
  }
}

/** صور مهمة منتهية بالترتيب (الأولى الأساسية): من input_meta.images، وإلا image_url وحده. */
export function jobImages(job: { image_url: string | null; input_meta?: unknown }): { engine: string; url: string }[] {
  const meta = (job.input_meta ?? {}) as { images?: unknown }
  const list = Array.isArray(meta.images)
    ? meta.images.flatMap(item => {
      const entry = item as { engine?: unknown; url?: unknown }
      return typeof entry?.url === 'string' && /^https:\/\//.test(entry.url)
        ? [{ engine: typeof entry.engine === 'string' ? entry.engine : '', url: entry.url }] : []
    })
    : []
  if (!list.length && job.image_url) list.push({ engine: '', url: job.image_url })
  return list
}

const shortRef = (value: unknown) => {
  if (typeof value !== 'string') return null
  if (/^https?:\/\//i.test(value)) return value.slice(0, 600)
  return value.startsWith('data:') ? '(صورة محلية غير محفوظة)' : null
}

/** وصف خفيف لما أُرسل (روابط الصور المختارة وأطوال النصوص) يبقى بعد مسح الصور نفسها. */
export function buildInputMeta(body: unknown, input: { designImages: { view: string }[]; unclassifiedImages?: string[]; summary: string; notes: string; fabric: string }) {
  const meta = (body && typeof body === 'object' ? (body as Record<string, unknown>).meta : null) as Record<string, unknown> | null
  const references = Array.isArray(meta?.referencePhotos) ? meta!.referencePhotos.slice(0, 4).map(shortRef).filter(Boolean) : []
  const quickPhotos = Array.isArray(meta?.quickPhotos) ? meta!.quickPhotos.slice(0, 8).map(shortRef).filter(Boolean) : []
  return {
    views: input.designImages.map(image => image.view),
    fabricPhoto: shortRef(meta?.fabricPhoto),
    referencePhotos: references,
    // «توليد سريع»: كل الصور بلا تصنيف، والكاتب يصنّفها (تحليله محفوظ في analysis).
    ...((input.unclassifiedImages?.length ?? 0) > 0 && { quick: true, quickPhotos }),
    // إعادة توليد عند حفظ طلب جديد تغيّر قماشه أو صوره: الجسر يجعل صورتها «التصميم النهائي» بدل الأقدم ما لم يُعدَّل عليه.
    ...(meta?.regen === true && { regen: true }),
    fabric: input.fabric,
    notes: input.notes.slice(0, 2000),
    summaryChars: input.summary.length,
  }
}

/** سجلّ «تعديل بالذكاء الاصطناعي»: رابط الصورة الأصلية وطلب التعديل (بلا الصور نفسها). */
export function buildEditInputMeta(body: unknown, input: { instruction: string; scope: string; helperImages: string[]; fabric: string }) {
  const meta = (body && typeof body === 'object' ? (body as Record<string, unknown>).meta : null) as Record<string, unknown> | null
  const helpers = Array.isArray(meta?.helperPhotos) ? meta!.helperPhotos.slice(0, 3).map(shortRef).filter(Boolean) : []
  return {
    edit: true,
    sourceImage: shortRef(meta?.sourceImage),
    instruction: input.instruction.slice(0, 2000),
    scope: input.scope,
    helperPhotos: helpers,
    fabric: input.fabric,
  }
}

export function orderIdFrom(body: unknown): string | null {
  const value = body && typeof body === 'object' ? (body as Record<string, unknown>).orderId : null
  return isUuid(value) ? value : null
}

/** سجلّ توليد تمّ عبر الـ API المدفوع؛ لا يوقف شيئًا إن فشل (مثلًا قبل تطبيق الهجرة). */
export async function logApiGeneration(client: SupabaseClient, row: {
  orderId: string | null; userId: string; inputMeta: Record<string, unknown>; prompt: string; imageUrl: string
  promptEngine: string; imageEngine: string; startedAt: Date
}) {
  const { error } = await client.from(DRESS_JOBS_TABLE).insert({
    order_id: row.orderId,
    requested_by: row.userId,
    via: 'api',
    status: 'done',
    input_meta: row.inputMeta,
    prompt: row.prompt,
    prompt_engine: row.promptEngine,
    image_engine: row.imageEngine,
    image_url: row.imageUrl,
    started_at: row.startedAt.toISOString(),
    finished_at: new Date().toISOString(),
  })
  if (error) console.warn('dress-image: generation log skipped', error.code ?? error.message)
}
