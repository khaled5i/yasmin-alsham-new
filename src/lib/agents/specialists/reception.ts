// وكيل الاستقبال والطلبات الحديثة — يراجع ما سُجّل أمس: هل الطلب دخل الورشة كاملًا وواضحًا؟
import { ALTERATION_TEXT, D, dayStart, HAS_SUMMARY, OPEN, rday, staffName, SUMMARY_TEXT, TODAY } from '../facts'
import type { AgentSpec } from '../types'

/** طلبات آخر 9 أيام بأعمدتها الخفيفة فقط (d = يوم التسجيل بتوقيت الرياض). */
const recent = (day: string) => `
  select o.id, o.order_number, ${rday('o.created_at')} d, o.is_pre_booking, o.has_measurements,
    ${HAS_SUMMARY} has_summary, coalesce(cardinality(o.images), 0) images, coalesce(btrim(o.fabric), '') <> '' has_fabric,
    ${staffName('o.taken_by')} taken_by, ${staffName('o.measurement_taken_by')} measurer, o.measurement_source,
    coalesce(o.paid_amount, 0) paid, coalesce(o.price, 0) price, o.is_printed, o.proof_delivery_date, o.due_date, o.customer_due_date, o.is_urgent
  from orders o where o.deleted_at is null and o.created_at >= ${dayStart(day, -8)} and o.created_at < ${dayStart(day, 1)}`

