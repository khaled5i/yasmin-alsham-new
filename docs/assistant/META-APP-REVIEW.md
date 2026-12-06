# مراجعة Meta للتطبيق (لنصير Tech Provider ونربط رقم المحل مع تطبيق الجوال)

Meta بتطلب فيديو لكل إذن، يبيّن **تطبيقنا** وهو بيستعمل الإذن. منصوّر الاتنين برقم التجربة تبع Meta (+1 555-161-5717)، مش رقم المحل.

## قبل التصوير (مرة وحدة)
1. الكود منشور (سياسة الخصوصية الجديدة + `/api/whatsapp/webhook/`).
2. بـ Vercel (Production): `WHATSAPP_APP_SECRET`، `WHATSAPP_WEBHOOK_VERIFY_TOKEN`، `WHATSAPP_ACCESS_TOKEN` (إنت بتنسخهم، مش أنا).
3. بـ Meta ← واتساب ← الخطوة 2 ← Webhooks: الرابط `https://www.yasmin-alsham.fashion/api/whatsapp/webhook/` ونفس رمز التحقق، واشتراك بـ `messages` و `smb_message_echoes`.
4. بـ Meta ← الخطوة 1: ضيف رقم جوالك الشخصي كـ «مستلم» لرقم التجربة (بيوصلك كود).
5. صوّر الشاشة بدقة واضحة، بالإنجليزي إذا أمكن (أو حط ترجمة كتابية على الفيديو)، وبيّن الرابط بشريط العنوان.

## فيديو 1: whatsapp_business_messaging (~1–2 دقيقة)
يبيّن استقبال رسالة زبونة والرد عليها من نظامنا.
1. من جوالك الشخصي ابعت لرقم التجربة: «مرحبا، فستاني جاهز؟».
2. بالكمبيوتر: افتح `yasmin-alsham.fashion/dashboard` (مسجّل دخول كمدير) ← زر المساعد.
3. اكتب: «مين راسلنا عالواتساب اليوم؟» ← بتطلع الزبونة ورسالتها.
4. اكتب: «رد عليها إنه طلبها قيد التجهيز» ← بتطلع بطاقة «رد واتساب من رقم المحل» ← اضغط **أرسل**.
5. ارفع الجوال للكاميرا (أو شاشة الجوال) وبيّن الرسالة وصلت.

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

## بعد الموافقة
- «تسجيل مضمّن باستضافة Meta» ← «إنشاء رابط» ← تفتحه وتختار ربط رقم **واتساب بزنس موجود** ← بيوصلك كود عالتطبيق ← توافق.
- منطلب مزامنة المحادثات القديمة (خلال 24 ساعة من الربط).
