# توافق مزايا Claude Code مع SeeWork

- **التاريخ**: 26 أكتوبر 2026، على `master`، بدون تعديل أي كود.
- **تحديث (نفس اليوم، فرع `feat/project-trust`)**: انبنت «الثقة بالمجلد». سكلز المشروع وأوامره ووكلاؤه وخوادم MCP حقته رجعت للمجلدات الموثوقة، وإعدادات المشروع (allow وhooks) ما زالت ما تنحمّل أبداً. الأقسام 1 و3 و4 و5 محدّثة، والقسم 6 فيه نتائج التجارب.
- **تحديث (17 ديسمبر 2026)**: Claude في SeeWork صار له مجلد إعدادات مستقل (`apps/server/src/claudeConfig.ts`)، فكل ما تحت «مستوى المستخدم» يُقرأ منه مو من `~/.claude`. السكلز والوكلاء والأوامر و`rules` و`CLAUDE.md` تنتسخ من `~/.claude` باتجاه واحد (إعداد `shareClaudeExtras`). أما `settings.json` (قواعد allow وhooks وenv) وخوادم MCP حق المستخدم والإضافات وauto-memory فما تنتقل.
- **الإصدارات**: Claude Agent SDK `0.3.358` (يضم Claude Code `2.1.358`) في `apps/server/node_modules/@anthropic-ai/claude-agent-sdk`.
- **مصادر الحكم**: كود SeeWork (مراجعه بالملف والسطر)، وتعريفات SDK في `sdk.d.ts` (مراجعها `sdk.d.ts:السطر`)، وتجربتان فعليتان في القسم 2.
- **الرموز**: ✅ شغّالة · 🟡 جزئية · 🔒 مقفولة عن قصد · ❌ ما انبنت · ❓ غير مؤكد (ما قدرت أتأكد من الكود ولا من الوثائق ولا من تجربة).

## 1. الخلاصة

- SeeWork يشغّل Claude عبر `query()` بخيارات قليلة: `permissionMode: "default"` و`canUseTool` و`systemPrompt` بالإعداد المسبق `claude_code`. `settingSources` = `["user"]`، وفي المجلد الموثوق `["user","project"]` مع `projectConfigRoot` ومجلد نظيف و`mcpServers` (`apps/server/src/engines/claude.ts:312-339`). ما يمرر `tools` ولا `allowedTools` ولا `agents` ولا `plugins` ولا `hooks` ولا `thinking` ولا `effort` ولا `enableFileCheckpointing`.
- يعني أن كل ما يوفره Claude Code افتراضياً (الأدوات المضمّنة، الوكلاء المضمّنون) متاح، وكل ما يحتاج إعداداً من SeeWork نفسه ما انبنى.
- القفل المقصود: إعدادات المشروع (`.claude/settings*.json`) ما تنحمّل أبداً، حتى مع الثقة. السبب أمني (القسم 3).

## 2. كيف تأكدت (تجربتان على SDK نفسه)

سكربت يستدعي `query()` بنفس خيارات SeeWork (`cwd` مجلد مؤقت، `permissionMode: "default"`)، ويسأل SDK عن `supportedCommands()` و`supportedAgents()` و`mcpServerStatus()` فقط. هذا يقف عند التهيئة: ما يُرسل شي للنموذج ولا تنصرف تكلفة. السكربت خارج المشروع في مجلد مؤقت.

**التجربة أ، مجلد مشروع فيه** `.claude/skills/projskill` و`.claude/commands/projcmd.md` و`.claude/agents/projagent.md` و`.mcp.json` (فيه `projmcp`) و`CLAUDE.md`:

| `settingSources` | سكلز المشروع | أوامر المشروع | وكلاء المشروع | MCP المشروع (`.mcp.json`) |
|---|---|---|---|---|
| `["user"]` (حال SeeWork) | ما ظهر | ما ظهر | ما ظهر | ما ظهر |
| `["user","project","local"]` | ظهر | ظهر | ظهر | ظهر (`projmcp:failed@project`، فشل لأن خادمي التجريبي يخرج فوراً؛ المهم أنه حُمّل) |

