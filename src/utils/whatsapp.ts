/**
 * WhatsApp Utility Functions
 * تجهيز وإرسال رسائل واتساب للعملاء
 */

import { formatGregorianDate, shiftDate } from '../lib/date-utils'
import {
  formatCouponExpiry,
  formatCouponMoney,
  issueDeliveryCoupon,
  type DeliveryDiscountCoupon,
} from '../lib/services/discount-coupon-service'
import { FABRICS_STORE_URL, SHOP_MAP_URL } from '../lib/shop-links'

/**
 * هل نعمل داخل تطبيق Capacitor؟
 * نقرأ الكائن العام الذي يحقنه التطبيق بدل استيراد @capacitor/core،
 * كي لا يدخل الحزمة في بناء الويب (SSR) بلا حاجة.
 */
function isCapacitorNative(): boolean {
  if (typeof window === 'undefined') return false
  const capacitor = (window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean }
  }).Capacitor
  return capacitor?.isNativePlatform?.() === true
}


interface OrderDetails {
  clientName: string
  clientPhone: string
  orderNumber?: string
  proofDeliveryDate?: string
  dueDate: string
  hasSecondProof?: boolean
  // موعد البروفا الثانية المُعدّل يدوياً (إن غاب يُحسب كـ dueDate - 3 أيام)
  secondProofDate?: string
  totalPrice?: number
  paidAmount?: number
  remainingAmount?: number
}

interface AlterationDetails {
  clientName: string
  clientPhone: string
  alterationNumber?: string
  dueDate?: string | null
}

/**
 * تنسيق رقم الهاتف للصيغة الدولية السعودية
 * @param phone - رقم الهاتف المدخل
 * @returns رقم الهاتف بالصيغة الدولية (966xxxxxxxxx)
 */
export function formatPhoneNumber(phone: string): string {
  // إزالة جميع المسافات والرموز
  let cleanPhone = phone.replace(/[\s\-\(\)]/g, '')

  // إزالة علامة + إذا كانت موجودة
  cleanPhone = cleanPhone.replace(/^\+/, '')

  // إذا كان الرقم يبدأ برمز الدولة 966
  if (cleanPhone.startsWith('966')) {
    return cleanPhone
  }

  // إذا كان الرقم يبدأ بصفر (رقم محلي سعودي)
  if (cleanPhone.startsWith('0')) {
    // حذف الصفر وإضافة رمز السعودية
    return '966' + cleanPhone.substring(1)
  }

  // إذا كان الرقم بدون صفر وبدون رمز دولة (افتراض أنه رقم سعودي)
  if (cleanPhone.length === 9) {
    return '966' + cleanPhone
  }

  // إرجاع الرقم كما هو إذا لم يتطابق مع أي حالة
  return cleanPhone
}

/**
 * تنسيق التاريخ بصيغة عربية مقروءة
 * @param dateString - التاريخ بصيغة YYYY-MM-DD
 * @returns التاريخ بصيغة عربية (مثل: الأحد 15 يناير 2026)
 */
export function formatDateArabic(dateString: string): string {
  if (!dateString) return ''

  const options: Intl.DateTimeFormatOptions = {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  }

  return formatGregorianDate(dateString, 'ar-SA-u-nu-latn', options)
}

/**
 * تجهيز نص رسالة واتساب للعميل
 * @param orderDetails - تفاصيل الطلب
 * @returns نص الرسالة المنسق
 */
