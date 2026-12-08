/**
 * إشعارات جوال العامل (تذكيرات البروفا الثانية والتعديلات) — 8 ديسمبر 2026.
 * نفس عامل الخدمة ونفس جدول الاشتراكات الذي يستخدمه المدير لطلبات المتجر
 * (staff_push_subscriptions)؛ يختلف فقط مسار الاشتراك ومن يحق له.
 * العمال يفتحون النظام من Chrome على أندرويد ⇒ Web Push يعمل مباشرة.
 */

import { supabase } from '@/lib/supabase'
import { getStaffPushState, registerStaffPushWorker, type StaffPushState } from '@/lib/fabric-store/staff-push-client'

export type WorkerPushState = StaffPushState

const VAPID_PUBLIC_KEY = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? '').trim()

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(padded)
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

async function workerPushApi(body: Record<string, unknown>): Promise<void> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('session-expired')
  const response = await fetch('/api/worker/push/', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.ok) throw new Error(data?.code || 'request-failed')
}

export async function getWorkerPushState(): Promise<WorkerPushState> {
  return getStaffPushState()
}

/**
 * يطلب الإذن ويشترك. إن كان العامل قد رفض سابقاً («Block») فالمتصفح لا يعرض السؤال ثانية:
 * النتيجة 'denied' وتعرض الواجهة خطوات إعادة السماح من إعدادات الموقع.
 */
export async function enableWorkerPush(): Promise<WorkerPushState> {
  if (!VAPID_PUBLIC_KEY) return 'not-configured'
  const permission = await Notification.requestPermission()
  if (permission === 'denied') return 'denied'
  if (permission !== 'granted') return 'off'
  const registration = await registerStaffPushWorker()
  if (!registration) return 'unsupported'
  await navigator.serviceWorker.ready
  let subscription = await registration.pushManager.getSubscription()
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    })
  }
  await workerPushApi({ action: 'subscribe', subscription: subscription.toJSON() })
  return 'on'
}

/** يعيد ربط الاشتراك الموجود بحساب العامل الحالي (جهاز مشترك أو تسجيل دخول جديد). صامت. */
export async function refreshWorkerPushSubscription(): Promise<void> {
  try {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator) || Notification.permission !== 'granted') return
    const registration = await navigator.serviceWorker.getRegistration('/')
    const subscription = await registration?.pushManager.getSubscription()
    if (subscription) await workerPushApi({ action: 'subscribe', subscription: subscription.toJSON() })
  } catch {
    // صامت: البانر يعرض الحالة الحقيقية
  }
}

export async function sendWorkerPushTest(): Promise<void> {
  await workerPushApi({ action: 'test' })
}