**التجربة ب، مجلد إعدادات مستخدم معزول** (`CLAUDE_CONFIG_DIR`) فيه `skills/uskill` و`commands/ucmd.md` و`agents/uagent.md` وخادم `usermcp` في `.claude.json`، مع `settingSources: ["user"]`: ظهرت الأربعة كلها (`usermcp:failed@user` لنفس سبب الخروج الفوري). يعني مستوى المستخدم كامل يشتغل، بما فيه `mcpServers` في `~/.claude.json`.

ملاحظة جانبية من التجربة أ: مع `["user"]` ظهر خادما **claude.ai** (Claude Docs متصل، وGoogle Drive يحتاج مصادقة) كمصدر `claudeai`. هذي موصّلات حساب Claude ما تعتمد على `settingSources`. جرّبتها ببيئة Claude الافتراضية على هالجهاز، مو ببيئة `claudeLoginEnv` اللي يضبطها SeeWork (`apps/server/src/claudeAuth.ts`)، فكونها تظهر في جلسات SeeWork نفسها ❓ لكن المتوقع.

كذلك تأكدت أن `~/.claude.json` على هالجهاز ما فيه `mcpServers` ولا مشاريع فيها MCP، و`enabledPlugins` فاضي، و`~/.claude/settings.json` فيه hook واحد من نوع `SessionStart`. فما جرّبت إضافات حقيقية.

## 3. ما الذي يقفله `settingSources: ["user"]` بالضبط

> **الحال بعد `feat/project-trust`**: الجدول تحت يوصف المجلد غير الموثوق (وأي مجلد قبل الميزة). في المجلد الموثوق:
> - **رجع**: السكلز والأوامر والوكلاء من مجلد نظيف للجلسة (`projectTrust.ts:387`، `buildCleanConfig`)، والـ frontmatter منقّى بقائمة مسموحة (`engines/frontmatter-allowlist.ts`).
> - **رجع بموافقة لكل خادم**: خوادم `.mcp.json`. SeeWork يقراه بنفسه ويمرر الموافَق عليها بـ `mcpServers` (`projectTrust.ts:470`، `prepareProjectLaunch`).
> - **ما زال مقفول**: `.claude/settings.json` و`settings.local.json` (allow وhooks وenv وenabledPlugins). المجلد النظيف ما فيه أي ملف إعدادات، فطبقة `project` فاضية منها.
> - **إضافات المشروع** (`enabledPlugins` في إعداداته): ما زالت مقفولة، لأنها جزء من إعدادات المشروع.
> - **CLAUDE.md**: يبقى من قارئ SeeWork (`instructions.ts`). نسخة Claude مستبعدة بـ `claudeMdExcludes` حتى ينحمّل مرة وحدة (`projectTrust.ts:445`).

**المصدر**: `claude.ts:320-322` (قبل الميزة). **من قفله**: commit `db61657` بتاريخ 2026-10-17، تنفيذاً للبند 1 في `docs/audit-2026-10.md` (حرج). **ليش**: قواعد `permissions.allow` وhooks في `.claude/settings*.json` حق المستودع تتجاوز `canUseTool` (بطاقة الموافقة) وتشغّل أوامر بدون إذن. مستودع منسوخ من الإنترنت كان يشغّل كود بأول رسالة. Claude Code في الطرفية يسأل «هل تثق بهذا المجلد؟» وSDK ما يسأل، وSeeWork ما يعوّض. التحقق وقتها بتجربة حية (`apps/server/test/claude-live.test.ts`): قبل الإصلاح الأمر انفّذ بدون بطاقة والـ hooks اشتغلت، وبعده تطلع البطاقة وما يشتغل hook.

القفل أوسع من القصد (الخطر في الإعدادات وhooks، لكن القفل شمل كل شي تحت `project` و`local`):

