import { isReadRequest } from "@kecode/shared";
import type { FeedItem } from "./useServer";
import { composerText as tx } from "./composerLocale";

export type ToolItem = Extract<FeedItem, { kind: "tool" }>;
type TurnItem = Extract<FeedItem, { kind: "turn" }>;
export type DelegationItem = Extract<FeedItem, { kind: "delegation" }>;
export type RequestItem = Extract<FeedItem, { kind: "request" }>;

export function isPendingApproval(item: FeedItem): item is Extract<FeedItem, { kind: "edit" | "request" }> & { state: "pending"; submitted?: undefined } {
  return (item.kind === "edit" || item.kind === "request") && item.state === "pending" && !item.submitted;
}

/** عنصر عرض في المحادثة: عنصر عادي، أو خطوات أدوات متتالية مجمّعة، أو طلبات قراءة متتالية في بطاقة وحدة، أو نهاية دور مع نص الرد (للنسخ) */
export type Block =
  | { kind: "item"; item: FeedItem }
  | { kind: "tools"; key: string; items: ToolItem[] }
  /** key = مفتاح أول طلب (يصير id البطاقة) */
  | { kind: "reads"; key: string; items: RequestItem[] }
  | { kind: "turn"; item: TurnItem; reply: string }
  /** تفويض لوكيل فرعي: items = أحداثه (sub) بترتيبها، تنعرض داخل الكتلة */
  | { kind: "delegation"; item: DelegationItem; items: FeedItem[] };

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

/** Grouped reads share a card even when only a later row is still pending. */
export function pendingCardKeys(feed: FeedItem[], matches: (item: FeedItem) => boolean): string[] {
  const groupOf = new Map<string, string>();
  for (const [first, members] of readGroups(feed)) for (const key of members) groupOf.set(key, first);
  return [...new Set(feed.filter(matches).map((item) => groupOf.get(item.key) ?? item.key))];
}

/** طلب أو سؤال ينتظر قرار المستخدم */
export const isPendingDecision = (it: FeedItem) =>
  (it.kind === "question" && it.state === "pending") || (it.kind === "delegation-request" && it.state === "pending" && !it.submitted) || isPendingApproval(it);

/**
 * يجمّع خطوات الأدوات المتتالية في كتلة وحدة، وطلبات القراءة المتتالية (بنفس الدور) في بطاقة وحدة، ويربط كل نهاية دور بنص ردود المساعد فيه.
 * أحداث الوكيل الفرعي (sub) تروح لكتلة تفويضها وما تدخل في نص رد الجلسة؛ nested = نبني محتوى الكتلة نفسها
 */
export function buildBlocks(feed: FeedItem[], nested = false): Block[] {
  const out: Block[] = [];
  const delegations = new Map<string, Extract<Block, { kind: "delegation" }>>();
  let reply: string[] = [];
  const groups = readGroups(feed);
  const grouped = new Map<string, string>();
  for (const [first, keys] of groups) for (const k of keys) grouped.set(k, first);
  for (const item of feed) {
    if (!nested && item.kind === "delegation") {
      const b = { kind: "delegation" as const, item, items: [] as FeedItem[] };
      delegations.set(item.id, b);
      out.push(b);
      continue;
    }
    if (!nested && item.sub && delegations.has(item.sub)) {
      delegations.get(item.sub)!.items.push(item);
      continue;
    }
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
    // رسالة موجّهة أثناء الدور جزء من نفس الدور: رده يكمل ما ينقص
    if (item.kind === "user") { if (!item.steered) reply = []; }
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
  if (reads) parts.push(tx(`قرأ ${plural(reads, "ملفاً", "ملفين", "ملفات", "ملفاً")}`, `read ${reads === 1 ? "a file" : `${reads} files`}`));
  if (searches) parts.push(tx("بحث في المشروع", "searched the project"));
  if (others) parts.push(tx(`نفّذ ${plural(others, "خطوة", "خطوتين", "خطوات", "خطوة")}`, `ran ${others === 1 ? "a step" : `${others} steps`}`));
  const joined = parts.reduce((acc, p, i) => (i === 0 ? p : tx(`${acc} و${p}`, `${acc} and ${p}`)), "");
  return tx(joined, joined.charAt(0).toUpperCase() + joined.slice(1));
}

/** كم كتلة تنعرض من آخر المحادثة، وكم تزيد كل ضغطة «عرض الأقدم» (محادثة طويلة جداً تثقّل العرض) */
export const FEED_WINDOW = 150;
/** الجوال: نافذة أصغر (أجهزة أضعف وشاشة أصغر)؛ «عرض الأقدم» يزيد بنفس المقدار */
export const FEED_WINDOW_MOBILE = 60;

export const blockKey = (b: Block): string => (b.kind === "tools" || b.kind === "reads" ? b.key : b.item.key);
/** مفاتيح البطاقات اللي جوّا الكتلة (طلبات الوكيل الفرعي) */
export const blockInnerKeys = (b: Block): string[] => (b.kind === "delegation" ? b.items.map((it) => it.key) : []);

/**
 * أول كتلة تنعرض: آخر limit كتلة، وتنزل لأقدم كتلة لازم تبقى ظاهرة (بطاقة تنتظر قرار)
 * حتى ما يختفي طلب معلّق ويشتغل «التالي» وشريط الموافقات عليه
 */
export function feedWindowStart(blocks: Block[], limit: number, keep: (key: string) => boolean): number {
  const start = Math.max(0, blocks.length - limit);
  for (let i = 0; i < start; i++) if (keep(blockKey(blocks[i])) || blockInnerKeys(blocks[i]).some(keep)) return i;
  return start;
}