export function generateWhatsAppMessage(orderDetails: OrderDetails): string {
  const {
    clientName,
    orderNumber,
    proofDeliveryDate,
    dueDate,
    hasSecondProof,
    secondProofDate,
    totalPrice,
    paidAmount,
    remainingAmount
  } = orderDetails

  // تنسيق التواريخ
  const formattedDueDate = formatDateArabic(dueDate)
  const formattedProofDate = proofDeliveryDate ? formatDateArabic(proofDeliveryDate) : null
  // موعد البروفا الثانية = الموعد المُعدّل يدوياً إن وُجد، وإلا التاريخ الذي تراه الزبونة - 3 أيام
  const formattedSecondProofDate = hasSecondProof && dueDate
    ? formatDateArabic(secondProofDate || shiftDate(dueDate, -3))
    : null

  // بناء الرسالة بدون إيموجيات
  let message = `مرحباً ${clientName}\n\n`
  message += `تم تسجيل طلبك الجديد بنجاح!\n\n`
  message += `*تفاصيل الطلب:*\n`

  // إضافة رقم الطلب إذا كان موجوداً
  if (orderNumber) {
    message += `- رقم الطلب: ${orderNumber}\n`
  }

  // إضافة السعر الكلي إذا كان موجوداً
  if (totalPrice !== undefined && totalPrice > 0) {
    message += `- السعر الكلي: ${totalPrice.toFixed(2)} ر.س\n`
  }

  // إضافة الدفعة المتبقية أو المبلغ المدفوع كاملاً
  if (remainingAmount !== undefined && remainingAmount > 0) {
    message += `- الدفعة المتبقية: ${remainingAmount.toFixed(2)} ر.س\n`
  } else if (remainingAmount === 0 && paidAmount !== undefined && paidAmount > 0) {
    message += `- المبلغ المدفوع: ${paidAmount.toFixed(2)} ر.س (تم الدفع كاملاً)\n`
  }

  // إضافة موعد تسليم البروفا إذا كان موجوداً
  if (formattedProofDate) {
    const proofLabel = hasSecondProof ? 'موعد تسليم البروفا الأولى' : 'موعد تسليم البروفا'
    message += `- ${proofLabel}: ${formattedProofDate}\n`
  }

  // إضافة موعد تسليم البروفا الثانية إذا كان موجوداً
  if (formattedSecondProofDate) {
    message += `- موعد تسليم البروفا الثانية: ${formattedSecondProofDate}\n`
  }

  // إضافة موعد التسليم النهائي
  message += `- موعد التسليم النهائي: ${formattedDueDate}\n\n`

  // رابط التتبع: عند توفر رقم الطلب نضمّنه في الرابط ليُعبّأ ويُبحث تلقائياً عند فتح الصفحة
  const trackUrl = orderNumber
    ? `https://www.yasmin-alsham.fashion/track-order/?order=${encodeURIComponent(orderNumber)}`
    : `https://www.yasmin-alsham.fashion/track-order/`

  message += `*تتبع طلبك:*\n`
  message += `يمكنك متابعة حالة طلبك في أي وقت من خلال الرابط التالي:\n`
  message += `${trackUrl}\n\n`

  message += `*ملاحظة مهمة:*\n`
  message += `يُرجى الحضور في المواعيد المحددة لضمان استلام طلبك في الوقت المناسب.\n\n`

  message += `شكراً لثقتكم بنا\n`
  message += `ياسمين الشام`

  return message
}

/**
 * تجهيز رابط واتساب مع الرسالة
 * @param orderDetails - تفاصيل الطلب
 * @returns رابط WhatsApp API جاهز للفتح
 */
export function generateWhatsAppLink(orderDetails: OrderDetails): string {
  const { clientPhone } = orderDetails

  // تنسيق رقم الهاتف
  const formattedPhone = formatPhoneNumber(clientPhone)

  // تجهيز نص الرسالة
  const message = generateWhatsAppMessage(orderDetails)

  // تشفير الرسالة
  const encodedMessage = encodeURIComponent(message)

  // بناء رابط WhatsApp API
  const whatsappLink = `https://wa.me/${formattedPhone}?text=${encodedMessage}`

  return whatsappLink
}

/**
 * فتح واتساب مع رسالة مجهزة
 * @param orderDetails - تفاصيل الطلب
 */
export function openWhatsApp(orderDetails: OrderDetails): void {
  const whatsappLink = generateWhatsAppLink(orderDetails)

  // فتح الرابط في نافذة جديدة
  window.open(whatsappLink, '_blank')
}

