import { NextRequest, NextResponse } from 'next/server'
import { getStaffServiceClient, requireStaffPermission } from '@/lib/server/api-auth'
import { DRESS_JOBS_TABLE, isUuid, jobImages, readBridgeState } from '@/lib/server/dress-image-jobs'

export const dynamic = 'force-dynamic'

const noStore = { 'Cache-Control': 'no-store' }

async function loadOwnJob(request: NextRequest, params: Promise<{ id: string }>) {
  const auth = await requireStaffPermission(request, 'orders.create')
  if (!auth.ok) return { response: auth.response }
  const client = getStaffServiceClient()
  if (!client) return { response: NextResponse.json({ error: 'الخدمة غير مهيأة على الخادم' }, { status: 503 }) }
  const { id } = await params
  if (!isUuid(id)) return { response: NextResponse.json({ error: 'طلب غير صالح' }, { status: 400 }) }
  const { data: job } = await client.from(DRESS_JOBS_TABLE)
    .select('id, status, stage, image_url, error, prompt_engine, image_engine, created_at, requested_by, input_meta')
    .eq('id', id).maybeSingle()
  if (!job || (job.requested_by !== auth.staff.userId && auth.staff.role !== 'admin')) {
    return { response: NextResponse.json({ error: 'غير موجود' }, { status: 404 }) }
  }
  return { client, job }
}

/** حالة المهمة للنافذة (تُسأل كل بضع ثوانٍ). */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const loaded = await loadOwnJob(request, params)
  if ('response' in loaded) return loaded.response
  const { client, job } = loaded
  const active = job.status === 'pending' || job.status === 'processing'
  const [bridge, ahead] = await Promise.all([
    active ? readBridgeState(client) : Promise.resolve(null),
    job.status === 'pending'
      ? client.from(DRESS_JOBS_TABLE).select('id', { count: 'exact', head: true })
        .eq('status', 'pending').lt('created_at', job.created_at).then(result => result.count ?? 0)
      : Promise.resolve(0),
  ])
  return NextResponse.json({
    status: job.status,
    stage: job.stage,
    imageUrl: job.image_url,
    // كل محرّك رسم (Codex، Grok…) يعيد صورة؛ الأولى هي الأساسية.
    images: job.status === 'done' ? jobImages(job) : [],
    error: job.error,
    promptEngine: job.prompt_engine,
    imageEngine: job.image_engine,
    bridgeOnline: bridge ? bridge.online : null,
    ahead,
  }, { headers: noStore })
}

/**
 * طلب جديد حُفظ والتوليد ما زال جاريًا (أو انتهى أثناء الحفظ): تُربط المهمة بالطلب فتصل صورتها إليه بدل أن تضيع.
 * المهمة الجارية: الجسر يقرأ رقم الطلب حين ينتهي فيضيف الصور والتصميم النهائي.
 * المهمة المنتهية: تُضاف صورها هنا، ويكمل الجسر التصميم النهائي (stage = 'attach').
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const loaded = await loadOwnJob(request, params)
  if ('response' in loaded) return loaded.response
  const { client, job } = loaded
  const body = await request.json().catch(() => null) as { orderId?: unknown } | null
  const orderId = body?.orderId
  if (!isUuid(orderId)) return NextResponse.json({ error: 'طلب غير صالح' }, { status: 400 })
  const { data: order } = await client.from('orders').select('id').eq('id', orderId).maybeSingle()
  if (!order) return NextResponse.json({ error: 'الطلب غير موجود' }, { status: 404 })

  // لا تنتقل مهمة مربوطة بطلب إلى طلب آخر.
  const { data: linked, error } = await client.from(DRESS_JOBS_TABLE)
    .update({ order_id: orderId })
    .eq('id', job.id).is('order_id', null)
    .select('status, image_url, input_meta').maybeSingle()
  if (error) return NextResponse.json({ error: 'تعذّر ربط الصورة بالطلب' }, { status: 500 })
  if (!linked) {
    const { data: current } = await client.from(DRESS_JOBS_TABLE).select('order_id').eq('id', job.id).maybeSingle()
    return current?.order_id === orderId
      ? NextResponse.json({ ok: true }, { headers: noStore })
      : NextResponse.json({ error: 'المهمة مربوطة بطلب آخر' }, { status: 409 })
  }

  if (linked.status === 'done') {
    for (const image of jobImages(linked)) {
      const { error: appendError } = await client.rpc('ai_dress_job_append_image', { p_order_id: orderId, p_url: image.url })
      if (appendError) return NextResponse.json({ error: 'تعذّر إضافة الصورة إلى الطلب' }, { status: 500 })
    }
    const meta = (linked.input_meta ?? {}) as { edit?: unknown }
    if (meta.edit !== true) {
      await client.from(DRESS_JOBS_TABLE).update({ stage: 'attach' }).eq('id', job.id).eq('status', 'done')
    }
  }
  return NextResponse.json({ ok: true }, { headers: noStore })
}

/** إلغاء مهمة لم تنتهِ (مثلًا عند التحويل إلى التوليد المدفوع). */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const loaded = await loadOwnJob(request, params)
  if ('response' in loaded) return loaded.response
  const { client, job } = loaded
  if (job.status === 'pending' || job.status === 'processing') {
    await client.from(DRESS_JOBS_TABLE)
      .update({ status: 'cancelled', input: null, finished_at: new Date().toISOString() })
      .eq('id', job.id).in('status', ['pending', 'processing'])
  }
  return NextResponse.json({ ok: true }, { headers: noStore })
}
