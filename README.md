# خادمي — Khadimi

**خادمي مساعد عام في كل حاجة**، مش متخصص في دين بس ولا هندسة بس ولا شغل بس:
دراسة وشغل وبيت وسفر وصحة عامة (معلومة عامة بلا تشخيص) وفلوس وكتابة وبرمجة
وبحث وملفات وصور وصوت، ودين من مصادر موثقة عند الطلب. يفهم الفصحى والعامية
المصرية والإنجليزية. جودة الذكاء تعتمد على الموديل والمفتاح اللي تختاره،
ولا ندّعي إنه أذكى من أي منتج آخر. هذه **نسخة 1.4.0 المحلية
(المراحل 1-6 + دخول مباشر)**: حزمة قابلة للتشغيل والاختبار وتجهيز النشر،
وليست إطلاقًا عامًا بعد؛ اللينك العام ودخول جوجل الفعلي يحتاجان استضافة
صاحب المشروع وضبط Google OAuth في حسابه. دليل مصطفى البسيط في
[`FINAL_GUIDE_AR.md`](FINAL_GUIDE_AR.md) وخارطة المميزات في
[`ROADMAP.md`](ROADMAP.md) وملاحظات الإصدار في
[`RELEASE_NOTES.md`](RELEASE_NOTES.md). ما يعمل وما ينقص صراحة في [`STATUS.md`](STATUS.md)،
والمواصفات في [`SPEC.md`](SPEC.md) وخطة المراحل في [`PLAN.md`](PLAN.md)،
وخطوات الحسابات التي يقوم بها صاحب المشروع بنفسه في
[`SETUP_ACCOUNTS.md`](SETUP_ACCOUNTS.md).

## التشغيل

المتطلبات: Node.js 22.5 أو أحدث (قاعدة بيانات `node:sqlite` المدمجة). لا توجد تبعيات خارجية، فلا حاجة لـ `npm install`.

```bash
cd ai-agent-platform
npm start
# افتح http://127.0.0.1:4173
```

لتغيير المنفذ: `PORT=8080 HOST=127.0.0.1 npm start`
(الافتراضي الاستماع على `127.0.0.1` فقط وقاعدة البيانات `data/khadimi.sqlite`. لا تعرّضه للإنترنت قبل HTTPS وتدقيق الأمان والنسخ الاحتياطي.)

الاختبارات المحلية (لا تعتمد على شبكة خارجية، ولا كتابة حقيقية على GitHub):

```bash
npm test
```

## ابدأ من هنا — 3 خطوات بس

الواجهة فيها معالج بداية بعربي مصري بسيط، خطوة واحدة في كل مرة:

1. **اختار شركة مجانية** (المزود يعني الشركة اللي الذكاء بتاعها هيرد عليك):
   Gemini أو Groq أو Mistral أو OpenRouter أو Together. اخترنا لك أقوى موديل
   (عقل ذكاء) متاح مجانًا عند كل شركة بحسب معرفتنا وقت الإعداد، والتوفر ممكن
   يتغير وتقدر تغيّر الموديل من الإعدادات.
2. **الصق مفتاحك** (المفتاح كلمة سر صغيرة من موقع الشركة الرسمي؛ الرابط في
   المعالج). المفتاح يبقى في جلسة متصفحك فقط، ولا يُخزَّن ولا يُسجَّل على
   الخادم. لو الشركة طلبت فلوس أو كارت، وقّف واختار شركة تانية: الطرق
   المجانية الرسمية فقط، ولا تجاوز لحدود أي خدمة.
3. **جرّب رسالة** بزر واحد.

بلا مفتاح تعمل الواجهة في وضع توضيحي صريح لا يخترع إجابات، وتبقى الأدوات متاحة.

## ما يعمل في 1.4.0 (المراحل 1-6 + دخول مباشر + محادثة نظيفة)

