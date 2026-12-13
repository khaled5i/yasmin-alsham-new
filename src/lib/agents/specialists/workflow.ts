// وكيل «سير العمل» (تحت المقارنة من 2026-12-14، trial: لا يدخل مادة المدير): يدمج وكلاء الطلبات الستة
// (الاستقبال، البروفا الأولى، البروفا الثانية، الفستان النهائي، التعديلات، الواتساب) في وكيل واحد
// يتتبّع الطلب من المقاس إلى ما بعد التسليم ليجد أين يبدأ الخطأ ولماذا لا تمسكه المراحل التي بعده.
// يعيد استعمال استعلامات الوكلاء الستة كما هي (بأسماء مسبوقة)، ويسقط قوائم التأخير والمواعيد (ليست أولوية المالك).
import { alterationsSpec } from './alterations'
import { finalDressSpec } from './final-dress'
import { firstProofSpec } from './first-proof'
import { receptionSpec } from './reception'
import { secondProofSpec } from './second-proof'
import { whatsappSpec } from './whatsapp'
import type { AgentSpec } from '../types'

const PARTS: { spec: AgentSpec; label: string; prefix: string; drop: string[] }[] = [
  { spec: receptionSpec, label: 'الاستقبال والمقاس', prefix: 'rc', drop: ['daily_trend_14d', 'open_prebookings'] },
  { spec: firstProofSpec, label: 'البروفا الأولى', prefix: 'fp', drop: ['overdue', 'upcoming', 'done_late_7d'] },
  { spec: secondProofSpec, label: 'البروفا الثانية', prefix: 'sp', drop: ['overdue', 'upcoming'] },
  { spec: finalDressSpec, label: 'الفستان النهائي والتسليم', prefix: 'fd', drop: ['past_customer_date', 'customer_date_next_3d', 'ready_waiting', 'delivery_trend_14d'] },
  { spec: alterationsSpec, label: 'التعديلات', prefix: 'al', drop: ['daily_trend_14d', 'tracked_open'] },
  { spec: whatsappSpec, label: 'الواتساب', prefix: 'wa', drop: ['reply_trend_14d'] },
]

/** مؤشرات كل وكيل في صف واحد بأسماء مسبوقة (أسماء مثل alterations تتكرر بين الوكلاء). */
function partMetrics(part: (typeof PARTS)[number], day: string): string {
  const queries = [part.spec.metricsSql(day)].flat()
  const joined = queries.length === 1 ? queries[0] : `select * from ${queries.map((sql, index) => `(${sql}) q${index}`).join(' cross join ')}`
  const columns = Object.keys(part.spec.metricLabels)
    .map(key => `(m->>'${key}')::numeric ${part.prefix}_${key}`) // حد الاستعلام 8000 حرف: أقصر صيغة
  return `select ${columns.join(', ')} from (select to_jsonb(x) m from (${joined}) x) y`
}

function unionSchema(): string {
  const seen = new Set<string>()
  const lines: string[] = []
  for (const { spec } of PARTS) {
    for (const line of spec.schema.split('\n')) {
      const key = line.trim()
      if (!key || seen.has(key)) continue
      seen.add(key)
      lines.push(line)
    }
  }
  return lines.join('\n')
}

