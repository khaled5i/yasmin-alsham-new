// نظام الوكلاء «مساعد ياسمين الشام» — الأنواع والقواعد المشتركة (الخطة: docs/agents/PLAN.md).
//
// يُحمَّل من ثلاثة أماكن: الجسر (scripts/ai-bridge، بلا مسارات @/)، مسارات الـ API، واللوحة.
// لذلك لا يستورد شيئًا من المشروع ولا يُنشئ عميلًا.
//
// القاعدة الأساسية: الأرقام من استعلامات ثابتة (specialists/*.ts)، والوكيل يفسّر ويربط ويقترح فقط.
// كل ملاحظة تمر من validateFinding قبل أن تُحفظ: بلا دليل لا تُقبل.

export const SPECIALIST_KEYS = [
  'reception', 'first_proof', 'second_proof', 'final_dress', 'alterations', 'workers', 'finance', 'system', 'whatsapp', 'workflow',
] as const
/** الوكلاء المبنيون في الكود (لكل واحد استعلامات ثابتة في specialists/). */
export type SpecialistKey = typeof SPECIALIST_KEYS[number]
export const MANAGER_KEY = 'manager'
export type BuiltinKey = SpecialistKey | typeof MANAGER_KEY
/** أي وكيل: الثابتون + ما أضافه المالك من اللوحة (agents.custom). */
export type AgentKey = string
export const AGENT_KEY_PATTERN = /^[a-z][a-z0-9_]{1,40}$/

export const DEFAULT_SPECIALIST_MODEL = 'claude-opus-5-5'
export const DEFAULT_MANAGER_MODEL = 'claude-fable-5-2'
/** البديل حين يُرفض الموديل أو ينفد رصيده (Fable مثلًا). */
export const DEFAULT_FALLBACK_MODEL = 'claude-opus-5-5'

/** المحرك على كمبيوتر المساعد: Claude Code، أو Codex (اشتراك ChatGPT)، أو Gemini عبر Antigravity (اشتراك Google). */
export type Engine = 'claude' | 'codex' | 'gemini'
export const ENGINE_AR: Record<Engine, string> = { claude: 'Claude', codex: 'Codex (ChatGPT)', gemini: 'Gemini' }
export const MODEL_OPTIONS = [
  { id: 'claude-fable-5-2', label: 'Fable 5.2', engine: 'claude' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', engine: 'claude' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', engine: 'claude' },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', engine: 'codex' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', engine: 'gemini' },
] as const satisfies readonly { id: string; label: string; engine: Engine }[]
/** النماذج التي تقبلها اللوحة. */
export const ALLOWED_MODELS: readonly string[] = MODEL_OPTIONS.map(item => item.id)
export const engineOf = (model: string): Engine =>
  /^gemini/i.test(model) ? 'gemini' : /^(gpt|o\d|codex)/i.test(model) ? 'codex' : 'claude'
/** اسم الموديل للعرض. Gemini يرجع نسخة التفكير في اسمه (gemini-4-hydrogen-medium) فتظهر بين قوسين. */
export function modelLabel(model: string | null | undefined): string {
  if (!model) return '—'
  const exact = MODEL_OPTIONS.find(item => item.id === model)
  if (exact) return exact.label
  const base = MODEL_OPTIONS.find(item => model.startsWith(`${item.id}-`))
  const suffix = base ? model.slice(base.id.length + 1) : ''
  return base ? `${base.label}${suffix in EFFORT_AR ? ` (${EFFORT_AR[suffix as Effort]})` : ` ${suffix}`}` : model
}

/** مستوى التفكير. Claude: --effort · Codex: model_reasoning_effort (max = xhigh) · Gemini: نسخة الموديل (max = xhigh). */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = typeof EFFORTS[number]
export const EFFORT_AR: Record<Effort, string> = { low: 'منخفض', medium: 'متوسط', high: 'عالٍ', xhigh: 'عالٍ جدًا', max: 'أقصى' }

export const AGENT_NAMES: Record<BuiltinKey, string> = {
  reception: 'الاستقبال والطلبات الحديثة',
  first_proof: 'البروفا الأولى',
  second_proof: 'البروفا الثانية',
  final_dress: 'الفستان النهائي والتسليم',
  alterations: 'قسم التعديلات',
  workers: 'العمال',
  finance: 'المال والصندوق',
  system: 'صحة النظام والبيانات',
  whatsapp: 'واتساب الزبونات',
  workflow: 'سير العمل (تجربة)',
  manager: 'المدير',
}

