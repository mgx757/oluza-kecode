import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SwOnboarding } from "../src/seework/Onboarding";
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