| الشي | حالته مع `["user"]` | الدليل |
|---|---|---|
| `.claude/settings.json` و`settings.local.json` (قواعد allow/deny، hooks، env، `enabledPlugins`، وضع الصلاحيات الافتراضي) | 🔒 مقفول، وهو الهدف الأصلي | `sdk.d.ts:2262-2270`، وtest `claude-live.test.ts` |
| hooks المشروع | 🔒 مقفولة (تأكد حياً أنها ما تشتغل) | commit `db61657` |
| سكلز المشروع `.claude/skills` | 🔒 مقفولة، وهذا **أثر جانبي مو مقصود** | التجربة أ |
| أوامر المشروع `.claude/commands` | 🔒 مقفولة (أثر جانبي) | التجربة أ |
| وكلاء المشروع `.claude/agents` | 🔒 مقفولون (أثر جانبي) | التجربة أ |
| MCP المشروع `.mcp.json` | 🔒 مقفول (أثر جانبي)، وهو ينفّذ برامج بأمر المستودع | التجربة أ |
| إضافات يفعّلها المشروع (`enabledPlugins` في إعدادات المشروع) | 🔒 مقفولة بحكم قفل الإعدادات | `sdk.d.ts:7463` (يقرأ إعدادات بالترتيب user < project < local) |
| `CLAUDE.md` و`.claude/CLAUDE.md` و`CLAUDE.local.md` و`.claude/rules/**/*.md` في مجلد الجلسة، ونفسها في كل مجلد أعلى منه لين جذر المستودع (أقرب `.git`) | ✅ يعوّضها SeeWork بقراءتها بنفسه وإضافتها لتعليمات النظام، من الأعلى للأسفل مثل Claude Code | `engines/instructions.ts` (`loadProjectInstructions`) |
| `CLAUDE.md` في مجلدات فرعية تحت مجلد الجلسة (Claude Code يحمّلها لما يقرأ ملفاً فيها)، و`CLAUDE.md` فوق جذر المستودع | ❌ ما تُحمّل | `engines/instructions.ts` |
| مستوى المستخدم: `~/.claude/settings.json` (hooks، env، `model`…) | ✅ شغّال | `sdk.d.ts:2264`، والتجارب |
| مستوى المستخدم: سكلز وأوامر ووكلاء `~/.claude/*` وMCP في `~/.claude.json` | ✅ شغّال | التجربة ب |
| `~/.claude/CLAUDE.md` | ✅ ينحمّل مع `["user"]` (تجربة على خادم وهمي، القسم 6)، ويبقى مع `claudeMdExcludes` | القسم 6 |

**كيف رجّعنا الأثر الجانبي**: القسم 6 والجدول في أول هذا القسم. المجلد الموثوق يستخدم `projectConfigRoot` لمجلد نظيف بدل `plugins`، لأن الأسماء تبقى مثل ما هي (الإضافة تضيف بادئة `project:`).

## 4. الجدول

### الأدوات والتنفيذ

