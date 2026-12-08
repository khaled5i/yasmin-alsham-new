/**
 * إرسال إشعار جوال لعامل واحد (تذكيرات البروفا الثانية والتعديلات) — 8 ديسمبر 2026.
 * نفس مفاتيح VAPID ونفس جدول staff_push_subscriptions الخاص بطلبات المتجر، لكن الإرسال هنا
 * لمستخدم محدد فقط (لا يمر بفلتر «صلاحية طلبات المتجر»)، والمتجر لا يرسل للعامل لأن فلتره
 * يستبعد من لا يملك تلك الصلاحية.
 */

import webpush from 'web-push'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isStaffPushConfigured } from '@/lib/server/fabric-store/staff-push'

export interface WorkerPushPayload {
  title: string
  body: string
  url: string
  tag?: string
  /** اتجاه النص في الإشعار (الهندية ltr) */
  dir?: 'rtl' | 'ltr'
  lang?: string
}

export function isWorkerPushConfigured(): boolean {
  return isStaffPushConfigured()
}

export async function sendWorkerPush(
  client: SupabaseClient,
  userId: string,
  payload: WorkerPushPayload,
): Promise<{ sent: number; failed: number }> {
  const result = { sent: 0, failed: 0 }
  if (!isStaffPushConfigured()) return result

  const { data: user } = await client.from('users').select('is_active').eq('id', userId).maybeSingle()
  if (!user?.is_active) return result

  const { data: subscriptions, error } = await client
    .from('staff_push_subscriptions')
    .select('id, endpoint, p256dh, auth')
    .eq('user_id', userId)
  if (error || !subscriptions?.length) return result

  const body = JSON.stringify({ kind: 'worker', ...payload })
  await Promise.all(subscriptions.map(async sub => {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        body,
        { TTL: 6 * 3600, urgency: 'high', timeout: 8000 },
      )
      result.sent++
      await client.from('staff_push_subscriptions').update({ last_success_at: new Date().toISOString() }).eq('id', sub.id)
    } catch (err) {
      result.failed++
      const status = (err as { statusCode?: number }).statusCode
      if (status === 404 || status === 410) {
        await client.from('staff_push_subscriptions').delete().eq('id', sub.id)
      } else {
        console.error('worker push: send failed:', status ?? '', (err as Error).message)
      }
    }
  }))
  return result
}
