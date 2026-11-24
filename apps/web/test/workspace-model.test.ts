import { describe, expect, it } from "vitest";
import type { ProjectEntry, SessionInfo } from "@seework/shared";
import { hashFor, parseHash } from "../src/nav";
import { LOCAL, LOCAL_LABEL, pickProject, resolveWorkspace, workspaceOptions } from "../src/workspaceModel";

const project = (dir: string, branch = "main"): ProjectEntry => ({ key: dir, dir, name: dir, addedAt: 0, source: "local", git: { isRepo: true, branch, checkedAt: 0 }, openTasks: 0, exists: true });
const sess = (id: string, over: Partial<SessionInfo> & { dir?: string; branch?: string; mode?: "worktree" | "direct" } = {}): SessionInfo =>
  ({
    id,
    cwd: `/wt/${id}`,
    engine: over.engine ?? "claude-code",
    status: "idle",
    usage: {},
    createdAt: 0,
    lastActivity: over.lastActivity ?? 0,
    workspace: { mode: over.mode ?? "worktree", originalDir: over.dir ?? "C:/p/app", git: true, worktreePath: `/wt/${id}`, branch: over.branch ?? `seework/${id}`, state: "active" },
  }) as unknown as SessionInfo;
const titleOf = (s: SessionInfo) => `مهمة ${s.id}`;
const P = project("C:/p/app");

describe("مساحة العمل: حالة الرابط", () => {
  it("#/workspace/<project>/<local|sessionId> يذهب ويرجع", () => {
    const r = { page: "workspace" as const, tab: "editor" as const, project: "c:/p/app", ws: "s1" };
    const h = hashFor(r);
    expect(h).toBe("#/workspace/c%3A%2Fp%2Fapp/s1");
    expect(parseHash(h)).toEqual(r);
    expect(parseHash(hashFor({ ...r, ws: LOCAL }))).toEqual({ ...r, ws: LOCAL });
  });
  it("بدون مساحة ما فيه اختيار، والتبويبات القديمة سليمة", () => {
    expect(parseHash("#/workspace/c%3A%2Fp%2Fapp")).toEqual({ page: "workspace", tab: "sessions" });
    expect(hashFor({ page: "workspace", tab: "editor", project: "c:/p/app" })).toBe("#/workspace/editor");
    expect(parseHash("#/workspace/editor")).toEqual({ page: "workspace", tab: "editor" });
    expect(parseHash("#/workspace/sessions")).toEqual({ page: "workspace", tab: "sessions" });
    expect(hashFor({ page: "workspace", tab: "editor" })).toBe("#/workspace/editor");
  });
  it("ترميز تالف لا يرمي", () => {
    expect(parseHash("#/workspace/%E0%A4%A/x")).toEqual({ page: "workspace", tab: "sessions" });
  });
  it("المراجعة تحمل جلسة", () => {
    expect(hashFor({ page: "review", session: "s1" })).toBe("#/review/s1");
    expect(parseHash("#/review/s1")).toEqual({ page: "review", session: "s1" });
    expect(parseHash("#/review")).toEqual({ page: "review" });
  });
});

describe("مساحة العمل: الاختيار", () => {
  const sessions = [sess("a", { engine: "claude-code" }), sess("b", { engine: "codex", branch: "seework/b" }), sess("other", { dir: "C:/other" }), sess("direct", { mode: "direct" })];
  it("الخيارات: المحلي + جلسات المشروع اللي لها نسخة مجمّعة بالمحرّك", () => {
    const g = workspaceOptions(P, sessions, titleOf);
    expect(g.map((x) => x.engine)).toEqual(["claude-code", "codex"]);
    expect(g[1].items).toEqual([{ value: "b", title: "مهمة b", branch: "seework/b", label: "مهمة b · seework/b" }]);
    expect(g.flatMap((x) => x.items.map((i) => i.value))).not.toContain("other");
    expect(g.flatMap((x) => x.items.map((i) => i.value))).not.toContain("direct");
  });
  it("local يفتح مجلد المشروع بفرعه", () => {
    expect(resolveWorkspace(P, LOCAL, sessions, titleOf)).toEqual({ kind: "local", ws: LOCAL, root: { kind: "project", path: "C:/p/app" }, label: LOCAL_LABEL, branch: "main" });
  });
  it("جلسة لها نسخة تفتح جذرها", () => {
    const r = resolveWorkspace(P, "a", sessions, titleOf);
    expect(r).toMatchObject({ kind: "session", root: { kind: "session", sessionId: "a" }, label: "مهمة a", branch: "seework/a" });
  });
  it("حالات فارغة: بدون اختيار، جلسة بدون نسخة، جلسة مجهولة أو من مشروع ثاني", () => {
    expect(resolveWorkspace(P, undefined, sessions, titleOf)).toEqual({ kind: "empty", reason: "no-selection" });
    expect(resolveWorkspace(undefined, LOCAL, sessions, titleOf)).toEqual({ kind: "empty", reason: "no-selection" });
    expect(resolveWorkspace(P, "direct", sessions, titleOf)).toEqual({ kind: "empty", reason: "no-worktree" });
    expect(resolveWorkspace(P, "zzz", sessions, titleOf)).toEqual({ kind: "empty", reason: "no-session" });
    expect(resolveWorkspace(P, "other", sessions, titleOf)).toEqual({ kind: "empty", reason: "no-session" });
    const missing = sess("m");
    missing.workspace.missing = true;
    expect(resolveWorkspace(P, "m", [missing], titleOf)).toEqual({ kind: "empty", reason: "no-worktree" });
  });
  it("المشروع: من الرابط، وإلا مشروع الجلسة المفتوحة، وإلا الأول", () => {
    const q = project("C:/q/lib");
    expect(pickProject([P, q], "c:/q/lib", undefined)).toBe(q);
    expect(pickProject([P, q], undefined, sess("x", { dir: "C:/q/lib" }))).toBe(q);
    expect(pickProject([P, q], "gone", undefined)).toBe(P);
    expect(pickProject([], undefined, undefined)).toBeUndefined();
  });
});

