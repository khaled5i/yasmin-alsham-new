import { createHmac, randomUUID } from 'crypto'

/**
 * «شاشة العرض»: تلفزيون المحل (أندرويد) عليه تطبيق displayscreen يسمع قناة Supabase Realtime (broadcast).
 * الموظفة تكبس «اعرض عالشاشة» على صورة مولّدة ⇒ الموقع يبعت رسالة موقّعة ⇒ التطبيق يعرض الصورة فوق الكاميرات.
 * بلا جدول: الرسالة لحظية، والتلفزيون المطفي ما بيفوته شي مهم.
 *
 * الأمان: اسم القناة مشتق من DISPLAY_SCREEN_SECRET، وكل رسالة موقّعة HMAC بنفس السر ومعها وقتها،
 * والتطبيق يرفض أي رسالة بلا توقيع صحيح أو برابط صورة من غير تخزين Supabase تبعنا.
 * نفس السر مبني جوا التطبيق (android/displayscreen/build.gradle يقرأه من .env.local).
 */

export type DisplayScreenAction = 'show' | 'hide'

function secret() {
  const value = process.env.DISPLAY_SCREEN_SECRET ?? ''
  return value.length >= 32 ? value : null
}

export function displayScreenConfigured() {
  return !!secret() && !!process.env.NEXT_PUBLIC_SUPABASE_URL && !!process.env.SUPABASE_SERVICE_ROLE_KEY
}

const hmac = (key: string, text: string) => createHmac('sha256', key).update(text, 'utf8').digest('hex')

/** نفس الحساب بالتطبيق (Signer.topic). */
export function displayScreenTopic(key: string) {
  return `display-${hmac(key, 'yasmin-display-topic').slice(0, 24)}`
}

/** صور التصميم المولّدة فقط: روابط عامة من تخزين مشروعنا. */
export function isDisplayableImage(url: unknown): url is string {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL
  return typeof url === 'string' && !!base && url.length < 1000
    && url.startsWith(`${base.replace(/\/+$/, '')}/storage/v1/object/public/`)
}

/** يبعت أمر العرض أو الإخفاء للتلفزيون. يرمي خطأ إذا رفض Supabase الإرسال. */
export async function sendToDisplayScreen(action: DisplayScreenAction, url?: string) {
  const key = secret()
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, '')
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key || !base || !serviceKey) throw new Error('display screen not configured')
  const data = JSON.stringify({ action, id: randomUUID(), url: action === 'show' ? url : null, ts: Date.now() })
  const response = await fetch(`${base}/realtime/v1/api/broadcast`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    body: JSON.stringify({
      messages: [{ topic: displayScreenTopic(key), event: 'screen', payload: { data, sig: hmac(key, data) }, private: false }],
    }),
  })
  if (!response.ok) throw new Error(`broadcast ${response.status}: ${(await response.text().catch(() => '')).slice(0, 200)}`)
}
