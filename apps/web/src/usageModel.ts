import type { PlanLimit } from "@seework/shared";
import { composerText as tx, isEnglish } from "./composerLocale";

/** مستوى لون شريط الحد: عادي تحت 70٪، signal من 70٪، danger من 90٪ */
export type LimitLevel = "normal" | "signal" | "danger";

export function limitLevel(utilization: number | null): LimitLevel {
  if (utilization === null || !Number.isFinite(utilization)) return "normal";
  if (utilization >= 90) return "danger";
  if (utilization >= 70) return "signal";
  return "normal";
}

const clamp = (n: number) => Math.min(100, Math.max(0, n));

/** المستخدم والمتبقي كنسب صحيحة (0–100)؛ null لو المحرّك ما أعطى نسبة */
export function limitPercents(utilization: number | null): { used: number; remaining: number } | null {
  if (utilization === null || !Number.isFinite(utilization)) return null;
  const used = Math.round(clamp(utilization));
  return { used, remaining: 100 - used };
}

/** «متبقي 58٪» أو «—» */
export function remainingLabel(utilization: number | null): string {
  const p = limitPercents(utilization);
  return p ? tx(`متبقي ${p.remaining}٪`, `${p.remaining}% left`) : "—";
}

/**
 * عدّاد التجدد: «يتجدد بعد 3 س 12 د»، وفوق يوم «يتجدد بعد 2 ي 4 س»، وتحت دقيقة «يتجدد خلال أقل من دقيقة».
 * وقت مضى = «تجدد (حدّث الصفحة)»؛ بدون وقت = "".
 */
export function resetCountdown(resetsAt: string | null, now: number): string {
  if (!resetsAt) return "";
  const t = Date.parse(resetsAt);
  if (Number.isNaN(t)) return "";
  const ms = t - now;
  if (ms <= 0) return tx("تجدد (حدّث الصفحة)", "Reset (refresh the page)");
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return tx("يتجدد خلال أقل من دقيقة", "Resets in under a minute");
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d > 0) return tx(`يتجدد بعد ${d} ي${h ? ` ${h} س` : ""}`, `Resets in ${d}d${h ? ` ${h}h` : ""}`);
  if (h > 0) return tx(`يتجدد بعد ${h} س${m ? ` ${m} د` : ""}`, `Resets in ${h}h${m ? ` ${m}m` : ""}`);
  return tx(`يتجدد بعد ${m} د`, `Resets in ${m}m`);
}

/** وقت التجدد الكامل بتوقيت الجهاز (للـ title) */
export function resetTitle(resetsAt: string | null): string | undefined {
  if (!resetsAt) return undefined;
  const d = new Date(resetsAt);
  return Number.isNaN(d.getTime()) ? undefined : `${tx("يتجدد", "Resets")} ${d.toLocaleString(isEnglish() ? "en" : "ar", { weekday: "long", hour: "numeric", minute: "2-digit" })}`;
}

/** الحد الأعلى استخداماً (لتلخيص المحرّك في سطر) */
export function worstLimit(limits: PlanLimit[]): PlanLimit | null {
  return limits.reduce<PlanLimit | null>((a, b) => ((b.utilization ?? -1) > (a?.utilization ?? -1) ? b : a), null);
}

/** «آخر تحديث 14:05» */
export function updatedLabel(at: number | undefined): string {
  if (!at) return "";
  return `${tx("آخر تحديث", "Updated")} ${new Date(at).toLocaleTimeString(isEnglish() ? "en" : "ar", { hour: "numeric", minute: "2-digit" })}`;
}
