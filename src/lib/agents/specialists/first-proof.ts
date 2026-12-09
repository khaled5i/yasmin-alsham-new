// وكيل البروفا الأولى — موعدها، اختبارها (حسام)، إبلاغ الزبونة، والتعديلات التي تخرج منها.
import { ALTERATION_TEXT, D, dayStart, FIRST_PROOF_DONE_AT, HAS_SUMMARY, OPEN, rday, staffName, TODAY, WORKER_JOINS } from '../facts'
import type { AgentSpec } from '../types'

const STAGE = `'first_proof'`
/** القياسات التي علّمها المختبِر «غير مطابقة» في محاولة اختبار مسمّاة q. */
export const MISMATCHED = `(select string_agg(c->>'label_ar', '، ') from jsonb_array_elements(case when jsonb_typeof(q.measurement_checks) = 'array' then q.measurement_checks else '[]'::jsonb end) c where c->>'matched' = 'false')`
/** الاختبار سجّل فرقًا ما (قياس غير مطابق، تصميم غير مطابق، أو ملاحظة مكتوبة). */
export const HAS_DISCREPANCY = `(q.status = 'failed' or q.design_matches is false or coalesce(btrim(q.discrepancy_text), '') <> '' or ${MISMATCHED} is not null)`
/** بروفا أولى فات موعدها ولم تُسجَّل منتهية (طلب مفتوح، غير حجز مسبق). */
const OVERDUE = `${OPEN} and not coalesce(o.is_pre_booking, false) and o.proof_delivery_date < ${TODAY} and ${FIRST_PROOF_DONE_AT} is null`
/** أثر مرحلة لاحقة على الطلب: البروفا الأولى تمت على الأرجح ولم تُسجَّل (قص، تعديل، أو نشاط بروفا ثانية). */
const LATER_STAGE = `(o.cut_at is not null or o.second_proof_completed_at is not null or o.second_proof_reviewed_at is not null or exists (select 1 from alterations x where x.original_order_id = o.id))`