/**
 * تجهيز نص رسالة واتساب للعميل - خاص بالتعديلات
 * @param alterationDetails - تفاصيل طلب التعديل
 * @returns نص الرسالة المنسق
 */
export function generateAlterationWhatsAppMessage(alterationDetails: AlterationDetails): string {
  const {
    clientName,
    alterationNumber,
    dueDate
  } = alterationDetails

  // بناء الرسالة بدون إيموجيات
  let message = `مرحباً ${clientName}\n\n`
  message += `تم تسجيل طلب التعديل الخاص بك بنجاح!\n\n`
  message += `*تفاصيل التعديل:*\n`

  // إضافة رقم التعديل إذا كان موجوداً
  if (alterationNumber) {
    message += `- رقم التعديل: ${alterationNumber}\n`
  }

  // إضافة موعد التسليم عند تحديده فقط
  if (dueDate) {
    message += `- موعد التسليم: ${formatDateArabic(dueDate)}\n\n`
  } else {
    message += `\n`
  }

  const trackUrl = alterationNumber
    ? `https://www.yasmin-alsham.fashion/track-order/?order=${encodeURIComponent(alterationNumber)}`
    : `https://www.yasmin-alsham.fashion/track-order/`

  message += `*تتبع طلب التعديل:*\n`
  message += `يمكنك متابعة حالة طلب التعديل في أي وقت من خلال الرابط التالي:\n`
  message += `${trackUrl}\n\n`

  if (dueDate) {
    message += `*ملاحظة مهمة:*\n`
    message += `يُرجى الحضور في الموعد المحدد لاستلام طلب التعديل.\n\n`
  }

  message += `شكراً لثقتكم بنا\n`
  message += `ياسمين الشام`

  return message
}

/**
 * تجهيز رابط واتساب مع الرسالة - خاص بالتعديلات
 * @param alterationDetails - تفاصيل طلب التعديل
 * @returns رابط WhatsApp API جاهز للفتح
 */
export function generateAlterationWhatsAppLink(alterationDetails: AlterationDetails): string {
  const { clientPhone } = alterationDetails

  // تنسيق رقم الهاتف
  const formattedPhone = formatPhoneNumber(clientPhone)

  // تجهيز نص الرسالة
  const message = generateAlterationWhatsAppMessage(alterationDetails)

  // تشفير الرسالة
  const encodedMessage = encodeURIComponent(message)

  // بناء رابط WhatsApp API
  const whatsappLink = `https://wa.me/${formattedPhone}?text=${encodedMessage}`

  return whatsappLink
}

/**
 * فتح واتساب مع رسالة مجهزة - خاص بالتعديلات
 * @param alterationDetails - تفاصيل طلب التعديل
 */
export function openAlterationWhatsApp(alterationDetails: AlterationDetails): void {
  const whatsappLink = generateAlterationWhatsAppLink(alterationDetails)

  // فتح الرابط في نافذة جديدة
  window.open(whatsappLink, '_blank')
}

/**
 * تجهيز رسالة "جاهز للاستلام" للطلبات المكتملة
 * @param clientName - اسم العميل
 * @returns نص الرسالة المنسق
 */
export function generateReadyForPickupMessage(clientName: string): string {
  let message = `مرحباً ${clientName}\n\n`
  message += `فستانك جاهز للاستلام!\n\n`
  message += `يمكنك الحضور خلال أوقات الدوام الرسمي لاستلام فستانك.\n\n`
  message += `*أوقات الدوام:*\n`
  message += `جميع أيام الأسبوع ماعدا الجمعة\n`
  message += `من الساعة 4 عصراً إلى الساعة 10 مساءً\n\n`
  message += `شكراً لثقتكم بنا\n`
  message += `ياسمين الشام`

  return message
}

