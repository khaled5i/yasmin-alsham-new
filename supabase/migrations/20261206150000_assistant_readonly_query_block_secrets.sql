-- =============================================================================
-- المساعد الذكي: منع قراءة الأعمدة الحساسة تقنيًا عبر assistant_readonly_query
-- =============================================================================
-- لماذا: اختبار 2026-12-06 (docs/assistant/TEST-REPORT-2026-12-06.md، البند 8). المساعد رفض إعطاء
-- access_token_hash لأن تعليماته تمنعه، لكن الدالة نفسها تسمح بقراءته وبقراءة رموز أخرى. قبل توسيع
-- المساعد للموظفين يجب أن يكون المنع في القاعدة، لا في التعليمات فقط.
--
-- الأعمدة المطابقة في public وقت الكتابة (token|hash|p256dh|endpoint|secret|password|api_key):
--   fabric_store_orders.access_token_hash، fabric_store_payment_attempts.reconcile_claim_token،
--   fabric_store_refunds.claim_token، income/orders/women_workshop_transactions.alostaz_*sync_token،
--   print_jobs.job_token و payload_hash، staff_push_subscriptions.endpoint و p256dh،
--   walk_in_queue.session_token، whatsapp_clicks.visitor_hash.
--
-- ثلاث طبقات (والباقي كما في 20261205140000 حرفيًا):
--   1. نص الاستعلام يذكر اسمًا حساسًا ⇒ رفض (يمنع select access_token_hash … وكذلك where على الرموز).
--   2. كل صف ناتج تُحذف منه المفاتيح الحساسة في المستوى الأعلى ⇒ select * from income يبقى يعمل بلا الرموز.
--   3. إن بقي مفتاح حساس متداخلًا (to_jsonb(o) أو row_to_json داخل عمود) ⇒ رفض النتيجة كلها.
-- جدول staff_push_subscriptions مرفوض بالاسم أيضًا (لا شيء فيه يحتاجه المساعد).
--
-- لا تغيير في التوقيع ولا الصلاحيات: create or replace بنفس (text, integer)، والصلاحيات تُعاد كما كانت.
--
-- التراجع: أعد تشغيل تعريف الدالة من 20261205140000_assistant_chat.sql (الأسطر create or replace function
-- public.assistant_readonly_query … ثم revoke/grant)، فيرجع كما كان.
-- =============================================================================

create or replace function public.assistant_readonly_query(p_sql text, p_max_rows integer default 200)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
set statement_timeout = '10s'
as $$
declare
  cleaned text := regexp_replace(btrim(coalesce(p_sql, '')), ';\s*$', '');
  sensitive constant text := '(token|hash|p256dh|endpoint|secret|password|api_key)';
  result jsonb;
begin
  if cleaned = '' or length(cleaned) > 8000 then
    raise exception 'الاستعلام فارغ أو أطول من المسموح';
  end if;
  if position(';' in cleaned) > 0 then
    raise exception 'استعلام واحد فقط بلا فاصلة منقوطة';
  end if;
  if cleaned !~* '^\s*(select|with)\M' then
    raise exception 'يُسمح باستعلامات SELECT فقط';
  end if;
  if cleaned ~* '\m(auth|vault|private|storage|pgsodium|net|cron|extensions|supabase_functions|supabase_migrations|realtime|graphql|pg_catalog)\M\s*"?\s*\.'
     or cleaned ~* 'u&\s*"'
     or cleaned ~* '\m(pg_read_file|pg_read_binary_file|pg_ls_dir|pg_stat_file|lo_import|lo_export|lo_get|dblink|dblink_exec|pg_sleep|set_config|pg_terminate_backend|pg_cancel_backend|http_get|http_post)\M' then
    raise exception 'الاستعلام يستعمل مخططًا أو دالة غير مسموحة';
  end if;
  -- (1) أعمدة الرموز والمفاتيح وجدول اشتراكات الإشعارات لا تُذكر أصلًا.
  if cleaned ~* sensitive or cleaned ~* 'staff_push_subscriptions' then
    raise exception 'الاستعلام يذكر عمودًا أو جدولًا حساسًا (رموز، مفاتيح، اشتراكات الإشعارات)؛ هذه لا تُقرأ من المساعد';
  end if;

  perform set_config('transaction_read_only', 'on', true);
  -- (2) المفاتيح الحساسة تُحذف من كل صف (select * يبقى ممكنًا على جداول فيها رموز).
  execute format(
    'select coalesce(jsonb_agg((select coalesce(jsonb_object_agg(e.key, e.value), ''{}''::jsonb) from jsonb_each(to_jsonb(q)) e where e.key !~* %L)), ''[]''::jsonb) '
      || 'from (select * from (%s) assistant_inner limit %s) q',
    sensitive, cleaned, least(greatest(coalesce(p_max_rows, 200), 1), 500)
  ) into result;
  -- (3) مفتاح حساس متداخل داخل عمود (to_jsonb لصف كامل مثلًا) ⇒ لا تُرجع شيئًا.
  if result::text ~* ('"[^"]*' || sensitive || '[^"]*"\s*:') then
    raise exception 'النتيجة فيها عمود حساس متداخل؛ اختر الأعمدة بأسمائها بدل الصف كاملًا';
  end if;
  return result;
end;
$$;

revoke all on function public.assistant_readonly_query(text, integer) from public, anon, authenticated;
grant execute on function public.assistant_readonly_query(text, integer) to service_role;
