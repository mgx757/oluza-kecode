import { ENGINES, type Engine } from "@seework/shared";
import type { ClaudeLaunch } from "../claudeAuth.js";
import { AcpAdapter } from "./acp.js";
import { acpAgent } from "./acp-agents.js";
import { ClaudeAdapter } from "./claude.js";
import { CodexAdapter } from "./codex.js";
import { OpenCodeAdapter } from "./opencode.js";
import { HuomAdapter } from "./huom.js";
import type { EngineAdapter } from "./types.js";

export type { EngineAdapter, EngineHost } from "./types.js";

/** ما يحتاجه بناء المحوّلات من الخادم */
export interface AdapterDeps {
  /** طريقة الاتصال بـ Claude الحالية (المفتاح أو تسجيل الدخول)؛ تُقرأ عند كل تشغيل لعملية Claude */
  claudeAuth?: () => ClaudeLaunch;
  /** طريقة المفتاح: سبب يمنع تشغيل Claude في المجلد لأن المفتاح ممكن يروح لغير Anthropic (null = سليم) */
  claudeEndpoint?: (cwd: string) => Promise<string | null>;
  /** ينسخ سكلز المستخدم ووكلاءه وCLAUDE.md من Claude Code (إعداد shareClaudeExtras) */
  claudeShareExtras?: () => boolean;
}

/** يبني محوّل المحرّك المطلوب، أو يرمي خطأ عربي واضح إذا لم يكن مدعوماً */
export function createAdapter(engine: Engine, deps: AdapterDeps = {}): EngineAdapter {
  const info = ENGINES.find((e) => e.id === engine);
  if (!info) throw new Error(`المحرّك غير معروف: ${String(engine)}`);
  if (engine === "claude-code" && info.available) return new ClaudeAdapter(deps.claudeAuth, deps.claudeEndpoint, deps.claudeShareExtras);
  if (engine === "codex" && info.available) return new CodexAdapter();
  if (engine === "opencode" && info.available) return new OpenCodeAdapter();
  if (engine === "huom") return new HuomAdapter();
  // أي وكيل ACP (Cursor، Gemini CLI، …) بنفس المحوّل
  const acp = acpAgent(engine);
  if (acp && info.available) return new AcpAdapter(acp);
  throw new Error(`المحرّك ${info.label} غير مدعوم بعد`);
}
