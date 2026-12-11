import { existsSync } from "node:fs";
import path from "node:path";
import type { Engine } from "@kecode/shared";
import { resolveCommand } from "./check.js";
import type { LaunchSpec } from "./codex-rpc.js";

/**
 * وكلاء ACP (Agent Client Protocol) اللي يعرفهم Kecode. كل وكيل هنا يشتغل بنفس المحوّل (acp.ts):
 * عملية جانبية تتكلم JSON-RPC على stdio، وKecode هو "العميل" (client) في البروتوكول.
 *
 * إضافة وكيل جديد = سطر هنا + معرّف في ENGINES (packages/shared) + فحص في check.ts. ما يحتاج محوّل جديد.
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
}

/** مفاتيح مزوّدين ما يحتاجها أي وكيل ACP غير صاحبها */
const FOREIGN_KEYS = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|OPENAI_API_KEY|CODEX_API_KEY|AZURE_OPENAI_API_KEY)$/i;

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

export const acpAgent = (engine: Engine): AcpAgentSpec | undefined => ACP_AGENTS.find((a) => a.engine === engine);
export const isAcpEngine = (engine: Engine): boolean => !!acpAgent(engine);

/** وسيط ثابت آمن لتمريره لـ cmd.exe بدون تنصيص */
const SAFE_ARG = /^[\w.:-]+$/;

/**
 * يحدد أمر تشغيل الوكيل بدون shell. على ويندوز الأوامر المثبّتة عبر npm ملفات .cmd ما تشتغل مباشرة في Node،
 * فنمرّرها لـ cmd.exe بوسائط ثابتة من هذا الملف (نفس أسلوب check.ts وcodex-rpc.ts).
 */
export function acpLaunchSpec(spec: AcpAgentSpec, platform: NodeJS.Platform = process.platform): LaunchSpec | null {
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
  return env;
}
