// فقاعة المساعد على جوال المدير (android/assistantbubble):
//   1. «مين عم يتصل؟»: عند رنين الجوال يبحث التطبيق عن الرقم في الطلبات والتعديلات (lookupCaller)
//      ويعرض اسم الزبونة وطلباتها فوق شاشة الاتصال مع زر «افتح طلبها».
//   2. تسجيلات المكالمات: مسجّل سامسونج يحفظ المكالمة ⇒ التطبيق يرفعها إلى التخزين الخاص (ASSISTANT_CALLS_BUCKET)
//      ⇒ رسالة pending في assistant_messages فيها meta.call ⇒ جسر المساعد على كمبيوتر المالك يفرّغها (Soniox)
//      ويطلب من Opus تلخيص ما تريده الزبونة واقتراح الخطوات (propose_action / open_on_screen). الصوت يُحذف بعد التفريغ.
//
// يُحمَّل من الجسر (بلا مسارات @/) ومن مسارات الـ API، فلا يستورد شيئًا من المشروع.

import type { SupabaseClient } from '@supabase/supabase-js'

export const ASSISTANT_CALLS_BUCKET = 'assistant-calls'
/** حدّ حجم تسجيل المكالمة (m4a من سامسونج ≈ 0.5–1 ميغابايت للدقيقة). */
export const ASSISTANT_CALL_MAX_BYTES = 60 * 1024 * 1024
export const ASSISTANT_CALL_MIN_SECONDS = 8
export const ASSISTANT_CALL_MAX_SECONDS = 2 * 60 * 60

export type CallDirection = 'in' | 'out'

export interface AssistantCallMeta {
  /** مسار الملف في ASSISTANT_CALLS_BUCKET: <user_id>/<uuid>.<ext> */
  path: string
  phone: string
  /** phoneKey(phone): للبحث عن مكالمات نفس الزبونة (ذاكرة البطاقة، سجل المكالمات بالطلب) */
  phoneKey?: string
  direction: CallDirection
  startedAt: string
  durationSec: number
  customerName?: string | null
  orderNumbers?: string[]
  transcript?: string
  transcriptError?: string
}

export interface CallerOrder {
  id: string
  number: string
  status: string
  statusLabel: string
  dueDate: string | null
  proofDate: string | null
  remaining: number | null
}

export interface CallerAlteration {
  id: string
  number: string
  dueDate: string | null
  remaining: number | null
}

/** مكالمة سابقة لُخّصت: للبطاقة عند الرنين، ولسجل المكالمات في نافذة الطلب، ولأداة call_history. */
export interface PastCall {
  /** معرّف رسالة المكالمة في assistant_messages: به يُقرأ نصها كاملًا (callTranscript) */
  id: string
  conversationId: string
  at: string
  direction: CallDirection
  durationSec: number
  phone: string
  customerName: string | null
  /** أول فقرة من رد المساعد (شو بدها وشو اتفقنا) */
  summary: string | null
  /** رد المساعد كاملًا */
  reply: string | null
  transcript: string | null
  status: string
}

export interface CallerInfo {
  phone: string
  name: string | null
  orders: CallerOrder[]
  alterations: CallerAlteration[]
  /** آخر مكالمتين ملخّصتين مع نفس الرقم */
  lastCalls?: Pick<PastCall, 'at' | 'direction' | 'summary'>[]
  /** للمكالمة الفائتة: رقم واتساب دولي ورسالة جاهزة حسب حالة طلبها */
  whatsappPhone?: string
  missedMessage?: string
}

const ORDER_STATUS_LABELS: Record<string, string> = {
  pending: 'جديد', in_progress: 'قيد الخياطة', completed: 'جاهز ولم يُستلم', delivered: 'مسلَّم', cancelled: 'ملغى',
}

/**
 * مفتاح المطابقة: آخر 9 أرقام لجوال سعودي (5xxxxxxxx) مهما كانت كتابته: 05…، 9665…، +9665…، 009665…
 * غير ذلك: الأرقام كما هي (7 أرقام على الأقل). يرجع '' إن لم يصلح للبحث.
 */
export function phoneKey(raw: unknown): string {
  const digits = String(raw ?? '').replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, '')
  const saudi = digits.match(/(?:^|966|0)(5\d{8})$/)
  if (saudi) return saudi[1]
  return digits.length >= 7 && digits.length <= 15 ? digits : ''
}

/** 05xxxxxxxx للعرض. */
export function displayPhone(raw: unknown): string {
  const key = phoneKey(raw)
  return /^5\d{8}$/.test(key) ? `0${key}` : key
}