- **جديد 1.4.0 — محادثة نظيفة بس:** الشاشة الرئيسية محادثة فقط؛ فوق
  ☰ للمحادثات والمشاريع، قائمة تبديل نموذج (جاهز بمفتاحك / محتاج
  مفتاحك الشخصي، والاختيار محفوظ)، وزر «المزيد» فيه الأدوات والأوامر
  والإعدادات والحساب والتثبيت. ترحيب «ابدأ كزائر»/«الدخول بحساب جوجل»
  فقط، ٤ اقتراحات كحد أقصى، وصندوق واحد: مرفقات وكتابة وميكروفون
  يتحول لإرسال عند الكتابة. مفاتيح الجلسة منفصلة لكل مزود فلا تُرسل
  لغير صاحبها. لا نماذج مدمجة مجانية مدّعاة.

- **جديد 1.2.0 — دخول مباشر:** أول شاشة «الدخول بحساب جوجل» أو «ابدأ
  كزائر» ثم المحادثة، بلا شاشة لينك سيرفر. دخول جوجل رسمي OAuth 2.0
  Authorization Code + PKCE/state/nonce على الخادم، أسرار في الاستضافة
  فقط (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`/`APP_BASE_URL`)، تحقق
  `id_token` بمفاتيح Google الرسمية وبريد موثّق، وعدم حفظ توكنات جوجل.
  الزر معطّل برسالة صريحة عند عدم الضبط. حساب بريد/كلمة سر موجود لا
  يُربط تلقائيًا؛ صاحبه يربط جوجل من داخل حسابه. الـ APK يدعم لينكًا
  رسميًا مدمجًا وقت البناء (`KHADIMI_SERVER_URL`) فيفتح مباشرة على
  الدخول، ودخول جوجل منه يمر بمتصفح الموبايل ويرجع بكود مرة واحدة.
  **لا يعمل فعليًا حتى الاستضافة وضبط OAuth في حساب صاحب المشروع**
  (خطوات عربية بسيطة في `SETUP_ACCOUNTS.md`).

- **جديد 1.1.0 — بحث عميق موثق:** قالب يجمع بحثًا أكاديميًا وبحث ويب
  محدودًا وقراءة حتى 3 روابط مختارة، مع مصادر وتحقق. التوليف بمفتاح
  المستخدم مقيد بنتائج الأدوات ويعرض التعارض والمعلومات الناقصة؛ بلا
  مفتاح نتائج ومصادر فقط من غير تحليل تعارض مخترع.
- **جديد 1.1.0 — قارن بين موديلين وراجع الرد:** مقارنة متوازية بين
  الشركة الأساسية وبديلة مختلفة بمفاتيح المستخدم، مع تحذير استهلاك حد
  الشركتين ورفض صريح عند غياب البديلة؛ ومراجعة آخر رد بمفتاح المستخدم
  للأخطاء المحتملة والمعلومات بلا مصدر ونقاط التحقق.
- **جديد 1.1.0 — الوضع السهل وقوالب الوكلاء:** خط وأزرار أكبر وواجهة أقل
  زحمة محفوظة على الجهاز وفي الحساب؛ وقوالب مساعد عام/باحث/مدرس/كاتب/
  مخطط/مبرمج/مستشار قرارات تضبط أسلوب الرد فقط ولا تدّعي تخصصًا مرخصًا.
- **جديد 1.1.0 — ملخص يومي وبحث معرفة المشروع:** تذكير ملخص يومي بموضوع
  ومكان طقس ومهام يكتبها المستخدم، ينبّه عند الاستحقاق ولا يعمل تلقائيًا
  حتى لا يستهلك المفتاح؛ وزر لعمله الآن من بحث محدود ومهام المستخدم
  وتذكيرات خادمي بلا ادعاء بريد/تقويم غير مربوط. وبحث ملفات المشروع
  بترتيب TF-IDF محلي ومقتطفات ومصدر داخل المشروع وبعزل مستخدمين.
- **إضافات 1.1.0:** بث SSE تدريجي BYOK مع إيقاف وحفظ وبيان الرد الكامل
  عند غياب البث؛ بحث مرتب في المحادثات القديمة ومشاريع منفصلة؛ مكتبة
  أوامر عربية بضغطة؛ أزرار فتح مصدر وعلامة غير موثق لرد الموديل بلا بحث؛
  اقتراحات متابعة قابلة للضغط؛ ذاكرة عبر المحادثات بمقتطفات ظاهرة وإيقاف
  ومسح وعزل؛ مهام خلفية بطابور خادم وحالة وإلغاء وإشعار أثناء الفتح بلا
  Push بعد الإغلاق؛ وضع كتابة/تحليل طويل؛ وتحليل CSV/XLSX محلي بإحصاءات
  ورسوم SVG آمنة بلا eval وبلا حساب صيغ.
- **مهمة متعددة الخطوات:** خطة ظاهرة، تنفيذ متسلسل لأدوات مختارة (بحث
  أكاديمي/ويب، قراءة رابط، تنفيذ كود، قراءة GitHub)، سجل وحالة ومدة كل خطوة،
  تحقق وملخص أخطاء، ونتيجة نهائية. بلا مفتاح لا توليف مخترع: نتائج الأدوات
  ومصادرها كما هي. مع مفتاح يُطلب توليف من الموديل مع المصادر، وفشله يُسجَّل
  صراحة. سجل المهمة قابل للتصدير Markdown/JSON.
- **ملفات إدخال:** PDF نصي غير مشفر (استخراج أساسي، مع تنبيه صريح أن
  الممسوح/المشفر يحتاج OCR/فك تشفير لاحقًا)، وDOCX/XLSX/PPTX باستخراج
  نص/خلايا أساسي عبر ZIP/XML بلا تبعيات، مع حدود حجم وعدد ملفات داخلية
  وحماية zip bomb. ونصي txt/md/csv/json/xml. الصور تُحلَّل بموديل رؤية بمفتاحك (انظر تحت).
- **ملفات إخراج:** DOCX وXLSX وPPTX بسيطة صحيحة البنية باتجاه عربي RTL،
  وCSV، إضافة إلى Markdown/JSON. **PDF العربي عبر طباعة المتصفح** (زر
  طباعة/PDF) لأن توليد PDF عربي سليم بلا خطوط مضمّنة غير مضمون الجودة،
  ولا ندّعي غير ذلك.
- **GitHub كتابة مضبوطة:** معاينة وإنشاء فرع، إنشاء/تحديث ملف (commit عبر
  Contents API)، فتح pull request، تعليق issue، تشغيل workflow. بشرط
  `GITHUB_TOKEN` محدود على الخادم + المستودع في قائمة سماح
  `GITHUB_WRITE_REPOS` + تأكيد صريح لكل عملية، و**dry-run (معاينة فقط) هو
  الافتراضي**. بلا توكن/سماح تُرفض العملية بوضوح. القراءة العامة كما هي.
- **حسابات داخل خادمي نفسه** من زر «حسابي» بعربي مصري بسيط خطوة بخطوة:
  تسجيل بالبريد وكلمة سر (scrypt)، دخول وخروج بجلسات httpOnly وحماية CSRF،
  ملف شخصي ولغة وشركة وموديل، ذاكرة طويلة المدى تُحقن في المحادثة، مشاريع،
  ومحادثات خادمية قابلة للبحث والربط بمشروع — كلها معزولة تمامًا بين
  المستخدمين ومختبرة بمستخدمين. وضع الزائر المحلي باقٍ.
- **استعادة كلمة سر** بتوكن مجزأ مؤقت أحادي الاستخدام، عبر Resend فقط إن
  ضبط صاحب النشر `RESEND_API_KEY` و`EMAIL_FROM` و`APP_BASE_URL`؛ إن غابت
  تقول الواجهة صراحة إنها غير مفعلة. لا تأكيد بريد عند التسجيل بعد.
- **BYOK مشفر اختياريًا:** مع `KHADIMI_SECRET` قوي في أسرار الخادم يستطيع
  المسجل حفظ مفتاحه مشفرًا AES-256-GCM (لا يظهر بعد الحفظ ولا يُصدَّر)؛
  بدونه يبقى المفتاح في جلسة المتصفح فقط ويُرفض الحفظ صراحة. كود شخصي
  اختياري مجزأ، وتصدير كل البيانات JSON بلا أسرار، وحذف حساب نهائي بكلمة
  سر وتأكيد، وحدود استخدام لكل IP ولكل مستخدم وللدخول.
- **شريط كتابة تحت ثابت وكبير باللمس** بهوية خادمي: مكان كتابة كبير، زر
  مشبك «ملفات» للملفات والصور، زر «ريكورد» كبير جنبه، وزر «إرسال ➤» يبرز
  عند الكتابة. الريكورد فيه إيقاف/إرسال الريكورد/إلغاء، وسماع قبل الإرسال،
  وشرح بسيط لإذن الميكروفون؛ بعد الإرسال يُفرَّغ نصًا (Groq Whisper بمفتاحك
  أو تعرّف متصفح مباشر إن توفر) ويُعرض، ولو فشل التفريغ يفضل الريكورد في
  الواجهة ومش بيضيع. واقتراحات بداية عامة (دراسة/شغل/بيت/سفر/صحة عامة/
  فلوس/كتابة/برمجة/بحث/ملفات/صور وصوت/دين عند الطلب) تملأ الكتابة أو تفتح
  الأداة، وتراجع قبل الإرسال.
- **صور وصوت وفيديو** من تبويب «صور وصوت وفيديو»: رفع ومعاينة صورة وتحليلها
  أو قراءة نصها OCR بموديل رؤية بمفتاحك (Gemini أولًا، وOpenAI-compatible عند
  باقي المزودين)، بحد 4MB للصورة وPNG/JPEG/WebP وفحص محتوى فعلي. **مفيش
  محرك OCR محلي**؛ القراءة بموديل الرؤية وراجع الأرقام. توليد صورة بمفتاحك
  عند Gemini أو Together مع تحذير التوفر/الحدود/التكلفة المحتملة وبلا وعد
  مجاني بلا حدود. رفع/تسجيل صوت وتفريغه بـ Groq Whisper بمفتاحك (10MB و10
  دقائق، عربي/إنجليزي) أو تعرّف متصفح مباشر إن توفر. فيديو: معاينة ومدة
  ولقطات تُستخرج في متصفحك عبر canvas (3/5/8) وتُحلَّل بموديل رؤية — ده
  تحليل لقطات ثابتة، مش فهم فيديو كامل ولا صوت الفيديو. الوسائط لا تُخزَّن
  على خادم خادمي؛ في ذاكرة الطلب فقط وتُرسل للمزود الذي اخترته.
- **ترجمة عربي/إنجليزي** من تبويب «ترجمة»: مجاني محدود MyMemory (حوالي
  5,000 حرف/يوم لكل IP، 500 بايت للطلب، جودة متفاوتة) أو بمفتاحك، بحد
  4,000 حرف. ونطق TTS باختيار صوت وسرعة من الإعدادات.
- **قرآن وحديث وشرح** من تبويب «قرآن وحديث وشرح»: آية برقمها (2:255) أو
  سورة برقمها عبر Quran Foundation Content API الرسمية إن ضبط صاحب النشر
  `QF_CLIENT_ID`/`QF_CLIENT_SECRET` على الخادم، مع تفسير ابن كثير/الطبري/
  القرطبي/السعدي/الميسر إن ظهر في قائمة المصدر، وروابط لكل نتيجة وبيان
  صريح للغائب؛ البحث النصي الكامل يحتاج تصريح Search إضافي، والمسار القديم
  بلا تصريح مُهمَل ولا يُستخدم. حديث برقمه وكتابه عبر Sunnah.com فقط إن وُجد
  `SUNNAH_API_KEY` على الخادم. إسلام ويب روابط بحث فقط بلا كشط وبلا ادعاء
  API. شرح نص فصيح قديم بالمصري بمفتاحك، وبلا مفتاح يُعرض النص والمصدر فقط
  من غير اختراع معنى، مع تنبيه إن التبسيط بالذكاء ممكن يغلط.
- من المراحل 1-3: واجهة RTL وPWA، بحث أكاديمي وويب محدود بالمصادر،
  قراءة رابط مع إعلان Cloudflare ورفض العناوين الخاصة، تنفيذ كود عبر
  Wandbox العام ضمن حدوده.

- **جديد 1.0.0:** تدقيق أمان وإصلاحات بروكسي/HTTPS وتنقية أسرار ونسخ
  احتياطي SQLite متحقق (`npm run backup`)، Docker/Compose وأمثلة
  Render/Fly.io/Railway بقرص دائم وفحص صحة في `deploy/`، زر تثبيت PWA
  وأيقونات 192/512، خطة APK في `android/` بلا ادعاء بناء موقّع، شكل
  ليلي/نهاري وحجم خط وتثبيت/إعادة تسمية محادثات وقوالب مهام وأدوات سريعة
  محلية ونسخ/مشاركة ومسودة تلقائية واختصارات، أوضاع رد مختصر/مفصل/دراسة،
  بديل BYOK شفاف واحد عند 429/5xx بمفاتيح المستخدم، تذكيرات مسجلين بتكرار
  وتنبيه داخل التطبيق/إشعار متصفح بإذن وخادمي مفتوح، ملفات مشاريع بنص
  مستخرج قابل للبحث والحذف والسياق، ووضع صوتي عملي ريكورد/تفريغ/رد/نطق
  تلقائي مع إيقاف واضح (مش مكالمة حية).

## النشر والنسخ الاحتياطي
شغّل نسخة واحدة بقرص دائم وHTTPS، وحط الأسرار في إعدادات الاستضافة بس:
`NODE_ENV=production` و`HOST=0.0.0.0` و`APP_BASE_URL=https://...` و
`COOKIE_SECURE=1`، و`TRUST_PROXY=1` فقط خلف بروكسي تتحكم فيه. الخطط
المجانية تتغير وصاحب الحساب يتحقق بنفسه؛ لا وعد باستضافة مجانية دائمة.
نسخ احتياطي: `npm run backup` واحفظ النسخة و`KHADIMI_SECRET` منفصلين.

## حدود صريحة

- قاعدة SQLite المحلية لخادم واحد وقرص دائم؛ النشر متعدد النسخ يحتاج قاعدة
  خارجية. دخول جوجل جاهز في الكود لكنه يحتاج استضافة وضبط OAuth صاحب
  المشروع ليعمل فعليًا؛ لا دخول فيسبوك ولا تأكيد بريد عند التسجيل بعد.
- استخراج PDF/Office أساسي: لا OCR، لا تقييم صيغ Excel، لا تنسيق/صور/رسوم
  محفوظة، وترتيب أعمدة PDF قد لا يكون دقيقًا.
- تصدير Office بسيط البنية (نص وجداول وشرائح نصية)، ليس قالبًا مصممًا.
- مفيش OCR محلي، ولا فهم فيديو كامل/صوت فيديو (لقطات ثابتة بس)، وتعرّف
  كلام المتصفح مش متاح في كل المتصفحات وبيشتغل مباشرة وقت التسجيل.
- توليد الصور والترجمة المجانية وحدود المزودين حسب حسابك عند الشركة وممكن
  تتغير أو تبقى بفلوس؛ مفيش وعد بمجاني بلا حدود ولا التفاف على الحدود.
- قرآن/حديث بلا مفاتيح خادم صاحب النشر = روابط بحث موثقة بس؛ والبحث النصي
  الكامل في القرآن وبحث الحديث النصي مش متاحين كـ API هنا.
- في APK موقّع للتثبيت المباشر بنفس مفتاح 1.1.0 (`dist/khadimi-1.2.0.apk`)،
  بلا لينك مدمج بعد؛ الرسمي بلينك مدمج يُبنى بعد الاستضافة. لا نشر عام
  بعد. تعديل صورة BYOK ومكالمة صوتية حية وإشعارات Push بعد إغلاق التطبيق
  مؤجلة في `ROADMAP.md`.
- لا تبديل مفاتيح/حسابات للالتفاف على حدود المزودين.

## الأمان

ترويسات أمان وCSP، حدود حجم جسم وملفات، حد معدل لكل IP ولكل مستخدم وللدخول،
كلمات سر scrypt وجلسات httpOnly وCSRF، حدود حجم/نوع وفحص محتوى للوسائط وحد معدل إضافي لها، إذن ميكروفون للموقع نفسه فقط والكاميرا مقفولة، قائمة سماح لعناوين المزودين، رفض
الروابط المحلية والخاصة، هروب HTML، حماية zip bomb، ولا أسرار في الكود.
أسرار الخادم في بيئة التشغيل فقط (`.env.example`)، وملف قاعدة البيانات خارج
git ويجب حمايته والنسخ الاحتياطي منه.

الرخصة: MIT — انظر [`LICENSE`](LICENSE).

---

# Khadimi (English)

A general-purpose assistant for everything — study, work, home, travel,
general health information (no diagnosis), money, writing, programming,
research, files, images and audio, and religion from documented sources on
request. Arabic-first (Modern Standard Arabic, Egyptian dialect, English).
Answer quality depends on the model and key you choose; no claim of being
smarter than any other product. This is **local 1.4.0 (phases 1-6 +
direct entry)**: a runnable, testable package with deployment preparation,
not a public launch; the public link and live Google sign-in need the
owner's hosting account and Google OAuth setup. See [`STATUS.md`](STATUS.md) for
an explicit works/missing list.

## Run

Requires Node.js 22.5+ (built-in `node:sqlite`). No external dependencies, so no `npm install` is needed.

```bash
cd ai-agent-platform
npm start
# open http://127.0.0.1:4173
npm test   # local tests, no external network, no real GitHub writes
```

The server binds to `127.0.0.1` by default with its SQLite database at
`data/khadimi.sqlite`; do not expose it to the internet before HTTPS, a
security audit, and database backups.

## Start here — 3 simple steps

The UI opens with a beginner wizard in simple Egyptian Arabic: 1) pick a free
provider (Gemini, Groq, Mistral, OpenRouter, Together) — preset to the
strongest model known to be on its official free route at setup time, with a
note that availability may change and the model is editable; 2) paste your own
key from the provider's official page (session-only, never stored/logged
server-side; official free routes only, never bypassing payment/service
limits); 3) send a trial message. Without a key, chat is an explicit demo
mode that invents no answers, while tools still work.

