import { createHmac, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { getStaffServiceClient } from '@/lib/server/api-auth'
import {
  APP_UPDATE_MAX_PARTS,
  APP_UPDATES_BUCKET,
  isUpdatableApp,
  latestPath,
  manifestMessage,
  partMessage,
  partPath,
  type AppUpdateManifest,
} from '@/lib/app-updates'

/**
 * التحديث الذاتي لتطبيقات المحل (src/lib/app-updates.ts).
 *
 * GET ?app=<app>                                   ← آخر نسخة منشورة (JSON)
 * GET ?app=<app>&version=<versionCode>&part=<n>    ← قطعة من ملف APK (≤ 4 ميغا)
 * الترويسات: x-app-timestamp (ثواني)، x-app-signature = HMAC-SHA256(APP_UPDATE_SECRET, الرسالة) بالـ hex.
 * السر نفسه مبني بالتطبيقات (BuildConfig) وبـ Vercel فقط.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MAX_CLOCK_SKEW_SECONDS = 10 * 60
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function signatureOk(secret: string, message: string, provided: string) {
  const expected = createHmac('sha256', secret).update(message, 'utf8').digest()
  const normalized = provided.toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(normalized)) return false
  const given = Buffer.from(normalized, 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

export async function GET(request: Request) {
  const secret = process.env.APP_UPDATE_SECRET
  const db = getStaffServiceClient()
  if (!secret || secret.length < 32 || !db) return reply({ error: 'التحديثات غير مهيأة على الخادم بعد.' }, 503)

  const url = new URL(request.url)
  const app = url.searchParams.get('app') ?? ''
  if (!isUpdatableApp(app)) return reply({ error: 'تطبيق غير معروف' }, 400)
  const timestamp = request.headers.get('x-app-timestamp') ?? ''
  const signature = request.headers.get('x-app-signature') ?? ''
  if (!/^\d{9,11}$/.test(timestamp) || !signature) return reply({ error: 'طلب غير مصرح' }, 401)
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > MAX_CLOCK_SKEW_SECONDS) {
    return reply({ error: 'ساعة الجوال غير مضبوطة' }, 401)
  }

  const versionText = url.searchParams.get('version')
  const partText = url.searchParams.get('part')
  const storage = db.storage.from(APP_UPDATES_BUCKET)

  if (versionText === null && partText === null) {
    if (!signatureOk(secret, manifestMessage(timestamp, app), signature)) return reply({ error: 'طلب غير مصرح' }, 401)
    const { data, error } = await storage.download(latestPath(app))
    if (error || !data) return reply({ versionCode: 0 })
    try {
      const manifest = JSON.parse(await data.text()) as AppUpdateManifest
      return reply({
        versionCode: manifest.versionCode, versionName: manifest.versionName, size: manifest.size,
        sha256: manifest.sha256, parts: manifest.parts, notes: manifest.notes ?? '', publishedAt: manifest.publishedAt,
      })
    } catch {
      return reply({ error: 'ملف النسخة تالف' }, 500)
    }
  }

  const versionCode = Number(versionText)
  const part = Number(partText)
  if (!/^\d{1,6}$/.test(versionText ?? '') || !/^\d{1,2}$/.test(partText ?? '') || part >= APP_UPDATE_MAX_PARTS) {
    return reply({ error: 'طلب غير صالح' }, 400)
  }
  if (!signatureOk(secret, partMessage(timestamp, app, versionCode, part), signature)) return reply({ error: 'طلب غير مصرح' }, 401)
  const { data, error } = await storage.download(partPath(app, versionCode, part))
  if (error || !data) return reply({ error: 'القطعة غير موجودة' }, 404)
  const body = Buffer.from(await data.arrayBuffer())
  return new NextResponse(body, {
    status: 200,
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(body.length), 'Cache-Control': 'no-store' },
  })
}
