import { NextRequest, NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isAuthorizedCron } from '@/lib/server/fabric-store/payment-context'
import { getStaffServiceClient } from '@/lib/server/api-auth'
import { isWorkerPushConfigured, sendWorkerPush, type WorkerPushPayload } from '@/lib/server/worker-push'
import {
  OPEN_ALTERATION_REMINDER_DAYS,
  isOpenWorkerAlteration,
  riyadhDateKey,
  riyadhHour,
  secondProofDateOf,
  workerPushText,
  type WorkerTaskAlteration,
  type WorkerTaskOrder,
} from '@/lib/worker-tasks'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * تذكيرات جوال العامل — Vercel Cron كل 10 دقائق (vercel.json)، محمي بـ CRON_SECRET.
 *
 * 1. تعديل جديد يحتاج زر «انتهى التعديل» ⇒ إشعار فوري لعامل الطلب (مرة لكل تعديل).
 * 2. يوم البروفا الثانية والعامل لم يضغط الزر ⇒ الساعة 12 الظهر و4 العصر (قرار المالك: يوم الموعد فقط).
 * 3. تعديلات مفتوحة منذ يومين+ ⇒ مرة يومياً الساعة 12.
 * 4. يوم تسليم الفستان ولم يُنهَ ⇒ مرة واحدة الساعة 12 (قليلة — العمال ملتزمون بزر الإنهاء).
 * 5. مدير الورشة حاول اختبار بروفا ثانية لم يعلّمها الخياط جاهزة (quality_test_blocks) ⇒ إشعار
 *    لخياط الطلب خلال دقائق، مرة لكل محاولة مسجّلة (والمحاولات نفسها لا تتكرر قبل 30 دقيقة).
 *
 * كل إشعار يُحجز أولاً في worker_reminder_log (فريد) ثم يُرسل، فالتكرار لا يكرر الإشعار.
 * لا إشعارات خارج 10 صباحاً – 10 مساءً بتوقيت الرياض.
 */
const SLOT_HOURS = [12, 16] as const
const QUIET_BEFORE = 10
const QUIET_AFTER = 22
const NEW_ALTERATION_WINDOW_MS = 12 * 3600_000
const BLOCKED_TEST_WINDOW_MS = 2 * 3600_000

type Kind = 'new_alteration' | 'second_proof_day' | 'open_alterations' | 'dress_due' | 'second_proof_requested'

async function reserve(client: SupabaseClient, userId: string, kind: Kind, refKey: string): Promise<boolean> {
  const { error } = await client.from('worker_reminder_log').insert({ user_id: userId, kind, ref_key: refKey, sent_count: 0 })
  if (!error) return true
  if (error.code !== '23505') console.error('worker reminders: reserve failed:', error.message)
  return false
}

async function push(client: SupabaseClient, userId: string, kind: Kind, refKey: string, payload: Omit<WorkerPushPayload, 'url'>, url = '/dashboard/orders/') {
  if (!(await reserve(client, userId, kind, refKey))) return 0
  const result = await sendWorkerPush(client, userId, { ...payload, url, tag: `worker-${kind}` })
  await client.from('worker_reminder_log').update({ sent_count: result.sent })
    .eq('user_id', userId).eq('kind', kind).eq('ref_key', refKey)
  return result.sent
}

