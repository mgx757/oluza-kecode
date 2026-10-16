import type { FeedItem } from "./useServer";

export type ToolItem = Extract<FeedItem, { kind: "tool" }>;
type TurnItem = Extract<FeedItem, { kind: "turn" }>;

/** عنصر عرض في المحادثة: عنصر عادي، أو خطوات أدوات متتالية مجمّعة، أو نهاية دور مع نص الرد (للنسخ) */
export type Block =
  | { kind: "item"; item: FeedItem }
  | { kind: "tools"; key: string; items: ToolItem[] }
  | { kind: "turn"; item: TurnItem; reply: string };

/** يجمّع خطوات الأدوات المتتالية في كتلة وحدة، ويربط كل نهاية دور بنص ردود المساعد فيه */
export function buildBlocks(feed: FeedItem[]): Block[] {
  const out: Block[] = [];
  let reply: string[] = [];
  for (const item of feed) {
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
