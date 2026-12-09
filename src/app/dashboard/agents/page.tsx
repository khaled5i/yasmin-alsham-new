'use client'

/**
 * «مساعد ياسمين الشام» — لوحة نظام الوكلاء (للمدير الأكبر فقط، صلاحية assistant.agents).
 * وكلاء متخصصون (الثمانية + ما يضيفه المالك) يراجعون أقسام المحل كل صباح، ومدير يتحقق من ملاحظاتهم ويكتب التقرير.
 * لكل وكيل موديله (Claude / Codex / Gemini) ومستوى تفكيره وبديله، ومحادثته مع المالك، واستهلاكه.
 * التشغيل نفسه على جسر كمبيوتر المالك (scripts/ai-bridge/agents-runner.mjs)؛ هذه الصفحة تقرأ النتائج وتضبط الإعدادات فقط.
 */
import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowRight, Bot, Loader2, Play, RefreshCw } from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { useWorkerPermissions } from '@/hooks/useWorkerPermissions'
import { AGENTS_PERMISSION, MANAGER_KEY, type AgentKey, type Severity } from '@/lib/agents/types'
import { AlertsTab, FindingsTab, LogTab, MessagesTab, ReportView, ReportsTab, SettingsTab } from './sections'
import { AgentsTab, UsageTab } from './agent-panel'
import {
  Button, Card, Empty, ErrorNote, HEALTH_AR, RUN_KIND_AR, RUN_STATUS_AR, SEVERITY_AR, Tag, agentName, agentsApi, clock, dateTime, healthTone, longDate, modelLabel, setAgentNames, useView,
  type Overview, type Run,
} from './shared'

const TABS = [
  { key: 'today', label: 'اليوم' },
  { key: 'findings', label: 'الملاحظات' },
  { key: 'reports', label: 'التقارير' },
  { key: 'agents', label: 'الوكلاء' },
  { key: 'messages', label: 'المراسلات' },
  { key: 'alerts', label: 'التحذيرات' },
  { key: 'log', label: 'السجل' },
  { key: 'usage', label: 'الاستهلاك' },
  { key: 'settings', label: 'الإعدادات' },
] as const
type TabKey = typeof TABS[number]['key']