export const isSpecialistKey = (value: unknown): value is SpecialistKey =>
  typeof value === 'string' && (SPECIALIST_KEYS as readonly string[]).includes(value)
/** صيغة المفتاح فقط؛ وجود الوكيل يُتحقق منه في جدول agents. */
export const isAgentKey = (value: unknown): value is AgentKey => typeof value === 'string' && AGENT_KEY_PATTERN.test(value)
/** اسم الوكيل: من جدول agents إن وُجد، وإلا من الأسماء الثابتة. */
export const agentNameOf = (key: string, names?: Record<string, string>): string =>
  names?.[key] ?? AGENT_NAMES[key as BuiltinKey] ?? key

/**
 * هل في النص ما يشبه سرًّا (مفتاح خدمة، JWT، رمز دخول، مفتاح خاص)؟ يُرفض أي مخرج وكيل فيه ذلك،
 * فلو قرأ وكيل ملفًا سريًا أو نصًا مدسوسًا في البيانات لا يخرج منه شيء إلى اللوحة.
 */
const SECRET_PATTERNS = [
  /eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/,
  /\b(sk|rk|pk)-[A-Za-z0-9_-]{20,}/,
  /\b(sb_secret_|sbp_|ghp_|gho_|github_pat_|xox[abp]-|AKIA|AIza)[A-Za-z0-9_-]{12,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b[A-Z0-9_]*(SERVICE_ROLE|SECRET|PASSWORD|API_KEY|PRIVATE_KEY|ACCESS_TOKEN)[A-Z0-9_]*\s*[=:]\s*["']?[^\s"']{8,}/,
]
export const containsSecret = (value: string): boolean => SECRET_PATTERNS.some(pattern => pattern.test(value))

// ---------------------------------------------------------------- تعريف الوكيل المتخصص

export interface AgentList {
  /** اسم القائمة في مادة الوكيل (a-z_) */
  name: string
  /** ما هذه القائمة وكيف تُقرأ — يراها الوكيل فوق الصفوف */
  title: string
  sql: string
}

export interface AgentSpec {
  key: AgentKey
  /** نسخة التعليمات: تُحفظ مع كل تشغيل لمعرفة أي نسخة أنتجت ماذا. */
  version: string
  /** صف واحد كل أعمدته أرقام: مؤشرات اليوم المراجَع. تُحفظ في agent_metrics_daily. أكثر من استعلام حين يطول النص (حد الدالة 8000 حرف). */
  metricsSql: (day: string) => string | string[]
  /** معنى كل مؤشر بالعربية (يظهر للوكيل وللوحة). */
  metricLabels: Record<string, string>
  lists: (day: string) => AgentList[]
  /** «من أنت وما حدودك» */
  identity: string
  /** «كيف يعمل قسمك» — المعرفة الخاصة بالقسم وحدود بياناته */
  knowledge: string
  /** «ما تبحث عنه» — قائمة الفحص والحدود الرقمية */
  checklist: string
  /** جداول وأعمدة القسم للاستعلام الحر (query_database) */
  schema: string
  /** يعمل في الدورة اليومية مرة كل كذا يوم (الافتراضي 1 = كل يوم). المال وصحة النظام كل يومين لتوفير الاستهلاك. */
  everyDays?: number
  /** لا يُلزم بقراءة الواتساب قبل ملاحظة عن طلب (المال وصحة النظام: ملاحظاتهم عن قيود لا عن زبونات). */
  noWhatsappCheck?: boolean
  /** حدود التشغيل اليومي حين يحتاج الوكيل أكثر من المعتاد (45 دورة، 15 دقيقة)، مثل وكيل يغطي عدة مراحل. */
  maxTurns?: number
  timeoutMs?: number
  /** تحت المقارنة: يعمل يوميًا وتُحفظ ملاحظاته، لكن لا تدخل مادة المدير ولا تقريره ولا قائمة من يُسأل (سير العمل مقابل الستة، من 2026-12-14). */
  trial?: boolean
}

// ---------------------------------------------------------------- الملاحظة

export const FINDING_TYPES = ['problem', 'risk', 'improvement', 'data_gap', 'positive'] as const
export type FindingType = typeof FINDING_TYPES[number]
export const FINDING_TYPE_AR: Record<FindingType, string> = {
  problem: 'مشكلة', risk: 'خطر قادم', improvement: 'اقتراح تحسين', data_gap: 'نقص بيانات', positive: 'شيء جيد',
}

export const SEVERITIES = ['urgent', 'important', 'normal'] as const
export type Severity = typeof SEVERITIES[number]
export const SEVERITY_AR: Record<Severity, string> = { urgent: 'عاجل', important: 'مهم', normal: 'عادي' }

export const CONFIDENCES = ['high', 'medium', 'low'] as const
export type Confidence = typeof CONFIDENCES[number]
export const CONFIDENCE_AR: Record<Confidence, string> = { high: 'عالية', medium: 'متوسطة', low: 'منخفضة' }

/** من أين جاء الخلل على الأرجح. process = طريقة العمل نفسها، لا شخص. */
export const RESPONSIBLES = ['reception', 'measurement', 'tailor', 'cutter', 'tester', 'manager', 'customer', 'process', 'system', 'unknown'] as const
export type Responsible = typeof RESPONSIBLES[number]
export const RESPONSIBLE_AR: Record<Responsible, string> = {
  reception: 'الاستقبال', measurement: 'أخذ المقاس', tailor: 'الخياط', cutter: 'القصّاص', tester: 'المختبِر',
  manager: 'الإدارة', customer: 'الزبونة', process: 'طريقة العمل', system: 'النظام', unknown: 'غير معروف',
}

export const FINDING_STATUSES = ['new', 'confirmed', 'rejected', 'merged', 'resolved'] as const
export type FindingStatus = typeof FINDING_STATUSES[number]
export const FINDING_STATUS_AR: Record<FindingStatus, string> = {
  new: 'جديدة', confirmed: 'مؤكدة', rejected: 'مرفوضة', merged: 'مدموجة', resolved: 'انحلّت',
}

export interface FindingEvidence {
  orders: string[]
  alterations: string[]
  metrics: Record<string, number | string>
}

export interface FindingInput {
  /** موضوع ثابت بالإنجليزية (a-z0-9-): نفس المشكلة غدًا = نفس الموضوع، فتُحدَّث ولا تتكرر. */
  topic: string
  type: FindingType
  severity: Severity
  title: string
  detail: string
  suggestion: string | null
  evidence: FindingEvidence
  responsible: Responsible | null
  responsible_name: string | null
  confidence: Confidence
}

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string }
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error })

