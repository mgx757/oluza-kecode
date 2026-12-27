# بناء SeeWork وإصداره على Windows

يثبّت CI الاعتماديات من `pnpm-lock.yaml`، ويشغّل البناء والاختبارات وتغليفًا تجريبيًا على Windows. يفحص `pnpm audit` اعتماديات المشروع واعتماديات تشغيل المثبّت بشكل مستقل. أي تنبيه بدرجة عالية أو حرجة يمنع خطوة التوقيع.

يتطلب التغليف Node.js 22 أو أحدث. يثبّت `package.json` الإصدارات المصحّحة من `tar` و`minimatch` لمسارات التغليف التي تعتمد نطاقات أقدم. عند تحديث Electron Builder، راجع هل أصبح بالإمكان إزالة هذه التثبيتات.

- `pnpm desktop:build:unsigned` يبني نسخة اختبار محلية في `.desktop-release/unsigned/`.
- `pnpm desktop:build` يبني النسخة الموقّعة في `.desktop-release/signed/`. شغّله من Windows مع `WIN_CSC_LINK` و`WIN_CSC_KEY_PASSWORD` لشهادة PFX، أو `SEEWORK_SIGN_CERT_SHA1` لاختيار شهادة مزوّدة بمفتاح خاص من مخزن شهادات Windows. يتحقق البناء من أن توقيع Authenticode موثوق وله طابع زمني.
- في GitHub، استخدم بيئة `windows-signing` مع `WIN_CSC_LINK` لشهادة PFX مرمّزة بـ Base64 و`WIN_CSC_KEY_PASSWORD` لكلمة مرورها. قَيّد البيئة بعلامات الإصدار `v*` حسب سياسة المستودع. عند رفع علامة إصدار، يرفع CI المثبّت الموقّع إلى نتائج التشغيل بعد اجتياز الاختبارات والفحص والتحقق من التوقيع. بعدها ينشر الإصدار في المستودع العام `mgx757/seework-releases` (القسم التالي).

## نشر الإصدار العام وإشعار التحديث

إصدارات التطبيق ما تنقرأ من مستودع الكود، عشان تشتغل حتى لو صار خاص. لذلك ينشر CI كل إصدار في المستودع العام `mgx757/seework-releases`، والتطبيق يقرأ `releases/latest` منه بدون أي token. التطبيق يشعر المستخدم بالإصدار الجديد، ويقدر ينزّله ويثبّته من داخله (التفاصيل تحت).

عند رفع علامة `v*`، وبعد نجاح التوقيع والتحقق منه في نفس الـ job، ينفّذ CI الخطوات التالية:

1. يحسب SHA256 للمثبّت ويكتبه في `SeeWork-Setup.exe.sha256`.
2. يشغّل `scripts/release-notes.mjs`، وهو يرفض النشر لو العلامة مو بصيغة `vX.Y.Z` أو `vX.Y.Z-beta.N` أو `vX.Y.Z-rc.N`، أو لو رقمها يختلف عن `version` في `package.json`، أو لو ما فيه قسم `## [X.Y.Z]` في `CHANGELOG.md`.
3. ينشئ GitHub Release بنفس اسم العلامة ويرفع عليه `SeeWork-Setup.exe` و`SeeWork-Setup.exe.sha256`، والملاحظات هي قسم الإصدار من `CHANGELOG.md` ومعه سطر SHA256. العلامات اللي فيها `-beta` أو `-rc` تُنشر كـ prerelease، والتطبيق يتجاهلها، و`releases/latest` ما يرجّعها أصلًا.

لو فشل التوقيع أو التحقق منه ما يُنشأ إصدار. ولو فشلت خطوة النشر نفسها (token منتهي مثلًا)، يبقى المثبّت الموقّع في نتائج التشغيل: جدّد الـ token وأعد تشغيل الـ job.

### التحديث من داخل التطبيق

في نسخة ويندوز المثبّتة، لوحة الإصدار الجديد فيها «نزّل التحديث» ثم «ثبّت وأعد التشغيل» (`apps/desktop/updater.cjs`). ما يتشغّل المثبّت إلا لو تحقق كل هذا:

