import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import type { HistoryEvent, MemoryEntry, MemoryKind } from "@seework/shared";
import { GENERAL_MEMORY, MEMORY_KINDS, SHELL_TOOLS } from "@seework/shared";
import { userDataDir } from "./datadir.js";

/**
 * ذاكرة المشروع: ملاحظات المستخدم (قرارات، أعراف، ملاحظات) وملخص لكل جلسة، محفوظة في مجلد بيانات SeeWork
 * (مو داخل المستودع)، وتنضاف لتعليمات أي محرّك في كل جلسة جديدة على نفس المشروع.
 * ما تُقرأ من ملفات المستودع أبداً، فمستودع منسوخ ما يقدر يزرع فيها شي؛ لهذا ما تحتاج قرار ثقة المجلد.
 * الملخص يُبنى من سجل الجلسة بدون نداء نموذج إضافي.
 * والذاكرة العامة (GENERAL_MEMORY) ملف واحد عن المستخدم نفسه يوصل لكل المحادثات، بدون ملخصات، وله حده لحاله.
 */

/** نطاق المحادثات السريعة (بلا مشروع): ذاكرة وحدة مشتركة بينها */
export const QUICK_CHATS_SCOPE = "quick-chats";
/** حد نص الذاكرة اللي ينضاف للتعليمات؛ الأحدث يبقى والأقدم يُقص */
export const MEMORY_PROMPT_CHARS = 8000;
/** حد الذاكرة العامة في التعليمات: توصل لكل محادثة، فتبقى قصيرة وما تاكل من ذاكرة المشروع */
export const GENERAL_PROMPT_CHARS = 3000;
/** حد نص المدخل الواحد */
export const MEMORY_ENTRY_CHARS = 4000;
/** أقصى عدد ملخصات جلسات نحتفظ به لكل مشروع (الأقدم يُحذف) */
export const MAX_SUMMARIES = 40;
/** أقصى عدد ملاحظات المستخدم لكل مشروع */
export const MAX_NOTES = 200;

export class MemoryError extends Error {}

interface MemoryFile {
  dir: string;
  entries: MemoryEntry[];
}

const memoryDir = () => path.join(userDataDir(), "memory");

/** مفتاح المشروع: المجلد الأصلي (مو مجلد النسخة)، وبدون فرق حالة الأحرف في ويندوز */
export function memoryScope(originalDir: string | null): string {
  if (!originalDir) return QUICK_CHATS_SCOPE;
  const dir = path.resolve(originalDir);
  const norm = process.platform === "win32" ? dir.toLowerCase() : dir;
  return createHash("sha256").update(norm).digest("hex").slice(0, 24);
}

const CHAT_SCOPE = "chat-";
/** ملف الذاكرة العامة ما له مجلد مشروع */
export const generalMemory = () => ({ scope: GENERAL_MEMORY, dir: null });
/** محادثة خارج أي مشروع: ذاكرتها لها لحالها */
export const chatMemoryScope = (sessionId: string) => `${CHAT_SCOPE}${sessionId}`;

const fileFor = (scope: string) => path.join(memoryDir(), `${scope}.json`);

const isEntry = (x: unknown): x is MemoryEntry => {
  const e = x as MemoryEntry;
  return !!e && typeof e.id === "string" && typeof e.text === "string" && typeof e.at === "number" && (MEMORY_KINDS as readonly string[]).includes(e.kind);
};

/** المحادثة انحذفت: ذاكرتها معها */
export const removeChatMemory = (sessionId: string) => rmSync(fileFor(chatMemoryScope(sessionId)), { force: true });

export function readMemory(scope: string): MemoryEntry[] {
  try {
    const raw = JSON.parse(readFileSync(fileFor(scope), "utf8")) as MemoryFile;
    return Array.isArray(raw.entries) ? raw.entries.filter(isEntry) : [];
  } catch (err) {
    // كانت كل المحادثات السريعة تشترك في ملف واحد: كل محادثة تاخذ منه اللي انكتب فيها
    if (scope.startsWith(CHAT_SCOPE) && (err as NodeJS.ErrnoException).code === "ENOENT") return readMemory(QUICK_CHATS_SCOPE).filter((e) => e.sessionId === scope.slice(CHAT_SCOPE.length));
    return [];
  }
}

function writeMemory(scope: string, dir: string, entries: MemoryEntry[]) {
  mkdirSync(memoryDir(), { recursive: true });
  const file = fileFor(scope);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ dir, entries } satisfies MemoryFile, null, 1));
  renameSync(tmp, file);
}

