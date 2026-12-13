// جمع أرقام الوكيل: استعلامات ثابتة (specialists/*.ts) تُنفَّذ عبر الدالة public.assistant_readonly_query
// (قراءة فقط، استعلام واحد، مهلة 10 ثوانٍ، تحجب أعمدة الرموز). الوكيل لا يحسب رقمًا بنفسه؛ يقرأ ما هنا.
//
// قيود الدالة التي تُراعى في كتابة الاستعلامات:
//   - استعلام واحد بلا «;» وأقصر من 8000 حرف، ويُرجع حتى 500 صف.
//   - لا يُسمح بأسماء المخططات (auth, net, cron, storage…) متبوعة بنقطة: لا تُستعمل كأسماء مستعارة للجداول.
//   - لا تُذكر كلمات: token, hash, secret, password, endpoint, api_key.
// أعمدة ثقيلة في orders (فيها صوت وصور base64): measurements, design_comments, design_summary_notes,
//   image_annotations, image_drawings, final_design_comments — لا تُقرأ في القوائم الواسعة؛
//   pg_column_size(عمود) يكفي لمعرفة «موجود أم لا» بلا فك الضغط.

import type { SupabaseClient } from '@supabase/supabase-js'
import { isDay, type AgentSpec } from './types'

/** اليوم المراجَع كتاريخ SQL، مع إزاحة بالأيام. (day يُتحقق منه في collectAgentFacts قبل أي استعلام.) */
export const D = (day: string, shift = 0) =>
  shift === 0 ? `'${day}'::date` : `('${day}'::date ${shift < 0 ? '-' : '+'} ${Math.abs(shift)})`
/** بداية يوم الرياض كلحظة مطلقة (لمقارنة أعمدة timestamptz بالفهرس). */
export const dayStart = (day: string, shift = 0) => `((${D(day, shift)})::timestamp at time zone 'Asia/Riyadh')`
/** توحيد كتابة أسماء الموظفين في الحقول الحرة (عبدالرحمن = عبد الرحمن، هبه = هبة). */
export const staffName = (column: string) => `nullif(replace(replace(btrim(${column}), 'عبدالرحمن', 'عبد الرحمن'), 'هبه', 'هبة'), '')`
/** نص ملخص التصميم لطلب مسمّى o (يفك العمود الثقيل: للقوائم القصيرة فقط). */
export const SUMMARY_TEXT = `(select string_agg(nullif(btrim(e->>'transcription'), ''), ' | ') from jsonb_array_elements(case when jsonb_typeof(o.design_summary_notes) = 'array' then o.design_summary_notes else '[]'::jsonb end) e)`

/** يوم الرياض لعمود timestamptz. */
export const rday = (column: string) => `(${column} at time zone 'Asia/Riyadh')::date`
/** اليوم الحالي بتوقيت الرياض. */
export const TODAY = `(now() at time zone 'Asia/Riyadh')::date`
/** طلب مفتوح: جديد أو قيد الخياطة، وغير محذوف. */
export const OPEN = `o.status in ('pending','in_progress') and o.deleted_at is null`
/** اسم الخياط والقصّاص لطلب مسمّى o. */
export const WORKER_JOINS = `left join workers tw on tw.id = o.worker_id left join users tu on tu.id = tw.user_id`
/** الطلب له ملخص تصميم (بلا فك ضغط العمود الثقيل). */
export const HAS_SUMMARY = `coalesce(pg_column_size(o.design_summary_notes), 0) > 40`
/** موعد البروفا الثانية المخطط: المحفوظ، وإلا اليوم السابق لموعد الورشة (نفس قاعدة النظام). */
export const SECOND_PROOF_PLANNED = `coalesce(o.second_proof_date, o.due_date - 1)`
/** وقت انتهاء البروفا الأولى فعليًا: أبكر وقت من اختبارها أو رسالتها للزبونة (src/lib/order-progress.ts). */
export const FIRST_PROOF_DONE_AT = `least(o.first_proof_reviewed_at, o.first_proof_customer_notified_at)`
export const SECOND_PROOF_DONE_AT = `least(o.second_proof_completed_at, o.second_proof_reviewed_at, o.second_proof_customer_notified_at)`
/** نص التعديل: المكتوب + ما فُرّغ من الصوت (بلا ملف الصوت نفسه). */
export const ALTERATION_TEXT = (alias: string) =>
  `left(concat_ws(' | ', nullif(btrim(${alias}.notes), ''), (select string_agg(nullif(btrim(e->>'transcription'), ''), ' | ') from jsonb_array_elements(case when jsonb_typeof(${alias}.voice_transcriptions) = 'array' then ${alias}.voice_transcriptions else '[]'::jsonb end) e)), 600)`

