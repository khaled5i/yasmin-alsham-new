-- =============================================================================
-- المساعد الذكي — المرحلة 1: التقرير اليومي للمسؤولين
--
-- سطر واحد لكل يوم (بتوقيت الرياض):
--   facts   : أرقام اليوم وقوائمه، تُحسب باستعلامات ثابتة (src/lib/assistant/daily-report.ts) لا بالذكاء الاصطناعي.
--   summary : «أهم ما يحتاج انتباهك» يكتبه Opus من facts عبر جسر كمبيوتر المالك (scripts/ai-bridge).
--
-- من ينشئ السطر:
--   - الجسر تلقائيًا كل صباح (أو عند أول تشغيل للكمبيوتر بعد الموعد).
--   - زر «تحديث» في الصفحة: الخادم يحسب facts فورًا ويضع status = 'pending' ليكتب الجسر الملخص.
--
-- الوصول: الخادم (service role) والجسر فقط. RLS مفعّل بلا سياسات، وصلاحيات anon/authenticated مسحوبة.
-- الصفحة تقرأ عبر /api/assistant/daily-report/ (صلاحية reports.view).
--
-- التراجع:
--   drop table if exists public.assistant_daily_reports;
-- =============================================================================

create table if not exists public.assistant_daily_reports (
  id uuid primary key default gen_random_uuid(),
  report_date date not null unique,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'done', 'failed')),
  facts jsonb,
  summary text,
  model text,
  error text,
  requested_by uuid,
  bridge_host text,
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

alter table public.assistant_daily_reports enable row level security;
revoke all on public.assistant_daily_reports from anon, authenticated;

comment on table public.assistant_daily_reports is
  'التقرير اليومي للمساعد الذكي: أرقام اليوم (facts) وملخص Opus (summary)، سطر لكل يوم بتوقيت الرياض';