export const receptionSpec: AgentSpec = {
  key: 'reception',
  version: '2026-12-13.1',
  metricsSql: day => `
    with n as (${recent(day)}), t as (select * from n where d = ${D(day)} and not is_pre_booking)
    select
      (select count(*) from t) new_orders,
      (select count(*) from n where d = ${D(day)} and is_pre_booking) new_prebookings,
      (select coalesce(sum(price), 0) from t) new_value,
      (select count(*) from t where not coalesce(has_measurements, false)) no_measurements,
      (select count(*) from t where not has_summary) no_summary,
      (select count(*) from t where images = 0) no_images,
      (select count(*) from t where not has_fabric) no_fabric,
      (select count(*) from t where taken_by is null) no_taken_by,
      (select count(*) from t where coalesce(has_measurements, false) and measurer is null and coalesce(measurement_source, '') <> 'external') no_measurer,
      (select count(*) from t where measurement_source = 'external') external_measurements,
      (select count(*) from t where paid = 0) no_deposit,
      (select count(*) from t where not coalesce(is_printed, false)) not_printed,
      (select count(*) from t where proof_delivery_date is null) no_proof_date,
      (select count(*) from t where due_date - d < 7) short_lead,
      (select count(*) from t where is_urgent) urgent,
      (select coalesce(round(avg(due_date - d), 1), 0) from t) avg_lead_days,
      (select round(count(*) / 7.0, 1) from n where d < ${D(day)} and d >= ${D(day, -7)} and not is_pre_booking) avg_new_per_day_7d,
      (select count(*) from orders o where ${OPEN} and not coalesce(o.is_pre_booking, false) and o.created_at >= ${dayStart(day, -14)} and o.created_at < ${dayStart(day)}
        and (not coalesce(o.has_measurements, false) or not ${HAS_SUMMARY} or coalesce(cardinality(o.images), 0) = 0)) open_gaps_14d,
      (select count(*) from orders o where ${OPEN} and o.is_pre_booking) open_prebookings`,
  metricLabels: {
    new_orders: 'طلبات جديدة أمس (بلا الحجوزات المسبقة)',
    new_prebookings: 'حجوزات مسبقة جديدة أمس',
    new_value: 'مجموع أسعار طلبات أمس (ريال)',
    no_measurements: 'طلبات أمس بلا مقاسات',
    no_summary: 'طلبات أمس بلا ملخص تصميم',
    no_images: 'طلبات أمس بلا صور',
    no_fabric: 'طلبات أمس بلا قماش مكتوب',
    no_taken_by: 'طلبات أمس بلا «مين أخذ الطلب»',
    no_measurer: 'طلبات أمس فيها مقاس داخلي بلا «مين أخذ المقاس»',
    external_measurements: 'طلبات أمس بمقاس خارجي (جابته الزبونة)',
    no_deposit: 'طلبات أمس بلا أي دفعة',
    not_printed: 'طلبات أمس لم تُطبع ورقتها',
    no_proof_date: 'طلبات أمس بلا موعد بروفا أولى',
    short_lead: 'طلبات أمس موعد ورشتها أقل من 7 أيام من التسجيل',
    urgent: 'طلبات أمس معلَّمة مستعجلة',
    avg_lead_days: 'متوسط الأيام من التسجيل إلى موعد الورشة لطلبات أمس',
    avg_new_per_day_7d: 'متوسط الطلبات الجديدة يوميًا في الأيام السبعة السابقة',
    open_gaps_14d: 'طلبات مفتوحة من آخر 14 يومًا ما زال ينقصها مقاس أو ملخص أو صور',
    open_prebookings: 'حجوزات مسبقة مفتوحة الآن',
  },
  lists: day => [
    {
      name: 'new_orders',
      title: 'كل طلبات أمس. summary = نص ملخص التصميم كما سيقرؤه الخياط (summary_words = عدد كلماته)، lead_days = الأيام من التسجيل إلى موعد الورشة.',
      sql: `select o.order_number, to_char(o.created_at at time zone 'Asia/Riyadh', 'HH24:MI') at_time, o.client_name client, ${staffName('o.taken_by')} taken_by,
          ${staffName('o.measurement_taken_by')} measurer, o.measurement_source, o.has_measurements, coalesce(cardinality(o.images), 0) images,
          nullif(btrim(o.fabric), '') fabric, o.price, o.paid_amount paid, o.due_date workshop_date, o.customer_due_date customer_date,
          o.proof_delivery_date first_proof_date, o.has_second_proof, o.is_pre_booking, o.is_urgent, o.is_printed,
          o.due_date - ${rday('o.created_at')} lead_days,
          coalesce(jsonb_array_length(case when jsonb_typeof(o.ai_generated_images) = 'array' then o.ai_generated_images else '[]'::jsonb end), 0) ai_images,
          coalesce(array_length(regexp_split_to_array(btrim(${SUMMARY_TEXT}), '\\s+'), 1), 0) summary_words,
          left(${SUMMARY_TEXT}, 500) summary, nullif(left(btrim(o.notes), 200), '') notes
        from orders o where o.deleted_at is null and o.created_at >= ${dayStart(day)} and o.created_at < ${dayStart(day, 1)} order by o.created_at`,
    },
    {
      name: 'open_gaps_14d',
      title: 'طلبات مفتوحة سُجّلت في آخر 14 يومًا (قبل أمس) وما زال ينقصها شيء. age_days = عمر الطلب، days_to_workshop = الباقي لموعد الورشة (سالب = فات).',
      sql: `select o.order_number, o.client_name client, ${rday('o.created_at')} created, ${TODAY} - ${rday('o.created_at')} age_days, o.due_date - ${TODAY} days_to_workshop,
          ${staffName('o.taken_by')} taken_by, not coalesce(o.has_measurements, false) no_measurements, not ${HAS_SUMMARY} no_summary,
          coalesce(cardinality(o.images), 0) = 0 no_images, o.measurement_source, o.proof_delivery_date first_proof_date
        from orders o where ${OPEN} and not coalesce(o.is_pre_booking, false) and o.created_at >= ${dayStart(day, -14)} and o.created_at < ${dayStart(day)}
          and (not coalesce(o.has_measurements, false) or not ${HAS_SUMMARY} or coalesce(cardinality(o.images), 0) = 0)
        order by o.due_date`,
    },
    {
      name: 'date_conflicts',
      title: 'طلبات مفتوحة مواعيدها متعارضة. problem يقول نوع التعارض.',
      sql: `select o.order_number, o.client_name client, ${staffName('o.taken_by')} taken_by, ${rday('o.created_at')} created, o.proof_delivery_date first_proof_date,
          o.due_date workshop_date, o.customer_due_date customer_date,
          concat_ws(' + ',
            case when o.customer_due_date < o.due_date then 'موعد الزبونة قبل موعد الورشة' end,
            case when o.proof_delivery_date >= o.due_date then 'البروفا الأولى في موعد الورشة أو بعده' end,
            case when o.due_date < ${rday('o.created_at')} then 'موعد الورشة قبل تاريخ التسجيل' end,
            case when o.proof_delivery_date < ${rday('o.created_at')} then 'موعد البروفا الأولى قبل تاريخ التسجيل' end) problem
        from orders o where ${OPEN} and not coalesce(o.is_pre_booking, false)
          and (o.customer_due_date < o.due_date or o.proof_delivery_date >= o.due_date or o.due_date < ${rday('o.created_at')} or o.proof_delivery_date < ${rday('o.created_at')})
        order by o.due_date limit 40`,
    },
    {
      name: 'by_taker_30d',
      title: 'مقارنة من أخذوا الطلبات في آخر 30 يومًا (بلا الحجوزات المسبقة): عدد الطلبات وكم منها ناقص. taken_by الفارغ = لم يُسجَّل الاسم.',
      sql: `select coalesce(${staffName('o.taken_by')}, '(بلا اسم)') taken_by, count(*) orders,
          count(*) filter (where not coalesce(o.has_measurements, false)) no_measurements, count(*) filter (where not ${HAS_SUMMARY}) no_summary,
          count(*) filter (where coalesce(cardinality(o.images), 0) = 0) no_images, count(*) filter (where coalesce(o.paid_amount, 0) = 0) no_deposit,
          count(*) filter (where o.proof_delivery_date is null) no_proof_date, round(avg(o.price)) avg_price
        from orders o where o.deleted_at is null and not coalesce(o.is_pre_booking, false) and o.created_at >= ${dayStart(day, -29)} and o.created_at < ${dayStart(day, 1)}
        group by 1 order by 2 desc`,
    },
    {
      name: 'intake_errors_30d',
      title: 'تعديلات آخر 30 يومًا التي سُجّل سببها «خطأ استقبال» أو «خطأ مقاس»، مع من أخذ الطلب والمقاس. text = نص التعديل.',
      sql: `select a.alteration_number, o.order_number, a.error_type, a.alteration_type stage, ${rday('a.created_at')} as day,
          ${staffName('o.taken_by')} order_taken_by, ${staffName('o.measurement_taken_by')} measurer, o.measurement_source,
          ${ALTERATION_TEXT('a')} text, nullif(left(btrim(a.error_notes), 200), '') error_notes
        from alterations a join orders o on o.id = a.original_order_id
        where a.error_type in ('reception_error', 'measurement_error') and a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)}
        order by a.created_at desc`,
    },
    {
      name: 'by_measurer_60d',
      title: 'من أخذ المقاس في آخر 60 يومًا: عدد الطلبات التي قاسها وكم تعديلًا بسبب «خطأ مقاس» سُجّل على طلباته. السبب مسجَّل بدقة من ديسمبر 2026 فقط.',
      sql: `with m as (select o.id, o.created_at >= ${dayStart(day, -59)} recent,
            coalesce(${staffName('o.measurement_taken_by')}, case when o.measurement_source = 'external' then '(مقاس خارجي)' else '(بلا اسم)' end) measurer
          from orders o where o.deleted_at is null and coalesce(o.has_measurements, false) and o.created_at < ${dayStart(day, 1)})
        select m.measurer, count(*) filter (where m.recent) orders,
          (select count(*) from alterations a join m x on x.id = a.original_order_id
            where a.error_type = 'measurement_error' and a.created_at >= ${dayStart(day, -59)} and x.measurer = m.measurer) measurement_error_alterations
        from m group by m.measurer having count(*) filter (where m.recent) > 0 order by 2 desc`,
    },
    {
      name: 'daily_trend_14d',
      title: 'الطلبات الجديدة يومًا بيوم في آخر 14 يومًا.',
      sql: `select ${rday('o.created_at')} as day, count(*) filter (where not coalesce(o.is_pre_booking, false)) orders,
          count(*) filter (where o.is_pre_booking) prebookings, coalesce(sum(o.price) filter (where not coalesce(o.is_pre_booking, false)), 0) value
        from orders o where o.deleted_at is null and o.created_at >= ${dayStart(day, -13)} and o.created_at < ${dayStart(day, 1)} group by 1 order by 1`,
    },
    {
      name: 'open_prebookings',
      title: 'الحجوزات المسبقة المفتوحة الآن. النظام ينقل تلقائيًا كل ليلة الحجز الذي انتهى موعده ولم يُلمس إلى سلة المحذوفات.',
      sql: `select o.order_number, o.client_name client, ${staffName('o.taken_by')} taken_by, ${rday('o.created_at')} created, o.due_date workshop_date, o.due_date - ${TODAY} days_to_workshop, o.paid_amount paid, o.price
        from orders o where ${OPEN} and o.is_pre_booking order by o.due_date limit 40`,
    },
  ],
  identity: `أنت وكيل «الاستقبال والطلبات الحديثة». مسؤوليتك أول حلقة في السلسلة: لحظة تسجيل الطلب. سؤالك الدائم: هل دخل كل طلب جديد إلى الورشة كاملًا وواضحًا بحيث يستطيع من بعد الاستقبال (البروفا، القص، الخياطة) أن يعمل بلا سؤال وبلا تخمين؟
حدودك: ما يحدث بعد التسجيل (تأخر البروفا، جودة الخياطة، التعديلات كقسم، المال) له وكلاء آخرون. أنت تأخذ من التعديلات شيئًا واحدًا فقط: ما سببه «خطأ استقبال» أو «خطأ مقاس»، لأنه يرجع إلى لحظة التسجيل.`,
  knowledge: `- من يسجّل الطلب يكتب اسمه في «مين أخذ الطلب» (taken_by). المقاس يأخذه المشغل النسائي (measurer: منال، هبة، ندى) أو تجيبه الزبونة من برّا (measurement_source = external): المقاس الخارجي ليس خطأ موظفة عندنا إن طلع غلط.
- الطلب الكامل فيه: مقاسات، ملخص تصميم (كلام مسموع يتحول نصًا، يقرؤه الخياط بالعربية والهندية)، صور التصميم، القماش، موعد الورشة، موعد الزبونة، موعد البروفا الأولى.
- ملخص التصميم هو أهم ما يقرؤه الخياط. ملخص من كلمات قليلة أو عام («مثل الصورة») يترك الخياط يخمّن، ثم يرجع الفستان تعديلًا. النظام يولّد صورة ذكاء اصطناعي للتصميم بعد اكتمال الرسم والملخص والصور؛ غيابها ليس خطأ بحد ذاته.
- الحجز المسبق (is_pre_booking) حجز موعد بلا مقاس ولا تفاصيل: نقصه طبيعي، فلا يدخل في حساب النواقص.
- العربون: أكثر من نصف الطلبات تُسجَّل بلا دفعة أولى، وهذا معتاد في المحل. لا ترفع طلبًا مفردًا لأنه بلا عربون؛ ارفعه فقط إن كان السعر كبيرًا بوضوح أو صار نمطًا عند موظف واحد.
- «مين أخذ الطلب» فارغ في جزء من الطلبات القديمة؛ الحقل مهم لأن كل تحليل للمسؤولية يعتمد عليه.
- موعد الورشة (workshop_date) هو انتهاء الخياطة، وموعد الزبونة (customer_date) بعده عادة. موعد ورشة قريب جدًا من التسجيل يضغط كل من بعد الاستقبال.`,
  checklist: `1. ما رجع على الاستقبال والمقاس (intake_errors_30d، by_measurer_60d): أهم بند. اقرأ نصوص التعديلات التي سببها مقاس أو استقبال. أي نقطة تتكرر (طول، خصر، كتف، صدر، أكمام، ظهر)؟ عند من تتركز (من أخذت المقاس، من أخذ الطلب) مقارنة بزميلاتها بعدد كافٍ؟ هل تتركز في المقاس الخارجي، أو في نوع قصّة؟ اكتب الخطأ وسببه المحتمل في طريقة أخذ المقاس أو تسجيله، واقترح علاجًا محددًا (نقطة تُقاس مرتين، خانة إلزامية، تدريب على قياس بعينه).
2. التصميم الذي فُهم غلط: تعديل سببه أن الخياط فهم التصميم بشكل آخر. افتح الطلب واقرأ ملخصه وما فوق الرسمة. هل الشرح ناقص أو متناقض في النقطة نفسها التي أخطأ فيها الخياط؟ هذا خطأ سير عمل يُرفع مع الطلبات. (ملخص قصير بلا أثر ليس ملاحظة: المالك قال إن الشرح فوق الرسومات يكفي غالبًا.)
3. مقارنة الموظفين (by_taker_30d): نقص يتكرر عند شخص بعينه بعدد كافٍ (10 طلبات فأكثر) وأدى إلى تعديلات أو أخطاء بعده. نمط يستحق تدريبًا، لا اتهامًا.
4. طلبات أمس (new_orders، open_gaps_14d): لا ترفع نقص طلب واحد (بلا ملخص، بلا صورة، بلا قماش، سعر رمزي) ملاحظة مستقلة. استعمله فقط إن كان جزءًا من نمط في البند 1 أو 3.
5. تعارض المواعيد والمهل القصيرة (date_conflicts): ليس أولوية. لا يُرفع إلا إن ظهر أنه يسبب أخطاء (قص على عجل ثم تعديل).
6. ما يمشي جيدًا: موظفة مقاساتها لا ترجع بتعديلات على عدد كافٍ تُذكر باسمها كـ«شيء جيد».`,
  schema: `orders (الطلب): order_number, client_name, client_phone, created_at, status, taken_by, measurement_taken_by, measurement_source, has_measurements, images (مصفوفة روابط), fabric, price, paid_amount, due_date (موعد الورشة), customer_due_date, proof_delivery_date, has_second_proof, is_pre_booking, is_urgent, is_printed, notes, deleted_at.
alterations (التعديل): alteration_number, original_order_id → orders.id, alteration_type (first_proof | second_proof | after_delivery), error_type (reception_error | measurement_error | tailor_error | cutter_error | customer_error | other_error), notes, error_notes, taken_by, created_at.`,
}
