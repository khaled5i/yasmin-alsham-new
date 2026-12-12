-- =============================================================================
-- جسر واتساب المؤقت (جوال المحل ⇒ الموقع)، لحين موافقة Meta على الربط الرسمي
--
-- تطبيق android/whatsappbridge على جوال المحل:
--   1. يقرأ إشعارات واتساب للأعمال ⇒ whatsapp_messages بـ phone_number_id = 'device' (واردة فقط تقريبًا).
--   2. يرفع ملفات الفويس (opus) من مجلد واتساب ⇒ هذه الحاوية تحت voice/.
--   3. يرفع النسخة الاحتياطية المشفّرة (msgstore.db.crypt15) كل ليلة على أجزاء ⇒ backups/.
-- جسر المساعد على كمبيوتر المالك (scripts/whatsapp/device-sync.mjs) يفك النسخة بالمفتاح المحفوظ
-- عنده فقط، ويستورد الرسائل الكاملة (phone_number_id = 'backup')، ويحذف صفوف 'device' التي غطّتها.
--
-- المسار: src/app/api/whatsapp/device/route.ts (توقيع HMAC بـ WHATSAPP_DEVICE_SECRET).
-- الوصول: مفتاح الخدمة فقط. الحاوية غير عامة ولا سياسات لها على storage.objects،
-- فلا يقرأ منها أي مستخدم أو زائر مباشرة (رسائل العميلات وأصواتهن بيانات شخصية).
-- الأجزاء أقل من 50 ميغابايت لكل ملف (DEVICE_PART_BYTES = 45 ميغابايت).
--
-- التراجع:
--   delete from storage.objects where bucket_id = 'whatsapp-device';
--   delete from storage.buckets where id = 'whatsapp-device';
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'whatsapp-device',
  'whatsapp-device',
  false,
  52428800, -- 50 ميغابايت
  array['audio/*', 'application/octet-stream', 'application/json']
)
on conflict (id) do nothing;
