import { describe, expect, it } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { saveDocs } from "../src/brain.js";
import { Session } from "../src/session.js";
import { FakeAdapter } from "./fake-adapter.js";

function setup(reportsCost = true) {
  const events: ServerEvent[] = [];
  const adapter = new FakeAdapter(reportsCost);
  const session = new Session(process.cwd(), (e) => events.push(e), "claude-code", adapter);
  const ofType = <T extends ServerEvent["type"]>(t: T) => events.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const requestBash = (signal = new AbortController().signal) => adapter.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "ls" }, signal });
  return { events, adapter, session, ofType, requestBash };
}

describe("الموافقات", () => {
  it("طلب ثم موافقة: يوصل للمحرّك approved", async () => {
    const { adapter, session, ofType, requestBash } = setup();
    const p = requestBash();
    await Promise.resolve();
    const req = ofType("tool-request")[0];
    expect(req.request.tool).toBe("Bash");
    expect(session.info().status).toBe("awaiting-approval");

    session.approve(req.request.id);
    expect(await p).toMatchObject({ approved: true, input: { command: "ls" } });
    expect(ofType("approval-resolved")[0]).toMatchObject({ id: req.request.id, approved: true });
    expect(session.info().status).toBe("running");
    expect(adapter.closed).toBe(false);
  });

  it("طلب ثم رفض: السبب يوصل للمحرّك", async () => {
    const { session, ofType, requestBash } = setup();
    const p = requestBash();
    await Promise.resolve();
    session.reject(ofType("tool-request")[0].request.id, "لا، استخدم مسار ثاني");
    expect(await p).toEqual({ approved: false, reason: "لا، استخدم مسار ثاني" });
    expect(ofType("approval-resolved")[0]).toMatchObject({ approved: false });
    expect(ofType("approval-resolved")[0].cancelled).toBeUndefined();
  });

  it("محرّك يطيح بموافقات معلّقة: الحالة error وتبقى، والموافقات تنلغي", async () => {
    const { adapter, session, ofType, requestBash } = setup();
    const p = requestBash();
    await Promise.resolve();
    adapter.host.onError("انقطع الاتصال");
    adapter.host.onEnded();

    expect(await p).toMatchObject({ approved: false });
    expect(ofType("approval-resolved")[0]).toMatchObject({ approved: false, cancelled: true });
    expect(session.info().status).toBe("error");
    expect(ofType("error")[0].message).toBe("انقطع الاتصال");
  });

  it("محرّك يلغي الطلب بنفسه: approval-resolved بحالة cancelled", async () => {
    const { session, ofType, requestBash } = setup();
    const ac = new AbortController();
    const p = requestBash(ac.signal);
    await Promise.resolve();
    ac.abort();
    expect(await p).toMatchObject({ approved: false });
    expect(ofType("approval-resolved")[0]).toMatchObject({ approved: false, cancelled: true });
    expect(session.info().status).toBe("running");
  });
});

describe("التكلفة", () => {
  it("محرّك بدون تكلفة: costUsd يبقى غير معرّف", () => {
    const { adapter, session, ofType } = setup(false);
    adapter.host.onTurnDone({ usage: { inputTokens: 10, outputTokens: 5 }, isError: false });
    const done = ofType("turn-done")[0];
    expect(done.usage.inputTokens).toBe(10);
    expect(done.usage.costUsd).toBeUndefined();
    expect(done.turnCostUsd).toBeUndefined();
    expect(session.info().usage.costUsd).toBeUndefined();
  });

  it("محرّك يبلّغ عن التكلفة: تكلفة الدور = الفرق عن التراكمي", () => {
    const { adapter, ofType } = setup(true);
    adapter.host.onTurnDone({ usage: { costUsd: 0.5 }, isError: false });
    adapter.host.onTurnDone({ usage: { costUsd: 0.8 }, isError: false });
    expect(ofType("turn-done")[1].turnCostUsd).toBeCloseTo(0.3);
  });
});

describe("عقل المشروع في الجلسة", () => {
  it("الجلسة الجديدة تمرّر للمحرّك العامة ثم وثائق المشروع، وبدون وثائق ما تمرّر شي", () => {
    const dir = process.cwd();
    expect(setup().adapter.options.brain).toBeUndefined();
    saveDocs("project", [{ id: "p", title: "PDoc", content: "project text", updatedAt: 0 }], dir);
    saveDocs("global", [{ id: "g", title: "GDoc", content: "global text", updatedAt: 0 }]);
    const brain = setup().adapter.options.brain!;
    expect(brain.indexOf("[Global rule] GDoc")).toBeLessThan(brain.indexOf("[Project doc] PDoc"));
  });
});