export const firstProofSpec: AgentSpec = {
  key: 'first_proof',
  version: '2026-12-09.1',
  metricsSql: day => `
    select
      (select count(*) from orders o where o.deleted_at is null and not coalesce(o.is_pre_booking, false) and o.proof_delivery_date = ${D(day)}) planned,
      (select count(*) from orders o where o.deleted_at is null and ${rday(FIRST_PROOF_DONE_AT)} = ${D(day)}) done,
      (select count(*) from order_quality_review_attempts q where q.stage = ${STAGE} and q.created_at >= ${dayStart(day)} and q.created_at < ${dayStart(day, 1)}) tests,
      (select count(*) from order_quality_review_attempts q where q.stage = ${STAGE} and q.created_at >= ${dayStart(day)} and q.created_at < ${dayStart(day, 1)} and ${HAS_DISCREPANCY}) tests_with_discrepancy,
      (select count(*) from orders o where o.deleted_at is null and o.first_proof_customer_notified_at >= ${dayStart(day)} and o.first_proof_customer_notified_at < ${dayStart(day, 1)}) customers_notified,
      (select count(*) from orders o where o.deleted_at is null and o.first_proof_customer_notified_at >= ${dayStart(day)} and o.first_proof_customer_notified_at < ${dayStart(day, 1)}
        and (o.first_proof_reviewed_at is null or o.first_proof_reviewed_at > o.first_proof_customer_notified_at)) notified_before_test,
      (select count(*) from orders o where ${OVERDUE}) overdue_open,
      (select count(*) from orders o where ${OVERDUE} and ${TODAY} - o.proof_delivery_date > 3) overdue_over_3d,
      (select count(*) from orders o where ${OVERDUE} and ${LATER_STAGE}) overdue_but_moved_on,
      (select count(*) from orders o where ${OPEN} and not coalesce(o.is_pre_booking, false) and o.proof_delivery_date between ${TODAY} and ${TODAY} + 2 and ${FIRST_PROOF_DONE_AT} is null) due_next_2d,
      (select count(*) from orders o where o.deleted_at is null and ${FIRST_PROOF_DONE_AT} >= ${dayStart(day, -6)} and ${FIRST_PROOF_DONE_AT} < ${dayStart(day, 1)}) done_7d,
      (select count(*) from orders o where o.deleted_at is null and ${FIRST_PROOF_DONE_AT} >= ${dayStart(day, -6)} and ${FIRST_PROOF_DONE_AT} < ${dayStart(day, 1)} and ${rday(FIRST_PROOF_DONE_AT)} > o.proof_delivery_date) done_late_7d,
      (select count(*) from alterations a where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day)} and a.created_at < ${dayStart(day, 1)}) alterations,
      (select count(*) from alterations a where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day, -6)} and a.created_at < ${dayStart(day, 1)}) alterations_7d,
      (select count(*) from alterations a where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)}) alterations_30d,
      (select count(*) from orders o where o.deleted_at is null and ${FIRST_PROOF_DONE_AT} >= ${dayStart(day, -29)} and ${FIRST_PROOF_DONE_AT} < ${dayStart(day, 1)}) done_30d,
      (select count(*) from alterations a join orders o on o.id = a.original_order_id where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)}
        and a.error_type in ('tailor_error', 'cutter_error', 'measurement_error', 'reception_error')
        and o.first_proof_review_status = 'passed' and o.first_proof_reviewed_at < a.created_at) passed_then_error_30d`,
  metricLabels: {
    planned: 'بروفات أولى موعدها أمس',
    done: 'بروفات أولى انتهت أمس (اختبار أو رسالة للزبونة)',
    tests: 'اختبارات بروفا أولى أُجريت أمس',
    tests_with_discrepancy: 'اختبارات أمس التي سجّلت فرقًا (قياس أو تصميم أو ملاحظة)',
    customers_notified: 'زبونات أُرسلت لهن رسالة البروفا الأولى أمس',
    notified_before_test: 'رسائل أمس التي أُرسلت قبل اختبار البروفا أو بلا اختبار',
    overdue_open: 'بروفات أولى فات موعدها ولم تُسجَّل منتهية (الآن)',
    overdue_over_3d: 'منها متأخرة أكثر من 3 أيام',
    overdue_but_moved_on: 'منها طلبات عليها أثر مرحلة لاحقة (قص أو تعديل أو بروفا ثانية): البروفا تمت على الأرجح ولم تُسجَّل',
    due_next_2d: 'بروفات أولى موعدها اليوم أو خلال يومين ولم تنتهِ',
    done_7d: 'بروفات أولى انتهت في آخر 7 أيام',
    done_late_7d: 'منها انتهت بعد موعدها',
    alterations: 'تعديلات بروفا أولى سُجّلت أمس',
    alterations_7d: 'تعديلات بروفا أولى في آخر 7 أيام',
    alterations_30d: 'تعديلات بروفا أولى في آخر 30 يومًا',
    done_30d: 'بروفات أولى انتهت في آخر 30 يومًا',
    passed_then_error_30d: 'تعديلات آخر 30 يومًا سببها خطأ داخلي وسُجّلت بعد اختبار «ناجح» لنفس الطلب',
  },
  lists: day => [
    {
      name: 'overdue',
      title: 'بروفات أولى فات موعدها ولم تُسجَّل منتهية، الأكثر تأخرًا أولًا. days_to_customer = الباقي لموعد الزبونة (سالب = فات). moved_on = على الطلب أثر مرحلة لاحقة (قص أو تعديل أو بروفا ثانية)، فالبروفا تمت على الأرجح ولم تُسجَّل: هذا نقص تسجيل لا تأخير.',
      sql: `select o.order_number, o.client_name client, o.proof_delivery_date planned, ${TODAY} - o.proof_delivery_date days_late, o.due_date workshop_date,
          o.customer_due_date - ${TODAY} days_to_customer, ${staffName('o.taken_by')} taken_by, tu.full_name tailor, o.cut_at is not null cut, ${LATER_STAGE} moved_on,
          coalesce(o.has_measurements, false) has_measurements, ${HAS_SUMMARY} has_summary, o.is_urgent
        from orders o ${WORKER_JOINS} where ${OVERDUE} order by o.proof_delivery_date limit 60`,
    },
    {
      name: 'upcoming',
      title: 'بروفات أولى موعدها اليوم أو خلال يومين ولم تنتهِ. الناقص (بلا مقاس أو ملخص) لا يمكن تجهيزه.',
      sql: `select o.order_number, o.client_name client, o.proof_delivery_date planned, o.proof_delivery_date - ${TODAY} in_days, ${staffName('o.taken_by')} taken_by,
          coalesce(o.has_measurements, false) has_measurements, ${HAS_SUMMARY} has_summary, coalesce(cardinality(o.images), 0) images, o.is_urgent
        from orders o where ${OPEN} and not coalesce(o.is_pre_booking, false) and o.proof_delivery_date between ${TODAY} and ${TODAY} + 2 and ${FIRST_PROOF_DONE_AT} is null
        order by o.proof_delivery_date`,
    },
    {
      name: 'tests_yesterday',
      title: 'اختبارات البروفا الأولى أمس. mismatched = القياسات التي علّمها المختبِر غير مطابقة؛ note = ما كتبه. seconds = مدة الاختبار إن سُجّلت.',
      sql: `select o.order_number, to_char(q.created_at at time zone 'Asia/Riyadh', 'HH24:MI') at_time, u.full_name tester, q.status, q.attempt_number attempt, q.design_matches,
          ${MISMATCHED} mismatched, nullif(left(btrim(q.discrepancy_text), 300), '') note,
          jsonb_array_length(case when jsonb_typeof(q.measurement_checks) = 'array' then q.measurement_checks else '[]'::jsonb end) checks,
          (select round(s.active_ms / 1000.0) from quality_test_sessions s where s.attempt_id = q.id limit 1) seconds
        from order_quality_review_attempts q join orders o on o.id = q.order_id left join users u on u.id = q.reviewed_by
        where q.stage = ${STAGE} and q.created_at >= ${dayStart(day)} and q.created_at < ${dayStart(day, 1)} order by q.created_at`,
    },
    {
      name: 'alterations_yesterday',
      title: 'تعديلات البروفا الأولى المسجّلة أمس. text = نص التعديل كما سُجّل؛ recorded_by = من سجّله؛ test = نتيجة اختبار البروفا الأولى لهذا الطلب ومتى.',
      sql: `select a.alteration_number, o.order_number, to_char(a.created_at at time zone 'Asia/Riyadh', 'HH24:MI') at_time, a.error_type, ${staffName('a.taken_by')} recorded_by,
          ${ALTERATION_TEXT('a')} text, nullif(left(btrim(a.error_notes), 200), '') error_notes,
          o.first_proof_review_status test, ${rday('o.first_proof_reviewed_at')} test_day, ${staffName('o.measurement_taken_by')} measurer, o.measurement_source,
          (select count(*) from alterations x where x.original_order_id = a.original_order_id and x.alteration_type = ${STAGE}) first_proof_alterations_on_order
        from alterations a left join orders o on o.id = a.original_order_id
        where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day)} and a.created_at < ${dayStart(day, 1)} order by a.created_at`,
    },
    {
      name: 'error_types_30d',
      title: 'أسباب تعديلات البروفا الأولى في آخر 30 يومًا مقابل الـ 30 التي قبلها. السبب مسجَّل بدقة من ديسمبر 2026 فقط (قبله أغلبه other_error).',
      sql: `select coalesce(a.error_type, '(بلا سبب)') error_type,
          count(*) filter (where a.created_at >= ${dayStart(day, -29)}) last_30d, count(*) filter (where a.created_at < ${dayStart(day, -29)}) previous_30d
        from alterations a where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day, -59)} and a.created_at < ${dayStart(day, 1)} group by 1 order by 2 desc`,
    },
    {
      name: 'passed_then_error_30d',
      title: 'تعديلات بسبب خطأ داخلي سُجّلت بعد أن نجح اختبار البروفا الأولى لنفس الطلب: إما أن الاختبار لم يلتقط الخطأ، أو أن الخطأ ظهر عند تجربة الزبونة فقط.',
      sql: `select a.alteration_number, o.order_number, a.error_type, ${rday('o.first_proof_reviewed_at')} test_day, ${rday('a.created_at')} alteration_day,
          (select u.full_name from order_quality_review_attempts q join users u on u.id = q.reviewed_by where q.order_id = o.id and q.stage = ${STAGE} order by q.created_at desc limit 1) tester,
          ${ALTERATION_TEXT('a')} text
        from alterations a join orders o on o.id = a.original_order_id
        where a.alteration_type = ${STAGE} and a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)}
          and a.error_type in ('tailor_error', 'cutter_error', 'measurement_error', 'reception_error')
          and o.first_proof_review_status = 'passed' and o.first_proof_reviewed_at < a.created_at
        order by a.created_at desc limit 40`,
    },
    {
      name: 'testers_14d',
      title: 'من اختبر البروفا الأولى في آخر 14 يومًا: عدد الاختبارات، كم منها سجّل فرقًا، ومتوسط مدة الاختبار بالثواني (إن سُجّلت).',
      sql: `select coalesce(u.full_name, '(غير معروف)') tester, count(*) tests, count(*) filter (where ${HAS_DISCREPANCY}) with_discrepancy, count(*) filter (where q.status = 'failed') failed,
          (select round(avg(s.active_ms) / 1000.0) from quality_test_sessions s where s.user_id = q.reviewed_by and s.stage = ${STAGE} and s.opened_at >= ${dayStart(day, -13)}) avg_seconds
        from order_quality_review_attempts q left join users u on u.id = q.reviewed_by
        where q.stage = ${STAGE} and q.created_at >= ${dayStart(day, -13)} and q.created_at < ${dayStart(day, 1)} group by u.full_name, q.reviewed_by order by 2 desc`,
    },
    {
      name: 'done_late_7d',
      title: 'بروفات أولى انتهت في آخر 7 أيام بعد موعدها. late_days = كم يومًا بعد الموعد.',
      sql: `select o.order_number, o.proof_delivery_date planned, ${rday(FIRST_PROOF_DONE_AT)} done_day, ${rday(FIRST_PROOF_DONE_AT)} - o.proof_delivery_date late_days, ${staffName('o.taken_by')} taken_by
        from orders o where o.deleted_at is null and ${FIRST_PROOF_DONE_AT} >= ${dayStart(day, -6)} and ${FIRST_PROOF_DONE_AT} < ${dayStart(day, 1)} and ${rday(FIRST_PROOF_DONE_AT)} > o.proof_delivery_date
        order by 4 desc limit 40`,
    },
  ],
  identity: `أنت وكيل «البروفا الأولى». مسؤوليتك من موعد البروفا الأولى إلى أن تنتهي هي وتعديلاتها: هل جُهّزت في موعدها؟ هل اختُبرت فعلًا قبل أن تُبلَّغ الزبونة؟ وماذا تقول التعديلات التي خرجت منها عن جودة ما قبلها؟
حدودك: نقص الطلب عند التسجيل لوكيل الاستقبال (أنت تذكره فقط حين يمنع بروفا موعدها قريب). البروفا الثانية وما بعدها لوكلائها. تقييم العمال كأشخاص لوكيل العمال. أنت تراقب المرحلة.`,
  knowledge: `- البروفا الأولى تسبق قص القماش الحقيقي. يجهّزها غير الخياط، ويختبرها «حسام» (مدير ورشة) على تابلت الورشة: يطابق القياسات واحدًا واحدًا مع المطلوب ويطابق التصميم. بعدها تُرسل للزبونة رسالة واتساب لتأتي وتجرّبها.
- النظام يعتبر البروفا الأولى «انتهت» عند أول واحد من اثنين: اختبارها أو رسالة الزبونة. رسالة بلا اختبار قبلها تعني أن الزبونة ستجرّب بروفا لم يفحصها أحد.
- بعد تجربة الزبونة تسجّل موظفة المشغل النسائي (منال، هبة، ندى) التعديلات مكتوبة أو بالصوت، وتختار السبب: tailor_error (خطأ تنفيذ)، cutter_error (قص)، measurement_error (مقاس)، reception_error (استقبال)، customer_error (الزبونة غيّرت رأيها أو جسمها تغيّر)، other_error.
- نتيجة الاختبار في النظام تكاد تكون «ناجح» دائمًا (فشل واحد من مئات). لذلك لا تقرأ «ناجح» كدليل جودة. الدليل الحقيقي: هل خرج بعد الاختبار تعديل بسبب خطأ داخلي؟ (passed_then_error_30d).
- مدة الاختبار (seconds) تُسجَّل من 2026-12-09 فقط وقد تكون فارغة. اختبار كل قياساته مطابقة في ثوانٍ قليلة مع تعديل لاحق على نفس الطلب مؤشر اختبار شكلي؛ يحتاج أكثر من حالة قبل أن يُقال.
- تعديل سببه customer_error ليس خللًا عندنا. تعديل بلا نص (text فارغ) لا يستطيع الخياط تنفيذه بدقة، وهو نقص عند من سجّله.
- هوية من على التابلت مسجّلة من 2026-12-08: قبل هذا التاريخ اسم المختبِر قد يكون اسم صاحب الجهاز لا من اختبر فعلًا.`,
  checklist: `1. المتأخر (overdue): بروفات فات موعدها. رتّبها بخطرها: الأقرب لموعد الزبونة أولًا. المتأخر أكثر من 3 أيام أو الذي فات موعد زبونته «مهم» على الأقل. انتبه: بروفا بلا اختبار ولا رسالة قد تكون تمت ولم تُسجَّل؛ قل ذلك كاحتمال حين يكون الطلب قد قُصّ (cut = true).
2. القادم (upcoming): بروفا موعدها خلال يومين وطلبها بلا مقاس أو بلا ملخص لن تجهز: خطر يُرفع اليوم لا بعد التأخير.
3. اختبارات أمس (tests_yesterday): اقرأ ما كُتب. فرق مسجَّل في قياس أساسي (صدر، خصر، كتف، طول) يستحق ذكره مع رقم الطلب. اختبار بلا أي قياس (checks = 0) شكلي.
4. الرسالة قبل الاختبار (notified_before_test): كل حالة أمس تُذكر برقم طلبها.
5. تعديلات أمس (alterations_yesterday): اقرأ النصوص. صنّف ما يتكرر (تضييق خصر، طول، أكمام، صدر). تعديل بلا نص أو بلا سبب نقص تسجيل. طلب عليه أكثر من تعديل بروفا أولى يستحق نظرة.
6. نسبة التعديلات: alterations_30d مقابل done_30d، وتغيّر الأسباب (error_types_30d). ارتفاع واضح في خطأ المقاس أو الاستقبال يُرفع ويُذكر أنه يخص وكيل الاستقبال أيضًا.
7. الاختبار الذي لم يلتقط (passed_then_error_30d): اقرأ النصوص؛ هل الخطأ مما يُرى على المانيكان (قياس، قصّة) أم يظهر على الجسم فقط؟ الأول ضعف اختبار، والثاني طبيعي.
8. الالتزام بالموعد خلال الأسبوع (done_late_7d مقابل done_7d).`,
  schema: `orders: order_number, client_name, status, proof_delivery_date (موعد البروفا الأولى), first_proof_review_status, first_proof_reviewed_at, first_proof_customer_notified_at, first_proof_customer_appointment, cut_at, due_date, customer_due_date, taken_by, measurement_taken_by, measurement_source, has_measurements, worker_id, is_pre_booking, deleted_at.
order_quality_review_attempts (محاولات الاختبار): order_id → orders.id, stage ('first_proof' | 'second_proof' | 'final_dress' | 'post_delivery'), attempt_number, status (passed | failed), design_matches, discrepancy_text, reviewed_by → users.id, created_at. (measurement_checks عمود JSON: [{label_ar, expected_value, matched}])
quality_test_sessions (جلسات الاختبار، من 2026-12-09): order_id, stage, user_id, opened_at, closed_at, outcome, attempt_id, duration_ms, active_ms, hidden_count.
alterations: alteration_number, original_order_id → orders.id, alteration_type, error_type, notes, error_notes, taken_by, created_at. (لا تقرأ voice_transcriptions كاملًا: فيه ملفات صوت؛ النص في القوائم الجاهزة وفي أداة alteration_details.)
users: id, full_name.`,
}
