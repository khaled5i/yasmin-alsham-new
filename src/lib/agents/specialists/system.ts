// وكيل صحة النظام والبيانات — الطباعة، الإشعارات، كمبيوتر المساعد، والبيانات المتناقضة داخل النظام نفسه.
import { D, dayStart, OPEN, rday, TODAY } from '../facts'
import type { AgentSpec } from '../types'

const IN_DAY = (column: string, day: string) => `${column} >= ${dayStart(day)} and ${column} < ${dayStart(day, 1)}`
const PRINT_FAILED = `p.status in ('unknown', 'error', 'failed')`
/** مهمة طباعة لم تنتهِ ولم تُلغَ ومضى عليها أكثر من 15 دقيقة. */
const PRINT_STUCK = `p.status not in ('done', 'cancelled', 'unknown', 'error', 'failed') and p.created_at < now() - interval '15 minutes'`
const LIVE = `o.deleted_at is null`

/** التناقضات: صف لكل طلب وكل نوع تناقض. الحديث فقط (آخر 60 يومًا) حتى لا يغرق الوكيل بتاريخ قديم معروف. */
const contradictions = (day: string) => `
  select * from (
    select 'مسلَّم بلا تاريخ تسليم' kind, o.order_number, o.client_name client, ${rday('o.updated_at')} as day from orders o where ${LIVE} and o.status = 'delivered' and o.delivery_date is null and o.updated_at >= ${dayStart(day, -59)}
    union all select 'مكتمل بلا وقت إنهاء', o.order_number, o.client_name, ${rday('o.updated_at')} from orders o where ${LIVE} and o.status = 'completed' and o.worker_completed_at is null and o.admin_completed_at is null
    union all select 'السعر ≠ المدفوع + المتبقي', o.order_number, o.client_name, ${rday('o.updated_at')} from orders o where ${LIVE} and not o.paid_off_system and abs(coalesce(o.price, 0) - coalesce(o.paid_amount, 0) - coalesce(o.remaining_amount, 0)) > 0.01 and o.updated_at >= ${dayStart(day, -59)}
    union all select 'حالة الدفع «مدفوع» وعليه متبقٍ', o.order_number, o.client_name, ${rday('o.updated_at')} from orders o where ${LIVE} and o.payment_status = 'paid' and coalesce(o.remaining_amount, 0) > 0.01 and o.updated_at >= ${dayStart(day, -59)}
    union all select 'حالة الدفع «غير مدفوع» وعليه مدفوع', o.order_number, o.client_name, ${rday('o.updated_at')} from orders o where ${LIVE} and o.payment_status = 'unpaid' and coalesce(o.paid_amount, 0) > 0.01 and o.updated_at >= ${dayStart(day, -59)}
    union all select 'المدفوع أكبر من السعر', o.order_number, o.client_name, ${rday('o.updated_at')} from orders o where ${LIVE} and coalesce(o.paid_amount, 0) > coalesce(o.price, 0) + 0.01 and o.updated_at >= ${dayStart(day, -59)}
    union all select 'مفتوح بلا موعد ورشة', o.order_number, o.client_name, ${rday('o.created_at')} from orders o where ${OPEN} and o.due_date is null
    union all select 'مقصوص بلا اسم قصّاص', o.order_number, o.client_name, ${rday('o.cut_at')} from orders o where ${LIVE} and o.cut_at is not null and o.cutter_id is null and coalesce(btrim(o.cutter_name), '') = '' and o.cut_at >= ${dayStart(day, -59)}
    union all select 'أنهاه الخياط وحالته ما زالت «جديد»', o.order_number, o.client_name, ${rday('o.worker_completed_at')} from orders o where ${LIVE} and o.status = 'pending' and o.worker_completed_at is not null
    union all select 'بروفا ثانية منتهية على طلب بلا بروفا ثانية', o.order_number, o.client_name, ${rday('o.updated_at')} from orders o where ${LIVE} and coalesce(o.second_proof_completed, false) and not coalesce(o.has_second_proof, false) and o.updated_at >= ${dayStart(day, -59)}
    union all select 'مفتوح منذ أكثر من 120 يومًا', o.order_number, o.client_name, ${rday('o.created_at')} from orders o where ${OPEN} and not coalesce(o.is_pre_booking, false) and o.created_at < now() - interval '120 days'
    union all select 'حجز مسبق فات موعده وما زال مفتوحًا', o.order_number, o.client_name, o.due_date from orders o where ${OPEN} and o.is_pre_booking and o.due_date < ${TODAY} - 2
    union all select 'مسلَّم قبل تاريخ تسجيله', o.order_number, o.client_name, o.delivery_date from orders o where ${LIVE} and o.delivery_date < ${rday('o.created_at')} and o.created_at >= ${dayStart(day, -59)}
    union all select 'رقم جوال الزبونة ناقص', o.order_number, o.client_name, ${rday('o.created_at')} from orders o where ${LIVE} and length(regexp_replace(coalesce(o.client_phone, ''), '\\D', '', 'g')) < 9 and o.created_at >= ${dayStart(day, -13)}
    union all select 'تعديل على طلب محذوف', a.alteration_number, a.client_name, ${rday('a.created_at')} from alterations a join orders o on o.id = a.original_order_id where o.deleted_at is not null and a.created_at >= ${dayStart(day, -59)}
  ) c`

