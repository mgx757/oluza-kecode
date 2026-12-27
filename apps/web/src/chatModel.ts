import { SHELL_TOOLS, isReadOnlyCommand, isReadRequest, type EditFile } from "@seework/shared";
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
  | { kind: "delegation"; item: DelegationItem; items: FeedItem[] }
  /** كل أنشطة الدور المنتهية في سطر ملخص واحد ينفتح (foldActivity) */
  | { kind: "activity"; key: string; items: FeedItem[] };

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
    // الصور تنعرض تحت رد الدور (turnMedia)، حتى لو جات من وكيل فرعي
    if (item.kind === "media") continue;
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

const isShellTool = (t: string) => (SHELL_TOOLS as readonly string[]).includes(t);

/** أمر وافقت عليه وفشل. أوامر القراءة ما تنحسب: رمز 1 من بحث بدون نتائج مو فشل يحتاج انتباه */
export const isFailedCommand = (it: FeedItem): it is RequestItem =>
  it.kind === "request" && !!it.exit && (!!it.exit.failed || !!it.exit.code) && !(typeof it.request.input.command === "string" && isReadOnlyCommand(it.request.input.command));

/**
 * نشاط منتهي ينطوي في ملخص الدور. ما ينطوي: طلب ينتظر قرارك، وسؤال الوكيل، والخطأ، ورد الوكيل، ونتائج الفحوص والمراجعة
 * والتثبيت والتفويض، وتراجع فشل. الأمر الفاشل داخل الكتلة، بس سطره يبقى ظاهراً وهي مطوية (failedCommands في العرض)
 */
export function isFoldable(it: FeedItem): boolean {
  switch (it.kind) {
    case "tool":
    case "thinking":
      return true;
    case "edit":
    case "request":
    case "delegation-request":
      return it.state !== "pending";
    case "shell":
      // أمر قراءة من سجل قديم ما ينعرض أصلاً (shellModes)، فما ينحسب نشاطاً
      return it.note === "changed" ? it.undo?.ok !== false : !isReadOnlyCommand(it.command);
    default:
      return false;
  }
}

/** نفس النشاط يوصل مرتين: استخدام الأداة، ثم طلب الموافقة عليها */
function sameCall(tool: ToolItem, req: RequestItem): boolean {
  const { input } = req.request;
  const command = typeof input.command === "string" ? input.command : null;
  if (command !== null && isShellTool(tool.tool)) return !!tool.summary.trim() && command.includes(tool.summary.trim());
  if (tool.tool !== req.request.tool) return false;
  const target = input.file_path ?? input.pattern ?? input.path ?? input.url ?? input.description;
  return typeof target === "string" && target.slice(0, 160) === tool.summary;
}

/**
 * كلام الوكيل بين خطواته («فحصت الملف، الحين أعدّل…») في الأدوار اللي خلصت: مكانه مع الخطوات، ويبقى تحتها رده الأخير بس.
 * الرد الأخير = كلامه بعد آخر خطوة، ولو ما قال شي بعدها فآخر كلام له. دور بدون خطوات أو لسا شغّال ما يتغيّر
 */
export function interimReplies(feed: readonly FeedItem[]): Set<string> {
  const out = new Set<string>();
  /** كلام الدور قبل آخر خطوة، وبعدها */
  let before: string[] = [];
  let after: string[] = [];
  const close = () => {
    const last = after.length ? undefined : before.at(-1);
    for (const key of before) if (key !== last) out.add(key);
    before = [];
    after = [];
  };
  for (const it of feed) {
    if (it.kind === "turn" || (it.kind === "user" && !it.steered)) close();
    else if (it.sub) continue;
    else if (it.kind === "assistant") after.push(it.key);
    else if (isFoldable(it)) {
      before.push(...after);
      after = [];
    }
  }
  return out;
}

/**
 * يجمع أنشطة كل دور في كتلة وحدة، فالدور الطويل ياخذ سطراً واحداً مهما كثرت أدواته. ترتيب الدور: رسالتك، ثم وش سوى الوكيل، ثم رده؛
 * فلو كتب الوكيل جملة قبل أول أداة تطلع الأنشطة فوقها، وباقي الكتل (موافقة، سؤال، خطأ) تبقى مكانها. ولما يخلص الدور
 * يدخل كلامه بين الخطوات معها بترتيبه (interimReplies).
 * المفتاح من بداية الدور مو من أول نشاط: الكتلة المفتوحة تبقى مفتوحة والأنشطة تزيد
 */
