import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ARM_DELAY_MS, ArmDelay, createArmGate, guardDecision } from "../src/armDelay";
import { Feed } from "../src/Chat";
import { PendingApprovalBar } from "../src/PendingApprovalBar";
import { PlanCard } from "../src/PlanCard";
import type { FeedItem } from "../src/useServer";

const req = (key: string, command = "npm test"): FeedItem => ({ kind: "request", key, request: { id: key, tool: "Bash", input: { command } }, state: "pending" });
const feedHtml = (feed: FeedItem[], delay?: number) => {
  const el = createElement(Feed, { feed, sessionId: "s", cwd: process.cwd(), engine: "claude-code", worktree: false, running: false, send: () => true });
  return renderToStaticMarkup(delay === undefined ? el : createElement(ArmDelay.Provider, { value: delay }, el));
};

afterEach(() => void vi.useRealTimers());

describe("تعطيل أزرار القرار أول 500ms", () => {
  it("المدة 500ms", () => expect(ARM_DELAY_MS).toBe(500));

  it("createArmGate: معطّل لين تخلص المدة، ونفس المفتاح ما يعيد العدّ", () => {
    vi.useFakeTimers();
    const gate = createArmGate(500);
    const armed = vi.fn();
    gate.show("a", armed);
    expect(gate.armed("a")).toBe(false);
    vi.advanceTimersByTime(499);
    expect(gate.armed("a")).toBe(false);
    gate.show("a", armed); // إعادة رسم بنفس البطاقة: ما يمدّد المدة
    vi.advanceTimersByTime(1);
    expect(gate.armed("a")).toBe(true);
    expect(armed).toHaveBeenCalledTimes(1);
  });

  it("createArmGate: طلب جديد (مفتاح ثاني) يعيد العدّ من الصفر، وhide يرجّع للبداية", () => {
    vi.useFakeTimers();
    const gate = createArmGate(500);
    gate.show("a");
    vi.advanceTimersByTime(500);
    expect(gate.armed("a")).toBe(true);
    gate.show("a+b");
    expect(gate.armed("a+b")).toBe(false);
    expect(gate.armed("a")).toBe(false);
    vi.advanceTimersByTime(400);
    expect(gate.armed("a+b")).toBe(false);
    vi.advanceTimersByTime(100);
    expect(gate.armed("a+b")).toBe(true);
    gate.hide();
    expect(gate.armed("a+b")).toBe(false);
    gate.show("a+b");
    expect(gate.armed("a+b")).toBe(false);
  });

  it("guardDecision: الضغطة أو الاختصار قبل التسليح ما يسوي شي", () => {
    const decide = vi.fn();
    expect(guardDecision(false, decide)).toBe(false);
    expect(decide).not.toHaveBeenCalled();
    expect(guardDecision(true, decide)).toBe(true);
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it("البطاقة أول ما تطلع: الأزرار aria-disabled، وما فيه اختصارات Y/N", () => {
    const html = feedHtml([req("r1")]);
    expect(html).toMatch(/<article[^>]*data-arming=""/);
    expect(html).not.toContain("aria-keyshortcuts");
    expect(html).toMatch(/approval-action approve"[^>]*aria-disabled="true"[^>]*data-arming=""/);
    expect(html).toMatch(/approval-action reject"[^>]*aria-disabled="true"/);
    // مو disabled حقيقي: الزر ما يفقد التركيز، بس الضغطة تنرمى
    expect(html).not.toMatch(/approval-action approve"[^>]*disabled=""/);
  });

  it("بعد التسليح (المدة 0): الأزرار عادية والاختصارات معلنة", () => {
    const html = feedHtml([req("r1")], 0);
    expect(html).not.toContain("data-arming");
    expect(html).not.toContain('aria-disabled="true"');
    expect(html).toContain('aria-keyshortcuts="Y N"');
  });

  it("«موافقة على الكل» في شريط المعلّقات يتعطل كمان", () => {
    const html = renderToStaticMarkup(createElement(PendingApprovalBar, { feed: [req("a", "git status"), req("b", "git status")], cwd: process.cwd(), lock: null, onApprove() {} }));
    expect(html).toMatch(/approval-action approve"[^>]*aria-disabled="true"[^>]*data-arming=""/);
  });

  it("«تنفيذ الخطة» يتعطل أول ما تطلع البطاقة", () => {
    const html = renderToStaticMarkup(createElement(PlanCard, { plan: { id: "p1", text: "خطوة" } as never, sessionId: "s", disabled: false, send() {} }));
    expect(html).toMatch(/<button[^>]*aria-disabled="true"[^>]*data-arming=""[^>]*>تنفيذ الخطة/);
  });
});

describe("بطاقة السؤال تتسلّح مثل بطاقة الموافقة", () => {
  const question = (key: string): FeedItem => ({ kind: "question", key, state: "pending", questions: [{ question: "Delete the branch?", header: "", multiSelect: false, options: [{ label: "Yes", description: "" }, { label: "No", description: "" }] }] });
  it("أول ما تطلع: data-arming (الضغطة على خيار ما ترسل)، وبعد التسليح بدونه", () => {
    expect(feedHtml([question("q1")])).toMatch(/<article[^>]*data-arming=""/);
    expect(feedHtml([question("q1")], 0)).not.toContain("data-arming");
  });
});