export const systemSpec: AgentSpec = {
  key: 'system',
  version: '2026-12-13.1',
  everyDays: 2,
  noWhatsappCheck: true,
  metricsSql: day => [`
    select
      (select count(*) from print_jobs p where ${IN_DAY('p.created_at', day)}) print_jobs,
      (select count(*) from print_jobs p where ${IN_DAY('p.created_at', day)} and ${PRINT_FAILED}) print_failed,
      (select count(*) from print_jobs p where ${IN_DAY('p.created_at', day)} and p.attempt_count > 1) print_retried,
      (select count(*) from print_jobs p where ${PRINT_STUCK}) print_stuck_now,
      (select count(*) from print_jobs p where p.created_at >= ${dayStart(day, -6)} and p.created_at < ${dayStart(day, 1)} and ${PRINT_FAILED}) print_failed_7d,
      (select count(*) from orders o where ${OPEN} and not coalesce(o.is_pre_booking, false) and not coalesce(o.is_printed, false) and o.created_at < now() - interval '24 hours') open_orders_never_printed,
      (select round(extract(epoch from now() - max(b.last_seen)) / 60) from ai_bridge_status b) assistant_pc_minutes_since_seen,
      (select count(*) from ai_dress_jobs j where ${IN_DAY('j.created_at', day)}) dress_image_jobs,
      (select count(*) from ai_dress_jobs j where ${IN_DAY('j.created_at', day)} and j.status = 'failed') dress_image_failed,
      (select count(*) from ai_dress_jobs j where j.status in ('pending', 'processing') and j.created_at < now() - interval '30 minutes') dress_image_stuck_now,
      (select count(*) from assistant_messages m where ${IN_DAY('m.created_at', day)} and m.role = 'user') assistant_questions,
      (select count(*) from assistant_messages m where ${IN_DAY('m.created_at', day)} and m.status = 'failed' and coalesce(m.error, '') not like 'أوقفته%') assistant_failed,
      (select count(*) from assistant_daily_reports r where r.report_date > ${D(day, -7)} and r.status = 'failed') daily_reports_failed_7d,
      (select count(*) from assistant_daily_reports r where r.report_date = ${D(day)}) daily_report_exists,
      (select count(*) from assistant_reminders r where r.kind = 'alert' and r.status = 'active' and r.created_at < now() - interval '24 hours') alerts_open_over_24h,
      (select count(*) from assistant_reminders r where r.kind = 'alert' and ${IN_DAY('r.created_at', day)}) alerts_raised,
      (select count(*) from worker_reminder_log l where ${IN_DAY('l.created_at', day)}) worker_reminders_sent,
      (select count(*) from orders o where o.status = 'completed' and ${LIVE} and not coalesce(o.completion_notified, false) and coalesce(o.worker_completed_at, o.admin_completed_at) < now() - interval '24 hours'
        and coalesce(o.worker_completed_at, o.admin_completed_at) >= ${dayStart(day, -13)}) completed_not_notified_14d,
      (select count(*) from fabric_store_outbox x where x.status not in ('done', 'completed') and x.created_at < now() - interval '1 hour') store_outbox_stuck,
      (select count(*) from fabric_store_orders s where s.needs_review and s.deleted_at is null) store_orders_need_review,
      (select round(extract(epoch from now() - max(d.last_seen_at)) / 3600) from workshop_devices d where d.is_active and d.kind = 'workshop') workshop_tablet_hours_since_seen,
      (select count(*) from (select btrim(o.taken_by) from orders o where o.taken_by is not null and o.created_at >= ${dayStart(day, -59)} group by 1) t)
        - (select count(*) from (select replace(replace(btrim(o.taken_by), 'عبدالرحمن', 'عبد الرحمن'), 'هبه', 'هبة') from orders o where o.taken_by is not null and o.created_at >= ${dayStart(day, -59)} group by 1) t) name_spelling_duplicates,
      (select count(*) from (select o.order_number from orders o group by 1 having count(*) > 1) d) duplicate_order_numbers,
      (select count(*) from (select a.alteration_number from alterations a group by 1 having count(*) > 1) d) duplicate_alteration_numbers`,
    `with c as (${contradictions(day)}) select (select count(*) from c) contradictions, (select count(distinct c.kind) from c) contradiction_kinds`],
  metricLabels: {
    print_jobs: 'مهام طباعة أمس',
    print_failed: 'مهام طباعة أمس فشلت أو لم تُعرف نتيجتها',
    print_retried: 'مهام طباعة أمس احتاجت أكثر من محاولة',
    print_stuck_now: 'مهام طباعة عالقة الآن (لم تنتهِ منذ أكثر من 15 دقيقة)',
    print_failed_7d: 'مهام طباعة فشلت في آخر 7 أيام',
    open_orders_never_printed: 'طلبات مفتوحة عمرها أكثر من يوم ولم تُطبع ورقتها',
    assistant_pc_minutes_since_seen: 'دقائق منذ آخر إشارة من كمبيوتر المساعد',
    dress_image_jobs: 'صور فساتين بالذكاء الاصطناعي طُلبت أمس',
    dress_image_failed: 'منها فشلت',
    dress_image_stuck_now: 'صور عالقة الآن أكثر من 30 دقيقة',
    assistant_questions: 'أسئلة للمساعد أمس',
    assistant_failed: 'ردود المساعد التي فشلت أمس (غير ما أوقفه المدير بنفسه)',
    daily_reports_failed_7d: 'تقارير يومية فشلت في آخر 7 أيام',
    daily_report_exists: 'هل يوجد تقرير يومي ليوم أمس (1 = نعم)',
    alerts_open_over_24h: 'تنبيهات تلقائية مفتوحة منذ أكثر من 24 ساعة بلا معالجة',
    alerts_raised: 'تنبيهات تلقائية رُفعت أمس',
    worker_reminders_sent: 'تذكيرات أُرسلت للعمال أمس',
    completed_not_notified_14d: 'طلبات اكتملت في آخر 14 يومًا ولم يُعالج إشعار اكتمالها بعد 24 ساعة',
    store_outbox_stuck: 'مهام خلفية للمتجر الإلكتروني عالقة أكثر من ساعة',
    store_orders_need_review: 'طلبات متجر إلكتروني معلَّمة «تحتاج مراجعة»',
    workshop_tablet_hours_since_seen: 'ساعات منذ آخر ظهور لتابلت الورشة',
    contradictions: 'بيانات متناقضة (طلب × نوع تناقض)',
    contradiction_kinds: 'عدد أنواع التناقض الموجودة',
    name_spelling_duplicates: 'أسماء موظفين مكتوبة بأكثر من إملاء في «مين أخذ الطلب» (آخر 60 يومًا)',
    duplicate_order_numbers: 'أرقام طلبات مكررة',
    duplicate_alteration_numbers: 'أرقام تعديلات مكررة',
  },
  lists: day => [
    {
      name: 'print_problems_14d',
      title: 'مهام الطباعة التي فشلت أو علقت في آخر 14 يومًا. job_type = نوع الورقة؛ error = رسالة الخطأ؛ code = رمزه.',
      sql: `select to_char(p.created_at at time zone 'Asia/Riyadh', 'YYYY-MM-DD HH24:MI') at_time, p.branch, p.job_type, p.status, p.attempt_count attempts, p.last_error_code code, left(p.error_message, 160) error,
          round(extract(epoch from now() - p.created_at) / 3600) hours_ago
        from print_jobs p where p.created_at >= ${dayStart(day, -13)} and (${PRINT_FAILED} or (${PRINT_STUCK})) order by p.created_at desc limit 50`,
    },
    {
      name: 'print_by_type_7d',
      title: 'الطباعة في آخر 7 أيام حسب نوع الورقة: كم نجح وكم فشل وكم احتاج إعادة، ووسيط الثواني من الطلب إلى الطباعة.',
      sql: `select p.job_type, count(*) total, count(*) filter (where p.status = 'done') done, count(*) filter (where ${PRINT_FAILED}) failed, count(*) filter (where p.attempt_count > 1) retried,
          round((percentile_cont(0.5) within group (order by extract(epoch from p.printed_at - p.created_at)) filter (where p.printed_at is not null))::numeric) median_seconds_to_print
        from print_jobs p where p.created_at >= ${dayStart(day, -6)} and p.created_at < ${dayStart(day, 1)} group by 1 order by 2 desc`,
    },
    {
      name: 'contradictions',
      title: 'البيانات المتناقضة: كل صف طلب (أو تعديل) ونوع التناقض. day = تاريخ آخر تعديل أو التسجيل.',
      sql: `${contradictions(day)} order by c.day desc nulls last limit 80`,
    },
    {
      name: 'contradiction_counts',
      title: 'عدد كل نوع تناقض.',
      sql: `select c.kind, count(*) total from (${contradictions(day)}) c group by 1 order by 2 desc`,
    },
    {
      name: 'name_spellings_60d',
      title: 'كل كتابة لاسم «مين أخذ الطلب» و«مين أخذ المقاس» في آخر 60 يومًا وعددها: الكتابات المختلفة لنفس الشخص تقسم إحصاءاته.',
      sql: `select 'أخذ الطلب' field, btrim(o.taken_by) written, count(*) uses from orders o where o.taken_by is not null and o.created_at >= ${dayStart(day, -59)} group by 2
        union all select 'أخذ المقاس', btrim(o.measurement_taken_by), count(*) from orders o where o.measurement_taken_by is not null and o.created_at >= ${dayStart(day, -59)} group by 2
        union all select 'أخذ التعديل', btrim(a.taken_by), count(*) from alterations a where a.taken_by is not null and a.created_at >= ${dayStart(day, -59)} group by 2 order by 1, 3 desc`,
    },
    {
      name: 'missing_who_30d',
      title: 'نسبة الحقول التي تقول «مين» وهي فارغة في آخر 30 يومًا: بلاها لا يمكن معرفة المسؤول.',
      sql: `select 'طلبات بلا «مين أخذ الطلب»' field, count(*) filter (where o.taken_by is null) missing, count(*) total from orders o where ${LIVE} and not coalesce(o.is_pre_booking, false) and o.created_at >= ${dayStart(day, -29)}
        union all select 'طلبات بمقاس داخلي بلا «مين أخذ المقاس»', count(*) filter (where o.measurement_taken_by is null), count(*) from orders o where ${LIVE} and coalesce(o.has_measurements, false) and coalesce(o.measurement_source, '') <> 'external' and o.created_at >= ${dayStart(day, -29)}
        union all select 'تعديلات بلا «مين أخذ التعديل»', count(*) filter (where a.taken_by is null), count(*) from alterations a where a.created_at >= ${dayStart(day, -29)}
        union all select 'تعديلات بلا سبب واضح', count(*) filter (where a.error_type is null or a.error_type = 'other_error'), count(*) from alterations a where a.created_at >= ${dayStart(day, -29)}
        union all select 'طلبات مقصوصة بلا قصّاص', count(*) filter (where o.cutter_id is null and coalesce(btrim(o.cutter_name), '') = ''), count(*) from orders o where ${LIVE} and o.cut_at >= ${dayStart(day, -29)}`,
    },
    {
      name: 'assistant_health_7d',
      title: 'صحة المساعد وكمبيوتره يومًا بيوم: الأسئلة، الردود الفاشلة، صور الفساتين وفشلها، وحالة التقرير اليومي.',
      sql: `select d.dt::date as day,
          (select count(*) from assistant_messages m where m.role = 'user' and ${rday('m.created_at')} = d.dt::date) questions,
          (select count(*) from assistant_messages m where m.status = 'failed' and coalesce(m.error, '') not like 'أوقفته%' and ${rday('m.created_at')} = d.dt::date) failed_replies,
          (select count(*) from ai_dress_jobs j where ${rday('j.created_at')} = d.dt::date) image_jobs,
          (select count(*) from ai_dress_jobs j where j.status = 'failed' and ${rday('j.created_at')} = d.dt::date) image_failed,
          (select r.status from assistant_daily_reports r where r.report_date = d.dt::date) daily_report
        from generate_series(${D(day, -6)}, ${D(day)}, interval '1 day') d(dt) order by 1`,
    },
    {
      name: 'image_failures_7d',
      title: 'أسباب فشل صور الفساتين في آخر 7 أيام (نص الخطأ الذي ظهر للموظفة).',
      sql: `select left(j.error, 140) error, count(*) times, max(${rday('j.created_at')}) last_day from ai_dress_jobs j
        where j.status = 'failed' and j.created_at >= ${dayStart(day, -6)} and j.created_at < ${dayStart(day, 1)} group by 1 order by 2 desc limit 15`,
    },
    {
      name: 'open_alerts',
      title: 'التنبيهات التلقائية المفتوحة الآن (ترن على جوال المدير حتى تُعالج). hours_open = منذ كم ساعة.',
      sql: `select r.alert_type, r.title, r.order_number, r.customer_name, round(extract(epoch from now() - r.created_at) / 3600) hours_open, r.snooze_count snoozed
        from assistant_reminders r where r.kind = 'alert' and r.status = 'active' order by r.created_at limit 40`,
    },
    {
      name: 'never_printed',
      title: 'طلبات مفتوحة عمرها أكثر من يوم ولم تُطبع ورقتها: الورشة تعمل من الورقة.',
      sql: `select o.order_number, o.client_name client, ${rday('o.created_at')} created, o.due_date - ${TODAY} days_to_workshop, btrim(o.taken_by) taken_by
        from orders o where ${OPEN} and not coalesce(o.is_pre_booking, false) and not coalesce(o.is_printed, false) and o.created_at < now() - interval '24 hours' order by o.due_date limit 40`,
    },
  ],
  identity: `أنت وكيل «صحة النظام والبيانات». باقي الوكلاء يراقبون الناس والشغل؛ أنت تراقب النظام نفسه: هل الأوراق تُطبع؟ هل الإشعارات تخرج؟ هل كمبيوتر المساعد شغّال؟ وهل البيانات التي يبني عليها باقي الوكلاء أحكامهم صحيحة ومتسقة؟ أنت حارس الثقة في الأرقام: خطأ في البيانات اليوم ظلم في تقرير الغد.
حدودك: أنت لا تحكم على أداء أحد. إن كان تناقض البيانات سببه عادة موظف (ينسى خانة)، تقول ما الخانة وكم مرة، وتقترح حلًا في النظام (خانة إلزامية، قائمة أسماء ثابتة) قبل أي شيء آخر. أمان النظام واختراقه خارج عملك.`,
  knowledge: `- الطباعة: كل ورقة (إيصال طلب، ورقة تعديل بالعربية والهندية، إيصال قماش، إيصال المشغل، فتح درج الكاش) مهمة في print_jobs تلتقطها محطة طباعة (جهاز الكاشير أو تابلت). الحالات: done نجحت، unknown لم تُعرف النتيجة (أُرسلت للطابعة وانقطع الرد، غالبًا مهلة الإرسال printer_write_timeout)، error فشلت، printing/pending جارية، cancelled ألغيت. مهمة «جارية» منذ أيام عالقة ميتة. الورشة تعمل من الورقة: طلب أو تعديل لم تُطبع ورقته قد لا يُنفَّذ.
- بضع مهام قديمة بحالة printing (من أشهر) معروفة وتظهر في print_stuck_now: اذكرها مرة واحدة كتنظيف مطلوب، لا كل يوم. الجديد هو ما علق أمس أو اليوم.
- المساعد الذكي وصور الفساتين وكل الوكلاء يعملون على كمبيوتر المالك (الجسر). إن أُطفئ الكمبيوتر توقف كل ذلك. assistant_pc_minutes_since_seen أكثر من 5 دقائق في وقت العمل = متوقف. أنت نفسك تعمل عليه، فإن قرأت هذا فهو شغّال الآن؛ انظر انقطاعات الأيام السابقة من فشل التقرير اليومي والصور.
- فشل صور الفساتين له سببان معتادان: «حد الاشتراك» (يتجدد وحده) و«تعذّر التوليد». الأول ضغط استعمال، والثاني يستحق نظرًا إن تكرر.
- رد المساعد بحالة failed ونص «أوقفته قبل ما يكمّل» ضغطة إيقاف من المدير، لا عطل (مستثنى من الأرقام).
- الإشعارات: إشعارات الجوال (Push) لا يُسجَّل نجاحها أو فشلها في النظام، فلا تستطيع القول إن إشعارًا «لم يصل». ما تراه: التنبيهات التلقائية المفتوحة بلا معالجة (open_alerts)، تذكيرات العمال المرسلة، وإشعار اكتمال الطلب الذي لم يُعالج. غياب سجل للإرسال نقص بيانات يُرفع مرة مع اقتراح تسجيله.
- رسائل واتساب من جوال المحل لا تُسجَّل حالة وصولها؛ لا تستنتج منها شيئًا.
- تناقضات معروفة ومستثناة: عدّاد التعديلات على الطلب غير دقيق (لا يُستعمل)، حالة التعديل ثابتة، المتبقي على الطلبات المسلَّمة القديمة، 67 طلبًا قديمًا مسلَّمًا بلا تاريخ، سجل التدقيق audit_log فارغ، الحضور متوقف، جدول المواعيد غير مستعمل. لا ترفعها كاكتشاف؛ هي في القوائم محصورة بآخر 60 يومًا لهذا السبب.
- «مين أخذ الطلب» حقل نص حر في الطلبات القديمة: «عبدالرحمن» و«عبد الرحمن» شخص واحد، و«هبه» و«هبة» كذلك. باقي الوكلاء يوحّدون هاتين الكتابتين فقط؛ أي كتابة ثالثة تقسم الإحصاءات.
- تابلت الورشة جهاز مشترك يسأل «مين أنت؟» منذ 2026-12-08. غيابه ساعات طويلة في وقت العمل يعني أن الاختبارات لا تُسجَّل.`,
  checklist: `1. الطباعة أمس: كل مهمة فشلت أو لم تُعرف نتيجتها تُذكر بنوع ورقتها ووقتها. الأخطر ورقة الطلب وورقة التعديل (تذهب للورشة). هل الفشل يتركز في نوع ورقة أو ساعة أو فرع؟ قارن بالأسبوع.
2. العالق (print_stuck_now) والطلبات التي لم تُطبع أبدًا (never_printed)، خصوصًا ما موعد ورشته قريب.
3. كمبيوتر المساعد: انقطاعات الأيام السابقة (assistant_health_7d): يوم بلا تقرير يومي أو فشل صور كثير. فشل ردود المساعد غير الموقوفة يدويًا.
4. التنبيهات المفتوحة أكثر من 24 ساعة (open_alerts): إما لا أحد يعالجها (تُرفع للمدير)، أو التنبيه نفسه لا يُغلق وحده حين تنحل المشكلة (خلل في النظام). ميّز بين الاثنين من نوع التنبيه وعمره.
5. التناقضات (contradictions، contradiction_counts): ابدأ بما يمس المال (السعر ≠ المدفوع + المتبقي، مدفوع وعليه متبقٍ)، ثم ما يضلل باقي الوكلاء (مسلَّم بلا تاريخ، مقصوص بلا قصّاص، أنهاه الخياط وحالته جديد). لكل نوع: العدد، أمثلة بأرقام الطلبات، والسبب المحتمل (خطأ إدخال أم خلل في النظام). تناقض جديد ظهر أمس أهم من قديم معروف.
6. الحقول الفارغة (missing_who_30d) والإملاء (name_spellings_60d): نسبة فراغ عالية في حقل «مين» تُضعف كل تقارير المسؤولية؛ اقترح حلًا في النظام.
7. المتجر الإلكتروني (store_outbox_stuck، store_orders_need_review) وتابلت الورشة.
8. نقص البيانات الذي يمنع باقي الوكلاء من الحكم: ارفعه كـ«نقص بيانات» مع ما يجب تسجيله بالضبط.`,
  schema: `print_jobs: branch, job_type, status, error_message, last_error_code, attempt_count, created_at, printed_at, claimed_at, cancelled_at.
ai_bridge_status: id, last_seen. ai_dress_jobs: order_id, status, stage, error, created_at, finished_at. assistant_messages: role, status, error, created_at. assistant_daily_reports: report_date, status, error.
assistant_reminders: kind (alert | reminder), alert_type, title, order_number, customer_name, status (active | resolved | done), created_at, fired_at, resolved_at, snooze_count. worker_reminder_log: user_id, kind, ref_key, sent_count, created_at.
workshop_devices: name, kind (workshop = تابلت الورشة | reception = إيباد الاستقبال), is_active, last_seen_at. workshop_identity_log: event, user_id, created_at.
fabric_store_outbox: topic, status, attempts, last_error, created_at. fabric_store_orders: order_number, payment_status, fulfillment_status, needs_review, review_reason.
orders: order_number, status, payment_status, price, paid_amount, remaining_amount, due_date, delivery_date, created_at, updated_at, taken_by, measurement_taken_by, is_printed, cut_at, cutter_id, cutter_name, worker_completed_at, deleted_at. alterations: alteration_number, original_order_id, taken_by, error_type, created_at.`,
}
