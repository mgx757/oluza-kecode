import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MAX_PLAN_CHARS, PLAN_READ_ONLY, type ApprovalMode, type ServerEvent } from "@seework/shared";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

function setup(approvalMode: ApprovalMode = "partial") {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "seework-plan-"));
  const store = new SessionStore(path.join(cwd, "store"));
  const adapter = new FakeAdapter();
  const events: ServerEvent[] = [];
  const session = new Session(cwd, (e) => events.push(e), "claude-code", adapter, { store, approvalMode, planMode: true });
  return { cwd, store, adapter, events, session };
}

describe("Plan Mode", () => {
  it.each(["partial", "full"] as const)("denies writes, commands, MCP and unknown tools before %s approvals", async (mode) => {
    const { adapter, events, session } = setup(mode);
    const signal = new AbortController().signal;
    for (const tool of ["Write", "Edit", "Bash", "PowerShell", "Shell", "Agent", "Skill", "ExitPlanMode", "mcp__docs__read", "future"]) {
      expect(await adapter.host.requestApproval({ kind: "tool", tool, input: { command: "pwd", file_path: "a" }, signal })).toEqual({ approved: false, reason: PLAN_READ_ONLY });
    }
    expect(await adapter.host.requestApproval({ kind: "edit", files: [], signal })).toMatchObject({ approved: false });
    expect(events).toEqual([]);
    expect(session.terminalBlock).toBe(PLAN_READ_ONLY);
    for (const operation of [() => session.installPackages(), () => session.merge("x"), () => session.undoShell("x"), () => session.send("/skill"), () => session.send(" !echo hi")]) {
      await expect(operation()).rejects.toThrow(PLAN_READ_ONLY);
    }
  });

  it("persists edits, rejects stale actions, executes once and restores the original approval policy", async () => {
    const { session, adapter, store, cwd } = setup();
    await session.send("plan this");
    await expect(session.setPlanMode(false)).rejects.toThrow();
    adapter.host.onTurnDone({ isError: false, plan: "first" });
    const original = session.info().pendingPlan!;
    expect(() => session.editPlan(original.id, " ".repeat(4))).toThrow();
    expect(() => session.editPlan(original.id, "x".repeat(MAX_PLAN_CHARS + 1))).toThrow();
    session.editPlan(original.id, "revised");
    const revised = session.info().pendingPlan!;
    await session.close();
    const engine = new FakeAdapter();
    const restored = new Session(cwd, () => {}, "claude-code", engine, { store, restore: store.listMeta()[0] });
    expect(engine.options.planMode).toBe(true);
    expect(restored.info().pendingPlan).toEqual(revised);
    await expect(restored.executePlan(original.id)).rejects.toThrow();
    await expect(restored.setPlanMode(false)).rejects.toThrow();
    const execute = restored.executePlan(revised.id);
    await expect(restored.executePlan(revised.id)).rejects.toThrow();
    await execute;
    expect(engine.sent).toEqual(["نفّذ الخطة التالية:\n\nrevised"]);
    expect(restored.info()).toMatchObject({ planMode: false, approvalMode: "partial" });
    expect(store.listMeta()[0].pendingPlan).toBeUndefined();
    const decision = engine.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "echo ok" }, signal: new AbortController().signal });
    expect(restored.info().status).toBe("awaiting-approval");
    await restored.close();
    expect(await decision).toMatchObject({ approved: false });
  });

  it("releases terminals before entry and blocks racing prompts and workspace operations", async () => {
    const { session, adapter } = setup();
    await session.setPlanMode(false);
    let released!: () => void;
    session.onRelease(() => new Promise<void>((resolve) => { released = resolve; }));
    const entering = session.setPlanMode(true);
    expect(session.terminalBlock).toBeTruthy();
    await expect(session.send("race")).rejects.toThrow();
    await expect(session.merge("race")).rejects.toThrow();
    released();
    await entering;
    expect(adapter.options.planMode).toBe(true);
    expect(adapter.sent).toEqual([]);
  });

  it("retains a proposal after failed execution and cancels without leaving planning", async () => {
    const { session, adapter } = setup("full");
    await session.send("plan");
    adapter.host.onTurnDone({ isError: true, plan: "unfinished" });
    expect(session.info().pendingPlan).toBeUndefined();
    await session.send("retry");
    adapter.host.onTurnDone({ isError: false, plan: "ready" });
    const plan = session.info().pendingPlan!;
    Object.assign(adapter, { preflight: vi.fn().mockResolvedValue("unavailable") });
    await expect(session.executePlan(plan.id)).rejects.toThrow("unavailable");
    expect(adapter.options.planMode).toBe(true);
    expect(session.info().pendingPlan).toEqual(plan);
    session.cancelPlan(plan.id);
    expect(session.info().pendingPlan).toBeUndefined();
    expect(session.planMode).toBe(true);
    expect(adapter.sent).toEqual(["plan", "retry"]);
    await expect(session.executePlan(plan.id)).rejects.toThrow();
  });

  it("ينفّذ الخطة بنموذج أرخص، والنموذج يرجع لو ما بدأ التنفيذ", async () => {
    const { session, adapter } = setup();
    session.setModel("strong-model");
    await session.send("plan");
    adapter.host.onTurnDone({ isError: false, plan: "ready" });
    const plan = session.info().pendingPlan!;
    await expect(session.executePlan(plan.id, "bad model!")).rejects.toThrow("اسم النموذج");
    expect(session.info()).toMatchObject({ model: "strong-model", pendingPlan: plan });

    const preflight = vi.fn().mockResolvedValueOnce("unavailable").mockResolvedValue(null);
    Object.assign(adapter, { preflight });
    await expect(session.executePlan(plan.id, "cheap-model")).rejects.toThrow("unavailable");
    expect(session.info()).toMatchObject({ model: "strong-model", pendingPlan: plan });
    expect(adapter.models.at(-1)).toBe("strong-model");
    expect(session.planMode).toBe(true);

    await session.executePlan(plan.id, "cheap-model");
    expect(session.info().model).toBe("cheap-model");
    expect(adapter.models.at(-1)).toBe("cheap-model");
    expect(session.planMode).toBe(false);
    expect(adapter.sent.at(-1)).toContain("ready");

    // الرجوع للتخطيط يرجّع نموذج التخطيط، إلا لو المستخدم اختار غيره بعد التنفيذ
    adapter.host.onTurnDone({ isError: false });
    await session.setPlanMode(true);
    expect(session.info().model).toBe("strong-model");
    await session.send("plan");
    adapter.host.onTurnDone({ isError: false, plan: "again" });
    await session.executePlan(session.info().pendingPlan!.id, "cheap-model");
    adapter.host.onTurnDone({ isError: false });
    session.setModel("my-model");
    await session.setPlanMode(true);
    expect(session.info().model).toBe("my-model");
  });
});
