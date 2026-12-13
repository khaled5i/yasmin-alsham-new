// وكيل قسم التعديلات — كل ما يرجع من فساتين: كم، لماذا، على من يتكرر، وهل يُسجَّل بما يكفي ليُنفَّذ صح.
import { ALTERATION_TEXT, dayStart, rday, staffName, TODAY } from '../facts'
import type { AgentSpec } from '../types'

/** التعديل بلا أي نص مكتوب أو مفرَّغ من الصوت. */
const NO_TEXT = (alias: string) => `coalesce(${ALTERATION_TEXT(alias)}, '') = ''`
const TAILOR = `(select u.full_name from workers w join users u on u.id = w.user_id where w.id = o.worker_id)`
const CUTTER = `coalesce(nullif(btrim(o.cutter_name), ''), (select u.full_name from workers w join users u on u.id = w.user_id where w.id = o.cutter_id))`
const IN_DAY = (day: string) => `a.created_at >= ${dayStart(day)} and a.created_at < ${dayStart(day, 1)}`
const IN_30D = (day: string) => `a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)}`

export const alterationsSpec: AgentSpec = {
  key: 'alterations',
  version: '2026-12-13.1',
  metricsSql: day => `
    select
      (select count(*) from alterations a where ${IN_DAY(day)}) total,
      (select count(*) from alterations a where ${IN_DAY(day)} and a.alteration_type = 'first_proof') first_proof,
      (select count(*) from alterations a where ${IN_DAY(day)} and a.alteration_type = 'second_proof') second_proof,
      (select count(*) from alterations a where ${IN_DAY(day)} and a.alteration_type = 'after_delivery') after_delivery,
      (select count(*) from alterations a where ${IN_DAY(day)} and a.error_type = 'tailor_error') tailor_error,
      (select count(*) from alterations a where ${IN_DAY(day)} and a.error_type = 'cutter_error') cutter_error,
      (select count(*) from alterations a where ${IN_DAY(day)} and a.error_type = 'measurement_error') measurement_error,
      (select count(*) from alterations a where ${IN_DAY(day)} and a.error_type = 'reception_error') reception_error,
      (select count(*) from alterations a where ${IN_DAY(day)} and a.error_type = 'customer_error') customer_error,
      (select count(*) from alterations a where ${IN_DAY(day)} and (a.error_type is null or a.error_type = 'other_error')) no_clear_reason,
      (select count(*) from alterations a where ${IN_DAY(day)} and ${NO_TEXT('a')}) no_text,
      (select count(*) from alterations a where ${IN_DAY(day)} and ${staffName('a.taken_by')} is null) no_recorder,
      (select count(*) from alterations a where ${IN_DAY(day)} and a.original_order_id is null) without_order,
      (select round(count(*) / 7.0, 1) from alterations a where a.created_at >= ${dayStart(day, -7)} and a.created_at < ${dayStart(day)}) avg_per_day_prev_7d,
      (select count(*) from alterations a where ${IN_30D(day)}) total_30d,
      (select count(*) from alterations a where a.created_at >= ${dayStart(day, -59)} and a.created_at < ${dayStart(day, -29)}) total_prev_30d,
      (select count(*) from alterations a where ${IN_30D(day)} and a.error_type in ('tailor_error', 'cutter_error', 'measurement_error', 'reception_error')) internal_error_30d,
      (select count(*) from (select a.original_order_id from alterations a where a.original_order_id is not null group by 1 having count(*) >= 3 and max(a.created_at) >= ${dayStart(day, -29)}) r) orders_with_3plus_alterations,
      (select count(*) from alterations a where a.worker_done_tracked and a.worker_done_at is null and a.created_at < now() - interval '48 hours') tracked_open_over_48h,
      (select count(*) from alterations a where a.worker_done_at >= ${dayStart(day)} and a.worker_done_at < ${dayStart(day, 1)}) worker_done,
      (select count(*) from orders o where o.deleted_at is null and o.created_at >= ${dayStart(day, -29)} and o.created_at < ${dayStart(day, 1)} and not coalesce(o.is_pre_booking, false)) new_orders_30d`,
  metricLabels: {
    total: 'تعديلات سُجّلت أمس',
    first_proof: 'منها بعد البروفا الأولى',
    second_proof: 'منها بعد البروفا الثانية',
    after_delivery: 'منها بعد التسليم',
    tailor_error: 'سببها خطأ خياط',
    cutter_error: 'سببها خطأ قص',
    measurement_error: 'سببها خطأ مقاس',
    reception_error: 'سببها خطأ استقبال',
    customer_error: 'سببها الزبونة (غيّرت رأيها أو تغيّر جسمها)',
    no_clear_reason: 'بلا سبب واضح (فارغ أو «خطأ آخر»)',
    no_text: 'تعديلات أمس بلا أي نص (لا مكتوب ولا صوت مفرَّغ)',
    no_recorder: 'تعديلات أمس بلا «مين أخذ التعديل»',
    without_order: 'تعديلات أمس غير مربوطة بطلب (فستان من برّا)',
    avg_per_day_prev_7d: 'متوسط التعديلات يوميًا في الأيام السبعة السابقة',
    total_30d: 'تعديلات آخر 30 يومًا',
    total_prev_30d: 'تعديلات الـ 30 يومًا التي قبلها',
    internal_error_30d: 'تعديلات آخر 30 يومًا بسبب خطأ داخلي (خياط، قص، مقاس، استقبال)',
    orders_with_3plus_alterations: 'طلبات عليها 3 تعديلات فأكثر وآخرها في آخر 30 يومًا',
    tracked_open_over_48h: 'تعديلات متابَعة لم يضغط العامل «انتهى التعديل» منذ أكثر من 48 ساعة',
    worker_done: 'تعديلات ضغط العامل «انتهى» عليها أمس',
    new_orders_30d: 'طلبات جديدة في آخر 30 يومًا (للمقارنة)',
  },
  lists: day => [
    {
      name: 'yesterday',
      title: 'كل تعديلات أمس. stage = متى رجع الفستان؛ text = نص التعديل كما سيقرؤه العامل؛ on_order = كم تعديلًا على نفس الطلب حتى الآن.',
      sql: `select a.alteration_number, o.order_number, to_char(a.created_at at time zone 'Asia/Riyadh', 'HH24:MI') at_time, a.alteration_type stage, a.error_type,
          ${staffName('a.taken_by')} recorded_by, ${TAILOR} tailor, ${CUTTER} cutter, ${staffName('o.measurement_taken_by')} measurer, o.measurement_source,
          ${ALTERATION_TEXT('a')} text, nullif(left(btrim(a.error_notes), 200), '') error_notes, a.alteration_due_date due,
          (select count(*) from alterations x where x.original_order_id = a.original_order_id) on_order, o.customer_due_date - ${TODAY} days_to_customer
        from alterations a left join orders o on o.id = a.original_order_id where ${IN_DAY(day)} order by a.created_at`,
    },
    {
      name: 'by_stage_and_reason_30d',
      title: 'تعديلات آخر 30 يومًا حسب المرحلة والسبب، مع الـ 30 التي قبلها. السبب مسجَّل بدقة من ديسمبر 2026 فقط (قبله أغلبه other_error): لا تقارن الأسباب عبر هذا التاريخ.',
      sql: `select a.alteration_type stage, coalesce(a.error_type, '(بلا سبب)') error_type,
          count(*) filter (where a.created_at >= ${dayStart(day, -29)}) last_30d, count(*) filter (where a.created_at < ${dayStart(day, -29)}) previous_30d
        from alterations a where a.created_at >= ${dayStart(day, -59)} and a.created_at < ${dayStart(day, 1)} group by 1, 2 order by 1, 3 desc`,
    },
    {
      name: 'by_tailor_30d',
      title: 'أخطاء الخياطة حسب خياط الطلب في آخر 30 يومًا، مقابل عدد ما أنهاه من فساتين في نفس الفترة. finished أقل من 8 = عينة صغيرة لا يُبنى عليها حكم.',
      sql: `with e as (select o.worker_id, count(*) errors, string_agg(a.alteration_number, '، ' order by a.created_at desc) numbers
            from alterations a join orders o on o.id = a.original_order_id where a.error_type = 'tailor_error' and ${IN_30D(day)} and o.worker_id is not null group by 1),
          f as (select o.worker_id, count(*) finished from orders o where o.worker_completed_at >= ${dayStart(day, -29)} and o.worker_completed_at < ${dayStart(day, 1)} and o.worker_id is not null group by 1)
        select u.full_name tailor, coalesce(e.errors, 0) tailor_error_alterations, coalesce(f.finished, 0) finished, left(e.numbers, 200) alteration_numbers
        from workers w join users u on u.id = w.user_id left join e on e.worker_id = w.id left join f on f.worker_id = w.id
        where coalesce(e.errors, 0) + coalesce(f.finished, 0) > 0 order by 2 desc, 3 desc`,
    },
    {
      name: 'by_cutter_30d',
      title: 'أخطاء القص حسب القصّاص في آخر 30 يومًا، مقابل عدد ما قصّه في نفس الفترة.',
      sql: `with c as (select o.id, coalesce(${CUTTER}, '(غير مسجَّل)') cutter, o.cut_at from orders o where o.cut_at is not null)
        select c.cutter, count(*) filter (where c.cut_at >= ${dayStart(day, -29)} and c.cut_at < ${dayStart(day, 1)}) cut_orders,
          (select count(*) from alterations a join c x on x.id = a.original_order_id where a.error_type = 'cutter_error' and ${IN_30D(day)} and x.cutter = c.cutter) cutter_error_alterations
        from c group by c.cutter having count(*) filter (where c.cut_at >= ${dayStart(day, -29)}) > 0 order by 3 desc`,
    },
    {
      name: 'by_recorder_30d',
      title: 'من سجّل التعديلات في آخر 30 يومًا وجودة تسجيله: كم بلا نص، كم بلا سبب واضح.',
      sql: `select coalesce(${staffName('a.taken_by')}, '(بلا اسم)') recorded_by, count(*) alterations, count(*) filter (where ${NO_TEXT('a')}) no_text,
          count(*) filter (where a.error_type is null or a.error_type = 'other_error') no_clear_reason, count(*) filter (where a.error_type = 'customer_error') customer_error
        from alterations a where ${IN_30D(day)} group by 1 order by 2 desc`,
    },
    {
      name: 'repeat_orders',
      title: 'طلبات عليها 3 تعديلات فأكثر وآخرها في آخر 30 يومًا: الفستان يرجع ولا ينحل. reasons = أسباب التعديلات بالترتيب.',
      sql: `select o.order_number, o.client_name client, ${TAILOR} tailor, count(*) alterations, string_agg(a.alteration_type || ':' || coalesce(a.error_type, '?'), '، ' order by a.created_at) reasons,
          min(${rday('a.created_at')}) first_day, max(${rday('a.created_at')}) last_day, o.status, o.customer_due_date customer_date
        from alterations a join orders o on o.id = a.original_order_id group by o.id, o.order_number, o.client_name, o.worker_id, o.status, o.customer_due_date
        having count(*) >= 3 and max(a.created_at) >= ${dayStart(day, -29)} order by 4 desc, 7 desc limit 30`,
    },
    {
      name: 'tracked_open',
      title: 'تعديلات متابَعة لم يضغط العامل «انتهى التعديل» عليها بعد (المتابعة بدأت 2026-12-08). hours_open = منذ كم ساعة.',
      sql: `select a.alteration_number, o.order_number, a.alteration_type stage, round(extract(epoch from now() - a.created_at) / 3600) hours_open, ${TAILOR} tailor,
          a.alteration_due_date due, o.customer_due_date - ${TODAY} days_to_customer, left(${ALTERATION_TEXT('a')}, 200) text
        from alterations a left join orders o on o.id = a.original_order_id where a.worker_done_tracked and a.worker_done_at is null order by a.created_at limit 50`,
    },
    {
      name: 'daily_trend_14d',
      title: 'التعديلات يومًا بيوم في آخر 14 يومًا حسب المرحلة.',
      sql: `select ${rday('a.created_at')} as day, count(*) total, count(*) filter (where a.alteration_type = 'first_proof') first_proof,
          count(*) filter (where a.alteration_type = 'second_proof') second_proof, count(*) filter (where a.alteration_type = 'after_delivery') after_delivery
        from alterations a where a.created_at >= ${dayStart(day, -13)} and a.created_at < ${dayStart(day, 1)} group by 1 order by 1`,
    },
  ],
  identity: `أنت وكيل «قسم التعديلات». التعديل هو المكان الذي تظهر فيه كل أخطاء السلسلة: مقاس غلط، قص غلط، خياطة غلط، ملخص ناقص. مسؤوليتك أن تقرأ التعديلات كلها كصورة واحدة: كم يرجع؟ لماذا؟ على من يتكرر؟ هل يُسجَّل التعديل بما يكفي ليُنفَّذ صح من أول مرة؟ وما الخطأ الذي لو انحل من جذره لاختفى أكبر عدد من التعديلات؟
حدودك: توقيت كل بروفا واختبارها لوكيلي البروفتين، وما بعد التسليم لوكيل الفستان النهائي. هم يرون تعديلات مرحلتهم؛ أنت ترى الأنماط عبر المراحل كلها. لا تكرر ما يخص مرحلة واحدة إلا إن كان جزءًا من نمط أوسع.`,
  knowledge: `- التعديل تسجّله موظفة المشغل النسائي (منال، هبة، ندى) بعد أن تجرّب الزبونة: نص مكتوب أو تسجيل صوتي يتحول نصًا (ويُترجم للهندية للعامل)، وتختار المرحلة (بعد البروفا الأولى، بعد الثانية، بعد التسليم) والسبب.
- الأسباب: tailor_error خطأ خياط، cutter_error خطأ قص، measurement_error خطأ مقاس، reception_error خطأ استقبال (معلومة ناقصة أو غلط عند التسجيل)، customer_error الزبونة غيّرت رأيها أو تغيّر جسمها، other_error.
- السبب تختاره الموظفة بتقديرها لحظة التسجيل: هو رأي أول لا حكم نهائي. قد تُنسب للخياط غلطة أصلها مقاس. لذلك اقرأ النص مع السبب، وإن تعارضا قل ذلك.
- حتى نهاية نوفمبر 2026 كان أغلب الأسباب «خطأ آخر»؛ الأسباب الدقيقة من ديسمبر 2026. أي مقارنة أسباب عبر هذا التاريخ خاطئة. عدد التعديلات الكلي موثوق دائمًا.
- حالة التعديل (status) وحالة دفعه ثابتتان في النظام ولا تعنيان شيئًا: لا تقل إن تعديلًا «معلّق» أو «غير مدفوع» منهما.
- متابعة إنجاز التعديل (ضغطة العامل «انتهى التعديل») بدأت 2026-12-08: ما قبلها بلا متابعة، وليس تأخيرًا.
- عدد التعديلات يُحسب من جدول التعديلات، لا من عدّاد الطلب (العدّاد غير دقيق).
- تعديل البروفا الأولى طبيعي إلى حد (هي بروفا)، وتعديل بعد البروفا الثانية أغلى، وبعد التسليم أغلاها. لا تعامل الثلاثة بنفس الوزن.
- تعديلات بلا طلب (without_order) فساتين من خارج المحل تُعدَّل بأجر: خدمة لا خلل.`,
  checklist: `1. الخطأ الذي يتكرر (تعديلات أمس + by_stage_and_reason_30d): أهم بند. اقرأ كل نص. صنّف بنفسك ما يتكرر بكلمات الخياطين (تضييق خصر، تقصير طول، أكمام، كتف، لوح الظهر، صدر، سحّاب، بطانة، شك). ثلاث مرات فأكثر لنفس النوع في يوم أو عشر في أسبوع نمط. لكل نمط: في أي مرحلة يقع، وما سببه الأرجح، وهل هو عند قسم أو شخص بعينه.
2. التركّز على عامل (by_tailor_30d، by_cutter_30d، by_recorder_30d): قارن النسبة لا العدد، واذكر حجم العينة. «النقطة الفلانية تتكرر عند الخياط الفلاني: 4 من 11» هو ما يريده المالك، بقواعد العدل. لا تسمِّ خياطًا من حالة واحدة.
3. التكرار على الطلب (repeat_orders، on_order): طلب يرجع للمرة الثانية أو الثالثة على نفس النقطة يعني أن الخطأ لم يُعالج من جذره. اقرأ تاريخه بأداة order_file قبل أن تقول لماذا.
4. النص مقابل السبب: تعديل نصه «تضييق من كل الجهات» وسببه «خطأ خياط» قد يكون مقاسًا؛ اذكر التعارض برقم التعديل وبثقة متوسطة. التسجيل الخاطئ للسبب يخفي الخطأ الحقيقي.
5. الجذر: اختم بالسؤال: ما السبب الواحد الذي لو انحل لاختفى أكبر عدد من التعديلات هذا الشهر؟ اقترح إجراءً محددًا له (تدريب على نقطة، فحص إضافي، خانة إلزامية).
6. الحجم والاتجاه (daily_trend_14d): أمس مقابل متوسط الأسبوع، وآخر 30 يومًا مقابل التي قبلها.
7. المتابعة (tracked_open): تعديل لم يُضغط «انتهى» ليس أولوية ولا يُرفع؛ والتعديل على طلب مسلَّم منتهٍ عمليًا.`,
  schema: `alterations: alteration_number, original_order_id → orders.id, worker_id, client_name, alteration_type (first_proof | second_proof | after_delivery), error_type, notes, error_notes, taken_by, alteration_due_date, created_at, worker_done_tracked, worker_done_at, worker_done_late, price, paid_amount. (status و payment_status ثابتان بلا معنى. لا تقرأ voice_transcriptions كاملًا: فيه ملفات صوت؛ استعمل alteration_details.)
orders: id, order_number, client_name, worker_id (الخياط), cutter_id, cutter_name, cut_at, worker_completed_at, measurement_taken_by, measurement_source, taken_by, customer_due_date, status, deleted_at.
workers: id, user_id, worker_type. users: id, full_name.`,
}
