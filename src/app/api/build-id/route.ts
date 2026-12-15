import { NextResponse } from 'next/server'

// رقم النسخة المنشورة الآن (commit وقت البناء). الصفحات المفتوحة من قبل النشر تقارنه برقمها
// لتعرف أنها قديمة (src/lib/use-stale-build.ts). لا أسرار: رقم الـcommit علني على GitHub.
export const dynamic = 'force-dynamic'

export function GET() {
  return NextResponse.json(
    { id: process.env.NEXT_PUBLIC_BUILD_ID || '' },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } }
  )
}