const QUERY_ROWS = 500

export async function runReadonly(client: SupabaseClient, sql: string, maxRows = QUERY_ROWS): Promise<Record<string, unknown>[]> {
  const { data, error } = await client.rpc('assistant_readonly_query', { p_sql: sql, p_max_rows: maxRows })
  if (error) throw new Error(error.message)
  return Array.isArray(data) ? data as Record<string, unknown>[] : []
}

export interface AgentFacts {
  day: string
  metrics: Record<string, number>
  metricLabels: Record<string, string>
  lists: { name: string; title: string; rows: Record<string, unknown>[]; truncated: boolean; error?: string }[]
}

/** أقصى صفوف تُعرض للوكيل من كل قائمة (العدد الكلي في المؤشرات). */
export const LIST_ROWS = 60
const FACT_CONCURRENCY = 4

/** يشغّل الدوال بحد أقصى `max` في نفس الوقت. */
function limiter(max: number) {
  let active = 0
  const queue: (() => void)[] = []
  const next = () => { active--; queue.shift()?.() }
  return <T>(task: () => Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    const start = () => { active++; task().then(resolve, reject).finally(next) }
    if (active < max) start()
    else queue.push(start)
  })
}

/**
 * يجمع أرقام يوم `day` (بتوقيت الرياض) لوكيل واحد. فشل المؤشرات يرمي (لا تقرير بلا أرقام)؛
 * فشل قائمة واحدة يُسجَّل فيها ولا يوقف الباقي، ويراه الوكيل كنقص بيانات.
 */
export async function collectAgentFacts(client: SupabaseClient, spec: AgentSpec, day: string): Promise<AgentFacts> {
  if (!isDay(day)) throw new Error(`agents: bad day ${day}`)
  const lists = spec.lists(day)
  const metricQueries = [spec.metricsSql(day)].flat()
  // حد للاستعلامات المتزامنة: وكيل بقوائم كثيرة (سير العمل: 37 استعلامًا) كان يتجاوز مهلة القاعدة.
  const limit = limiter(FACT_CONCURRENCY)
  const [metricRows, ...listResults] = await Promise.all([
    Promise.all(metricQueries.map(sql => limit(() => runReadonly(client, sql, 1)))).then(parts => [Object.assign({}, ...parts.map(rows => rows[0] ?? {}))]),
    ...lists.map(list => limit(() => runReadonly(client, list.sql, LIST_ROWS + 1)).then(rows => ({ rows }), error => ({ error: String(error?.message || error).slice(0, 300) }))),
  ])
  const metrics: Record<string, number> = {}
  for (const [key, value] of Object.entries(metricRows[0] ?? {})) {
    const number = Number(value)
    if (value !== null && Number.isFinite(number)) metrics[key] = Math.round(number * 100) / 100
  }
  return {
    day,
    metrics,
    metricLabels: spec.metricLabels,
    lists: lists.map((list, index) => {
      const result = listResults[index] as { rows?: Record<string, unknown>[]; error?: string }
      const rows = result.rows ?? []
      return {
        name: list.name,
        title: list.title,
        rows: rows.slice(0, LIST_ROWS),
        truncated: rows.length > LIST_ROWS,
        ...(result.error ? { error: result.error } : {}),
      }
    }),
  }
}

/** أين يقف الطلب المفتوح الآن (نفس ترتيب شريط المراحل في src/lib/order-progress.ts). */
export const STAGE_NOW = `case
  when o.worker_completed_at is not null then 'أنهاه الخياط'
  when ${SECOND_PROOF_DONE_AT} is not null then 'بعد البروفا الثانية'
  when o.cut_at is not null and o.worker_id is not null then 'عند الخياط'
  when o.cut_at is not null then 'مقصوص بلا خياط'
  when ${FIRST_PROOF_DONE_AT} is not null then 'بعد البروفا الأولى ولم يُقص'
  else 'قبل البروفا الأولى' end`
/** يوم جاهزية الطلب المكتمل (نفس تعريف التقرير اليومي: readySinceDay). */
export const READY_DAY = `(coalesce(o.worker_completed_at, o.admin_completed_at, o.updated_at) at time zone 'Asia/Riyadh')::date`
