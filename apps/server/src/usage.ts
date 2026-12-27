import type { ProjectUsage, UsageWindow } from "@seework/shared";
import type { TurnRecord } from "./store.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * أدوار كل جلسة من سجلها. وحدة ورا الثانية وبدون ما نوقف الخادم. السجل اللي ما انكتب فيه شي من قبل نافذة الأسبوع
 * (ومعها يوم احتياط) ما يأثر على الأرقام، فما ينقرأ.
 */
export async function readTurnLogs<S extends { turnLog(since?: number): Promise<TurnRecord[]> }>(sessions: Iterable<S>, now = Date.now()): Promise<{ s: S; turns: TurnRecord[] }[]> {
  const out: { s: S; turns: TurnRecord[] }[] = [];
  for (const s of sessions) out.push({ s, turns: await s.turnLog(now - 8 * DAY_MS) });
  return out;
}

/** توكنات جديدة: كل شي ما عدا قراءات الكاش (القراءات تعيد نفس السياق مع كل دور، فتضخّم الرقم لو انجمعت) */
const fresh = (u: TurnRecord["usage"]) => u.inputTokens + u.outputTokens + u.cacheCreationTokens;

/**
 * الاستهلاك «اليوم» (من منتصف الليل بتوقيت الجهاز) و«الأسبوع» (آخر 7 × 24 ساعة) من أدوار الجلسات المنتهية.
 * كل عنصر في sessions = أدوار جلسة وحدة بالترتيب؛ المجاميع تراكمية، فاستهلاك الدور = الفرق عن اللي قبله.
 * tokens = التوكنات الجديدة، وcacheReadTokens = قراءات الكاش، كل وحدة لحالها.
 * التكلفة غير معرّفة (undefined) لو ما فيه دور في النافذة يبلّغ عنها (Codex)، وما نحوّلها لصفر.
 */
export function aggregateTurns(sessions: TurnRecord[][], now: Date = new Date()): { today: UsageWindow; week: UsageWindow } {
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const weekStart = now.getTime() - 7 * DAY_MS;
  const win = (): UsageWindow => ({ tokens: 0, cacheReadTokens: 0, turns: 0 });
  const today = win();
  const week = win();
  const add = (w: UsageWindow, tokens: number, cacheRead: number, cost: number | undefined) => {
    w.turns++;
    w.tokens += tokens;
    w.cacheReadTokens += cacheRead;
    if (cost !== undefined) w.costUsd = (w.costUsd ?? 0) + cost;
  };
  for (const turns of sessions) {
    let prevFresh = 0;
    let prevRead = 0;
    for (const t of turns) {
      const f = fresh(t.usage);
      const r = t.usage.cacheReadTokens;
      const tokens = Math.max(0, f - prevFresh);
      const cacheRead = Math.max(0, r - prevRead);
      prevFresh = f;
      prevRead = r;
      if (t.ts >= weekStart) add(week, tokens, cacheRead, t.costUsd);
      if (t.ts >= startOfDay) add(today, tokens, cacheRead, t.costUsd);
    }
  }
  return { today, week };
}

/**
 * النشاط لكل مشروع (بالمجلد الأصلي): كل عنصر = جلسة وحدة بمجلدها وأدوارها.
 * الأحدث استهلاكاً هذا الأسبوع أولاً؛ المشاريع اللي ما لها أدوار في الأسبوع تنعرض بأصفار في الآخر.
 */
export function aggregateByProject(sessions: { dir: string; turns: TurnRecord[] }[], now: Date = new Date()): ProjectUsage[] {
  const byDir = new Map<string, { sessions: number; turns: TurnRecord[][] }>();
  for (const s of sessions) {
    const e = byDir.get(s.dir) ?? { sessions: 0, turns: [] };
    e.sessions++;
    e.turns.push(s.turns);
    byDir.set(s.dir, e);
  }
  return [...byDir.entries()]
    .map(([dir, e]) => ({ dir, sessions: e.sessions, ...aggregateTurns(e.turns, now) }))
    .sort((a, b) => b.week.tokens - a.week.tokens || b.week.turns - a.week.turns || a.dir.localeCompare(b.dir));
}
