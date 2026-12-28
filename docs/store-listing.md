# بيانات متجر مايكروسوفت

النصوص اللي تنلصق في Partner Center عند رفع نسخة. الحزمة نفسها من `pnpm desktop:build:store` ← `.desktop-release/store/SeeWork.msix`، والمتجر يوقّعها.

## الهوية

| الحقل | القيمة |
|---|---|
| Package/Identity/Name | `OzillaFlow.seework` |
| Publisher | `CN=EA8578C6-E11D-405A-BCF0-4296B02748A9` |
| PublisherDisplayName | `Ozilla Flow` |

رقم المتجر أربع خانات: `0.4.0-beta.26` يصير `1.4.26.0` (`scripts/build-msix.cjs`).

## Description (English)

SeeWork needs an AI coding agent that you install and sign in to yourself, such as Claude, Codex or OpenCode. Most agents need a paid plan or an API key from their own provider. SeeWork can install the agents for you when you ask it to. Git is needed for projects that use separate copies.

SeeWork is a desktop workspace for running AI coding agents on your own projects. Replies and code are created live by generative AI, so review them before you use them.

- Run several agents side by side, each in its own copy of your project
- See every change, and approve commands and edits before they happen
- Review, merge and open pull requests without leaving the app
- Schedule tasks, and compare how different agents solve the same one
- Built-in browser, terminal and voice typing
- Arabic and English, with right-to-left support

Your chats and files stay on your computer. They are shared only with the agent provider you choose and the apps you connect.

## الوصف (العربي)

SeeWork يحتاج وكيل ذكاء اصطناعي تثبّته وتسجّل دخولك فيه بنفسك، مثل Claude أو Codex أو OpenCode، وأغلبها يحتاج اشتراك أو مفتاح من شركته. SeeWork يقدر يثبّت لك الوكيل لما تطلب. وGit مطلوب للمشاريع اللي تشتغل بنسخ منفصلة.

مساحة عمل على جهازك تشغّل وكلاء البرمجة على مشاريعك. الردود والكود من الذكاء الاصطناعي التوليدي، فراجعها قبل ما تعتمد عليها.

- شغّل أكثر من وكيل مع بعض، كل واحد في نسخته من المشروع
- شف كل تعديل، ووافق على الأوامر والتعديلات قبل ما تصير
- راجع وادمج وافتح طلبات الدمج من داخل التطبيق
- جدول المهام، وقارن حلول الوكلاء لنفس المهمة
- متصفح وطرفية وكتابة بالصوت
- عربي وإنجليزي

محادثاتك وملفاتك على جهازك، وما توصل إلا للوكيل اللي تختاره والتطبيقات اللي تربطها.

## Restricted capabilities (تبرير الصلاحيات)

**runFullTrust**

SeeWork is a packaged Electron desktop app. It starts developer tools the user has installed (Git, Node.js and command-line coding agents), hosts a terminal, and edits files in project folders the user picks. These need a full trust process.

**unvirtualizedResources**

SeeWork is a developer tool whose work must be visible outside the app. Coding agents and package managers it runs for the user write to the user's profile (for example global npm packages in AppData, and tool settings). With virtualization on, those files would exist only inside SeeWork: the tools wouldn't work in the user's own terminal or editor, and removing SeeWork would delete them. SeeWork's own data must also be shared with the version downloaded from GitHub, so that users who switch keep their chats. The app writes only to its data folder, to project folders the user picks, and where the tools the user runs write.

## Notes for certification

- Live generative AI: yes. To report content: More → About → Report a problem or inappropriate content.
- The app opens without an account. To try an agent: Agents → install one (for example OpenCode) → sign in.
- The app doesn't update itself in this version; the Store does.
- The remote (phone) access is off by default.

## باقي على صاحب الحساب

- السعر والأسواق، وتصنيف العمر (استبيان)، والفئة: Developer tools.
- 4 صور للتطبيق على الأقل، 1366×768 أو أكبر.
- رابط سياسة الخصوصية: `https://github.com/mgx757/seework/blob/master/docs/privacy.md` (يشتغل بعد الدمج).
