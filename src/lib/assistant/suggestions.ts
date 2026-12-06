// اقتراحات «جرّب تسأل» في محادثة المساعد الجديدة، حسب ما هو مفتوح أمام المدير.
//
// - طلب مفتوح (نافذة تفاصيل/تعديل الطلب): تُبنى من حالة الطلب الحقيقية — تأخير، بلا خياط، بروفا قريبة، جاهز،
//   متبقٍ — فيظهر الأهم له أولًا. الصفوف يقرأها /api/assistant/suggestions/ ثم orderSuggestions هنا.
// - تعديل مفتوح (صفحة التعديل): نفس الفكرة من صف التعديل.
// - بلا طلب ولا تعديل: اقتراحات ثابتة حسب الصفحة (pageSuggestions) تُحسب في المتصفح مباشرة.
//
// ملف نقي بلا استيرادات: يستعمله المتصفح والخادم. الأيقونة مفتاح نصي تحوّله الواجهة إلى أيقونة.

export type SuggestionIcon = 'summary' | 'late' | 'tailor' | 'whatsapp' | 'money' | 'calendar' | 'customer' | 'alteration' | 'urgent' | 'sales'

export interface AssistantSuggestion {
  /** النص الظاهر على البطاقة */
  text: string
  /** السؤال الذي يُرسل عند الضغط (أوضح وأطول من النص) */
  ask: string
  icon: SuggestionIcon
  /** alert = يحتاج انتباه (تأخير، تجاوز موعد العميلة) */
  tone?: 'alert'
}

export interface SuggestionsFocus {
  kind: 'order' | 'alteration'
  number: string
  /** سطر قصير تحت العنوان: اسم العميلة والحالة */
  subtitle: string | null
}

const MAX = 4

const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
const dayOf = (value: unknown) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null)
const num = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0)
const riyal = (value: number) => `${Math.round(value).toLocaleString('en-US')} ريال`
const firstName = (value: unknown) => (typeof value === 'string' ? value.trim().split(/\s+/)[0] ?? '' : '')
const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت']

/** «اليوم»، «بكرا»، «الخميس»، أو التاريخ. */
function whenLabel(today: string, day: string): string {
  const diff = dayDiff(today, day)
  if (diff === 0) return 'اليوم'
  if (diff === 1) return 'بكرا'
  if (diff > 1 && diff < 7) return DAY_NAMES[new Date(`${day}T00:00:00Z`).getUTCDay()]
  return day
}
const daysWord = (count: number) => (count === 1 ? 'يوم' : count === 2 ? 'يومين' : count <= 10 ? `${count} أيام` : `${count} يوم`)

const ORDER_STATUS: Record<string, string> = {
  pending: 'جديد', in_progress: 'قيد الخياطة', completed: 'جاهز ولم يُستلم', delivered: 'مسلَّم', cancelled: 'ملغى',
}

/** يأخذ أول MAX بلا تكرار، بترتيب الأولوية التي أُضيفت بها. */
function pick(list: (AssistantSuggestion | null | false | '' | 0 | undefined)[]): AssistantSuggestion[] {
  const seen = new Set<string>()
  const out: AssistantSuggestion[] = []
  for (const item of list) {
    if (!item || seen.has(item.text)) continue
    seen.add(item.text)
    out.push(item)
    if (out.length === MAX) break
  }
  return out
}

export interface OrderRowForSuggestions {
  order_number: string
  client_name?: string | null
  status?: string | null
  remaining_amount?: number | string | null
  due_date?: string | null
  customer_due_date?: string | null
  proof_delivery_date?: string | null
  has_second_proof?: boolean | null
  second_proof_date?: string | null
  second_proof_completed?: boolean | null
  is_urgent?: boolean | null
  alteration_count?: number | null
  worker_id?: string | null
  cutter_id?: string | null
  cut_at?: string | null
}