/**
 * تجهيز رسالة "تم التسليم" بعد استلام العميل للطلب
 * @param clientName - اسم العميل
 * @param coupon - كود خصم الهدية (اختياري) — يُدرَج كقسم مستقل بعد خبر التسليم
 * @returns نص الرسالة المنسق
 */
export function generateDeliveredMessage(
  clientName: string,
  coupon?: DeliveryDiscountCoupon | null
): string {
  let message = `مرحباً ${clientName} 🌸\n\n`
  message += `تم تسليم فستانك، ونتمنى يكون أجمل فستان بمناسبتك ✨\n\n`

  // الهدية تظهر فقط عند نجاح توليد الرصيد، فلا تَعِد الرسالة بما لا يوجد.
  // الشرط (الحد الأدنى) مكتوب صريحاً بسطر واحد — قرار 2026-12-13.
  if (coupon?.code) {
    const credit = formatCouponMoney(coupon.discount_amount)
    const expiry = formatCouponExpiry(coupon.expires_at)
    message += `🎁 *لكِ رصيد ${credit} ريال باسمك في محل ياسمين الشام للأقمشة*\n`
    if (coupon.min_subtotal > 0) {
      message += `يُخصم من مشترياتك بقيمة ${formatCouponMoney(coupon.min_subtotal)} ريال أو أكثر\n`
    }
    message += expiry
      ? `صالح حتى ${expiry} · كود رصيدك: *${coupon.code}*\n\n`
      : `كود رصيدك: *${coupon.code}*\n\n`
  }

  message += `📍 المحل مقابل ياسمين الشام للخياطة:\n`
  message += `${SHOP_MAP_URL}\n\n`
  message += `🛍️ أو تصفّحي أقمشتنا من هنا:\n`
  message += FABRICS_STORE_URL

  return message
}

// ── رسائل الرصيد (قائمة «رسائل الرصيد» بمركز الإشعارات، قرار 2026-12-13) ──
// الإرسال يدوي بزر واتساب لحد ما يتربط رقم المحل بواتساب الرسمي (Cloud API).

/** رصيد بمبلغ ثابت كما يظهر في الرسالة */
export interface CreditMessageCoupon {
  code: string
  amount: number
  minSubtotal: number
  expiresAt: string | null
}

function greeting(clientName: string, emoji: string): string {
  const name = String(clientName || '').trim()
  return name ? `مرحباً ${name} ${emoji}\n\n` : `مرحباً ${emoji}\n\n`
}

function creditLines(coupon: CreditMessageCoupon): string {
  const expiry = coupon.expiresAt ? formatCouponExpiry(coupon.expiresAt) : ''
  let text = ''
  if (coupon.minSubtotal > 0) {
    text += `يُخصم من مشترياتك بقيمة ${formatCouponMoney(coupon.minSubtotal)} ريال أو أكثر\n`
  }
  text += expiry
    ? `صالح حتى ${expiry} · كود رصيدك: *${coupon.code}*\n\n`
    : `كود رصيدك: *${coupon.code}*\n\n`
  return text
}

const SHOP_FOOTER =
  `📍 المحل مقابل ياسمين الشام للخياطة:\n${SHOP_MAP_URL}\n\n` +
  `🛍️ تصفّحي أقمشتنا:\n${FABRICS_STORE_URL}`

/** بعد التسليم بـ4 أيام: رابط هدية تحوّله الزبونة لصاحبتها */
export function generateFriendGiftMessage(
  clientName: string,
  gift: { url: string; friendDiscount: number; rewardAmount: number }
): string {
  let message = greeting(clientName, '🤍')
  message += `إن شاء الله فستانك عجب الكل 😍\n\n`
  message += `إذا سألتك صديقة «من وين فستانك؟» ابعتي لها هالرابط 🎁\n`
  message += `${gift.url}\n\n`
  message += `فيه هدية إلها: *خصم ${formatCouponMoney(gift.friendDiscount)} ريال* على أول قماش من محل ياسمين الشام للأقمشة`
  if (gift.rewardAmount > 0) {
    message += `، وأول ما تشتري *ينضاف لرصيدك ${formatCouponMoney(gift.rewardAmount)} ريال* 🤍`
  }
  return message
}

