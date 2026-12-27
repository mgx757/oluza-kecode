import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineStats, TaskKind } from "@seework/shared";
import { EngineResults, rateText } from "../src/seework/EngineResults";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const row = (engine: EngineStats["engine"], extra: Partial<EngineStats> = {}): EngineStats => ({ engine, ok: 0, failed: 0, blocked: 0, stopped: 0, checks: 0, checksPassed: 0, merged: 0, ...extra });
const html = (engines: EngineStats[] | null, days = 30, kinds: Partial<Record<TaskKind, EngineStats[]>> = {}) =>
  renderToStaticMarkup(createElement(EngineResults, { stats: engines && { type: "engine-stats", days, engines, kinds }, connected: true, onLoad: () => {} }));

describe("نتائج المحرّكات", () => {
  it("النسبة من 5 وفوق، والعدد دايماً", () => {
    stubLang("en");
    expect([rateText(0, 0), rateText(3, 3), rateText(8, 10)]).toEqual(["—", "3 of 3", "80% (8 of 10)"]);
  });

  it("سطر لكل محرّك، والتكلفة غير المتوفرة ما تنكتب صفر، وغير المحسوب يتوضح", () => {
    stubLang("en");
    const page = html([
      row("claude-code", { ok: 9, failed: 1, checks: 6, checksPassed: 3, merged: 4, avgMs: 65_000, avgCostUsd: 0.25 }),
      row("codex", { ok: 2, stopped: 1, blocked: 2, avgMs: 5000 }),
    ]);
    expect(page).toContain("90% (9 of 10)");
    expect(page).toContain("50% (3 of 6)");
    expect(page).toContain("$0.25");
    expect(page).toContain("2 of 2");
    expect(page).not.toContain("$0.00");
    expect(page.match(/Not counted/g)).toHaveLength(1);
    expect(page).toContain("1 stopped, 2 hit a limit");
  });

  it("فاضي: يوضح متى تبدأ، وقبل وصول الرد ما يقول ما فيه", () => {
    stubLang("en");
    expect(html([])).toContain("No results in this period yet");
    expect(html(null)).not.toContain("No results");
    // رد مدة ثانية ما ينعرض على المدة المختارة
    expect(html([row("codex", { ok: 1 })], 7)).not.toContain("Codex");
  });

  it("أنواع المهام تطلع لو لها نتائج بس", () => {
    stubLang("en");
    expect(html([row("codex", { ok: 1 })])).not.toContain("All types");
    const page = html([row("codex", { ok: 1 })], 30, { fix: [row("codex", { ok: 1 })] });
    expect(page).toContain("All types");
    expect(page).toContain("Fixes");
    expect(page).not.toContain("Refactoring");
  });
});
