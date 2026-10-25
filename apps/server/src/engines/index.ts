import { ENGINES, type Engine } from "@kecode/shared";
import type { ClaudeLaunch } from "../claudeAuth.js";
import { ClaudeAdapter } from "./claude.js";
import { CodexAdapter } from "./codex.js";
import type { EngineAdapter } from "./types.js";

export type { EngineAdapter, EngineHost } from "./types.js";

/** ما يحتاجه بناء المحوّلات من الخادم */
export interface AdapterDeps {
  /** طريقة الاتصال بـ Claude الحالية (المفتاح أو تسجيل الدخول)؛ تُقرأ عند كل تشغيل لعملية Claude */
  claudeAuth?: () => ClaudeLaunch;
}

/** يبني محوّل المحرّك المطلوب، أو يرمي خطأ عربي واضح إذا لم يكن مدعوماً */
export function createAdapter(engine: Engine, deps: AdapterDeps = {}): EngineAdapter {
  const info = ENGINES.find((e) => e.id === engine);
  if (!info) throw new Error(`المحرّك غير معروف: ${String(engine)}`);
  if (engine === "claude-code" && info.available) return new ClaudeAdapter(deps.claudeAuth);
  if (engine === "codex" && info.available) return new CodexAdapter();
  throw new Error(`المحرّك ${info.label} غير مدعوم بعد`);
}
