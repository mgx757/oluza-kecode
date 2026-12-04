# بناء Kecode وإصداره على Windows

يثبّت CI الاعتماديات من `pnpm-lock.yaml`، ويشغّل البناء والاختبارات وتغليفًا تجريبيًا على Windows. يفحص `pnpm audit` اعتماديات المشروع واعتماديات تشغيل المثبّت بشكل مستقل. أي تنبيه بدرجة عالية أو حرجة يمنع خطوة التوقيع.

يتطلب التغليف Node.js 22 أو أحدث. يثبّت `package.json` الإصدارات المصحّحة من `tar` و`minimatch` لمسارات التغليف التي تعتمد نطاقات أقدم. عند تحديث Electron Builder، راجع هل أصبح بالإمكان إزالة هذه التثبيتات.

- `pnpm desktop:build:unsigned` يبني نسخة اختبار محلية في `.desktop-release/unsigned/`.
- `pnpm desktop:build` يبني النسخة الموقّعة في `.desktop-release/signed/`. شغّله من Windows مع `WIN_CSC_LINK` و`WIN_CSC_KEY_PASSWORD` لشهادة PFX، أو `KECODE_SIGN_CERT_SHA1` لاختيار شهادة مزوّدة بمفتاح خاص من مخزن شهادات Windows. يتحقق البناء من أن توقيع Authenticode موثوق وله طابع زمني.
- في GitHub، استخدم بيئة `windows-signing` مع `WIN_CSC_LINK` لشهادة PFX مرمّزة بـ Base64 و`WIN_CSC_KEY_PASSWORD` لكلمة مرورها. قَيّد البيئة بعلامات الإصدار `v*` حسب سياسة المستودع. عند رفع علامة إصدار، يرفع CI المثبّت الموقّع إلى نتائج التشغيل بعد اجتياز الاختبارات والفحص والتحقق من التوقيع.

لتحديث اعتمادية تشغيل سطح المكتب، حدّث إصدارها في الخادم وفي `apps/desktop/runtime/package.json` ثم حدّث ملفي القفل معًا. قفل التشغيل المنفصل هو اللي يُستخدم عند بناء المثبّت.

```powershell
pnpm install --lockfile-only
pnpm --dir apps/desktop/runtime install --ignore-workspace --node-linker=hoisted --lockfile-only
```
