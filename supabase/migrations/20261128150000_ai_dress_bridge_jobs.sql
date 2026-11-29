-- =============================================================================
-- جسر توليد صورة الفستان عبر كمبيوتر المالك (اشتراكا Claude وChatGPT بدل الـ API المدفوع)
--
-- الموقع (من أي جهاز) ينشئ مهمة في ai_dress_jobs، وبرنامج الجسر على كمبيوتر المالك
-- (scripts/ai-bridge) يستلمها: Opus يكتب الوصف، وCodex يرسم الصورة، ثم يرفعها ويحدّث المهمة.
-- ai_bridge_status: نبضة الجسر كل 30 ثانية حتى يعرف الموقع هل الكمبيوتر متصل.
--
-- الجدول نفسه سجلّ لكل توليد (عبر الجسر أو عبر الـ API المدفوع): الوصف الذي كُتب،
-- والصور المختارة، والمحرّك، حتى يُشخَّص أي نتيجة سيئة مباشرة.
--
-- الوصول: الخادم (service role) والجسر فقط. RLS مفعّل بلا سياسات، وصلاحيات anon/authenticated مسحوبة.
-- input (الصور base64) يُمسح عند انتهاء المهمة؛ يبقى input_meta الخفيف للتشخيص.
--
-- التراجع:
--   drop function if exists public.ai_dress_job_append_image(uuid, text);
--   drop table if exists public.ai_dress_jobs;
--   drop table if exists public.ai_bridge_status;
-- =============================================================================

create table if not exists public.ai_dress_jobs (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references public.orders(id) on delete set null,
  requested_by uuid not null,
  via text not null default 'bridge' check (via in ('bridge', 'api')),
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'done', 'failed', 'cancelled')),
  stage text,
  input jsonb,
  input_meta jsonb not null default '{}'::jsonb,
  prompt text,
  prompt_engine text,
  image_engine text,
  image_url text,
  error text,
  bridge_host text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create index if not exists ai_dress_jobs_pending_idx
  on public.ai_dress_jobs (created_at) where status = 'pending';
create index if not exists ai_dress_jobs_order_idx
  on public.ai_dress_jobs (order_id, created_at desc);

create table if not exists public.ai_bridge_status (
  id text primary key,
  last_seen timestamptz not null default now(),
  info jsonb not null default '{}'::jsonb
);

alter table public.ai_dress_jobs enable row level security;
alter table public.ai_bridge_status enable row level security;
revoke all on public.ai_dress_jobs from anon, authenticated;
revoke all on public.ai_bridge_status from anon, authenticated;

-- يضيف رابط الصورة إلى صور الطلب المولّدة دفعة واحدة (بلا قراءة ثم كتابة)، ولا يكرره.
-- يستدعيه الجسر حتى تُحفظ الصورة في الطلب حتى لو أُغلقت الصفحة قبل انتهاء التوليد.
create or replace function public.ai_dress_job_append_image(p_order_id uuid, p_url text)
returns void
language sql
set search_path = ''
as $$
  update public.orders
     set ai_generated_images = coalesce(ai_generated_images, '[]'::jsonb) || to_jsonb(p_url)
   where id = p_order_id
     and not (coalesce(ai_generated_images, '[]'::jsonb) @> to_jsonb(array[p_url]));
$$;

revoke all on function public.ai_dress_job_append_image(uuid, text) from public, anon, authenticated;
grant execute on function public.ai_dress_job_append_image(uuid, text) to service_role;

comment on table public.ai_dress_jobs is
  'مهام وسجل توليد صورة الفستان: عبر جسر كمبيوتر المالك (اشتراكات) أو عبر الـ API المدفوع';
comment on table public.ai_bridge_status is
  'نبضة جسر الذكاء الاصطناعي على كمبيوتر المالك (last_seen كل 30 ثانية)';