import { tabId, wsChip, wsRefOf, writeRequest } from "../src/workspaceModel";

describe("تبويبات المحرر مربوطة بمساحتها", () => {
  const local = wsRefOf(resolveWorkspace(P, LOCAL, [], titleOf))!;
  const sa = sess("a");
  const inSession = wsRefOf(resolveWorkspace(P, "a", [sa], titleOf))!;

  it("نفس الملف في مساحتين = تبويبان بمعرّفين مختلفين", () => {
    expect(tabId(local.ws, "src/x.ts")).not.toBe(tabId(inSession.ws, "src/x.ts"));
    expect(tabId("a", "src/x.ts")).toBe(tabId("a", "src/x.ts"));
  });
  it("الحفظ يروح لجذر التبويب نفسه، لا للمساحة المختارة", () => {
    const tabLocal = { ...local, path: "src/x.ts", hash: "h1" };
    const tabSession = { ...inSession, path: "src/x.ts", hash: "h2" };
    expect(writeRequest(tabLocal, "A")).toEqual({ type: "fs-write", root: { kind: "project", path: "C:/p/app" }, file: "src/x.ts", content: "A", baseHash: "h1" });
    expect(writeRequest(tabSession, "B")).toEqual({ type: "fs-write", root: { kind: "session", sessionId: "a" }, file: "src/x.ts", content: "B", baseHash: "h2" });
    expect(writeRequest(tabSession, "B", true)).toMatchObject({ force: true });
    expect(writeRequest({ ...tabSession, hash: null }, "C").baseHash).toBeNull();
  });
  it("وسم التبويب: المساحة · الفرع", () => {
    expect(wsChip(inSession)).toBe("مهمة a · seework/a");
    expect(wsChip(local)).toBe("المجلد المحلي · main");
    expect(wsChip({ label: "x" })).toBe("x");
  });
  it("مساحة فارغة ما تعطي مرجعاً للتبويبات", () => {
    expect(wsRefOf(resolveWorkspace(P, undefined, [], titleOf))).toBeNull();
  });
});

import { agentCandidates, buildAgentPrompt } from "../src/workspaceModel";

describe("«عدّل بالوكيل»", () => {
  it("الطلب: المسار (+ نطاق الأسطر لو فيه) ثم طلب المستخدم", () => {
    expect(buildAgentPrompt("src/a.ts", null, "  اصلح الخطأ ")).toBe("عدّل الملف: src/a.ts\n\nاصلح الخطأ");
    expect(buildAgentPrompt("src/a.ts", { from: 3, to: 9 }, "x")).toBe("عدّل الملف: src/a.ts\nالأسطر: 3-9\n\nx");
    expect(buildAgentPrompt("a.ts", { from: 4, to: 4 }, "x")).toBe("عدّل الملف: a.ts\nالسطر: 4\n\nx");
  });
  it("المرشّحات للمساحة المحلية: جلسات المشروع القابلة للعمل فقط", () => {
    const merged = sess("m");
    merged.workspace.state = "merged";
    const busyOp = sess("o");
    busyOp.workspaceOp = "merging";
    const ok = [sess("a"), sess("d", { mode: "direct" }), sess("x", { dir: "C:/other" }), merged, busyOp];
    expect(agentCandidates(P, ok).map((s) => s.id)).toEqual(["a", "d"]);
    expect(agentCandidates(undefined, ok)).toEqual([]);
  });
});
