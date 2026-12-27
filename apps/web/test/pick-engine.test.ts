import { afterEach, describe, expect, it, vi } from "vitest";
import type { Engine, EngineStats } from "@seework/shared";
import { autoPickText } from "../src/AutoEngine";
import { pickEngine } from "../src/pickEngine";

const row = (engine: Engine, extra: Partial<EngineStats>): EngineStats => ({ engine, ok: 0, failed: 0, blocked: 0, stopped: 0, checks: 0, checksPassed: 0, merged: 0, ...extra });
const both: Engine[] = ["claude-code", "codex"];
afterEach(() => vi.unstubAllGlobals());

describe("اختيار المحرّك من نتائجه", () => {
  const engines = [row("claude-code", { ok: 10, checks: 10, checksPassed: 5 }), row("codex", { ok: 10, checks: 10, checksPassed: 9 })];

  it("الأعلى في نجاح الفحوص من أول مرة", () => {
    expect(pickEngine({ engines }, null, both, "claude-code")).toEqual({ engine: "codex", why: "checks", n: 9, of: 10 });
  });

  it("نفس نوع المهمة يغلب المجموع، ولو نتائجه قليلة نرجع للمجموع", () => {
    const fix = [row("claude-code", { checks: 6, checksPassed: 6 }), row("codex", { checks: 6, checksPassed: 2 })];
    expect(pickEngine({ engines, kinds: { fix } }, "fix", both, "codex")).toEqual({ engine: "claude-code", why: "checks", kind: "fix", n: 6, of: 6 });
    expect(pickEngine({ engines, kinds: { fix: [fix[0]!] } }, "fix", both, "claude-code")).toMatchObject({ engine: "codex", why: "checks" });
    expect(pickEngine({ engines, kinds: { fix } }, "docs", both, "claude-code").kind).toBeUndefined();
  });

  it("بدون فحوص كافية يقارن الأدوار اللي خلصت", () => {
    const rows = [row("claude-code", { ok: 5, failed: 5, checks: 2, checksPassed: 2 }), row("codex", { ok: 9, failed: 1 })];
    expect(pickEngine({ engines: rows }, null, both, "claude-code")).toEqual({ engine: "codex", why: "done", n: 9, of: 10 });
  });

  it("متقاربة أو قليلة: المعتاد يبقى", () => {
    const close = [row("claude-code", { checks: 20, checksPassed: 17 }), row("codex", { checks: 20, checksPassed: 18 })];
    expect(pickEngine({ engines: close }, null, both, "claude-code")).toMatchObject({ engine: "claude-code", why: "close" });
    // المعتاد نفسه هو الأفضل: السبب نتيجته، مو «متقاربة»
    expect(pickEngine({ engines: close }, null, both, "codex")).toMatchObject({ engine: "codex", why: "checks" });
    const few = [row("claude-code", { ok: 4 }), row("codex", { ok: 30 })];
    for (const stats of [null, { engines: [] }, { engines: few }]) expect(pickEngine(stats, "fix", both, "claude-code")).toEqual({ engine: "claude-code", why: "few" });
  });

  it("محرّك مو جاهز ما ينختار", () => {
    expect(pickEngine({ engines }, null, ["claude-code"], "claude-code")).toEqual({ engine: "claude-code", why: "few" });
  });

  it("السبب بجملة وحدة بلغة الواجهة", () => {
    const text = (lang: "ar" | "en") => {
      vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
      return autoPickText({ engine: "codex", why: "checks", kind: "fix", n: 9, of: 10 });
    };
    expect(text("en")).toBe("Auto: Codex. Its checks passed first time in 9 of 10 for fixes.");
    expect(text("ar")).toContain("9 من 10 في «إصلاح»");
  });
});
