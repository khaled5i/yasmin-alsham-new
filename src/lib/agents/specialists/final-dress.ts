// وكيل الفستان النهائي والتسليم — من إنهاء الخياطة إلى يد الزبونة، وما يرجع بعد التسليم.
import { ALTERATION_TEXT, D, dayStart, OPEN, rday, READY_DAY, staffName, STAGE_NOW, TODAY, WORKER_JOINS } from '../facts'
import type { AgentSpec } from '../types'

const FINISHED_AT = `coalesce(o.worker_completed_at, o.admin_completed_at)`
const READY = `o.status = 'completed' and o.deleted_at is null`
const DELIVERED_ON = (day: string) => `o.status = 'delivered' and o.deleted_at is null and o.delivery_date = ${D(day)}`
const NOT_PRE = `not coalesce(o.is_pre_booking, false)`

export const finalDressSpec: AgentSpec = {
  key: 'final_dress',
  version: '2026-12-09.1',
  metricsSql: day => `
    select
      (select count(*) from orders o where o.deleted_at is null and ${FINISHED_AT} >= ${dayStart(day)} and ${FINISHED_AT} < ${dayStart(day, 1)}) finished,
      (select count(*) from orders o where o.deleted_at is null and ${FINISHED_AT} >= ${dayStart(day)} and ${FINISHED_AT} < ${dayStart(day, 1)} and ${rday(FINISHED_AT)} > o.due_date) finished_after_workshop_date,
      (select count(*) from order_quality_review_attempts q where q.stage = 'final_dress' and q.created_at >= ${dayStart(day)} and q.created_at < ${dayStart(day, 1)}) final_tests,
      (select count(*) from orders o where ${DELIVERED_ON(day)}) delivered,
      (select count(*) from orders o where o.deleted_at is null and ${FINISHED_AT} >= ${dayStart(day)} and ${FINISHED_AT} < ${dayStart(day, 1)} and ${rday(FINISHED_AT)} > o.customer_due_date) finished_after_customer_date,
      (select count(*) from orders o where ${DELIVERED_ON(day)} and o.final_reviewed_at is null) delivered_without_final_test,
      (select count(*) from orders o where ${DELIVERED_ON(day)} and (o.delivered_with_outstanding_balance or coalesce(o.remaining_amount, 0) > 0.01)) delivered_with_balance,
      (select count(*) from orders o where ${READY}) ready_waiting,
      (select count(*) from orders o where ${READY} and ${TODAY} - ${READY_DAY} > 7) ready_over_7d,
      (select count(*) from orders o where ${READY} and ${TODAY} - ${READY_DAY} > 30) ready_over_30d,
      (select count(*) from orders o where ${READY} and ${TODAY} - ${READY_DAY} >= 2 and o.ready_whatsapp_sent_at is null) ready_not_messaged,
      (select coalesce(sum(greatest(o.remaining_amount, 0)), 0) from orders o where ${READY}) ready_remaining_total,
      (select count(*) from orders o where ${OPEN} and ${NOT_PRE} and o.customer_due_date < ${TODAY}) open_past_customer_date,
      (select count(*) from orders o where ${OPEN} and ${NOT_PRE} and o.due_date < ${TODAY}) open_past_workshop_date,
      (select count(*) from orders o where ${OPEN} and ${NOT_PRE} and o.customer_due_date between ${TODAY} and ${TODAY} + 3) customer_date_next_3d_not_finished,
      (select count(*) from orders o where o.deleted_at is null and ${FINISHED_AT} >= ${dayStart(day, -6)} and ${FINISHED_AT} < ${dayStart(day, 1)}) finished_7d,
      (select count(*) from orders o where o.deleted_at is null and ${FINISHED_AT} >= ${dayStart(day, -6)} and ${FINISHED_AT} < ${dayStart(day, 1)} and o.final_reviewed_at is not null) finished_7d_with_final_test,
      (select count(*) from orders o where o.deleted_at is null and ${FINISHED_AT} >= ${dayStart(day, -29)} and ${FINISHED_AT} < ${dayStart(day, 1)}) finished_30d,
      (select count(*) from orders o where o.deleted_at is null and ${FINISHED_AT} >= ${dayStart(day, -29)} and ${FINISHED_AT} < ${dayStart(day, 1)} and ${rday(FINISHED_AT)} > o.customer_due_date) finished_after_customer_date_30d,
      (select count(*) from orders o where o.status = 'delivered' and o.deleted_at is null and o.delivery_date > ${D(day, -30)} and o.delivery_date <= ${D(day)}) delivered_30d,
      (select count(*) from alterations a where a.alteration_type = 'after_delivery' and a.created_at >= ${dayStart(day)} and a.created_at < ${dayStart(day, 1)}) after_delivery_alterations,
      (select count(*) from alterations a where a.alteration_type = 'after_delivery' and a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)}) after_delivery_alterations_30d`,
  metricLabels: {
    finished: 'فساتين أنهاها الخياط أو اعتمدها المدير أمس',
    finished_after_workshop_date: 'منها انتهت بعد موعد الورشة',
    final_tests: 'اختبارات «الفستان النهائي» أُجريت أمس',
    delivered: 'طلبات سُلّمت أمس',
    finished_after_customer_date: 'فساتين انتهت أمس بعد موعد الزبونة نفسه',
    delivered_without_final_test: 'منها سُلّمت بلا اختبار نهائي',
    delivered_with_balance: 'منها سُلّمت وعليها مبلغ متبقٍ',
    ready_waiting: 'طلبات جاهزة لم تُستلم (الآن)',
    ready_over_7d: 'منها جاهزة منذ أكثر من 7 أيام',
    ready_over_30d: 'منها جاهزة منذ أكثر من 30 يومًا',
    ready_not_messaged: 'جاهزة منذ يومين أو أكثر ولم تُرسل للزبونة رسالة «جاهز»',
    ready_remaining_total: 'مجموع المتبقي على الطلبات الجاهزة (ريال)',
    open_past_customer_date: 'طلبات مفتوحة تجاوزت موعد الزبونة (الآن)',
    open_past_workshop_date: 'طلبات مفتوحة تجاوزت موعد الورشة (الآن)',
    customer_date_next_3d_not_finished: 'طلبات موعد زبونتها خلال 3 أيام ولم تنتهِ',
    finished_7d: 'فساتين انتهت في آخر 7 أيام',
    finished_7d_with_final_test: 'منها لها اختبار نهائي',
    finished_30d: 'فساتين انتهت في آخر 30 يومًا',
    finished_after_customer_date_30d: 'منها انتهت بعد موعد الزبونة (التأخير الحقيقي)',
    delivered_30d: 'طلبات سُلّمت في آخر 30 يومًا',
    after_delivery_alterations: 'تعديلات «بعد التسليم» سُجّلت أمس',
    after_delivery_alterations_30d: 'تعديلات «بعد التسليم» في آخر 30 يومًا',
  },
  lists: day => [
    {
      name: 'past_customer_date',
      title: 'طلبات مفتوحة تجاوزت موعد الزبونة نفسه. days_past = كم يومًا؛ stage = أين يقف الطلب الآن.',
      sql: `select o.order_number, o.client_name client, o.customer_due_date customer_date, ${TODAY} - o.customer_due_date days_past, o.due_date workshop_date,
          ${STAGE_NOW} stage, tu.full_name tailor, o.is_urgent, o.has_second_proof, coalesce(o.remaining_amount, 0) remaining,
          (select count(*) from alterations a where a.original_order_id = o.id) alterations
        from orders o ${WORKER_JOINS} where ${OPEN} and ${NOT_PRE} and o.customer_due_date < ${TODAY} order by o.customer_due_date limit 60`,
    },
    {
      name: 'customer_date_next_3d',
      title: 'طلبات موعد زبونتها اليوم أو خلال 3 أيام ولم ينتهِ فستانها. stage = أين يقف الطلب؛ كلما كان أبعد عن النهاية كان الخطر أكبر.',
      sql: `select o.order_number, o.client_name client, o.customer_due_date customer_date, o.customer_due_date - ${TODAY} in_days, o.due_date workshop_date,
          ${STAGE_NOW} stage, tu.full_name tailor, o.is_urgent, o.has_second_proof, coalesce(o.has_shak_work, false) and not coalesce(o.shak_completed, false) shak_pending
        from orders o ${WORKER_JOINS} where ${OPEN} and ${NOT_PRE} and o.customer_due_date between ${TODAY} and ${TODAY} + 3 order by o.customer_due_date`,
    },
    {
      name: 'finished_yesterday',
      title: 'الفساتين التي انتهت أمس. late_days = كم يومًا بعد موعد الورشة (0 = بموعدها)؛ customer_late_days = كم يومًا بعد موعد الزبونة نفسه؛ final_test = هل أُجري الاختبار النهائي.',
      sql: `select o.order_number, o.client_name client, tu.full_name tailor, to_char(${FINISHED_AT} at time zone 'Asia/Riyadh', 'HH24:MI') at_time, o.due_date workshop_date,
          greatest(${rday(FINISHED_AT)} - o.due_date, 0) late_days, greatest(${rday(FINISHED_AT)} - o.customer_due_date, 0) customer_late_days, o.customer_due_date customer_date, o.final_review_status final_test,
          o.second_proof_review_status second_proof_test, o.has_second_proof, o.status,
          (select count(*) from alterations a where a.original_order_id = o.id) alterations
        from orders o ${WORKER_JOINS} where o.deleted_at is null and ${FINISHED_AT} >= ${dayStart(day)} and ${FINISHED_AT} < ${dayStart(day, 1)} order by ${FINISHED_AT}`,
    },
    {
      name: 'delivered_yesterday',
      title: 'الطلبات المسلَّمة أمس. ready_late_days = الفستان جهز بعد موعد الزبونة بكم يوم (0 = كان جاهزًا في موعدها)؛ pickup_days = كم يومًا بقي جاهزًا قبل أن تستلمه؛ remaining = المتبقي عليها بعد التسليم.',
      sql: `select o.order_number, o.client_name client, tu.full_name tailor, o.customer_due_date customer_date, greatest(${rday(FINISHED_AT)} - o.customer_due_date, 0) ready_late_days, o.delivery_date - ${rday(FINISHED_AT)} pickup_days,
          o.final_review_status final_test, coalesce(o.remaining_amount, 0) remaining, o.delivered_with_outstanding_balance outstanding_flag, o.price,
          (select count(*) from alterations a where a.original_order_id = o.id) alterations
        from orders o ${WORKER_JOINS} where ${DELIVERED_ON(day)} order by o.updated_at`,
    },
    {
      name: 'ready_waiting',
      title: 'الطلبات الجاهزة التي لم تستلمها الزبونة، الأقدم أولًا. ready_days = جاهز منذ كم يوم؛ messaged = هل أُرسلت رسالة «جاهز»؛ remaining = المتبقي عليها.',
      sql: `select o.order_number, o.client_name client, ${TODAY} - ${READY_DAY} ready_days, coalesce(o.remaining_amount, 0) remaining, o.ready_whatsapp_sent_at is not null messaged,
          ${rday('o.ready_whatsapp_sent_at')} messaged_day, o.customer_due_date customer_date, o.final_review_status final_test
        from orders o where ${READY} order by ${READY_DAY} limit 60`,
    },
    {
      name: 'after_delivery_alterations_30d',
      title: 'تعديلات «بعد التسليم» في آخر 30 يومًا: الفستان رجع بعد أن استلمته الزبونة. days_after_delivery = بعد التسليم بكم يوم؛ text = نص التعديل.',
      sql: `select a.alteration_number, o.order_number, ${rday('a.created_at')} as day, a.error_type, ${rday('a.created_at')} - o.delivery_date days_after_delivery, tu.full_name tailor,
          o.final_review_status final_test, ${staffName('a.taken_by')} recorded_by, ${ALTERATION_TEXT('a')} text, nullif(left(btrim(a.error_notes), 200), '') error_notes
        from alterations a left join orders o on o.id = a.original_order_id ${WORKER_JOINS}
        where a.alteration_type = 'after_delivery' and a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)} order by a.created_at desc limit 50`,
    },
    {
      name: 'final_tests_14d',
      title: 'اختبارات «الفستان النهائي» في آخر 14 يومًا (قليلة جدًا: المرحلة شبه غير مستعملة).',
      sql: `select o.order_number, ${rday('q.created_at')} as day, u.full_name tester, q.status, q.design_matches, nullif(left(btrim(q.discrepancy_text), 300), '') note
        from order_quality_review_attempts q join orders o on o.id = q.order_id left join users u on u.id = q.reviewed_by
        where q.stage = 'final_dress' and q.created_at >= ${dayStart(day, -13)} and q.created_at < ${dayStart(day, 1)} order by q.created_at desc limit 30`,
    },
    {
      name: 'delivery_trend_14d',
      title: 'التسليم يومًا بيوم في آخر 14 يومًا: كم سُلّم، كم منها لم يكن جاهزًا في موعد الزبونة، وكم بلا اختبار نهائي.',
      sql: `select o.delivery_date as day, count(*) delivered, count(*) filter (where ${rday(FINISHED_AT)} > o.customer_due_date) ready_after_customer_date, count(*) filter (where o.final_reviewed_at is null) without_final_test
        from orders o where o.status = 'delivered' and o.deleted_at is null and o.delivery_date > ${D(day, -14)} and o.delivery_date <= ${D(day)} group by 1 order by 1`,
    },
  ],
  identity: `أنت وكيل «الفستان النهائي والتسليم». مسؤوليتك آخر حلقة: هل ينتهي الفستان قبل موعد الزبونة؟ هل يُفحص قبل أن يخرج؟ هل تعرف الزبونة أنه جاهز وتستلمه؟ وهل يرجع بعد التسليم؟ أنت صوت الزبونة في النظام: ما يهمك هو موعدها هي، لا موعد الورشة.
حدودك: سبب التأخير داخل المراحل السابقة (بروفا، قص، خياطة) لوكلائها؛ أنت تقول أين يقف الطلب الآن وكم بقي للزبونة. المال المتبقي بالتفصيل لوكيل المال؛ أنت تذكره فقط كسبب محتمل لعدم الاستلام.`,
  knowledge: `- موعد الورشة (due_date) هو انتهاء الخياطة؛ موعد الزبونة (customer_due_date) هو ما وُعدت به. طلب تجاوز موعد الزبونة وفستانه غير جاهز أسوأ ما يمكن أن يحدث في المحل.
- التأخير الحقيقي يُقاس بيوم جاهزية الفستان مقابل موعد الزبونة، لا بيوم الاستلام: كثير من الزبونات يستلمن بعد موعدهن باختيارهن والفستان جاهز ينتظر. لا تقل «سُلّم متأخرًا» من تاريخ التسليم وحده.
- الخياط يضغط «انتهيت» (worker_completed_at) ثم يعتمد المدير (admin_completed_at) فتصير الحالة completed = جاهز ينتظر الاستلام. عند الاستلام تصير delivered ويُسجَّل delivery_date.
- «اختبار الفستان النهائي» (أرمان) موجود في النظام لكنه شبه غير مستعمل: أغلب الفساتين تُسلَّم بلا اختبار نهائي مسجَّل. هذه فجوة عمل معروفة، لا حدث جديد كل يوم: ارفعها مرة كنمط بنسبتها (finished_7d_with_final_test من finished_7d)، ثم تابع هل تتحسن. لا ترفع كل طلب بلا اختبار نهائي كملاحظة مستقلة.
- بعد التسليم قد ترجع الزبونة بتعديل (alteration_type = after_delivery). تعديل بعد التسليم بسبب خطأ داخلي يعني أن خطأ مرّ من كل الفحوص.
- رسالة «جاهز» للزبونة تُسجَّل في ready_whatsapp_sent_at. طلب جاهز منذ أيام بلا رسالة قد يعني أن الزبونة لا تعرف.
- المبلغ المتبقي على الطلبات المسلَّمة القديمة غير موثوق تاريخيًا (كثير منها يظهر عليه متبقٍ ولم يُحدَّث). اعتمد على طلبات آخر 30 يومًا فقط حين تتكلم عن التسليم مع متبقٍ.
- 67 طلبًا قديمًا مسلَّمًا بلا تاريخ تسليم: تاريخ قديم لا يُرفع.
- الطلبات الجاهزة المتراكمة منذ أشهر حالة معروفة؛ الجديد فيها هو ما تجاوز 7 أيام حديثًا أو ما عليه متبقٍ كبير.`,
  checklist: `1. ما تجاوز موعد الزبونة (past_customer_date): كل طلب جديد دخل هذه القائمة «عاجل» إن كان الفستان بعيدًا عن النهاية (stage). رتّب بالأيام وبمكان الوقوف. قل ما الذي يُفعل الآن: اتصال بالزبونة، تقديم على غيره، إسناد.
2. الخطر القادم (customer_date_next_3d): طلب موعده خلال 3 أيام وما زال «قبل البروفا الأولى» أو «لم يُقص» أو «مقصوص بلا خياط» لن يلحق: ارفعه قبل أن يتأخر. شك لم ينتهِ (shak_pending) يُذكر.
3. ما انتهى أمس (finished_yesterday): كم بعد موعد الورشة؟ هل اختُبر؟ فستان عليه 3 تعديلات فأكثر وانتهى بلا اختبار نهائي يستحق ذكره.
4. ما سُلّم أمس (delivered_yesterday): ما لم يكن جاهزًا في موعد الزبونة (ready_late_days)، والتسليم مع متبقٍ.
5. الجاهز غير المستلم (ready_waiting): ما دخل حديثًا فوق 7 أيام، وما لم تُرسل له رسالة، وما عليه متبقٍ كبير. اقترح اتصالًا لا رسالة ثانية لمن أُرسلت له من قبل.
6. ما رجع بعد التسليم (after_delivery_alterations_30d): اقرأ النصوص والأسباب. ما سببه خطأ داخلي وظهر خلال أيام من التسليم دليل على ضعف الفحص الأخير. صنّف ما يتكرر.
7. الاتجاه (delivery_trend_14d، finished_after_customer_date_30d من finished_30d): هل نسبة ما يجهز بعد موعد الزبونة ترتفع؟`,
  schema: `orders: order_number, client_name, client_phone, status (pending | in_progress | completed | delivered), due_date, customer_due_date, delivery_date, worker_completed_at, admin_completed_at, final_review_status, final_reviewed_at, post_delivery_review_status, ready_whatsapp_sent_at, completion_notified, delivery_notified, delivered_with_outstanding_balance, remaining_amount, price, paid_amount, worker_id, cut_at, has_second_proof, has_shak_work, shak_completed, is_urgent, is_pre_booking, deleted_at.
alterations: alteration_number, original_order_id, alteration_type ('after_delivery' لما بعد التسليم), error_type, notes, error_notes, taken_by, created_at.
order_quality_review_attempts: order_id, stage ('final_dress' | 'post_delivery'), status, discrepancy_text, reviewed_by, created_at.`,
}
