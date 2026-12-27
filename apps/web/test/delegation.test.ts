import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientCommand, ServerEvent } from "@seework/shared";
import { Feed } from "../src/Chat";
import { buildBlocks, isPendingDecision } from "../src/chatModel";
import { DelegationBlock, DelegationRequestCard } from "../src/Delegation";
import { PlanCard } from "../src/PlanCard";
import { planRunners, runPlanCommand, savedRunner, saveRunner } from "../src/planRunner";
import { emptyState, reducer, type FeedItem, type State } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const run = (events: ServerEvent[], from: State = emptyState()) => events.reduce((s, event) => reducer(s, { type: "event", event }), from);
const S = "s";
const start: ServerEvent = { type: "delegation-start", sessionId: S, id: "d1", engine: "grok", mode: "execute", source: "ui", task: "Carry out the plan", by: "claude-code" };
const subEvents: ServerEvent[] = [
  { type: "assistant-text", sessionId: S, text: "Grok is on it", sub: "d1" },
  { type: "tool-use", sessionId: S, tool: "Bash", summary: "ls", sub: "d1" },
  { type: "tool-request", sessionId: S, request: { id: "r1", tool: "Bash", input: { command: "npm test" } }, sub: "d1", subEngine: "grok" },
];
const result: ServerEvent = { type: "delegation-result", sessionId: S, id: "d1", engine: "grok", mode: "execute", ok: true, text: "Done: 2 files", files: ["a.ts", "b.ts"], commands: ["npm test"], durationMs: 61_000 };