export default function AgentsPage() {
  const router = useRouter()
  const { user, isLoading: authLoading } = useAuthStore()
  const { can, isLoading: permissionsLoading } = useWorkerPermissions()
  const isLoading = authLoading || permissionsLoading
  const allowed = !!user && can(AGENTS_PERMISSION)
  const [tab, setTab] = useState<TabKey>('today')
  const [agentKey, setAgentKey] = useState<AgentKey | null>(null)
  const { data, error, loading, reload } = useView<Overview>('overview', {}, allowed)
  // أسماء الوكلاء (ومنهم من أضافه المالك) لكل مكان يعرض وكيلًا بمفتاحه.
  if (data?.agents) setAgentNames(data.agents)

  useEffect(() => {
    if (!isLoading && !user) router.replace('/login')
    else if (!isLoading && !allowed) router.replace('/dashboard')
  }, [user, isLoading, allowed, router])

  // ما دام هناك تشغيل منتظر أو جارٍ، نحدّث اللوحة بهدوء كل 20 ثانية.
  const busy = (data?.active?.length ?? 0) > 0
  useEffect(() => {
    if (!busy) return
    const timer = window.setInterval(() => void reload(true), 20_000)
    return () => window.clearInterval(timer)
  }, [busy, reload])

  if (isLoading || !allowed) return <div className="p-12 text-center text-gray-500">جاري التحقق من الصلاحية…</div>

  const ready = data?.ready !== false
  const openAgent = (key: AgentKey) => { setAgentKey(key); setTab('agents') }

  return (
    <main dir="rtl" className="min-h-screen bg-[#f4f5ef] text-[#183d32]">
      <div className="mx-auto max-w-6xl px-4 py-8 md:px-6 md:py-10">
        <Link href="/dashboard" className="mb-8 inline-flex items-center gap-2 text-sm text-[#527367] hover:text-[#183d32]"><ArrowRight size={18} />لوحة التحكم</Link>
        <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2.5 text-2xl font-bold md:text-3xl"><Bot size={30} />مساعد ياسمين الشام</h1>
            <p className="mt-2 max-w-2xl text-sm leading-7 text-[#627367]">وكلاء، كل واحد لقسم أو لمسؤولية تحددها أنت، يراجعون المحل كل صباح بالأرقام وملفات الطلبات. ثم يتحقق المدير من ملاحظاتهم ويكتب لك ما يستحق انتباهك. تستطيع محادثة أي واحد منهم.</p>
          </div>
          {data?.ready && (
            <div className="flex flex-wrap items-center gap-2">
              <Tag tone={data.bridgeOnline ? 'good' : 'warn'}>{data.bridgeOnline ? 'كمبيوتر المساعد متصل' : 'كمبيوتر المساعد غير متصل'}</Tag>
              <Tag tone={data.settings?.enabled ? 'good' : 'plain'}>{data.settings?.enabled ? 'الدورة اليومية تعمل' : 'الدورة اليومية موقوفة'}</Tag>
              <Button onClick={() => void reload()} disabled={loading}>{loading ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}تحديث</Button>
            </div>
          )}
        </header>

        <ErrorNote>{error}</ErrorNote>

        {!data && loading ? <Empty>جاري التحميل…</Empty> : !ready ? (
          <Card title="النظام لم يُفعَّل بعد">
            <div className="space-y-2 px-5 py-4 text-sm leading-7">
              <p>{data?.error}</p>
              <p className="text-[#627367]">بعد تطبيق الهجرة تظهر هنا تقارير الوكلاء، ويمكنك تشغيلهم وضبط مواعيدهم من «الإعدادات».</p>
            </div>
          </Card>
        ) : data && (
          <>
            <nav className="mb-6 flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="أقسام اللوحة">
              {TABS.map(item => (
                <button
                  key={item.key} type="button" role="tab" aria-selected={tab === item.key} onClick={() => { setTab(item.key); if (item.key !== 'agents') setAgentKey(null) }}
                  className={`shrink-0 rounded-xl px-4 py-2 text-sm font-semibold transition-colors ${tab === item.key ? 'bg-[#183d32] text-white' : 'bg-white text-[#183d32] hover:bg-[#edf1e7]'}`}
                >
                  {item.label}
                  {item.key === 'findings' && data.openFindings.length > 0 && <span className="mr-1.5 text-xs opacity-75">{data.openFindings.length}</span>}
                </button>
              ))}
            </nav>

            {tab === 'today' && <TodayTab data={data} onChanged={() => void reload(true)} onOpenAgent={openAgent} onOpenReports={() => setTab('reports')} />}
            {tab === 'findings' && <FindingsTab agents={data.agents} />}
            {tab === 'reports' && <ReportsTab />}
            {tab === 'agents' && <AgentsTab key={agentKey ?? 'first'} agents={data.agents} engines={data.engines ?? []} initialKey={agentKey ?? undefined} bridgeOnline={data.bridgeOnline} onRun={() => void reload(true)} />}
            {tab === 'messages' && <MessagesTab />}
            {tab === 'alerts' && <AlertsTab alertsLive={!!data.settings?.alerts_live} />}
            {tab === 'log' && <LogTab agents={data.agents} />}
            {tab === 'usage' && <UsageTab />}
            {tab === 'settings' && data.settings && <SettingsTab settings={data.settings} bridgeOnline={data.bridgeOnline} onChanged={() => void reload(true)} />}
          </>
        )}
      </div>
    </main>
  )
}

// ---------------------------------------------------------------- اليوم

