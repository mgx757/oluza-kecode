import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { ACP_FOREIGN_ENV, type Engine, type EngineState } from "@kecode/shared";
import { resolveCommand } from "./check.js";
import type { LaunchSpec } from "./codex-rpc.js";

/**
 * وكلاء ACP (Agent Client Protocol) اللي يعرفهم Kecode. كل وكيل هنا يشتغل بنفس المحوّل (acp.ts):
 * عملية جانبية تتكلم JSON-RPC على stdio، وKecode هو "العميل" (client) في البروتوكول.
 *
 * إضافة وكيل جديد = سطر هنا + معرّف في ENGINES (packages/shared) + فحص في check.ts. ما يحتاج محوّل جديد.
 * والمستخدم يقدر يضيف وكيلاً من الإعدادات بدون تعديل الكود (acp-custom.ts).
 * أوامر التشغيل من توثيق كل وكيل الرسمي (الرابط جنب كل واحد).
 */
export interface AcpAgentSpec {
  engine: Engine;
  /** الاسم في الرسائل */
  label: string;
  /** أسماء الأمر بالترتيب؛ أول واحد موجود في PATH هو المعتمد */
  commands: string[];
  /** وسائط تشغيل وضع ACP (ثابتة، ما فيها أي نص من المستخدم) */
  args: string[];
  installCommand: string;
  /** أمر تسجيل الدخول في الطرفية؛ يظهر لما يرد الوكيل بـ auth_required */
  loginCommand: string;
  /**
   * متغيرات بيئة ما تنمرّر للوكيل: مفاتيح مزوّدين ثانيين ما له علاقة بها.
   * مفاتيح الوكيل نفسه (مثل GEMINI_API_KEY) تبقى لأنها طريقة دخول رسمية عنده.
   */
  stripEnv: RegExp;
  /**
   * ملفات ومجلدات في المشروع يقرأها الوكيل بنفسه وتقدر تغيّر صلاحياته أو تشغّل كود (قوائم سماح، خوادم MCP، hooks).
   * Kecode ما يقدر يمنعها في كل وكيل، فلو لقاها ينبّه في المحادثة (القرار: تنبيه بدون منع).
   */
  projectConfig: string[];
  /** وكيل أضافه المستخدم من الإعدادات (acp-custom.ts): أمره وسائطه كما كتبها، بدون shell أبداً */
  custom?: true;
  /** متغيرات بيئة إضافية للوكيل المضاف (أسماؤها انفحصت: ما فيها مفاتيح مزوّدين ثانيين ولا KECODE_) */
  env?: Record<string, string>;
  /** الملف المحفوظ تغيّر من برا Kecode بعد آخر تأكيد: ما يشتغل لين يأكده المستخدم من جديد */
  unconfirmed?: true;
}

/** مفاتيح مزوّدين ما يحتاجها أي وكيل ACP غير صاحبها */
export const FOREIGN_KEYS = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|OPENAI_API_KEY|CODEX_API_KEY|AZURE_OPENAI_API_KEY)$/i;

export const ACP_AGENTS: readonly AcpAgentSpec[] = [
  {
    // https://cursor.com/docs/cli/acp
    engine: "cursor",
    label: "Cursor",
    // cursor-agent أولاً: أمر agent ممكن يكون Grok CLI على نفس الجهاز
    commands: ["cursor-agent", "agent"],
    args: ["acp"],
    installCommand: process.platform === "win32" ? "irm 'https://cursor.com/install?win32=true' | iex" : "curl https://cursor.com/install -fsS | bash",
    loginCommand: "cursor-agent login",
    stripEnv: FOREIGN_KEYS,
    // https://cursor.com/docs/cli/reference/permissions و run-modes
    projectConfig: [".cursor/cli.json", ".cursor/mcp.json", ".cursor/permissions.json", ".cursor/sandbox.json", ".cursor/hooks.json"],
  },
  {
    // https://geminicli.com/docs/cli/acp-mode/
    engine: "gemini",
    label: "Gemini CLI",
    commands: ["gemini"],
    args: ["--acp"],
    installCommand: "npm install -g @google/gemini-cli",
    loginCommand: "gemini",
    stripEnv: FOREIGN_KEYS,
    // https://geminicli.com/docs/reference/configuration (إعدادات المشروع تغلب إعدادات المستخدم)
    projectConfig: [".gemini/settings.json", ".gemini/commands", ".gemini/extensions", ".env", ".gemini/.env"],
  },
  {
    // https://zed.dev/acp/agent/grok-build — Cursor صار Grok Build (نوفمبر 2026) ويحمل إعدادات Cursor معه
    engine: "grok",
    label: "Grok Build",
    commands: ["grok"],
    args: ["agent", "stdio"],
    // https://docs.x.ai/build/overview و https://docs.x.ai/build/cli/reference
    installCommand: process.platform === "win32" ? "irm https://x.ai/cli/install.ps1 | iex" : "curl -fsSL https://x.ai/cli/install.sh | bash",
    loginCommand: "grok login",
    stripEnv: FOREIGN_KEYS,
    projectConfig: [".grok", ".cursor/cli.json", ".cursor/mcp.json", ".cursor/permissions.json", ".cursor/sandbox.json", ".cursor/hooks.json"],
  },
  {
    // https://antigravity.google/docs/cli/acp — الدخول مرة بـ agy أو agy acp --login، وagy acp يعيد استخدامه
    engine: "antigravity",
    label: "Antigravity",
    commands: ["agy"],
    args: ["acp"],
    installCommand: process.platform === "win32" ? "irm https://antigravity.google/cli/install.ps1 | iex" : "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    loginCommand: "agy acp --login",
    stripEnv: FOREIGN_KEYS,
    // مسارات إعدادات المشروع عند Antigravity غير موثّقة عندنا بعد؛ هذي اللي يشاركها مع Gemini CLI
    projectConfig: [".gemini/settings.json", ".gemini/commands", ".agents", ".agent"],
  },
];

