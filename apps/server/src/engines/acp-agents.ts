import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { ACP_FOREIGN_ENV, type Engine, type EngineState } from "@seework/shared";
import { resolveCommand } from "./check.js";
import type { LaunchSpec } from "./codex-rpc.js";
import { PROVIDERS } from "./providers.js";

/**
 * وكلاء ACP (Agent Client Protocol) اللي يعرفهم SeeWork. كل وكيل هنا يشتغل بنفس المحوّل (acp.ts):
 * عملية جانبية تتكلم JSON-RPC على stdio، وSeeWork هو "العميل" (client) في البروتوكول.
 *
 * إضافة وكيل جديد = سطر في providers.ts + سطر في ENGINES (packages/shared). ما يحتاج محوّل جديد.
 * والمستخدم يقدر يضيف وكيلاً من الإعدادات بدون تعديل الكود (acp-custom.ts).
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
   * SeeWork ما يقدر يمنعها في كل وكيل، فلو لقاها ينبّه في المحادثة (القرار: تنبيه بدون منع).
   */
  projectConfig: string[];
  /** وكيل أضافه المستخدم من الإعدادات (acp-custom.ts): أمره وسائطه كما كتبها، بدون shell أبداً */
  custom?: true;
  /** متغيرات بيئة إضافية للوكيل المضاف (أسماؤها انفحصت: ما فيها مفاتيح مزوّدين ثانيين ولا SEEWORK_) */
  env?: Record<string, string>;
  /** الملف المحفوظ تغيّر من برا SeeWork بعد آخر تأكيد: ما يشتغل لين يأكده المستخدم من جديد */
  unconfirmed?: true;
}

/** مفاتيح مزوّدين ما يحتاجها أي وكيل ACP غير صاحبها */
export const FOREIGN_KEYS = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|OPENAI_API_KEY|CODEX_API_KEY|AZURE_OPENAI_API_KEY)$/i;

/** الوكلاء المعروفين، من تعريفاتهم في providers.ts */
export const ACP_AGENTS: readonly AcpAgentSpec[] = PROVIDERS.flatMap(({ engine, commands, installCommand, loginCommand, acp }) =>
  acp ? [{ engine, label: acp.label, commands, args: acp.args, installCommand: installCommand(process.platform), loginCommand, stripEnv: FOREIGN_KEYS, projectConfig: acp.projectConfig }] : [],
);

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

const BATCH_ARGS_HELP = "اكتب مسار ملف تنفيذي (.exe)، أو node ومسار ملف .js كأول وسيط، فتصل الوسائط كما هي بدون cmd.exe.";

/**
 * قاعدة ملفات .cmd و.bat للوكلاء المضافين: تشتغل عن طريق cmd.exe (/d /s /c) بوسائط حرفية، فكل وسيط لازم يطابق
 * ^[\w.:-]+$ (نفس قاعدة الوكلاء المعروفين)، لأن cmd.exe يفسّر & و| و% و^ والمسافات وعلامات التنصيص.
 * ملفات .ps1 ترفض دايماً. يرجع سبب الرفض بالعربي، أو null لو سليم. أي وسيط أو أمر ما ينطبق عليه شي (مو ملف دفعي) سليم.
 */
export function scriptProblem(label: string, command: string, args: readonly string[]): string | null {
  if (POWERSHELL.test(command)) return `${label}: لا تُقبل ملفات PowerShell (.ps1) كأمر وكيل. ${BATCH_ARGS_HELP}`;
  if (!BATCH.test(command)) return null;
  const bad = args.findIndex((a) => !SAFE_ARG.test(a));
  if (bad < 0) return null;
  return `${label}: الأمر ${path.basename(command)} ملف .cmd أو .bat فيعمل عن طريق cmd.exe، وcmd.exe يفسّر الرموز مثل & و% والمسافات وعلامات التنصيص. لذلك يجب أن يتكون كل وسيط معه من حروف وأرقام و _ و . و : و - فقط، والوسيط ${bad + 1} لا ينطبق عليه ذلك. ${BATCH_ARGS_HELP}`;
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
  if (spec.unconfirmed) return { state: "error", message: `تغيّرت إعدادات ${spec.label} من خارج SeeWork بعد آخر تأكيد. افتحها في إدارة المحرّكات وأكّد الأمر من جديد.` };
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
  if (!resolved || !existsSync(resolved)) return { state: "not-installed", message: `لم نعثر على الأمر ${command}. تأكد من أنه مثبّت وموجود في PATH الخاص بـ SeeWork، أو اكتب مساره الكامل.` };
  if (win) {
    // الأمر اسم في PATH وطلع ملفاً دفعياً أو PowerShell (مثل gemini.cmd من npm)
    const problem = scriptProblem(spec.label, resolved, spec.args);
    if (problem) return refuse(problem);
    if (BATCH.test(resolved)) {
      if (!SAFE_BATCH_PATH.test(resolved)) return refuse(`${spec.label}: يحتوي مسار الملف ${path.basename(resolved)} على رموز (" أو %) لا يمكن تمريرها إلى cmd.exe بأمان. انقل الملف إلى مسار بدونها.`);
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
  `${spec.label} يقرأ إعدادات من هذا المشروع بنفسه (${files.join("، ")}). قد تسمح هذه الإعدادات بأوامر أو أدوات دون أن تمر على موافقتك في SeeWork، فراجعها إذا لم يكن المشروع من مصدر تثق به.`;

/** بيئة عملية الوكيل: بيئة SeeWork بدون مفاتيح المزوّدين الثانيين ولا متغيرات SeeWork الداخلية */
export function acpEnvironment(spec: AcpAgentSpec, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(source)) {
    if (spec.stripEnv.test(k) || /^SEEWORK_/i.test(k)) continue;
    env[k] = v;
  }
  // متغيرات الوكيل المضاف فوق بيئة SeeWork، بنفس القاعدة: ما فيها مفتاح مزوّد ثاني ولا متغير SeeWork
  for (const [k, v] of Object.entries(spec.env ?? {})) {
    if (spec.stripEnv.test(k) || ACP_FOREIGN_ENV.test(k)) continue;
    // ويندوز ما يفرّق بين حالة الأحرف في أسماء المتغيرات: نشيل النسخة القديمة بأي حالة
    if (process.platform === "win32") for (const old of Object.keys(env)) if (old.toLowerCase() === k.toLowerCase()) delete env[old];
    env[k] = v;
  }
  return env;
}
