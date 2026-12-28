import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EnginePlan } from "@seework/shared";
import { planPeaks, UsageButton } from "../src/seework/UsageButton";

const plan = (engine: EnginePlan["engine"], ...used: (number | null)[]): EnginePlan => ({ engine, state: "ok", limits: used.map((utilization, i) => ({ label: `w${i}`, utilization, resetsAt: null })) });
const html = (plans?: EnginePlan[]) => renderToStaticMarkup(createElement(UsageButton, { plans, current: false, className: "", onClick: () => {} }));

describe("زر الاستهلاك في الشريط الجانبي", () => {
  it("الأقرب للحد أول، واللي ما بلّغ ما ينحسب", () => {
    expect(planPeaks([plan("codex", 10, 40), plan("cursor"), plan("claude-code", 95, 20), plan("grok", null)]).map((p) => [p.engine, p.worst])).toEqual([["claude-code", 95], ["codex", 40]]);
    expect(planPeaks(undefined)).toEqual([]);
  });

  it("الحلقة تحمر قرب الحد، ويقراها قارئ الشاشة، وبدون بيانات أيقونة عادية", () => {
    expect(html([plan("codex", 12)])).toContain('data-level="normal"');
    const near = html([plan("codex", 12), plan("claude-code", 93)]);
    expect(near).toContain('data-level="danger"');
    expect(near).toMatch(/aria-label="[^"]*Claude 93%[^"]*Codex 12%"/);
    expect(html()).not.toContain("usage-ring");
  });
});
