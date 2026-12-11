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
}

/** مفاتيح مزوّدين ما يحتاجها أي وكيل ACP غير صاحبها */
const FOREIGN_KEYS = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|OPENAI_API_KEY|CODEX_API_KEY|AZURE_OPENAI_API_KEY)$/i;

export const ACP_AGENTS: readonly AcpAgentSpec[] = [
  {
    // https://cursor.com/docs/cli/acp
    engine: "cursor",
    label: "Cursor",
    commands: ["agent", "cursor-agent"],
    args: ["acp"],
    installCommand: process.platform === "win32" ? "irm 'https://cursor.com/install?win32=true' | iex" : "curl https://cursor.com/install -fsS | bash",
    loginCommand: "agent login",
    stripEnv: FOREIGN_KEYS,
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

/** بيئة عملية الوكيل: بيئة Kecode بدون مفاتيح المزوّدين الثانيين ولا متغيرات Kecode الداخلية */
export function acpEnvironment(spec: AcpAgentSpec, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(source)) {
    if (spec.stripEnv.test(k) || /^KECODE_/i.test(k)) continue;
    env[k] = v;
  }
  return env;
}
