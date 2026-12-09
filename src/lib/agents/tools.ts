// أدوات القراءة المشتركة لكل الوكلاء: ملف طلب واحد وتعديل واحد، بلا الأعمدة الثقيلة (صوت وصور).
// تُنادى من خادم الأدوات (scripts/ai-bridge/agents-mcp.mjs). قراءة فقط عبر الدالة assistant_readonly_query.

import type { SupabaseClient } from '@supabase/supabase-js'
import { ALTERATION_TEXT, FIRST_PROOF_DONE_AT, SECOND_PROOF_DONE_AT, SECOND_PROOF_PLANNED, STAGE_NOW, SUMMARY_TEXT, rday, runReadonly, staffName } from './facts'
import type { Checked } from './types'

const NUMBER = /^[A-Za-z0-9-]{1,24}$/
const lit = (value: string) => `'${value.replace(/'/g, "''")}'`
const stamp = (column: string) => `to_char(${column} at time zone 'Asia/Riyadh', 'YYYY-MM-DD HH24:MI')`
const cleanNumber = (value: unknown) => String(value ?? '').trim().replace(/^#/, '')

/** ملف طلب: كل ما يلزم للحكم عليه (مواعيد، مراحل، أشخاص، اختبارات، تعديلات، مال) في نتيجة واحدة. */
export async function orderFile(client: SupabaseClient, input: { order_number?: unknown }): Promise<Checked<Record<string, unknown>>> {
  const number = cleanNumber(input.order_number)
  if (!NUMBER.test(number)) return { ok: false, error: 'order_number: رقم الطلب كما يظهر في القوائم (مثل 2017).' }
  const [order] = await runReadonly(client, `
    select o.id, o.order_number, o.client_name client, o.status, (o.deleted_at is not null) deleted, ${stamp('o.deleted_at')} deleted_at, o.deleted_by_name deleted_by,
      case when o.status in ('pending','in_progress') and o.deleted_at is null then ${STAGE_NOW} end stage_now,
      ${stamp('o.created_at')} created_at, ${staffName('o.taken_by')} taken_by, ${staffName('o.measurement_taken_by')} measurement_taken_by, o.measurement_source,
      coalesce(o.is_pre_booking, false) is_pre_booking, coalesce(o.is_urgent, false) is_urgent, coalesce(o.is_printed, false) is_printed,
      o.fabric, nullif(left(btrim(o.notes), 500), '') notes, nullif(left(btrim(o.admin_notes), 500), '') admin_notes,
      left(${SUMMARY_TEXT}, 1800) design_summary, coalesce(cardinality(o.images), 0) images,
      coalesce(pg_column_size(o.measurements), 0) > 60 has_measurements,
      o.proof_delivery_date first_proof_planned, ${stamp(FIRST_PROOF_DONE_AT)} first_proof_done_at, o.first_proof_review_status, ${stamp('o.first_proof_reviewed_at')} first_proof_tested_at, ${stamp('o.first_proof_customer_notified_at')} first_proof_customer_notified_at,
      ${stamp('o.cut_at')} cut_at, coalesce(cu.full_name, nullif(btrim(o.cutter_name), '')) cutter, tu.full_name tailor,
      coalesce(o.has_second_proof, false) has_second_proof, ${SECOND_PROOF_PLANNED} second_proof_planned, ${stamp('o.second_proof_completed_at')} second_proof_marked_ready_at, ${stamp(SECOND_PROOF_DONE_AT)} second_proof_done_at,
      o.second_proof_review_status, ${stamp('o.second_proof_reviewed_at')} second_proof_tested_at, ${stamp('o.second_proof_customer_notified_at')} second_proof_customer_notified_at,
      coalesce(o.has_shak_work, false) has_shak_work, coalesce(o.shak_completed, false) shak_completed,
      o.due_date workshop_date, o.customer_due_date customer_date, (now() at time zone 'Asia/Riyadh')::date today,
      ${stamp('o.worker_completed_at')} tailor_finished_at, ${stamp('o.admin_completed_at')} completed_at, o.final_review_status, ${stamp('o.final_reviewed_at')} final_tested_at,
      ${stamp("coalesce(o.ready_whatsapp_sent_at, o.completion_notified_at)")} ready_message_sent_at, o.delivery_date,
      o.price, o.paid_amount paid, o.remaining_amount remaining, o.payment_status, coalesce(o.delivered_with_outstanding_balance, false) outstanding_flag,
      case when jsonb_typeof(o.price_adjustments) = 'array' then o.price_adjustments end price_changes
    from orders o left join workers tw on tw.id = o.worker_id left join users tu on tu.id = tw.user_id
      left join workers cw on cw.id = o.cutter_id left join users cu on cu.id = cw.user_id
    where o.order_number = ${lit(number)} limit 1`, 1)
  if (!order) return { ok: false, error: `لا يوجد طلب برقم ${number}.` }
  const id = lit(String(order.id))
  const [tests, alterations, payments] = await Promise.all([
    runReadonly(client, `
      select q.stage, q.attempt_number attempt, q.status, ${stamp('q.created_at')} at_time, u.full_name tester, q.design_matches, nullif(left(btrim(q.discrepancy_text), 400), '') note,
        (select string_agg(coalesce(c->>'label_ar', c->>'key'), '، ') from jsonb_array_elements(case when jsonb_typeof(q.measurement_checks) = 'array' then q.measurement_checks else '[]'::jsonb end) c where c->>'matched' = 'false') mismatched_measurements,
        (select round(s.active_ms / 1000.0) from quality_test_sessions s where s.attempt_id = q.id limit 1) seconds
      from order_quality_review_attempts q left join users u on u.id = q.reviewed_by where q.order_id = ${id} order by q.created_at`, 30),
    runReadonly(client, `
      select a.alteration_number, a.alteration_type stage, a.error_type, ${stamp('a.created_at')} at_time, ${staffName('a.taken_by')} recorded_by, ${ALTERATION_TEXT('a')} text,
        nullif(left(btrim(a.error_notes), 300), '') error_notes, a.alteration_due_date due, ${stamp('a.worker_done_at')} worker_done_at
      from alterations a where a.original_order_id = ${id} order by a.created_at`, 30),
    runReadonly(client, `select p.method, p.amount, ${stamp('p.occurred_at')} at_time from order_additional_payments p where p.order_id = ${id} order by p.occurred_at`, 30).catch(() => []),
  ])
  const { id: _id, ...rest } = order
  return { ok: true, value: { ...rest, tests, alterations, additional_payments: payments } }
}

/** تعديل واحد بنصه الكامل، مع طلبه ومن خاطه وقصّه ونتيجة آخر اختبار قبله. */
export async function alterationDetails(client: SupabaseClient, input: { alteration_number?: unknown }): Promise<Checked<Record<string, unknown>>> {
  const number = cleanNumber(input.alteration_number)
  if (!NUMBER.test(number)) return { ok: false, error: 'alteration_number: رقم التعديل كما يظهر في القوائم (مثل ALT-2026-0476).' }
  const [row] = await runReadonly(client, `
    select a.alteration_number, a.alteration_type stage, a.error_type, nullif(left(btrim(a.error_notes), 600), '') error_notes, ${stamp('a.created_at')} at_time, ${staffName('a.taken_by')} recorded_by,
      a.client_name client, ${ALTERATION_TEXT('a').replace('600)', '3000)')} text, a.alteration_due_date due, a.price, ${stamp('a.worker_done_at')} worker_done_at,
      o.order_number, (o.deleted_at is not null) order_deleted, o.status order_status, ${rday('o.created_at')} order_created, o.due_date workshop_date, o.customer_due_date customer_date, o.delivery_date,
      tu.full_name tailor, coalesce(cu.full_name, nullif(btrim(o.cutter_name), '')) cutter, ${staffName('o.measurement_taken_by')} measurement_taken_by, o.measurement_source,
      o.first_proof_review_status, o.second_proof_review_status, o.final_review_status,
      (select count(*) from alterations x where x.original_order_id = a.original_order_id) alterations_on_order
    from alterations a left join orders o on o.id = a.original_order_id
      left join workers tw on tw.id = o.worker_id left join users tu on tu.id = tw.user_id
      left join workers cw on cw.id = o.cutter_id left join users cu on cu.id = cw.user_id
    where a.alteration_number = ${lit(number)} limit 1`, 1)
  if (!row) return { ok: false, error: `لا يوجد تعديل برقم ${number}.` }
  return { ok: true, value: row }
}

/** أيّ الأرقام موجود فعلًا في القاعدة (للتحقق من دليل الملاحظة). */
export async function existingNumbers(client: SupabaseClient, orders: string[], alterations: string[]): Promise<{ orders: Set<string>; alterations: Set<string> }> {
  const list = (values: string[]) => values.filter(value => NUMBER.test(value)).map(lit).join(', ')
  const [orderRows, alterationRows] = await Promise.all([
    orders.length ? runReadonly(client, `select o.order_number n from orders o where o.order_number in (${list(orders)})`, 100) : [],
    alterations.length ? runReadonly(client, `select a.alteration_number n from alterations a where a.alteration_number in (${list(alterations)})`, 100) : [],
  ])
  return { orders: new Set(orderRows.map(row => String(row.n))), alterations: new Set(alterationRows.map(row => String(row.n))) }
}
