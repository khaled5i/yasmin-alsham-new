// وكيل العمال — الحمل والتوزيع والإنجاز والجودة لكل عامل، بعدل: الأرقام مع حجم العينة، والنمط لا الحالة الواحدة.
import { dayStart, OPEN, rday, STAGE_NOW, TODAY, WORKER_JOINS } from '../facts'
import type { AgentSpec } from '../types'

const NOT_PRE = `not coalesce(o.is_pre_booking, false)`
const CUTTER = `coalesce(nullif(btrim(o.cutter_name), ''), (select cu.full_name from workers cw join users cu on cu.id = cw.user_id where cw.id = o.cutter_id))`
const IN_DAY = (column: string, day: string) => `${column} >= ${dayStart(day)} and ${column} < ${dayStart(day, 1)}`

/** حمل كل خياط وإنجازه وسرعته وأخطاؤه. at_risk بنفس قاعدة المساعد (workloadForecast): المتأخر + مستحق الأسبوع ≥ 3 وأكبر من معدله الأسبوعي × 1.3. */
const tailorLoad = (day: string) => `
  with op as (select o.worker_id, count(*) open_orders, count(*) filter (where o.due_date < ${TODAY}) late, count(*) filter (where o.due_date >= ${TODAY} and o.due_date < ${TODAY} + 7) due_next_7d,
      count(*) filter (where o.cut_at is null) waiting_cut
    from orders o where ${OPEN} and o.worker_id is not null group by 1),
  fin as (select o.worker_id, count(*) filter (where ${IN_DAY('o.worker_completed_at', day)}) finished_yesterday,
      count(*) filter (where o.worker_completed_at >= ${dayStart(day, -6)}) finished_7d, count(*) filter (where o.worker_completed_at >= ${dayStart(day, -27)}) finished_28d,
      round((avg(extract(epoch from o.worker_completed_at - o.cut_at) / 86400.0) filter (where o.cut_at is not null and o.worker_completed_at >= o.cut_at))::numeric, 1) avg_cut_to_done_days,
      count(*) filter (where o.cut_at is not null and o.worker_completed_at >= o.cut_at) speed_sample,
      count(*) filter (where o.worker_completed_at >= ${dayStart(day, -29)} and ${rday('o.worker_completed_at')} > o.due_date) finished_late_30d,
      count(*) filter (where o.worker_completed_at >= ${dayStart(day, -29)}) finished_30d
    from orders o where o.worker_id is not null and o.worker_completed_at >= ${dayStart(day, -89)} and o.worker_completed_at < ${dayStart(day, 1)} group by 1),
  err as (select o.worker_id, count(*) errors from alterations a join orders o on o.id = a.original_order_id
    where a.error_type = 'tailor_error' and a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)} and o.worker_id is not null group by 1)
  select u.full_name tailor, w.worker_type, coalesce(op.open_orders, 0) open_orders, coalesce(op.late, 0) late, coalesce(op.due_next_7d, 0) due_next_7d, coalesce(op.waiting_cut, 0) waiting_cut,
    coalesce(fin.finished_yesterday, 0) finished_yesterday, coalesce(fin.finished_7d, 0) finished_7d, round(coalesce(fin.finished_28d, 0) / 4.0, 1) weekly_rate,
    fin.avg_cut_to_done_days, coalesce(fin.speed_sample, 0) speed_sample, coalesce(fin.finished_30d, 0) finished_30d, coalesce(fin.finished_late_30d, 0) finished_late_30d,
    coalesce(err.errors, 0) tailor_error_alterations_30d,
    (coalesce(op.late, 0) + coalesce(op.due_next_7d, 0) >= 3 and coalesce(op.late, 0) + coalesce(op.due_next_7d, 0) > coalesce(fin.finished_28d, 0) / 4.0 * 1.3) at_risk
  from workers w join users u on u.id = w.user_id left join op on op.worker_id = w.id left join fin on fin.worker_id = w.id left join err on err.worker_id = w.id
  where u.is_active and (w.worker_type = 'tailor' or op.open_orders > 0 or fin.finished_28d > 0)`