const cleanText = (text: unknown): string => {
  const t = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (!t) throw new MemoryError("النص فاضي.");
  return t.length > MEMORY_ENTRY_CHARS ? `${t.slice(0, MEMORY_ENTRY_CHARS)}…` : t;
};

const checkKind = (kind: unknown): MemoryKind => {
  if (!(MEMORY_KINDS as readonly string[]).includes(String(kind))) throw new MemoryError("نوع مدخل الذاكرة غير معروف.");
  return kind as MemoryKind;
};

/** نحتفظ بالأحدث: آخر MAX_SUMMARIES ملخص وآخر MAX_NOTES ملاحظة */
function prune(entries: MemoryEntry[]): MemoryEntry[] {
  // نفس الوقت: المضاف آخر (الأخير في المصفوفة) هو الأحدث
  const byAge = entries.map((e, i) => ({ e, i })).sort((a, b) => b.e.at - a.e.at || b.i - a.i).map((x) => x.e);
  let summaries = 0;
  let notes = 0;
  const keep = new Set(
    byAge.filter((e) => (e.kind === "summary" ? ++summaries <= MAX_SUMMARIES : ++notes <= MAX_NOTES)).map((e) => e.id),
  );
  return entries.filter((e) => keep.has(e.id));
}

export function addMemory(scope: string, dir: string, kind: unknown, text: unknown, sessionId?: string): MemoryEntry[] {
  const k = checkKind(kind);
  if (k === "summary") throw new MemoryError("الملخصات يكتبها SeeWork بنفسه.");
  const entry: MemoryEntry = { id: randomUUID(), kind: k, text: cleanText(text), at: Date.now(), ...(sessionId ? { sessionId } : {}) };
  const entries = prune([...readMemory(scope), entry]);
  writeMemory(scope, dir, entries);
  return entries;
}

export function updateMemory(scope: string, dir: string, id: unknown, patch: { text?: unknown; kind?: unknown }): MemoryEntry[] {
  const entries = readMemory(scope);
  const e = entries.find((x) => x.id === id);
  if (!e) throw new MemoryError("المدخل غير موجود (يمكن انحذف من نافذة ثانية).");
  if (patch.text !== undefined) e.text = cleanText(patch.text);
  if (patch.kind !== undefined && e.kind !== "summary") {
    const k = checkKind(patch.kind);
    if (k === "summary") throw new MemoryError("الملخصات يكتبها SeeWork بنفسه.");
    e.kind = k;
  }
  e.edited = true;
  writeMemory(scope, dir, entries);
  return entries;
}

export function deleteMemory(scope: string, dir: string, id: unknown): MemoryEntry[] {
  const entries = readMemory(scope);
  const next = entries.filter((x) => x.id !== id);
  if (next.length !== entries.length) writeMemory(scope, dir, next);
  return next;
}

/** ملخص الجلسة: مدخل واحد لكل جلسة يتحدّث بعد كل دور. لو المستخدم عدّله بيده ما نكتب فوقه */
export function saveSummary(scope: string, dir: string, sessionId: string, text: string, opts: { force?: boolean; agent?: MemoryEntry["agent"] } = {}): MemoryEntry[] | null {
  const entries = readMemory(scope);
  const old = entries.find((x) => x.kind === "summary" && x.sessionId === sessionId);
  if (old?.edited && !opts.force) return null;
  if (old && old.text === text && !!old.agent === !!opts.agent && !old.edited) return null;
  const agent = opts.agent ? { agent: opts.agent } : {};
  const next = old
    ? entries.map((x) => (x === old ? { id: x.id, kind: x.kind, text, at: Date.now(), sessionId, ...agent } : x))
    : prune([...entries, { id: randomUUID(), kind: "summary" as const, text, at: Date.now(), sessionId, ...agent }]);
  writeMemory(scope, dir, next);
  return next;
}

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/**
 * ملخص نهاية الجلسة من سجلها (بدون نداء نموذج): الهدف (أول رسالة)، آخر طلب، الملفات اللي تغيّرت،
 * الأوامر (ومنها الاختبارات)، وآخر رد للوكيل. null لو الجلسة ما فيها رسالة من المستخدم.
 * النص بالإنجليزي لأنه موجّه للنموذج، مو للواجهة.
 */
