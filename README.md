# بوت واتساب + ماسنجر + إنستجرام

سيرفر واحد (Node.js، بدون مكتبات) بيستقبل الرسايل من التلات منصات ويرد عليها بـ Claude، أو بردود جاهزة لو مفيش مفتاح.

## 1) التشغيل على جهازك

```bash
cp .env.example .env     # املا القيم
node server.js
```

للتجربة بدون إرسال حقيقي حط `DRY_RUN=true` في `.env`.
عشان ميتا توصل لجهازك استخدم `ngrok http 3000` وخد رابط https.

## 2) إعداد ميتا (developers.facebook.com)

1. اعمل App من نوع **Business**.
2. من **Settings > Basic** انسخ الـ **App Secret** في `APP_SECRET`.
3. في **Webhooks** حط:
   - Callback URL: `https://رابطك/webhook`
   - Verify Token: نفس قيمة `VERIFY_TOKEN`
4. اشترك في الحقول دي:
   - **WhatsApp Business Account**: `messages`
   - **Page**: `messages`
   - **Instagram**: `messages`

### واتساب
من **WhatsApp > API Setup** هتاخد:
- `WHATSAPP_PHONE_NUMBER_ID`
- `WHATSAPP_TOKEN` (المؤقت بيخلص بعد 24 ساعة، للإنتاج اعمل System User Token دائم)

### ماسنجر + إنستجرام
- اربط صفحة فيسبوك، وولّد **Page Access Token** وحطه في `PAGE_ACCESS_TOKEN`.
- إنستجرام لازم يكون حساب Professional ومربوط بنفس الصفحة، وفعّل "Allow access to messages" من إعدادات إنستجرام.

## 3) الرفع على الإنترنت (Render مثلاً)

1. ارفع المجلد على GitHub.
2. في Render: New > Web Service، Start Command: `node server.js`.
3. ضيف المتغيرات من `.env.example` في Environment (متحطش ملف `.env` على GitHub).
4. حط رابط الخدمة + `/webhook` في إعدادات ميتا.

## 4) تخصيص البوت

- **شخصية ومعلومات نشاطك:** غيّر `BOT_INSTRUCTIONS` واكتب فيها الأسعار والمواعيد والسياسات.
- **الردود الجاهزة:** مصفوفة `RULES` في `server.js`.

## ملاحظات مهمة

- واتساب بيسمح بالرد الحر خلال 24 ساعة من آخر رسالة للعميل، وبعدها لازم قوالب معتمدة.
- ماسنجر وإنستجرام نفس الفكرة (نافذة 24 ساعة).
- قبل ما يشتغل مع الناس العادية لازم **App Review** وتوثيق الـ Business، وقبل كده بيرد على حسابات الـ Testers بس.
- ذاكرة المحادثات في الرام، يعني بتتمسح لو السيرفر اتعمله restart.
