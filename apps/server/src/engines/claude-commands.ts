import { KECODE_COMMANDS, type EngineCommand, type PlanLimit } from "@kecode/shared";

/** شكل أمر Claude كما يرجع من SDK (supportedCommands وcommands_changed) */
export interface RawCommand {
  name: string;
  description: string;
  argumentHint?: string;
  aliases?: string[];
}

/**
 * أوامر Claude Code اللي واجهتها تفاعلية في الطرفية (أو تعدّل إعدادات الجهاز): ما تنفع كنص من Kecode.
 * SDK يرجّعها ضمن supportedCommands() (تجربة فعلية: config وdoctor وmcp وغيرها موجودة في القائمة)، وما يميّز منها
 * شي قبل أول رسالة؛ بعد init يجي terminal_slash_commands ونضيفه لهذي القائمة.
 */
export const TERMINAL_ONLY: readonly string[] = ["config", "doctor", "mcp", "agents", "color", "effort", "heapdump", "auto-mode-setup", "list-agents", "statusline", "exit", "vim", "theme", "login", "logout", "terminal-setup", "ide"];

const OWNED = new Set(KECODE_COMMANDS.flatMap((c) => [c.name, ...(c.aliases ?? [])]));

/**
 * قائمة الواجهة من أوامر Claude: بدون الداخلية (__…) وأوامر الطرفية، وبدون اللي ينفّذه Kecode بنفسه
 * (clear وmodel وusage وsettings وhelp): نسختنا هي اللي تشتغل، فنخفي نسخة المحرّك حتى ما يلتبس الأمر.
 */
export function toEngineCommands(list: readonly RawCommand[], terminalOnly: Iterable<string> = []): EngineCommand[] {
  const hidden = new Set<string>([...TERMINAL_ONLY, ...terminalOnly]);
  const seen = new Set<string>();
  const out: EngineCommand[] = [];
  for (const c of list) {
    const name = c.name.replace(/^\//, "");
    if (!name || name.startsWith("__") || hidden.has(name) || OWNED.has(name) || seen.has(name)) continue;
    seen.add(name);
    const aliases = (c.aliases ?? []).filter((a) => !OWNED.has(a) && !hidden.has(a));
    const hint = c.argumentHint?.trim();
    out.push({ name, description: c.description ?? "", ...(hint ? { argumentHint: hint } : {}), ...(aliases.length ? { aliases } : {}) });
  }
  return out;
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
