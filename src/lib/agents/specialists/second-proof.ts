// وكيل البروفا الثانية — من القص والخياطة إلى أن تجرّب الزبونة الفستان شبه الجاهز: موعدها، اختبار أرمان، وتعديلاتها.
import { ALTERATION_TEXT, D, dayStart, OPEN, rday, SECOND_PROOF_DONE_AT, SECOND_PROOF_PLANNED, staffName, TODAY, WORKER_JOINS } from '../facts'
import type { AgentSpec } from '../types'
import { HAS_DISCREPANCY, MISMATCHED } from './first-proof'

const STAGE = `'second_proof'`
/** طلب مفتوح له بروفا ثانية لم تُسجَّل منتهية بأي طريقة. */
const PENDING = `${OPEN} and o.has_second_proof and not coalesce(o.is_pre_booking, false) and not coalesce(o.second_proof_completed, false) and ${SECOND_PROOF_DONE_AT} is null`
const CUTTER = `coalesce(nullif(btrim(o.cutter_name), ''), (select cu.full_name from workers cw join users cu on cu.id = cw.user_id where cw.id = o.cutter_id))`

export const secondProofSpec: AgentSpec = {
  key: 'second_proof',
  version: '2026-12-13.1',
  metricsSql: day => `
    select
      (select count(*) from orders o where o.deleted_at is null and o.has_second_proof and ${SECOND_PROOF_PLANNED} = ${D(day)}) planned,
      (select count(*) from orders o where o.deleted_at is null and o.second_proof_completed_at >= ${dayStart(day)} and o.second_proof_completed_at < ${dayStart(day, 1)}) marked_ready,
      (select count(*) from order_quality_review_attempts q where q.stage = ${STAGE} and q.created_at >= ${dayStart(day)} and q.created_at < ${dayStart(day, 1)}) tests,
      (select count(*) from order_quality_review_attempts q where q.stage = ${STAGE} and q.created_at >= ${dayStart(day)} and q.created_at < ${dayStart(day, 1)} and ${HAS_DISCREPANCY}) tests_with_discrepancy,
      (select count(*) from orders o where o.deleted_at is null and o.second_proof_customer_notified_at >= ${dayStart(day)} and o.second_proof_customer_notified_at < ${dayStart(day, 1)}) customers_notified,
      (select count(*) from orders o where o.deleted_at is null and o.second_proof_customer_notified_at >= ${dayStart(day)} and o.second_proof_customer_notified_at < ${dayStart(day, 1)}
        and (o.second_proof_reviewed_at is null or o.second_proof_reviewed_at > o.second_proof_customer_notified_at)) notified_before_test,
      (select count(*) from orders o where ${PENDING} and ${SECOND_PROOF_PLANNED} < ${TODAY}) overdue_open,
      (select count(*) from orders o where ${PENDING} and ${SECOND_PROOF_PLANNED} < ${TODAY} and o.customer_due_date <= ${TODAY} + 2) overdue_near_customer_date,
      (select count(*) from orders o where ${PENDING} and ${SECOND_PROOF_PLANNED} between ${TODAY} and ${TODAY} + 2) due_next_2d,
      (select count(*) from orders o where ${PENDING} and ${SECOND_PROOF_PLANNED} between ${TODAY} and ${TODAY} + 2 and (o.cut_at is null or o.worker_id is null)) due_next_2d_not_started,
      (select count(*) from orders o where ${OPEN} and o.has_second_proof and o.second_proof_completed_at < now() - interval '24 hours' and o.second_proof_reviewed_at is null and o.second_proof_customer_notified_at is null) ready_untested_over_24h,
      (select count(*) from orders o where o.deleted_at is null and o.second_proof_marked_late and o.second_proof_completed_at >= ${dayStart(day, -6)} and o.second_proof_completed_at < ${dayStart(day, 1)}) marked_late_7d,
      (select count(*) from orders o where o.deleted_at is null and o.second_proof_completed_at >= ${dayStart(day, -6)} and o.second_proof_completed_at < ${dayStart(day, 1)}) marked_ready_7d,
      (select count(*) from alterations a where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day)} and a.created_at < ${dayStart(day, 1)}) alterations,
      (select count(*) from alterations a where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day, -6)} and a.created_at < ${dayStart(day, 1)}) alterations_7d,
      (select count(*) from alterations a where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)}) alterations_30d,
      (select count(*) from alterations a where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)} and a.error_type in ('tailor_error', 'cutter_error')) workshop_error_alterations_30d,
      (select count(*) from (select a.original_order_id from alterations a where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day, -29)} and a.original_order_id is not null group by 1 having count(*) >= 2) r) orders_with_repeat_alterations_30d`,
  metricLabels: {
    planned: 'بروفات ثانية موعدها أمس',
    marked_ready: 'بروفات ثانية ضغط الخياط «جاهزة» أمس',
    tests: 'اختبارات بروفا ثانية أُجريت أمس',
    tests_with_discrepancy: 'اختبارات أمس التي سجّلت فرقًا',
    customers_notified: 'زبونات أُرسلت لهن رسالة البروفا الثانية أمس',
    notified_before_test: 'رسائل أمس التي أُرسلت قبل الاختبار أو بلا اختبار',
    overdue_open: 'بروفات ثانية فات موعدها ولم تجهز (الآن)',
    overdue_near_customer_date: 'منها موعد زبونتها خلال يومين أو فات',
    due_next_2d: 'بروفات ثانية موعدها اليوم أو خلال يومين ولم تجهز',
    due_next_2d_not_started: 'منها لم تُقص بعد أو بلا خياط',
    ready_untested_over_24h: 'بروفات قال الخياط إنها جاهزة قبل أكثر من 24 ساعة ولم تُختبر ولم تُبلَّغ الزبونة',
    marked_late_7d: 'بروفات جهزت في آخر 7 أيام وعلّمها النظام متأخرة',
    marked_ready_7d: 'بروفات جهزت في آخر 7 أيام',
    alterations: 'تعديلات بروفا ثانية سُجّلت أمس',
    alterations_7d: 'تعديلات بروفا ثانية في آخر 7 أيام',
    alterations_30d: 'تعديلات بروفا ثانية في آخر 30 يومًا',
    workshop_error_alterations_30d: 'منها بسبب خطأ خياط أو قصّاص',
    orders_with_repeat_alterations_30d: 'طلبات عليها تعديلان أو أكثر للبروفا الثانية في آخر 30 يومًا',
  },
  lists: day => [
    {
      name: 'overdue',
      title: 'بروفات ثانية فات موعدها ولم تجهز. days_late = التأخر عن موعد البروفا، days_to_customer = الباقي لموعد الزبونة (سالب = فات). cut = هل قُصّ القماش.',
      sql: `select o.order_number, o.client_name client, ${SECOND_PROOF_PLANNED} planned, ${TODAY} - ${SECOND_PROOF_PLANNED} days_late, o.due_date workshop_date,
          o.customer_due_date - ${TODAY} days_to_customer, tu.full_name tailor, ${CUTTER} cutter, o.cut_at is not null cut, ${rday('o.cut_at')} cut_day,
          ${rday('least(o.first_proof_reviewed_at, o.first_proof_customer_notified_at)')} first_proof_done, o.is_urgent,
          (select count(*) from alterations a where a.original_order_id = o.id and a.alteration_type = 'first_proof') first_proof_alterations
        from orders o ${WORKER_JOINS} where ${PENDING} and ${SECOND_PROOF_PLANNED} < ${TODAY} order by o.customer_due_date nulls last, 3 limit 60`,
    },
    {
      name: 'upcoming',
      title: 'بروفات ثانية موعدها اليوم أو خلال يومين ولم تجهز. بلا قص أو بلا خياط = لن تلحق.',
      sql: `select o.order_number, o.client_name client, ${SECOND_PROOF_PLANNED} planned, ${SECOND_PROOF_PLANNED} - ${TODAY} in_days, tu.full_name tailor, ${CUTTER} cutter,
          o.cut_at is not null cut, o.customer_due_date customer_date, o.is_urgent
        from orders o ${WORKER_JOINS} where ${PENDING} and ${SECOND_PROOF_PLANNED} between ${TODAY} and ${TODAY} + 2 order by 3`,
    },
    {
      name: 'ready_untested',
      title: 'بروفات ضغط الخياط أنها جاهزة ولم تُختبر بعد ولم تُبلَّغ الزبونة. hours_waiting = كم ساعة تنتظر.',
      sql: `select o.order_number, o.client_name client, tu.full_name tailor, round(extract(epoch from now() - o.second_proof_completed_at) / 3600) hours_waiting,
          o.customer_due_date - ${TODAY} days_to_customer, o.second_proof_marked_late marked_late
        from orders o ${WORKER_JOINS} where ${OPEN} and o.has_second_proof and o.second_proof_completed_at is not null and o.second_proof_reviewed_at is null and o.second_proof_customer_notified_at is null
        order by o.second_proof_completed_at limit 40`,
    },
    {
      name: 'tests_yesterday',
      title: 'اختبارات البروفا الثانية أمس. mismatched = القياسات غير المطابقة؛ note = ما كتبه المختبِر؛ previous_applied = هل نُفّذت تعديلات البروفا الأولى.',
      sql: `select o.order_number, to_char(q.created_at at time zone 'Asia/Riyadh', 'HH24:MI') at_time, u.full_name tester, q.status, q.attempt_number attempt, q.design_matches,
          q.previous_alterations_applied previous_applied, ${MISMATCHED} mismatched, nullif(left(btrim(q.discrepancy_text), 300), '') note, tu.full_name tailor,
          (select round(s.active_ms / 1000.0) from quality_test_sessions s where s.attempt_id = q.id limit 1) seconds
        from order_quality_review_attempts q join orders o on o.id = q.order_id ${WORKER_JOINS} left join users u on u.id = q.reviewed_by
        where q.stage = ${STAGE} and q.created_at >= ${dayStart(day)} and q.created_at < ${dayStart(day, 1)} order by q.created_at`,
    },
    {
      name: 'alterations_yesterday',
      title: 'تعديلات البروفا الثانية المسجّلة أمس مع خياط الطلب وقصّاصه. text = نص التعديل؛ test = نتيجة اختبار البروفا الثانية ومتى؛ on_order = كم تعديل بروفا ثانية على نفس الطلب.',
      sql: `select a.alteration_number, o.order_number, to_char(a.created_at at time zone 'Asia/Riyadh', 'HH24:MI') at_time, a.error_type, ${staffName('a.taken_by')} recorded_by,
          tu.full_name tailor, ${CUTTER} cutter, ${ALTERATION_TEXT('a')} text, nullif(left(btrim(a.error_notes), 200), '') error_notes,
          o.second_proof_review_status test, ${rday('o.second_proof_reviewed_at')} test_day, o.customer_due_date - ${TODAY} days_to_customer,
          (select count(*) from alterations x where x.original_order_id = a.original_order_id and x.alteration_type = ${STAGE}) on_order
        from alterations a left join orders o on o.id = a.original_order_id ${WORKER_JOINS}
        where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day)} and a.created_at < ${dayStart(day, 1)} order by a.created_at`,
    },
    {
      name: 'repeat_alterations_30d',
      title: 'طلبات عليها تعديلان أو أكثر للبروفا الثانية في آخر 30 يومًا: كل رجعة تأخير جديد على الزبونة.',
      sql: `select o.order_number, o.client_name client, tu.full_name tailor, count(*) alterations, string_agg(coalesce(a.error_type, '?'), '، ' order by a.created_at) error_types,
          min(${rday('a.created_at')}) first_day, max(${rday('a.created_at')}) last_day, o.status, o.customer_due_date customer_date
        from alterations a join orders o on o.id = a.original_order_id ${WORKER_JOINS}
        where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)}
        group by o.id, o.order_number, o.client_name, tu.full_name, o.status, o.customer_due_date having count(*) >= 2 order by 4 desc limit 30`,
    },
    {
      name: 'error_types_30d',
      title: 'أسباب تعديلات البروفا الثانية في آخر 30 يومًا مقابل الـ 30 التي قبلها. السبب مسجَّل بدقة من ديسمبر 2026 فقط.',
      sql: `select coalesce(a.error_type, '(بلا سبب)') error_type,
          count(*) filter (where a.created_at >= ${dayStart(day, -29)}) last_30d, count(*) filter (where a.created_at < ${dayStart(day, -29)}) previous_30d
        from alterations a where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day, -59)} and a.created_at < ${dayStart(day, 1)} group by 1 order by 2 desc`,
    },
    {
      name: 'first_proof_fixes_missed_30d',
      title: 'اختبارات بروفا ثانية في آخر 30 يومًا قال فيها المختبِر إن تعديلات البروفا الأولى لم تُنفَّذ (previous_applied = false).',
      sql: `select o.order_number, ${rday('q.created_at')} as day, u.full_name tester, tu.full_name tailor, nullif(left(btrim(q.discrepancy_text), 300), '') note
        from order_quality_review_attempts q join orders o on o.id = q.order_id ${WORKER_JOINS} left join users u on u.id = q.reviewed_by
        where q.stage = ${STAGE} and q.previous_alterations_applied is false and q.created_at >= ${dayStart(day, -29)} and q.created_at < ${dayStart(day, 1)} order by q.created_at desc limit 30`,
    },
  ],
  identity: `أنت وكيل «البروفا الثانية». مسؤوليتك المرحلة التي يكون فيها الفستان مقصوصًا ومخيّطًا وتجرّبه الزبونة قبل الإنهاء: هل جهزت البروفا في موعدها؟ هل اختبرها أرمان قبل أن تأتي الزبونة؟ هل نُفّذت تعديلات البروفا الأولى؟ وماذا تقول تعديلاتها عن القص والخياطة؟
حدودك: البروفا الأولى لوكيلها، والفستان النهائي والتسليم لوكيلهما، وتقييم العامل كشخص لوكيل العمال. أنت ترفع ما يخص المرحلة، وتذكر اسم الخياط أو القصّاص فقط حين يثبته الدليل.`,
  knowledge: `- ليست كل الطلبات لها بروفا ثانية (has_second_proof). موعدها المحفوظ، وإن لم يُحفظ فهو اليوم السابق لموعد الورشة.
- التسلسل: تنتهي البروفا الأولى وتعديلاتها ← يُقص القماش (أرمان أو قصّاص ثانٍ، cut_at) ← يخيط الخياط (worker_id) ← يضغط الخياط «البروفا الثانية جاهزة» (second_proof_completed_at) ← يختبرها أرمان على التابلت (ويجيب: هل نُفّذت تعديلات البروفا الأولى؟) ← تُبلَّغ الزبونة وتجرّب ← تسجّل موظفة المشغل التعديلات وسببها.
- بروفا ثانية متأخرة ولم يُقص قماشها بعد = الطلب عالق قبل الخياطة، لا عند الخياط. بروفا مقصوصة وبلا خياط = لم توزَّع. لا تنسب التأخير للخياط قبل أن ترى أين توقّف الطلب.
- علامة «متأخرة» (second_proof_marked_late) يضعها النظام حين يضغط الخياط «جاهزة» بعد الموعد.
- نتيجة الاختبار تكاد تكون «ناجح» دائمًا؛ لا تعتبرها دليل جودة. انظر ما خرج بعدها من تعديلات وأسبابها.
- كثير من الخياطين لا يضغطون «جاهزة»؛ لذلك النظام يعتبر البروفا منتهية أيضًا بالاختبار أو برسالة الزبونة.
- تعديل بعد البروفا الثانية أغلى من تعديل بعد الأولى: الفستان مخيّط والموعد قريب. تعديلان على نفس الطلب في هذه المرحلة حالة تستحق نظرًا خاصًا.
- مدة الاختبار وهوية المختبِر مسجّلتان بدقة من 2026-12-08/09 فقط.`,
  checklist: `1. تعديلات البروفا الأولى التي لم تُنفَّذ (first_proof_fixes_missed_30d، اختبارات أمس): أهم بند. خطأ صريح في الشغل: أي نقطة لم تُنفَّذ، على أي طلب، وعند أي خياط (إن كان مسجّلًا). هل يتكرر عند نفس الخياط أو في نفس النقطة؟ اقرأ تعديل البروفا الأولى ووقته مقارنة بوقت القص قبل أن تنسبه.
2. تعديلات البروفا الثانية وأسبابها (alterations_yesterday، repeat_alterations_30d، error_types_30d): صنّف ما يتكرر، ومن أين جاء على الأرجح. طلب يرجع مرتين على نفس النقطة دليل على خطأ لم يُعالج من جذره. ارتفاع خطأ القص أو الخياطة مقارنة بالشهر السابق نمط.
3. جدية الاختبار: اختبار لا يجيب «هل نُفّذت تعديلات البروفا الأولى؟»، أو نجح ثم ظهر الخطأ عند الزبونة. هذا ما يجعل الخطأ يصل للزبونة.
4. الرسالة قبل الاختبار (notified_before_test) إن تكررت.
5. المتأخر والقادم والجاهز غير المختبَر (overdue، upcoming، ready_untested): ليست أولوية المالك. لا ترفع تأخيرًا بحد ذاته؛ إن كان أثرًا لخطأ في سير العمل فارفع الخطأ وسببه واذكر التأخير دليلًا.`,
  schema: `orders: order_number, client_name, status, has_second_proof, second_proof_date, due_date, customer_due_date, second_proof_completed, second_proof_completed_at, second_proof_marked_late, second_proof_review_status, second_proof_reviewed_at, second_proof_customer_notified_at, cut_at, cutter_id, cutter_name, worker_id → workers.id, first_proof_reviewed_at, is_pre_booking, deleted_at.
workers: id, user_id → users.id, worker_type. users: id, full_name.
order_quality_review_attempts: order_id, stage, attempt_number, status, design_matches, discrepancy_text, previous_alterations_applied, reviewed_by → users.id, created_at.
alterations: alteration_number, original_order_id, alteration_type, error_type, notes, error_notes, taken_by, created_at.`,
}
