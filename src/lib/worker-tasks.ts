/**
 * منطق «مهام العامل» المشترك بين الواجهة والخادم (8 ديسمبر 2026):
 * أي تعديل يحتاج زر «انتهى التعديل»، متى يعود الطلب المكتمل لقائمة العامل، موعد البروفا الثانية،
 * والتنبيهات (داخل الصفحة وعلى الجوال).
 *
 * قرارات المالك:
 *   • البروفا الأولى ينهيها غير العامل — لا زر للعامل، وتعديلاتها بلا علامة انتهاء.
 *   • البروفا الثانية: زر العامل الموجود + تذكير يوم موعدها (12 الظهر و4 العصر) + تحذير إن ظهر
 *     تعديل بروفا ثانية والعامل لم يضغط الزر.
 *   • تعديلات البروفا الثانية وأي تعديل بعد إنهاء الفستان: زر «انتهى التعديل» لكل تعديل.
 *   • لا إنهاء للفستان قبل البروفا الثانية وتعديلاتها.
 *   • الطلب المكتمل الذي جاءه تعديل يعود لقائمة العامل الحالية (وعند المدير يبقى في المكتملة).
 *   • تذكيرات اكتمال الفستان قليلة (مرة يوم التسليم).
 */

export interface WorkerTaskAlteration {
  id: string
  alteration_number?: string | null
  alteration_type: 'first_proof' | 'second_proof' | 'after_delivery' | string
  created_at: string
  status: string
  worker_done_at?: string | null
  worker_done_late?: boolean | null
  /** false = تعديل قديم قبل تشغيل الميزة — لا يُتابَع */
  worker_done_tracked?: boolean | null
  original_order_id: string | null
}

export interface WorkerTaskOrder {
  id: string
  status: string
  client_name?: string | null
  order_number?: string | null
  due_date?: string | null
  has_second_proof?: boolean | null
  second_proof_completed?: boolean | null
  second_proof_date?: string | null
  worker_completed_at?: string | null
  deleted_at?: string | null
}

const OPEN_ORDER_STATUSES = new Set(['pending', 'in_progress'])
const FINISHED_ORDER_STATUSES = new Set(['completed', 'delivered'])

/** كم يوماً بعد إضافة التعديل نبدأ نسأل العامل «خلصته؟» */
export const OPEN_ALTERATION_REMINDER_DAYS = 2

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN)

/** تاريخ اليوم بتوقيت الرياض YYYY-MM-DD */
export function riyadhDateKey(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
}

/** الساعة الحالية بتوقيت الرياض (0–23) */
export function riyadhHour(date: Date = new Date()): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Riyadh', hour: '2-digit', hour12: false }).format(date)) % 24
}

function shiftDateKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.slice(0, 10).split('-').map(Number)
  const shifted = new Date(Date.UTC(y, m - 1, d + days))
  return shifted.toISOString().slice(0, 10)
}

/** موعد البروفا الثانية كما تعرضه صفحة الطلبات: المعدّل يدوياً وإلا (التسليم − يوم). */
export function secondProofDateOf(order: WorkerTaskOrder): string | null {
  if (!order.has_second_proof) return null
  if (order.second_proof_date) return order.second_proof_date.slice(0, 10)
  if (order.due_date) return shiftDateKey(order.due_date, -1)
  return null
}

export function isTrackedAlteration(alteration: WorkerTaskAlteration): boolean {
  return alteration.status !== 'cancelled' && alteration.worker_done_tracked !== false
}

/** تعديل جاء بعد أن أنهى العامل الفستان (أو والطلب مكتمل/مسلَّم أصلاً). */
export function isAfterWorkerCompletion(alteration: WorkerTaskAlteration, order: WorkerTaskOrder): boolean {
  const completedAt = time(order.worker_completed_at)
  if (!Number.isNaN(completedAt)) return time(alteration.created_at) > completedAt
  return FINISHED_ORDER_STATUSES.has(order.status)
}

