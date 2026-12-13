import { NextResponse, type NextRequest } from 'next/server'
import { getStaffServiceClient, requireActiveStaff } from '@/lib/server/api-auth'
import { APP_UPDATES_BUCKET, fullApkPath, latestPath, type AppUpdateManifest } from '@/lib/app-updates'

/**
 * «رابط تنزيل التطبيق» بصفحة «أجهزة المحل» (المدير الأكبر فقط): رابط موقّع مؤقت لملف
 * «ياسمين الشام» الكامل، لأول تركيب على تابلت/جوال. بعدها التطبيق بيحدّث حاله.
 * الملف فيه مفاتيح التطبيق، فالرابط بينتهي بعد 6 ساعات وما في رابط عام.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const LINK_SECONDS = 6 * 60 * 60
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

export async function GET(request: NextRequest) {
  const auth = await requireActiveStaff(request)
  if (!auth.ok) return auth.response
  if (auth.staff.role !== 'admin') return reply({ error: 'للمدير الأكبر فقط' }, 403)

  const db = getStaffServiceClient()
  if (!db) return reply({ error: 'الخادم غير مهيأ' }, 503)
  const storage = db.storage.from(APP_UPDATES_BUCKET)

  const { data, error } = await storage.download(latestPath('yasmin'))
  if (error || !data) return reply({ error: 'لسا ما في نسخة منشورة من التطبيق' }, 404)
  let manifest: AppUpdateManifest
  try {
    manifest = JSON.parse(await data.text()) as AppUpdateManifest
  } catch {
    return reply({ error: 'ملف النسخة تالف' }, 500)
  }

  const fileName = `yasmin-alsham-${manifest.versionName}.apk`
  const { data: signed, error: signError } = await storage.createSignedUrl(
    fullApkPath('yasmin', manifest.versionCode),
    LINK_SECONDS,
    { download: fileName }
  )
  if (signError || !signed?.signedUrl) return reply({ error: 'تعذر تجهيز الرابط' }, 500)

  return reply({
    url: signed.signedUrl,
    versionCode: manifest.versionCode,
    versionName: manifest.versionName,
    size: manifest.size,
    publishedAt: manifest.publishedAt,
    expiresAt: new Date(Date.now() + LINK_SECONDS * 1000).toISOString(),
  })
}