export async function GET(request: NextRequest) {
  if (!isAuthorizedCron(request)) return NextResponse.json({ ok: false }, { status: 401 })
  const client = getStaffServiceClient()
  if (!client || !isWorkerPushConfigured()) return NextResponse.json({ ok: true, skipped: 'not-configured' })

  const now = new Date()
  const hour = riyadhHour(now)
  if (hour < QUIET_BEFORE || hour >= QUIET_AFTER) return NextResponse.json({ ok: true, skipped: 'quiet-hours' })
  const today = riyadhDateKey(now)
  const slot = [...SLOT_HOURS].reverse().find(h => hour >= h) ?? null

  // من عنده جهاز مشترك فقط يستحق الحساب
  const { data: subs, error: subsError } = await client.from('staff_push_subscriptions').select('user_id')
  if (subsError) return NextResponse.json({ ok: false, error: 'subscriptions' }, { status: 500 })
  const subscribedUsers = new Set((subs ?? []).map(s => s.user_id as string))
  if (!subscribedUsers.size) return NextResponse.json({ ok: true, sent: 0 })

  const { data: workers } = await client.from('workers').select('id, user_id, worker_type').in('user_id', [...subscribedUsers])
  const userByWorker = new Map<string, string>()
  for (const w of workers ?? []) if (w.worker_type === 'tailor') userByWorker.set(w.id as string, w.user_id as string)
  if (!userByWorker.size) return NextResponse.json({ ok: true, sent: 0 })
  const workerIds = [...userByWorker.keys()]

  let sent = 0

  // --- التعديلات (جديدة + مفتوحة) --------------------------------------------------
  const since = new Date(now.getTime() - 120 * 86_400_000).toISOString()
  const { data: altRows, error: altError } = await client
    .from('alterations')
    .select('id, alteration_type, created_at, status, worker_done_at, worker_done_tracked, original_order_id, orders!alterations_original_order_id_fkey!inner(id, worker_id, status, client_name, order_number, worker_completed_at, deleted_at)')
    .is('worker_done_at', null)
    .eq('worker_done_tracked', true)
    .neq('status', 'cancelled')
    .gte('created_at', since)
    .in('orders.worker_id', workerIds)
  if (altError) console.error('worker reminders: alterations query failed:', altError.message)

  const openByUser = new Map<string, string[]>()
  for (const row of altRows ?? []) {
    const order = (Array.isArray(row.orders) ? row.orders[0] : row.orders) as (WorkerTaskOrder & { worker_id: string | null }) | undefined
    if (!order || order.deleted_at || !order.worker_id) continue
    const userId = userByWorker.get(order.worker_id)
    if (!userId) continue
    const alteration = row as unknown as WorkerTaskAlteration
    if (!isOpenWorkerAlteration(alteration, order)) continue

    const age = now.getTime() - Date.parse(alteration.created_at)
    if (age <= NEW_ALTERATION_WINDOW_MS) {
      sent += await push(client, userId, 'new_alteration', alteration.id, workerPushText.newAlteration(order.client_name || '', order.order_number))
    } else if (age >= OPEN_ALTERATION_REMINDER_DAYS * 86_400_000) {
      openByUser.set(userId, [...(openByUser.get(userId) ?? []), order.client_name || ''])
    }
  }
  if (slot === 12) {
    for (const [userId, clients] of openByUser) {
      sent += await push(client, userId, 'open_alterations', today, workerPushText.openAlterations(clients.length, clients))
    }
  }

  // --- البروفا الثانية + يوم التسليم ---------------------------------------------------
  if (slot !== null) {
    const { data: orderRows, error: ordersError } = await client
      .from('orders')
      .select('id, worker_id, status, client_name, order_number, due_date, has_second_proof, second_proof_completed, second_proof_date, deleted_at')
      .in('worker_id', workerIds)
      .in('status', ['pending', 'in_progress'])
      .is('deleted_at', null)
    if (ordersError) console.error('worker reminders: orders query failed:', ordersError.message)

    const proofByUser = new Map<string, string[]>()
    const dueByUser = new Map<string, string[]>()
    for (const order of (orderRows ?? []) as Array<WorkerTaskOrder & { worker_id: string }>) {
      const userId = userByWorker.get(order.worker_id)
      if (!userId) continue
      if (order.has_second_proof && !order.second_proof_completed && secondProofDateOf(order) === today) {
        proofByUser.set(userId, [...(proofByUser.get(userId) ?? []), order.client_name || ''])
      }
      if (order.due_date?.slice(0, 10) === today) {
        dueByUser.set(userId, [...(dueByUser.get(userId) ?? []), order.client_name || ''])
      }
    }
    for (const [userId, clients] of proofByUser) {
      sent += await push(client, userId, 'second_proof_day', `${today}-${slot}`, workerPushText.secondProofDay(clients))
    }
    if (slot === 12) {
      for (const [userId, clients] of dueByUser) {
        sent += await push(client, userId, 'dress_due', today, workerPushText.dressDue(clients))
      }
    }
  }

  // --- اختبار بروفا ثانية مُنع لأن الخياط لم يعلّمها جاهزة ⇒ نطلبها منه الآن -----------------
  // الجدول من هجرة quality_quick_test؛ فشل الاستعلام (هجرة غير مطبّقة) لا يوقف باقي التذكيرات.
  const { data: blockRows, error: blockError } = await client
    .from('quality_test_blocks')
    .select('id, created_at, orders!inner(id, worker_id, status, client_name, order_number, has_second_proof, second_proof_completed, deleted_at)')
    .eq('reason', 'second_proof_not_marked_ready')
    .gte('created_at', new Date(now.getTime() - BLOCKED_TEST_WINDOW_MS).toISOString())
  if (blockError) console.error('worker reminders: blocked tests query failed:', blockError.message)
  for (const row of blockRows ?? []) {
    const order = (Array.isArray(row.orders) ? row.orders[0] : row.orders) as (WorkerTaskOrder & { worker_id: string | null }) | undefined
    if (!order || order.deleted_at || !order.worker_id || order.second_proof_completed) continue
    if (order.status !== 'pending' && order.status !== 'in_progress') continue
    const userId = userByWorker.get(order.worker_id)
    if (!userId) continue
    sent += await push(client, userId, 'second_proof_requested', String(row.id), workerPushText.secondProofRequested(order.client_name || '', order.order_number))
  }

  // تنظيف السجل الأقدم من 60 يوماً
  await client.from('worker_reminder_log').delete().lt('created_at', new Date(now.getTime() - 60 * 86_400_000).toISOString())

  return NextResponse.json({ ok: true, sent })
}
