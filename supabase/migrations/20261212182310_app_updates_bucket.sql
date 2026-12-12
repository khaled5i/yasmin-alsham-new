-- =============================================================================
-- التحديث الذاتي لتطبيقات المحل على أندرويد (الفقاعة، جسر واتساب): حاوية خاصة لملفات النسخ.
--   <app>/latest.json و <app>/<versionCode>/part-NNN (src/lib/app-updates.ts)
-- النشر: scripts/app-updates/publish.mjs (مفتاح الخدمة). التنزيل: src/app/api/app-updates/route.ts (توقيع HMAC).
-- الوصول: مفتاح الخدمة فقط؛ لا سياسات على storage.objects، فلا رابط عام (التطبيقات فيها مفاتيح سرية).
--
-- التراجع:
--   delete from storage.objects where bucket_id = 'app-updates';
--   delete from storage.buckets where id = 'app-updates';
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('app-updates', 'app-updates', false, 52428800, array['application/octet-stream', 'application/json'])
on conflict (id) do nothing;
