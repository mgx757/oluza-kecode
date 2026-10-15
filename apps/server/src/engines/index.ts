import { ENGINES, type Engine } from "@kecode/shared";
import { ClaudeAdapter } from "./claude.js";
import { CodexAdapter } from "./codex.js";
import type { EngineAdapter } from "./types.js";

export type { EngineAdapter, EngineHost } from "./types.js";

/** يبني محوّل المحرّك المطلوب، أو يرمي خطأ عربي واضح إذا لم يكن مدعوماً */
export function createAdapter(engine: Engine): EngineAdapter {
  const info = ENGINES.find((e) => e.id === engine);
  if (!info) throw new Error(`المحرّك غير معروف: ${String(engine)}`);
  if (engine === "claude-code" && info.available) return new ClaudeAdapter();
  if (engine === "codex" && info.available) return new CodexAdapter();
  throw new Error(`المحرّك ${info.label} غير مدعوم بعد`);
}