| الميزة | الحالة | التفاصيل والمرجع |
|---|---|---|
| الأدوات المضمّنة (Read وEdit وWrite وBash وGrep وGlob وWebFetch…) | ✅ | ما فيه `tools` ولا `allowedTools` ولا `disallowedTools` في الخيارات (`claude.ts:306-329`)، فالمجموعة الافتراضية متاحة. كل أداة تحتاج إذن تمر على `canUseTool` (`claude.ts:285`) |
| الموافقة على الأدوات | ✅ مقصود | `permissionMode: "default"` ثابت (`claude.ts:312`)، «لا نستخدم أي وضع يسمح بالكل» (`claude.ts:284`). بطاقة موافقة مع رفض بسبب اختياري. الأدوات اللي يسمح بها Claude Code تلقائياً (القراءة مثلاً) ما تمر على البطاقة، وهذا سلوكه الافتراضي |
| تعديل الملفات (Edit وMultiEdit وWrite) | ✅ | تتحول لبطاقة diff (`session.ts:864`، `packages/shared/src/index.ts:612`). `Delete` موجود في نوع الواجهة فقط (`index.ts:7`) |
| AskUserQuestion | ✅ | بطاقة أسئلة، والجواب يرجع كمدخلات الأداة (`session.ts:847`، `questions.ts`) |
| وضع التخطيط (Plan mode) | ❌ | ما فيه واجهة تغيّر الوضع، والوضع ثابت `default`. `ExitPlanMode` وEnterPlanMode ما لهم معالجة خاصة (ما لقيتهم في `apps/`). لو استدعاهم النموذج ينعاملون كأداة عامة: هل يظهر نص الخطة بالبطاقة ❓ |
| أوضاع الصلاحيات (acceptEdits وbypassPermissions وdontAsk وauto) | 🔒 | ثابت `default` عن قصد (`claude.ts:284,312`). SeeWork ما يوفر `setPermissionMode` (`sdk.d.ts:2888`). `allowDangerouslySkipPermissions` غير مستخدم |
| قواعد allow/deny من المستخدم | 🟡 | من `~/.claude/settings.json` تشتغل (المصدر `user`) وتتجاوز البطاقة، مثل ما هي في Claude Code (تأكد بتجربة، القسم 6). من المشروع 🔒 مقفولة حتى مع الثقة. ما فيه واجهة في SeeWork لـ«اسمح دائماً» (ما لقيت في `session.ts` تخزين قرار دائم) |
| TodoWrite | 🟡 | الأداة شغّالة في Claude لكن SeeWork ما يعرض قائمة المهام: يظهر سطر أداة وملخصه فاضي لأن `summarizeTool` يقرأ `file_path` أو `command` أو `pattern`… بس (`claude.ts:491-494`)، وما فيه معالجة لـTodoWrite في الواجهة. أداة غير معروفة تنعدّ «خطوة» في الملخص (`chatModel.ts:80-88`) |
| الوكلاء الفرعيون (Agent/Task) | 🟡 | الوكلاء المضمّنون ومستوى المستخدم ❓/✅ (وكلاء المستخدم أكدتهم بالتجربة ب). المشروع ✅ في المجلد الموثوق (منقّى: بدون `permissionMode` ولا `mcpServers` ولا `hooks` ولا `initialPrompt` ولا `isolation`)، و🔒 في غيره. خيار `agents` غير مستخدم. عرض أنشطة الوكيل الفرعي: `handle()` ما يفرّق رسائل `parent_tool_use_id` (`claude.ts:412-422`)، فكيف تنعرض نصوصه ❓ |
| المهام في الخلفية (Bash بـ `run_in_background`) | ❓ | SeeWork ما يتعامل معها صراحة. عملية Claude وأبناؤها تُقتل عند إغلاق الجلسة (`claude.ts:239-252`) فما تعيش بعدها. العرض في الواجهة ❓ |
| نقاط الرجوع (Checkpoints / `rewindFiles`) | ❌ | `enableFileCheckpointing` غير مفعّل (`sdk.d.ts:1699`)، ولا `rewindFiles` (`sdk.d.ts:3150`). أقرب بديل في SeeWork: نسخة git لكل جلسة وزر «حفظ ودمج»، مو رجوع داخل الجلسة |
| مستوى التفكير (thinking / effort) | ❌ | الخيارين `thinking` و`effort` غير مستخدمين (`sdk.d.ts:1912,1919`)، فالنموذج يستخدم افتراضيه. `handle()` يعرض `text` و`tool_use` بس (`claude.ts:414-419`)، فكتل التفكير ما تظهر. يمكن أن `effortLevel` من `~/.claude/settings.json` يسري ❓ |

### التخصيص (Claude Code)

