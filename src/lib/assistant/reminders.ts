// تذكيرات المساعد المجدولة: «ذكّرني بعد ساعة دق لأم فيصل»، «كل يوم الساعة 9 ذكّرني بالبروفات».
//
// المسار: أداة schedule_reminder في خادم الأدوات تتحقق هنا (resolveReminder) وتكتب التذكير في ملف التشغيل
// ⇒ الجسر يحفظه في assistant_reminders لصاحب الرسالة بعد انتهاء الرد (لا يُحفظ إن ضغط المدير «إيقاف»)
// ⇒ فقاعة الجوال تقرؤه (assistant_reminders_sync) وتضبط منبّهًا محليًا يرن في موعده بشاشة كاملة.
// التذكير لا يغيّر شيئًا في النظام، فلا يحتاج ضغطة «تنفيذ».
// التنبيهات التلقائية (واتساب بلا رد، طلب بلا خياط) يحسبها pg_cron في نفس الجدول: انظر الهجرة 20261207101300.
//
// يُحمَّل من الجسر (بلا مسارات @/)، فلا يستورد شيئًا من المشروع.

import type { SupabaseClient } from '@supabase/supabase-js'

export const ASSISTANT_REMINDERS_TABLE = 'assistant_reminders'
export const REMINDER_REPEATS = ['none', 'daily', 'weekly', 'monthly'] as const
export type ReminderRepeat = (typeof REMINDER_REPEATS)[number]

const RIYADH_OFFSET_MS = 3 * 60 * 60_000
const MIN_LEAD_MS = 30_000
const MAX_AHEAD_DAYS = 400
const REPEAT_AR: Record<ReminderRepeat, string> = { none: '', daily: 'كل يوم', weekly: 'كل أسبوع', monthly: 'كل شهر' }

/** ما يكتبه خادم الأدوات في ملف التشغيل ويحفظه الجسر كما هو. */
export interface ReminderDraft {
  title: string
  body: string | null
  due_at: string
  repeat: ReminderRepeat
  phone: string | null
  customer_name: string | null
  order_id: string | null
  order_number: string | null
}

export type ReminderResult<T> = { ok: true; value: T } | { ok: false; error: string }
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error })
const str = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\s+/g, ' ').trim().slice(0, max) : '')

/** وصف الأداة كما يراه Opus. */
export const REMINDERS_HELP = `يجدول تذكيرًا يرن على جوال المدير (فقاعة المساعد) في موعده بشاشة كاملة وصوت، مع أزرار «اتصل» و«واتساب» و«افتح الطلب» حسب ما تعطيه.
استعمله فورًا بلا سؤال تأكيد عندما يقول «ذكّرني…»، «نبّهني…»، «بعد ساعة قلّي…»، «كل يوم الساعة 9…». لا يحتاج ضغطة «تنفيذ»؛ قل في ردك متى سيرن بالضبط.
الوقت: in_minutes (بعد كم دقيقة) أو at بصيغة «YYYY-MM-DD HH:mm» بتوقيت الرياض (24 ساعة). «بعد ساعة» = in_minutes 60. «بكرا الصبح» بلا ساعة = 09:00. إن كان الموعد المطلوب مضى اليوم فاسأل أو خذ بكرا وقل ذلك.
title: جملة قصيرة واضحة بصيغة الأمر للمدير كما ستظهر على الشاشة، مثل «دق لأم فيصل». note: تفاصيل إضافية إن وُجدت.
إن ذُكرت زبونة أو طلب فابحث عنها أولًا (customer_profile أو order_details) وأعطِ phone و order_number و customer_name لتظهر أزرار الاتصال والطلب. لا تخمّن رقمًا.
repeat: none (افتراضي) | daily | weekly | monthly للتذكير المتكرر.`

/** «2026-12-07 14:30» بتوقيت الرياض ⇒ لحظة UTC. */
function parseRiyadh(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!match) return null
  const [, y, mo, d, h, mi] = match.map(Number)
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null
  const utc = Date.UTC(y, mo - 1, d, h, mi) - RIYADH_OFFSET_MS
  const check = new Date(utc + RIYADH_OFFSET_MS)
  if (check.getUTCDate() !== d) return null // 31/2 وأمثاله
  return new Date(utc)
}

/** «اليوم الساعة 2:15 الظهر» / «بكرا 9:00 الصبح» / «الأحد 14/12 الساعة 5:00 العصر». */
export function riyadhWhen(iso: string | Date, now: Date = new Date()): string {
  const at = new Date(typeof iso === 'string' ? iso : iso.getTime())
  const local = new Date(at.getTime() + RIYADH_OFFSET_MS)
  const today = new Date(now.getTime() + RIYADH_OFFSET_MS)
  const dayKey = (date: Date) => date.toISOString().slice(0, 10)
  const tomorrow = new Date(today.getTime() + 86_400_000)
  const hour = local.getUTCHours()
  const minute = String(local.getUTCMinutes()).padStart(2, '0')
  const hour12 = hour % 12 === 0 ? 12 : hour % 12
  const part = hour < 5 ? 'بالليل' : hour < 12 ? 'الصبح' : hour < 15 ? 'الظهر' : hour < 18 ? 'العصر' : hour < 20 ? 'المغرب' : 'بالليل'
  const time = `${hour12}:${minute} ${part}`
  if (dayKey(local) === dayKey(today)) return `اليوم الساعة ${time}`
  if (dayKey(local) === dayKey(tomorrow)) return `بكرا الساعة ${time}`
  const weekday = new Intl.DateTimeFormat('ar', { weekday: 'long', timeZone: 'UTC' }).format(local)
  return `${weekday} ${local.getUTCDate()}/${local.getUTCMonth() + 1} الساعة ${time}`
}

