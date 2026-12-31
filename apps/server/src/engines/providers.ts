import os from "node:os";
import path from "node:path";
import type { BuiltinEngine, Engine, EngineStatus, LoginEngine } from "@seework/shared";
import { claudeLoginEnv } from "../claudeAuth.js";
import { claudeConfigDir } from "../claudeConfig.js";
import { codexAuthInfo } from "../codexAuth.js";
import { codexDir } from "../codexDir.js";
import type { PlanUsage } from "../planProbe.js";
import { parseAgyUsage } from "./agy-usage.js";
import type { RunResult } from "./check.js";
import { MIN_CODEX_VERSION, MIN_OPENCODE_VERSION } from "./versions.js";

/**
 * تعريف كل محرّك في الخادم: أوامره، ودخوله، وأي قاعدة خاصة فيه. باقي الخادم يقرأ من هنا بدل ما يسأل عن اسم المحرّك.
 *
 * إضافة محرّك جديد:
 * - وكيل يدعم ACP: سطر هنا فيه `acp`، وسطر في ENGINES (packages/shared) باسمه وقدراته. ما يحتاج محوّلاً.
 * - غيره: نفس السطرين، ومحوّل في engines/index.ts.
 *
 * هذا الملف ما يستورد المحوّلات ولا الفحص (أنواع بس)، فأي ملف يقدر يستورده بدون دوران.
 * أوامر التشغيل من توثيق كل أداة الرسمي (الرابط جنب كل واحد).
 */
export interface EngineProvider {
  engine: BuiltinEngine;
  /** أسماء الأمر بالترتيب؛ أول واحد مثبّت هو المعتمد */
  commands: string[];
  installCommand(platform: NodeJS.Platform): string;
  /** أمر تسجيل الدخول في الطرفية؛ فاضي = ما يحتاج */
  loginCommand: string;
  /** يفحص الدخول بأمر الأداة الرسمي؛ يرجع الحالة فقط */
  login?(run: (args: string[]) => Promise<RunResult>): Promise<Pick<EngineStatus, "state" | "message" | "slow">>;
  /** أقل إصدار مدعوم؛ الأقدم منه حالته unsupported (بروتوكول تجريبي يتغير بين الإصدارات) */
  minVersion?: string;
  /** minVersion هو الإصدار الوحيد المقبول؛ غيره (حتى الأحدث) unsupported بهذي الرسالة */
  exactVersion?: string;
  /** أمر التحديث للإصدار الأحدث (يظهر مع unsupported) */
  updateCommand?: string;
  /** بيئة أوامر الأداة لو غير بيئة الخادم (Claude: مجلد SeeWork المستقل، مو ~/.claude) */
  cliEnv?(): NodeJS.ProcessEnv;
  /**
   * وكيل ACP: يشتغل بالمحوّل المشترك (acp.ts)، ودخوله يتأكد بجلسة ACP فاضية في مجلد مؤقت (acp-probe.ts)،
   * لأن ما فيه أمر رسمي يفحصه بدون تفاعل
   */
  acp?: {
    /** الاسم في الرسائل */
    label: string;
    /** وسائط تشغيل وضع ACP (ثابتة) */
    args: string[];
    /** ملفات في المشروع يقرأها الوكيل بنفسه وتقدر تغيّر صلاحياته أو تشغّل كوداً (AcpAgentSpec.projectConfig) */
    projectConfig: string[];
  };
  /** دخول من داخل SeeWork بدون طرفية (engineLogin.ts): أمره، والمواقع اللي نقبل منها رابط الدخول */
  signIn?: { label: string; args: string[]; hosts: RegExp };
  /** ملف الدخول: نراقب وقته وحجمه بس، وما نفتحه أبداً (engineWatch.ts) */
  signInFile?(): string;
  /** أمر يعطي حدود الخطة بدون تشغيل المحرّك (planProbe.ts) */
  usage?: { command: string; args: readonly string[]; parse(out: string): PlanUsage | null };
  /** في التخطيط ما يقرأ ملفات المرفقات بنفسه: نرسل له نصها */
  planTextFiles?: true;
  /** قراءاته العادية تحكمها سياسته هو، فطلب الموافقة منه لأداة غير الأوامر ممكن يشمل أكثر من ملف: ما ينقبل تلقائياً */
  nativeReadPolicy?: true;
}

