import { describe, expect, it } from "vitest";
import type { GithubRepo, ServerEvent } from "@seework/shared";
import { applyGithubEvent, cloneBusy, effectiveParent, emptyGithub, filterRepos } from "../src/githubModel";

const repo = (n: string, updatedAt: number, description?: string): GithubRepo => ({ nameWithOwner: n, isPrivate: false, updatedAt, ...(description ? { description } : {}) });

describe("قائمة المستودعات", () => {
  const all = [repo("me/alpha", 1), repo("me/beta", 3, "Payment service"), repo("org/gamma", 2)];
  it("الأحدث تحديثاً أولاً، والبحث بالاسم أو الوصف بدون حساسية حالة", () => {
    expect(filterRepos(all, "").map((r) => r.nameWithOwner)).toEqual(["me/beta", "org/gamma", "me/alpha"]);
    expect(filterRepos(all, " GAM ").map((r) => r.nameWithOwner)).toEqual(["org/gamma"]);
    expect(filterRepos(all, "payment").map((r) => r.nameWithOwner)).toEqual(["me/beta"]);
    expect(filterRepos(all, "zzz")).toEqual([]);
  });
});

describe("حالة GitHub", () => {
  it("أحداث الخادم: الحالة، مستودعات كل مالك، وتقدّم النسخ لكل مستودع", () => {
    let s = emptyGithub();
    s = applyGithubEvent(s, { type: "github-status", state: "logged-out" } as ServerEvent);
    expect(s.status?.state).toBe("logged-out");
    s = applyGithubEvent(s, { type: "github-repos", owner: "org", repos: [repo("org/x", 1)] } as ServerEvent);
    s = applyGithubEvent(s, { type: "github-repos", owner: "", repos: [], error: "فشل" } as ServerEvent);
    expect(Object.keys(s.repos).sort()).toEqual(["", "org"]);
    expect(s.repos[""].error).toBe("فشل");
    s = applyGithubEvent(s, { type: "github-clone", id: "1", repo: "org/x", state: "running", percent: 10 } as ServerEvent);
    expect(cloneBusy(s.clones["org/x"])).toBe(true);
    s = applyGithubEvent(s, { type: "github-clone", id: "1", repo: "org/x", state: "done", dir: "C:/p/x" } as ServerEvent);
    expect(cloneBusy(s.clones["org/x"])).toBe(false);
    expect(applyGithubEvent(s, { type: "notice", sessionId: "a", text: "x" } as ServerEvent)).toBe(s);
  });
  it("المجلد الأب: المختار أولاً، ثم الافتراضي المحفوظ", () => {
    const st = { type: "github-status", state: "ready", defaultParent: "C:/code" } as ServerEvent & { type: "github-status" };
    expect(effectiveParent(null, st)).toBe("C:/code");
    expect(effectiveParent("D:/x", st)).toBe("D:/x");
    expect(effectiveParent(null, null)).toBe("");
  });
});