export const workersSpec: AgentSpec = {
  key: 'workers',
  version: '2026-12-09.1',
  metricsSql: day => `
    with load as (${tailorLoad(day)})
    select
      (select count(*) from orders o where o.deleted_at is null and ${IN_DAY('o.worker_completed_at', day)}) finished,
      (select count(*) from orders o where o.deleted_at is null and ${IN_DAY('o.cut_at', day)}) cut,
      (select count(*) from order_quality_review_attempts q where ${IN_DAY('q.created_at', day)}) tests,
      (select count(*) from orders o where ${OPEN} and ${NOT_PRE}) open_orders,
      (select count(*) from orders o where ${OPEN} and ${NOT_PRE} and o.worker_id is null) unassigned,
      (select count(*) from orders o where ${OPEN} and ${NOT_PRE} and o.worker_id is null and o.cut_at is not null) unassigned_but_cut,
      (select count(*) from orders o where ${OPEN} and ${NOT_PRE} and o.worker_id is null and o.due_date < ${TODAY} + 7) unassigned_due_7d,
      (select count(*) from orders o where ${OPEN} and ${NOT_PRE} and o.worker_id is not null and o.due_date < ${TODAY}) assigned_late,
      (select count(*) from load where at_risk) tailors_at_risk,
      (select count(*) from load where worker_type = 'tailor' and open_orders = 0) tailors_without_orders,
      (select coalesce(max(open_orders), 0) from load) max_open_per_tailor,
      (select count(*) from orders o where ${OPEN} and coalesce(o.has_shak_work, false) and not coalesce(o.shak_completed, false)) shak_pending,
      (select count(*) from orders o where ${OPEN} and coalesce(o.has_shak_work, false) and not coalesce(o.shak_completed, false) and o.due_date < ${TODAY} + 3) shak_pending_due_3d,
      (select count(*) from alterations a where a.error_type = 'tailor_error' and a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)}) tailor_error_alterations_30d,
      (select count(*) from alterations a where a.error_type = 'cutter_error' and a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)}) cutter_error_alterations_30d,
      (select count(*) from orders o where o.deleted_at is null and o.worker_completed_at >= ${dayStart(day, -6)} and o.worker_completed_at < ${dayStart(day, 1)}) finished_7d,
      (select count(*) from orders o where o.deleted_at is null and o.cut_at >= ${dayStart(day, -6)} and o.cut_at < ${dayStart(day, 1)}) cut_7d`,
  metricLabels: {
    finished: 'فساتين أنهاها الخياطون أمس',
    cut: 'طلبات قُصّت أمس',
    tests: 'اختبارات جودة أُجريت أمس (كل المراحل)',
    open_orders: 'طلبات مفتوحة الآن (بلا الحجوزات المسبقة)',
    unassigned: 'منها بلا خياط',
    unassigned_but_cut: 'مقصوصة وما زالت بلا خياط',
    unassigned_due_7d: 'بلا خياط وموعد ورشتها خلال 7 أيام أو فات',
    assigned_late: 'طلبات عند خياطين وفات موعد ورشتها',
    tailors_at_risk: 'خياطون حملهم هذا الأسبوع أكبر بوضوح من معدلهم',
    tailors_without_orders: 'خياطون بلا أي طلب مفتوح الآن',
    max_open_per_tailor: 'أكبر عدد طلبات مفتوحة عند خياط واحد',
    shak_pending: 'طلبات فيها شك لم ينتهِ',
    shak_pending_due_3d: 'منها موعد ورشتها خلال 3 أيام أو فات',
    tailor_error_alterations_30d: 'تعديلات آخر 30 يومًا بسبب خطأ خياط',
    cutter_error_alterations_30d: 'تعديلات آخر 30 يومًا بسبب خطأ قص',
    finished_7d: 'فساتين انتهت في آخر 7 أيام',
    cut_7d: 'طلبات قُصّت في آخر 7 أيام',
  },
  lists: day => [
    {
      name: 'tailors',
      title: 'كل خياط: المفتوح عنده، المتأخر، المستحق خلال 7 أيام، ما ينتظر القص، إنجازه، معدله الأسبوعي (آخر 4 أسابيع)، متوسط أيامه من القص إلى الإنهاء (آخر 90 يومًا، speed_sample = حجم العينة)، وأخطاؤه. at_risk = حمله أكبر من معدله.',
      sql: `${tailorLoad(day)} order by 15 desc, 4 desc, 3 desc`,
    },
    {
      name: 'unassigned',
      title: 'طلبات مفتوحة بلا خياط، الأقرب موعدًا أولًا. stage = أين يقف الطلب. الطلب قبل البروفا الأولى أو قبل القص قد يكون طبيعيًا بلا خياط؛ المقصوص بلا خياط لا.',
      sql: `select o.order_number, o.client_name client, o.due_date workshop_date, o.due_date - ${TODAY} days_to_workshop, o.customer_due_date - ${TODAY} days_to_customer,
          ${STAGE_NOW} stage, ${rday('o.cut_at')} cut_day, ${CUTTER} cutter, o.is_urgent
        from orders o where ${OPEN} and ${NOT_PRE} and o.worker_id is null order by o.due_date limit 60`,
    },
    {
      name: 'late_at_tailors',
      title: 'طلبات عند خياطين وفات موعد ورشتها. days_late = التأخر؛ stage = أين يقف الطلب (لم يُقص = التأخير ليس عند الخياط).',
      sql: `select o.order_number, tu.full_name tailor, o.due_date workshop_date, ${TODAY} - o.due_date days_late, o.customer_due_date - ${TODAY} days_to_customer, ${STAGE_NOW} stage,
          ${rday('o.cut_at')} cut_day, (select count(*) from alterations a where a.original_order_id = o.id) alterations
        from orders o ${WORKER_JOINS} where ${OPEN} and ${NOT_PRE} and o.worker_id is not null and o.due_date < ${TODAY} order by o.due_date limit 60`,
    },
    {
      name: 'finished_yesterday',
      title: 'ما أنهاه كل خياط أمس. late_days = بعد موعد الورشة بكم يوم؛ days_from_cut = الأيام من القص إلى الإنهاء.',
      sql: `select o.order_number, tu.full_name tailor, to_char(o.worker_completed_at at time zone 'Asia/Riyadh', 'HH24:MI') at_time, greatest(${rday('o.worker_completed_at')} - o.due_date, 0) late_days,
          round((extract(epoch from o.worker_completed_at - o.cut_at) / 86400.0)::numeric, 1) days_from_cut, (select count(*) from alterations a where a.original_order_id = o.id) alterations
        from orders o ${WORKER_JOINS} where o.deleted_at is null and ${IN_DAY('o.worker_completed_at', day)} order by tu.full_name, o.worker_completed_at`,
    },
    {
      name: 'cutters_30d',
      title: 'القص: من قصّ كم في آخر 30 يومًا وأمس، وكم تعديلًا بسبب «خطأ قص» على ما قصّه.',
      sql: `with c as (select o.id, coalesce(${CUTTER}, '(غير مسجَّل)') cutter, o.cut_at from orders o where o.cut_at is not null)
        select c.cutter, count(*) filter (where ${IN_DAY('c.cut_at', day)}) cut_yesterday, count(*) filter (where c.cut_at >= ${dayStart(day, -6)} and c.cut_at < ${dayStart(day, 1)}) cut_7d,
          count(*) filter (where c.cut_at >= ${dayStart(day, -29)} and c.cut_at < ${dayStart(day, 1)}) cut_30d,
          (select count(*) from alterations a join c x on x.id = a.original_order_id where a.error_type = 'cutter_error' and a.created_at >= ${dayStart(day, -29)} and x.cutter = c.cutter) cutter_error_alterations_30d
        from c group by c.cutter having count(*) filter (where c.cut_at >= ${dayStart(day, -29)}) > 0 order by 4 desc`,
    },
    {
      name: 'waiting_for_cut',
      title: 'طلبات انتهت بروفتها الأولى ولم تُقص بعد، الأقدم انتظارًا أولًا. days_waiting = منذ انتهاء البروفا الأولى.',
      sql: `select o.order_number, o.client_name client, ${rday('least(o.first_proof_reviewed_at, o.first_proof_customer_notified_at)')} first_proof_done,
          ${TODAY} - ${rday('least(o.first_proof_reviewed_at, o.first_proof_customer_notified_at)')} days_waiting, o.due_date - ${TODAY} days_to_workshop, tu.full_name tailor,
          (select count(*) from alterations a where a.original_order_id = o.id and a.alteration_type = 'first_proof') first_proof_alterations
        from orders o ${WORKER_JOINS} where ${OPEN} and ${NOT_PRE} and o.cut_at is null and least(o.first_proof_reviewed_at, o.first_proof_customer_notified_at) is not null
        order by 3 limit 50`,
    },
    {
      name: 'tests_by_person_7d',
      title: 'من أجرى اختبارات الجودة في آخر 7 أيام وأمس، حسب المرحلة. المتوقع: حسام للبروفا الأولى، أرمان للثانية والنهائي.',
      sql: `select coalesce(u.full_name, '(غير معروف)') tester, q.stage, count(*) filter (where ${IN_DAY('q.created_at', day)}) yesterday, count(*) tests_7d,
          count(*) filter (where q.status = 'failed' or coalesce(btrim(q.discrepancy_text), '') <> '' or q.design_matches is false) with_discrepancy_7d
        from order_quality_review_attempts q left join users u on u.id = q.reviewed_by
        where q.created_at >= ${dayStart(day, -6)} and q.created_at < ${dayStart(day, 1)} group by 1, 2 order by 1, 2`,
    },
    {
      name: 'shak_pending',
      title: 'طلبات فيها شك لم ينتهِ، الأقرب موعدًا أولًا.',
      sql: `select o.order_number, o.client_name client, o.shak_worker_name shak_worker, o.due_date workshop_date, o.due_date - ${TODAY} days_to_workshop, tu.full_name tailor, ${STAGE_NOW} stage
        from orders o ${WORKER_JOINS} where ${OPEN} and coalesce(o.has_shak_work, false) and not coalesce(o.shak_completed, false) order by o.due_date limit 40`,
    },
    {
      name: 'finished_trend_14d',
      title: 'الإنهاء والقص يومًا بيوم في آخر 14 يومًا.',
      sql: `select x.day, sum(x.finished) finished, sum(x.cut) cut from (
          select ${rday('o.worker_completed_at')} as day, 1 finished, 0 cut from orders o where o.deleted_at is null and o.worker_completed_at >= ${dayStart(day, -13)} and o.worker_completed_at < ${dayStart(day, 1)}
          union all select ${rday('o.cut_at')}, 0, 1 from orders o where o.deleted_at is null and o.cut_at >= ${dayStart(day, -13)} and o.cut_at < ${dayStart(day, 1)}) x group by 1 order by 1`,
    },
  ],
  identity: `أنت وكيل «العمال». مسؤوليتك الناس الذين ينفّذون: الخياطون، القصّاصون، الشكّاك، ومن يختبر. تسأل: هل الشغل موزَّع بعدل وبما يناسب طاقة كل واحد؟ من عليه ضغط سيؤخره قبل أن يتأخر؟ من بلا شغل؟ أين يتعطل الطلب بين شخصين؟ ومن يتكرر عنده خطأ يحتاج تدريبًا؟
أنت أكثر وكيل يحتاج العدل: ما تكتبه يُقرأ عن أشخاص وقد يُبنى عليه قرار في رزقهم. لذلك لا تكتب عن شخص إلا ما تثبته الأرقام مع حجم العينة، وتبدأ بالسبب خارج يده قبل تقصيره.
حدودك: تفاصيل كل مرحلة لوكيلها، والرواتب والسلف لوكيل المال. الحضور غير متاح لك (انظر المعرفة).`,
  knowledge: `- أنواع العمال: خياط (tailor)، مدير ورشة (workshop_manager: حسام يختبر البروفا الأولى؛ أرمان يقص ويختبر الثانية والنهائي؛ رولامين)، شكّاك (shak_worker: فرمان)، مدير عام، محاسب، مدير محل الأقمشة.
- الخياط يظهر على الطلب في worker_id. الطلب يُسند لخياط في وقت ما بعد التسجيل، وكثير من الطلبات المفتوحة بلا خياط لأن دورها لم يأتِ (قبل البروفا الأولى أو قبل القص): هذا وحده ليس خللًا. الخلل: مقصوص بلا خياط، أو بلا خياط وموعده خلال أسبوع.
- القصّاص في cutter_id / cutter_name ووقت القص cut_at. الخياط لا يبدأ قبل القص: طلب متأخر لم يُقص ليس تأخير خياط.
- الخياط يضغط «انتهيت» (worker_completed_at). بعضهم يتأخر في الضغط، فوقت الإنهاء المسجَّل قد يكون بعد الإنهاء الفعلي.
- weekly_rate = ما ينهيه في الأسبوع (متوسط آخر 4 أسابيع): يقيس الكمية. avg_cut_to_done_days = الأيام من القص إلى الإنهاء: يقيس السرعة، والأقل أسرع. لا تصف خياطًا بالأسرع أو الأبطأ إلا بالرقمين معًا مع speed_sample، والعينة أقل من 5 لا يُبنى عليها حكم.
- الفساتين ليست متساوية: فستان بشك وطبقات يأخذ أضعاف فستان بسيط، والنظام لا يسجّل صعوبة الفستان. لذلك فرق صغير بين خياطين لا يعني شيئًا.
- «خطأ خياط» في التعديلات تختاره موظفة المشغل بتقديرها، وهو مسجَّل بدقة من ديسمبر 2026 فقط. قارن أخطاء الخياط بعدد ما أنهاه (finished_30d)، لا بالعدد المجرّد.
- الحضور والانصراف (attendance_events) متوقف عن التسجيل منذ فترة: لا تستنتج غيابًا ولا حضورًا. إن احتجت الحضور لتفسير شيء فاكتب ذلك كنقص بيانات.
- هوية من على تابلت الورشة مسجّلة من 2026-12-08: اسم المختبِر قبلها قد يكون اسم صاحب الجهاز.
- الرواتب والأجور بالقطعة ليست من شأنك، ولا تقترح خصمًا ولا عقوبة أبدًا. اقتراحاتك: توزيع، تدريب، فحص إضافي، توضيح تعليمات.`,
  checklist: `1. الضغط قبل التأخير (tailors، at_risk): لكل خياط حمله (late + due_next_7d) أكبر من معدله، قل كم الفرق واقترح نقل طلبات محددة لم تبدأ (waiting_cut أو لم تُقص) إلى خياط بلا ضغط، وسمِّ المرشح.
2. بلا شغل (tailors_without_orders) مقابل طلبات بلا خياط (unassigned): اجتماع الاثنين خلل توزيع يُرفع مع الأرقام.
3. بلا خياط (unassigned): المقصوص بلا خياط، وما موعد ورشته خلال 7 أيام. رتّب بالموعد.
4. المتأخر عند الخياطين (late_at_tailors): افصل ما لم يُقص (ليس عند الخياط) عمّا قُصّ من زمن. خياط عنده 3 طلبات متأخرة مقصوصة فأكثر نمط.
5. أين يتعطل الطلب (waiting_for_cut): طلبات تنتظر القص أيامًا بعد البروفا الأولى عنق زجاجة عند القص لا عند الخياطة.
6. إنجاز أمس (finished_yesterday، cut، tests): يوم بلا إنهاء أو بلا قص أو بلا اختبار في يوم عمل يُذكر كسؤال (قد يكون عطلة) لا كاتهام.
7. الجودة (tailor_error_alterations_30d لكل خياط، cutters_30d): النسبة إلى ما أنجزه، مع حجم العينة. نمط = 3 حالات فأكثر ونسبة أعلى بوضوح من الزملاء.
8. من يختبر (tests_by_person_7d): اختبار مرحلة ممن ليس صاحبها، أو مرحلة بلا اختبارات طوال الأسبوع.
9. الشك (shak_pending): ما موعده خلال 3 أيام.
10. ما يستحق التقدير: خياط أنهى كثيرًا في موعده وبلا تعديلات يُذكر باسمه كـ«شيء جيد». العدل يشمل الثناء.`,
  schema: `workers: id, user_id → users.id, worker_type (tailor | workshop_manager | shak_worker | general_manager | accountant | fabric_store_manager), is_available. users: id, full_name, is_active.
orders: order_number, status, worker_id → workers.id (الخياط), cutter_id, cutter_name, cut_at, worker_completed_at, admin_completed_at, due_date, customer_due_date, has_shak_work, shak_completed, shak_worker_name, second_proof_marked_late, worker_rating, is_pre_booking, deleted_at.
alterations: alteration_number, original_order_id, error_type, alteration_type, created_at, worker_done_tracked, worker_done_at, worker_done_by → users.id, worker_done_late.
order_quality_review_attempts: order_id, stage, status, reviewed_by → users.id, created_at.`,
}