| الميزة | الحالة | التفاصيل والمرجع |
|---|---|---|
| السكلز | ✅ | مستوى المستخدم ✅ (تجربة ب، و`claude-live.test.ts:100`). المشروع ✅ في المجلد الموثوق: مجلد السكل كامل، بحد 5 ميقا للسكل و20 للكل، و`SKILL.md` منقّى. الـ `!` المضمّن معطّل هناك (`disableSkillShellExecution`). في غيره 🔒. تظهر في قائمة `/` عبر `supportedCommands()` (`claude.ts:220`)، وتتحدث عبر `commands_changed`. تعليق `commands()` انصلح |
| الأوامر المخصصة `/…` | ✅ | نفس السكلز: المستخدم ✅، والمشروع ✅ في المجلد الموثوق (منقّى). أوامر SeeWork الخمسة (`clear` وmodel وusage وsettings وhelp) تغطي نسخ المحرّك (`index.ts:123-129`، `claude-commands.ts:18`) |
| أوامر / التفاعلية (الطرفية) | 🔒 | `/config` و`/doctor` و`/mcp` و`/agents` و`/login` و`/logout` و`/vim` وغيرها تُخفى وتُرفض في الخادم برسالة «هذا الأمر يحتاج طرفية Claude نفسها» (`claude-commands.ts:16`، `claude.ts:154-159`، `shared/index.ts:107`) لأنها تفاعلية أو تعدّل إعدادات الجهاز. القائمة تكتمل من `terminal_slash_commands` في init (`claude.ts:402-406`). عندنا طرفية مدمجة لكل جلسة، لكنها صدفة عادية (pwsh/bash، `terminal.ts:50-54`) مو واجهة Claude التفاعلية |
| Hooks | 🟡 مقصود | المستخدم ✅ (تأكد بتجربة، القسم 6، واختبار `claude-trust.test.ts`). المشروع 🔒 حتى مع الثقة، سواء في `settings.json` أو في frontmatter السكلز والوكلاء. hooks عبر خيار `hooks` من SeeWork غير مستخدمة |
| MCP | 🟡 | المستخدم ✅ (تجربة ب، `~/.claude.json`). المشروع ✅ في المجلد الموثوق: موافقة لكل خادم ببصمة تعريفه كاملاً، وتغيّر الأمر يحتاج موافقة جديدة. SeeWork يقرا `.mcp.json` ويمرر الموافَق عليه بـ `mcpServers`، مع توسيع `${VAR}`. `strictMcpConfig` غير مستخدم. موصّلات claude.ai تظهر ❓ (ملاحظة القسم 2). ما فيه واجهة لحالة الخوادم الحية (`mcpServerStatus` غير مستدعى) |
| الإضافات (Plugins) | ❓ | من المستخدم: `enabledPlugins` في `~/.claude/settings.json` يُقرأ حسب الوثائق (`sdk.d.ts:7463`) لكن ما جرّبت إضافة حقيقية. خيار `plugins` غير مستخدم. المشروع 🔒 |
| CLAUDE.md | 🟡 | `CLAUDE.md` و`.claude/CLAUDE.md` و`CLAUDE.local.md` و`.claude/rules/**/*.md` من جذر المستودع لين مجلد الجلسة، بالاستيراد `@` حتى عمق 5. القيود: حد 256 ك.ب للملف الواحد و40 ألف حرف للمجموع و100 ملف قواعد بعمق 4، والرابط الرمزي يُتبع بس لو هدفه داخل المستودع، وما ندخل مجلد قواعد عبر رابط، والاستيراد محصور داخل جذر المستودع (نفس جذر قرار الثقة، `trustRoot`). قاعدة فيها `paths:` تنضاف مع سطر «Applies only when working with files matching: …» لأن SeeWork ما يقدر يربطها بالملفات المفتوحة. نصوص فقط، فتنقرأ بنفس الطريقة في المجلد الموثوق وغيره (`engines/instructions.ts`)، ومُضاف (`append`) لتعليمات Claude Code. مع `project` (المجلد الموثوق) نسخة Claude مستبعدة بـ `claudeMdExcludes`، فينحمّل مرة وحدة (اختبار `claude-trust.test.ts`). `CLAUDE.md` في المجلدات الفرعية ❌ (القسم 3). `~/.claude/CLAUDE.md` ✅ (القسم 6). في جلسة النسخة المستقلة (worktree) مجلد الجلسة هو جذر النسخة، و`CLAUDE.local.md` (غالباً خارج git) ما يوصلها إلا لو انتسخ لها |
| الذاكرة (auto-memory، `~/.claude/projects/<مسار>/memory`) | ❓ | مسارها في مجلد المستخدم (`sdk.d.ts:9258`) فيُتوقع إنها تشتغل لكن ما اختبرتها. ذاكرة الجلسة (استئناف المحادثة) ✅ عبر `resume` (`claude.ts:326`، `README.md:80`) |
| الصور والمرفقات | 🟡 | حتى 4 ملفات، كل ملف 10 ميقا (`shared/index.ts:244-247`)، تُحفظ في مجلد الجلسة ويُضاف لـ Claude نص «اقرأها بأداة Read» (`claude.ts:180-185`، `session.ts:443`). ما تنرسل كصورة داخل الرسالة (محتوى الرسالة نص فقط، `claude.ts:30`)، فالنموذج يشوفها فقط إذا فتحها بـ Read. الصق (`onPaste`) واسحب وأفلت شغّالان (`Composer.tsx:259-293`) |
| اختيار النموذج | ✅ | قائمة من `supportedModels()` مع احتياطية (`claude.ts:467-481`)، وتغيير أثناء الجلسة بـ `setModel` (`claude.ts:175-198`)، والأمر `/model` |
| الاستئناف (resume) | ✅ | `claude.ts:301-331`، مع بدء جلسة جديدة تلقائياً لو ما لقى المحرّك الجلسة (`claude.ts:57-60,354`) |
| التكلفة وحدود الخطة | ✅ | `modelUsage` لكل نموذج (`claude.ts:432-461`)، وحدود الاشتراك بواجهة تجريبية في SDK (`claude.ts:223-231`، اسمها `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`) |
| المصادقة | ✅ | تسجيل دخول Claude Code (افتراضي) أو مفتاح API مع تنظيف بيئة الأوامر الفرعية وفحص العنوان (`claudeAuth.ts`، `docs/review-2026-10-25.md`) |
| الرجوع للمحادثة (`/rewind`، `/resume` منتقي) | ❌ | غير موجود ضمن أوامر SeeWork |
| وضع بدون تفاعل (`-p`)، IDE، statusline | ❌ / ليس هدف | خارج نطاق واجهة رسومية؛ `/ide` و`/statusline` في قائمة أوامر الطرفية المخفية (`claude-commands.ts:16`) |

