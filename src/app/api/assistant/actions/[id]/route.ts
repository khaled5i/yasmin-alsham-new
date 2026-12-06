import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getStaffServiceClient, requireActiveStaff } from '@/lib/server/api-auth'
import { ASSISTANT_ACTIONS_TABLE, canUseAssistant } from '@/lib/assistant/chat'
import { executeAction, PAYROLL_ACTION_KINDS } from '@/lib/assistant/actions'

/**
 * قرار المدير على إجراء اقترحه المساعد: POST { decision: 'execute' | 'reject' }.
 *
 * هنا فقط تُعدَّل بيانات النظام بطلب من المساعد: بعد التحقق من جلسة المدير الأكبر، وأن الاقتراح له،
 * وأنه لم يُقرَّر بعد. الحجز ذرّي (decided_at) فلا تنفّذ ضغطتان الإجراء مرتين. يُحفظ ما كان قبل التغيير.
 * الرواتب تُنفَّذ بجلسة المدير نفسه (رمزه في الطلب)، فتطبّق دوال الرواتب فحص «مدير» كما من صفحة الرواتب.
 */

/** عميل يحمل رمز المدير: auth.uid() داخل القاعدة = المدير. */
function sessionClient(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim()
  if (!url || !anonKey || !token) return null
  return createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  })
}

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response
  if (!canUseAssistant(auth.staff.role)) return reply({ error: 'تنفيذ إجراءات المساعد للمدير الأكبر فقط.' }, 403)
  const db = getStaffServiceClient()
  if (!db) return reply({ error: 'خطأ في إعدادات الخادم' }, 500)

  const { id } = await params
  if (!UUID.test(id)) return reply({ error: 'إجراء غير صحيح.' }, 400)
  const body = await request.json().catch(() => null) as { decision?: unknown } | null
  const decision = body?.decision
  if (decision !== 'execute' && decision !== 'reject') return reply({ error: 'قرار غير صحيح.' }, 400)

  const now = new Date().toISOString()
  const { data: claimed, error: claimError } = await db.from(ASSISTANT_ACTIONS_TABLE)
    .update({ decided_at: now, decided_by: auth.staff.userId, ...(decision === 'reject' ? { status: 'rejected' } : {}) })
    .eq('id', id).eq('user_id', auth.staff.userId).eq('status', 'proposed').is('decided_at', null)
    .select('id, kind, params, summary')
  if (claimError) {
    console.error('assistant action:', claimError.message)
    return reply({ error: 'تعذر تسجيل القرار.' }, 500)
  }
  const action = claimed?.[0]
  if (!action) return reply({ error: 'هذا الإجراء قُرّر من قبل أو غير موجود.' }, 409)
  if (decision === 'reject') return reply({ action: { id, status: 'rejected', result: null } })

  const userClient = PAYROLL_ACTION_KINDS.includes(action.kind) ? sessionClient(request) : null
  const outcome = await executeAction(db, action.kind, { ...((action.params ?? {}) as Record<string, unknown>), created_by: auth.staff.userId }, userClient)
  const patch = outcome.ok
    ? { status: 'executed', result: outcome.value.message, before: outcome.value.before }
    : { status: 'failed', result: outcome.error }
  const { error: saveError } = await db.from(ASSISTANT_ACTIONS_TABLE).update(patch).eq('id', id)
  if (saveError) console.error('assistant action: saving outcome failed:', saveError.message)
  return reply({ action: { id, status: patch.status, result: patch.result } })
}
