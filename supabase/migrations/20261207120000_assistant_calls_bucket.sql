-- =============================================================================
-- فقاعة المساعد على جوال المدير: حاوية خاصة لتسجيلات المكالمات
--
-- تطبيق android/assistantbubble يرفع تسجيل مكالمة سامسونج برابط رفع موقّع لمرة واحدة
-- (src/app/api/assistant/calls/route.ts)، ثم جسر المساعد على كمبيوتر المالك يفرّغه (Soniox)
-- ويحذفه فورًا بعد التفريغ؛ النص يبقى في assistant_messages.meta.call.transcript.
--
-- الوصول: مفتاح الخدمة فقط. لا سياسات على storage.objects لهذه الحاوية، فلا يقرأ منها
-- أي مستخدم أو زائر مباشرة (الحاوية غير عامة).
--
-- التراجع:
--   delete from storage.objects where bucket_id = 'assistant-calls';
--   delete from storage.buckets where id = 'assistant-calls';
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'assistant-calls',
  'assistant-calls',
  false,
  62914560, -- 60 ميغابايت (ASSISTANT_CALL_MAX_BYTES)
  array['audio/*', 'application/octet-stream']
)
on conflict (id) do nothing;