/** هل لهذا التعديل زر «انتهى التعديل» عند العامل؟ */
export function alterationNeedsWorkerButton(alteration: WorkerTaskAlteration, order: WorkerTaskOrder): boolean {
  if (!isTrackedAlteration(alteration)) return false
  if (alteration.alteration_type === 'second_proof' || alteration.alteration_type === 'after_delivery') return true
  return isAfterWorkerCompletion(alteration, order)
}

export function isOpenWorkerAlteration(alteration: WorkerTaskAlteration, order: WorkerTaskOrder): boolean {
  return alterationNeedsWorkerButton(alteration, order) && !alteration.worker_done_at
}

/** الطلب المكتمل/المسلَّم يعود لقائمة العامل الحالية ما دام عليه تعديل مفتوح. */
export function orderReturnsToWorker(order: WorkerTaskOrder, alterations: WorkerTaskAlteration[]): boolean {
  return FINISHED_ORDER_STATUSES.has(order.status) && alterations.some(a => isOpenWorkerAlteration(a, order))
}

export function trackedSecondProofAlterations(alterations: WorkerTaskAlteration[]): WorkerTaskAlteration[] {
  return alterations
    .filter(a => isTrackedAlteration(a) && a.alteration_type === 'second_proof')
    .sort((a, b) => time(a.created_at) - time(b.created_at))
}

/** سبب منع «إنهاء الطلب» — null إن كان مسموحاً. */
export function completionBlocker(
  order: WorkerTaskOrder,
  alterations: WorkerTaskAlteration[],
): 'second_proof_not_marked' | 'second_proof_alteration_open' | null {
  if (order.has_second_proof && !order.second_proof_completed) return 'second_proof_not_marked'
  if (trackedSecondProofAlterations(alterations).some(a => !a.worker_done_at)) return 'second_proof_alteration_open'
  return null
}

/** يوم دخول البروفا الثانية/التسليم بالنسبة لليوم: سالب = فات. */
export function daysUntil(dateKey: string | null | undefined, today: string = riyadhDateKey()): number | null {
  if (!dateKey) return null
  const [ay, am, ad] = dateKey.slice(0, 10).split('-').map(Number)
  const [by, bm, bd] = today.split('-').map(Number)
  return Math.round((Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd)) / 86_400_000)
}

// ---------------------------------------------------------------------------
// نوافذ التذكير داخل صفحة الطلبات عند العامل
// ---------------------------------------------------------------------------

export type WorkerPrompt =
  /** تعديل بروفا ثانية ظهر والعامل لم يضغط «البروفا الثانية جاهزة» */
  | { key: string; kind: 'second_proof_unmarked'; order: WorkerTaskOrder; alteration: WorkerTaskAlteration }
  /** يوم البروفا الثانية (أو فات) ولم يضغط الزر */
  | { key: string; kind: 'second_proof_due'; order: WorkerTaskOrder; dateKey: string; daysLate: number }
  /** جاء تعديل أحدث على نفس الطلب والتعديل السابق غير معلَّم */
  | { key: string; kind: 'alteration_superseded'; order: WorkerTaskOrder; alteration: WorkerTaskAlteration }
  /** تعديل مفتوح منذ يومين أو أكثر */
  | { key: string; kind: 'alteration_open'; order: WorkerTaskOrder; alteration: WorkerTaskAlteration; days: number }