export function foldActivity(blocks: Block[]): Block[] {
  const out: Block[] = [];
  const interim = interimReplies(blocks.flatMap((b) => (b.kind === "item" || b.kind === "turn" ? [b.item] : b.kind === "delegation" ? [] : b.items)));
  /** رد الدور اللي يبقى ظاهراً: هو اللي ينسخه زر «نسخ الرد» */
  let final: string[] = [];
  let turn = "start";
  let activity: Extract<Block, { kind: "activity" }> | null = null;
  /** مكان أول رد للوكيل في الدور */
  let reply = -1;
  /** طلبات الدور كلها (حتى المعلّق): سطر الأداة المكرر لها ينشال */
  let requests: RequestItem[] = [];
  const close = (next: string) => {
    if (activity) {
      for (const r of requests) {
        const i = activity.items.findIndex((it) => it.kind === "tool" && sameCall(it, r));
        if (i >= 0) activity.items.splice(i, 1);
      }
      const at = out.indexOf(activity);
      const [only] = activity.items;
      if (!only) out.splice(at, 1);
      // تفكير لحاله مطوي أصلاً: ما يحتاج ملخصاً فوقه
      else if (activity.items.length === 1 && only.kind === "thinking") out[at] = { kind: "item", item: only };
    }
    activity = null;
    requests = [];
    reply = -1;
    turn = next;
  };
  for (const b of blocks) {
    if (b.kind === "turn") {
      close(b.item.key);
      out.push(final.length ? { ...b, reply: final.join("\n\n") } : b);
      final = [];
      continue;
    }
    if (b.kind === "item" && b.item.kind === "user" && !b.item.steered) {
      close(b.item.key);
      final = [];
    }
    const items: FeedItem[] = b.kind === "item" ? [b.item] : b.kind === "tools" || b.kind === "reads" ? b.items : [];
    for (const it of items) if (it.kind === "request") requests.push(it);
    if (!items.length || !items.every((it) => isFoldable(it) || interim.has(it.key))) {
      if (b.kind === "item" && b.item.kind === "assistant") {
        if (reply < 0) reply = out.length;
        final.push(b.item.text);
      }
      out.push(b);
      continue;
    }
    if (!activity) out.splice(reply < 0 ? out.length : reply, 0, (activity = { kind: "activity", key: `activity-${turn}`, items: [] }));
    activity.items.push(...items);
  }
  close("");
  return out;
}

/** النشاط الشغّال الآن (آخر عنصر في المحادثة)، أو null لو النموذج يفكر أو يكتب */
export function currentActivity(feed: FeedItem[]): ToolItem | RequestItem | null {
  const last = feed[feed.length - 1];
  if (last?.kind === "tool") return last;
  return last?.kind === "request" && last.state === "approved" && !last.exit ? last : null;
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
export const summarizeTools = (items: { tool: string }[]): string => summaryText(countTools(items.map((i) => i.tool)));

interface ActivityCounts { reads: number; searches: number; commands: number; others: number; added?: number; edits?: number; deleted?: number; /** كل الأوامر في PowerShell */ powershell?: boolean; rejected?: number; cancelled?: number }

/** وش صار للملف في هذا التعديل */
export const editStatus = (f: EditFile): "added" | "modified" | "deleted" =>
  f.tool === "Delete" ? "deleted" : (f.truncated ? f.truncated.newFile : !f.before && f.raw === undefined) ? "added" : "modified";

const isPowerShell = (tool: string, command?: string) => tool === "PowerShell" || /^\s*"?(?:[^\s"]*[\\/])?(?:powershell|pwsh)(?:\.exe)?"?(?:\s|$)/i.test(command ?? "");

function countTools(tools: string[]): ActivityCounts {
  const reads = tools.filter(isReadTool).length;
  const searches = tools.filter(isSearchTool).length;
  const commands = tools.filter(isShellTool).length;
  return { reads, searches, commands, others: tools.length - reads - searches - commands };
}

