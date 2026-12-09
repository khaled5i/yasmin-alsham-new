-- =============================================================================
-- نظام الوكلاء «مساعد ياسمين الشام» — الخطة: docs/agents/PLAN.md
--
-- وكيل متخصص لكل قسم (Opus) يراجع يوم أمس كل صباح ويرفع ملاحظات بدليل،
-- ومدير (Fable) يدمجها ويرد على الوكلاء ويكتب ملخصًا يوميًا وتقريرًا أسبوعيًا للمالك.
-- الوكلاء يقرأون ويقترحون فقط: لا يكتبون في جداول العمل (الطلبات، المال، العمال).
--
-- الجداول:
--   agent_settings      : مفتاح التشغيل العام والمواعيد (سطر واحد id = 'main').
--   agents              : تعريف كل وكيل (النموذج، مفعّل، وضع الظل).
--   agent_runs          : كل تشغيل (يومي، سؤال متابعة من المدير، أسبوعي، مهمة من اللوحة).
--   agent_metrics_daily : مؤشرات كل قسم بالأرقام لكل يوم (من استعلامات ثابتة، لا من النموذج).
--   agent_findings      : سجل الملاحظات بحالاتها (البصمة = الوكيل + الموضوع).
--   agent_reports       : ملخص المدير اليومي والتقرير الأسبوعي.
--   agent_messages      : المراسلة بين المدير والوكلاء (سؤال، جواب، توجيه، قرار).
--   agent_memory        : ذاكرة كل وكيل (دروسه، توجيهات المدير، ملاحظات المالك).
--   agent_instructions  : أوامر المالك من اللوحة (لوكيل أو للكل).
--   agent_alerts        : التحذيرات العاجلة التي رفعها المدير.
--
-- الوصول: الخادم (service role) والجسر فقط. RLS مفعّل بلا سياسات، وصلاحيات anon/authenticated مسحوبة.
-- اللوحة تقرأ وتكتب عبر /api/agents/ (المدير الأكبر فقط).
--
-- التراجع:
--   drop table if exists public.agent_alerts, public.agent_instructions, public.agent_memory,
--     public.agent_messages, public.agent_reports, public.agent_findings, public.agent_metrics_daily,
--     public.agent_runs, public.agents, public.agent_settings;
-- =============================================================================

