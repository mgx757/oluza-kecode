import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readActivity, activityFile } from "../src/activity.js";
import { rmSync } from "node:fs";
import {
  CloneManager,
  GithubError,
  assertOwner,
  assertRepo,
  ghStatus,
  githubSlug,
  listRepos,
  markLocal,
  parseGhScopes,
  parseProgress,
  readCloneParent,
  scrub,
  setGhSpawnForTests,
  validateTarget,
  type CloneEvent,
  type GhProc,
  type GhResult,
  type GhSpawn,
} from "../src/github.js";

type Call = { args: string[]; onStderr?: (c: string) => void };
let calls: Call[];
/** gh وهمي: يرد حسب أول وسيطين، وclone يبقى معلّقاً لين نحرّكه */
function fakeGh(handler: (args: string[]) => GhResult | "hang"): { killed: () => number; finish: (r: GhResult) => void } {
  let killed = 0;
  let release: ((r: GhResult) => void) | null = null;
  const spawn: GhSpawn = (args, opts) => {
    calls.push({ args, onStderr: opts.onStderr });
    const r = handler(args);
    if (r === "hang") {
      const done = new Promise<GhResult>((res) => (release = res));
      return { done, kill: () => void (killed++, release?.({ code: -1, stdout: "", stderr: "killed" })) } satisfies GhProc;
    }
    return { done: Promise.resolve(r), kill: () => void killed++ };
  };
  setGhSpawnForTests(spawn);
  return { killed: () => killed, finish: (r) => release?.(r) };
}
const ok = (stdout = ""): GhResult => ({ code: 0, stdout, stderr: "" });

let tmp: string;
beforeEach(() => {
  calls = [];
  tmp = mkdtempSync(path.join(os.tmpdir(), "seework-gh-"));
  rmSync(activityFile(), { force: true });
});
afterEach(() => setGhSpawnForTests());

describe("اكتشاف gh", () => {
  it("غير مثبّت (ENOENT) → missing", async () => {
    fakeGh(() => ({ code: -1, stdout: "", stderr: "", missing: true }));
    expect(await ghStatus()).toEqual({ state: "missing" });
  });
  it("مهلة gh → missing مع سبب", async () => {
    fakeGh(() => ({ code: null, stdout: "", stderr: "" }));
    expect(await ghStatus()).toMatchObject({ state: "missing", error: expect.stringContaining("مهلة") });
  });
  it("مثبّت بدون تسجيل دخول → logged-out، وما يسأل عن المستخدم", async () => {
    fakeGh((a) => (a[0] === "auth" ? { code: 1, stdout: "", stderr: "You are not logged into any GitHub hosts" } : ok("gh version 2")));
    expect(await ghStatus()).toEqual({ state: "logged-out" });
    expect(calls.some((c) => c.args[0] === "api")).toBe(false);
  });
  it("جاهز: المعرّف والمنظمات فقط، بدون أي مخرجات خام ولا توكن", async () => {
    fakeGh((a) => {
      if (a[0] === "auth") return { code: 0, stdout: "", stderr: "Logged in as me\n  - Token: gho_ABCDEFGHIJKLMNOP1234" };
      if (a[0] === "api" && a[1] === "user") return ok("me\n");
      if (a[0] === "api") return ok("org-a\norg-b\n--bad flag\n");
      return ok("gh version 2");
    });
    const s = await ghStatus();
    expect(s).toEqual({ state: "ready", login: "me", orgs: ["org-a", "org-b"] });
    expect(JSON.stringify(s)).not.toContain("gho_");
  });
});

describe("قائمة المستودعات", () => {
  const repoJson = JSON.stringify([
    { nameWithOwner: "me/app", isPrivate: true, defaultBranchRef: { name: "main" }, updatedAt: "2026-01-02T00:00:00Z", description: "d" },
    { nameWithOwner: "me/--evil", isPrivate: false, updatedAt: "2026-01-01T00:00:00Z" },
    { nameWithOwner: "me/pub", isPrivate: false, defaultBranchRef: null, updatedAt: "2026-01-01T00:00:00Z" },
  ]);
  it("تمرّر المالك كوسيط مستقل، وتتجاهل الأسماء غير الصالحة، وتأخذ حقولاً محددة", async () => {
    fakeGh(() => ok(repoJson));
    const r = await listRepos("my-org");
    expect(calls[0].args.slice(0, 3)).toEqual(["repo", "list", "my-org"]);
    expect(r.map((x) => x.nameWithOwner)).toEqual(["me/app", "me/pub"]);
    expect(r[0]).toMatchObject({ isPrivate: true, defaultBranch: "main" });
    expect(r[1].defaultBranch).toBeUndefined();
  });
  it("مالك مشبوه يُرفض قبل أي تشغيل", async () => {
    fakeGh(() => ok("[]"));
    await expect(listRepos("--limit=1; rm")).rejects.toBeInstanceOf(GithubError);
    expect(calls).toHaveLength(0);
  });
  it("فشل gh يرجع كرسالة بدون توكن", async () => {
    fakeGh(() => ({ code: 1, stdout: "", stderr: "HTTP 401 token ghp_abcdefghijklmnop1234 invalid" }));
    const err = await listRepos().catch((e: Error) => e);
    expect((err as Error).message).not.toContain("ghp_");
  });
  it("المهلة", async () => {
    fakeGh(() => ({ code: null, stdout: "", stderr: "" }));
    await expect(listRepos()).rejects.toThrow(/مهلة/);
  });
});

