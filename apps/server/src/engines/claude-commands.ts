import { SEEWORK_COMMANDS, type EngineCommand, type PlanLimit, type SkillSource } from "@seework/shared";
import { commandName, commandText } from "./command-metadata.js";

/** شكل أمر Claude كما يرجع من SDK (supportedCommands وcommands_changed) */
export interface RawCommand {
  name: string;
  description: string;
  argumentHint?: string;
  aliases?: string[];
  builtin?: boolean;
}

/**
 * أوامر Claude Code اللي واجهتها تفاعلية في الطرفية (أو تعدّل إعدادات الجهاز): ما تنفع كنص من SeeWork.
 * SDK يرجّعها ضمن supportedCommands() (تجربة فعلية: config وdoctor وmcp وغيرها موجودة في القائمة)، وما يميّز منها
 * شي قبل أول رسالة؛ بعد init يجي terminal_slash_commands ونضيفه لهذي القائمة.
 */
export const TERMINAL_ONLY: readonly string[] = ["config", "doctor", "mcp", "agents", "color", "effort", "heapdump", "auto-mode-setup", "list-agents", "statusline", "exit", "vim", "theme", "login", "logout", "terminal-setup", "ide"];

const OWNED = new Set(SEEWORK_COMMANDS.flatMap((c) => [c.name, ...(c.aliases ?? [])]));

/**
 * قائمة الواجهة من أوامر Claude: بدون الداخلية (__…) وأوامر الطرفية، وبدون اللي ينفّذه SeeWork بنفسه
 * (clear وmodel وusage وsettings وhelp): نسختنا هي اللي تشتغل، فنخفي نسخة المحرّك حتى ما يلتبس الأمر.
 */
export function toEngineCommands(list: readonly RawCommand[], terminalOnly: Iterable<string> = [], sources: ReadonlyMap<string, SkillSource> = new Map()): EngineCommand[] {
  const hidden = new Set([...TERMINAL_ONLY, ...terminalOnly].map((name) => name.replace(/^\//, "").toLowerCase()));
  const picked = new Map<string, { name: string; c: RawCommand }>();
  for (const c of list) {
    const name = commandName(c?.name);
    if (!name) continue;
    const key = name.toLowerCase();
    if (hidden.has(key) || OWNED.has(key)) continue;
    const previous = picked.get(name);
    // Claude resolves a collision to its built-in command.
    if (!previous) picked.set(name, { name, c });
    else if (c.builtin === true && previous.c.builtin !== true) {
      const aliases = [...(Array.isArray(c.aliases) ? c.aliases : []), ...(Array.isArray(previous.c.aliases) ? previous.c.aliases : [])];
      picked.set(name, { name, c: { ...c, aliases } });
    }
  }
  const hasBuiltinMarker = list.some((c) => c?.builtin === true);
  return [...picked.values()].map(({ name, c }) => {
    const aliases = (Array.isArray(c.aliases) ? c.aliases : []).map(commandName).filter((alias): alias is string => {
      if (!alias) return false;
      const key = alias.toLowerCase();
      return !OWNED.has(key) && !hidden.has(key);
    });
    const argumentHint = commandText(c.argumentHint, 128);
    const source = sources.get(name);
    const isSkill = c.builtin === true ? source === "system" : source !== undefined || hasBuiltinMarker;
    return {
      name,
      description: commandText(c.description),
      ...(argumentHint ? { argumentHint } : {}),
      ...(aliases.length ? { aliases } : {}),
      ...(isSkill ? { skill: { provider: "claude-code" as const, source: source ?? "unknown" } } : {}),
    };
  });
}

export function claudeSkillSources(rows: readonly { name: string; source: string }[]): Map<string, SkillSource> {
  const kinds = new Map<string, SkillSource>([
    ["userSettings", "user"], ["projectSettings", "project"], ["localSettings", "project"],
    ["plugin", "plugin"], ["policySettings", "managed"], ["built-in", "system"], ["mcp", "mcp"],
  ]);
  const sources = new Map<string, SkillSource>();
  for (const row of rows) {
    const name = commandName(row?.name);
    if (!name) continue;
    const source = kinds.get(row.source) ?? "unknown";
    if (!sources.has(name)) sources.set(name, source);
    else if (sources.get(name) !== source) sources.set(name, "unknown");
  }
  return sources;
}

/** نافذة من rate_limits في رد SDK */
interface RawWindow {
  utilization: number | null;
  resets_at: string | null;
}

/** حدود الخطة من رد usage في SDK (النوافذ الموجودة فقط) */
export function planLimits(rl: Record<string, unknown> | null | undefined): PlanLimit[] {
  if (!rl) return [];
  const labels: [string, string, number][] = [
    ["five_hour", "كل 5 ساعات", 300],
    ["seven_day", "كل 7 أيام", 10080],
    ["seven_day_opus", "كل 7 أيام (Opus)", 10080],
    ["seven_day_sonnet", "كل 7 أيام (Sonnet)", 10080],
  ];
  const limits: PlanLimit[] = [];
  for (const [key, label, windowMins] of labels) {
    const w = rl[key] as RawWindow | null | undefined;
    if (w && typeof w === "object") limits.push({ label, utilization: typeof w.utilization === "number" ? w.utilization : null, resetsAt: w.resets_at ?? null, windowMins });
  }
  const scoped = rl.model_scoped as { display_name: string; utilization: number | null; resets_at: string | null }[] | undefined;
  if (Array.isArray(scoped)) for (const m of scoped) limits.push({ label: `كل 7 أيام (${m.display_name})`, utilization: typeof m.utilization === "number" ? m.utilization : null, resetsAt: m.resets_at ?? null, windowMins: 10080 });
  return limits;
}
