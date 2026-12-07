import { NextRequest, NextResponse } from 'next/server'
import { getStaffServiceClient, requireActiveStaff } from '@/lib/server/api-auth'
import { ASSISTANT_ACTIONS_TABLE, ASSISTANT_MESSAGES_TABLE, canUseAssistant } from '@/lib/assistant/chat'
import { riyadhNow } from '@/lib/assistant/daily-report'
import { replySummary } from '@/lib/assistant/calls'

/**
 * شارة فقاعة الجوال (android/assistantbubble) كل بضع دقائق، أرقام خفيفة بلا ذكاء اصطناعي:
 * proposals: إجراءات اقترحها المساعد ولم يقرر فيها المدير بعد
 * proofsToday: بروفات اليوم (توقيت الرياض) لطلبات غير مسلّمة
 * digest: آخر «تحليل مكالمات الأسبوع» جاهز، ليُنبَّه عليه مرة واحدة
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

export async function GET(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response
  if (!canUseAssistant(auth.staff.role)) return reply({ error: 'المساعد متاح للمدير الأكبر فقط.' }, 403)
  const db = getStaffServiceClient()
  if (!db) return reply({ error: 'خطأ في إعدادات الخادم' }, 500)
  const today = riyadhNow().date
  try {
    const [proposals, proofs, digest] = await Promise.all([
      db.from(ASSISTANT_ACTIONS_TABLE).select('id', { count: 'exact', head: true })
        .eq('user_id', auth.staff.userId).eq('status', 'proposed')
        .gte('created_at', new Date(Date.now() - 7 * 86_400_000).toISOString()),
      db.from('orders').select('id', { count: 'exact', head: true })
        .not('status', 'in', '(delivered,cancelled)')
        .is('deleted_at', null)
        .or(`proof_delivery_date.eq.${today},second_proof_date.eq.${today}`),
      db.from(ASSISTANT_MESSAGES_TABLE).select('id, conversation_id, status, finished_at')
        .eq('user_id', auth.staff.userId).eq('role', 'user').not('meta->digest', 'is', null).eq('status', 'done')
        .order('created_at', { ascending: false }).limit(1).maybeSingle(),
    ])
    if (proposals.error) throw new Error(proposals.error.message)
    if (proofs.error) throw new Error(proofs.error.message)
    let digestView: { conversationId: string; createdAt: string; preview: string | null } | null = null
    if (digest.data) {
      const { data: answer } = await db.from(ASSISTANT_MESSAGES_TABLE).select('content, created_at')
        .eq('conversation_id', digest.data.conversation_id).eq('role', 'assistant')
        .order('created_at', { ascending: false }).limit(1).maybeSingle()
      if (answer) digestView = { conversationId: digest.data.conversation_id, createdAt: answer.created_at, preview: replySummary(answer.content, 160) }
    }
    return reply({ proposals: proposals.count ?? 0, proofsToday: proofs.count ?? 0, digest: digestView })
  } catch (error) {
    console.error('assistant badge:', (error as Error).message)
    return reply({ error: 'تعذر تحميل الشارة.' }, 500)
  }
}