/** قبل انتهاء الرصيد بأسبوعين */
export function generateCreditReminderMessage(clientName: string, coupon: CreditMessageCoupon): string {
  let message = greeting(clientName, '🌙')
  message += `تذكير: رصيدك *${formatCouponMoney(coupon.amount)} ريال* في محل ياسمين الشام للأقمشة لسا موجود ⏳\n`
  message += creditLines(coupon)
  message += `✨ وصلتنا أقمشة جديدة، شوفيها قبل ما يخلص رصيدك\n\n`
  message += SHOP_FOOTER
  return message
}

/** صاحبتها اشترت بكود الهدية وانضافت المكافأة لرصيدها */
export function generateReferralRewardMessage(
  clientName: string,
  coupon: CreditMessageCoupon & { reward: number }
): string {
  let message = greeting(clientName, '🎉')
  message += `صاحبتك اشترت من محل الأقمشة بهديتك، وانضاف لرصيدك *${formatCouponMoney(coupon.reward)} ريال* 🤍\n\n`
  message += `🎁 *رصيدك صار ${formatCouponMoney(coupon.amount)} ريال* في محل ياسمين الشام للأقمشة\n`
  message += creditLines(coupon)
  message += SHOP_FOOTER
  return message
}

/** زبونات كود الـ20% القديم: رصيد 100 جديد */
export function generateWinbackMessage(clientName: string, coupon: CreditMessageCoupon): string {
  let message = greeting(clientName, '🌸')
  message += `اشتقنالك في ياسمين الشام 🤍\n\n`
  message += `جددنا هديتك: صار لكِ *رصيد ${formatCouponMoney(coupon.amount)} ريال باسمك* في محل ياسمين الشام للأقمشة 🎁\n`
  message += creditLines(coupon)
  message += `✨ ووصلتنا أقمشة جديدة تستاهل تشوفيها\n\n`
  message += SHOP_FOOTER
  return message
}

/**
 * تجهيز رسالة "البروفا الثانية جاهزة للاستلام"
 * تُرسَل من مركز إشعارات المدير عندما يُبلّغ العامل بجهوزية البروفا الثانية.
 * @param clientName - اسم العميل
 * @returns نص الرسالة المنسق
 */
export function generateSecondProofReadyMessage(clientName: string): string {
  let message = `السلام عليكم${clientName ? ` ${clientName}` : ''}\n\n`
  message += `البروفا الثانية جاهزة للاستلام، يمكنك مراجعة المشغل النسائي خلال أوقات الدوام من الساعة 4 إلى 10.\n\n`
  message += `يرجى الحضور في الموعد بأسرع وقت ممكن لتفادي وقوع أية مشاكل.\n\n`
  message += `شكراً لثقتكم بنا\n`
  message += `ياسمين الشام`

  return message
}

/**
 * إرسال رسالة "البروفا الثانية جاهزة" عبر واتساب
 * @param clientName - اسم العميل
 * @param clientPhone - رقم هاتف العميل
 */
export function sendSecondProofReadyWhatsApp(clientName: string, clientPhone: string): void {
  const formattedPhone = formatPhoneNumber(clientPhone)
  const message = generateSecondProofReadyMessage(clientName)
  const encodedMessage = encodeURIComponent(message)
  window.open(`https://wa.me/${formattedPhone}?text=${encodedMessage}`, '_blank')
}

/**
 * إرسال رسالة "جاهز للاستلام" عبر واتساب
 * @param clientName - اسم العميل
 * @param clientPhone - رقم هاتف العميل
 */
export function sendReadyForPickupWhatsApp(clientName: string, clientPhone: string): void {
  // تنسيق رقم الهاتف
  const formattedPhone = formatPhoneNumber(clientPhone)

  // تجهيز نص الرسالة
  const message = generateReadyForPickupMessage(clientName)

  // تشفير الرسالة
  const encodedMessage = encodeURIComponent(message)

  // بناء رابط WhatsApp API
  const whatsappLink = `https://wa.me/${formattedPhone}?text=${encodedMessage}`

  // فتح الرابط في نافذة جديدة
  window.open(whatsappLink, '_blank')
}

