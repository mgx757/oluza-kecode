import type { PlanLimit } from "@seework/shared";
import type { PlanUsage } from "../planProbe.js";

/** ناتج `agy usage --json`: مجموعات نماذج، وكل مجموعة لها نوافذ فيها الباقي ووقت الرجوع */
export function parseAgyUsage(stdout: string): PlanUsage | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return null;
  }
  const groups = (raw as { command?: { data?: { groups?: unknown } } })?.command?.data?.groups;
  if (!Array.isArray(groups)) return null;
  const limits: PlanLimit[] = [];
  for (const g of groups as { name?: unknown; buckets?: unknown }[]) {
    if (!Array.isArray(g?.buckets)) continue;
    for (const b of g.buckets as { name?: unknown; window?: unknown; remaining_fraction?: unknown; reset_time?: unknown }[]) {
      const left = b?.remaining_fraction;
      if (typeof left !== "number" || !Number.isFinite(left)) continue;
      const group = typeof g.name === "string" ? g.name.slice(0, 60) : "Antigravity";
      const weekly = b.window === "weekly";
      const name = weekly ? "كل 7 أيام" : typeof b.name === "string" ? b.name.slice(0, 60) : "";
      limits.push({
        label: name ? `${group} (${name})` : group,
        utilization: Math.min(100, Math.max(0, Math.round((1 - left) * 100))),
        resetsAt: typeof b.reset_time === "string" && !Number.isNaN(Date.parse(b.reset_time)) ? b.reset_time : null,
        ...(weekly ? { windowMins: 10080 } : {}),
      });
    }
  }
  return limits.length ? { subscription: null, limits } : null;
}
