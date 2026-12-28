# بناء SeeWork وإصداره على Windows

يثبّت CI الاعتماديات من `pnpm-lock.yaml`، ويشغّل البناء والاختبارات وتغليفًا تجريبيًا على Windows. يفحص `pnpm audit` اعتماديات المشروع واعتماديات تشغيل المثبّت بشكل مستقل. أي تنبيه بدرجة عالية أو حرجة يمنع خطوة التوقيع.

يتطلب التغليف Node.js 22 أو أحدث. يثبّت `package.json` الإصدارات المصحّحة من `tar` و`minimatch` لمسارات التغليف التي تعتمد نطاقات أقدم. عند تحديث Electron Builder، راجع هل أصبح بالإمكان إزالة هذه التثبيتات.

- `pnpm desktop:build:unsigned` يبني نسخة اختبار محلية في `.desktop-release/unsigned/`.
- `pnpm desktop:build` يبني النسخة الموقّعة في `.desktop-release/signed/`. شغّله من Windows مع `WIN_CSC_LINK` و`WIN_CSC_KEY_PASSWORD` لشهادة PFX، أو `SEEWORK_SIGN_CERT_SHA1` لاختيار شهادة مزوّدة بمفتاح خاص من مخزن شهادات Windows. يتحقق البناء من أن توقيع Authenticode موثوق وله طابع زمني.
- في GitHub، استخدم بيئة `windows-signing` مع `WIN_CSC_LINK` لشهادة PFX مرمّزة بـ Base64 و`WIN_CSC_KEY_PASSWORD` لكلمة مرورها. قَيّد البيئة بعلامات الإصدار `v*` حسب سياسة المستودع. عند رفع علامة إصدار، يرفع CI المثبّت الموقّع إلى نتائج التشغيل بعد اجتياز الاختبارات والفحص والتحقق من التوقيع. بعدها ينشر الإصدار في المستودع العام `mgx757/seework-releases` (القسم التالي).

## الإصدار على GitHub (الطريقة المعتادة)