/**
 * نافذة واتساب تُحجز الآن (داخل سياق النقرة) وتُوجَّه لاحقاً بعد عمليات async،
 * لأن window.open بعد await يُحجب في بعض المتصفحات. على التطبيق (Capacitor) لا
 * تُفتح صفحة وسيطة؛ يُفتح واتساب مباشرة عند send. يجب استدعاء send أو cancel
 * مرة واحدة (الاستدعاء الثاني يُتجاهَل).
 */
export function reserveWhatsAppWindow(): {
  send: (phone: string, message: string) => void
  cancel: () => void
} {
  const popup = isCapacitorNative() ? null : window.open('', '_blank')
  let settled = false
  return {
    send(phone, message) {
      if (settled) return
      settled = true
      const link = `https://wa.me/${formatPhoneNumber(phone)}?text=${encodeURIComponent(message)}`
      if (popup && !popup.closed) {
        popup.location.href = link
      } else {
        window.open(link, '_blank')
      }
    },
    cancel() {
      if (settled) return
      settled = true
      if (popup && !popup.closed) popup.close()
    },
  }
}

/**
 * إرسال رسالة "تم التسليم" عبر واتساب مع كود خصم الهدية.
 *
 * يُولَّد لكل طلب مُسلَّم رصيد 100 ريال (على مشتريات 600 وفوق) صالح 90 يوماً في محل الأقمشة.
 * التوليد idempotent: إعادة فتح الرسالة لنفس الطلب تُعيد الكود نفسه ما دام
 * سارياً وغير مستخدَم. عند غياب معرّف الطلب أو فشل التوليد تُرسَل الرسالة
 * كما كانت بدون كود، فلا يتعطّل إشعار التسليم بسبب الهدية.
 *
 * على المتصفح تُفتح النافذة فوراً داخل سياق نقرة المستخدم ثم يُوجَّه عنوانها
 * بعد وصول الكود، لأن window.open بعد await يُحجَب في بعض المتصفحات. على
 * التطبيق (Capacitor) لا نفعل ذلك: هناك يفتح `_blank` تطبيق واتساب مباشرة
 * وصفحة فارغة وسيطة تُفسد الانتقال.
 *
 * @param clientName - اسم العميل
 * @param clientPhone - رقم هاتف العميل
 * @param orderId - معرّف الطلب المُسلَّم (بدونه تُرسَل الرسالة بلا كود)
 */
export async function sendDeliveredWhatsApp(
  clientName: string,
  clientPhone: string,
  orderId?: string | null
): Promise<DeliveryDiscountCoupon | null> {
  // تنسيق رقم الهاتف
  const formattedPhone = formatPhoneNumber(clientPhone)

  // فتح النافذة الآن (ضمن سياق النقرة) لتفادي حجب النوافذ المنبثقة في المتصفح
  const popup = isCapacitorNative() ? null : window.open('', '_blank')

  // توليد كود الهدية — لا يمنع الإرسال إن فشل
  const coupon = await issueDeliveryCoupon({
    orderId,
    clientName,
    clientPhone: formattedPhone,
  })

  // تجهيز نص الرسالة
  const message = generateDeliveredMessage(clientName, coupon)

  // تشفير الرسالة
  const encodedMessage = encodeURIComponent(message)

  // بناء رابط WhatsApp API
  const whatsappLink = `https://wa.me/${formattedPhone}?text=${encodedMessage}`

  // توجيه النافذة المفتوحة، أو فتح واحدة جديدة إن حُجبت الأولى
  if (popup && !popup.closed) {
    popup.location.href = whatsappLink
  } else {
    window.open(whatsappLink, '_blank')
  }

  return coupon
}
