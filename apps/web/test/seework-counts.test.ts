import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { readyPick, SwOnboarding } from "../src/seework/Onboarding";
import { isActiveSession } from "../src/sidebarModel";

describe("SeeWork: الجلسة النشطة", () => {
  it("الشغّالة والمنتظرة نشطة، والجاهزة لا", () => {
    expect((["running", "awaiting-approval", "awaiting-answer", "idle"] as const).map((status) => isActiveSession({ status }))).toEqual([true, true, true, false]);
  });
});

describe("SeeWork: الوكيل الافتراضي في التهيئة", () => {
  it("شارة «الافتراضي» على وكيل واحد ولو أكثر من وكيل جاهز", () => {
    const statuses = (["claude-code", "codex"] as const).map((engine) => ({ engine, state: "ready" as const }));
    const html = renderToStaticMarkup(createElement(SwOnboarding, { engines: { statuses, checkedAt: 0 }, initialEngine: "codex", connected: true, onStart: () => {}, onSkip: () => {} }));
    expect(html.match(/>الافتراضي</g)).toHaveLength(1);
  });
});

describe("SeeWork: التهيئة بدون محرّك جاهز", () => {
  const html = (statuses: unknown[], extra = {}) =>
    renderToStaticMarkup(createElement(SwOnboarding, { engines: { statuses: statuses as never, checkedAt: 0 }, initialEngine: "claude-code", connected: true, onStart: () => {}, onSkip: () => {}, onSettings: () => {}, ...extra }));
  const startLocked = (h: string) => /<button[^>]*><span>بدء العمل/.exec(h)![0].includes('disabled=""');

  it("كل حالة لها زرها من نفس الشاشة، والبدء مقفل بسبب مكتوب", () => {
    const h = html([
      { engine: "claude-code", state: "not-installed", installCommand: "npm i -g x" },
      { engine: "codex", state: "needs-login", loginCommand: "codex login" },
    ]);
    expect(h).toContain('data-action="install"');
    expect(h).toContain('data-action="login"');
    expect(h).toContain("لا يوجد وكيل جاهز");
    expect(startLocked(h)).toBe(true);
  });

  it("المعتاد غير جاهز: ينختار أول جاهز تلقائياً والبدء مفتوح", () => {
    expect(readyPick(["claude-code"], ["codex", "opencode"])).toBe("codex");
    expect(readyPick(["opencode", "claude-code"], ["codex", "opencode"])).toBe("opencode");
    expect(readyPick(["claude-code"], [])).toBeNull();
    const h = html([{ engine: "claude-code", state: "not-installed", installCommand: "npm i -g x" }, { engine: "codex", state: "ready" }]);
    expect(h.match(/>الافتراضي</g)).toHaveLength(1);
    expect(h).not.toContain("لا يوجد وكيل جاهز");
    expect(startLocked(h)).toBe(false);
  });
});
