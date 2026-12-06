# مراجعة Meta للتطبيق (لنصير Tech Provider ونربط رقم المحل مع تطبيق الجوال)

Meta بتطلب فيديو لكل إذن، يبيّن **تطبيقنا** وهو بيستعمل الإذن. منصوّر الاتنين برقم التجربة تبع Meta (+1 555-161-5717)، مش رقم المحل.

## قبل التصوير (مرة وحدة)
1-4 ✅ خلصوا (2026-12-06): الكود منشور، متغيرات Vercel، الـ webhook، رقمك مستلم، والرمز الدائم شغّال (أول رد انبعت من زر «أرسل»).
5. **أيقونة التطبيق**: Meta ← إعدادات التطبيق ← أساسي ← «أيقونة التطبيق»: اسحب `docs/assistant/meta-app-icon.png` للمربع ← «حفظ التغييرات».
6. **للفيديو 2**: بـ `.env.local` زيد سطر `WHATSAPP_ACCESS_TOKEN=<الرمز الدائم>` (نفس اللي بـ Vercel؛ إذا ضاع، «إنشاء رمز» جديد من مستخدم النظام yasmin-assistant، والقديم بيضل شغّال).
7. **التسجيل**: أداة القص بويندوز: `Win + Shift + R` ← حدد كل الشاشة ← ابدأ؛ بيطلع mp4 لما توقف.
8. **واتساب ويب بدل الجوال**: افتح web.whatsapp.com بتاب تاني (حسابك الشخصي)، فالإرسال والاستلام بيبيّنوا بنفس الفيديو.
9. خلي شريط العنوان ظاهر (الرابط `yasmin-alsham.fashion`)، والمتصفح بحجم كامل.

## فيديو 1: whatsapp_business_messaging (~1–2 دقيقة)
يبيّن استقبال رسالة زبونة والرد عليها من نظامنا.
1. من جوالك الشخصي ابعت لرقم التجربة: «مرحبا، فستاني جاهز؟».
2. بالكمبيوتر: افتح `yasmin-alsham.fashion/dashboard` (مسجّل دخول كمدير) ← زر المساعد.
3. اكتب: «مين راسلنا عالواتساب اليوم؟» ← بتطلع الزبونة ورسالتها.
4. اكتب: «رد عليها إنه طلبها قيد التجهيز» ← بتطلع بطاقة «رد واتساب من رقم المحل» ← اضغط **أرسل**.
5. روح لتاب واتساب ويب وبيّن الرد وصل من رقم التجربة.

نص الشرح (Notes للمراجع):
> Yasmin Al-Sham is a tailoring shop. Customers message our WhatsApp number; our internal dashboard shows the conversation to the shop owner, an assistant drafts a reply, and the message is sent with whatsapp_business_messaging only after the owner presses "Send". The video shows a message received on our number and the reply delivered to the customer's WhatsApp.

## فيديو 2: whatsapp_business_management (~1 دقيقة)
يبيّن إنشاء قالب رسالة عبر الـ API.
1. افتح Terminal بمجلد المشروع وشغّل (WABA ID من صفحة الخطوة 1):
   ```
   node scripts/whatsapp/create-template.mjs <WABA_ID>
   ```
   بيطبع الطلب والرد (`"status": "PENDING"` مع `id`).
2. افتح WhatsApp Manager ← قوالب الرسائل ← بيّن القالب `fitting_reminder` ظهر.

نص الشرح:
> We use whatsapp_business_management to create and manage the message templates our shop sends (e.g. fitting-appointment reminders) and to read our WhatsApp Business Account's phone numbers. The video shows our script creating a template through the API and the template appearing in WhatsApp Manager.

## الإرسال
Meta ← واتساب ← الانضمام كموفر خدمات فنية ← «بدء مراجعة التطبيق»: ارفع الفيديوهين، الصق النصين، وابعت. النتيجة بتوصل على إيميل التطبيق.

**الحالة (2026-12-06):** الطلب submission_id 1834411797710156 معبّى ومحفوظ:
- البطاقتين معبّيين، وفيهن الفيديو والوصف والموافقة. فيديو 1 انرفع كنسخة مضغوطة 5.5MB.
- «معالجة البيانات» ✅. جهات المعالجة: Supabase (سنغافورة)، Vercel (أمريكا، iad1)، Anthropic (أمريكا). المسؤول: مؤسسة محمد عوض الدوسري، السعودية. طلبات أمن وطني: لا. السياسات: تقليل البيانات + التوثيق.

- أيقونة التطبيق انحفظت. Meta رفض الخلفية البيضا، وحتى النسخة الشفافة، فانرفعت `meta-app-icon-burgundy.jpg`: شعار كريمي على خمري.
- **انبعت للمراجعة 2026-12-06.** الحالة «المراجعة قيد التنفيذ»، و Meta بتقول أغلب الطلبات بتنراجع خلال 20 يوم.

ملاحظة: نافذة اقتصاص الأيقونة بتتخربط بالواجهة العربية. الحل: `direction:ltr` على أب الصورة.

## بعد الموافقة
- قبل الربط لازم تكون هجرة `20261206164452_whatsapp_contacts_sync_log.sql` مطبّقة، وكود الـ webhook الجديد منشور (بيستقبل history و smb_app_state_sync).
- «تسجيل مضمّن باستضافة Meta» ← «إنشاء رابط» ← تفتحه وتختار ربط رقم **واتساب بزنس موجود** ← بيوصلك كود عالتطبيق ← توافق. **خلي «مشاركة سجل المحادثات» مفعّلة بالتطبيق.**
- ربط الحساب الجديد بالنظام:
  - عيّن WABA المحل وحساب المراسلة تبعه لمستخدم النظام yasmin-assistant (وصول كامل).
  - `POST /{WABA}/subscribed_apps`.
- ⚠️ **خلال 24 ساعة من الربط، ومرة وحدة بس:**
  1. `node scripts/whatsapp/sync-coexistence.mjs <PHONE_NUMBER_ID>`: فحص. لازم يطلع `is_on_biz_app: true`.
  2. `node scripts/whatsapp/sync-coexistence.mjs <PHONE_NUMBER_ID> --go`: بيطلب جهات الاتصال، وبعدها المحادثات (لحد 6 أشهر).
  3. نفس أمر الفحص بلا `--go` بيورجي التقدّم لحد 100%.

  إذا فاتت الـ 24 ساعة، ما في حل غير فك الربط وإعادته.
- المحادثات القديمة بتنحفظ بنفس جدول الرسائل، والصور والملفات بتوصل بس لآخر 14 يوم. الأسماء المحفوظة عالجوال بتنحفظ بـ `whatsapp_contacts`، والمساعد بيشوفها كـ `savedName`.