/** الوكلاء المضافين من الإعدادات؛ acp-custom.ts يحدّثها عند التحميل وبعد كل تعديل */
let customAgents: readonly AcpAgentSpec[] = [];
export const setCustomAcpSpecs = (specs: readonly AcpAgentSpec[]) => void (customAgents = specs);

export const acpAgent = (engine: Engine): AcpAgentSpec | undefined => ACP_AGENTS.find((a) => a.engine === engine) ?? customAgents.find((a) => a.engine === engine);
/** كل الوكلاء: المعروفين ثم المضافين */
export const allAcpAgents = (): AcpAgentSpec[] => [...ACP_AGENTS, ...customAgents];
export const isAcpEngine = (engine: Engine): boolean => !!acpAgent(engine);

/** وسيط ثابت آمن لتمريره لـ cmd.exe بدون تنصيص */
const SAFE_ARG = /^[\w.:-]+$/;

/**
 * يحدد أمر تشغيل الوكيل بدون shell. على ويندوز الأوامر المثبّتة عبر npm ملفات .cmd ما تشتغل مباشرة في Node،
 * فنمرّرها لـ cmd.exe بوسائط ثابتة من هذا الملف (نفس أسلوب check.ts وcodex-rpc.ts).
 */
export function acpLaunchSpec(spec: AcpAgentSpec, platform: NodeJS.Platform = process.platform): LaunchSpec | null {
  if (spec.custom) {
    const r = customLaunch(spec, platform);
    return "file" in r ? r : null;
  }
  if (!spec.args.every((a) => SAFE_ARG.test(a))) return null;
  for (const command of spec.commands) {
    const resolved = resolveCommand(command, platform);
    if (!resolved || !existsSync(resolved)) continue;
    if (platform === "win32" && /\.(cmd|bat)$/i.test(resolved)) {
      return {
        file: process.env.ComSpec ?? "cmd.exe",
        args: ["/d", "/s", "/c", `"${path.normalize(resolved)}" ${spec.args.join(" ")}`],
        verbatim: true,
      };
    }
    if (platform === "win32" && /\.ps1$/i.test(resolved)) continue;
    return { file: resolved, args: [...spec.args] };
  }
  return null;
}

const BATCH = /\.(cmd|bat)$/i;
const POWERSHELL = /\.ps1$/i;