export function orderSuggestions(order: OrderRowForSuggestions, today: string, tailor: string | null): { focus: SuggestionsFocus; suggestions: AssistantSuggestion[] } {
  const n = order.order_number
  const name = firstName(order.client_name) || 'العميلة'
  const status = String(order.status ?? '')
  const open = status === 'pending' || status === 'in_progress'
  const remaining = Math.max(0, num(order.remaining_amount))
  const due = dayOf(order.due_date)
  const customerDue = dayOf(order.customer_due_date)
  const lateDays = open && due ? dayDiff(due, today) : 0
  const customerLate = status !== 'delivered' && status !== 'cancelled' && customerDue ? dayDiff(customerDue, today) : 0
  const daysToDue = open && due ? dayDiff(today, due) : null

  // أقرب بروفا لم تمرّ (الأولى، ثم الثانية إن لم تكتمل).
  const proofs = [
    { label: 'البروفا', day: dayOf(order.proof_delivery_date) },
    { label: 'البروفا الثانية', day: order.has_second_proof && !order.second_proof_completed ? dayOf(order.second_proof_date) : null },
  ].filter(proof => proof.day && open && dayDiff(today, proof.day as string) >= 0 && dayDiff(today, proof.day as string) <= 3)
  const proof = proofs[0]

  const summary: AssistantSuggestion = { text: `لخّصلي الطلب ${n}`, ask: `لخصلي الطلب ${n}: الحالة، الخياط، المواعيد، والمدفوع والمتبقي.`, icon: 'summary' }
  const customer: AssistantSuggestion = { text: `شو تاريخ ${name} معنا؟`, ask: `شو تاريخ العميلة صاحبة الطلب ${n} معنا؟ (طلبات قبل، تعديلات، مشتريات أقمشة، ومتبقي مفتوح)`, icon: 'customer' }

  const suggestions = pick([
    customerLate > 0 && {
      tone: 'alert', icon: 'late',
      text: `تجاوز موعد ${name} ب${daysWord(customerLate)} — شو الحل؟`,
      ask: `الطلب ${n} تجاوز موعد العميلة ب${daysWord(customerLate)}. شو وضعه هلق ومين خياطه؟ اقترح حل، واكتبلي رسالة اعتذار لطيفة لـ${name} بموعد جديد واقعي.`,
    },
    lateDays > 0 && {
      tone: 'alert', icon: 'late',
      text: `متأخر ${daysWord(lateDays)} عن موعد الورشة — ليش؟`,
      ask: `الطلب ${n} متأخر ${daysWord(lateDays)} عن موعد الورشة. ${tailor ? `قديش عند ${tailor} طلبات قبله؟` : 'وما عليه خياط.'} اقترح حل يلحق موعد العميلة.`,
    },
    open && !order.worker_id && {
      icon: 'tailor',
      text: 'مين أنسب خياط لهالطلب؟',
      ask: `الطلب ${n} بلا خياط${due ? ` وموعده بالورشة ${due}` : ''}. اقترحلي أنسب خياط حسب ضغط كل واحد هالأسبوع، وجهّزلي الإسناد.`,
    },
    open && order.worker_id && tailor && lateDays <= 0 && {
      icon: 'tailor',
      text: `بيلحق ${tailor} الموعد؟`,
      ask: `الطلب ${n} عند ${tailor}${due ? ` وموعده بالورشة ${due}` : ''}. كم طلب عليه قبله ومعدّل إنجازه؟ بيلحق ولا لازم ننقله؟`,
    },
    status === 'pending' && order.worker_id && !order.cutter_id && !order.cut_at && {
      icon: 'tailor',
      text: 'مين يقص هالطلب؟',
      ask: `الطلب ${n} لسا ما انقص وما عليه قصّاص. اقترحلي مين يقصه وجهّز الإسناد.`,
    },
    proof && {
      icon: 'calendar',
      text: `ذكّر ${name} ب${proof.label} ${whenLabel(today, proof.day as string)}`,
      ask: `اكتبلي رسالة واتساب لـ${name} تذكّرها بموعد ${proof.label} ${whenLabel(today, proof.day as string)} (${proof.day}) للطلب ${n}.`,
    },
    open && daysToDue !== null && daysToDue >= 0 && daysToDue <= 3 && !order.is_urgent && {
      icon: 'urgent',
      text: `موعده ${whenLabel(today, due as string)} — نعلّمه مستعجل؟`,
      ask: `الطلب ${n} موعده بالورشة ${whenLabel(today, due as string)} (${due}). شو وضعه؟ وإذا لازم علّمه مستعجل.`,
    },
    status === 'completed' && {
      icon: 'whatsapp',
      text: `بلّغ ${name} إن فستانها جاهز`,
      ask: `الطلب ${n} جاهز. اكتبلي رسالة واتساب لـ${name} إن فستانها جاهز للاستلام${remaining > 0 ? ` واذكر المتبقي ${riyal(remaining)} بلطف` : ''}.`,
    },
    status === 'delivered' && remaining > 0 && {
      tone: 'alert', icon: 'money',
      text: `انسلّم وعليه ${riyal(remaining)} متبقي`,
      ask: `الطلب ${n} مسلَّم وباقي عليه ${riyal(remaining)}. تأكد من الدفعات، وإذا فعلًا باقي اكتبلي رسالة تذكير لطيفة لـ${name}.`,
    },
    status === 'delivered' && remaining <= 0 && {
      icon: 'whatsapp',
      text: `اسأل ${name} عن رأيها بالفستان`,
      ask: `اكتبلي رسالة واتساب لطيفة لـ${name} نشكرها على الطلب ${n} ونسألها إذا الفستان مريحها وعجبها.`,
    },
    num(order.alteration_count) > 0 && {
      icon: 'alteration',
      text: `شو صار بتعديلاته (${num(order.alteration_count)})؟`,
      ask: `شو تعديلات الطلب ${n}؟ نوعها وسببها ومين كان خياطه، وهل في نمط يتكرر؟`,
    },
    status === 'cancelled' && {
      icon: 'summary',
      text: 'ليش انلغى هالطلب؟',
      ask: `الطلب ${n} ملغى. شو تاريخه والملاحظات عليه؟ وهل في دفعة لازم تنرجع؟`,
    },
    summary,
    customer,
  ])

  const subtitle = [order.client_name?.trim(), ORDER_STATUS[status] ?? null, tailor && open ? `عند ${tailor}` : null].filter(Boolean).join(' · ')
  return { focus: { kind: 'order', number: n, subtitle: subtitle || null }, suggestions }
}