## 5. اقتراحات لإرجاع الناقص بأمان (مرتبة بالأهمية)

القاعدة اللي تحكمها كلها: ما نرجّع أي شي ينفّذ برنامجاً أو قاعدة allow من المستودع بدون موافقة صريحة، لأن هذا بالضبط اللي قفلناه. كل اقتراح مجرّد اقتراح، وما جرّبت تنفيذ أي واحد منها.

> البنود 1 و2 و3 و10 ✅ انبنت في `feat/project-trust` (القسمين 3 و6). البند 9 انحسم جزء منه (`~/.claude/CLAUDE.md` وhooks المستخدم).

1. ✅ **نافذة «الثقة بالمجلد» (اقترحها `docs/audit-2026-10.md` البند 1، الخطوة 2).** تعرض ما في المستودع (`settings*.json` وhooks وقواعد allow و`.mcp.json` وسكلز ووكلاء) ويُحفظ القرار لكل مستودع (مثل `projects.ts`). هذي القاعدة اللي بعدها يعتمد الباقي. بدونها كل رجوع للمشروع يعيد الخطر. الجهد: متوسط.
2. ✅ **سكلز وأوامر ووكلاء المشروع بعد الثقة.** (انبنت بـ `projectConfigRoot` ومجلد نظيف، مو `plugins`. التجربة بيّنت إن `allowed-tools` يتخطى البطاقة فعلاً، فينحذف.) هي ملفات نصية (prompts) فخطرها أقل من hooks، لكن السكل والأمر يقدرون يعلنون `allowed-tools` في ترويستهم، وهذا يسمح بأدوات بدون بطاقة (تجاهله مرتبط بإعداد مُدار فقط، `sdk.d.ts:7388`). فلا نكتفي بإضافة `"project"` لـ`settingSources`: هذا يرجّع أيضاً قواعد allow وhooks المشروع. البديل الأضمن: بعد الثقة نقرأ `.claude/agents` بأنفسنا ونمرّرها بخيار `agents`، وللسكلز نمرّر مجلداً بصيغة إضافة محلية عبر `plugins` (`type: 'local'`، `sdk.d.ts:2030-2041`)، ❓ وكون `allowed-tools` فيها تُفرَض أو تُتجاهل لازم تُجرَّب قبل الاعتماد عليها. الجهد: متوسط إلى كبير.
3. ✅ **MCP المشروع (`.mcp.json`) بموافقة لكل خادم.** (بدون `strictMcpConfig`: Claude ما يشوف `.mcp.json` أصلاً لأن المجلد النظيف ما فيه.) يعرض SeeWork الخوادم المعرّفة (الأمر والوسيط) ويمرر المعتمد منها فقط عبر `mcpServers` مع `strictMcpConfig` (`sdk.d.ts:2316-2321`). لأن الخادم برنامج يشتغل بأمر المستودع، لازم بطاقة موافقة تعرض الأمر نفسه. يستدعي `mcpServerStatus()` لعرض الحالة. الجهد: متوسط.
4. **عرض TodoWrite كقائمة مهام.** لا يغيّر الأمان: الأداة تمر أصلاً. يحتاج معالجة في `summarizeTool` والواجهة. فائدته عالية لأن الوكيل يستخدمها كثيراً. الجهد: صغير.
5. **عرض الصور فعلياً للنموذج.** إرسال الصور كـ content block في `SDKUserMessage` بدل نص «اقرأها بـ Read» (`claude.ts:30`). ما يفتح صلاحيات جديدة. الجهد: صغير إلى متوسط، لكن شكل الكتلة في SDK ❓ يحتاج تأكيد.
6. ✅ **مستوى التفكير.** (انبنى: اختيار مستوى الاستدلال، وكتل thinking تنعرض قسماً مطوياً «التفكير» في المحادثة؛ redacted_thinking والفاضية ما تنعرض.) تمرير `thinking` و`effort` (اختيار من الواجهة)، وعرض كتل التفكير مطوية. ما فيه أثر أمني. الجهد: صغير.
7. **وضع التخطيط.** مع `permissionMode: "plan"` (`sdk.d.ts:2504`) النموذج ما ينفّذ شي، وهو أقل خطراً من `default`. نحتاج واجهة تغيير الوضع وبطاقة عرض الخطة والموافقة عليها (ExitPlanMode). الجهد: متوسط.
8. ✅ **نقاط الرجوع.** (انبنت بلقطات git الموجودة بدل `enableFileCheckpointing`، فتشتغل لكل المحرّكات: زر «رجّع الملفات» تحت كل رسالة، وحدودها في `README.md`.) `enableFileCheckpointing` و`rewindFiles` (`sdk.d.ts:1699,3150`) مع زر «ارجع لهالرسالة». مفيد لأن الجلسات على نسخة git معزولة أصلاً فالخطر على الملفات محدود. الجهد: متوسط.
9. **اللي لازم نتأكد منه أولاً (❓).** تجربة صغيرة تحسم: `~/.claude/CLAUDE.md` وauto-memory وإضافات المستخدم وhooks المستخدم وعرض أنشطة الوكيل الفرعي والمهام الخلفية. أغلبها يحتاج رسالة حقيقية للنموذج، فتكلّف قليلاً، ويصح نضيفها لـ`claude-live.test.ts` (يشتغل بـ `SEEWORK_LIVE_CLAUDE=1`).
10. ✅ **تصحيح تعليق** `claude.ts:212` («يشمل سكلز المستخدم والمشروع») ليطابق الواقع. تغيير تعليق فقط.
11. ✅ **تعليمات المشروع الأوسع.** (انبنت: `CLAUDE.local.md` و`.claude/rules` والمجلدات الأعلى لين جذر المستودع؛ المجلدات الفرعية باقية.) قراءة `CLAUDE.local.md` و`.claude/rules/*` ومجلدات فرعية، بنفس قيود `instructions.ts` (داخل المجلد، حد الحجم). ما فيه خطر تنفيذ، لأنها نصوص تُضاف لتعليمات النظام فقط. الجهد: صغير.
12. **(جديد) مراجعة القائمة المسموحة مع كل تحديث للـ SDK.** `test/frontmatter-allowlist.test.ts` يفشل لو تغيّر الإصدار. المراجعة: استخراج مخططات Zod للـ frontmatter من `claude.exe` الجديد ومقارنتها (القسم 6).

