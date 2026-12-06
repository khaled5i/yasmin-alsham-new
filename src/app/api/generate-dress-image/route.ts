import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { requirePaidStaff } from '@/lib/server/staff-ai-access'
import { getStaffServiceClient, staffHasPermission } from '@/lib/server/api-auth'
import { DRESS_IMAGE_MODEL, DRESS_PROMPT_MODEL, DressImageError, generateDressImage, parseDressEditInput, parseDressImageInput, type DressImageInput } from '@/lib/server/dress-image'
import { buildEditInputMeta, buildInputMeta, logApiGeneration, orderIdFrom } from '@/lib/server/dress-image-jobs'
import { dressImageMeta, dressImageNameSuffix } from '@/lib/dress-image-meta'

// Sol (~20ث) ثم نموذج الصور (~30ث، وقد يتجاوز الدقيقة) — أطول بكثير من الافتراضي القديم.
export const maxDuration = 300

const BUCKET = 'order-images'

export async function POST(request: NextRequest) {
  const access = await requirePaidStaff(request, 'generate-design-image')
  if (!access.ok) return access.response
  // الصورة تُحفظ في الطلب: لمن يضيف الطلبات أو يعدّلها فقط.
  if (!await staffHasPermission(access.staff.userId, access.staff.role, ['orders.create', 'orders.edit'])) {
    return NextResponse.json({ error: 'غير مسموح - لا تملك صلاحية هذا الإجراء' }, { status: 403 })
  }

  const apiKey = process.env.OPENROUTER_API_KEY
  const storage = getStaffServiceClient()
  if (!apiKey || !storage) {
    return NextResponse.json({ error: 'الخدمة غير مهيأة على الخادم' }, { status: 503 })
  }

  const body = await request.json().catch(() => null)
  // kind: 'edit' = «تعديل بالذكاء الاصطناعي» على صورة مولّدة؛ غير ذلك توليد من التصميم.
  const edit = parseDressEditInput(body)
  const input = edit ?? parseDressImageInput(body)
  if (!input) {
    const isEdit = !!body && typeof body === 'object' && (body as { kind?: unknown }).kind === 'edit'
    return NextResponse.json({ error: isEdit
      ? 'بيانات التعديل غير صالحة؛ اكتبي أو سجّلي المطلوب تعديله'
      : 'بيانات التصميم غير صالحة؛ تأكدي من وجود رسم الأمام أو الخلف' }, { status: 400 })
  }

  const startedAt = new Date()
  try {
    const { image: jpeg, prompt, analysis, useImages, approxFabric } = await generateDressImage(input, apiKey, request.signal)
    const month = new Date().toISOString().slice(0, 7)
    // اسم الملف يحمل لحظة قراءة التصميم وعلامة «بلا صورة قماش» (src/lib/dress-image-meta.ts).
    // التعديل بالذكاء الاصطناعي: وقته وقت الطلب، ويرث علامة القماش من صورته الأصلية.
    const sourceImage = (body as { meta?: { sourceImage?: unknown } } | null)?.meta?.sourceImage
    const suffix = dressImageNameSuffix(edit
      ? { capturedAt: startedAt.getTime(), approxFabric: dressImageMeta(typeof sourceImage === 'string' ? sourceImage : null).approxFabric }
      : { capturedAt: (input as DressImageInput).capturedAt ?? startedAt.getTime(), approxFabric })
    const { data, error } = await storage.storage
      .from(BUCKET)
      .upload(`ai-dress/${month}/${randomUUID()}${suffix}.jpg`, jpeg, { contentType: 'image/jpeg', upsert: false })
    if (error || !data) {
      console.error('generate-dress-image: storage upload failed', error?.message)
      return NextResponse.json({ error: 'تم توليد الصورة لكن تعذّر حفظها؛ أعيدي المحاولة' }, { status: 502 })
    }
    const { data: url } = storage.storage.from(BUCKET).getPublicUrl(data.path)
    // سجلّ للتشخيص: الوصف الذي كتبه Sol والصور المختارة.
    await logApiGeneration(storage, {
      orderId: orderIdFrom(body), userId: access.staff.userId,
      inputMeta: { ...(edit ? buildEditInputMeta(body, edit) : buildInputMeta(body, input as DressImageInput)), analysis, useImages, approxFabric },
      prompt, imageUrl: url.publicUrl, promptEngine: DRESS_PROMPT_MODEL, imageEngine: DRESS_IMAGE_MODEL, startedAt,
    })
    return NextResponse.json({ imageUrl: url.publicUrl })
  } catch (error) {
    if (error instanceof DressImageError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    if (request.signal.aborted) return NextResponse.json({ error: 'أُلغي الطلب' }, { status: 499 })
    console.error('generate-dress-image: unexpected failure', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'تعذّر توليد صورة الفستان؛ أعيدي المحاولة' }, { status: 502 })
  }
}