## 1.2.0 (phases 1-6 + direct entry)

New in 1.2.0: direct entry — the first screen is "Sign in with Google" or
"Start as guest", then chat; no server-link screen. Official Google OAuth
2.0 Authorization Code + PKCE/state/nonce on the server, secrets only in
hosting settings (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`/`APP_BASE_URL`),
id_token verified against Google's JWKS, verified email required, no Google
tokens stored, explicit disabled message when unconfigured, and no
auto-linking of an existing password account (the owner links from inside).
The APK supports a built-in official server URL at build time
(`KHADIMI_SERVER_URL`) and returns from browser Google sign-in via a
one-time code. **Not live until hosting + the owner's OAuth setup exist.**

- **Multi-step tasks:** visible plan, sequential tools (academic/web search,
  URL reading, code execution, GitHub reading), per-step log/status/duration,
  verification and error summary, final result. Without a key there is no
  invented synthesis — explicit tool results with sources. With BYOK, model
  synthesis with sources is requested and its failure is recorded. Task log
  exports as Markdown/JSON.
- **File import:** unencrypted text PDF (basic extraction; scanned/encrypted
  PDFs explicitly need OCR/decryption later), DOCX/XLSX/PPTX basic text/cell
  extraction via ZIP/XML with size/entry/zip-bomb guards, plus text files.
  Images are analyzed with a BYOK vision model (below).
- **File export:** structurally valid RTL DOCX/XLSX/PPTX and CSV, plus
  Markdown/JSON. **Arabic PDF is via browser print**, since generating
  correct Arabic PDF without embedded fonts is not quality-guaranteed.
- **Guarded GitHub write:** preview and create branch, upsert file (Contents
  API commit), open PR, comment issue, dispatch workflow — only with a
  limited server-side `GITHUB_TOKEN`, the repo in `GITHUB_WRITE_REPOS`, and
  explicit per-operation confirmation. **Dry-run preview is the default**;
  without token/allowlist writes are refused clearly.

- **Accounts inside Khadimi itself** (simple Egyptian-Arabic UI): email/password
  signup (scrypt), httpOnly sessions with CSRF protection, profile/language/
  provider/model, long-term memory injected into chat, projects, and searchable
  server conversations linked to projects — fully isolated per user and tested
  with two users. Guest mode remains. Password reset uses a hashed, expiring,
  single-use token via Resend only when the operator sets `RESEND_API_KEY`,
  `EMAIL_FROM`, and `APP_BASE_URL`; otherwise the UI says reset is disabled.
  Optional encrypted BYOK storage (AES-256-GCM) requires a strong
  `KHADIMI_SECRET` in server secrets; without it keys stay session-only and
  saving is refused explicitly. Optional hashed personal code, full JSON data
  export without secrets, password-confirmed account deletion, and per-IP /
  per-user / auth rate limits.

- **Media and specialized sources:** a large sticky bottom composer with
  paperclip files, a big record button (stop/send/cancel, listen before
  sending, simple microphone-permission guidance, transcript shown after
  sending, recording kept in the UI if transcription fails) and a send button
  that stands out while typing, plus general starter suggestions. Image
  preview/analysis/OCR via a BYOK vision model (Gemini first; **no local OCR
  engine**), image generation via Gemini/Together BYOK with explicit
  availability/limit/cost warnings, audio transcription via Groq Whisper BYOK
  or live browser speech recognition where available, video preview/duration
  with browser-canvas frame extraction analyzed as still frames only (not full
  video/audio understanding), Arabic-English translation via limited MyMemory
  or BYOK, and TTS voice/rate choice. Quran verse/chapter + available tafsirs
  via the official Quran Foundation Content API when the operator sets server
  credentials (full-text Search needs extra permission; the deprecated legacy
  route is not used), hadith lookup via Sunnah.com only with a server
  `SUNNAH_API_KEY`, IslamWeb search links only (no scraping, no API claim),
  and classical-Arabic explanation in Egyptian dialect via BYOK or text/source
  only without a key. Media is never stored on the Khadimi server.

New in 1.1.0: documented deep research (academic + limited web + up to 3
chosen URLs, source-constrained synthesis with conflicts/gaps when a BYOK key
exists, tool results and sources only without one), parallel two-model
comparison using the user's primary and different fallback keys with a
two-quota warning, BYOK review of the latest reply, a saved easy mode with
larger text/buttons and less clutter, a schedulable daily-summary reminder
(news/weather/user-written tasks, no unconnected email/calendar claim, and no
automatic run that spends the user's key), local TF-IDF project-knowledge
search with snippets, and general agent templates that adjust reply style
without claiming licensed professional specialization.

Also in 1.1.0: SSE streaming over official BYOK provider streaming with
stop/save and explicit full-reply fallback, ranked search across the user's
old conversations with separate projects, a one-tap Arabic prompt library,
open-source buttons for research links plus an unverified label for
model-only replies, clickable local follow-ups, cross-conversation memory
snippets with disable/delete and strict isolation, a server background-job
queue with status/cancel/failure and in-app/browser notification while open
(no Push after full close), a long writing/analysis mode, and local
CSV/XLSX statistics with safe SVG charts (no eval, no XLSX formula
evaluation).

Previously in 1.0.0: security audit fixes (secret redaction, opt-in TRUST_PROXY,
Secure cookie/HSTS behind HTTPS, JSON-object guard, server timeouts, tight
database permissions, verified SQLite backup via `npm run backup`),
Docker/Compose and Render/Fly.io/Railway examples with a persistent disk and
healthcheck in `deploy/`, installable PWA button and 192/512 icons, an APK
plan in `android/` with no signed-build claim, dark/light theme and font size,
pinned/renamed chats, task templates, local quick tools, copy/share, drafts,
keyboard shortcuts, concise/detailed/study response modes, one transparent
BYOK fallback on 429/5xx using the user's own keys, registered-user reminders
with repeat and in-app/browser notification while open, project files as
searchable extracted text usable as context, and a practical voice mode
(record, transcribe, reply, speak) that is not a live call.

Deployment: run one instance with a persistent disk and HTTPS; put secrets
only in hosting settings (`NODE_ENV=production`, `HOST=0.0.0.0`,
`APP_BASE_URL=https://...`, `COOKIE_SECURE=1`, `TRUST_PROXY=1` only behind a
proxy you control). Free hosting plans change; the account owner must verify
terms. Back up with `npm run backup` and store the copy and `KHADIMI_SECRET`
separately.

Explicit limits: single-server SQLite with a persistent disk; Google
sign-in is implemented but needs hosting + owner OAuth setup to go live; no
Facebook login or signup email verification yet; basic PDF/Office extraction
(no formula evaluation, no formatting fidelity); simple Office export; no
local OCR, no full-video understanding, no BYOK image editing yet, no live
voice call, no background Push after closing the app, signed direct-install
APK exists (no built-in server URL yet), no public deployment yet; no
key/account switching to circumvent provider limits.

License: MIT — see [`LICENSE`](LICENSE).
