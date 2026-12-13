/**
 * صفحة «هدية من صديقتك» — /hadiya/HD-XXXXXX/
 *
 * الزبونة اللي استلمت فستانها بتحوّل هالرابط لصاحبتها (رسالة «friend» من
 * قائمة رسائل الرصيد بمركز الإشعارات). الصاحبة بتشوف الاسم الأول لصديقتها،
 * قيمة الهدية وشرطها، الكود، وطريق المحل. الاستخدام الفعلي بصفحة بيع الأقمشة
 * (validate/redeem_referral_code). البيانات من الخادم بمفتاح الخدمة فقط
 * (get_referral_gift غير متاحة للمتصفح)، ولا يظهر رقم ولا أي معلومة طلب.
 */

import type { Metadata } from 'next'
import { headers } from 'next/headers'
import Link from 'next/link'
import { Gift, MapPin, MessageCircle, ShoppingBag, Clock } from 'lucide-react'
import SiteHeader from '@/components/SiteHeader'
import { getFabricStoreServiceClient } from '@/lib/server/fabric-store/http'
import { WHATSAPP_SHOPS, isBotUserAgent } from '@/lib/whatsapp-tracking'
import { SHOP_MAP_URL, referralGiftUrl } from '@/lib/shop-links'

export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ code: string }> }

type Gift = {
  status: 'valid' | 'expired' | 'not_found'
  code?: string
  referrer_first_name?: string | null
  discount_amount?: number
  min_subtotal?: number
  expires_at?: string
}

const CODE_PATTERN = /^HD-[A-Z0-9]{6}$/

async function loadGift(rawCode: string, countView: boolean): Promise<Gift> {
  const code = decodeURIComponent(rawCode || '').trim().toUpperCase()
  if (!CODE_PATTERN.test(code)) return { status: 'not_found' }
  const client = getFabricStoreServiceClient()
  if (!client) return { status: 'not_found' }
  const { data, error } = await client.rpc('get_referral_gift', { p_code: code, p_count_view: countView })
  if (error || !data) return { status: 'not_found' }
  const row = data as Record<string, unknown>
  return {
    status: (row.status as Gift['status']) || 'not_found',
    code: row.code as string,
    referrer_first_name: (row.referrer_first_name as string | null) ?? null,
    discount_amount: Number(row.discount_amount) || 0,
    min_subtotal: Number(row.min_subtotal) || 0,
    expires_at: row.expires_at as string,
  }
}

const money = (value = 0) => (Number.isInteger(value) ? String(value) : value.toFixed(2))

function formatDate(iso?: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Riyadh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date)
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { code } = await params
  const gift = await loadGift(code, false)
  const from = gift.referrer_first_name ? ` من ${gift.referrer_first_name}` : ' من صديقتك'
  const title = `هدية لكِ${from} 🎁`
  const description =
    gift.status === 'valid'
      ? `خصم ${money(gift.discount_amount)} ريال على أول قماش لكِ من محل ياسمين الشام للأقمشة`
      : 'محل ياسمين الشام للأقمشة'
  // معاينة الرابط بالواتساب تقرأ og:* — بدونها كانت تطلع بعنوان الموقع العام
  return {
    title: `${title} | ياسمين الشام للأقمشة`,
    description,
    robots: { index: false, follow: false },
    openGraph: {
      title,
      description,
      url: gift.code ? referralGiftUrl(gift.code) : undefined,
      siteName: 'ياسمين الشام للأقمشة',
      locale: 'ar_SA',
      type: 'website',
      images: [{ url: 'https://www.yasmin-alsham.fashion/yasmin.jpg', width: 1200, height: 630 }],
    },
    twitter: { card: 'summary_large_image', title, description },
  }
}