const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+\n/g, '\n').trim().slice(0, max) : '')
const TOPIC = /^[a-z0-9][a-z0-9-]{2,59}$/
const NUMBER = /^[A-Za-z0-9-]{1,24}$/
export const MAX_EVIDENCE_ITEMS = 20

function numberList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const items = value.map(item => String(item ?? '').trim().replace(/^#/, '')).filter(item => NUMBER.test(item))
  return [...new Set(items)].slice(0, MAX_EVIDENCE_ITEMS)
}

function metricMap(value: unknown): Record<string, number | string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, number | string> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>).slice(0, 12)) {
    const name = key.trim().slice(0, 60)
    if (!name) continue
    if (typeof raw === 'number' && Number.isFinite(raw)) out[name] = raw
    else if (typeof raw === 'string' && raw.trim()) out[name] = raw.trim().slice(0, 80)
  }
  return out
}

/**
 * يتحقق من ملاحظة كتبها وكيل. القواعد (نفسها مكتوبة في تعليمات الوكيل):
 *  - المشكلة والخطر ونقص البيانات تحتاج دليلًا: رقم طلب/تعديل أو مؤشرًا بالرقم.
 *  - «عاجل» يحتاج أرقام طلبات أو تعديلات محددة وثقة غير منخفضة.
 *  - تسمية شخص تحتاج ثقة غير منخفضة.
 * وجود أرقام الطلبات في القاعدة يتحقق منه خادم الأدوات (agents-mcp.mjs) بعد هذا الفحص.
 */
