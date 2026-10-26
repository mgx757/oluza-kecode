import type { UsageWindow } from "@kecode/shared";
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
