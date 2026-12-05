import { describe, expect, it } from "vitest";
import { codexPlan, codexWindowLabel } from "../src/engines/codex.js";
import { aggregateByProject } from "../src/usage.js";
import type { RateLimitSnapshot } from "../src/engines/codex-protocol/v2/RateLimitSnapshot.js";

const snap = (over: Partial<RateLimitSnapshot> = {}): RateLimitSnapshot => ({
  limitId: "codex",
  limitName: null,
  normalModelSlug: null,
  primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_800_000_000 },
  secondary: { usedPercent: 7, windowDurationMins: 10080, resetsAt: 1_800_400_000 },
  credits: null,
  individualLimit: null,
  spendControlReached: null,
  planType: "plus" as RateLimitSnapshot["planType"],
  rateLimitReachedType: null,
  ...over,
});

describe("حدود Codex", () => {
  it("النوافذ بأسمائها وطولها، ووقت التجدد من ثواني يونكس", () => {
    expect(codexPlan([snap()])).toEqual({
      subscription: "plus",
      limits: [
        { label: "كل 5 ساعات", utilization: 42, resetsAt: new Date(1_800_000_000_000).toISOString(), windowMins: 300 },
        { label: "كل 7 أيام", utilization: 7, resetsAt: new Date(1_800_400_000_000).toISOString(), windowMins: 10080 },
      ],
    });
  });

  it("ما نخترع نافذة: الغائبة ما تنعرض", () => {
    expect(codexPlan([snap({ secondary: null })]).limits).toHaveLength(1);
    expect(codexPlan([snap({ primary: null, secondary: null })]).limits).toEqual([]);
  });

  it("أكثر من حد: اسم الحد بجانب النافذة", () => {
    const limits = codexPlan([snap(), snap({ limitId: "gpt-x", limitName: "GPT-X", secondary: null })]).limits;
    expect(limits.map((l) => l.label)).toEqual(["كل 5 ساعات (codex)", "كل 7 أيام (codex)", "كل 5 ساعات (GPT-X)"]);
  });

  it("أسماء النوافذ", () => {
    expect([codexWindowLabel(300), codexWindowLabel(10080), codexWindowLabel(1440), codexWindowLabel(60), codexWindowLabel(45), codexWindowLabel(null)]).toEqual([
      "كل 5 ساعات",
      "كل 7 أيام",
      "كل 1 يوم",
      "كل 1 ساعة",
      "كل 45 دقيقة",
      "نافذة الاستخدام",
    ]);
  });
});

describe("النشاط لكل مشروع", () => {
  it("يجمع جلسات المجلد الواحد، والأكثر استهلاكاً أولاً", () => {
    const now = new Date(2026, 11, 3, 18, 0);
    const u = (n: number) => ({ inputTokens: n, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 });
    const t = (hoursAgo: number, total: number, cost?: number) => ({ ts: now.getTime() - hoursAgo * 3600_000, usage: u(total), ...(cost !== undefined ? { costUsd: cost } : {}) });
    const out = aggregateByProject(
      [
        { dir: "D:\a", turns: [t(1, 100, 0.5)] },
        { dir: "D:\a", turns: [t(30, 50, 0.25), t(2, 80, 0.1)] },
        { dir: "D:\b", turns: [t(3, 1000)] },
        { dir: "", turns: [] },
      ],
      now,
    );
    expect(out.map((p) => p.dir)).toEqual(["D:\b", "D:\a", ""]);
    const a = out[1];
    expect(a.sessions).toBe(2);
    expect(a.week).toEqual({ tokens: 180, cacheReadTokens: 0, turns: 3, costUsd: 0.85 });
    expect(a.today).toEqual({ tokens: 130, cacheReadTokens: 0, turns: 2, costUsd: 0.6 });
    expect(out[0].week.costUsd).toBeUndefined();
  });
});