/** مسار ملف دفعي يدخل بين علامتي تنصيص في سطر cmd.exe: التنصيص و% يفسّرهم cmd حتى داخل التنصيص */
const SAFE_BATCH_PATH = /^[^"%\r\n\0]+$/;

const BATCH_ARGS_HELP = "اكتب مسار ملف تنفيذي (.exe)، أو node ومسار ملف .js كأول وسيط، فالوسائط توصل كما هي بدون cmd.exe.";

/**
 * قاعدة ملفات .cmd و.bat للوكلاء المضافين: تشتغل عن طريق cmd.exe (/d /s /c) بوسائط حرفية، فكل وسيط لازم يطابق
 * ^[\w.:-]+$ (نفس قاعدة الوكلاء المعروفين)، لأن cmd.exe يفسّر & و| و% و^ والمسافات وعلامات التنصيص.
 * ملفات .ps1 ترفض دايماً. يرجع سبب الرفض بالعربي، أو null لو سليم. أي وسيط أو أمر ما ينطبق عليه شي (مو ملف دفعي) سليم.
 */
export function scriptProblem(label: string, command: string, args: readonly string[]): string | null {
  if (POWERSHELL.test(command)) return `${label}: ملفات PowerShell (.ps1) ما تنقبل كأمر وكيل. ${BATCH_ARGS_HELP}`;
  if (!BATCH.test(command)) return null;
  const bad = args.findIndex((a) => !SAFE_ARG.test(a));
  if (bad < 0) return null;
  return `${label}: الأمر ${path.basename(command)} ملف .cmd أو .bat فيشتغل عن طريق cmd.exe، وcmd.exe يفسّر الرموز مثل & و% والمسافات وعلامات التنصيص. لذلك كل وسيط معه لازم يكون حروفاً وأرقاماً و _ و . و : و - فقط، والوسيط ${bad + 1} ما ينطبق عليه. ${BATCH_ARGS_HELP}`;
}

/**
 * تشغيل وكيل مضاف: الأمر مسار مطلق لملف موجود أو اسم في PATH.
 * - ملف تنفيذي عادي: spawn مباشر بدون shell والوسائط تنمرّر كما هي.
 * - .cmd و.bat (ويندوز): عن طريق cmd.exe بنفس طريقة acpLaunchSpec (/d /s /c ووسائط حرفية)، بشرط وسائط آمنة (scriptProblem).
 * - .ps1: مرفوض.
 * يرجع سبباً بالعربي مع الحالة لما ما يقدر يشغّله.
 */
export function customLaunch(spec: AcpAgentSpec, platform: NodeJS.Platform = process.platform): LaunchSpec | { state: EngineState; message: string } {
  const command = spec.commands[0] ?? "";
  if (spec.unconfirmed) return { state: "error", message: `إعدادات ${spec.label} تغيّرت من برا Kecode بعد آخر تأكيد. افتحها في إدارة المحرّكات وأكّد الأمر من جديد.` };
  const refuse = (message: string) => ({ state: "error" as const, message });
  const win = platform === "win32";
  if (win) {
    const problem = scriptProblem(spec.label, command, spec.args);
    if (problem) return refuse(problem);
  }
  let resolved: string | null;
  if (path.isAbsolute(command)) {
    let file = false;
    try {
      file = statSync(command).isFile();
    } catch {
      file = false;
    }
    resolved = file ? command : null;
  } else resolved = resolveCommand(command, platform);
  if (!resolved || !existsSync(resolved)) return { state: "not-installed", message: `ما لقينا الأمر ${command}. تأكد إنه مثبّت وموجود في PATH حق Kecode، أو اكتب مساره الكامل.` };
  if (win) {
    // الأمر اسم في PATH وطلع ملفاً دفعياً أو PowerShell (مثل gemini.cmd من npm)
    const problem = scriptProblem(spec.label, resolved, spec.args);
    if (problem) return refuse(problem);
    if (BATCH.test(resolved)) {
      if (!SAFE_BATCH_PATH.test(resolved)) return refuse(`${spec.label}: مسار الملف ${path.basename(resolved)} فيه رموز (" أو %) ما تنمرّر لـ cmd.exe بأمان. انقل الملف لمسار بدونها.`);
      return { file: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `"${path.normalize(resolved)}" ${spec.args.join(" ")}`.trimEnd()], verbatim: true };
    }
  }
  return { file: resolved, args: [...spec.args] };
}

/** ملفات إعدادات الوكيل الموجودة في مجلد المشروع (مسارات نسبية)، للتنبيه قبل التشغيل */
export function foundProjectConfig(spec: AcpAgentSpec, cwd: string): string[] {
  return spec.projectConfig.filter((rel) => existsSync(path.join(cwd, rel)));
}

export const projectConfigNotice = (spec: AcpAgentSpec, files: string[]) =>
  `${spec.label} يقرأ إعدادات من هذا المشروع بنفسه (${files.join("، ")}). هذي الإعدادات ممكن تسمح بأوامر أو أدوات بدون ما تمر على موافقتك في Kecode، فراجعها لو المشروع مو من مصدر تثق فيه.`;

/** بيئة عملية الوكيل: بيئة Kecode بدون مفاتيح المزوّدين الثانيين ولا متغيرات Kecode الداخلية */
export function acpEnvironment(spec: AcpAgentSpec, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(source)) {
    if (spec.stripEnv.test(k) || /^KECODE_/i.test(k)) continue;
    env[k] = v;
  }
  // متغيرات الوكيل المضاف فوق بيئة Kecode، بنفس القاعدة: ما فيها مفتاح مزوّد ثاني ولا متغير Kecode
  for (const [k, v] of Object.entries(spec.env ?? {})) {
    if (spec.stripEnv.test(k) || ACP_FOREIGN_ENV.test(k)) continue;
    // ويندوز ما يفرّق بين حالة الأحرف في أسماء المتغيرات: نشيل النسخة القديمة بأي حالة
    if (process.platform === "win32") for (const old of Object.keys(env)) if (old.toLowerCase() === k.toLowerCase()) delete env[old];
    env[k] = v;
  }
  return env;
}
