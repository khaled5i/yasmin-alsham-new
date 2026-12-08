import { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireActiveStaff, getStaffServiceClient } from '@/lib/server/api-auth'
import { errorResponse, jsonResponse } from '@/lib/server/fabric-store/http'
import { isWorkerPushConfigured, sendWorkerPush } from '@/lib/server/worker-push'
import { workerPushText } from '@/lib/worker-tasks'

export const dynamic = 'force-dynamic'

/**
 * اشتراك جوال العامل في التذكيرات (أي موظف نشط؛ الخياط والشكّاك أساساً).
 * POST { action: 'subscribe', subscription } · { action: 'unsubscribe', endpoint } · { action: 'test' }
 */
const schema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('subscribe'),
    subscription: z.object({
      endpoint: z.string().url().max(1000).startsWith('https://'),
      keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(4).max(100) }),
    }),
  }),
  z.object({ action: z.literal('unsubscribe'), endpoint: z.string().max(1000) }),
  z.object({ action: z.literal('test') }),
])

export async function POST(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response
  const userId = auth.staff.userId
  const client = getStaffServiceClient()
  if (!client) return errorResponse(500, 'server', 'server not configured')
  if (!isWorkerPushConfigured()) return errorResponse(503, 'not-configured', 'push not configured')

  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return errorResponse(400, 'bad-request', 'bad request')
  const body = parsed.data

  if (body.action === 'subscribe') {
    // الجهاز المشترك ينتقل لآخر من سجّل الدخول عليه (endpoint فريد)
    const { error } = await client.from('staff_push_subscriptions').upsert({
      user_id: userId,
      endpoint: body.subscription.endpoint,
      p256dh: body.subscription.keys.p256dh,
      auth: body.subscription.keys.auth,
      user_agent: (request.headers.get('user-agent') ?? '').slice(0, 300) || null,
    }, { onConflict: 'endpoint' })
    if (error) {
      console.error('worker push: subscribe failed:', error.message)
      return errorResponse(503, 'unavailable', 'could not save subscription')
    }
    return jsonResponse({ ok: true })
  }

  if (body.action === 'unsubscribe') {
    await client.from('staff_push_subscriptions').delete().eq('endpoint', body.endpoint).eq('user_id', userId)
    return jsonResponse({ ok: true })
  }

  const result = await sendWorkerPush(client, userId, { ...workerPushText.test(), url: '/dashboard/worker/', tag: 'worker-test' })
  if (!result.sent) return errorResponse(409, 'not-sent', 'not sent')
  return jsonResponse({ ok: true, sent: result.sent })
}
