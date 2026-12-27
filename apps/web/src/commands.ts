import { engineCaps, ENGINES, SEEWORK_COMMANDS, terminalOnlyMessage, type Engine, type EngineCommand, type SeeWorkCommandName, type SkillSource } from "@seework/shared";
import { composerText as tx } from "./composerLocale";

export type { SeeWorkCommandName };
// نفس رسالة الخادم (يرفض هذي الأوامر بعد)
export { terminalOnlyMessage };

export const COMMAND_GROUPS = ["seework", "engine", "skill"] as const;
export type CommandGroup = (typeof COMMAND_GROUPS)[number];

export interface MenuCommand extends EngineCommand {
  group: CommandGroup;
}

const SOURCE_NAMES = new Map<SkillSource, [string, string]>([
  ["project", ["المشروع", "Project"]], ["user", ["المستخدم", "User"]], ["plugin", ["إضافة", "Plugin"]], ["managed", ["المؤسسة", "Organization"]],
  ["system", ["مدمجة", "Built-in"]], ["mcp", ["MCP", "MCP"]], ["unknown", ["مصدر غير محدد", "Unknown source"]],
]);

export function skillLabels(skill: NonNullable<MenuCommand["skill"]>) {
  return {
    provider: ENGINES.find((e) => e.id === skill.provider)?.label ?? tx("المحرّك", "Engine"),
    source: tx(...(SOURCE_NAMES.get(skill.source) ?? ["مصدر غير محدد", "Unknown source"])),
  };
}

/** A slash name renders once. Keep provider ordering for otherwise equal skills. */
export function buildMenu(engine: readonly EngineCommand[]): MenuCommand[] {
  const own = SEEWORK_COMMANDS.map((c): MenuCommand => ({ group: "seework", name: c.name, description: tx(c.description, c.descriptionEn), ...(c.aliases ? { aliases: [...c.aliases] } : {}) }));
  const picked = new Map<string, MenuCommand>(own.map((c) => [c.name, c]));
  for (const command of engine) {
    const key = command.name.toLowerCase();
    if (seeworkCommand(key)) continue;
    const previous = picked.get(key);
    if (!previous || (previous.group === "skill" && !command.skill))
      picked.set(key, { ...command, group: command.skill ? "skill" : "engine" });
  }
  const commands = [...picked.values()];
  const claimed = new Set(picked.keys());
  return COMMAND_GROUPS.flatMap((group) => commands.filter((c) => c.group === group).map((c) => {
    const aliases = c.aliases?.filter((alias) => {
      const key = alias.toLowerCase();
      if (claimed.has(key)) return false;
      claimed.add(key);
      return true;
    });
    return { ...c, aliases };
  }));
}