export function computeWorkerPrompts(
  orders: WorkerTaskOrder[],
  alterationsByOrder: Map<string, WorkerTaskAlteration[]>,
  now: Date = new Date(),
): WorkerPrompt[] {
  const today = riyadhDateKey(now)
  const prompts: WorkerPrompt[] = []
  for (const order of orders) {
    if (order.deleted_at) continue
    const alterations = alterationsByOrder.get(order.id) ?? []
    const secondProofAlterations = trackedSecondProofAlterations(alterations)

    if (order.has_second_proof && !order.second_proof_completed) {
      if (secondProofAlterations.length > 0) {
        prompts.push({ key: `spu:${order.id}`, kind: 'second_proof_unmarked', order, alteration: secondProofAlterations[0] })
      } else if (OPEN_ORDER_STATUSES.has(order.status)) {
        const dateKey = secondProofDateOf(order)
        const until = daysUntil(dateKey, today)
        if (dateKey && until !== null && until <= 0) {
          prompts.push({ key: `spd:${order.id}:${today}`, kind: 'second_proof_due', order, dateKey, daysLate: -until })
        }
      }
    }

    const sorted = [...alterations].filter(a => a.status !== 'cancelled').sort((a, b) => time(a.created_at) - time(b.created_at))
    for (const alteration of sorted) {
      if (!isOpenWorkerAlteration(alteration, order)) continue
      const newer = sorted.some(other => other.id !== alteration.id && time(other.created_at) > time(alteration.created_at))
      if (newer) {
        prompts.push({ key: `alts:${alteration.id}`, kind: 'alteration_superseded', order, alteration })
        continue
      }
      const days = Math.floor((now.getTime() - time(alteration.created_at)) / 86_400_000)
      if (days >= OPEN_ALTERATION_REMINDER_DAYS) {
        prompts.push({ key: `alto:${alteration.id}:${today}`, kind: 'alteration_open', order, alteration, days })
      }
    }
  }
  // الأشد أولاً: التحذيرات قبل الأسئلة
  const rank: Record<WorkerPrompt['kind'], number> = {
    second_proof_unmarked: 0, alteration_superseded: 1, second_proof_due: 2, alteration_open: 3,
  }
  return prompts.sort((a, b) => rank[a.kind] - rank[b.kind])
}

// ---------------------------------------------------------------------------
// نصوص إشعارات الجوال (بالهندية — لغة العمال)
// ---------------------------------------------------------------------------

const names = (list: string[]) => {
  const unique = [...new Set(list.filter(Boolean))]
  return unique.length > 3 ? `${unique.slice(0, 3).join('، ')} +${unique.length - 3}` : unique.join('، ')
}

export const workerPushText = {
  test: () => ({ title: 'Yasmin Al-Sham', body: 'इस फ़ोन पर रिमाइंडर चालू हैं ✅', dir: 'ltr' as const, lang: 'hi' }),
  newAlteration: (client: string, orderNumber: string | null | undefined) => ({
    title: '✂️ नया बदलाव (अल्टरेशन)',
    body: `${client}${orderNumber ? ` #${orderNumber}` : ''} की ड्रेस पर नया बदलाव आया है। काम पूरा होते ही “बदलाव पूरा हुआ” बटन दबाएँ।`,
    dir: 'ltr' as const,
    lang: 'hi',
  }),
  secondProofDay: (clients: string[]) => ({
    title: '⏰ आज दूसरे प्रूफ़ का दिन है',
    body: `${names(clients)} — क्या दूसरा प्रूफ़ तैयार है? तैयार होते ही “दूसरा प्रूफ़ तैयार” बटन दबाएँ।`,
    dir: 'ltr' as const,
    lang: 'hi',
  }),
  openAlterations: (count: number, clients: string[]) => ({
    title: `✂️ ${count} बदलाव अभी बाकी हैं`,
    body: `${names(clients)} — बदलाव पूरा हो गया हो तो अभी “बदलाव पूरा हुआ” दबाएँ।`,
    dir: 'ltr' as const,
    lang: 'hi',
  }),
  // مدير الورشة حاول اختبار البروفا الثانية والخياط لم يعلّمها جاهزة (قفل مراقب الجودة)
  secondProofRequested: (client: string, orderNumber: string | null | undefined) => ({
    title: '🔔 मैनेजर दूसरे प्रूफ़ की जाँच का इंतज़ार कर रहा है',
    body: `${client}${orderNumber ? ` #${orderNumber}` : ''} — जाँच रुकी हुई है। प्रूफ़ तैयार हो तो अभी “दूसरा प्रूफ़ तैयार” बटन दबाएँ।`,
    dir: 'ltr' as const,
    lang: 'hi',
  }),
  dressDue: (clients: string[]) => ({
    title: '👗 आज ड्रेस की डिलीवरी की तारीख है',
    body: `${names(clients)} — ड्रेस पूरी होते ही “ऑर्डर पूरा करें” दबाएँ।`,
    dir: 'ltr' as const,
    lang: 'hi',
  }),
}
