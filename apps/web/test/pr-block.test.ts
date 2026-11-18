import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@kecode/shared";
import { prBlockReason } from "../src/sessionUi";

const base = (over: Partial<SessionInfo> = {}, ws: Partial<SessionInfo["workspace"]> = {}) =>
  ({ id: "s", status: "idle", workspace: { mode: "worktree", state: "active", originalDir: "/p", git: true, branch: "kecode/abcd1234", baseBranch: "main", ...ws }, ...over }) as SessionInfo;

describe("pull request: متى يتفعّل الزر", () => {
  it("جلسة نسخة شغّالة وهادية: متاح", () => {
    expect(prBlockReason(base())).toBeNull();
  });
  it("بدون جلسة، أو جلسة مباشرة، أو نسخة منتهية/مفقودة: مقفول بسبب", () => {
    expect(prBlockReason(undefined)).toBeTruthy();
    expect(prBlockReason(base({}, { mode: "direct" }))).toBeTruthy();
    expect(prBlockReason(base({}, { state: "merged" }))).toBeTruthy();
    expect(prBlockReason(base({}, { missing: true }))).toBeTruthy();
  });
  it("HEAD منفصل (بدون فرع أصلي): مقفول", () => {
    expect(prBlockReason(base({}, { baseBranch: null }))).toBeTruthy();
  });
  it("والجلسة تعمل أو فيه عملية على النسخة: مقفول", () => {
    expect(prBlockReason(base({ status: "running" }))).toBeTruthy();
    expect(prBlockReason(base({ status: "awaiting-approval" }))).toBeTruthy();
    expect(prBlockReason(base({ workspaceOp: "pr" }))).toBeTruthy();
  });
});
