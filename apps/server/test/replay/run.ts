import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Engine, ServerEvent } from "@seework/shared";
import { AcpAdapter } from "../../src/engines/acp.js";
import { acpAgent } from "../../src/engines/acp-agents.js";
import { CodexAdapter } from "../../src/engines/codex.js";
import type { LaunchSpec } from "../../src/engines/codex-rpc.js";
import { Session } from "../../src/session.js";

export const REPLAY_DIR = path.dirname(fileURLToPath(import.meta.url));
export type Wire = ({ client: Record<string, unknown> } | { agent: Record<string, unknown> })[];

/** تسجيل محادثة مع محرّك: رسائلها في الاتجاهين، والمفروض يطلع منها في SeeWork */
export interface Recording {
  engine: Engine;
  /** من وين جات الرسائل: تسجيل حقيقي مع الإصدار، أو أمثلة من توثيق المحرّك */
  source: string;
  prompts: string[];
  approve: boolean;
  wire: Wire;
  expect: string[];
}

/** محرّكات تتكلم JSON على stdio؛ OpenCode خادم HTTP فما يشتغل هنا */
export function replayAdapter(engine: Engine, launch: LaunchSpec) {
  if (engine === "codex") return new CodexAdapter({ launchSpec: () => launch });
  const spec = acpAgent(engine);
  if (!spec) throw new Error(`No stdio adapter for ${engine}`);
  return new AcpAdapter(spec, { launchSpec: () => launch });
}

/** أحداث المحادثة اللي يشوفها المستخدم، سطر لكل حدث، بدون معرّفات ولا أوقات ولا مسارات الجهاز */
export function digest(events: ServerEvent[], cwd: string): string[] {
  const clean = (s: string) => s.replaceAll(cwd, "{{CWD}}").replaceAll("\\", "/");
  return events.flatMap((e): string[] => {
    switch (e.type) {
      case "assistant-text": return [`text: ${clean(e.text)}`];
      case "assistant-thinking": return [`thinking: ${clean(e.text)}`];
      case "edit-request": return [`ask edit: ${clean(e.edit.filePath)}`];
      case "tool-request": return [`ask tool: ${e.request.tool} ${clean(Object.values(e.request.input).filter((v) => typeof v === "string").join(" | "))}`.trimEnd()];
      case "models": return [`models: ${e.models.map((m) => m.value).join(", ")}`];
      case "error": return [`error: ${clean(e.message)}`];
      case "turn-done": return ["turn done"];
      default: return [];
    }
  });
}

/** يشغّل محادثة كاملة على العملية المعطاة ويرجّع اللي طلع للمستخدم */
export async function converse(o: { engine: Engine; launch: LaunchSpec; cwd: string; prompts: string[]; approve: boolean; ms?: number }): Promise<ServerEvent[]> {
  const events: ServerEvent[] = [];
  const session: Session = new Session(o.cwd, (e) => {
    events.push(e);
    const id = e.type === "edit-request" ? e.edit.id : e.type === "tool-request" ? e.request.id : undefined;
    if (!id) return;
    // الرفض بنفس اللحظة: لو تأخر توافق الجلسة على القراءة لحالها قبله
    if (o.approve) setTimeout(() => void session.approve(id), 0);
    else session.reject(id);
  }, o.engine, replayAdapter(o.engine, o.launch), { approvalMode: "partial" });
  const done = () => events.filter((e) => e.type === "turn-done" || e.type === "error").length;
  try {
    for (const [i, prompt] of o.prompts.entries()) {
      await session.send(prompt);
      const until = Date.now() + (o.ms ?? 10_000);
      while ((done() <= i || session.info().status !== "idle") && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
      if (done() <= i) throw new Error(`Turn ${i + 1} did not finish. Got:\n${digest(events, o.cwd).join("\n")}`);
    }
  } finally {
    await session.close();
  }
  return events;
}

export const playerLaunch = (fixture: string, cwd: string, log: string): LaunchSpec => ({ file: process.execPath, args: [path.join(REPLAY_DIR, "player.mjs"), fixture, cwd, log] });
export const teeLaunch = (out: string, real: LaunchSpec): LaunchSpec => ({ file: process.execPath, args: [path.join(REPLAY_DIR, "tee.mjs"), out, real.verbatim ? "verbatim" : "plain", real.file, ...real.args] });
export const readLines = <T = Record<string, unknown>>(file: string): T[] => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : []);
export const tempName = (ext: string) => `replay-${randomUUID()}.${ext}`;