## 6. تجارب الثقة بالمجلد (خادم Anthropic وهمي، بدون نموذج)

- **الطريقة**:
  - خادم Messages API وهمي على `127.0.0.1` يرد بأدوات محددة (Bash، Skill).
  - Claude Code المرفق مع SDK `0.3.299` يشتغل عليه بإعدادات مستخدم معزولة (`CLAUDE_CONFIG_DIR`) ومفتاح وهمي.
  - الـ hooks والأوامر تكتب ملفات علامة، ونسجّل كل نداء لـ `canUseTool`.
  - بدون تكلفة، وبدون لمس مجلد SeeWork.
  - صارت اختبارات دائمة: `apps/server/test/fake-anthropic.ts` و`claude-trust.test.ts`.

| التجربة | النتيجة |
|---|---|
| `["user","project"]` بدون طبقة `--settings` | hooks المشروع **اشتغلت** حتى والمجلد مو موثوق في `~/.claude.json`. وخادم `.mcp.json` **انشغّل بدون موافقة** (حالته `pending` والعلامة انكتبت) |
| `allow: ["Bash(*)"]` في المشروع | يتخطى `canUseTool` **بس لو** المجلد موثوق في `~/.claude.json` (`hasTrustDialogAccepted`). غير كذا البطاقة تطلع. هذا غالباً سبب نتيجة الاختبار الحي الأصلي (بإعدادات الجهاز الحقيقية) ❓ |
| `--settings: { disableAllHooks: true }` | يوقف hooks المشروع **وhooks المستخدم**. ما فيه مفتاح يوقف المشروع بس (`allowManagedHooksOnly` للإعدادات المُدارة بس، ويوقف المستخدم بعد) |
| `ask: ["Bash"]` أو `["Bash(*)"]` في `--settings` | يغلب allow المشروع (البطاقة تطلع). `deny` يمنع الأداة بدون بطاقة. الترتيب: deny ← ask ← allow عبر الطبقات |
| `projectConfigRoot` → مجلد نظيف، والـ cwd = worktree | السكلز والأوامر والوكلاء تطلع بأسمائها. ما فيه hooks مشروع ولا `.mcp.json`. `CLAUDE.md` حق المجلد وحق المجلدات الأعلى ينحمّلان من الـ cwd |
| `plugins` (مجلد إضافة محلي) | نفس المحتوى بس بأسماء `project:pskill`. ما اخترناه |
| سكل/أمر فيه `allowed-tools: Bash(*)` (بدون تنقية) | **Bash اشتغل بدون بطاقة** |
| سكل فيه `hooks` في الـ frontmatter (بدون تنقية) | **الـ hook اشتغل** |
| `!` مضمّن في سكل أو أمر فيه `allowed-tools` | **اشتغل بدون بطاقة**. بعد حذف `allowed-tools` ما اشتغل حتى بدون `disableSkillShellExecution`، لكن الدور انقطع. مع الإعداد يتبدل بنص بديل والدور يكمل |
| بعد التنقية بالقائمة المسموحة | Bash يمر على البطاقة، والـ hook ما يشتغل |
| `claudeMdExcludes` (المجلد كله وملفات المجلدات الأعلى) | نسخة Claude من `CLAUDE.md` راحت، و`CLAUDE.md` حق المستخدم بقى. الاستيراد بـ `@` لملف برا المجلد ما انحمّل من نسخة Claude أصلاً |
| `mcpServers` من SeeWork | الخادم ينشغّل (مصدره `dynamic`) |

- **قائمة مفاتيح الـ frontmatter**: `sdk.d.ts` ما فيه قائمة السكلز. استخرجتها من مخططات Zod في `claude.exe` المرفق (نفس الإصدار)، مع وصف كل مفتاح. القائمة المسموحة في `apps/server/src/engines/frontmatter-allowlist.ts` مع تعليق بالإصدار.
- **التأكد إن الاختبارات تمسك الخطأ**: أضفت `allowed-tools` و`hooks` للقائمة المسموحة مؤقتاً، ففشلت الاختبارات الثلاثة (allowed-tools وhooks السكل والأمر)، ورجّعت القائمة.