export interface AlterationRowForSuggestions {
  alteration_number: string
  client_name?: string | null
  status?: string | null
  remaining_amount?: number | string | null
  alteration_due_date?: string | null
  error_type?: string | null
  worker_id?: string | null
}

export function alterationSuggestions(
  alteration: AlterationRowForSuggestions, today: string, tailor: string | null, orderNumber: string | null,
): { focus: SuggestionsFocus; suggestions: AssistantSuggestion[] } {
  const n = alteration.alteration_number
  const name = firstName(alteration.client_name) || 'العميلة'
  const status = String(alteration.status ?? '')
  const open = status === 'pending' || status === 'in_progress'
  const remaining = Math.max(0, num(alteration.remaining_amount))
  const due = dayOf(alteration.alteration_due_date)
  const lateDays = open && due ? dayDiff(due, today) : 0

  const suggestions = pick([
    lateDays > 0 && {
      tone: 'alert', icon: 'late',
      text: `التعديل متأخر ${daysWord(lateDays)} — شو الحل؟`,
      ask: `التعديل ${n} متأخر ${daysWord(lateDays)} عن موعده. مين عليه وشو وضعه؟ واكتبلي رسالة لطيفة لـ${name} بموعد جديد.`,
    },
    status === 'completed' && {
      icon: 'whatsapp',
      text: `بلّغ ${name} إن التعديل جاهز`,
      ask: `التعديل ${n} جاهز. اكتبلي رسالة واتساب لـ${name} إنه جاهز للاستلام${remaining > 0 ? ` واذكر المتبقي ${riyal(remaining)} بلطف` : ''}.`,
    },
    alteration.error_type && {
      icon: 'alteration',
      text: 'ليش صار هالتعديل؟',
      ask: `التعديل ${n}: شو سببه (نوع الخطأ والملاحظات)، ومين كان خياط الطلب الأصلي؟ وهل تكرر نفس الخطأ عنده مؤخرًا؟`,
    },
    orderNumber && {
      icon: 'summary',
      text: `لخّصلي الطلب الأصلي ${orderNumber}`,
      ask: `لخصلي الطلب ${orderNumber} (الطلب الأصلي للتعديل ${n}): الخياط، المواعيد، وكم تعديل صار عليه.`,
    },
    { icon: 'summary', text: `لخّصلي التعديل ${n}`, ask: `لخصلي التعديل ${n}: النوع، السبب، الموعد، ومين أخذه${tailor ? ` (الخياط ${tailor})` : ''}.` },
    { icon: 'customer', text: `شو تاريخ ${name} معنا؟`, ask: `شو تاريخ العميلة صاحبة التعديل ${n} معنا؟ (طلبات، تعديلات سابقة، مشتريات أقمشة)` },
  ])

  const subtitle = [alteration.client_name?.trim(), ORDER_STATUS[status] ?? null].filter(Boolean).join(' · ')
  return { focus: { kind: 'alteration', number: n, subtitle: subtitle || null }, suggestions }
}