create table if not exists public.agent_settings (
  id text primary key default 'main' check (id = 'main'),
  -- مفتاح التشغيل العام: false = الجسر لا يشغّل أي وكيل من نفسه (المهام اليدوية من اللوحة تبقى ممكنة).
  enabled boolean not null default false,
  -- ساعة بدء الدورة اليومية بتوقيت الرياض (تراجع يوم أمس).
  run_hour smallint not null default 5 check (run_hour between 0 and 23),
  -- يوم التقرير الأسبوعي: 0 = الأحد … 6 = السبت، وساعته.
  weekly_dow smallint not null default 6 check (weekly_dow between 0 and 6),
  weekly_hour smallint not null default 20 check (weekly_hour between 0 and 23),
  -- false = التحذيرات العاجلة تُسجَّل فقط ولا تُرسل للجوال.
  alerts_live boolean not null default false,
  max_alerts_per_day smallint not null default 3 check (max_alerts_per_day between 0 and 20),
  -- إشعار الجوال بملخص المدير اليومي.
  digest_push boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.agent_settings (id) values ('main') on conflict (id) do nothing;

create table if not exists public.agents (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  name text not null,
  role text not null check (role in ('specialist', 'manager')),
  model text not null,
  enabled boolean not null default true,
  -- وضع الظل: يعمل ويكتب، وملاحظاته لا تدخل ملخص الجوال حتى يُطفأ الظل.
  shadow boolean not null default true,
  sort smallint not null default 0,
  max_findings smallint not null default 8 check (max_findings between 1 and 20),
  -- مستوى التفكير (null = الافتراضي للمحرك). Claude/Codex: --effort / model_reasoning_effort، Gemini: نسخة الموديل.
  effort text check (effort in ('low', 'medium', 'high', 'xhigh', 'max')),
  -- إن رُفض الموديل أو نفد رصيده (مثل Fable) يُعاد التشغيل مرة بهذا الموديل.
  fallback_model text default 'claude-opus-5-5',
  -- وكيل أضافه المالك من اللوحة: بلا استعلامات ثابتة، مهمته وتعليماته من هنا، ويحقق بأدوات القراءة.
  custom boolean not null default false,
  mission text,
  instructions text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.agents (key, name, role, model, sort) values
  ('reception',    'الاستقبال والطلبات الحديثة', 'specialist', 'claude-opus-5-5', 1),
  ('first_proof',  'البروفا الأولى',             'specialist', 'claude-opus-5-5', 2),
  ('second_proof', 'البروفا الثانية',            'specialist', 'claude-opus-5-5', 3),
  ('final_dress',  'الفستان النهائي والتسليم',   'specialist', 'claude-opus-5-5', 4),
  ('alterations',  'قسم التعديلات',              'specialist', 'claude-opus-5-5', 5),
  ('workers',      'العمال',                     'specialist', 'claude-opus-5-5', 6),
  ('finance',      'المال والصندوق',             'specialist', 'claude-opus-5-5', 7),
  ('system',       'صحة النظام والبيانات',       'specialist', 'claude-opus-5-5', 8),
  ('manager',      'المدير',                     'manager',    'claude-fable-5-2', 9)
on conflict (key) do nothing;

create table if not exists public.agent_runs (
  id uuid primary key default gen_random_uuid(),
  agent_key text not null references public.agents (key),
  kind text not null check (kind in ('daily', 'followup', 'weekly', 'task', 'chat')),
  -- اليوم الذي يراجعه التشغيل (بتوقيت الرياض)، لا يوم التشغيل نفسه.
  run_date date not null,
  status text not null default 'queued' check (status in ('queued', 'processing', 'done', 'failed')),
  -- نص المهمة (من اللوحة) أو سؤال المدير (followup).
  request text,
  requested_by uuid,
  facts jsonb,
  summary text,
  health text check (health in ('good', 'watch', 'bad')),
  -- جواب الوكيل على سؤال المدير أو نتيجة المهمة.
  answer text,
  model text,
  -- المحرك ومستوى التفكير والاستهلاك: {input, output, cache_read, cache_write, reasoning, cost_usd}
  engine text,
  effort text,
  usage jsonb,
  -- الموديل المطلوب أصلًا إن رُفض وأُعيد التشغيل بالبديل.
  fallback_from text,
  prompt_version text,
  tool_calls integer,
  duration_ms integer,
  -- مسار العمل للمراجعة: الأدوات ومدخلاتها ونتائجها المقطوعة.
  trace jsonb,
  -- ما خرج من التشغيل غير الملاحظات: نقص البيانات، ما أُغلق، الدروس
  output jsonb,
  error text,
  bridge_host text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create unique index if not exists agent_runs_one_daily on public.agent_runs (agent_key, run_date) where kind = 'daily';
create unique index if not exists agent_runs_one_weekly on public.agent_runs (agent_key, run_date) where kind = 'weekly';
create index if not exists agent_runs_queue on public.agent_runs (status, created_at) where status in ('queued', 'processing');
create index if not exists agent_runs_by_date on public.agent_runs (run_date desc, agent_key);
create index if not exists agent_runs_by_agent on public.agent_runs (agent_key, created_at desc);

create table if not exists public.agent_metrics_daily (
  agent_key text not null references public.agents (key),
  metric_date date not null,
  metric_key text not null,
  value numeric not null,
  primary key (agent_key, metric_date, metric_key)
);

create table if not exists public.agent_findings (
  id uuid primary key default gen_random_uuid(),
  agent_key text not null references public.agents (key),
  -- الموضوع الثابت الذي يختاره الوكيل (a-z0-9-): نفس المشكلة غدًا = نفس السطر.
  fingerprint text not null,
  type text not null check (type in ('problem', 'risk', 'improvement', 'data_gap', 'positive')),
  severity text not null check (severity in ('urgent', 'important', 'normal')),
  title text not null,
  detail text not null,
  suggestion text,
  -- { orders: [أرقام], alterations: [أرقام], metrics: { مفتاح: قيمة } } — يتحقق الخادم من وجودها قبل الحفظ.
  evidence jsonb not null default '{}'::jsonb,
  responsible text,
  responsible_name text,
  confidence text check (confidence in ('high', 'medium', 'low')),
  status text not null default 'new' check (status in ('new', 'confirmed', 'rejected', 'merged', 'resolved')),
  manager_note text,
  merged_into uuid references public.agent_findings (id),
  owner_feedback text check (owner_feedback in ('useful', 'not_useful')),
  owner_note text,
  first_seen date not null,
  last_seen date not null,
  occurrences integer not null default 1,
  last_run_id uuid references public.agent_runs (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  -- لماذا أغلقها الوكيل (ما الذي تغيّر)
  resolved_note text,
  unique (agent_key, fingerprint)
);
create index if not exists agent_findings_open on public.agent_findings (status, last_seen desc);

create table if not exists public.agent_reports (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('manager_daily', 'manager_weekly')),
  -- اليوم المراجَع (اليومي) أو آخر يوم في الأسبوع (الأسبوعي).
  report_date date not null,
  title text,
  body text not null,
  -- أهم النقاط كقائمة: [{ text, severity, finding_ids }]
  highlights jsonb not null default '[]'::jsonb,
  model text,
  run_id uuid references public.agent_runs (id),
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  unique (kind, report_date)
);

create table if not exists public.agent_messages (
  id uuid primary key default gen_random_uuid(),
  run_date date not null,
  from_key text not null,
  to_key text not null,
  kind text not null check (kind in ('question', 'answer', 'directive', 'decision')),
  body text not null,
  finding_id uuid references public.agent_findings (id),
  created_at timestamptz not null default now()
);
create index if not exists agent_messages_by_date on public.agent_messages (run_date desc, created_at);

create table if not exists public.agent_memory (
  id uuid primary key default gen_random_uuid(),
  agent_key text not null references public.agents (key),
  -- lesson = تعلّمه الوكيل بنفسه · directive = توجيه من المدير · owner = من المالك (تقييم ملاحظة أو تصحيح).
  kind text not null check (kind in ('lesson', 'directive', 'owner')),
  content text not null,
  source text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid
);
create index if not exists agent_memory_active on public.agent_memory (agent_key, created_at desc) where active;

create table if not exists public.agent_instructions (
  id uuid primary key default gen_random_uuid(),
  -- null = لكل الوكلاء والمدير.
  agent_key text references public.agents (key),
  content text not null,
  active boolean not null default true,
  expires_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.agent_alerts (
  id uuid primary key default gen_random_uuid(),
  source_agent text not null,
  finding_id uuid references public.agent_findings (id),
  title text not null,
  body text not null,
  evidence jsonb not null default '{}'::jsonb,
  -- recorded = سُجّل فقط (alerts_live مطفأ أو تجاوز السقف) · sent = أُرسل للجوال · acked = رآه المالك.
  status text not null default 'recorded' check (status in ('recorded', 'sent', 'acked')),
  owner_feedback text check (owner_feedback in ('useful', 'not_useful')),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  acked_at timestamptz
);

-- صلاحية اللوحة: للمدير الأكبر فقط (src/lib/staff-permissions.ts)
insert into public.staff_permission_catalog (key, owner_only, default_worker_types) values
  ('assistant.agents', true, '{}')
on conflict (key) do update
  set owner_only = excluded.owner_only,
      default_worker_types = excluded.default_worker_types;

alter table public.agent_settings enable row level security;
alter table public.agents enable row level security;
alter table public.agent_runs enable row level security;
alter table public.agent_metrics_daily enable row level security;
alter table public.agent_findings enable row level security;
alter table public.agent_reports enable row level security;
alter table public.agent_messages enable row level security;
alter table public.agent_memory enable row level security;
alter table public.agent_instructions enable row level security;
alter table public.agent_alerts enable row level security;

revoke all on public.agent_settings, public.agents, public.agent_runs, public.agent_metrics_daily,
  public.agent_findings, public.agent_reports, public.agent_messages, public.agent_memory,
  public.agent_instructions, public.agent_alerts from anon, authenticated;

comment on table public.agents is 'نظام الوكلاء: تعريف كل وكيل (docs/agents/PLAN.md)';
comment on table public.agent_findings is 'نظام الوكلاء: سجل الملاحظات بحالاتها؛ البصمة = الوكيل + الموضوع';
comment on table public.agent_memory is 'نظام الوكلاء: ذاكرة كل وكيل (دروس، توجيهات المدير، ملاحظات المالك)';