- SHA256 حق الملف يطابق المنشور في الإصدار.
- توقيع Authenticode صالح وعليه ختم وقت.
- لو النسخة المثبّتة موقّعة: الموقّع (Subject) نفسه بالضبط. تغيير اسم صاحب الشهادة يعني إن المستخدمين يثبّتون ذاك الإصدار يدوياً مرة وحدة.

الإصدارات التجريبية (`-beta` و`-rc`) ما تنزل من هنا. ولأن الشرط توقيع صالح، التحديث من داخل التطبيق ما يشتغل قبل توفر شهادة.

### قبل أول إصدار

- أنشئ المستودع العام `mgx757/seework-releases` بنفسك، وفيه commit واحد على الأقل (README مثلًا)، لأن `gh release create` ينشئ العلامة على آخر commit في الفرع الافتراضي. CI ما ينشئ المستودع.
- لكل إصدار: حدّث `version` في كل ملفات `package.json` (مثل commit رفع الإصدار السابق)، وانقل بنود `## [Unreleased]` في `CHANGELOG.md` إلى قسم `## [X.Y.Z] - YYYY-MM-DD`، ثم ارفع العلامة `vX.Y.Z`.

### `CHANGELOG.md` يُنشر للعموم

قسم كل إصدار ينتقل حرفيًا إلى ملاحظات الإصدار في المستودع العام، ويعرضه التطبيق للمستخدمين. **لا تكتب فيه:**

- مسارات داخلية أو أسماء أجهزة أو مستودعات خاصة.
- أسماء عملاء أو مستخدمين أو أي بيانات شخصية.
- تفاصيل ثغرات أمنية (طريقة الاستغلال، أو الملف المصاب) قبل نشر الإصلاح. اكتب «إصلاح أمني» بس.

راجع القسم قبل رفع العلامة. وبعد ما ينشر CI الإصدار، تقدر تعدّل ملاحظاته من صفحة الإصدار في GitHub لو احتجت.

### token النشر: `SEEWORK_RELEASES_TOKEN`

**الإنشاء**

1. في GitHub: Settings ← Developer settings ← Personal access tokens ← **Fine-grained tokens** ← Generate new token.
2. **Resource owner**: `mgx757`. **Expiration**: تاريخ محدد (90 يوم مثلًا). لا تختار «No expiration».
3. **Repository access**: «Only select repositories»، واختر `mgx757/seework-releases` **فقط**.
4. **Permissions** ← Repository permissions ← **Contents: Read and write**. ما تحتاج غيرها (Metadata: Read تنضاف تلقائيًا).
5. انسخ الـ token، وأضفه في المستودع الخاص: Settings ← Environments ← `windows-signing` ← Environment secrets ← Add secret، بالاسم `SEEWORK_RELEASES_TOKEN`. **لا تضيفه** في Repository secrets: البيئة مقيّدة بعلامات `v*`، فما يوصل للـ token أي فرع أو طلب دمج.
6. لا تحطه في الكود ولا في التطبيق. التطبيق يقرأ المستودع العام بدون مصادقة.

**التجديد**

GitHub يرسل تنبيه بالبريد قبل انتهاء الـ token بأسبوع. للتجديد:

1. من صفحة الـ token: **Regenerate token** واختر تاريخ انتهاء جديد. أو أنشئ token جديد بنفس الإعدادات.
2. حدّث قيمة `SEEWORK_RELEASES_TOKEN` في بيئة `windows-signing`.
3. احذف الـ token القديم لو أنشأت واحد جديد.

لو تسرّب الـ token: احذفه فورًا من صفحة الـ tokens، وأنشئ واحد جديد، وراجع إصدارات `seework-releases` الأخيرة.

لتحديث اعتمادية تشغيل سطح المكتب، حدّث إصدارها في الخادم وفي `apps/desktop/runtime/package.json` ثم حدّث ملفي القفل معًا. قفل التشغيل المنفصل هو اللي يُستخدم عند بناء المثبّت.

```powershell
pnpm install --lockfile-only
pnpm --dir apps/desktop/runtime install --ignore-workspace --node-linker=hoisted --lockfile-only
```