describe("المطابقة مع المشاريع المحلية", () => {
  it("slug من رابط github فقط", () => {
    expect(githubSlug("https://github.com/Me/App")).toBe("me/app");
    expect(githubSlug("https://gitlab.com/me/app")).toBeNull();
    expect(githubSlug(undefined)).toBeNull();
  });
  it("«موجود محلياً» بغض النظر عن حالة الأحرف، وغير المطابق بدون localDir", () => {
    const repos = [
      { nameWithOwner: "Me/App", isPrivate: false, updatedAt: 0 },
      { nameWithOwner: "me/other", isPrivate: false, updatedAt: 0 },
    ];
    const out = markLocal(repos, [{ dir: "C:/p/app", remoteUrl: "https://github.com/me/app" }, { dir: "C:/p/x", remoteUrl: "https://gitlab.com/me/other" }, { dir: "C:/p/y" }]);
    expect(out[0].localDir).toBe("C:/p/app");
    expect(out[1].localDir).toBeUndefined();
  });
});

describe("سلامة المدخلات والمجلد", () => {
  it("اسم المستودع: صيغة صارمة", () => {
    expect(assertRepo("me/app.js")).toMatchObject({ owner: "me", name: "app.js" });
    for (const bad of ["app", "a/b/c", "-x/y", "me/-flag", "me/a b", "me/a;b", "me/a&b", "me/$(x)", "me/..", "me/x.git", "me/a`b`", "me/a\nb", "--upload-pack=x/y", ""]) expect(() => assertRepo(bad), bad).toThrow(GithubError);
    expect(() => assertOwner("a b")).toThrow();
    expect(() => assertOwner("-x")).toThrow();
  });
  it("المجلد: غير موجود أو فاضي يمر، وفيه ملفات أو ملف بنفس الاسم يُرفض، والأب لازم موجود ومطلق", () => {
    expect(validateTarget(tmp, "new")).toBe(path.join(tmp, "new"));
    mkdirSync(path.join(tmp, "empty"));
    expect(validateTarget(tmp, "empty")).toBe(path.join(tmp, "empty"));
    mkdirSync(path.join(tmp, "full"));
    writeFileSync(path.join(tmp, "full", "a.txt"), "x");
    expect(() => validateTarget(tmp, "full")).toThrow(/فيه ملفات/);
    writeFileSync(path.join(tmp, "file"), "x");
    expect(() => validateTarget(tmp, "file")).toThrow(/ملف بنفس الاسم/);
    expect(() => validateTarget(path.join(tmp, "nope"), "x")).toThrow(/غير موجود/);
    expect(() => validateTarget("relative/dir", "x")).toThrow(/مسار كامل/);
    expect(() => validateTarget(tmp, "..")).toThrow();
  });
  it("scrub يشيل التوكنات", () => {
    expect(scrub("x ghp_abcdefghijklmnop1234 y github_pat_ABCDEFGHIJ_klmn z")).toBe("x *** y *** z");
  });
  it("التقدّم من مخرجات git", () => {
    expect(parseProgress("Receiving objects:  42% (10/24)\rReceiving objects:  57% (14/24)")).toBe(57);
    expect(parseProgress("Cloning into 'x'...")).toBeNull();
  });
});