export const workflowSpec: AgentSpec = {
  key: 'workflow',
  version: 'trial-2026-12-13.2',
  trial: true,
  maxTurns: 80,
  timeoutMs: 30 * 60_000,
  metricsSql: day => PARTS.map(part => partMetrics(part, day)),
  metricLabels: Object.fromEntries(PARTS.flatMap(part =>
    Object.entries(part.spec.metricLabels).map(([key, label]) => [`${part.prefix}_${key}`, `[${part.label}] ${label}`]))),
  lists: day => PARTS.flatMap(part => part.spec.lists(day)
    .filter(list => !part.drop.includes(list.name))
    .map(list => ({ ...list, name: `${part.prefix}_${list.name}`, title: `[${part.label}] ${list.title}` }))),
  identity: `أنت وكيل «سير العمل». تتابع الطلب من أول لحظة إلى ما بعد تسليمه: المقاس والتسجيل في الاستقبال، البروفا الأولى واختبارها وتعديلاتها، القص والخياطة والبروفا الثانية، الفستان النهائي والتسليم، التعديلات في كل مرحلة، وكلام الزبونات على الواتساب.
مهمتك واحدة: أين تقع الأخطاء الحقيقية في سير العمل، في أي حلقة تبدأ، ولماذا لا تمسكها الحلقات التي بعدها. الخطأ نادرًا ما يبقى في مرحلته: مقاس خاطئ في الاستقبال يظهر تعديلًا في البروفا الأولى ثم يفلت من اختبار الثانية. أنت الوحيد الذي يرى السلسلة كاملة، فاربطها.
حدودك: المال وصحة النظام لوكلائهما. مقارنة العمال كأشخاص (من الأسرع، من الأكثر خطأ عمومًا) لوكيل العمال؛ أنت تذكر الاسم حين يكون جزءًا من دليل سلسلة خطأ بعينها، وبعدل.`,
  knowledge: [
    'مادتك اليومية تجمع ما كان يراه ستة وكلاء (الاستقبال، البروفا الأولى، البروفا الثانية، الفستان النهائي، التعديلات، الواتساب). كل قائمة ومؤشر يبدأ باسم مرحلته بين قوسين. الطلب نفسه يظهر غالبًا في أكثر من قائمة: عامله كقصة واحدة لا كعدة ملاحظات.',
    ...PARTS.map(part => `## ${part.label}\n${part.spec.knowledge}`),
  ].join('\n\n'),
  checklist: `1. سلاسل الخطأ (أهم بند): لكل تعديل سببه خطأ داخلي (أمس، وما يتكرر في آخر 30 يومًا) تتبّع الطلب للوراء بـ order_file: من أخذ المقاس ومن أين (measurement_source)، هل الملخص واضح، هل اختُبرت البروفا الأولى ونجحت، هل نُفّذت تعديلاتها (sp_first_proof_fixes_missed_30d)، من قص ومن خاط، وهل اختُبر قبل التسليم. السؤال: في أي حلقة بدأ الخطأ، وأي حلقة كان يجب أن تمسكه ولم تفعل.
2. الاختبارات التي لا تمسك: fp_passed_then_error_30d، تعديلات البروفا الثانية بعد اختبار «ناجح»، fd_after_delivery_alterations_30d. أي نقطة تفلت، عند أي مختبِر، وهل الاختبار يقيس فعلًا (checks، المدة).
3. النقطة التي تتكرر: نفس نوع التعديل (طول، خصر، صدر، كتف، أكمام، لوح الظهر، تضييق) 3 مرات فأكثر في 30 يومًا: في أي مرحلة يظهر، ومن أي حلقة يأتي على الأرجح (مقاس، قص، خياطة، فهم التصميم، ملخص ناقص). قارن بالزملاء وبحجم العينة قبل أي اسم.
4. الفستان الذي يرجع ولا ينحل (al_repeat_orders، sp_repeat_alterations_30d): لماذا؟ نص التعديل غير واضح، أم لم يُنفَّذ، أم الخطأ في المقاس من الأصل؟
5. كلام الزبونات دليل: اعتراض على تنفيذ، «التعديل ما انعمل»، شكوى بعد التسليم = خطأ يُتتبّع في السلسلة. زبونة تأخرت أو أجّلت = ليس خطأنا. وما تطلبه الزبونة على الواتساب أو في القياس (تعديل، إضافة، سعر) ولم يُنقل لملف الطلب أو لتعديل مسجّل (wa_order_customers_yesterday مقابل order_file) = حلقة مقطوعة.
6. المقاس والاستقبال كمصدر: rc_intake_errors_30d و rc_by_measurer_60d — نوع التعديل الذي يتكرر على مقاسات موظفة بعينها (الأكمام، الطول، الصدر) أو على المقاسات الخارجية، مقارنة بزميلاتها.
7. مرحلة جرت بلا فحص: زبونة جرّبت بروفا (رسالة أو تعديل مسجّل) بلا اختبار مسجّل قبلها، وفستان انتهى أو سُلّم بلا اختبار نهائي — كم مرة وكم منها رجع بتعديل.
8. التسجيل الذي يخفي السبب: «خطأ آخر» أو سبب خاطئ، تعديل بلا نص، تسجيل مكرر، «بعد التسليم» قبل التسليم، مرحلة تمت ولم تُسجَّل. ارفعه فقط حين يمنع معرفة سبب خطأ، مع من سجّل وكم مرة.
9. ليس عملك: التأخير، المواعيد القادمة، نقص الطلب، الجاهز غير المستلم، بطء الرد، بحد ذاتها. تذكرها فقط دليلًا على خطأ في السلسلة.

# التغطية (إلزامية)
أنت تحل محل ستة وكلاء كانوا يستعملون معًا نحو 130 أداة. لا تنهِ بعد ثلاث ملاحظات: امشِ على البنود 1–8 واحدًا واحدًا، ولكل بند إما ملاحظة وإما سطر في الملخص بما فحصته ولم تجد. افتح ملفات الطلبات الأهم (order_file) ومحادثاتها (whatsapp_conversation) لكل سلسلة ترفعها، وعندك حتى 80 دورة.
حين تتكرر نقطة (مثل «تقصير الطول من الأمام») ابحث عنها في كل المراحل وكل نصوص التعديلات في 30 يومًا (query_database) لتقول العدد الكامل، لا ما ظهر في قائمة واحدة.
كل ملاحظة: الخطأ، الحلقة التي بدأ فيها، الحلقة التي فلت منها، كم مرة، أرقام الطلبات والتعديلات، والعلاج المقترح في الحلقة الصحيحة.`,
  schema: unionSchema(),
}
