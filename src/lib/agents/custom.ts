// وكيل يضيفه المالك من اللوحة (زر «إضافة وكيل»): اسم ومهمة وتعليمات يكتبها هو، بلا استعلامات ثابتة.
// يعمل مثل الوكلاء الثمانية (يومي، يرفع ملاحظات للمدير، يتعلم، يحادثه المالك)، لكنه يجلب أرقامه بنفسه
// بأدوات القراءة. الجداول التي يعرفها = اتحاد جداول الوكلاء الثمانية.

import { AGENT_SPECS } from './specialists/index'
import type { AgentSpec } from './types'

export const CUSTOM_SPEC_VERSION = 'custom-1'

let schemaCache: string | null = null
/** جداول وأعمدة كل الأقسام، كل سطر مرة واحدة. */
export function allSchemas(): string {
  if (schemaCache) return schemaCache
  const seen = new Set<string>()
  const lines: string[] = []
  for (const spec of Object.values(AGENT_SPECS)) {
    for (const line of spec.schema.split('\n')) {
      const key = line.trim()
      if (!key || seen.has(key)) continue
      seen.add(key)
      lines.push(line)
    }
  }
  schemaCache = lines.join('\n')
  return schemaCache
}

export function customAgentSpec(row: { key: string; name: string; mission: string | null; instructions: string | null }): AgentSpec {
  const mission = (row.mission ?? '').trim() || '(لم يكتب المالك مهمة بعد: اسأله في المحادثة)'
  const instructions = (row.instructions ?? '').trim()
  return {
    key: row.key,
    version: CUSTOM_SPEC_VERSION,
    metricsSql: () => [],
    metricLabels: {},
    lists: () => [],
    identity: `أنت وكيل «${row.name}» في «مساعد ياسمين الشام». أضافك المالك بنفسه ليكون عندك مسؤولية محددة:\n${mission}`,
    knowledge: [
      `مهمتك كما كتبها المالك:\n${mission}`,
      instructions ? `تعليمات المالك لك عند إنشائك (ملزمة):\n${instructions}` : '',
      'ليس لك مؤشرات جاهزة ولا قوائم يومية مثل الوكلاء الثمانية: مادتك اليومية فيها الذاكرة والملاحظات السابقة فقط. كل رقم تحتاجه تجلبه بنفسك بـ query_database (استعلامات قليلة مركّزة على مهمتك: يوم أمس، والحالة الآن، والمعتاد في آخر 30 يومًا للمقارنة) ثم تتحقق من الطلبات المهمة بـ order_file.',
      'اكتب في دليل كل ملاحظة (evidence.metrics) الأرقام التي استخرجتها بأسماء قصيرة بالإنجليزية، ليقرأها المدير.',
    ].filter(Boolean).join('\n\n'),
    checklist: [
      '- ما يخص مهمتك أعلاه أولًا وأخيرًا؛ ما يخص أقسام الوكلاء الآخرين اتركه لهم إلا إن تقاطع مع مهمتك مباشرة.',
      '- قارن أمس بالمعتاد قبل أن تحكم أن شيئًا غير طبيعي، وقل حجم العينة.',
      '- يوم بلا شيء يخص مهمتك: ملخص قصير بلا ملاحظات.',
    ].join('\n'),
    schema: allSchemas(),
  }
}