describe("النسخ (clone)", () => {
  const mgr = (events: CloneEvent[], registered: string[]) => new CloneManager({ emit: (e) => events.push(e), registered: (d) => registered.push(d) });

  it("الوسائط: owner/repo والمجلد كوسيطين مستقلين، بدون shell، مع --progress بعد --", () => {
    fakeGh(() => "hang");
    const m = mgr([], []);
    m.start("me/app", tmp);
    expect(calls[0].args).toEqual(["repo", "clone", "me/app", path.join(tmp, "app"), "--", "--progress"]);
    m.closeAll();
  });
  it("اسم مشبوه أو مجلد مرفوض: يُرفض قبل تشغيل gh", () => {
    fakeGh(() => "hang");
    const m = mgr([], []);
    expect(() => m.start("--evil/x", tmp)).toThrow(GithubError);
    mkdirSync(path.join(tmp, "app"));
    writeFileSync(path.join(tmp, "app", "f"), "1");
    expect(() => m.start("me/app", tmp)).toThrow(/فيه ملفات/);
    expect(calls).toHaveLength(0);
  });
  it("نجاح: تقدّم ثم done، ويتسجّل مشروعاً، ويتذكّر المجلد الأب، وحدث نشاط", async () => {
    const g = fakeGh(() => "hang");
    const events: CloneEvent[] = [];
    const registered: string[] = [];
    mgr(events, registered).start("me/app", tmp);
    calls[0].onStderr?.("Receiving objects:  40% (4/10)");
    g.finish(ok());
    await new Promise((r) => setTimeout(r, 20));
    expect(events.map((e) => e.state)).toEqual(["running", "running", "done"]);
    expect(events[1].percent).toBe(40);
    expect(registered).toEqual([path.join(tmp, "app")]);
    expect(readCloneParent()).toBe(path.resolve(tmp));
    expect(readActivity().find((e) => e.type === "github-import")).toMatchObject({ repo: "me/app", folder: path.join(tmp, "app"), result: "cloned" });
  });
  it("فشل: رسالة بدون توكن، ما يتسجّل، والمجلد الناقص يُنظَّف، وحدث نشاط", async () => {
    const g = fakeGh(() => "hang");
    const events: CloneEvent[] = [];
    const registered: string[] = [];
    mgr(events, registered).start("me/app", tmp);
    mkdirSync(path.join(tmp, "app"));
    g.finish({ code: 1, stdout: "", stderr: "Cloning...\nfatal: bad token ghp_abcdefghijklmnop1234" });
    await new Promise((r) => setTimeout(r, 20));
    const last = events.at(-1)!;
    expect(last.state).toBe("failed");
    expect(last.error).not.toContain("ghp_");
    expect(registered).toEqual([]);
    expect(existsSync(path.join(tmp, "app"))).toBe(false);
    expect(readActivity().find((e) => e.type === "github-import")).toMatchObject({ result: "failed" });
  });
  it("إلغاء: يقتل العملية، ينظّف، ولا يتسجّل مشروعاً، ويبقى المجلد الفاضي الأصلي", async () => {
    mkdirSync(path.join(tmp, "app"));
    const g = fakeGh(() => "hang");
    const events: CloneEvent[] = [];
    const registered: string[] = [];
    const m = mgr(events, registered);
    const id = m.start("me/app", tmp);
    expect(m.cancel(id)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(g.killed()).toBe(1);
    expect(events.at(-1)!.state).toBe("cancelled");
    expect(registered).toEqual([]);
    expect(existsSync(path.join(tmp, "app"))).toBe(true);
    expect(m.cancel(id)).toBe(false);
  });
  it("المهلة تُعامل كفشل", async () => {
    const g = fakeGh(() => "hang");
    const events: CloneEvent[] = [];
    mgr(events, []).start("me/app", tmp);
    g.finish({ code: null, stdout: "", stderr: "" });
    await new Promise((r) => setTimeout(r, 20));
    expect(events.at(-1)).toMatchObject({ state: "failed", error: expect.stringContaining("مهلة") });
  });
  it("نسخ نفس المستودع مرتين بالتوازي يُرفض", () => {
    fakeGh(() => "hang");
    const m = mgr([], []);
    m.start("me/app", tmp);
    expect(() => m.start("me/app", tmp)).toThrow(/قيد النسخ/);
    m.closeAll();
  });
});

describe("صلاحيات توكن gh", () => {
  it("يستخرج الأسماء من «Token scopes» ويهمل الباقي", () => {
    const out = "github.com\n  ✓ Logged in to github.com account me (keyring)\n  - Token: gho_************************************\n  - Token scopes: 'gist', 'read:org', 'repo', 'workflow'\n";
    expect(parseGhScopes(out)).toEqual(["gist", "read:org", "repo", "workflow"]);
    expect(parseGhScopes("  - Token scopes: none")).toEqual([]);
    expect(parseGhScopes("no scopes line")).toBeUndefined();
  });
});
