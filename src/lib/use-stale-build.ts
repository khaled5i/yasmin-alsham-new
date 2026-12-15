'use client'

import { useEffect, useState } from 'react'

/**
 * «النظام تحدّث»: الموقع ما بيحدّث الصفحات المفتوحة لحاله بعد النشر، فجهاز صفحته مفتوحة من
 * الصبح بيضل على النسخة القديمة (2026-12-15: تابلت الورشة عمل اختبار عادي لطلب ورقته الذكية
 * جاهزة). هون نقارن رقم نسخة هالصفحة برقم النسخة المنشورة الآن (/api/build-id).
 *
 * حماية من الحلقة: إذا حدّثنا الصفحة مرة لنفس النسخة المنشورة وضلّت مختلفة (إعداد ناقص)،
 * ما منعتبرها قديمة بعدها، فما في تحديث متكرر ولا اختبار مقفول.
 */
export const CLIENT_BUILD_ID = process.env.NEXT_PUBLIC_BUILD_ID || ''

const RELOAD_MARK = 'yasmin:build-reload:'
let serverBuildId = ''
let lastCheckAt = 0

function reloadedAlreadyFor(id: string): boolean {
  try {
    return window.sessionStorage.getItem(RELOAD_MARK + id) !== null
  } catch {
    return false
  }
}

/** هل النسخة المنشورة الآن أحدث من نسخة هالصفحة؟ خطأ شبكة أو بيئة محلية ⇒ لا. */
export async function isBuildStale(minGapMs = 30_000): Promise<boolean> {
  if (!CLIENT_BUILD_ID || typeof window === 'undefined') return false
  if (Date.now() - lastCheckAt >= minGapMs) {
    lastCheckAt = Date.now()
    try {
      const response = await fetch(`/api/build-id/?t=${Date.now()}`, { cache: 'no-store' })
      if (response.ok) {
        const data = (await response.json()) as { id?: unknown }
        if (typeof data.id === 'string') serverBuildId = data.id
      }
    } catch {
      /* بلا شبكة ⇒ نكمل بالنسخة الحالية */
    }
  }
  return serverBuildId !== '' && serverBuildId !== CLIENT_BUILD_ID && !reloadedAlreadyFor(serverBuildId)
}

/** تحديث الصفحة للنسخة الجديدة (مرة وحدة لكل نسخة منشورة). */
export function reloadForNewBuild(): void {
  try {
    if (serverBuildId) window.sessionStorage.setItem(RELOAD_MARK + serverBuildId, '1')
  } catch {
    /* التخزين ممنوع ⇒ نحدّث على كل حال */
  }
  window.location.reload()
}

/** يفحص لما يصير active، وكل ما ترجع الصفحة ظاهرة. */
export function useStaleBuild(active = true): boolean {
  const [stale, setStale] = useState(false)
  useEffect(() => {
    if (!active) return
    let cancelled = false
    const check = () => {
      void isBuildStale().then(value => {
        if (!cancelled) setStale(value)
      })
    }
    check()
    const onVisible = () => {
      if (document.visibilityState === 'visible') check()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [active])
  return stale
}
