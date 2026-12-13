/**
 * نصوص وتنسيقات مشتركة بين شريط المراحل الكبير (نافذة الطلب) والمصغّر (بطاقة الطلب).
 */
import type { ProgressStepKey } from '@/lib/order-progress'

export type Tr = (ar: string, en: string, hi?: string) => string

/** 12/12 لنفس السنة، 12/12/2027 لغيرها */
export function shortDate(key: string | null | undefined, currentYear: number): string {
  if (!key) return ''
  const [y, m, d] = key.split('-')
  return Number(y) === currentYear ? `${d}/${m}` : `${d}/${m}/${y}`
}

export function fullDate(key: string | null | undefined): string {
  if (!key) return ''
  const [y, m, d] = key.split('-')
  return `${d}/${m}/${y}`
}

export function daysWord(count: number, tr: Tr): string {
  if (count === 1) return tr('يوم', '1 day', '1 दिन')
  if (count === 2) return tr('يومين', '2 days', '2 दिन')
  return tr(`${count} ${count <= 10 ? 'أيام' : 'يوم'}`, `${count} days`, `${count} दिन`)
}

/** نص المدة النسبية + لونها للموعد القادم/الفائت. */
export function relativeInfo(days: number, tr: Tr): { text: string; tone: string } {
  if (days < 0) return { text: tr(`متأخر ${daysWord(-days, tr)}`, `${-days} day${days === -1 ? '' : 's'} late`, `${-days} दिन देर`), tone: 'bg-red-100 text-red-700' }
  if (days === 0) return { text: tr('اليوم', 'Today', 'आज'), tone: 'bg-pink-100 text-pink-700' }
  if (days === 1) return { text: tr('غداً', 'Tomorrow', 'कल'), tone: 'bg-purple-100 text-purple-700' }
  return { text: tr(`بعد ${daysWord(days, tr)}`, `in ${days} days`, `${days} दिन में`), tone: 'bg-slate-100 text-slate-700' }
}

/**
 * على أي موعد يُحكم بـ«متأخر» لموعد الإنهاء/التسليم (13 ديسمبر 2026، قرار المالك: لا تأخير وهمي):
 *   • customer (الإدارة والاستقبال): «متأخر» بالأحمر فقط إن فات موعد الزبونة الحقيقي.
 *     فات موعد الورشة والزبونة لم يحن موعدها ⇒ «فات موعد الورشة» بالبرتقالي، لا تأخير.
 *   • workshop (العمال ومدير الورشة): موعد الورشة كما كان — هو هامشهم المقصود.
 * البروفات لها مواعيدها الخاصة ولا تتأثر.
 */
export type LateBasis = 'customer' | 'workshop'

export interface DeadlineInfo { text: string; tone: string; late: boolean; warn: boolean }

export function deadlineInfo(workshopDays: number, customerDays: number | null, basis: LateBasis, tr: Tr): DeadlineInfo {
  if (basis === 'workshop' || customerDays == null) {
    return { ...relativeInfo(workshopDays, tr), late: workshopDays < 0, warn: false }
  }
  if (customerDays < 0) {
    return { text: tr(`متأخر ${daysWord(-customerDays, tr)}`, `${-customerDays} day${customerDays === -1 ? '' : 's'} late`, `${-customerDays} दिन देर`), tone: 'bg-red-100 text-red-700', late: true, warn: false }
  }
  if (workshopDays < 0) {
    return { text: tr('فات موعد الورشة', 'Past workshop date', 'वर्कशॉप तारीख निकल गई'), tone: 'bg-amber-100 text-amber-800', late: false, warn: true }
  }
  return { ...relativeInfo(workshopDays, tr), late: false, warn: false }
}

export function stepLabels(tr: Tr, hasSecond: boolean) {
  const short = (key: ProgressStepKey): string => {
    switch (key) {
      case 'received': return tr('الاستلام', 'Received', 'प्राप्त')
      case 'cut': return tr('القص', 'Cutting', 'कटिंग')
      case 'first_proof': return hasSecond ? tr('بروفا 1', 'Proof 1', 'प्रूफ़ 1') : tr('البروفا', 'Proof', 'प्रूफ़')
      case 'second_proof': return tr('بروفا 2', 'Proof 2', 'प्रूफ़ 2')
      case 'finished': return tr('الإنهاء', 'Finished', 'पूरा')
      case 'delivered': return tr('التسليم', 'Delivery', 'डिलीवरी')
    }
  }
  const full = (key: ProgressStepKey): string => {
    switch (key) {
      case 'cut': return tr('القص', 'Cutting', 'कटिंग')
      case 'first_proof': return hasSecond ? tr('البروفا الأولى', 'First proof', 'पहला प्रूफ़') : tr('البروفا', 'Proof', 'प्रूफ़')
      case 'second_proof': return tr('البروفا الثانية', 'Second proof', 'दूसरा प्रूफ़')
      case 'finished': return tr('إنهاء الفستان', 'Finishing the dress', 'ड्रेस पूरी करना')
      case 'delivered': return tr('استلام الزبونة', 'Customer pickup', 'ग्राहक को डिलीवरी')
      default: return short(key)
    }
  }
  return { short, full }
}
