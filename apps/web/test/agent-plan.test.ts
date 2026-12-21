import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentPlanStep, CheckRun, ServerEvent } from "@kecode/shared";
import { AgentPlanCard } from "../src/AgentPlan";
import { ChecksCard } from "../src/Checks";
import { emptyState, reducer, type FeedItem, type State } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const ev = (state: State, event: ServerEvent) => reducer(state, { type: "event", event });
const plan = (steps: AgentPlanStep[], explanation?: string): ServerEvent => ({ type: "agent-plan", sessionId: "s", steps, ...(explanation ? { explanation } : {}) });
const kinds = (st: State) => (st.feeds.s ?? []).map((it) => it.kind);

describe("خطة الوكيل (update_plan)", () => {
  it("تحديثات نفس الدور تحل محل البطاقة مكانها، ودور جديد يبدأ بطاقة جديدة", () => {
    let st = ev(emptyState(), { type: "user-text", sessionId: "s", text: "fix it" } as ServerEvent);
    st = ev(st, plan([{ step: "Read", status: "in_progress" }, { step: "Fix", status: "pending" }]));
    st = ev(st, { type: "assistant-text", sessionId: "s", text: "Reading…" } as ServerEvent);
    const key = st.feeds.s!.find((it) => it.kind === "plan")!.key;
    st = ev(st, plan([{ step: "Read", status: "completed" }, { step: "Fix", status: "in_progress" }], "Found it"));
    expect(kinds(st)).toEqual(["user", "plan", "assistant"]);
    expect(st.feeds.s![1]).toEqual({ kind: "plan", key, steps: [{ step: "Read", status: "completed" }, { step: "Fix", status: "in_progress" }], explanation: "Found it" });
    st = ev(st, { type: "user-text", sessionId: "s", text: "and tests" } as ServerEvent);
    st = ev(st, plan([{ step: "Test", status: "pending" }]));
    expect(kinds(st)).toEqual(["user", "plan", "assistant", "user", "plan"]);
    expect((st.feeds.s![1] as Extract<FeedItem, { kind: "plan" }>).steps).toHaveLength(2);
  });

  it("البطاقة: كل خطوة بحالتها وعدّاد المنجز، والسبب لو فيه", () => {
    stubLang("en");
    const item: Extract<FeedItem, { kind: "plan" }> = { kind: "plan", key: "p", explanation: "Scope grew", steps: [
      { step: "Read the code", status: "completed" }, { step: "Fix the bug", status: "in_progress" }, { step: "Run tests", status: "pending" },
    ] };
    const html = renderToStaticMarkup(createElement(AgentPlanCard, { item, live: true }));
    expect(html).toContain("Agent plan");
    expect(html).toContain("1 of 3");
    expect(html).toContain("Scope grew");
    expect(html).toMatch(/agent-plan-step completed[^>]*>.*Read the code/);
    expect(html).toMatch(/agent-plan-step in_progress live" aria-current="step"/);
    expect(html).toMatch(/agent-plan-step pending[^>]*>.*Run tests/);
    stubLang("ar");
    expect(renderToStaticMarkup(createElement(AgentPlanCard, { item }))).toContain("1 من 3");
  });

  it("فحوص طلبها الوكيل: وسم في البطاقة وبدون زر «أرسل الفشل للوكيل» (عنده النتيجة)", () => {
    stubLang("en");
    const results: CheckRun[] = [{ command: "pnpm test", ok: false, code: 1, output: "FAIL" }];
    const st = ev(emptyState(), { type: "checks-result", sessionId: "s", id: "c", ok: false, results, agent: true, durationMs: 3 });
    const item = st.feeds.s![0] as Extract<FeedItem, { kind: "checks" }>;
    expect(item.agent).toBe(true);
    const html = renderToStaticMarkup(createElement(ChecksCard, { item, sessionId: "s", send: () => true }));
    expect(html).toContain("run by the agent");
    expect(html).not.toContain("Send failure to the agent");
  });
});
