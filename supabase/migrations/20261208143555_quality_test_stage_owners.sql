-- =============================================================================
-- كل مرحلة اختبار جودة لها صاحبها (8 ديسمبر 2026)
--
-- قرار المالك: اختبار البروفا الأولى بحساب حسام فقط، والبروفا الثانية والفستان
-- النهائي بحساب أرمان فقط، ورولامين بلا اختبارات.
--
-- الطريقة: أربع صلاحيات جديدة في كتالوج الصلاحيات (قسم «اختبارات الجودة»)، واحدة لكل
-- مرحلة. افتراضها لمدير الورشة كما كان الحال قبل الهجرة (فلا يتغيّر شيء لغير الثلاثة)،
-- ثم تخصيص للثلاثة يطفئ ما ليس لهم. المالك يقدر يغيّر التوزيع لاحقاً من
-- «إدارة العمال ← الصلاحيات» بلا أي كود.
--
-- الفرض في القاعدة: trigger على order_quality_review_attempts يرفض حفظ اختبار ممن لا
-- يملك صلاحية مرحلته (quality_test_stage_not_allowed)، فلا يكفي إخفاء الزر في الواجهة.
--
-- «تعديلات ما بعد التسليم» (الاختبار الرابع) لم يذكره المالك: أُسند لأرمان مع النهائي.
--
-- مرآة الكتالوج: src/lib/staff-permissions.ts
-- الفحص:        node scripts/check-staff-permissions-sync.cjs
-- الترتيب:      تُطبَّق هذه الهجرة قبل نشر الكود (الكود الجديد يقرأ المفاتيح من القاعدة).
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1) الكتالوج
-- -----------------------------------------------------------------------------
insert into public.staff_permission_catalog (key, owner_only, default_worker_types) values
  ('quality.test_first_proof',           false, '{workshop_manager}'),
  ('quality.test_second_proof',          false, '{workshop_manager}'),
  ('quality.test_final_dress',           false, '{workshop_manager}'),
  ('quality.test_post_delivery',         false, '{workshop_manager}')
on conflict (key) do update
  set owner_only = excluded.owner_only,
      default_worker_types = excluded.default_worker_types;

-- -----------------------------------------------------------------------------
-- 2) توزيع المراحل على الثلاثة (يُدمج مع تخصيصهم الحالي ولا يمسّ غيره)
-- -----------------------------------------------------------------------------
insert into public.staff_permissions (user_id, overrides, updated_at)
select u.id, v.overrides, now()
from (values
  -- حسام: البروفا الأولى فقط
  ('98a58114-f886-4d11-982d-ae80bf3c6e88'::uuid, jsonb_build_object(
    'quality.test_first_proof', true,
    'quality.test_second_proof', false,
    'quality.test_final_dress', false,
    'quality.test_post_delivery', false)),
  -- أرمان: البروفا الثانية + الفستان النهائي (+ ما بعد التسليم)
  ('854cce8d-173f-484d-906b-e0b0b04f304e'::uuid, jsonb_build_object(
    'quality.test_first_proof', false,
    'quality.test_second_proof', true,
    'quality.test_final_dress', true,
    'quality.test_post_delivery', true)),
  -- رولامين: بلا اختبارات
  ('50b23f7b-c473-4b76-8f41-2a81ef25be54'::uuid, jsonb_build_object(
    'quality.test_first_proof', false,
    'quality.test_second_proof', false,
    'quality.test_final_dress', false,
    'quality.test_post_delivery', false))
) as v(user_id, overrides)
join public.users as u on u.id = v.user_id
on conflict (user_id) do update
  set overrides = public.staff_permissions.overrides || excluded.overrides,
      updated_at = excluded.updated_at;

-- -----------------------------------------------------------------------------
-- 3) الفرض عند الحفظ
-- -----------------------------------------------------------------------------
create or replace function private.enforce_quality_test_stage_permission()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- بلا مستخدم (مفتاح الخدمة/صيانة): trigger التحضير هو من يرفض أو يسمح.
  if (select auth.uid()) is null then
    return new;
  end if;

  if not public.staff_can('quality.test_' || new.stage) then
    raise exception 'quality_test_stage_not_allowed';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_quality_test_stage_permission() from public, anon, authenticated;

drop trigger if exists enforce_quality_test_stage_permission on public.order_quality_review_attempts;
create trigger enforce_quality_test_stage_permission
  before insert on public.order_quality_review_attempts
  for each row execute function private.enforce_quality_test_stage_permission();

commit;