البناء والنشر في المستودع العام [mgx757/seework-releases](https://github.com/mgx757/seework-releases)، والتطبيق يحدّث نفسه منه. ما نبني على جهاز أحد.

1. ارفع `version` في كل ملفات `package.json`، وانقل بنود `## [Unreleased]` لقسم الإصدار في `CHANGELOG.md`، وادمج في `master` بعد ما تنجح الفحوص.
2. شغّل البناء:

```powershell
gh workflow run release.yml --repo mgx757/seework-releases -f version=0.4.0-beta.23
```

الـ workflow يرفض لو الرقم غير اللي في `master`، أو منشور من قبل، أو فحوص نفس الكود ما نجحت. بعدها يبني المثبّت، ويوقّعه في جهاز ثاني ما يشغّل حزم المشروع، وينشره. الإصدار اللي فيه `-beta` أو `-rc` ينزل كـ prerelease.

### حجم التحديث ونافذة التقدّم

- **الفرق بس:** كل إصدار معه `SeeWork-Setup.exe.blockmap`، خريطة أجزاء المثبّت من electron-builder. التطبيق يحتفظ بمثبّت نسخته في `update` داخل مجلد بياناته (حوالي 260 ميجا)، ويقارن الخريطتين، وينزّل الأجزاء المتغيّرة ويركّب المثبّت الجديد (`apps/desktop/update-delta.cjs`). الناتج لازم يطابق البصمة الموقّعة، ولو صار أي خلل ينزل المثبّت كامل.
- **متى ينزل كامل:** أول تحديث بعد تثبيت يدوي، ولو الإصدار الحالي أو الجديد منشور بدون خريطة.
- **النافذة:** المثبّت يشتغل بـ `--updated /currentuser` فيعرض التقدّم بدون أسئلة، ثم يفتح SeeWork (`apps/desktop/installer.nsh`). النسخة المثبّتة لكل المستخدمين تتحدّث بدون نافذة.

### مفتاح التحديثات

كل إصدار معه `SeeWork-Setup.exe.sig`: توقيع Ed25519 على رقم الإصدار وبصمته (`scripts/sign-update.mjs`). التطبيق يتحقق منه بالجزء العام المكتوب في `apps/desktop/updater.cjs`.

- الجزء السري في `UPDATE_SIGNING_KEY` داخل Secrets حق `seework-releases` بس، وما له نسخة ثانية.
- لو ضاع أو تسرّب: أنشئ مفتاح جديد، وحط العام في `updater.cjs`، وانشر إصدار. النسخ المثبّتة ما بتقبله، فيثبّته المستخدمون يدوياً مرة وحدة.

الباقي في هذي الصفحة للتوقيع بشهادة ويندوز، لما نشتريها.

### اختيار الشهادة

من 1 يونيو 2023 لازم المفتاح الخاص يكون في جهاز آمن أو خدمة سحابية، والشركات ما عاد تعطي ملف PFX لشهادة جديدة ([شرح SSL.com](https://www.ssl.com/guide/which-digital-certificates-require-a-hardware-token-or-hsm/)). يعني `WIN_CSC_LINK` يصلح لشهادة قديمة بس، والجديدة تمشي على `SEEWORK_SIGN_CERT_SHA1`: برنامج الشركة يعرض الشهادة في مخزن ويندوز، والبناء يختارها ببصمتها.

| الخيار | يناسب | انتبه |
|---|---|---|
| [SSL.com](https://ssl.com/products/software-integrity/code-signing/iv/) مع eSigner | فرد أو شركة، ويشتغل من CI | اشتراك التوقيع السحابي [له سعر لحاله](https://ssl.com/guide/esigner-pricing-for-code-signing/) غير الشهادة |
| [Certum](https://shop.certum.eu/code-signing.html) مع SimplySign | فرد أو شركة، والتوقيع من جهازك | شهادة Open Source للمشاريع المفتوحة بس |
| [Azure Artifact Signing](https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options) | شركات أمريكا وكندا والاتحاد الأوروبي وبريطانيا | الأفراد في أمريكا وكندا بس. ويحتاج إعداد توقيع مختلف في `prepare.cjs` |
| [SignPath Foundation](https://signpath.org/terms) | مشروع برخصة مفتوحة معتمدة | مجاني، والناشر يطلع باسمهم مو باسمك |

تأكد من الشركة قبل الدفع إنها تقبل التحقق من بلدك. وأي شهادة جديدة ممكن يطلع معها تحذير SmartScreen لين تنبني سمعتها.

### التوقيع والنشر من جهازك

لشهادة تحتاج تأكيد منك مع كل توقيع. افتح برنامج الشركة وسجّل دخولك، ثم:

```powershell
$env:SEEWORK_SIGN_CERT_SHA1 = '<بصمة الشهادة، 40 حرف>'
pnpm desktop:build
pwsh scripts/publish-release.ps1 -Tag v1.0.0 -DryRun   # يفحص بس
pwsh scripts/publish-release.ps1 -Tag v1.0.0           # ينشر
```

السكربت يرفض المثبّت لو توقيعه غير صالح أو بدون ختم وقت، وينشر بحساب `gh` المسجّل في جهازك. لا ترفع علامة `v*` لنفس الإصدار، لأن CI بيحاول يوقّع وينشر هو كمان.

## نشر الإصدار العام وإشعار التحديث

إصدارات التطبيق ما تنقرأ من مستودع الكود، عشان تشتغل حتى لو صار خاص. لذلك ينشر CI كل إصدار في المستودع العام `mgx757/seework-releases`، والتطبيق يقرأ `releases/latest` منه بدون أي token. التطبيق يشعر المستخدم بالإصدار الجديد، ويقدر ينزّله ويثبّته من داخله (التفاصيل تحت).

عند رفع علامة `v*`، وبعد نجاح التوقيع والتحقق منه في نفس الـ job، ينفّذ CI الخطوات التالية:

1. يحسب SHA256 للمثبّت ويكتبه في `SeeWork-Setup.exe.sha256`.
2. يشغّل `scripts/release-notes.mjs`، وهو يرفض النشر لو العلامة مو بصيغة `vX.Y.Z` أو `vX.Y.Z-beta.N` أو `vX.Y.Z-rc.N`، أو لو رقمها يختلف عن `version` في `package.json`، أو لو ما فيه قسم `## [X.Y.Z]` في `CHANGELOG.md`.
3. ينشئ GitHub Release بنفس اسم العلامة ويرفع عليه `SeeWork-Setup.exe` و`SeeWork-Setup.exe.sha256`، والملاحظات هي قسم الإصدار من `CHANGELOG.md` ومعه سطر SHA256. العلامات اللي فيها `-beta` أو `-rc` تُنشر كـ prerelease، وما توصل إلا للي على نسخة تجريبية أو فعّل «استقبل النسخ التجريبية».

لو فشل التوقيع أو التحقق منه ما يُنشأ إصدار. ولو فشلت خطوة النشر نفسها (token منتهي مثلًا)، يبقى المثبّت الموقّع في نتائج التشغيل: جدّد الـ token وأعد تشغيل الـ job.

### التحديث من داخل التطبيق

الإصدار الجديد ينزل لحاله في الخلفية، ويطلع زر التحديث فوق «المزيد». الضغط عليه يقفل SeeWork ويحدّثه بصمت ويفتحه. لو فيه محادثة شغّالة، يفتح صفحة «حول» أول ويقول كم محادثة بتوقف.

ما ينزل المثبّت ولا يتشغّل (`apps/desktop/updater.cjs`) إلا لو تحقق كل هذا:

- توقيع مفتاح التحديثات صالح لنفس رقم الإصدار وبصمته.
- SHA256 حق الملف يطابق البصمة الموقّعة.
- لو النسخة المثبّتة عليها شهادة ويندوز: الجديدة موقّعة بنفس الشهادة وعليها ختم وقت.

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
5. انسخ الـ token، وأضفه في مستودع الكود: Settings ← Environments ← `windows-signing` ← Environment secrets ← Add secret، بالاسم `SEEWORK_RELEASES_TOKEN`. **لا تضيفه** في Repository secrets: البيئة مقيّدة بعلامات `v*`، فما يوصل للـ token أي فرع أو طلب دمج.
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
