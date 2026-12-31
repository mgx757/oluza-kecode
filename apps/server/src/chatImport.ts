import { createReadStream, existsSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import * as zlib from "node:zlib";
import type { Engine, HistoryEvent, ImportableChat } from "@seework/shared";
import { sharedClaudeDir } from "./claudeConfig.js";
import { scope } from "./log.js";
import { codexDir } from "./codexDir.js";
import { openCodeChats, openCodeLines, type OpenCodeChat } from "./openCodeChats.js";

/**
 * محادثات Claude Code (~/.claude/projects) وCodex (~/.codex/sessions) وOpenCode (openCodeChats.ts) من خارج SeeWork: قائمة، وقراءة رسائلها. قراءة بس.
 * الاستكمال بعد الاستيراد: Claude على نسخة في مجلدنا (importTranscript)، وCodex على تفريعة منها (thread/fork)، فالأصل ما يتغيّر.
 * وOpenCode يبدأ محادثة جديدة عنده ويستلم سياق القديمة مع أول رسالة.
 */

export type ImportEngine = Extract<Engine, "claude-code" | "codex" | "opencode">;
type FileEngine = Exclude<ImportEngine, "opencode">;
export const IMPORT_ENGINES: readonly ImportEngine[] = ["claude-code", "codex", "opencode"];
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** يكفي لعنوان المحادثة ومجلدها بدون قراءة ملفات بمئات الميجات */
const HEAD_BYTES = 512 * 1024;
const TAIL_BYTES = 128 * 1024;
const MAX_TEXT = 100_000;
const TITLE = 90;

const log = scope("server");
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type ImportedEvent = { ts: number; event: HistoryEvent };
/** يوزّع الأحداث على جلسة معيّنة لاحقاً */
type Draft = { ts: number; event: { type: "user-text"; text: string } | { type: "assistant-text"; text: string } | { type: "tool-use"; tool: string; summary: string } };

const parse = (line: string): Json | null => {
  try {
    const v = JSON.parse(line) as unknown;
    return v && typeof v === "object" ? (v as Json) : null;
  } catch {
    return null;
  }
};
const time = (v: unknown) => (typeof v === "string" ? Date.parse(v) || 0 : 0);
const oneLine = (t: string, max: number) => {
  const s = t.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const clip = (t: string) => (t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT)}…` : t);

/** كلام المستخدم بس: بدون الأشياء اللي يضيفها البرنامج لرسالته (تذكيرات، ومخرجات أوامر، وسياق المجلد) */
export function userWords(raw: string): string {
  const text = raw
    .replace(/<(system-reminder|\w+_saved_memories)>[\s\S]*?<\/\1>/g, "")
    .replace(/<\/?send_user_message_question_reply>/g, "")
    .trim();
  const command = /<command-name>\s*(\/?[^<]+?)\s*<\/command-name>/.exec(text)?.[1];
  if (command) return `${command.startsWith("/") ? "" : "/"}${command} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? ""}`.trim();
  if (/^(?:<(?:local-command-\w+|bash-\w+|task-notification|environment_context|user_instructions|permissions instructions|turn_aborted|skill|INSTRUCTIONS)\b|# AGENTS\.md instructions|Caveat: The messages below|\[Request interrupted by user)/.test(text)) return "";
  return text;
}

const blocksText = (content: unknown, kinds: readonly string[]) =>
  typeof content === "string" ? content : Array.isArray(content) ? (content as Json[]).filter((b) => b && kinds.includes(b.type) && typeof b.text === "string").map((b) => b.text as string).join("\n\n") : "";

/** سطر أداة قديمة: وش اشتغل بدون مخرجاته */
const toolLine = (input: unknown): string => {
  const i = (input && typeof input === "object" ? input : {}) as Json;
  const v = i.command ?? i.cmd ?? i.file_path ?? i.path ?? i.pattern ?? i.query ?? i.url ?? i.description ?? i.prompt ?? "";
  return oneLine(Array.isArray(v) ? v.join(" ") : String(v), 200);
};

function claudeEvents(l: Json): Draft[] {
  const ts = time(l.timestamp);
  if (l.isSidechain || l.isMeta || l.isCompactSummary) return [];
  if (l.type === "user") {
    const text = userWords(blocksText(l.message?.content, ["text"]));
    return text ? [{ ts, event: { type: "user-text", text: clip(text) } }] : [];
  }
  if (l.type !== "assistant" || !Array.isArray(l.message?.content)) return [];
  return (l.message.content as Json[]).flatMap((b): Draft[] =>
    b?.type === "text" && typeof b.text === "string" && b.text.trim() ? [{ ts, event: { type: "assistant-text", text: clip(b.text) } }]
    : b?.type === "tool_use" && typeof b.name === "string" ? [{ ts, event: { type: "tool-use", tool: b.name.slice(0, 80), summary: toolLine(b.input) } }]
    : []);
}

/** Codex يكتب الرسالة بأكثر من شكل حسب إصداره: item_completed الأحدث، ثم user_message/agent_message، ثم response_item */
type CodexShape = "items" | "messages" | "raw";
function codexEvents(l: Json, shape: CodexShape): Draft[] {
  const ts = time(l.timestamp);
  const p = l.payload as Json | undefined;
  const said = (who: "user" | "agent", raw: string): Draft[] => {
    const text = who === "user" ? userWords(raw) : raw.trim();
    return text ? [{ ts, event: { type: who === "user" ? "user-text" : "assistant-text", text: clip(text) } }] : [];
  };
  if (!p) return [];
  if (shape === "items") {
    const item = l.type === "event_msg" && p.type === "item_completed" ? (p.item as Json) : null;
    if (item?.type === "UserMessage") return said("user", blocksText(item.content, ["text", "Text", "input_text"]));
    if (item?.type === "AgentMessage") return said("agent", blocksText(item.content, ["text", "Text", "output_text"]));
    if (item?.type === "CommandExecution") return [{ ts, event: { type: "tool-use", tool: "Bash", summary: toolLine({ command: Array.isArray(item.command) ? item.command.slice(-1) : item.command }) } }];
    if (item?.type === "McpToolCall") return [{ ts, event: { type: "tool-use", tool: `${item.server}/${item.tool}`.slice(0, 80), summary: toolLine(item.arguments) } }];
    return [];
  }
  if (shape === "messages") {
    if (l.type !== "event_msg") return [];
    return p.type === "user_message" ? said("user", String(p.message ?? "")) : p.type === "agent_message" ? said("agent", String(p.message ?? "")) : [];
  }
  if (l.type !== "response_item" || p.type !== "message") return [];
  return p.role === "user" ? said("user", blocksText(p.content, ["input_text"])) : p.role === "assistant" ? said("agent", blocksText(p.content, ["output_text"])) : [];
}
const codexShape = (l: Json): CodexShape | null =>
  l.type === "event_msg" && l.payload?.type === "item_completed" && /^(User|Agent)Message$/.test(l.payload.item?.type) ? "items"
  : l.type === "event_msg" && /^(user|agent)_message$/.test(l.payload?.type) ? "messages"
  : l.type === "response_item" && l.payload?.type === "message" ? "raw" : null;
const SHAPES: readonly CodexShape[] = ["items", "messages", "raw"];

/** Codex يضغط محادثاته القديمة (rollout-*.jsonl.zst) */
const packed = (file: string) => file.endsWith(".zst");
async function* lines(file: string): AsyncGenerator<Json> {
  const raw = createReadStream(file);
  const input = packed(file) ? raw.pipe(zlib.createZstdDecompress()) : raw;
  // خطأ القراءة ما يوصل للمفكوك لحاله، فيعلّق
  if (input !== raw) raw.on("error", (err) => input.destroy(err));
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      const j = line ? parse(line) : null;
      if (j) yield j;
    }
  } finally {
    raw.destroy();
    input.destroy();
  }
}

/** أول الملف وآخره، بأسطر كاملة */
async function ends(file: string, size: number): Promise<Json[]> {
  if (packed(file)) {
    const all: Json[] = [];
    for await (const l of lines(file)) all.push(l);
    return all;
  }
  const f = await open(file, "r");
  try {
    const read = async (at: number, length: number) => {
      const b = Buffer.alloc(length);
      const { bytesRead } = await f.read(b, 0, length, at);
      return b.toString("utf8", 0, bytesRead).split("\n");
    };
    if (size <= HEAD_BYTES + TAIL_BYTES) return (await read(0, size)).flatMap((l) => parse(l) ?? []);
    const head = (await read(0, HEAD_BYTES)).slice(0, -1);
    const tail = (await read(size - TAIL_BYTES, TAIL_BYTES)).slice(1);
    return [...head, ...tail].flatMap((l) => parse(l) ?? []);
  } finally {
    await f.close();
  }
}

type Found = { id: string; file: string };
async function claudeFiles(): Promise<Found[]> {
  const root = path.join(sharedClaudeDir(), "projects");
  if (!existsSync(root)) return [];
  const out: Found[] = [];
  for (const d of await readdir(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    // الوكلاء الفرعيون في مجلدات داخلية أو باسم agent-*: مو محادثات
    for (const f of await readdir(path.join(root, d.name)).catch(() => []))
      if (f.endsWith(".jsonl") && ID.test(f.slice(0, -6))) out.push({ id: f.slice(0, -6), file: path.join(root, d.name, f) });
  }
  return out;
}
async function codexFiles(): Promise<Found[]> {
  const root = path.join(codexDir(), "sessions");
  if (!existsSync(root)) return [];
  const found = new Map<string, Found>();
  for (const f of await readdir(root, { recursive: true })) {
    const [, id, zst] = /^rollout-.*-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl(\.zst)?$/i.exec(path.basename(f)) ?? [];
    if (!id || (zst && typeof zlib.createZstdDecompress !== "function")) continue;
    // نفس المحادثة بالشكلين: غير المضغوطة هي الأحدث
    if (!zst || !found.has(id)) found.set(id, { id, file: path.join(root, f) });
  }
  return [...found.values()];
}

const titleOf = (drafts: Draft[]) => {
  const first = drafts.find((d) => d.event.type === "user-text" && !d.event.text.startsWith("/")) ?? drafts.find((d) => d.event.type === "user-text");
  return first?.event.type === "user-text" ? oneLine(first.event.text, TITLE) : "";
};

/** وصف محادثة وحدة، أو null لو ما فيها كلام من المستخدم أو من SeeWork نفسه */
async function describe(engine: FileEngine, { id, file }: Found): Promise<Omit<ImportableChat, "imported"> | null> {
  const st = await stat(file);
  const all = await ends(file, st.size);
  let cwd = "";
  let title = "";
  let drafts: Draft[];
  if (engine === "claude-code") {
    cwd = all.find((l) => typeof l.cwd === "string")?.cwd ?? "";
    const last = (key: string) => [...all].reverse().find((l) => typeof l[key] === "string" && l[key].trim())?.[key] as string | undefined;
    title = last("customTitle") ?? last("aiTitle") ?? "";
    drafts = all.flatMap(claudeEvents);
  } else {
    const meta = all.find((l) => l.type === "session_meta")?.payload as Json | undefined;
    // محادثات SeeWork نفسه، والوكلاء الفرعيون
    if (!meta || /^(?:seework|kecode)/i.test(String(meta.originator ?? "")) || (meta.source && typeof meta.source === "object")) return null;
    cwd = typeof meta.cwd === "string" ? meta.cwd : "";
    const shape = SHAPES.find((s) => all.some((l) => codexShape(l) === s)) ?? "raw";
    drafts = all.flatMap((l) => codexEvents(l, shape));
  }
  // تاريخ الملف يتغيّر بالضغط، فالأصح وقت آخر رسالة
  const said = Math.max(0, ...drafts.slice(-200).map((d) => d.ts));
  if (!cwd || !drafts.some((d) => d.event.type === "user-text")) return null;
  return { engine, id, title: oneLine(title || titleOf(drafts), TITLE), cwd, folder: existsSync(cwd), at: said || Math.round(st.mtimeMs), bytes: st.size };
}

function openCodeDrafts(id: string, first = false): Draft[] {
  return openCodeLines(id, first).flatMap((l): Draft[] => {
    if ("tool" in l) return [{ ts: l.ts, event: { type: "tool-use", tool: l.tool.slice(0, 80), summary: toolLine(l.input) } }];
    const text = l.who === "user" ? userWords(l.text) : l.text.trim();
    return text ? [{ ts: l.ts, event: { type: l.who === "user" ? "user-text" : "assistant-text", text: clip(text) } }] : [];
  });
}

const describeOpenCode = (c: OpenCodeChat): Omit<ImportableChat, "imported"> => ({ engine: "opencode", id: c.id, title: oneLine(c.title || titleOf(openCodeDrafts(c.id, true)) || path.basename(c.cwd), TITLE), cwd: c.cwd, folder: existsSync(c.cwd), at: c.at, bytes: c.bytes });

const files = (engine: FileEngine) => (engine === "codex" ? codexFiles() : claudeFiles());

/** كل محادثات Claude Code وCodex وOpenCode، الأحدث أول. known = معرّفات محادثات موجودة في SeeWork */
export async function listImportable(known: ReadonlySet<string>): Promise<ImportableChat[]> {
  const out: ImportableChat[] = [];
  for (const engine of ["claude-code", "codex"] as const)
    for (const f of await files(engine)) {
      const d = await describe(engine, f).catch(() => null);
      if (d) out.push({ ...d, ...(known.has(f.id) ? { imported: true as const } : {}) });
    }
  // قاعدة تالفة أو مقفولة ما تمنع الباقي
  try {
    for (const c of openCodeChats()) out.push({ ...describeOpenCode(c), ...(known.has(c.id) ? { imported: true as const } : {}) });
  } catch (err) {
    log.warn("تعذّرت قراءة محادثات OpenCode", { err });
  }
  return out.sort((a, b) => b.at - a.at);
}

export interface ReadChat {
  title: string;
  cwd: string;
  createdAt: number;
  lastActivity: number;
  /** أحداث المحادثة لجلسة SeeWork بهذا المعرّف */
  events: (sessionId: string) => ImportedEvent[];
}

type Line = { uuid: string; parent?: string; side: boolean; cut: boolean; drafts: Draft[] };
/**
 * الأحداث اللي في الفرع الأخير بس: الرجوع لرسالة سابقة يترك فرع مهجور في نفس الملف.
 * cut = نقطة ضغط السياق: السلسلة تبدأ منها من جديد، فنكمل من السطر اللي قبلها.
 */
function lastBranch(all: Line[]): Draft[] {
  const at = new Map(all.map((l, i) => [l.uuid, i]));
  const keep = new Set<number>();
  let i = all.length - 1;
  while (i >= 0 && !all[i]!.drafts.length) i--;
  while (i >= 0 && !keep.has(i)) {
    keep.add(i);
    const l = all[i]!;
    const parent = l.parent ? at.get(l.parent) : undefined;
    if (parent !== undefined) i = parent;
    else if (l.cut) for (i--; i >= 0 && all[i]!.side; ) i--;
    else break;
  }
  return all.flatMap((l, n) => (keep.has(n) ? l.drafts : []));
}

/** يقرا المحادثة كاملة. يرمي برسالة للمستخدم */
export async function readImportable(engine: ImportEngine, id: string): Promise<ReadChat> {
  if (engine === "opencode") {
    const chat = openCodeChats().find((c) => c.id === id);
    if (!chat) throw new Error("لم نعثر على هذه المحادثة على الجهاز.");
    return readChat(describeOpenCode(chat), openCodeDrafts(id));
  }
  const found = ID.test(id) ? (await files(engine)).find((f) => f.id === id) : undefined;
  const info = found && (await describe(engine, found));
  if (!found || !info) throw new Error("لم نعثر على هذه المحادثة على الجهاز.");
  let drafts: Draft[];
  if (engine === "claude-code") {
    const all: Line[] = [];
    for await (const l of lines(found.file))
      if (typeof l.uuid === "string") all.push({ uuid: l.uuid, parent: l.parentUuid ?? l.logicalParentUuid ?? undefined, side: !!l.isSidechain, cut: l.subtype === "compact_boundary", drafts: claudeEvents(l) });
    drafts = lastBranch(all);
  } else {
    const by: Record<CodexShape, Draft[]> = { items: [], messages: [], raw: [] };
    const seen = new Set<CodexShape>();
    for await (const l of lines(found.file)) {
      const s = codexShape(l);
      if (s) seen.add(s);
      for (const shape of SHAPES) by[shape].push(...codexEvents(l, shape));
    }
    drafts = by[SHAPES.find((s) => seen.has(s)) ?? "raw"];
  }
  return readChat(info, drafts);
}

function readChat(info: Omit<ImportableChat, "imported">, drafts: Draft[]): ReadChat {
  if (!drafts.some((d) => d.event.type === "user-text")) throw new Error("لا تحتوي المحادثة على رسائل يمكن قراءتها.");
  const times = drafts.map((d) => d.ts).filter((t) => t > 0);
  const createdAt = times[0] ?? info.at;
  return {
    title: info.title, cwd: info.cwd, createdAt, lastActivity: times.at(-1) ?? info.at,
    events: (sessionId) => drafts.map((d) => ({ ts: d.ts || createdAt, event: { ...d.event, sessionId } })),
  };
}