const num = (value: unknown) => (value === null || value === undefined || value === '' ? null : Number(value))

/** من صاحبة الرقم؟ آخر طلباتها (المفتوحة أولًا) وتعديلاتها في آخر 90 يومًا. */
export async function lookupCaller(db: SupabaseClient, rawPhone: unknown): Promise<CallerInfo | null> {
  const key = phoneKey(rawPhone)
  if (!key) return null
  const since = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10)
  // ذاكرة المكالمات بالتوازي مع الطلبات (كانت بعدها): البطاقة تطلع وقت الرنين، كل جزء من الثانية مهم.
  const [orders, alterations, history] = await Promise.all([
    db.from('orders')
      .select('id, order_number, client_name, status, due_date, proof_delivery_date, second_proof_date, remaining_amount, created_at')
      .ilike('client_phone', `%${key}`).is('deleted_at', null).order('created_at', { ascending: false }).limit(12),
    db.from('alterations')
      .select('id, alteration_number, client_name, alteration_due_date, remaining_amount, order_received_date, created_at')
      .ilike('client_phone', `%${key}`).gte('order_received_date', since).order('created_at', { ascending: false }).limit(3),
    callHistory(db, { phone: key, limit: 4 }).catch(() => []),
  ])
  if (orders.error) throw new Error(orders.error.message)
  if (alterations.error) throw new Error(alterations.error.message)

  const orderRows = orders.data ?? []
  const open = orderRows.filter(row => row.status !== 'delivered' && row.status !== 'cancelled')
  const recent = orderRows.filter(row => row.status === 'delivered').slice(0, Math.max(0, 3 - open.length))
  const today = new Date().toISOString().slice(0, 10)
  const nextProof = (row: { proof_delivery_date?: string | null; second_proof_date?: string | null }) =>
    [row.proof_delivery_date, row.second_proof_date].filter((date): date is string => !!date && date >= today).sort()[0] ?? null

  const name = [...orderRows, ...(alterations.data ?? [])]
    .map(row => String((row as { client_name?: unknown }).client_name ?? '').trim()).find(Boolean) ?? null
  const lastCalls = history
    .filter(call => call.summary).slice(0, 2).map(call => ({ at: call.at, direction: call.direction, summary: call.summary }))
  if (!orderRows.length && !(alterations.data ?? []).length) {
    return { phone: displayPhone(key), name: null, orders: [], alterations: [], lastCalls, whatsappPhone: whatsappPhone(key), missedMessage: missedCallMessage({ name: null, orders: [] }) }
  }

  const info: CallerInfo = {
    phone: displayPhone(key),
    name,
    orders: [...open, ...recent].slice(0, 5).map(row => ({
      id: String(row.id),
      number: String(row.order_number),
      status: String(row.status),
      statusLabel: ORDER_STATUS_LABELS[String(row.status)] ?? String(row.status),
      dueDate: row.due_date ?? null,
      proofDate: nextProof(row),
      remaining: num(row.remaining_amount),
    })),
    alterations: (alterations.data ?? []).map(row => ({
      id: String(row.id),
      number: String(row.alteration_number),
      dueDate: row.alteration_due_date ?? null,
      remaining: num(row.remaining_amount),
    })),
    lastCalls,
    whatsappPhone: whatsappPhone(key),
  }
  info.missedMessage = missedCallMessage(info)
  return info
}

const ASSISTANT_MESSAGES = 'assistant_messages'

