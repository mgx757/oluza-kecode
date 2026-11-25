import { SEEWORK_COMMANDS, terminalOnlyMessage, type EngineCommand, type SeeWorkCommandName } from "@seework/shared";

export type { SeeWorkCommandName };
// نفس رسالة الخادم (يرفض هذي الأوامر بعد)
export { terminalOnlyMessage };

/** seework = ينفّذها SeeWork بنفسه، engine = تنرسل للوكيل كنص، skills = من مكتبة المهارات (تُدرج صيغة استدعائها في المربع) */
export type CommandGroup = "seework" | "engine" | "skills";

export interface MenuCommand {
  group: CommandGroup;
  /** من الأوامر الأساسية: تطلع أول القائمة تحت «الأساسية» (التنفيذ يبقى حسب group) */
  basic?: true;
  /** بدون / */
  name: string;
  description: string;
  argumentHint?: string;
  aliases?: string[];
  /** المهارات: نص الاستدعاء كما يُدرج (/name لـ Claude و$name لـ Codex) */
  invoke?: string;
}

/** مهارات المكتبة في القائمة (أولاً)، وأوامر المحرّك اللي بنفس الاسم ما تتكرر بعدها */
export function withSkills(menu: MenuCommand[], skills: readonly { name: string; description: string; invoke: string }[]): MenuCommand[] {
  if (!skills.length) return menu;
  const own = skills.map((s): MenuCommand => ({ group: "skills", name: s.invoke.replace(/^[/$]/, ""), description: s.description, invoke: s.invoke }));
  const names = new Set(own.map((s) => s.name.toLowerCase()));
  return [...own, ...menu.filter((c) => c.group !== "engine" || !names.has(c.name.toLowerCase()))];
}

/** الأوامر الأساسية بالترتيب (أوامر SeeWork أو المحرّك، أيهم موجود) */
export const BASIC_COMMANDS = ["clear", "model", "compact", "review", "init", "context", "usage", "diff", "status", "memory", "settings", "help"] as const;

/** الأساسية أولاً بترتيب BASIC_COMMANDS، ثم أوامر SeeWork، ثم المحرّك، ثم المهارات */
export function prioritize(items: readonly MenuCommand[]): MenuCommand[] {
  const order = new Map<string, number>(BASIC_COMMANDS.map((n, i) => [n, i]));
  const seen = new Set<string>();
  const basic: MenuCommand[] = [];
  for (const c of items) {
    const k = c.name.toLowerCase();
    if (c.group !== "skills" && order.has(k) && !seen.has(k)) {
      seen.add(k);
      basic.push({ ...c, basic: true });
    }
  }
  basic.sort((a, b) => order.get(a.name.toLowerCase())! - order.get(b.name.toLowerCase())!);
  const rank = { seework: 0, engine: 1, skills: 2 } as const;
  const rest = items.filter((c) => !(c.group !== "skills" && seen.has(c.name.toLowerCase()))).map((c, i) => ({ c, i })).sort((a, b) => rank[a.c.group] - rank[b.c.group] || a.i - b.i).map((x) => x.c);
  return [...basic, ...rest];
}

/** قائمة القائمة المنسدلة: أوامر SeeWork أولاً ثم أوامر المحرّك وسكلزه */
export function buildMenu(engine: readonly EngineCommand[]): MenuCommand[] {
  const own = SEEWORK_COMMANDS.map((c): MenuCommand => ({ group: "seework", name: c.name, description: c.description, ...(c.aliases ? { aliases: [...c.aliases] } : {}) }));
  return [...own, ...engine.map((c): MenuCommand => ({ group: "engine", name: c.name, description: c.description, ...(c.argumentHint ? { argumentHint: c.argumentHint } : {}), ...(c.aliases ? { aliases: c.aliases } : {}) }))];
}

/** ترتيب التطابق: بداية الاسم، ثم جزء من الاسم، ثم مرادف، ثم الوصف؛ -1 = ما يطابق */
function rank(c: MenuCommand, q: string): number {
  const name = c.name.toLowerCase();
  if (name.startsWith(q)) return 0;
  if (name.includes(q)) return 1;
  if (c.aliases?.some((a) => a.toLowerCase().startsWith(q))) return 2;
  if (c.description.toLowerCase().includes(q)) return 3;
  return -1;
}

/** تصفية بالنص بعد الـ / (الفاضي يرجّع الكل)؛ الترتيب الأصلي يبقى داخل نفس درجة التطابق */
export function filterMenu(items: readonly MenuCommand[], query: string): MenuCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items
    .map((c, i) => ({ c, i, r: rank(c, q) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.c);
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
export function routeSlash(text: string, engine: readonly EngineCommand[] | undefined): SlashRoute {
  const cmd = parseSlash(text);
  if (!cmd) return { kind: "text" };
  const own = seeworkCommand(cmd.name);
  if (own) return { kind: "seework", name: own, args: cmd.args };
  if (!engine) return { kind: "need-list" };
  const n = cmd.name.toLowerCase();
  return engine.some((c) => c.name.toLowerCase() === n || c.aliases?.some((a) => a.toLowerCase() === n)) ? { kind: "engine" } : { kind: "blocked", name: cmd.name };
}

export type MenuKeyAction = "next" | "prev" | "choose" | "close";

/**
 * وش يسوي المفتاح والقائمة مفتوحة: الأسهم تتنقل، Enter أو Tab يختار، Esc يقفل. null = المفتاح يكمل لمربع الكتابة
 * (Shift+Enter سطر جديد، وEnter أثناء كتابة IME ما يختار، والقائمة الفاضية ما تلتقط غير Esc)
 */
export function menuKeyAction(e: { key: string; shiftKey?: boolean; composing?: boolean }, count: number): MenuKeyAction | null {
  if (e.key === "Escape") return "close";
  if (!count) return null;
  if (e.key === "ArrowDown") return "next";
  if (e.key === "ArrowUp") return "prev";
  if (e.key === "Tab" && !e.composing) return "choose";
  if (e.key === "Enter" && !e.shiftKey && !e.composing) return "choose";
  return null;
}

/** العنصر الحالي بعد خطوة (يلفّ من الآخر للأول والعكس) */
export const stepActive = (active: number, count: number, dir: "next" | "prev") => (count ? (dir === "next" ? (active + 1) % count : (active - 1 + count) % count) : 0);

/** الأمر ياخذ معطيات (فيه argument-hint): الاختيار يكتبه في المربع بدل ما يرسله مباشرة */
export const takesArgs = (c: MenuCommand) => c.group === "engine" && !!c.argumentHint;
