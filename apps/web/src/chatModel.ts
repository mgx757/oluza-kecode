import { isReadRequest } from "@seework/shared";
import type { FeedItem } from "./useServer";

export type ToolItem = Extract<FeedItem, { kind: "tool" }>;
type TurnItem = Extract<FeedItem, { kind: "turn" }>;
export type RequestItem = Extract<FeedItem, { kind: "request" }>;

/** عنصر عرض في المحادثة: عنصر عادي، أو خطوات أدوات متتالية مجمّعة، أو طلبات قراءة متتالية في بطاقة وحدة، أو نهاية دور مع نص الرد (للنسخ) */
export type Block =
  | { kind: "item"; item: FeedItem }
  | { kind: "tools"; key: string; items: ToolItem[] }
  /** key = مفتاح أول طلب (يصير id البطاقة) */
  | { kind: "reads"; key: string; items: RequestItem[] }
  | { kind: "turn"; item: TurnItem; reply: string };

const isReadItem = (it: FeedItem): it is RequestItem => it.kind === "request" && isReadRequest(it.request.tool, it.request.input);

/** مفاتيح الطلبات اللي تنعرض مجمّعة: أول طلب في كل مجموعة قراءة (2 أو أكثر) → كل مفاتيحها */
export function readGroups(feed: FeedItem[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  let run: RequestItem[] = [];
  const flush = () => {
    if (run.length > 1) groups.set(run[0].key, run.map((r) => r.key));
    run = [];
  };
  for (const it of feed) {
    if (isReadItem(it)) run.push(it);
    // خطوات الأدوات تتخلل الطلبات المتوازية؛ أي شي ثاني يقطع المجموعة
    else if (it.kind !== "tool") flush();
  }
  flush();
  return groups;
}

/** يجمّع خطوات الأدوات المتتالية في كتلة وحدة، وطلبات القراءة المتتالية (بنفس الدور) في بطاقة وحدة، ويربط كل نهاية دور بنص ردود المساعد فيه */
export function buildBlocks(feed: FeedItem[]): Block[] {
  const out: Block[] = [];
  let reply: string[] = [];
  const groups = readGroups(feed);
  const grouped = new Map<string, string>();
  for (const [first, keys] of groups) for (const k of keys) grouped.set(k, first);
  for (const item of feed) {
    if (item.kind === "request" && grouped.has(item.key)) {
      const first = grouped.get(item.key)!;
      const last = out.find((b): b is Extract<Block, { kind: "reads" }> => b.kind === "reads" && b.key === first);
      if (last) last.items.push(item);
      else out.push({ kind: "reads", key: first, items: [item] });
      continue;
    }
    if (item.kind === "tool") {
      const last = out[out.length - 1];
      if (last?.kind === "tools") last.items.push(item);
      else out.push({ kind: "tools", key: item.key, items: [item] });
      continue;
    }
    if (item.kind === "user") reply = [];
    else if (item.kind === "assistant") reply.push(item.text);
    if (item.kind === "turn") {
      out.push({ kind: "turn", item, reply: reply.join("\n\n") });
      reply = [];
    } else out.push({ kind: "item", item });
  }
  return out;
}

/** صيغة العدد بالعربي: مفرد، مثنى، جمع (3-10)، وتمييز مفرد (11+) */
export function plural(n: number, one: string, two: string, few: string, many: string): string {
  if (n === 1) return `${one}`;
  if (n === 2) return `${two}`;
  return `${n} ${n <= 10 ? few : many}`;
}

const READ_TOOLS = new Set(["Read", "NotebookRead"]);
const SEARCH_TOOLS = new Set(["Grep", "Glob", "LS", "WebSearch", "ToolSearch"]);

export const isReadTool = (t: string) => READ_TOOLS.has(t);
export const isSearchTool = (t: string) => SEARCH_TOOLS.has(t);

/** ملخص سطر واحد لخطوات الأدوات، مثل «قرأ ملفين وبحث في المشروع» */
export function summarizeTools(items: { tool: string }[]): string {
  const reads = items.filter((i) => isReadTool(i.tool)).length;
  const searches = items.filter((i) => isSearchTool(i.tool)).length;
  const others = items.length - reads - searches;
  const parts: string[] = [];
  if (reads) parts.push(`قرأ ${plural(reads, "ملفاً", "ملفين", "ملفات", "ملفاً")}`);
  if (searches) parts.push("بحث في المشروع");
  if (others) parts.push(`نفّذ ${plural(others, "خطوة", "خطوتين", "خطوات", "خطوة")}`);
  return parts.reduce((acc, p, i) => (i === 0 ? p : `${acc} و${p}`), "");
}

export type EditItem = Extract<FeedItem, { kind: "edit" }>;
export type CommandItem = Extract<FeedItem, { kind: "command" }>;
export type ShellItem = Extract<FeedItem, { kind: "shell" }>;
/** خطوة داخل صف النشاط المطوي */
export type ActivityEntry = ToolItem | CommandItem | ShellItem | EditItem | RequestItem;

/** كتلة عرض: كتل buildBlocks، أو نشاط أدوات متتالي مطوي في صف واحد */
export type ViewBlock = Block | { kind: "activity"; key: string; entries: ActivityEntry[] };

/** خطوات تنطوي: الأدوات ونتائج الأوامر، والتعديلات والطلبات اللي انحسمت. البطاقات المعلّقة والأسئلة ما تنطوي أبداً */
function foldable(b: Block): ActivityEntry[] | null {
  if (b.kind === "tools") return b.items;
  if (b.kind === "reads") return b.items.every((i) => i.state !== "pending") ? b.items : null;
  if (b.kind !== "item") return null;
  const it = b.item;
  if (it.kind === "command" || it.kind === "shell") return [it];
  if ((it.kind === "edit" || it.kind === "request") && it.state !== "pending") return [it];
  return null;
}

/** يدمج خطوات النشاط المتتالية في صف واحد قابل للفتح */
export function foldActivity(blocks: Block[]): ViewBlock[] {
  const out: ViewBlock[] = [];
  for (const b of blocks) {
    const entries = foldable(b);
    if (!entries) {
      out.push(b);
      continue;
    }
    const last = out[out.length - 1];
    if (last?.kind === "activity") last.entries.push(...entries);
    else out.push({ kind: "activity", key: `act-${entries[0].key}`, entries: [...entries] });
  }
  return out;
}

/** طلب أمر shell (له نص أمر) */
const isCommandRequest = (r: RequestItem) => typeof r.request.input.command === "string";

/** عدّاد صف النشاط: أدوات، ملفات عُدّلت (بالموافقة)، وأوامر (الطلب ونتيجته يُحسبان مرة) */
export function activityCounts(entries: ActivityEntry[]): { tools: number; files: number; commands: number } {
  const files = new Set<string>();
  const commands = new Set<string>();
  let tools = 0;
  for (const e of entries) {
    if (e.kind === "tool") tools++;
    else if (e.kind === "edit") {
      if (e.state === "approved") [e.edit, ...(e.edit.more ?? [])].forEach((f) => files.add(f.filePath));
    } else if (e.kind === "request") {
      if (isCommandRequest(e)) commands.add(e.key);
      else tools++;
    } else if (e.kind === "command") commands.add(e.key.replace(/^cmd-/, ""));
  }
  return { tools, files: files.size, commands: commands.size };
}

/** «استخدم 3 أدوات · عدّل ملفين · شغّل أمراً» */
export function summarizeActivity(entries: ActivityEntry[]): string {
  const c = activityCounts(entries);
  const parts: string[] = [];
  if (c.tools) parts.push(`استخدم ${plural(c.tools, "أداة", "أداتين", "أدوات", "أداة")}`);
  if (c.files) parts.push(`عدّل ${plural(c.files, "ملفاً", "ملفين", "ملفات", "ملفاً")}`);
  if (c.commands) parts.push(`شغّل ${plural(c.commands, "أمراً", "أمرين", "أوامر", "أمراً")}`);
  return parts.join(" · ") || `${plural(entries.length, "خطوة", "خطوتين", "خطوات", "خطوة")}`;
}