/** أول فقرة مفيدة من رد المساعد (بلا عناوين ونقاط تنسيق) مقصوصة على max حرف. */
export function replySummary(reply: string | null | undefined, max = 220): string | null {
  const text = String(reply ?? '').trim()
  if (!text) return null
  const first = text.split(/\n\s*\n/).filter(part => !/^\s*#/.test(part))
    .map(part => part.replace(/^[>*\-\s]+/gm, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()).find(Boolean) ?? ''
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first || null
}

/**
 * مكالمات الفقاعة المحفوظة (الأحدث أولًا): لرقم واحد أو لكل الأرقام خلال days يومًا.
 * withTranscripts=false يُرجع transcript فارغًا (أخف للبطاقة والقوائم).
 */
export async function callHistory(
  db: SupabaseClient,
  options: { phone?: unknown; days?: number; limit?: number; withTranscripts?: boolean; userId?: string; search?: string },
): Promise<PastCall[]> {
  const key = options.phone === undefined || options.phone === null || options.phone === '' ? '' : phoneKey(options.phone)
  if (options.phone && !key) return []
  let query = db.from(ASSISTANT_MESSAGES)
    .select('id, conversation_id, created_at, status, meta')
    .eq('role', 'user').not('meta->call', 'is', null)
    .order('created_at', { ascending: false }).limit(Math.max(1, Math.min(200, options.limit ?? 20)))
  if (key) query = query.eq('meta->call->>phoneKey', key)
  if (options.userId) query = query.eq('user_id', options.userId)
  if (options.days) query = query.gte('created_at', new Date(Date.now() - options.days * 86_400_000).toISOString())
  // بحث في نص المكالمة نفسه (ما قيل فيها)، لا في الملخص.
  const search = String(options.search ?? '').replace(/[%_\\]/g, ' ').replace(/\s+/g, ' ').trim()
  if (search) query = query.ilike('meta->call->>transcript', `%${search}%`)
  const { data: rows, error } = await query
  if (error) throw new Error(error.message)
  if (!rows?.length) return []
  // رد المساعد على رسالة المكالمة نفسها (reply_to)، لا أي رد لاحق في نفس المحادثة.
  const { data: replies, error: replyError } = await db.from(ASSISTANT_MESSAGES)
    .select('reply_to, content').eq('role', 'assistant').in('reply_to', rows.map(row => row.id))
  if (replyError) throw new Error(replyError.message)
  const replyOf = new Map((replies ?? []).map(row => [row.reply_to, String(row.content ?? '')]))
  return rows.map(row => {
    const call = ((row.meta as { call?: AssistantCallMeta } | null)?.call ?? {}) as AssistantCallMeta
    const reply = replyOf.get(row.id) ?? null
    return {
      id: String(row.id),
      conversationId: String(row.conversation_id),
      at: call.startedAt || String(row.created_at),
      direction: call.direction === 'out' ? 'out' : 'in',
      durationSec: Number(call.durationSec) || 0,
      phone: displayPhone(call.phone),
      customerName: call.customerName ?? null,
      summary: replySummary(reply),
      reply,
      transcript: options.withTranscripts ? (call.transcript ?? null) : null,
      status: String(row.status),
    }
  })
}

/** أقصى ما يُرجع من نص المكالمة في قراءة واحدة؛ الأطول يُكمَّل بـ offset. */
export const CALL_TRANSCRIPT_PAGE = 18_000

export interface CallTranscriptPage {
  id: string
  at: string
  direction: CallDirection
  durationSec: number
  phone: string
  customerName: string | null
  orderNumbers: string[]
  /** رد المساعد بعد المكالمة كاملًا (الخلاصة وما اقترحه) */
  summary: string | null
  transcript: string
  totalChars: number
  offset: number
  /** موضع تكملة النص إن بقي منه شيء */
  nextOffset: number | null
  transcriptError: string | null
}

/**
 * نص مكالمة واحدة كاملًا كما فُرّغ (meta.call.transcript يبقى محفوظًا دائمًا مع رسالة المكالمة؛ الصوت وحده يُحذف).
 * المكالمة الطويلة تُقرأ على صفحات: القطع عند نهاية سطر حتى لا تنقسم جملة متحدث.
 */
export async function callTranscript(db: SupabaseClient, input: { id?: unknown; offset?: unknown }): Promise<CallTranscriptPage | null> {
  const id = String(input.id ?? '').trim()
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const { data: row, error } = await db.from(ASSISTANT_MESSAGES).select('id, created_at, meta')
    .eq('id', id).eq('role', 'user').not('meta->call', 'is', null).maybeSingle()
  if (error) throw new Error(error.message)
  if (!row) return null
  const call = ((row.meta as { call?: AssistantCallMeta } | null)?.call ?? {}) as AssistantCallMeta
  const { data: reply } = await db.from(ASSISTANT_MESSAGES).select('content').eq('role', 'assistant').eq('reply_to', id).limit(1)
  const full = String(call.transcript ?? '')
  const offset = Math.max(0, Math.min(full.length, Math.trunc(Number(input.offset)) || 0))
  let end = Math.min(full.length, offset + CALL_TRANSCRIPT_PAGE)
  if (end < full.length) {
    const lineEnd = full.lastIndexOf('\n', end)
    if (lineEnd > offset + CALL_TRANSCRIPT_PAGE / 2) end = lineEnd
  }
  return {
    id,
    at: call.startedAt || String(row.created_at),
    direction: call.direction === 'out' ? 'out' : 'in',
    durationSec: Number(call.durationSec) || 0,
    phone: displayPhone(call.phone),
    customerName: call.customerName ?? null,
    orderNumbers: Array.isArray(call.orderNumbers) ? call.orderNumbers.map(String) : [],
    summary: reply?.[0]?.content ? String(reply[0].content) : null,
    transcript: full.slice(offset, end),
    totalChars: full.length,
    offset,
    nextOffset: end < full.length ? end : null,
    transcriptError: call.transcriptError ?? null,
  }
}

/** مقطع من نص المكالمة حول أول موضع للكلمة المبحوث عنها. */
export function transcriptSnippet(transcript: string | null | undefined, search: string, around = 220): string | null {
  const text = String(transcript ?? '')
  const needle = search.trim()
  if (!text || !needle) return null
  const at = text.indexOf(needle)
  if (at < 0) return null
  const from = Math.max(0, at - around)
  const to = Math.min(text.length, at + needle.length + around)
  return `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`
}

/** رقم واتساب دولي بلا + (9665xxxxxxxx) أو '' */
export function whatsappPhone(raw: unknown): string {
  const key = phoneKey(raw)
  return /^5\d{8}$/.test(key) ? `966${key}` : key.length >= 10 ? key : ''
}

/** رسالة واتساب جاهزة لمكالمة فائتة، من حالة طلبها الحقيقية (بلا ذكاء اصطناعي: فورية ومجانية). */
export function missedCallMessage(caller: Pick<CallerInfo, 'name' | 'orders'>): string {
  const first = String(caller.name ?? '').trim().split(/\s+/)[0]
  const hello = first ? `أهلين ${first} 🌸` : 'أهلين 🌸'
  const open = caller.orders.filter(order => order.status !== 'delivered' && order.status !== 'cancelled')
  const ready = open.find(order => order.status === 'completed')
  const sign = '\nياسمين الشام'
  if (ready) return `${hello}\nشفت اتصالك وما قدرت رد. فستانك (طلب ${ready.number}) جاهز للاستلام، ومنتشرف فيكِ بأي وقت يناسبك.${sign}`
  const proof = open.find(order => order.proofDate)
  if (proof) return `${hello}\nشفت اتصالك وما قدرت رد. موعد البروفا لطلبك ${proof.number} بتاريخ ${proof.proofDate}. إذا بدك شي أو تغيير بالموعد ابعتيلي هون.${sign}`
  return `${hello}\nشفت اتصالك وما قدرت رد، رح ارجعلك بأقرب وقت. إذا في شي مستعجل ابعتيلي هون.${sign}`
}

const duration = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`

/** ما يظهر في المحادثة مكان رسالة المدير. */
export function callLabel(call: Pick<AssistantCallMeta, 'direction' | 'phone' | 'customerName' | 'durationSec'>): string {
  const who = call.customerName ? `${call.customerName} (${displayPhone(call.phone)})` : displayPhone(call.phone) || 'رقم مخفي'
  return `📞 مكالمة ${call.direction === 'out' ? 'صادرة إلى' : 'واردة من'} ${who} · ${duration(call.durationSec)}`
}

/** السؤال الذي يصل إلى Opus بعد تفريغ المكالمة. */
export function buildCallQuestion(call: AssistantCallMeta, transcript: string): string {
  const who = call.customerName ? `الزبونة «${call.customerName}»` : 'رقم غير مسجّل في النظام (قد تكون زبونة جديدة)'
  const orders = call.orderNumbers?.length ? ` طلباتها: ${call.orderNumbers.join('، ')}.` : ''
  return `هذا تفريغ آلي لمكالمة هاتفية ${call.direction === 'out' ? 'اتصلتُ فيها أنا' : 'وردتني'} مع ${who}، رقمها ${displayPhone(call.phone)}، المدة ${duration(call.durationSec)}، الوقت ${call.startedAt}.${orders}
المتحدثون مرقّمون آليًا: واحد منهم أنا (صاحب المحل) والآخر الطرف الثاني؛ استنتج من الكلام من هو من. التفريغ قد يخطئ في بعض الكلمات.

المطلوب:
1. بسطرين أو ثلاثة: شو بدها بالضبط، وشو اتفقنا عليه (مواعيد، مبالغ، تعديلات، قماش).
2. اربطها بطلبها أو تعديلها من النظام إن وُجد (تحقق بالأدوات لا بالتخمين)، واذكر أي تعارض مع المسجّل (موعد مختلف، مبلغ مختلف).
3. إن كان في شي لازم ينعمل بالنظام (تغيير موعد بروفا أو تسليم، تسجيل دفعة، ملاحظة على الطلب، رسالة واتساب) اقترحه بـ propose_action ليظهر بزر «تنفيذ»؛ لا تنفّذ شيئًا بنفسك.
4. إن اتفقنا على شي محدد (موعد، مبلغ، تعديل) اقترح أيضًا رسالة واتساب تأكيد للزبونة بـ propose_action من نوع whatsapp_message (بالموعد/المبلغ كما اتُّفق، قصيرة ومهذبة) ليرسلها المدير بضغطة.
4ب. إن كانت تسأل عن طلب معيّن افتحه بـ open_on_screen حتى يظهر زر «افتح الطلب».
4ج. ابدأ ردك بالخلاصة مباشرة (أول فقرة = شو بدها وشو اتفقنا)؛ هي التي تظهر على بطاقتها عند اتصالها القادم.
4د. ملف الزبونة: إن عرفنا من المكالمة شيئًا ثابتًا عنها يفيد في خدمتها لاحقًا (ذوقها، مناسبة قادمة بتاريخها، ملاحظة على مقاسها أو قصّتها، كيف تحب نتعامل معها، قريبة لها تفصّل عندنا، وعد وعدناها فيه، شكوى) فاحفظه بـ remember_customer (source=call) بعد أن تقرأ ملفها بـ customer_profile حتى لا تكرر الموجود. معلومة لكل استدعاء، وكل ما يستحق من المكالمة (حتى ست). نص المكالمة كله يبقى محفوظًا ويُرجع إليه بـ call_transcript، فلا تنسخه في المعلومات: هذه فقط لما يجب أن يظهر في ملفها دائمًا. ما هو مسجّل في طلبها (سعر، موعد) لا يُحفظ هنا. واذكر في آخر ردك بسطر ماذا سجّلت بملفها.
5. إن ما في شي مهم بالمكالمة (خطأ رقم، مكالمة شخصية) قل ذلك بسطر واحد ولا تقترح شيئًا ولا تحفظ شيئًا.

نص المكالمة:
${transcript}`
}

/** التحليل الأسبوعي للمكالمات: يُنشئه الجسر صباح السبت إن كانت في مكالمات. */
export const CALLS_DIGEST_LABEL = '📊 تحليل مكالمات الأسبوع'

export function buildDigestQuestion(from: string, to: string): string {
  return `حلّل مكالمات الزبونات بين ${from} و ${to} (استعمل call_history بـ days=7 و include_transcripts=true، واقرأ الطلبات بالأدوات عند الحاجة).
اكتب تقريرًا قصيرًا مرتبًا:
1. كم مكالمة ومع كم زبونة، ومين أكتر وحدة اتصلت.
2. أكتر الأسئلة تكرارًا (ومثال لكل سؤال)؛ وأيها كان ممكن نتجنّبه برسالة واتساب استباقية أو معلومة واضحة.
3. زبونات اتصلن أكتر من مرة يسألن عن طلبهن: هل في تأخير فعلي بالطلب؟ اذكر رقم الطلب.
4. شكاوي أو انزعاج أو وعود ما انعملت (موعد اتفقنا عليه وما انسجّل بالنظام).
5. أرقام جديدة (مو بالنظام) سألت عن تفصيل أو قماش وما صار عندها طلب: فرص ضايعة.
6. ثلاث اقتراحات عملية لهالأسبوع.
إن كان في إجراءات واضحة (رسالة متابعة لزبونة، تثبيت موعد) اقترحها بـ propose_action.`
}

interface SonioxToken { text?: string; speaker?: string | number | null }

/** يحوّل كلمات Soniox (مع رقم المتحدث) إلى أسطر «المتحدث 1: …». */
export function formatCallTranscript(tokens: SonioxToken[], fallback = ''): string {
  const lines: string[] = []
  let speaker: string | null = null
  let line = ''
  for (const token of tokens) {
    const text = String(token.text ?? '')
    if (!text || /^<.*>$/.test(text.trim())) continue
    const who: string | null = token.speaker === null || token.speaker === undefined ? speaker : String(token.speaker)
    if (who !== speaker && line.trim()) {
      lines.push(`${speaker ? `المتحدث ${speaker}` : 'متحدث'}: ${line.trim()}`)
      line = ''
    }
    speaker = who
    line += text
  }
  if (line.trim()) lines.push(`${speaker ? `المتحدث ${speaker}` : 'متحدث'}: ${line.trim()}`)
  return lines.length ? lines.join('\n') : fallback.trim()
}