describe("التفويض في الواجهة", () => {
  it("المحادثة: بداية التفويض كتلة، وأحداث الوكيل الفرعي داخلها وما تدخل في رد الجلسة، والنتيجة تنحط على الكتلة", () => {
    const state = run([{ type: "user-text", sessionId: S, text: "go" }, { type: "assistant-text", sessionId: S, text: "parent reply" }, start, ...subEvents]);
    const feed = state.feeds[S]!;
    expect(feed.filter((it) => it.sub === "d1").map((it) => it.kind)).toEqual(["assistant", "tool", "request"]);
    const blocks = buildBlocks(feed);
    const dlg = blocks.find((b) => b.kind === "delegation");
    expect(dlg?.kind === "delegation" && dlg.items.map((it) => it.kind)).toEqual(["assistant", "tool", "request"]);
    expect(blocks.map((b) => b.kind)).toEqual(["item", "item", "delegation"]);
    // الطلب المعلّق للوكيل الفرعي ينحسب في التنقّل بين الطلبات
    expect(feed.some(isPendingDecision)).toBe(true);

    const done = run([result, { type: "approval-resolved", sessionId: S, id: "r1", approved: true, sub: "d1" }], state);
    const item = done.feeds[S]!.find((it) => it.kind === "delegation")!;
    expect(item.kind === "delegation" && item.result).toMatchObject({ ok: true, files: ["a.ts", "b.ts"], durationMs: 61_000 });
    expect(done.feeds[S]!.filter((it) => it.kind === "delegation")).toHaveLength(1);
  });

  it("نتيجة بدون بداية (سجل قديم) تنعرض كتلة لحالها", () => {
    const state = run([result]);
    expect(state.feeds[S]).toEqual([expect.objectContaining({ kind: "delegation", id: "d1", result: expect.objectContaining({ text: "Done: 2 files" }) })]);
  });

  it("بطاقة طلب التفويض: قرار ينتظر، وتنحسم بـapproval-resolved", () => {
    const state = run([{ type: "delegation-request", sessionId: S, id: "q1", from: "claude-code", engine: "codex", mode: "review", task: "Review the diff" }]);
    const card = state.feeds[S]![0]!;
    expect(card).toMatchObject({ kind: "delegation-request", state: "pending" });
    expect(isPendingDecision(card)).toBe(true);
    const submitted = reducer(state, { type: "approval-submitted", sessionId: S, id: "q1" });
    expect(submitted.feeds[S]![0]).toMatchObject({ submitted: true });
    const resolved = run([{ type: "approval-resolved", sessionId: S, id: "q1", approved: false }], submitted);
    expect(resolved.feeds[S]![0]).toMatchObject({ state: "rejected" });

    stubLang("en");
    const html = renderToStaticMarkup(createElement(DelegationRequestCard, { item: card as Extract<FeedItem, { kind: "delegation-request" }>, sessionId: S, send: () => true }));
    for (const t of ["Review with Codex (read-only)", "Claude wants to hand this task to Codex", "Review the diff", "Approve", "Reject"]) expect(html).toContain(t);
  });

  it("الكتلة: شغّالة مفتوحة فيها إيقاف وبطاقات «Grok · فرعي»، وبعد النتيجة ملخصها، وبدون نتيجة ولا تشغيل «انقطع»", () => {
    stubLang("en");
    const state = run([start, ...subEvents]);
    const blocks = buildBlocks(state.feeds[S]!);
    const b = blocks[0]!;
    if (b.kind !== "delegation") throw new Error("no block");
    const send = vi.fn((_: ClientCommand) => true);
    const html = renderToStaticMarkup(createElement(Feed, { feed: state.feeds[S]!, sessionId: S, cwd: "/p", engine: "claude-code", worktree: false, running: true, delegation: { id: "d1", engine: "grok", mode: "execute", source: "ui", startedAt: 1 }, send }));
    for (const t of ["Grok Build is working…", "Stop the sub-agent", "Grok is on it", "npm test", "Grok Build</bdi> · sub-agent", "Grok Build (sub-agent) is working…", "by you"]) expect(html).toContain(t);

    const finished = run([result], state);
    const fb = buildBlocks(finished.feeds[S]!)[0]!;
    if (fb.kind !== "delegation") throw new Error("no block");
    const doneHtml = renderToStaticMarkup(createElement(DelegationBlock, { item: fb.item, items: fb.items, sessionId: S, send, renderBlock: () => null }));
    for (const t of ["Grok Build finished the task", "Done: 2 files", "2 files changed", "1 command", "added to your next message to Claude"]) expect(doneHtml).toContain(t);
    expect(doneHtml).not.toContain("Stop the sub-agent");

    const lost = renderToStaticMarkup(createElement(DelegationBlock, { item: b.item, items: [], sessionId: S, send, renderBlock: () => null }));
    expect(lost).toContain("Interrupted");
    const interrupted = run([{ ...result, ok: false, text: "", files: [], commands: [], interrupted: true } as ServerEvent], run([start]));
    const ib = buildBlocks(interrupted.feeds[S]!)[0]!;
    if (ib.kind !== "delegation") throw new Error("no block");
    expect(renderToStaticMarkup(createElement(DelegationBlock, { item: ib.item, items: [], sessionId: S, send, renderBlock: () => null }))).toContain("interrupted (server restarted)");
    stubLang("ar");
    expect(renderToStaticMarkup(createElement(DelegationBlock, { item: { ...b.item, source: "tool" }, items: [], running: { id: "d1", engine: "grok", mode: "execute", source: "tool", startedAt: 1 }, sessionId: S, send, renderBlock: () => null }))).toContain("طلبها Claude");
  });

  it("بطاقة الخطة: «نفّذها بـ…» تعرض المحرّكات وترسل delegate بمعرّف الخطة", () => {
    stubLang("en");
    const plan = { id: "p1", text: "1. do it" };
    const none = renderToStaticMarkup(createElement(PlanCard, { plan, sessionId: S, disabled: false, send: () => {} }));
    expect(none).not.toContain("Run it with");
    const html = renderToStaticMarkup(createElement(PlanCard, { plan, sessionId: S, disabled: false, send: () => {}, delegateEngines: ["grok", "codex"] }));
    expect(html).toContain("Run it with…");
  });

  it("تنفيذ الخطة بنموذج ثاني: نفس المحرّك أو غيره، والاختيار ينحفظ لكل محرّك تخطيط", () => {
    stubLang("en");
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    const m = (value: string, label: string) => ({ value, label, description: "" });
    const modelsOf = (e: string) => (e === "claude-code" ? [m("default", "Default"), m("haiku", "Haiku")] : e === "codex" ? [m("default", "Default"), m("mini", "Mini")] : [m("default", "Default")]);
    expect(planRunners("claude-code", ["codex"], modelsOf)).toEqual(["claude-code", "codex"]);
    // محرّك بنموذج واحد ما ينعرض كمنفّذ لنفسه
    expect(planRunners("opencode", ["codex"], modelsOf)).toEqual(["codex"]);
    const target = { sessionId: S, planId: "p1" };
    expect(runPlanCommand("claude-code", { engine: "claude-code", model: "haiku" }, target, "en")).toEqual({ type: "execute-plan", ...target, model: "haiku" });
    expect(runPlanCommand("claude-code", { engine: "codex", model: "mini" }, target, "en")).toEqual({ type: "delegate", ...target, engine: "codex", mode: "execute", lang: "en", model: "mini" });
    expect(runPlanCommand("claude-code", { engine: "codex", model: "default" }, target, "en")).not.toHaveProperty("model");

    saveRunner("claude-code", { engine: "codex", model: "mini" });
    expect(savedRunner("claude-code", ["claude-code", "codex"])).toEqual({ engine: "codex", model: "mini" });
    expect(savedRunner("codex", ["claude-code"])).toBeNull();
    // المحرّك المحفوظ ما عاد جاهز
    expect(savedRunner("claude-code", ["claude-code"])).toBeNull();
    const card = () => renderToStaticMarkup(createElement(PlanCard, { plan: { id: "p1", text: "1. do it" }, sessionId: S, disabled: false, send: () => {}, engine: "claude-code", delegateEngines: ["codex"], modelsOf }));
    expect(card()).toMatch(/Run with <bdi>Codex · Mini/);
    store.set("seework.plan-runner.claude-code", "{broken");
    expect(card()).toContain("Run it with…");
  });
});
