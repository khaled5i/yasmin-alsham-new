'use client'

/**
 * هيكل لوحة «مساعد ياسمين الشام»: أربعة أقسام فقط، وكل ميزة في مكان واحد.
 *   اليوم      — ما يحتاج انتباهك الآن: حالة التشغيل وزر «تشغيل»، التحذيرات غير المقروءة، وتقرير المدير (مع التنقل لأي تقرير سابق).
 *   الملاحظات  — كل ما رفعه الوكلاء، مرتبًا بالأهمية، والتقييم من السطر نفسه.
 *   الوكلاء    — قائمة الوكلاء وصفحة كل وكيل: المحادثة، التوجيه، الأداء، الإعدادات (agent-panel.tsx).
 *   النظام     — الإعدادات العامة، سجل التشغيل، الاستهلاك، مراسلات المدير، وكل التحذيرات.
 * المكان الحالي محفوظ في رابط الصفحة (#agents/manager/chat) فيعمل زر الرجوع في الجوال وتبقى في مكانك بعد التحديث.
 */
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Bot, ChevronDown, ListChecks, Loader2, Newspaper, Play, RefreshCw, SlidersHorizontal, Users } from 'lucide-react'
import { AGENT_VIEWS, AgentsSection, UsageSection, type AgentView } from './agent-panel'
import { AlertItem, AlertsSection, FindingsSection, LogSection, MessagesSection, ReportReader, SettingsSection, hourLabel, useAction } from './sections'
import {
  Card, Disclosure, Empty, ErrorNote, HealthDot, IconButton, RUN_KIND_AR, RUN_STATUS_AR, Segmented, Tag, agentName, clock, setAgentNames, useView,
  type Overview, type Run,
} from './shared'

const TABS = [
  { key: 'today', label: 'اليوم', icon: Newspaper },
  { key: 'findings', label: 'الملاحظات', icon: ListChecks },
  { key: 'agents', label: 'الوكلاء', icon: Users },
  { key: 'system', label: 'النظام', icon: SlidersHorizontal },
] as const

const SYSTEM_VIEWS = ['settings', 'log', 'usage', 'messages', 'alerts'] as const
type SystemView = typeof SYSTEM_VIEWS[number]
const SYSTEM_VIEW_AR: Record<SystemView, string> = { settings: 'الإعدادات', log: 'السجل', usage: 'الاستهلاك', messages: 'المراسلات', alerts: 'التحذيرات' }

const oneOf = <T extends string>(list: readonly T[], value: string | undefined, fallback: T): T => (list as readonly string[]).includes(value ?? '') ? value as T : fallback

/** المكان الحالي من رابط الصفحة: #قسم/جزء/جزء. go يضيف خطوة للرجوع، ومع replace يبدّل في مكانه (تبويب داخلي). */
function useRoute(): [string[], (next: string[], replace?: boolean) => void] {
  const [parts, setParts] = useState<string[]>([])
  useEffect(() => {
    const read = () => setParts(window.location.hash.slice(1).split('/').filter(Boolean))
    read()
    window.addEventListener('hashchange', read)
    return () => window.removeEventListener('hashchange', read)
  }, [])
  const go = useCallback((next: string[], replace = false) => {
    const hash = `#${next.join('/')}`
    if (replace) {
      window.history.replaceState(null, '', hash)
      setParts(next)
    } else if (window.location.hash !== hash) {
      window.location.hash = hash
      window.scrollTo({ top: 0 })
    }
  }, [])
  return [parts, go]
}

