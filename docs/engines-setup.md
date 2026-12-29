# إعداد المحرّكات

كل محرّك أداة مستقلة تثبّتها على جهازك، وتدخلها باشتراكك أنت. يكفيك محرّك واحد عشان تبدأ.

## الطريقة السهلة: من داخل SeeWork

1. افتح **الإعدادات ← الوكلاء والنماذج**.
2. اضغط «تثبيت» أو «تسجيل الدخول» أو «تحديث» جنب المحرّك. يعرض لك SeeWork الأمر كامل، وما يشتغل إلا لما تضغط «شغّل».
3. كمّل الدخول في المتصفح لو انفتح. بعدها يعيد SeeWork الفحص لحاله.

المحرّك يصير جاهز للاختيار لما تكون حالته «جاهز».

## الأوامر على ويندوز

لو تفضّل تثبّت بنفسك من PowerShell:

| المحرّك | التثبيت | تسجيل الدخول | أقل إصدار |
|---|---|---|---|
| Claude | `irm https://claude.ai/install.ps1 \| iex` | من إعدادات SeeWork (شوف تحت) | — |
| Codex | `npm install -g @openai/codex` | `codex login` | 0.162.1 |
| OpenCode | `npm install -g @opencode/cli@2.4.4` | ما يحتاج دخول للنماذج المجانية. لاشتراك OpenCode Go احفظ مفتاحه من الإعدادات | 2.4.4 |
| Cursor | `irm 'https://cursor.com/install?win32=true' \| iex` | `cursor-agent login` | — |
| Gemini | `npm install -g @google/gemini-cli` | مفتاح API أو حساب مؤسسة. Google أوقفته للحسابات الشخصية، فاستخدم Antigravity بداله | — |
| Grok Build | `irm https://x.ai/cli/install.ps1 \| iex` | `grok login` | — |
| Antigravity | `irm https://antigravity.google/cli/install.ps1 \| iex` | `agy acp --login` | — |
| Copilot | `npm install -g @github/copilot` | `copilot login` | — |
| Kiro | `irm 'https://cli.kiro.dev/install.ps1' \| iex` | `kiro-cli login` | — |

أوامر `npm` تحتاج Node.js 22 أو أحدث. بعد التثبيت اليدوي اضغط «إعادة الفحص» في SeeWork، ولو ما تعرّف على الأداة أعد تشغيله.

## ملاحظات لكل محرّك

- **Claude:** دخول SeeWork مستقل عن دخول Claude Code في الطرفية، فلازم تسجّل من إعدادات SeeWork حتى لو كنت مسجّل هناك.
- **Codex:** يشتغل بحساب ChatGPT، أو بمفتاح OpenAI API: افتح «الوكلاء»، ثم إعدادات Codex، واختر «مفتاح API» واحفظه. المفتاح يبقى في مخزن كلمات المرور حق نظامك ويروح لـ OpenAI بس، والاستهلاك ينحسب على حسابك هناك. هذا ما يغيّر دخول `codex` في الطرفية. لو فشلت أوامره على ويندوز، شوف [حل المشاكل](troubleshooting.md#codex-ما-يقدر-يشغّل-أوامر).
- **OpenCode:** يشتغل بإعدادات خاصة بـ SeeWork، فإضافاتك وخوادم MCP حقتك في OpenCode ما تشتغل داخله.
- **Cursor:** الأمر اسمه `cursor-agent`. لو Grok مثبّت، أمر `agent` ممكن يكون حق Grok.
- **Antigravity:** المثبّت يحطه في `%LOCALAPPDATA%\agy\bin`، وأحياناً ما يضيفه للـ PATH. أضفه وأعد تشغيل SeeWork.
- **Copilot:** يحتاج اشتراك GitHub Copilot. لو عندك متغير `GH_TOKEN` أو `GITHUB_TOKEN`، يستخدمه قبل حسابك المسجّل. ولو ما سجّلت دخول، ممكن يستخدم حساب GitHub CLI (`gh`).
- **Kiro:** أداته على ويندوز تحتاج ويندوز 11. ويعتبر مجلد المشروع موثوقاً، فملفات `.kiro` فيه (خوادم MCP وhooks) تشتغل بدون موافقتك، وSeeWork ينبّهك لو لقاها.

## وكيل ثاني يدعم ACP

تقدر تضيف أي وكيل يدعم Agent Client Protocol من الإعدادات بدون تعديل الكود. التفاصيل في [README](../README.md#إضافة-وكيل-acp-من-الإعدادات-بدون-تعديل-الكود).
