import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentPlanStep, CheckRun, ServerEvent } from "@seework/shared";
import { AgentPlanCard, CheckpointLine } from "../src/AgentPlan";
import { ChecksCard } from "../src/Checks";
import { MemoryProposalCard } from "../src/MemoryProposal";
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

describe("اقتراح الوكيل للذاكرة (memory_propose)", () => {
  it("البطاقة pending بزرّين، والقرار يرسل resolve-memory-proposal، والحدث يحسم حالتها", () => {
    stubLang("en");
    let st = ev(emptyState(), { type: "memory-proposal", sessionId: "s", id: "m1", kind: "convention", text: "Use pnpm", reason: "Lockfile" });
    const item = st.feeds.s![0] as Extract<FeedItem, { kind: "memory-proposal" }>;
    expect(item).toEqual({ kind: "memory-proposal", key: "mem-m1", id: "m1", memoryKind: "convention", text: "Use pnpm", reason: "Lockfile", state: "pending" });
    const html = renderToStaticMarkup(createElement(MemoryProposalCard, { item, sessionId: "s", send: () => true }));
    expect(html).toContain("The agent suggests a memory entry");
    expect(html).toContain("Convention");
    expect(html).toContain("Use pnpm");
    expect(html).toContain("Lockfile");
    expect(html).toContain("Save to memory");
    expect(html).toContain("Dismiss");
    st = ev(st, { type: "memory-proposal-resolved", sessionId: "s", id: "m1", accepted: true });
    const done = st.feeds.s![0] as Extract<FeedItem, { kind: "memory-proposal" }>;
    expect(done.state).toBe("accepted");
    const after = renderToStaticMarkup(createElement(MemoryProposalCard, { item: done, sessionId: "s", send: () => true }));
    expect(after).toContain("Saved");
    expect(after).not.toContain("Save to memory");
    st = ev(st, { type: "memory-proposal", sessionId: "s", id: "m2", kind: "note", text: "x" });
    st = ev(st, { type: "memory-proposal-resolved", sessionId: "s", id: "m2", accepted: false });
    expect((st.feeds.s![1] as Extract<FeedItem, { kind: "memory-proposal" }>).state).toBe("dismissed");
  });
});

describe("نقاط رجوع الوكيل", () => {
  it("سطر الحفظ والرجوع", () => {
    let st = ev(emptyState(), { type: "agent-checkpoint", sessionId: "s", id: "c1", tree: "a".repeat(40), action: "saved", label: "before rewrite" });
    st = ev(st, { type: "agent-checkpoint", sessionId: "s", id: "c1", tree: "a".repeat(40), action: "restored", files: 3 });
    const [saved, restored] = st.feeds.s as Extract<FeedItem, { kind: "checkpoint" }>[];
    expect(saved).toMatchObject({ kind: "checkpoint", id: "c1", action: "saved", label: "before rewrite" });
    stubLang("en");
    expect(renderToStaticMarkup(createElement(CheckpointLine, { item: saved! }))).toContain("The agent saved checkpoint c1 · <bdi>before rewrite</bdi>");
    expect(renderToStaticMarkup(createElement(CheckpointLine, { item: restored! }))).toContain("The agent restored 3 file(s) to checkpoint c1");
    stubLang("ar");
    expect(renderToStaticMarkup(createElement(CheckpointLine, { item: restored! }))).toContain("أعاد الوكيل 3 ملف إلى نقطة الاستعادة c1");
  });
});
