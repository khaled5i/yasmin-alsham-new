import { NextRequest, NextResponse } from 'next/server'
import { getStaffServiceClient, requireActiveStaff, requireStaffPermission, staffHasPermission } from '@/lib/server/api-auth'
import { parseDressEditInput, parseDressImageInput, type DressImageInput } from '@/lib/server/dress-image'
import { buildEditInputMeta, buildInputMeta, DRESS_JOBS_TABLE, NOT_QUEUED, orderIdFrom, QUEUED_STAGE, readBridgeState } from '@/lib/server/dress-image-jobs'

export const dynamic = 'force-dynamic'

// التوليد عبر جسر كمبيوتر المالك (اشتراكاته) متاح لمن يملك «إضافة طلب جديد» فقط —
// قرار المالك 2026-11-28: كل الحسابات الإدارية حساباته، والموظفون لا يملكون هذه الصلاحية.
const BRIDGE_PERMISSION = 'orders.create' as const
const noStore = { 'Cache-Control': 'no-store' }
const STALE_JOB_MS = 15 * 60_000

/** حالة الجسر للنافذة: متصل؟ ومسموح لهذا الحساب؟ */
export async function GET(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response
  const client = getStaffServiceClient()
  if (!client) return NextResponse.json({ online: false, allowed: false }, { headers: noStore })
  const [allowed, state] = await Promise.all([
    staffHasPermission(auth.staff.userId, auth.staff.role, BRIDGE_PERMISSION),
    readBridgeState(client),
  ])
  return NextResponse.json({ ...state, allowed }, { headers: noStore })
}

/** ينشئ مهمة توليد يستلمها الجسر. */
export async function POST(request: NextRequest) {
  const auth = await requireStaffPermission(request, BRIDGE_PERMISSION)
  if (!auth.ok) return auth.response
  const client = getStaffServiceClient()
  if (!client) return NextResponse.json({ error: 'الخدمة غير مهيأة على الخادم' }, { status: 503 })

  const body = await request.json().catch(() => null)
  // kind: 'edit' = «تعديل بالذكاء الاصطناعي» على صورة مولّدة (الجسر يميّزها بالحقل نفسه).
  const edit = parseDressEditInput(body)
  const input = edit ?? parseDressImageInput(body)
  if (!input) {
    const isEdit = !!body && typeof body === 'object' && (body as { kind?: unknown }).kind === 'edit'
    return NextResponse.json({ error: isEdit
      ? 'بيانات التعديل غير صالحة؛ اكتبي أو سجّلي المطلوب تعديله'
      : 'بيانات التصميم غير صالحة؛ تأكدي من وجود رسم الأمام أو الخلف' }, { status: 400 })
  }

  const bridge = await readBridgeState(client)
  // التوليد التلقائي والإعادة عند الحفظ (queue: true) والكمبيوتر طافي: المهمة تنتظر بالدور (stage = 'queued')
  // ويرسمها الجسر أول ما يشتغل، وتنضاف للطلب لحالها (قرار المالك 2026-12-17: 7 طلبات ضاعت يوم 16 والكمبيوتر طافي).
  // التعديل بالذكاء الاصطناعي ما بينحط بالدور: الموظفة بتستنى نتيجته.
  const wantsQueue = !edit && !!body && typeof body === 'object' && (body as { queue?: unknown }).queue === true
  if (!bridge.online && !wantsQueue) {
    return NextResponse.json({ error: 'الكمبيوتر غير متصل الآن', bridgeOffline: true }, { status: 409 })
  }
  const queued = !bridge.online

  // مهمة عالقة (انطفأ الكمبيوتر أثناءها) لا تمنع الحساب من طلب جديد. مهام الدور مستثناة: بتستنى الكمبيوتر عن قصد.
  await client.from(DRESS_JOBS_TABLE)
    .update({ status: 'failed', error: 'انتهت المهلة دون رد من الكمبيوتر', input: null, finished_at: new Date().toISOString() })
    .eq('requested_by', auth.staff.userId).in('status', ['pending', 'processing'])
    .or(NOT_QUEUED)
    .lt('created_at', new Date(Date.now() - STALE_JOB_MS).toISOString())

  // مهمة واحدة في الطابور لكل حساب: الضغط المتكرر لا يستهلك حدود الاشتراك. مهام الدور ما بتنعد
  // (الاستقبال بيضيف كذا طلب والكمبيوتر طافي، وكل طلب إله مهمته).
  const { count } = await client.from(DRESS_JOBS_TABLE).select('id', { count: 'exact', head: true })
    .eq('requested_by', auth.staff.userId).in('status', ['pending', 'processing'])
    .or(NOT_QUEUED)
  if (!queued && (count ?? 0) > 0) {
    return NextResponse.json({ error: 'هناك صورة قيد التوليد على الكمبيوتر؛ انتظري انتهاءها' }, { status: 429 })
  }

  const { data, error } = await client.from(DRESS_JOBS_TABLE).insert({
    order_id: orderIdFrom(body),
    requested_by: auth.staff.userId,
    via: 'bridge',
    status: 'pending',
    ...(queued && { stage: QUEUED_STAGE }),
    input,
    input_meta: edit ? buildEditInputMeta(body, edit) : { ...buildInputMeta(body, input as DressImageInput), ...(queued && { queued: true }) },
  }).select('id').single()
  if (error || !data) {
    console.error('dress-image-jobs: insert failed', error?.code ?? error?.message)
    return NextResponse.json({ error: 'تعذّر إرسال الطلب إلى الكمبيوتر' }, { status: 502 })
  }
  return NextResponse.json({ jobId: data.id, queued }, { headers: noStore })
}
