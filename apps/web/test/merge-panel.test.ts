import { describe, expect, it } from "vitest";
import type { ProjectEntry, SessionInfo } from "@seework/shared";
import { parseRootKey, rootKey } from "../src/editorModel";
import { hashFor, parseHash } from "../src/nav";
import { mergeWs, resolveWorkspace } from "../src/workspaceModel";

const P: ProjectEntry = { key: "C:/p/app", dir: "C:/p/app", name: "app", addedAt: 0, source: "local", git: { isRepo: true, branch: "main", checkedAt: 0 }, openTasks: 0, exists: true } as ProjectEntry;
const s1 = { id: "s1", cwd: "/wt/s1", engine: "claude-code", status: "idle", usage: {}, createdAt: 0, lastActivity: 0, workspace: { mode: "worktree", originalDir: "C:/p/app", git: true, worktreePath: "/wt/s1", branch: "seework/s1", state: "active" } } as unknown as SessionInfo;

describe("فتح ملف متعارض في المحرر", () => {
  it("مساحة merge:<جلسة> ترجع جذر الدمج المعلّق، والرابط يحمل الملف ويرجع بنفسه", () => {
    const r = { page: "workspace" as const, tab: "editor" as const, project: "c:/p/app", ws: mergeWs("s1"), file: "src/a b.ts" };
    expect(parseHash(hashFor(r))).toEqual(r);
    const w = resolveWorkspace(P, mergeWs("s1"), [s1], () => "مهمة");
    expect(w).toMatchObject({ kind: "merge", root: { kind: "merge", sessionId: "s1" } });
    expect(resolveWorkspace(P, mergeWs("nope"), [s1], () => "مهمة")).toEqual({ kind: "empty", reason: "no-session" });
  });
  it("مفتاح جذر الدمج يروح ويرجع ومختلف عن جذر الجلسة", () => {
    const m = { kind: "merge", sessionId: "s1" } as const;
    expect(parseRootKey(rootKey(m))).toEqual(m);
    expect(rootKey(m)).not.toBe(rootKey({ kind: "session", sessionId: "s1" }));
  });
});
