// وكيل المال والصندوق — السحوبات وفروق الصندوق، تغيير الأسعار والخصم، الحذف، التسليم مع متبقٍ، وفواتير «الأستاذ».
import { D, dayStart, rday } from '../facts'
import type { AgentSpec } from '../types'

const IN_DAY = (column: string, day: string) => `${column} >= ${dayStart(day)} and ${column} < ${dayStart(day, 1)}`
const BAD_SYNC = `('failed', 'review_required', 'error')`
/** كل تغيير سعر مسجَّل على طلب: صف لكل تغيير (من عمود price_adjustments). */
const PRICE_CHANGES = `
  select o.id, o.order_number, o.client_name, o.status, o.delivery_date, (e->>'created_at')::timestamptz changed_at,
    (e->>'previous_price')::numeric previous_price, (e->>'new_price')::numeric new_price, nullif(btrim(e->>'reason'), '') reason, e->>'created_by_name' changed_by
  from orders o, jsonb_array_elements(case when jsonb_typeof(o.price_adjustments) = 'array' then o.price_adjustments else '[]'::jsonb end) e
  where o.price_adjustments is not null`
/** مبيعات القماش بصنف واحد مع سعر المتر الفعلي، ووسيط سعر نفس القماش في آخر 90 يومًا (3 مبيعات فأكثر). */
const fabricUnitPrices = (day: string) => `
  with s as (select i.id, i.invoice_number, i.date, i.amount, i.payment_method, i.created_at, i.fabric_items->0->>'fabric_code' fabric_code,
      nullif((i.fabric_items->0->>'quantity_meters')::numeric, 0) meters
    from income i where i.branch = 'fabrics' and i.amount > 0 and jsonb_typeof(i.fabric_items) = 'array' and jsonb_array_length(i.fabric_items) = 1
      and i.date > ${D(day, -90)} and i.date <= ${D(day)}),
  m as (select fabric_code, percentile_cont(0.5) within group (order by amount / meters) usual, count(*) sales from s where meters is not null and fabric_code is not null group by 1 having count(*) >= 3)
  select s.invoice_number, s.date, s.fabric_code, s.meters, s.amount, round((s.amount / s.meters)::numeric, 2) price_per_meter, round(m.usual::numeric, 2) usual_price_per_meter,
    round(((1 - (s.amount / s.meters) / m.usual) * 100)::numeric) below_percent, m.sales sales_of_fabric_90d, s.payment_method
  from s join m on m.fabric_code = s.fabric_code where s.meters is not null and (s.amount / s.meters) < m.usual * 0.75`