export function summarizeHistory(events: readonly HistoryEvent[], opts: { title?: string; engine?: string; branch?: string } = {}): string | null {
  const users = events.filter((e): e is Extract<HistoryEvent, { type: "user-text" }> => e.type === "user-text");
  if (!users.length) return null;
  const approved = new Set(events.filter((e) => e.type === "approval-resolved" && e.approved).map((e) => (e as { id: string }).id));
  const files = new Set<string>();
  for (const e of events) {
    if (e.type === "edit-request" && approved.has(e.edit.id)) for (const f of [e.edit, ...(e.edit.more ?? [])]) files.add(f.movePath ?? f.filePath);
    if (e.type === "shell-changes") for (const f of e.files) files.add(f.path);
  }
  const shell = (SHELL_TOOLS as readonly string[]);
  const commands = events.filter((e) => e.type === "tool-use" && shell.includes(e.tool)).map((e) => clip((e as { summary: string }).summary, 160));
  const tests = commands.filter((c) => /\b(test|tests|vitest|jest|pytest|mocha|typecheck|tsc|cargo test|go test|lint)\b/i.test(c));
  const last = [...events].reverse().find((e) => e.type === "assistant-text") as { text: string } | undefined;
  const turns = events.filter((e) => e.type === "turn-done").length;
  const lines: string[] = [];
  const head = [opts.title ? `"${clip(opts.title, 80)}"` : null, opts.engine, opts.branch ? `branch ${opts.branch}` : null, `${turns} turn${turns === 1 ? "" : "s"}`].filter(Boolean);
  lines.push(`Session ${head.join(" · ")}`);
  lines.push(`Goal: ${clip(users[0]!.text, 300)}`);
  if (users.length > 1) lines.push(`Last request: ${clip(users[users.length - 1]!.text, 300)}`);
  if (files.size) {
    const list = [...files];
    lines.push(`Files changed (${list.length}): ${list.slice(0, 15).join(", ")}${list.length > 15 ? ", …" : ""}`);
  }
  if (tests.length) lines.push(`Checks run: ${[...new Set(tests)].slice(-5).join(" | ")}`);
  else if (commands.length) lines.push(`Commands run: ${[...new Set(commands)].slice(-5).join(" | ")}`);
  if (last) lines.push(`Where it ended (agent's last reply): ${clip(last.text, 700)}`);
  return lines.join("\n");
}

const KIND_HEADINGS: Record<MemoryKind, string> = {
  decision: "Decisions",
  convention: "Conventions",
  note: "Notes",
  summary: "Earlier sessions (newest first)",
};

/**
 * نص الذاكرة اللي ينضاف لتعليمات المحرّك. ملاحظات المستخدم أولاً ثم ملخصات الجلسات، الأحدث أولاً في كل قسم،
 * ونوقف عند الحد (MEMORY_PROMPT_CHARS). exclude = الجلسة نفسها (عندها سياقها).
 */
export function memoryPrompt(entries: readonly MemoryEntry[], opts: { exclude?: string; maxChars?: number; general?: boolean } = {}): string {
  const max = opts.maxChars ?? (opts.general ? GENERAL_PROMPT_CHARS : MEMORY_PROMPT_CHARS);
  const usable = entries.filter((e) => !(e.kind === "summary" && opts.exclude && e.sessionId === opts.exclude));
  if (!usable.length) return "";
  const intro = opts.general
    ? "# About the user\n" +
      "Saved by the user in SeeWork for all their chats: how they like to work, their preferences and their own decisions. " +
      "Follow it by default. The project's instructions and memory, and the user's messages in this session, take priority over it."
    : "# SeeWork project memory\n" +
    "Background saved by the user in SeeWork for this project: their decisions, conventions and notes, and short summaries of earlier sessions. " +
    "Use it as context. The user's messages in this session take priority over it, and the code may have changed since a summary was written.";
  let out = intro;
  let room = max - out.length;
  for (const kind of ["decision", "convention", "note", "summary"] as const) {
    const items = usable.filter((e) => e.kind === kind).reverse().sort((a, b) => b.at - a.at);
    if (!items.length) continue;
    const heading = `\n\n## ${KIND_HEADINGS[kind]}`;
    if (room < heading.length + 40) break;
    let section = heading;
    for (const e of items) {
      const date = new Date(e.at).toISOString().slice(0, 10);
      const item = kind === "summary" ? `\n\n### ${date}\n${e.text}` : `\n- ${e.text.replace(/\n/g, "\n  ")}`;
      const left = room - section.length;
      if (item.length <= left) section += item;
      // مدخل أطول من المكان كله ما يمنع اللي بعده
      else if (section === heading && left > 200) section += `${item.slice(0, Math.floor(left / 2))}…`;
    }
    if (section === heading) continue;
    out += section;
    room = max - out.length;
  }
  return out === intro ? "" : out;
}