export default async function GiftPage({ params }: Props) {
  const { code } = await params
  const requestHeaders = await headers()
  // معاينة الرابط بالواتساب (روبوت) ما بتنعدّ زيارة
  const isBot = isBotUserAgent(requestHeaders.get('user-agent'))
  const gift = await loadGift(code, !isBot)
  const friend = gift.referrer_first_name || 'صديقتك'
  const waText = encodeURIComponent(`مرحباً، عندي هدية من صديقتي بمحل الأقمشة — الكود: ${gift.code ?? ''}`)
  const waLink = `https://wa.me/${WHATSAPP_SHOPS.fabrics.number}?text=${waText}`

  return (
    <div dir="rtl" className="min-h-screen bg-gradient-to-br from-rose-50 via-pink-50 to-purple-50">
      <SiteHeader />
      <main className="mx-auto max-w-lg px-4 pb-16 pt-24">
        {gift.status === 'not_found' ? (
          <div className="rounded-3xl bg-white p-8 text-center shadow-lg">
            <Gift className="mx-auto mb-4 h-14 w-14 text-pink-300" />
            <h1 className="mb-2 text-xl font-bold text-gray-800">الرابط غير صحيح</h1>
            <p className="mb-6 text-gray-600">تأكدي من الرابط اللي وصلك، أو تواصلي معنا.</p>
            <Link href="/fabrics/" className="inline-block rounded-xl bg-pink-600 px-6 py-3 font-bold text-white">
              تصفّحي أقمشتنا
            </Link>
          </div>
        ) : (
          <div className="overflow-hidden rounded-3xl bg-white shadow-xl">
            <div className="bg-gradient-to-br from-pink-500 to-purple-600 px-6 py-8 text-center text-white">
              <Gift className="mx-auto mb-3 h-14 w-14" />
              <p className="mb-1 text-sm opacity-90">هدية لكِ من {friend} 🤍</p>
              <h1 className="text-3xl font-extrabold">
                خصم {money(gift.discount_amount)} ريال
              </h1>
              <p className="mt-2 text-sm opacity-95">على أول قماش لكِ من محل ياسمين الشام للأقمشة</p>
            </div>

            <div className="space-y-5 p-6">
              {gift.status === 'expired' ? (
                <p className="rounded-xl bg-amber-50 p-4 text-center text-sm font-medium text-amber-800">
                  انتهت صلاحية هالهدية، بس أقمشتنا بانتظارك دائماً ✨
                </p>
              ) : (
                <>
                  <div className="rounded-2xl border-2 border-dashed border-pink-300 bg-pink-50 p-4 text-center">
                    <p className="mb-1 text-xs text-pink-700">كود هديتك — قوليه للموظفة وقت الدفع</p>
                    <p dir="ltr" className="font-mono text-3xl font-black tracking-widest text-pink-700">
                      {gift.code}
                    </p>
                  </div>
                  <ul className="space-y-2 text-sm text-gray-700">
                    <li className="flex items-start gap-2">
                      <ShoppingBag className="mt-0.5 h-4 w-4 shrink-0 text-pink-500" />
                      على مشترياتك بقيمة {money(gift.min_subtotal)} ريال أو أكثر، مرة وحدة لكل رقم جوال
                    </li>
                    <li className="flex items-start gap-2">
                      <Clock className="mt-0.5 h-4 w-4 shrink-0 text-pink-500" />
                      صالحة حتى {formatDate(gift.expires_at)}
                    </li>
                  </ul>
                </>
              )}

              <div className="grid gap-3">
                <a
                  href={SHOP_MAP_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-center gap-2 rounded-xl bg-gray-900 px-4 py-3 font-bold text-white"
                >
                  <MapPin className="h-5 w-5" />
                  موقع المحل (مقابل ياسمين الشام للخياطة)
                </a>
                <Link
                  href="/fabrics/"
                  className="flex items-center justify-center gap-2 rounded-xl bg-pink-600 px-4 py-3 font-bold text-white"
                >
                  <ShoppingBag className="h-5 w-5" />
                  تصفّحي أقمشتنا
                </Link>
                <a
                  href={waLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-center gap-2 rounded-xl border-2 border-green-500 px-4 py-3 font-bold text-green-700"
                >
                  <MessageCircle className="h-5 w-5" />
                  اسألينا على واتساب
                </a>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