/** ملخص أنشطة دور، مثل «قرأ 12 ملفاً، شغّل 5 أوامر، أضاف ملفاً، عدّل 3 ملفات»: اللي انقبل بس، والمرفوض والملغي لحاله */
export function summarizeActivity(items: FeedItem[]): string {
  const tools: string[] = [];
  /** آخر حالة لكل ملف: المضاف يبقى مضافاً لو تعدّل بعدها، والحذف يغلب */
  const files = new Map<string, "added" | "modified" | "deleted">();
  const touch = (path: string, status: "added" | "modified" | "deleted") => files.set(path, status === "modified" && files.get(path) === "added" ? "added" : status);
  const requested = new Set<string>();
  const shells: boolean[] = [];
  let rejected = 0;
  let cancelled = 0;
  for (const it of items) {
    if (it.kind === "tool") {
      tools.push(it.tool);
      if (isShellTool(it.tool)) shells.push(isPowerShell(it.tool, it.summary));
    } else if (it.kind === "edit" || it.kind === "request" || it.kind === "delegation-request") {
      requested.add(`shell-${it.key}`);
      if (it.state === "rejected") rejected++;
      else if (it.state !== "approved") cancelled++;
      else if (it.kind === "edit") for (const f of [it.edit, ...(it.edit.more ?? [])]) touch(f.movePath ?? f.filePath, editStatus(f));
      else if (it.kind === "delegation-request") tools.push("");
      else if (typeof it.request.input.command === "string") {
        tools.push(SHELL_TOOLS[0]);
        shells.push(isPowerShell(it.request.tool, it.request.input.command));
      } else tools.push(it.request.tool);
    }
  }
  // نتيجة أمر بدون طلبه (طلب الأمر برا هذا الدور)
  for (const it of items) {
    if (it.kind !== "shell") continue;
    if (!requested.has(it.key)) {
      tools.push(SHELL_TOOLS[0]);
      shells.push(isPowerShell("", it.command));
    }
    // ملفات غيّرها الأمر نفسه، إلا لو تراجعت عنها
    if (!it.undo?.ok) for (const f of it.files) touch(f.path, f.status);
  }
  const of = (status: string) => [...files.values()].filter((x) => x === status).length;
  return summaryText({ ...countTools(tools), added: of("added"), edits: of("modified"), deleted: of("deleted"), powershell: shells.length > 0 && shells.every(Boolean), rejected, cancelled }) || tx("التفكير", "Thinking");
}

function summaryText({ reads, searches, commands, others, added = 0, edits = 0, deleted = 0, powershell = false, rejected = 0, cancelled = 0 }: ActivityCounts): string {
  const parts: string[] = [];
  if (reads) parts.push(tx(`قرأ ${plural(reads, "ملفاً", "ملفين", "ملفات", "ملفاً")}`, `read ${reads === 1 ? "a file" : `${reads} files`}`));
  if (searches) parts.push(tx("بحث في المشروع", "searched the project"));
  if (commands) parts.push(tx(`شغّل ${plural(commands, "أمراً", "أمرين", "أوامر", "أمراً")}${powershell ? " في PowerShell" : ""}`, `ran ${commands === 1 ? `a ${powershell ? "PowerShell " : ""}command` : `${commands} ${powershell ? "PowerShell " : ""}commands`}`));
  if (added) parts.push(tx(`أضاف ${plural(added, "ملفاً", "ملفين", "ملفات", "ملفاً")}`, `added ${added === 1 ? "a file" : `${added} files`}`));
  if (edits) parts.push(tx(`عدّل ${plural(edits, "ملفاً", "ملفين", "ملفات", "ملفاً")}`, `edited ${edits === 1 ? "a file" : `${edits} files`}`));
  if (deleted) parts.push(tx(`حذف ${plural(deleted, "ملفاً", "ملفين", "ملفات", "ملفاً")}`, `deleted ${deleted === 1 ? "a file" : `${deleted} files`}`));
  if (others) parts.push(tx(`نفّذ ${plural(others, "خطوة", "خطوتين", "خطوات", "خطوة")}`, `ran ${others === 1 ? "a step" : `${others} steps`}`));
  if (rejected) parts.push(tx(`رفضت ${plural(rejected, "طلباً", "طلبين", "طلبات", "طلباً")}`, `you rejected ${rejected === 1 ? "a request" : `${rejected} requests`}`));
  if (cancelled) parts.push(tx(`أُلغي ${plural(cancelled, "طلب", "طلبان", "طلبات", "طلباً")}`, `${cancelled === 1 ? "a request was" : `${cancelled} requests were`} cancelled`));
  const joined = parts.length > 2
    ? tx(parts.join("، "), `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`)
    : parts.join(tx(" و", " and "));
  return tx(joined, joined.charAt(0).toUpperCase() + joined.slice(1));
}

/** كم كتلة تنعرض من آخر المحادثة، وكم تزيد كل ضغطة «عرض الأقدم» (محادثة طويلة جداً تثقّل العرض) */
export const FEED_WINDOW = 150;
/** الجوال: نافذة أصغر (أجهزة أضعف وشاشة أصغر)؛ «عرض الأقدم» يزيد بنفس المقدار */
export const FEED_WINDOW_MOBILE = 60;

export const blockKey = (b: Block): string => (b.kind === "tools" || b.kind === "reads" || b.kind === "activity" ? b.key : b.item.key);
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
