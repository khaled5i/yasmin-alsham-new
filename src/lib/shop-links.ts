/**
 * روابط ثابتة تُكتب في رسائل الواتساب وصفحات الهدايا.
 * وحدة نقية بلا 'use client': يستعملها السيرفر والمتصفح.
 */

/** موقع المحل على الخريطة (محل الأقمشة مقابل محل الخياطة) — نفس رابط صفحة /location */
export const SHOP_MAP_URL = 'https://maps.app.goo.gl/86Jz8hzDm42EjuAG9'

/** متجر الأقمشة الإلكتروني */
export const FABRICS_STORE_URL = 'https://www.yasmin-alsham.fashion/fabrics/'

/** رابط هدية الصاحبة (الموقع يعمل بشرطة أخيرة، فنكتبها كي لا يحصل تحويل) */
export function referralGiftUrl(code: string): string {
  return `https://www.yasmin-alsham.fashion/hadiya/${encodeURIComponent(code)}/`
}