export function AgentsDashboard() {
  const [route, go] = useRoute()
  const { data, error, loading, reload } = useView<Overview>('overview')
  // أسماء الوكلاء (ومنهم من أضافه المالك) لكل مكان يعرض وكيلًا بمفتاحه.
  if (data?.agents) setAgentNames(data.agents)

  // ما دام هناك تشغيل منتظر أو جارٍ، نحدّث اللوحة بهدوء كل 20 ثانية.
  const busy = (data?.active?.length ?? 0) > 0
  useEffect(() => {
    if (!busy) return
    const timer = window.setInterval(() => void reload(true), 20_000)
    return () => window.clearInterval(timer)
  }, [busy, reload])

  const tab = oneOf(TABS.map(item => item.key), route[0], 'today')
  const ready = data?.ready !== false
  const refresh = () => void reload(true)
  // ملاحظات وكيل «تحت المقارنة» لا يقرر فيها المدير أبدًا، فلا تدخل عدّاد «الملاحظات».
  const trial = data?.trialAgents ?? []
  const counted = data?.openFindings?.filter(item => item.type !== 'positive' && !trial.includes(item.agent_key)) ?? []
  const openCount = counted.length
  const urgentCount = counted.filter(item => item.severity === 'urgent').length

  return (
    <main dir="rtl" className="min-h-screen bg-[#f4f5ef] text-[#183d32]">
      <header className="sticky top-0 z-30 border-b border-[#dbe2d6] bg-[#f4f5ef]/95 backdrop-blur">
        <div className="mx-auto max-w-5xl px-3 md:px-6">
          <div className="flex items-center gap-2 py-2.5">
            <Link href="/dashboard" aria-label="رجوع إلى لوحة التحكم" title="لوحة التحكم" className="rounded-lg p-2 text-[#527367] hover:bg-white hover:text-[#183d32]"><ArrowRight size={20} /></Link>
            <h1 className="flex min-w-0 flex-1 items-center gap-2 text-base font-bold md:text-xl"><Bot size={24} className="shrink-0" /><span className="truncate">مساعد ياسمين الشام</span></h1>
            {data?.ready && (
              <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${data.bridgeOnline ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-[#a15c00]'}`} title="كمبيوتر المساعد في المحل">
                <span aria-hidden className={`h-2 w-2 rounded-full ${data.bridgeOnline ? 'bg-emerald-500' : 'bg-amber-400'}`} />
                {data.bridgeOnline ? 'متصل' : 'الكمبيوتر غير متصل'}
              </span>
            )}
            <IconButton label="تحديث" disabled={loading} onClick={() => void reload()}>{loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}</IconButton>
          </div>
          {data && ready && (
            <nav className="grid grid-cols-4 gap-1 pb-2 md:flex md:gap-1.5" role="tablist" aria-label="أقسام اللوحة">
              {TABS.map(item => {
                const Icon = item.icon
                const active = tab === item.key
                return (
                  <button
                    key={item.key} type="button" role="tab" aria-selected={active} onClick={() => go([item.key])}
                    className={`relative flex flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-1.5 text-xs font-semibold transition-colors md:flex-row md:gap-2 md:px-4 md:py-2 md:text-sm ${active ? 'bg-[#183d32] text-white' : 'text-[#527367] hover:bg-white hover:text-[#183d32]'}`}
                  >
                    <Icon size={18} />
                    <span>{item.label}</span>
                    {item.key === 'findings' && openCount > 0 && (
                      <span className={`absolute left-2 top-1 rounded-full px-1.5 text-[11px] font-bold tabular-nums md:static ${urgentCount > 0 ? 'bg-[#c9372c] text-white' : active ? 'bg-white/20 text-white' : 'bg-[#e6ebe0] text-[#183d32]'}`}>{openCount}</span>
                    )}
                  </button>
                )
              })}
            </nav>
          )}
        </div>
      </header>

      <div className="mx-auto max-w-5xl px-3 py-5 md:px-6 md:py-6">
        <ErrorNote>{error}</ErrorNote>
        {!data ? (loading ? <Empty>جاري التحميل…</Empty> : null) : !ready ? (
          <Card title="النظام لم يُفعَّل بعد">
            <div className="space-y-2 px-5 py-4 text-sm leading-7">
              <p>{data.error}</p>
              <p className="text-[#627367]">بعد تطبيق الهجرة تظهر هنا تقارير الوكلاء، ويمكنك تشغيلهم وضبط مواعيدهم من «النظام».</p>
            </div>
          </Card>
        ) : (
          <>
            {tab === 'today' && <TodaySection data={data} onChanged={refresh} onOpenSettings={() => go(['system', 'settings'])} />}
            {tab === 'findings' && (
              <FindingsSection agents={data.agents} trial={trial} agent={route[1] ?? ''} onAgent={key => go(key ? ['findings', key] : ['findings'], true)} onChanged={refresh} />
            )}
            {tab === 'agents' && (
              <AgentsSection
                data={data} agentKey={route[1] ?? ''} view={oneOf(AGENT_VIEWS, route[2], 'chat')}
                onOpen={key => go(key ? ['agents', key] : ['agents'])}
                onView={(key: string, view: AgentView) => go(['agents', key, view], true)}
                onChanged={refresh}
                onOpenFindings={key => go(['findings', key])}
                onOpenLog={key => go(['system', 'log', key])}
              />
            )}
            {tab === 'system' && (
              <SystemSection
                data={data} view={oneOf(SYSTEM_VIEWS, route[1], 'settings')} logAgent={route[2] ?? ''}
                onView={view => go(['system', view], true)} onLogAgent={key => go(key ? ['system', 'log', key] : ['system', 'log'], true)} onChanged={refresh}
              />
            )}
          </>
        )}
      </div>
    </main>
  )
}

// ---------------------------------------------------------------- اليوم

type RunWhat = 'cycle' | 'manager' | 'weekly'
const RUN_OPTIONS: { what: RunWhat; label: string; hint: string }[] = [
  { what: 'cycle', label: 'الدورة كاملة الآن', hint: 'كل الوكلاء ثم المدير. نحو 20 إلى 30 دقيقة.' },
  { what: 'manager', label: 'المدير فقط', hint: 'يكتب التقرير على مراجعات اليوم الموجودة.' },
  { what: 'weekly', label: 'التقرير الأسبوعي', hint: 'ملخص الأسبوع من المدير.' },
]

function RunMenu({ disabled, busy, bridgeOnline, onRun }: { disabled: boolean; busy: boolean; bridgeOnline: boolean; onRun: (what: RunWhat) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative shrink-0">
      <button
        type="button" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(value => !value)}
        className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#183d32] px-3.5 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#245345] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}تشغيل<ChevronDown size={15} className={open ? 'rotate-180' : ''} />
      </button>
      {open && (
        <>
          <button type="button" aria-hidden tabIndex={-1} className="fixed inset-0 z-30 cursor-default" onClick={() => setOpen(false)} />
          <div role="menu" className="absolute left-0 z-40 mt-2 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-[#dbe2d6] bg-white shadow-lg">
            {RUN_OPTIONS.map(item => (
              <button key={item.what} type="button" role="menuitem" onClick={() => { setOpen(false); onRun(item.what) }} className="block w-full border-b border-[#eef1ea] px-4 py-3 text-right last:border-b-0 hover:bg-[#f4f6f0]">
                <span className="block text-sm font-bold">{item.label}</span>
                <span className="block text-xs leading-5 text-[#627367]">{item.hint}</span>
              </button>
            ))}
            {!bridgeOnline && <p className="bg-amber-50 px-4 py-2 text-xs leading-5 text-[#a15c00]">كمبيوتر المساعد غير متصل: يبدأ التشغيل حين يتصل.</p>}
          </div>
        </>
      )}
    </div>
  )
}

const activeLabel = (item: Overview['active'][number]) =>
  item.kind === 'chat' ? 'محادثة' : item.request === 'cycle' ? 'الدورة كاملة' : item.request === 'weekly' ? 'أسبوعي' : RUN_KIND_AR[item.kind as Run['kind']]

function TodaySection({ data, onChanged, onOpenSettings }: { data: Overview; onChanged: () => void; onOpenSettings: () => void }) {
  const { busy, error, act } = useAction(onChanged)
  const working = data.active.length > 0
  const current = data.active.find(item => item.status === 'processing') ?? data.active[0]
  const waiting = data.active.filter(item => item !== current).length
  const failed = data.runs.filter(item => item.status === 'failed' && item.run_date === data.today)
  const pendingAlerts = data.alerts.filter(item => item.status !== 'acked')
  const hasToday = data.report?.report_date === data.today
  const lastHealth = failed.length > 0 ? 'watch' : hasToday ? 'good' : null

  return (
    <div className="space-y-4">
      <ErrorNote>{error}</ErrorNote>

      <section className="rounded-2xl border border-[#dbe2d6] bg-white">
        <div className="flex items-center gap-3 px-4 py-3 md:px-5">
          <span className="flex w-4 shrink-0 justify-center">{working ? <Loader2 size={16} className="animate-spin text-[#2f7a55]" /> : <HealthDot health={lastHealth} />}</span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold leading-6">
              {working && current
                ? <>يعمل الآن: {agentName(current.agent_key)}{waiting > 0 && <span className="font-normal text-[#627367]"> · و{waiting} بالانتظار</span>}</>
                : hasToday && data.report ? `تقرير اليوم جاهز · ${clock(data.report.created_at)}` : 'لا تقرير لليوم بعد'}
            </p>
            <p className="text-xs leading-5 text-[#627367]">
              {data.settings?.enabled ? `الدورة اليومية كل يوم ${hourLabel(data.settings.run_hour)}` : 'الدورة اليومية التلقائية موقوفة'}
              {' · '}<button type="button" onClick={onOpenSettings} className="font-semibold text-[#2f7a55] hover:underline">تغيير</button>
            </p>
          </div>
          <RunMenu disabled={!!busy || working} busy={!!busy} bridgeOnline={data.bridgeOnline} onRun={what => void act(what, { action: 'run', what })} />
        </div>
        {working && (
          <ul className="divide-y divide-[#eef1ea] border-t border-[#e8ece3]">
            {data.active.map(item => (
              <li key={item.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm md:px-5">
                {item.status === 'processing' ? <Loader2 size={14} className="animate-spin text-[#2f7a55]" /> : <span className="h-2 w-2 rounded-full bg-amber-400" />}
                <b>{agentName(item.agent_key)}</b>
                <Tag>{activeLabel(item)}</Tag>
                <span className="text-xs text-[#627367]">{RUN_STATUS_AR[item.status as Run['status']]} · طُلب {clock(item.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {failed.length > 0 && (
        <Card>
          <Disclosure title="تشغيلات فشلت اليوم" count={failed.length} note="الجسر يعيد المحاولة مرة تلقائيًا. إن تكرر الفشل فالسبب مكتوب هنا.">
            <ul className="divide-y divide-[#eef1ea] border-t border-[#e8ece3]">
              {failed.map(item => <li key={item.id} className="px-4 py-3 text-sm leading-7 md:px-5"><b>{agentName(item.agent_key)}</b> · {clock(item.created_at)} · <span className="text-[#b3261e]">{item.error}</span></li>)}
            </ul>
          </Disclosure>
        </Card>
      )}

      {pendingAlerts.length > 0 && (
        <section>
          <h2 className="mb-2 px-1 text-sm font-bold text-[#b3261e]">تحذيرات لم تطّلع عليها ({pendingAlerts.length})</h2>
          <Card><ul className="divide-y divide-[#e8ece3]">{pendingAlerts.map(alert => <AlertItem key={alert.id} alert={alert} onChanged={onChanged} />)}</ul></Card>
        </section>
      )}

      <ReportReader latest={data.report} latestCited={data.citedFindings} today={data.today} onChanged={onChanged} />
    </div>
  )
}

// ---------------------------------------------------------------- النظام

function SystemSection({ data, view, logAgent, onView, onLogAgent, onChanged }: {
  data: Overview; view: SystemView; logAgent: string; onView: (view: SystemView) => void; onLogAgent: (key: string) => void; onChanged: () => void
}) {
  const pendingAlerts = data.alerts.filter(item => item.status !== 'acked').length
  return (
    <div className="space-y-4">
      <Segmented
        label="أقسام النظام" value={view} onChange={onView}
        items={SYSTEM_VIEWS.map(key => ({ key, label: SYSTEM_VIEW_AR[key], ...(key === 'alerts' && pendingAlerts > 0 ? { count: pendingAlerts } : {}) }))}
      />
      {view === 'settings' && data.settings && <SettingsSection settings={data.settings} bridgeOnline={data.bridgeOnline} onChanged={onChanged} />}
      {view === 'log' && <LogSection agents={data.agents} agent={logAgent} onAgent={onLogAgent} />}
      {view === 'usage' && <UsageSection />}
      {view === 'messages' && <MessagesSection />}
      {view === 'alerts' && <AlertsSection alertsLive={!!data.settings?.alerts_live} onChanged={onChanged} />}
    </div>
  )
}