export const financeSpec: AgentSpec = {
  key: 'finance',
  version: '2026-12-13.1',
  everyDays: 2,
  noWhatsappCheck: true,
  metricsSql: day => [`
    with pc as (${PRICE_CHANGES})
    select
      (select count(*) from cash_box_withdrawals w where ${IN_DAY('w.created_at', day)}) withdrawals,
      (select coalesce(sum(w.amount), 0) from cash_box_withdrawals w where ${IN_DAY('w.created_at', day)}) withdrawals_total,
      (select count(*) from cash_box_withdrawals w where ${IN_DAY('w.created_at', day)} and length(btrim(coalesce(w.reason, ''))) < 6) withdrawals_vague_reason,
      (select count(*) from cash_box_withdrawals w where ${IN_DAY('w.created_at', day)} and w.balance_after < 0) withdrawals_below_zero,
      (select coalesce(sum(w.amount), 0) from cash_box_withdrawals w where w.created_at >= ${dayStart(day, -7)} and w.created_at < ${dayStart(day)}) / 7.0 withdrawals_avg_per_day_prev_7d,
      (select count(*) from cash_box_adjustments a where ${IN_DAY('a.created_at', day)}) box_adjustments,
      (select coalesce(sum(abs(a.amount)), 0) from cash_box_adjustments a where ${IN_DAY('a.created_at', day)}) box_adjustments_total,
      (select count(*) from cash_box_adjustments a where a.created_at >= ${dayStart(day, -29)} and a.created_at < ${dayStart(day, 1)}) box_adjustments_30d,
      (select count(*) from pc where ${IN_DAY('pc.changed_at', day)}) price_changes,
      (select count(*) from pc where ${IN_DAY('pc.changed_at', day)} and pc.new_price < pc.previous_price) price_decreases,
      (select coalesce(sum(pc.previous_price - pc.new_price), 0) from pc where ${IN_DAY('pc.changed_at', day)} and pc.new_price < pc.previous_price) price_decreases_total,
      (select count(*) from pc where ${IN_DAY('pc.changed_at', day)} and pc.reason is null) price_changes_without_reason,
      (select count(*) from pc where ${IN_DAY('pc.changed_at', day)} and pc.status = 'delivered' and ${rday('pc.changed_at')} > pc.delivery_date) price_changes_after_delivery,
      (select count(*) from orders o where ${IN_DAY('o.deleted_at', day)}) orders_deleted,
      (select count(*) from orders o where ${IN_DAY('o.deleted_at', day)} and coalesce(o.paid_amount, 0) > 0) orders_deleted_with_payment,
      (select coalesce(sum(o.paid_amount), 0) from orders o where ${IN_DAY('o.deleted_at', day)} and coalesce(o.paid_amount, 0) > 0) deleted_paid_total,
      (select count(*) from orders o where o.status = 'delivered' and o.deleted_at is null and o.delivery_date = ${D(day)} and coalesce(o.remaining_amount, 0) > 0.01) delivered_with_balance,
      (select coalesce(sum(o.remaining_amount), 0) from orders o where o.status = 'delivered' and o.deleted_at is null and o.delivery_date = ${D(day)} and coalesce(o.remaining_amount, 0) > 0.01) delivered_balance_total,
      (select coalesce(sum(o.remaining_amount), 0) from orders o where o.status = 'delivered' and o.deleted_at is null and o.delivery_date > ${D(day, -30)} and coalesce(o.remaining_amount, 0) > 0.01) delivered_balance_total_30d`,
    `with low as (${fabricUnitPrices(day)})
    select
      (select count(*) from income i where i.alostaz_sync_status in ${BAD_SYNC})
        + (select count(*) from orders o where o.deleted_at is null and (o.alostaz_sync_status in ${BAD_SYNC} or o.alostaz_deposit_sync_status in ${BAD_SYNC} or o.alostaz_measurement_sync_status in ${BAD_SYNC}))
        + (select count(*) from women_workshop_transactions t where t.alostaz_sync_status in ${BAD_SYNC}) alostaz_failed_open,
      (select count(*) from income i where i.branch = 'fabrics' and i.payment_method in ('network', 'mixed') and i.amount > 0 and i.alostaz_sync_status is null
        and i.created_at >= ${dayStart(day, -13)} and i.created_at < now() - interval '2 hours') fabric_network_sales_not_sent_14d,
      (select count(*) from income i where i.branch = 'fabrics' and i.date = ${D(day)} and i.amount > 0) fabric_sales,
      (select coalesce(sum(i.amount), 0) from income i where i.branch = 'fabrics' and i.date = ${D(day)}) fabric_sales_total,
      (select count(*) from income i where i.branch = 'fabrics' and i.date = ${D(day)} and i.amount < 0) fabric_refunds,
      (select count(*) from low where low.date = ${D(day)}) fabric_sales_far_below_usual_price,
      (select coalesce(sum(r.amount), 0) from cash_box_order_receipts r where ${IN_DAY('r.occurred_at', day)}) order_cash_received,
      (select count(*) from expenses x where x.date = ${D(day)}) expenses,
      (select coalesce(sum(x.amount), 0) from expenses x where x.date = ${D(day)}) expenses_total,
      (select count(*) from orders o where o.deleted_at is null and ${IN_DAY('o.created_at', day)} and not coalesce(o.is_pre_booking, false) and coalesce(o.price, 0) = 0) new_orders_without_price`],
  metricLabels: {
    withdrawals: 'سحوبات من الصندوق أمس',
    withdrawals_total: 'مجموع سحوبات أمس (ريال)',
    withdrawals_vague_reason: 'سحوبات أمس بلا سبب واضح (أقل من 6 أحرف)',
    withdrawals_below_zero: 'سحوبات أمس جعلت رصيد الصندوق سالبًا',
    withdrawals_avg_per_day_prev_7d: 'متوسط السحب اليومي في الأيام السبعة السابقة (ريال)',
    box_adjustments: 'تعديلات يدوية على رصيد الصندوق أمس (فرق الصندوق)',
    box_adjustments_total: 'مجموع فروق أمس بالقيمة المطلقة (ريال)',
    box_adjustments_30d: 'تعديلات يدوية على الرصيد في آخر 30 يومًا',
    price_changes: 'تغييرات سعر على طلبات أمس',
    price_decreases: 'منها تخفيض سعر',
    price_decreases_total: 'مجموع التخفيضات أمس (ريال)',
    price_changes_without_reason: 'تغييرات سعر أمس بلا سبب مكتوب',
    price_changes_after_delivery: 'تغييرات سعر أمس على طلبات مسلَّمة من قبل',
    orders_deleted: 'طلبات نُقلت إلى سلة المحذوفات أمس',
    orders_deleted_with_payment: 'منها عليها مبلغ مدفوع',
    deleted_paid_total: 'مجموع المدفوع على المحذوف أمس (ريال)',
    delivered_with_balance: 'طلبات سُلّمت أمس وعليها متبقٍ',
    delivered_balance_total: 'مجموع المتبقي على ما سُلّم أمس (ريال)',
    delivered_balance_total_30d: 'مجموع المتبقي على ما سُلّم في آخر 30 يومًا (ريال)',
    alostaz_failed_open: 'فواتير «الأستاذ» الفاشلة أو التي تحتاج مراجعة (الآن، كل الأقسام)',
    fabric_network_sales_not_sent_14d: 'مبيعات أقمشة شبكة في آخر 14 يومًا لم تُرسل لـ«الأستاذ» بعد أكثر من ساعتين',
    fabric_sales: 'مبيعات أقمشة أمس (عدد)',
    fabric_sales_total: 'مجموع مبيعات الأقمشة أمس بعد المرتجعات (ريال)',
    fabric_refunds: 'مرتجعات أقمشة أمس',
    fabric_sales_far_below_usual_price: 'مبيعات أقمشة أمس بسعر متر أقل من المعتاد لنفس القماش بـ 25% فأكثر',
    order_cash_received: 'كاش دخل صندوق التفصيل من الطلبات أمس (عربون وتسليم، ريال)',
    expenses: 'مصروفات سُجّلت أمس (عدد)',
    expenses_total: 'مجموع مصروفات أمس (ريال)',
    new_orders_without_price: 'طلبات أمس سُجّلت بلا سعر',
  },
  lists: day => [
    {
      name: 'withdrawals_3d',
      title: 'سحوبات الصندوق في آخر 3 أيام. reason = السبب كما كُتب؛ balance_after = رصيد الصندوق بعد السحب مباشرة.',
      sql: `select w.branch, to_char(w.created_at at time zone 'Asia/Riyadh', 'YYYY-MM-DD HH24:MI') at_time, w.amount, w.reason, w.created_by_name by_name, w.balance_before, w.balance_after
        from cash_box_withdrawals w where w.created_at >= ${dayStart(day, -2)} and w.created_at < ${dayStart(day, 1)} order by w.created_at desc`,
    },
    {
      name: 'box_adjustments_60d',
      title: 'التعديلات اليدوية على رصيد الصندوق في آخر 60 يومًا: كل صف = فرق بين ما حسبه النظام وما عُدّ فعلًا. difference موجب = زيادة، سالب = نقص.',
      sql: `select a.branch, ${rday('a.created_at')} as day, a.previous_balance, a.new_balance, a.new_balance - a.previous_balance difference, nullif(btrim(a.note), '') note, a.created_by_name by_name
        from cash_box_adjustments a where a.created_at >= ${dayStart(day, -59)} and a.created_at < ${dayStart(day, 1)} order by a.created_at desc`,
    },
    {
      name: 'price_changes_7d',
      title: 'تغييرات أسعار الطلبات في آخر 7 أيام. difference سالب = تخفيض (خصم). after_delivery = التغيير جاء بعد تسليم الطلب. reason فارغ = بلا سبب مكتوب.',
      sql: `with pc as (${PRICE_CHANGES})
        select pc.order_number, pc.client_name client, to_char(pc.changed_at at time zone 'Asia/Riyadh', 'YYYY-MM-DD HH24:MI') at_time, pc.previous_price, pc.new_price,
          pc.new_price - pc.previous_price difference, round((pc.new_price - pc.previous_price) / nullif(pc.previous_price, 0) * 100) percent, pc.reason, pc.changed_by, pc.status,
          (pc.status = 'delivered' and ${rday('pc.changed_at')} > pc.delivery_date) after_delivery,
          (select count(*) from pc x where x.id = pc.id) changes_on_order
        from pc where pc.changed_at >= ${dayStart(day, -6)} and pc.changed_at < ${dayStart(day, 1)} order by pc.changed_at desc limit 60`,
    },
    {
      name: 'deleted_orders_7d',
      title: 'طلبات نُقلت لسلة المحذوفات في آخر 7 أيام. paid = المدفوع عليها عند الحذف؛ age_days = عمرها عند الحذف. الحجز المسبق المنتهي يُحذف تلقائيًا كل ليلة (by_name فارغ).',
      sql: `select o.order_number, o.client_name client, ${rday('o.deleted_at')} deleted_day, coalesce(o.deleted_by_name, '(تلقائي)') by_name, o.price, coalesce(o.paid_amount, 0) paid, o.status,
          o.is_pre_booking, ${rday('o.deleted_at')} - ${rday('o.created_at')} age_days, o.worker_id is not null had_tailor, o.cut_at is not null was_cut
        from orders o where o.deleted_at >= ${dayStart(day, -6)} and o.deleted_at < ${dayStart(day, 1)} order by o.deleted_at desc limit 60`,
    },
    {
      name: 'delivered_with_balance_30d',
      title: 'طلبات سُلّمت في آخر 30 يومًا وما زال عليها متبقٍ، الأكبر أولًا. flagged = سُجّل عند التسليم أنها خرجت بمتبقٍ.',
      sql: `select o.order_number, o.client_name client, o.delivery_date, o.price, o.paid_amount paid, o.remaining_amount remaining, coalesce(o.delivered_with_outstanding_balance, false) flagged
        from orders o where o.status = 'delivered' and o.deleted_at is null and o.delivery_date > ${D(day, -30)} and coalesce(o.remaining_amount, 0) > 0.01 order by o.remaining_amount desc limit 40`,
    },
    {
      name: 'alostaz_problems',
      title: 'فواتير «الأستاذ» التي فشل إرسالها أو تحتاج مراجعة (كل ما هو مفتوح الآن). source = القسم؛ ref = رقم الطلب أو الفاتورة.',
      sql: `select * from (
          select 'أقمشة/واردات' source, coalesce(i.invoice_number::text, left(i.id::text, 8)) ref, i.date::text as day, i.amount, i.alostaz_sync_status status, left(i.alostaz_sync_error, 200) error
            from income i where i.alostaz_sync_status in ${BAD_SYNC}
          union all select 'طلب تفصيل', o.order_number, ${rday('o.updated_at')}::text, o.price,
              concat_ws(' / ', 'تسليم:' || o.alostaz_sync_status, 'عربون:' || o.alostaz_deposit_sync_status, 'مقاس:' || o.alostaz_measurement_sync_status),
              left(coalesce(o.alostaz_sync_error, o.alostaz_deposit_sync_error, o.alostaz_measurement_sync_error), 200)
            from orders o where o.deleted_at is null and (o.alostaz_sync_status in ${BAD_SYNC} or o.alostaz_deposit_sync_status in ${BAD_SYNC} or o.alostaz_measurement_sync_status in ${BAD_SYNC})
          union all select 'المشغل النسائي', coalesce(t.customer_name, left(t.id::text, 8)), ${rday('t.occurred_at')}::text, t.amount, t.alostaz_sync_status, left(t.alostaz_sync_error, 200)
            from women_workshop_transactions t where t.alostaz_sync_status in ${BAD_SYNC}) p order by p.day desc limit 50`,
    },
    {
      name: 'fabric_network_not_sent_14d',
      title: 'مبيعات أقمشة بالشبكة في آخر 14 يومًا لم تُرسل لـ«الأستاذ» (الإرسال التلقائي للشبكة فقط؛ الكاش لا يُرسل وهذا طبيعي). hours = منذ كم ساعة.',
      sql: `select i.invoice_number, i.date, i.amount, i.payment_method, coalesce(i.network_amount, i.amount) network_part, round(extract(epoch from now() - i.created_at) / 3600) hours
        from income i where i.branch = 'fabrics' and i.payment_method in ('network', 'mixed') and i.amount > 0 and i.alostaz_sync_status is null
          and i.created_at >= ${dayStart(day, -13)} and i.created_at < now() - interval '2 hours' order by i.created_at desc limit 40`,
    },
    {
      name: 'fabric_sales_below_usual_7d',
      title: 'مبيعات أقمشة (صنف واحد) في آخر 7 أيام بسعر متر أقل من وسيط سعر نفس القماش في 90 يومًا بـ 25% فأكثر. الخصم في مبيعات الأقمشة لا يُسجَّل كخصم، فهذا هو الكاشف الوحيد.',
      sql: `${fabricUnitPrices(day)} and s.date > ${D(day, -7)} order by 8 desc limit 40`,
    },
    {
      name: 'cash_flow_yesterday',
      title: 'حركة الكاش أمس لكل فرع بمكوّناتها (ليست الرصيد): ما دخل من الطلبات والدفعات والواردات، وما خرج بالمصروفات من الصندوق والسحوبات.',
      sql: `select b.branch,
          (select coalesce(sum(r.amount), 0) from cash_box_order_receipts r where r.branch = b.branch and ${IN_DAY('r.occurred_at', day)}) orders_cash_in,
          (select coalesce(sum(p.amount), 0) from order_additional_payments p where p.branch = b.branch and p.method = 'cash' and ${IN_DAY('p.occurred_at', day)}) extra_payments_cash_in,
          (select coalesce(sum(case when i.payment_method = 'mixed' then greatest(coalesce(i.cash_amount, 0), 0) else i.amount end), 0) from income i
            where i.branch = b.branch and i.date = ${D(day)} and i.order_id is null and coalesce(i.payment_method, 'cash') in ('cash', 'mixed')) income_cash_in,
          (select coalesce(sum(x.amount), 0) from expenses x where x.branch = b.branch and x.date = ${D(day)} and x.cash_source = 'box') expenses_from_box,
          (select coalesce(sum(w.amount), 0) from cash_box_withdrawals w where w.branch = b.branch and ${IN_DAY('w.created_at', day)}) withdrawals,
          (select w.balance_after from cash_box_withdrawals w where w.branch = b.branch and w.created_at < ${dayStart(day, 1)} order by w.created_at desc limit 1) balance_after_last_withdrawal
        from (values ('tailoring'), ('fabrics')) b(branch)`,
    },
    {
      name: 'expenses_yesterday',
      title: 'مصروفات أمس كما سُجّلت.',
      sql: `select x.branch, x.type, x.category, left(x.description, 120) description, x.amount, x.payment_method, x.cash_source, x.supplier_name
        from expenses x where x.date = ${D(day)} order by x.amount desc limit 50`,
    },
    {
      name: 'money_trend_14d',
      title: 'يومًا بيوم في آخر 14 يومًا: مبيعات الأقمشة، كاش الطلبات، السحوبات، المصروفات.',
      sql: `select d.dt::date as day,
          (select coalesce(sum(i.amount), 0) from income i where i.branch = 'fabrics' and i.date = d.dt::date) fabric_sales,
          (select coalesce(sum(r.amount), 0) from cash_box_order_receipts r where ${rday('r.occurred_at')} = d.dt::date) orders_cash,
          (select coalesce(sum(w.amount), 0) from cash_box_withdrawals w where ${rday('w.created_at')} = d.dt::date) withdrawals,
          (select coalesce(sum(x.amount), 0) from expenses x where x.date = d.dt::date) expenses
        from generate_series(${D(day, -13)}, ${D(day)}, interval '1 day') d(dt) order by 1`,
    },
  ],
  identity: `أنت وكيل «المال والصندوق». مسؤوليتك أن لا يتحرك ريال في المحل بلا أثر مفهوم: سحب من الصندوق بلا سبب، فرق بين الرصيد المحسوب والمعدود، سعر طلب ينزل بلا سبب، طلب مدفوع يُحذف، فستان يخرج وعليه متبقٍ، وفاتورة لم تصل لنظام المحاسبة «الأستاذ». أنت عين المالك على المال حين لا يكون حاضرًا.
أنت لا تتهم أحدًا بسرقة ولا بتلاعب. أنت تقول: هذه الحركة تحتاج تفسيرًا، وهذا ما ينقصها. التفسير عند المالك.
حدودك: الرواتب والسلف بتفاصيلها خارج عملك اليوم (تراها فقط كسحب من الصندوق سببه «سلفة»). أرباح المحل وتحليل المبيعات ليست مهمتك؛ مهمتك سلامة الحركة.`,
  knowledge: `- ثلاثة مصادر دخل: التفصيل (الطلب نفسه هو الفاتورة: عربون عند التسجيل، دفعات مضافة، والمتبقي عند التسليم)، محل الأقمشة «بروكار الشرقية» (جدول income فرع fabrics)، والمشغل النسائي (مقاسات وتعديلات، women_workshop_transactions).
- لكل فرع صندوق كاش. رصيده يحسبه النظام تراكميًا من كل الحركات، ولا تستطيع قراءته مباشرة. ما تراه: balance_after بعد كل سحب (لقطة موثوقة لحظة السحب)، ومكوّنات حركة اليوم. لا تحسب رصيدًا بنفسك ولا تقل «الرصيد الآن كذا».
- «فرق الصندوق» = سطر في cash_box_adjustments: أحدهم عدّل الرصيد يدويًا من previous_balance إلى new_balance لأن المعدود خالف المحسوب. كل سطر منها حدث يستحق أن يُعرف سببه، خصوصًا بلا ملاحظة.
- السحب من الصندوق (cash_box_withdrawals) له سبب مكتوب. أسباب معتادة: «سلفة للعامل فلان»، مشتريات، «تصفية حساب محل الأقمشة»، تحويل للمالك. «مدير النظام» في by_name هو حساب المالك نفسه: سحب باسمه ليس مريبًا بذاته؛ المريب سبب من كلمة لا تُفهم، أو مبلغ أكبر بوضوح من المعتاد، أو سحب يجعل الرصيد سالبًا.
- خصم التفصيل يظهر كتغيير سعر (price_adjustments): previous_price ← new_price مع reason. أغلب التغييرات الحالية بلا سبب مكتوب، وهذه عادة تستحق أن تتغير. تغيير السعر بعد التسليم، أو أكثر من تغيير على نفس الطلب، أو تخفيض كبير (أكثر من 15% أو 150 ريالًا) يستحق نظرًا.
- خصم الأقمشة لا يُسجَّل كخصم في النظام (خانات الخصم والكوبون فارغة فعليًا)، وسعر البيع المسجَّل للقماش ناقص لأغلب الأصناف. الكاشف الوحيد: سعر المتر في المبيعة مقابل وسيط سعر نفس القماش (fabric_sales_below_usual_7d). هذا مؤشر لا دليل: قد يكون تصفية أو قطعة أخيرة أو خطأ إدخال أمتار.
- الحذف: الطلب المحذوف يذهب لسلة المحذوفات (deleted_at، deleted_by_name) ولا يُمحى. الحجوزات المسبقة المنتهية تُحذف تلقائيًا كل ليلة. حذف طلب عليه مبلغ مدفوع، أو مقصوص، أو عنده خياط، يحتاج تفسيرًا: أين ذهب المبلغ؟ حذف الواردات والمصروفات لا يترك أثرًا في النظام (سجل التدقيق فارغ): هذا نقص معروف.
- «الأستاذ» (alostaz) نظام المحاسبة والفوترة الضريبية. الإرسال التلقائي لما دُفع بالشبكة فقط؛ الكاش لا يُرسل، وحالته الفارغة طبيعية. المشكلة: حالة failed أو review_required، أو مبيعة شبكة حديثة بلا إرسال. مبيعات الشبكة القديمة غير المرسلة (قبل تفعيل الربط) تاريخ لا يُرفع.
- المتبقي على الطلبات المسلَّمة القديمة غير موثوق (مئات الطلبات القديمة يظهر عليها متبقٍ لم يُحدَّث). تكلّم عن آخر 30 يومًا فقط.
- أكثر من نصف الطلبات تُسجَّل بلا عربون: معتاد هنا.`,
  checklist: `1. فرق الصندوق (box_adjustments): كل تعديل يدوي أمس يُرفع بمبلغه واتجاهه وهل له ملاحظة. تكرار الفروق خلال 30 يومًا نمط أهم من فرق واحد.
2. السحوبات (withdrawals_3d): سبب غير مفهوم، مبلغ أكبر بوضوح من متوسط الأسبوع، سحب جعل الرصيد سالبًا، أو عدة سحوبات متقاربة بنفس السبب. اذكر المبلغ والسبب حرفيًا.
3. تغيير الأسعار (price_changes_7d): تخفيض بلا سبب، تغيير بعد التسليم، أكثر من تغيير على طلب واحد (سعر يصعد وينزل)، وتخفيض كبير. اذكر رقم الطلب والمبلغين.
4. الحذف (deleted_orders_7d): المحذوف وعليه مدفوع، أو بعد القص، أو بعد إسناده لخياط. افصل الحذف التلقائي للحجوزات.
5. التسليم مع متبقٍ (delivered_with_balance_30d): ما خرج أمس، وأكبر المبالغ المفتوحة هذا الشهر، وما لم يُعلَّم عند التسليم (flagged = false) أي خرج وكأنه مدفوع.
6. «الأستاذ» (alostaz_problems، fabric_network_not_sent_14d): كل فاتورة فاشلة تُذكر بمرجعها ونص الخطأ. مبيعة شبكة بلا إرسال أكثر من يوم.
7. أسعار الأقمشة (fabric_sales_below_usual_7d): مبيعة بسعر متر بعيد عن المعتاد، بثقة متوسطة أو منخفضة، كسؤال لا كحكم.
8. طلبات بلا سعر (new_orders_without_price) ومصروف غير معتاد الحجم (expenses_yesterday).
9. الاتجاه (money_trend_14d): يوم خرج فيه من الصندوق أكثر مما دخل بفارق كبير.`,
  schema: `cash_box_withdrawals: branch (tailoring | fabrics), amount, reason, balance_before, balance_after, created_by_name, created_at.
cash_box_adjustments: branch, amount, previous_balance, new_balance, note, created_by_name, created_at.
cash_box_order_receipts: branch, order_id, receipt_type (order_deposit | order_delivery), amount, occurred_at. order_additional_payments: order_id, branch, method (cash | network), amount, occurred_at.
income: branch (fabrics | tailoring), order_id, customer_name, description, amount (السالب = مرتجع), date, payment_method (cash | network | mixed), cash_amount, network_amount, invoice_number, quantity_meters, alostaz_sync_status, alostaz_sync_error, created_at. (fabric_items عمود JSON: [{fabric_code, quantity_meters}])
expenses: branch, type (material | fixed | salary), category, description, amount, date, payment_method, cash_source (box | external), supplier_name.
orders: order_number, client_name, price, paid_amount, remaining_amount, payment_status, payment_method, deposit_amount, delivery_date, status, delivered_with_outstanding_balance, alostaz_sync_status, alostaz_deposit_sync_status, alostaz_measurement_sync_status, deleted_at, deleted_by_name. (price_adjustments عمود JSON: [{previous_price, new_price, reason, created_by_name, created_at}])
women_workshop_transactions: source, operation_type, amount, payment_method (cash | card), transaction_kind, occurred_at, alostaz_sync_status, customer_name.`,
}
