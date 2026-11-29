# جسر توليد صورة الفستان (كمبيوتر المالك)

يولّد صورة الفستان باشتراكات المالك بدل الـ API المدفوع. الطلب يأتي من الموقع، من أي جهاز.

```
الموقع (أي جهاز) ──مهمة──▶ ai_dress_jobs ──▶ هذا البرنامج على الكمبيوتر
                                               1. Opus (Claude Code) يفهم الصور ويكتب الوصف — دائمًا (قرار المالك)
                                               2. Codex (اشتراك ChatGPT) يرسم الصورة
                                               3. رفع الصورة إلى الطلب، وتحديث المهمة
الموقع ◀──الصورة── (تُقصّ أمام/خلف إلى «التصميم النهائي» كالمعتاد)
```

## التشغيل لأول مرة
1. **تطبيق الـ migration:** `supabase/migrations/20261128150000_ai_dress_bridge_jobs.sql`.
2. **الفحص:** تشغيل `self-test.cmd`. يجب أن يظهر:
   - `prompt engines: claude, codex`
   - `image engine: codex`
   - `database: OK`
3. **التشغيل الدائم:** تشغيل `install-autostart.cmd`. يعمل الجسر الآن في نافذة مصغّرة، وسيعمل مع كل تشغيل للويندوز.
4. **منع السكون:** ضبط الويندوز على عدم السكون (الإعدادات ← الطاقة ← السكون: أبدًا).

للإيقاف: أغلقي نافذة «Yasmin AI Bridge». ولإلغاء التشغيل التلقائي: `uninstall-autostart.cmd`.

## المتطلبات على الكمبيوتر
- **Node** (موجود مع المشروع).
- **`.env.local` في جذر المشروع:** يحتوي `NEXT_PUBLIC_SUPABASE_URL` و`SUPABASE_SERVICE_ROLE_KEY`.
- **Claude Code** مثبّت عامًّا بـ npm، بأحدث نسخة، ومسجّل الدخول باشتراك Claude. يتحقق الأمر `claude --version` من ذلك.
- **إضافة ChatGPT/Codex في VS Code** مسجّلة الدخول باشتراك ChatGPT. يتحقق الأمر `codex login status` من ذلك.

## من يستطيع التوليد عبر الجسر
أي حساب يملك صلاحية «إضافة طلب جديد» (`orders.create`)، وهي كلها حسابات المالك (قرار 2026-11-28). الموظفون لا يملكون هذه الصلاحية، فيبقى عندهم التوليد المدفوع فقط.

## السجلات
- **سجلات الجسر:** `%LOCALAPPDATA%\yasmin-ai-bridge\logs\bridge-YYYY-MM-DD.log`
- **سجل كل توليد في جدول `ai_dress_jobs`:** الوصف الذي كُتب، والمحرّك، والصور المختارة، والخطأ إن وُجد.

## إعدادات اختيارية (في `.env.local`)
- `AI_BRIDGE_PROMPT_ENGINES=claude`: كاتب الوصف (الافتراضي Opus وحده). `claude,codex` يضيف Codex احتياطيًا إن تعذّر Opus.
- `AI_BRIDGE_CLAUDE_MODEL=claude-opus-5-5`: المعرّف الكامل لكاتب الوصف، مضبوط في `.env.local`. الاسم المختصر `opus` يتبع نسخة Claude Code المثبّتة، والنسخة القديمة 2.1.42 كانت تجعله Opus 4.6. المعرّف الفعلي يُسجَّل مع كل مهمة في `prompt_engine` وفي سجل الجسر (`prompt model`).
- `AI_BRIDGE_CONCURRENCY=3`: عدد الطلبات التي يولّدها الجسر معًا (1 = واحد تلو الآخر). التوازي لا يزيد حدود الاشتراكات.
- `AI_BRIDGE_IMAGE_ENGINES=codex`: محرّكات الرسم، وتعمل كلها في الوقت نفسه على الوصف نفسه. القيم: `codex`، `grok` (Grok Build باشتراك SuperGrok)، `gemini` (Antigravity CLI باشتراك Google AI Pro)، مثلًا `codex,grok,gemini`. الأول الناجح هو الصورة الأساسية، وكل الصور تُضاف إلى صور الطلب. مهام الاختبار تحدد محرّكاتها في `input_meta.imageEngines`.
- **محرّكات مدفوعة عبر OpenRouter** (تحتاج `OPENROUTER_API_KEY`، والتكلفة على رصيده لا على الاشتراكات):
  - `google`: Nano Banana 2.1 من جوجل، نحو 0.05 دولار و20 ثانية للصورة.
  - `openai`: gpt-image-2.6-sunburst، نحو 0.08 دولار و25 ثانية للصورة.

  المحرّكان يأخذان وصف أوبوس والصور كما هي. لتغيير النموذج: `AI_BRIDGE_GOOGLE_IMAGE_MODEL=<معرّف OpenRouter>` و`AI_BRIDGE_OPENAI_IMAGE_MODEL=<…>`.
- `gemini` (Antigravity باشتراك Gemini) يرجع HTTP 500 من خوادم جوجل مع حساب Plus (2026-11-29)، والبديل العامل هو `google`.
- تسجيل الدخول مرة واحدة: `grok login` و`agy` (اختيار Google OAuth). Grok مسموح له بأداة `image_edit` وحدها، وGemini يعمل بوضعه التلقائي الافتراضي.
- `AI_BRIDGE_GROK=<مسار grok.exe>` و`AI_BRIDGE_AGY=<مسار agy.exe>`: إن لم يُعثر عليهما تلقائيًا.
- `AI_BRIDGE_CODEX=<مسار codex.exe>`: إن لم يُعثر عليه تلقائيًا.
- `AI_BRIDGE_CLAUDE_CLI=<مسار claude.exe أو cli.js>`: يُعثر عليه تلقائيًا في `%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`، وهي النسخ الحديثة. للتحديث: `npm i -g @anthropic-ai/claude-code@latest`.

## صورتان لكل طلب + التوليد السريع (2026-11-29)
- في `.env.local`: `AI_BRIDGE_IMAGE_ENGINES=codex,grok`. كل طلب يعيد صورة من كل محرّك، والصورتان تُضافان إلى صور الطلب. في الموقع تختار المستخدمة الأمام من صورة والخلف من صورة، قبل الرسم والتعليق في «التصميم النهائي».
- أوبوس يختم ردّه بـ `<images>` لتحديد أرقام الصور التي تُرسل لمحرّكات الرسم، فلا تصلها صور القياسات والمكرر. الرسمات تُرسل دائمًا، وكل صورة تحتفظ برقمها (Image N) في سطر التعريف.
- «توليد سريع» في الموقع يرسل كل صور التصميم (حتى 8) في `unclassifiedImages`، وأوبوس يحدد أيها القماش وأيها المرجع وما يُهمل. تصنيفه محفوظ في `input_meta.analysis`.

## تجربة بلا قاعدة بيانات
`node --no-warnings --experimental-strip-types --import ./scripts/ai-bridge/register-ts.mjs ./scripts/ai-bridge/bridge.mjs --local <مجلد فيه input.json>`

ملاحظة: Claude Code يرفض العمل إذا شُغّل الجسر من داخل جلسة Claude Code؛ شغّليه من `run-bridge.cmd` أو من بدء التشغيل.
