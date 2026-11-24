import path from "node:path";
import type { Engine, EngineUsage, EngineUsageDay, SessionInfo, UsageWindow } from "@seework/shared";
import type { TurnRecord } from "./store.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const total = (u: TurnRecord["usage"]) => u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheCreationTokens;

/**
 * الاستهلاك «اليوم» (من منتصف الليل بتوقيت الجهاز) و«الأسبوع» (آخر 7 × 24 ساعة) من أدوار الجلسات المنتهية.
 * كل عنصر في sessions = أدوار جلسة وحدة بالترتيب؛ المجاميع تراكمية، فاستهلاك الدور = الفرق عن اللي قبله.
 * التكلفة غير معرّفة (undefined) لو ما فيه دور في النافذة يبلّغ عنها (Codex)، وما نحوّلها لصفر.
 */
export function aggregateTurns(sessions: TurnRecord[][], now: Date = new Date()): { today: UsageWindow; week: UsageWindow } {
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const weekStart = now.getTime() - 7 * DAY_MS;
  const win = (): UsageWindow => ({ tokens: 0, turns: 0 });
  const today = win();
  const week = win();
  const add = (w: UsageWindow, tokens: number, cost: number | undefined) => {
    w.turns++;
    w.tokens += tokens;
    if (cost !== undefined) w.costUsd = (w.costUsd ?? 0) + cost;
  };
  for (const turns of sessions) {
    let prev = 0;
    for (const t of turns) {
      const now_ = total(t.usage);
      const tokens = Math.max(0, now_ - prev);
      prev = now_;
      if (t.ts >= weekStart) add(week, tokens, t.costUsd);
      if (t.ts >= startOfDay) add(today, tokens, t.costUsd);
    }
  }
  return { today, week };
}

/**
 * استخدام كل محرّك لآخر days يوم (اليوم آخر عنصر) من أدوار الجلسات: التوكنز = الفرق التراكمي لكل دور،
 * والتكلفة تُجمع بس لو فيه دور يبلّغ عنها. الجلسات = اللي لها دور في الفترة. المشاريع حسب اسم المجلد.
 */
export function engineUsage(list: { info: SessionInfo; turns: TurnRecord[] }[], days: number, now: Date = new Date()): Partial<Record<Engine, EngineUsage>> {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayStart = (back: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - back).getTime();
  const from = dayStart(days - 1);
  const out: Partial<Record<Engine, EngineUsage & { byProject: Map<string, number> }>> = {};
  for (const { info, turns } of list) {
    const e = info.engine;
    const u = (out[e] ??= {
      days: Array.from({ length: days }, (_, i): EngineUsageDay => ({ day: dayStart(days - 1 - i), input: 0, output: 0 })),
      totals: { input: 0, output: 0, sessions: 0 } as EngineUsage["totals"],
      projects: [],
      byProject: new Map(),
    });
    let prevIn = 0;
    let prevOut = 0;
    let used = false;
    const project = path.basename(info.workspace.originalDir) || info.workspace.originalDir;
    for (const t of turns) {
      const inp = t.usage.inputTokens + t.usage.cacheReadTokens + t.usage.cacheCreationTokens;
      const dIn = Math.max(0, inp - prevIn);
      const dOut = Math.max(0, t.usage.outputTokens - prevOut);
      prevIn = inp;
      prevOut = t.usage.outputTokens;
      if (t.ts < from) continue;
      const d = new Date(t.ts);
      const idx = days - 1 - Math.round((today.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / DAY_MS);
      const slot = u.days[idx];
      if (!slot) continue;
      used = true;
      slot.input += dIn;
      slot.output += dOut;
      u.totals.input += dIn;
      u.totals.output += dOut;
      if (t.costUsd !== undefined) {
        slot.costUsd = (slot.costUsd ?? 0) + t.costUsd;
        u.totals.costUsd = (u.totals.costUsd ?? 0) + t.costUsd;
      }
      u.byProject.set(project, (u.byProject.get(project) ?? 0) + (t.costUsd ?? 0) * 1e6 + (t.costUsd === undefined ? dIn + dOut : 0));
    }
    if (used) u.totals.sessions++;
  }
  const res: Partial<Record<Engine, EngineUsage>> = {};
  for (const [e, u] of Object.entries(out) as [Engine, EngineUsage & { byProject: Map<string, number> }][]) {
    const sum = [...u.byProject.values()].reduce((a, b) => a + b, 0);
    const projects = sum > 0 ? [...u.byProject].map(([name, v]) => ({ name, share: v / sum })).sort((a, b) => b.share - a.share).slice(0, 3) : [];
    res[e] = { days: u.days, totals: u.totals, projects };
  }
  return res;
}