function TodayTab({ data, onChanged, onOpenAgent, onOpenReports }: { data: Overview; onChanged: () => void; onOpenAgent: (key: AgentKey) => void; onOpenReports: () => void }) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const run = async (what: 'cycle' | 'manager' | 'weekly') => {
    setBusy(what); setError('')
    try {
      await agentsApi({ action: 'run', what })
      onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر الطلب.')
    } finally {
      setBusy('')
    }
  }

  // آخر تشغيل يومي لكل وكيل (اليوم أو أمس) مع عدد ملاحظاته المفتوحة.
  const cards = useMemo(() => data.agents.filter(agent => agent.key !== MANAGER_KEY).map(agent => {
    const last = data.runs.find(item => item.agent_key === agent.key && (item.kind === 'daily' || (item.kind === 'task' && !item.request)) && item.status === 'done')
    const open = data.openFindings.filter(item => item.agent_key === agent.key && item.type !== 'positive')
    const count = (severity: Severity) => open.filter(item => item.severity === severity).length
    return { agent, last, urgent: count('urgent'), important: count('important'), total: open.length }
  }), [data])
  const failed = data.runs.filter(item => item.status === 'failed' && item.run_date === data.today)
  const pendingAlerts = data.alerts.filter(item => item.status !== 'acked')

  return (
    <div className="space-y-6">
      <ErrorNote>{error}</ErrorNote>
      <div className="flex flex-wrap items-center gap-2">
        <Button kind="primary" disabled={!!busy || data.active.length > 0} onClick={() => void run('cycle')}>
          {busy === 'cycle' ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}شغّل الدورة كاملة الآن
        </Button>
        <Button disabled={!!busy || data.active.length > 0} onClick={() => void run('manager')}>المدير فقط (على تقارير اليوم)</Button>
        <Button disabled={!!busy || data.active.length > 0} onClick={() => void run('weekly')}>التقرير الأسبوعي</Button>
        <span className="text-xs leading-5 text-[#627367]">الدورة الكاملة تأخذ نحو 20 إلى 30 دقيقة{data.bridgeOnline ? '.' : '، وتبدأ حين يتصل كمبيوتر المساعد.'}</span>
      </div>

      {data.active.length > 0 && (
        <Card title="يعمل الآن">
          <ul className="divide-y divide-[#e2e7dc]">
            {data.active.map(item => (
              <li key={item.id} className="flex flex-wrap items-center gap-2 px-5 py-3 text-sm">
                {item.status === 'processing' ? <Loader2 size={16} className="animate-spin text-[#2f7a55]" /> : <span className="h-2 w-2 rounded-full bg-amber-400" />}
                <b>{agentName(item.agent_key)}</b>
                <Tag>{item.kind === 'chat' ? 'محادثة' : item.request === 'cycle' ? 'الدورة كاملة' : item.request === 'weekly' ? 'أسبوعي' : RUN_KIND_AR[item.kind as Run['kind']]}</Tag>
                <Tag tone={item.status === 'processing' ? 'info' : 'warn'}>{RUN_STATUS_AR[item.status as Run['status']]}</Tag>
                <span className="text-xs text-[#627367]">طُلب {clock(item.created_at)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {pendingAlerts.length > 0 && (
        <Card title="تحذيرات لم تطّلع عليها">
          <ul className="divide-y divide-[#e2e7dc]">
            {pendingAlerts.map(alert => (
              <li key={alert.id} className="px-5 py-3 text-sm leading-7"><b>{alert.title}</b> <span className="text-xs text-[#627367]">· {dateTime(alert.created_at)}</span></li>
            ))}
          </ul>
        </Card>
      )}

      {data.report ? (
        <>
          {data.report.report_date !== data.today && <p className="text-sm text-[#a15c00]">آخر تقرير للمدير من {longDate(data.report.report_date)}. لا تقرير لليوم بعد.</p>}
          <ReportView report={data.report} cited={data.citedFindings} onChanged={onChanged} />
          <button type="button" onClick={onOpenReports} className="text-sm font-semibold text-[#2f7a55] hover:underline">كل التقارير{data.weekly ? ` · آخر تقرير أسبوعي ${longDate(data.weekly.report_date)}` : ''}</button>
        </>
      ) : (
        <Card title="لا تقرير بعد"><Empty>لم يكتب المدير تقريرًا بعد. شغّل الدورة الآن، أو فعّل الدورة اليومية من «الإعدادات».</Empty></Card>
      )}

      <section>
        <h2 className="mb-3 text-base font-bold">الوكلاء</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {cards.map(({ agent, last, urgent, important, total }) => (
            <button
              key={agent.key} type="button" onClick={() => onOpenAgent(agent.key)}
              className={`flex flex-col rounded-2xl border border-[#ced7c8] bg-white p-4 text-right transition-colors hover:border-[#2f7a55] ${agent.enabled ? '' : 'opacity-50'}`}
            >
              <span className="mb-2 flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-bold">{agent.name}</span>
                {last?.health && <Tag tone={healthTone(last.health)}>{HEALTH_AR[last.health]}</Tag>}
                {agent.shadow && <Tag>تحت التجربة</Tag>}
                {agent.custom && <Tag tone="info">أضفته أنت</Tag>}
              </span>
              <span className="line-clamp-4 flex-1 text-xs leading-6 text-[#2c4a40]">{last?.summary?.split('\n')[0] ?? (agent.enabled ? 'لم يعمل بعد.' : 'موقوف.')}</span>
              <span className="mt-3 flex flex-wrap gap-1.5">
                {urgent > 0 && <Tag tone="alert">{urgent} {SEVERITY_AR.urgent}</Tag>}
                {important > 0 && <Tag tone="warn">{important} {SEVERITY_AR.important}</Tag>}
                <Tag>{total} مفتوحة</Tag>
                <span className="text-xs text-[#8a978c]">{modelLabel(agent.model)}{last ? ` · ${dateTime(last.finished_at ?? last.created_at)}` : ''}</span>
              </span>
            </button>
          ))}
        </div>
      </section>

      {failed.length > 0 && (
        <Card title="تشغيلات فشلت اليوم" note="الجسر يعيد المحاولة مرة تلقائيًا. إن تكرر الفشل فالسبب مكتوب هنا.">
          <ul className="divide-y divide-[#e2e7dc]">
            {failed.map(item => <li key={item.id} className="px-5 py-3 text-sm"><b>{agentName(item.agent_key)}</b> · {clock(item.created_at)} · <span className="text-[#b3261e]">{item.error}</span></li>)}
          </ul>
        </Card>
      )}
    </div>
  )
}