/** رقم جوال سعودي ⇒ 9665XXXXXXXX (للاتصال وواتساب)؛ غير ذلك أرقام كما هي. */
export function normalizeReminderPhone(value: unknown): string | null {
  let digits = str(value, 30).replace(/\D/g, '')
  if (!digits) return null
  if (digits.startsWith('00')) digits = digits.slice(2)
  if (digits.length === 10 && digits.startsWith('05')) digits = `966${digits.slice(1)}`
  else if (digits.length === 9 && digits.startsWith('5')) digits = `966${digits}`
  return digits.length >= 8 && digits.length <= 15 ? digits : null
}

export async function resolveReminder(client: SupabaseClient, input: Record<string, unknown>, now: Date = new Date()): Promise<ReminderResult<{ draft: ReminderDraft; summary: string }>> {
  const title = str(input.title, 200)
  if (title.length < 2) return fail('title مطلوب: جملة قصيرة تظهر على شاشة التذكير.')
  const body = str(input.note, 1000) || null

  let due: Date | null = null
  if (input.in_minutes !== undefined && input.in_minutes !== null && input.in_minutes !== '') {
    const minutes = Number(input.in_minutes)
    if (!Number.isFinite(minutes) || minutes < 1) return fail('in_minutes يجب أن يكون رقمًا من 1 فما فوق.')
    due = new Date(now.getTime() + Math.round(minutes) * 60_000)
  } else if (typeof input.at === 'string' && input.at.trim()) {
    due = parseRiyadh(input.at)
    if (!due) return fail(`at غير صحيح «${str(input.at, 30)}»: الصيغة «YYYY-MM-DD HH:mm» بتوقيت الرياض.`)
  } else {
    return fail('حدّد الموعد: in_minutes أو at.')
  }
  if (due.getTime() < now.getTime() + MIN_LEAD_MS) {
    return fail(`الموعد ${riyadhWhen(due, now)} مضى. الوقت الآن ${riyadhWhen(now, now)} بتوقيت الرياض: اسأل المدير أو اختر موعدًا قادمًا.`)
  }
  if (due.getTime() > now.getTime() + MAX_AHEAD_DAYS * 86_400_000) return fail(`الموعد أبعد من ${MAX_AHEAD_DAYS} يومًا.`)

  const repeatInput = str(input.repeat, 20) || 'none'
  if (!(REMINDER_REPEATS as readonly string[]).includes(repeatInput)) return fail('repeat: none أو daily أو weekly أو monthly.')
  const repeat = repeatInput as ReminderRepeat

  let phone = input.phone ? normalizeReminderPhone(input.phone) : null
  if (input.phone && !phone) return fail(`رقم الجوال غير صحيح «${str(input.phone, 30)}».`)
  let customerName = str(input.customer_name, 120) || null
  let orderId: string | null = null
  let orderNumber: string | null = null
  const wantedOrder = str(input.order_number, 40)
  if (wantedOrder) {
    const { data, error } = await client.from('orders').select('id, order_number, client_name, client_phone')
      .eq('order_number', wantedOrder).is('deleted_at', null).limit(2)
    if (error) return fail(`تعذر قراءة الطلب: ${error.message}`)
    if (!data?.length) return fail(`لا يوجد طلب برقم ${wantedOrder}.`)
    if (data.length > 1) return fail(`يوجد أكثر من طلب برقم ${wantedOrder}.`)
    orderId = data[0].id as string
    orderNumber = String(data[0].order_number)
    phone = phone ?? normalizeReminderPhone(data[0].client_phone)
    customerName = customerName ?? (str(data[0].client_name, 120) || null)
  }

  const draft: ReminderDraft = {
    title, body, due_at: due.toISOString(), repeat, phone, customer_name: customerName, order_id: orderId, order_number: orderNumber,
  }
  const extras = [repeat !== 'none' ? REPEAT_AR[repeat] : '', orderNumber ? `الطلب ${orderNumber}` : '', phone ? 'مع زر اتصال' : ''].filter(Boolean)
  return { ok: true, value: { draft, summary: `«${title}» ${riyadhWhen(due, now)}${extras.length ? ` (${extras.join('، ')})` : ''}` } }
}

/** التذكيرات القادمة (للأداة list_reminders وللإلغاء). */
export async function upcomingReminders(client: SupabaseClient, now: Date = new Date()) {
  const { data, error } = await client.from(ASSISTANT_REMINDERS_TABLE)
    .select('id, title, body, due_at, repeat, customer_name, order_number')
    .eq('kind', 'reminder').eq('status', 'scheduled').order('due_at').limit(40)
  if (error) return { ok: false as const, error: `تعذر قراءة التذكيرات: ${error.message}` }
  return {
    ok: true as const,
    value: (data ?? []).map(row => ({
      id: row.id as string,
      title: row.title as string,
      when: riyadhWhen(String(row.due_at), now),
      repeat: REPEAT_AR[row.repeat as ReminderRepeat] || null,
      ...(row.body ? { note: row.body } : {}),
      ...(row.customer_name ? { customer: row.customer_name } : {}),
      ...(row.order_number ? { order: row.order_number } : {}),
    })),
  }
}