export function validateFinding(raw: unknown): Checked<FindingInput> {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const topic = clean(input.topic, 60).toLowerCase()
  if (!TOPIC.test(topic)) return bad('topic: موضوع ثابت بالإنجليزية من 3 إلى 60 حرفًا (a-z، 0-9، -)، مثل late-first-proofs.')
  const type = input.type as FindingType
  if (!FINDING_TYPES.includes(type)) return bad(`type: واحدة من ${FINDING_TYPES.join(' | ')}.`)
  const severity = input.severity as Severity
  if (!SEVERITIES.includes(severity)) return bad(`severity: واحدة من ${SEVERITIES.join(' | ')}.`)
  const confidence = input.confidence as Confidence
  if (!CONFIDENCES.includes(confidence)) return bad(`confidence: واحدة من ${CONFIDENCES.join(' | ')}.`)
  const title = clean(input.title, 140)
  if (title.length < 8) return bad('title: عنوان واضح من سطر واحد.')
  const detail = clean(input.detail, 1500)
  if (detail.length < 20) return bad('detail: اشرح ماذا رأيت بالأرقام.')
  const suggestion = clean(input.suggestion, 600) || null

  const evidenceRaw = (input.evidence && typeof input.evidence === 'object' ? input.evidence : input) as Record<string, unknown>
  const evidence: FindingEvidence = {
    orders: numberList(evidenceRaw.orders),
    alterations: numberList(evidenceRaw.alterations),
    metrics: metricMap(evidenceRaw.metrics),
  }
  const hasRecords = evidence.orders.length + evidence.alterations.length > 0
  const hasEvidence = hasRecords || Object.keys(evidence.metrics).length > 0
  if (!hasEvidence && (type === 'problem' || type === 'risk' || type === 'data_gap')) {
    return bad('evidence: هذه الملاحظة بلا دليل. أضف أرقام الطلبات (orders) أو التعديلات (alterations) أو المؤشر بقيمته (metrics).')
  }
  if (severity === 'urgent' && !hasRecords) return bad('«عاجل» يحتاج أرقام طلبات أو تعديلات محددة في الدليل.')
  if (severity === 'urgent' && confidence === 'low') return bad('لا ترفع «عاجل» بثقة منخفضة: تحقّق أولًا أو اجعلها «مهم».')
  if (severity === 'urgent' && (type === 'improvement' || type === 'positive')) return bad('«عاجل» للمشكلة أو الخطر فقط.')

  const responsible = RESPONSIBLES.includes(input.responsible as Responsible) ? input.responsible as Responsible : null
  const responsibleName = clean(input.responsible_name, 60) || null
  if (responsibleName && confidence === 'low') return bad('لا تسمِّ شخصًا بثقة منخفضة: احذف الاسم أو تحقّق أكثر.')
  if (responsibleName && !hasRecords) return bad('تسمية شخص تحتاج أرقام طلبات أو تعديلات تثبت ذلك.')

  return { ok: true, value: { topic, type, severity, title, detail, suggestion, evidence, responsible, responsible_name: responsibleName, confidence } }
}

// ---------------------------------------------------------------- سجلات اللوحة

export interface AgentRow {
  key: AgentKey
  name: string
  role: 'specialist' | 'manager'
  model: string
  enabled: boolean
  shadow: boolean
  sort: number
  max_findings: number
  effort: Effort | null
  fallback_model: string | null
  /** أضافه المالك من اللوحة: مهمته وتعليماته من هنا، بلا استعلامات ثابتة. */
  custom: boolean
  mission: string | null
  instructions: string | null
}

export interface AgentSettings {
  enabled: boolean
  run_hour: number
  weekly_dow: number
  weekly_hour: number
  alerts_live: boolean
  max_alerts_per_day: number
  digest_push: boolean
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  enabled: false, run_hour: 5, weekly_dow: 6, weekly_hour: 20, alerts_live: false, max_alerts_per_day: 3, digest_push: false,
}

export interface FindingRecord extends FindingInput {
  id: string
  agent_key: SpecialistKey
  fingerprint: string
  status: FindingStatus
  manager_note: string | null
  owner_feedback: 'useful' | 'not_useful' | null
  owner_note: string | null
  first_seen: string
  last_seen: string
  occurrences: number
}

export type RunHealth = 'good' | 'watch' | 'bad'
export const HEALTH_AR: Record<RunHealth, string> = { good: 'جيد', watch: 'يحتاج متابعة', bad: 'سيئ' }

export const AGENTS_PATH = '/dashboard/agents/'
export const AGENTS_PERMISSION = 'assistant.agents'

// ---------------------------------------------------------------- التاريخ (الرياض)

export function riyadhToday(now: Date = new Date()): { date: string; hour: number; dow: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now)
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? ''
  const date = `${part('year')}-${part('month')}-${part('day')}`
  return { date, hour: Number(part('hour')), dow: new Date(`${date}T00:00:00Z`).getUTCDay() }
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

export const isDay = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