const normalizeSearch = (text: string) => text.normalize("NFKC").toLowerCase()
  .replace(/[\u0640\u064b-\u065f\u0670]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي");

function rank(c: MenuCommand, exact: string, query: string): number {
  if (c.name.toLowerCase() === exact) return 0;
  if (c.aliases?.some((a) => a.toLowerCase() === exact)) return 1;
  const name = normalizeSearch(c.name);
  const aliases = c.aliases?.map(normalizeSearch) ?? [];
  if (name.startsWith(query)) return 2;
  if (aliases.some((a) => a.startsWith(query))) return 3;
  if (name.includes(query) || aliases.some((a) => a.includes(query))) return 4;
  const labels = c.skill && skillLabels(c.skill);
  const metadata = labels ? `${labels.provider} ${labels.source} ${c.skill?.source}` : "";
  const haystack = normalizeSearch(`${name} ${aliases.join(" ")} ${c.description} ${metadata}`);
  if (query.split(/\s+/).every((word) => haystack.includes(word))) return 5;
  return -1;
}

/** Keep sections together while focusing the strongest match across all sections. */
export function searchMenu(items: readonly MenuCommand[], query: string): { items: MenuCommand[]; best: number } {
  const exact = query.trim().toLowerCase();
  const normalized = normalizeSearch(exact);
  if (!normalized) return { items: [...items], best: 0 };
  const matches = items.map((c) => ({ c, rank: rank(c, exact, normalized) }))
    .filter((m) => m.rank >= 0).sort((a, b) => a.rank - b.rank);
  const grouped = COMMAND_GROUPS.flatMap((group) => matches.filter(({ c }) => c.group === group).map(({ c }) => c));
  return { items: grouped, best: matches.length ? grouped.indexOf(matches[0].c) : 0 };
}

/** النص بعد الـ / لو المربع يبدأ بـ / وما فيه مسافة ولا / ثانية بعد (القائمة تنفتح وتتفلتر؛ المسار مثل /usr/bin ما يفتحها)؛ غير كذا null */
export function menuQuery(text: string): string | null {
  const m = text.match(/^\/([^\s/]*)$/);
  return m ? m[1] : null;
}

/** /اسم [معطيات] في بداية الرسالة؛ المسارات مثل /usr/bin ما تُحسب أوامر */
export function parseSlash(text: string): { name: string; args: string } | null {
  const m = text.trim().match(/^\/([A-Za-z0-9_:.-]+)(?:\s+([\s\S]*))?$/);
  return m ? { name: m[1], args: m[2]?.trim() ?? "" } : null;
}

/** اسم أمر SeeWork (أو مرادفه) كما في التعريف، وإلا undefined */
export function seeworkCommand(name: string): SeeWorkCommandName | undefined {
  const n = name.toLowerCase();
  return SEEWORK_COMMANDS.find((c) => c.name === n || c.aliases?.includes(n))?.name;
}

export type SlashRoute =
  | { kind: "text" }
  | { kind: "seework"; name: SeeWorkCommandName; args: string }
  /** قائمة المحرّك ما انجابت بعد: لازم نجيبها قبل ما نقرر */
  | { kind: "need-list" }
  | { kind: "engine" }
  /** مو في قائمة المحرّك: ما ينرسل */
  | { kind: "blocked"; name: string };

/** وين يروح النص: SeeWork ينفّذه، أو للمحرّك، أو يُمنع، أو نص عادي. engine = undefined لو القائمة ما انجابت */
/** المحرّك عنده /compact */
export const canCompact = (engine: Engine, commands?: readonly EngineCommand[]) =>
  !!engineCaps(engine).compact || !!commands?.some((c) => c.name === "compact");

export function routeSlash(text: string, engine: readonly EngineCommand[] | undefined): SlashRoute {
  const cmd = parseSlash(text);
  if (!cmd) return { kind: "text" };
  const own = seeworkCommand(cmd.name);
  if (own) return { kind: "seework", name: own, args: cmd.args };
  if (!engine) return { kind: "need-list" };
  const n = cmd.name.toLowerCase();
  return engine.some((c) => c.name.toLowerCase() === n || c.aliases?.some((a) => a.toLowerCase() === n)) ? { kind: "engine" } : { kind: "blocked", name: cmd.name };
}

export type MenuNavigation = "next" | "prev" | "first" | "last" | "page-next" | "page-prev";
export type MenuKeyAction = MenuNavigation | "choose" | "close";

/**
 * وش يسوي المفتاح والقائمة مفتوحة: الأسهم تتنقل، Enter أو Tab يختار، Esc يقفل. null = المفتاح يكمل لمربع الكتابة
 * (Shift+Enter سطر جديد، وEnter أثناء كتابة IME ما يختار، والقائمة الفاضية ما تلتقط غير Esc)
 */
export function menuKeyAction(e: { key: string; shiftKey?: boolean; composing?: boolean; modified?: boolean }, count: number): MenuKeyAction | null {
  if (e.composing || e.modified) return null;
  if (e.key === "Escape") return "close";
  if (!count || e.shiftKey) return null;
  if (e.key === "ArrowDown") return "next";
  if (e.key === "ArrowUp") return "prev";
  if (e.key === "Home") return "first";
  if (e.key === "End") return "last";
  if (e.key === "PageDown") return "page-next";
  if (e.key === "PageUp") return "page-prev";
  if (e.key === "Tab" || e.key === "Enter") return "choose";
  return null;
}

/** العنصر الحالي بعد خطوة (يلفّ من الآخر للأول والعكس) */
export function stepActive(active: number, count: number, action: MenuNavigation) {
  if (!count) return 0;
  switch (action) {
    case "first": return 0;
    case "last": return count - 1;
    case "next": return (active + 1) % count;
    case "prev": return (active - 1 + count) % count;
    case "page-next": return Math.min(count - 1, active + 5);
    case "page-prev": return Math.max(0, active - 5);
  }
}

/** الأمر ياخذ معطيات (فيه argument-hint): الاختيار يكتبه في المربع بدل ما يرسله مباشرة */
export const takesArgs = (c: MenuCommand) => c.group !== "seework" && !!c.argumentHint;