const byPlatform = (windows: string, unix: string) => (platform: NodeJS.Platform) => (platform === "win32" ? windows : unix);
const LOGIN_CHECK_TIMEOUT = { state: "error", slow: true, message: "انتهت مهلة فحص تسجيل الدخول (10 ثوانٍ)." } as const;
const LOGIN_CHECK_FAILED = { state: "error", message: "تعذّر تشغيل أمر فحص تسجيل الدخول." } as const;
const CURSOR_CONFIG = [".cursor/cli.json", ".cursor/mcp.json", ".cursor/permissions.json", ".cursor/sandbox.json", ".cursor/hooks.json"];

/** بنفس ترتيب ENGINES */
export const PROVIDERS: readonly EngineProvider[] = [
  {
    engine: "claude-code",
    commands: ["claude"],
    installCommand: byPlatform("irm https://claude.ai/install.ps1 | iex", "curl -fsSL https://claude.ai/install.sh | bash"),
    loginCommand: "claude auth login",
    // المصدر: https://code.claude.com/docs/en/cli-reference (claude auth status: exit 0 مسجّل، 1 غير مسجّل)
    async login(run) {
      const r = await run(["auth", "status"]);
      if (r.kind === "timeout") return LOGIN_CHECK_TIMEOUT;
      if (r.kind !== "done") return LOGIN_CHECK_FAILED;
      if (r.code === 0) return { state: "ready" };
      if (r.code === 1) return { state: "needs-login" };
      return { state: "unknown", message: `أرجع أمر الحالة رمزاً غير متوقع (${r.code}).` };
    },
    cliEnv: () => claudeLoginEnv(process.env) as NodeJS.ProcessEnv,
    signIn: { label: "Claude", args: ["auth", "login", "--claudeai"], hosts: /(^|\.)(claude\.com|claude\.ai|anthropic\.com)$/ },
    signInFile: () => path.join(claudeConfigDir(), ".credentials.json"),
  },
  {
    engine: "codex",
    commands: ["codex"],
    installCommand: () => "npm install -g @openai/codex",
    loginCommand: "codex login",
    // المصدر: توثيق Codex CLI: «codex login status» يخرج بكود 0 عند وجود بيانات دخول.
    // كود الفشل عند عدم الدخول غير موثّق، فأي كود غير صفر نسمّيه «غير معروف» ولا نخمّن
    async login(run) {
      const auth = codexAuthInfo();
      if (auth.mode === "apiKey") return auth.keySaved ? { state: "ready" } : { state: "needs-api-key", message: "لا يوجد مفتاح API محفوظ لـ Codex. افتح إعدادات Codex وأدخل المفتاح، أو اختر حساب ChatGPT." };
      const r = await run(["login", "status"]);
      if (r.kind === "timeout") return LOGIN_CHECK_TIMEOUT;
      if (r.kind !== "done") return LOGIN_CHECK_FAILED;
      if (r.code === 0) return { state: "ready" };
      return { state: "unknown", message: `التوثيق الرسمي لا يحدد معنى الرمز ${r.code}؛ سجّل الدخول بالأمر أدناه إن لم تكن مسجّلاً.` };
    },
    minVersion: MIN_CODEX_VERSION,
    updateCommand: "npm install -g @openai/codex@latest",
    signIn: { label: "Codex", args: ["login"], hosts: /(^|\.)(openai\.com|chatgpt\.com)$/ },
    signInFile: () => path.join(codexDir(), "auth.json"),
    planTextFiles: true,
  },
  {
    engine: "opencode",
    commands: ["opencode"],
    // The isolated engine can use signed-out models or provider keys from its environment.
    // An OpenCode Console login can bring higher-precedence configuration and tools.
    installCommand: () => `npm install -g @opencode/cli@${MIN_OPENCODE_VERSION}`,
    loginCommand: "",
    minVersion: MIN_OPENCODE_VERSION,
    exactVersion: `SeeWork يدعم إصدار OpenCode ${MIN_OPENCODE_VERSION} بعد التحقق من سياسة الموافقات.`,
    updateCommand: `npm install -g @opencode/cli@${MIN_OPENCODE_VERSION}`,
    nativeReadPolicy: true,
  },
  {
    // https://cursor.com/docs/cli/acp. «agent status» كود خروجه وصيغة مخرجاته غير موثّقين
    engine: "cursor",
    // cursor-agent أولاً: أمر agent ممكن يكون Grok CLI على نفس الجهاز (نفس الاسم)
    commands: ["cursor-agent", "agent"],
    installCommand: byPlatform("irm 'https://cursor.com/install?win32=true' | iex", "curl https://cursor.com/install -fsS | bash"),
    loginCommand: "cursor-agent login",
    // https://cursor.com/docs/cli/reference/permissions و run-modes
    acp: { label: "Cursor", args: ["acp"], projectConfig: CURSOR_CONFIG },
  },
  {
    // https://geminicli.com/docs/cli/acp-mode/
    engine: "gemini",
    commands: ["gemini"],
    installCommand: () => "npm install -g @google/gemini-cli",
    loginCommand: "gemini",
    // https://geminicli.com/docs/reference/configuration (إعدادات المشروع تغلب إعدادات المستخدم)
    acp: { label: "Gemini CLI", args: ["--acp"], projectConfig: [".gemini/settings.json", ".gemini/commands", ".gemini/extensions", ".env", ".gemini/.env"] },
    signInFile: () => path.join(os.homedir(), ".gemini", "oauth_creds.json"),
  },
  {
    // https://docs.x.ai/build/overview و https://docs.x.ai/build/cli/reference
    // Cursor صار Grok Build (نوفمبر 2026، https://zed.dev/acp/agent/grok-build) ويحمل إعدادات Cursor معه
    engine: "grok",
    // مثبّت Grok يضيف أمر agent كمان، فـ Cursor يفضّل cursor-agent
    commands: ["grok"],
    installCommand: byPlatform("irm https://x.ai/cli/install.ps1 | iex", "curl -fsSL https://x.ai/cli/install.sh | bash"),
    loginCommand: "grok login",
    acp: { label: "Grok Build", args: ["agent", "stdio"], projectConfig: [".grok", ...CURSOR_CONFIG] },
  },
  {
    // https://antigravity.google/docs/cli/acp — الدخول مرة بـ agy أو agy acp --login، وagy acp يعيد استخدامه
    engine: "antigravity",
    // مثبّت ويندوز يحطه في %LOCALAPPDATA%\agy\bin وما يضيفه للـ PATH دايماً: لازم يكون في PATH حق SeeWork
    commands: ["agy"],
    installCommand: byPlatform("irm https://antigravity.google/cli/install.ps1 | iex", "curl -fsSL https://antigravity.google/cli/install.sh | bash"),
    loginCommand: "agy acp --login",
    // مسارات إعدادات المشروع عند Antigravity غير موثّقة عندنا بعد؛ هذي اللي يشاركها مع Gemini CLI
    acp: { label: "Antigravity", args: ["acp"], projectConfig: [".gemini/settings.json", ".gemini/commands", ".agents", ".agent"] },
    usage: { command: "agy", args: ["usage", "--json"], parse: parseAgyUsage },
  },
  {
    // https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server (معاينة عامة).
    // مفاتيح COPILOT_GITHUB_TOKEN وGH_TOKEN وGITHUB_TOKEN طريقة دخول رسمية عنده، فما نحذفها من بيئته
    engine: "copilot",
    commands: ["copilot"],
    installCommand: () => "npm install -g @github/copilot",
    loginCommand: "copilot login",
    acp: {
      label: "GitHub Copilot",
      args: ["--acp", "--stdio"],
      projectConfig: [".mcp.json", ".github/mcp.json", ".github/copilot", ".github/hooks", ".github/agents", ".claude/settings.json", ".claude/settings.local.json", ".claude/agents"],
    },
  },
  {
    // https://kiro.dev/docs/cli/acp — بدون قرار ثقة يعتبر المجلد موثوقاً، فملفاته تحت تشتغل
    engine: "kiro",
    commands: ["kiro-cli"],
    installCommand: byPlatform("irm 'https://cli.kiro.dev/install.ps1' | iex", "curl -fsSL https://cli.kiro.dev/install | bash"),
    loginCommand: "kiro-cli login",
    acp: { label: "Kiro", args: ["acp"], projectConfig: [".kiro/settings", ".kiro/agents", ".kiro/hooks"] },
  },
];

/** undefined = وكيل أضافه المستخدم من الإعدادات، أو محرّك غير معروف */
export const engineProvider = (engine: Engine | string): EngineProvider | undefined => PROVIDERS.find((p) => p.engine === engine);

/** المحرّكات اللي يسجّل الخادم دخولها بدون طرفية */
export const SIGN_IN_ENGINES = PROVIDERS.filter((p) => p.signIn).map((p) => p.engine as LoginEngine);