// ---------------------------------------------------------------- حسب الصفحة (بلا طلب مفتوح)

const s = (text: string, icon: SuggestionIcon, ask = text): AssistantSuggestion => ({ text, ask, icon })

const GENERAL: AssistantSuggestion[] = [
  s('شو أهم شي اليوم؟', 'summary'),
  s('كم مبيعات الأقمشة هذا الشهر؟', 'sales'),
  s('مين الخياط اللي عليه أكثر طلبات متأخرة؟', 'tailor'),
  s('شو الطلبات اللي موعدها هذا الأسبوع وبلا خياط؟', 'calendar'),
]

const BY_PAGE: [RegExp, AssistantSuggestion[]][] = [
  [/^\/dashboard\/alterations/, [
    s('شو التعديلات المتأخرة عن موعدها؟', 'late'),
    s('كم تعديل صار هالشهر وشو أكثر سبب؟', 'alteration', 'كم تعديل صار هالشهر؟ وشو أكثر الأسباب ومين الخياطين اللي تكررت أخطاؤهم؟'),
    s('شو التعديلات الجاهزة وما انستلمت؟', 'whatsapp'),
    s('مين خياط بتتكرر عنده التعديلات؟', 'tailor', 'مين الخياط اللي بتتكرر على طلباته التعديلات بسبب خطأ آخر شهرين؟'),
  ]],
  [/^\/dashboard\/(accounting\/fabrics|fabrics|fabric-manager)/, [
    s('كم مبيعات الأقمشة هذا الشهر؟', 'sales', 'كم مبيعات الأقمشة هذا الشهر مقارنة بنفس الفترة من الشهر الماضي؟ وكم كاش وكم شبكة؟'),
    s('شو أكثر الأقمشة مبيعًا هالشهر؟', 'sales', 'شو أكثر الأقمشة مبيعًا هالشهر بالأمتار والمبلغ؟'),
    s('كم مبيعات الأقمشة اليوم؟', 'money', 'كم مبيعات الأقمشة اليوم؟ وكم كاش وكم شبكة؟'),
    s('شو طلبات المتجر اللي لسا ما تجهزت؟', 'calendar', 'شو طلبات المتجر المدفوعة اللي لسا ما تجهزت؟'),
  ]],
  [/^\/dashboard\/(worker-monitoring|workers|workshop-manager)/, [
    s('مين عليه ضغط هالأسبوع؟', 'tailor', 'مين من الخياطين عليه ضغط هالأسبوع أكتر من معدله؟ واقترح توزيع.'),
    s('مين الخياط اللي عليه أكثر طلبات متأخرة؟', 'late'),
    s('كم خلّص كل خياط هالشهر؟', 'summary', 'كم طلب خلّص كل خياط هالشهر مقارنة بالشهر الماضي؟'),
    s('شو الطلبات اللي لسا ما انقصت؟', 'calendar', 'شو الطلبات اللي موعدها قريب ولسا ما انقصت أو ما عليها قصّاص؟'),
  ]],
  [/^\/dashboard\/completed-orders/, [
    s('شو الجاهز من أكتر من أسبوع وما انستلم؟', 'late', 'شو الطلبات الجاهزة من أكتر من أسبوع وما انستلمت؟ وكم المتبقي عليها؟'),
    s('كم مجموع المتبقي على الطلبات الجاهزة؟', 'money'),
    s('مين لازم نبلّغها إن فستانها جاهز؟', 'whatsapp', 'مين من العميلات طلبها جاهز وما انبعتلها رسالة؟ جهّزلي الرسائل.'),
  ]],
  [/^\/dashboard\/delivered-orders/, [
    s('كم طلب سلّمنا هالشهر؟', 'summary', 'كم طلب سلّمنا هالشهر وكم دخلهم مقارنة بالشهر الماضي؟'),
    s('في طلبات مسلّمة وعليها متبقي؟', 'money', 'في طلبات مسلَّمة وباقي عليها مبلغ؟ اعرضها مع المتبقي.'),
    s('كم تعديل رجع على طلبات هالشهر؟', 'alteration', 'من الطلبات المسلَّمة هالشهر، كم واحد رجع بتعديل وشو الأسباب؟'),
  ]],
  [/^\/dashboard\/(appointments|order-schedule)/, [
    s('مين عندها بروفا اليوم؟', 'calendar'),
    s('شو مواعيد بكرا؟', 'calendar', 'شو المواعيد والبروفات والاستلامات بكرا؟'),
    s('شو الطلبات اللي موعدها هذا الأسبوع وبلا خياط؟', 'tailor'),
    s('مين يوم ضاغط هالأسبوع؟', 'late', 'أي يوم هالأسبوع عليه أكتر مواعيد تسليم؟ وهل في خطر تأخير؟'),
  ]],
  [/^\/dashboard\/add-order/, [
    s('مين أنسب خياط لطلب جديد؟', 'tailor', 'لو أخذنا طلب جديد موعده بعد أسبوعين، مين أنسب خياط حسب الضغط؟'),
    s('أي موعد تسليم واقعي هلق؟', 'calendar', 'حسب ضغط الورشة هلق، شو أقرب موعد تسليم واقعي أعطيه لعميلة جديدة؟'),
    s('كم طلب موعده بنفس الأسبوع؟', 'summary', 'كم طلب موعده بالورشة الأسبوع الجاي وبعده؟'),
  ]],
  [/^\/dashboard\/orders/, [
    s('اعرضلي الطلبات المتأخرة', 'late', 'اعرضلي الطلبات المتأخرة عن موعد الورشة مرتبة حسب التأخير.'),
    s('شو الطلبات اللي موعدها هذا الأسبوع وبلا خياط؟', 'tailor'),
    s('مين عندها بروفا اليوم؟', 'calendar'),
    s('في طلبات تجاوزت موعد العميلة؟', 'late', 'شو الطلبات اللي تجاوزت موعد العميلة؟ ومين خياطها؟'),
  ]],
  [/^\/dashboard\/(accounting|reports|daily-report|accountant)/, [
    s('كم مبيعات كامل المؤسسة هالشهر؟', 'sales', 'كم مبيعات كامل المؤسسة هالشهر (تفصيل، أقمشة، نسائي) مقارنة بالشهر الماضي؟'),
    s('كم كاش وكم شبكة هالشهر؟', 'money'),
    s('شو أفضل يوم مبيعات هالشهر؟', 'sales'),
    s('كم المتبقي المفتوح على الطلبات؟', 'money', 'كم مجموع المتبقي على الطلبات المفتوحة والجاهزة؟'),
  ]],
]

export function pageSuggestions(path: string | null | undefined): AssistantSuggestion[] {
  if (!path) return GENERAL
  return BY_PAGE.find(([pattern]) => pattern.test(path))?.[1] ?? GENERAL
}
