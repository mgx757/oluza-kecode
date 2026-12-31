import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitFiles, gitOverview, gitPulls, parseStatus } from "../src/gitView.js";
import type { GhRunner } from "../src/pr.js";
import { removeLater } from "./removeLater.js";

let dir: string;
let repo: string;
const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=سارة", "-c", "user.email=s@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (name: string, text: string) => {
  mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  writeFileSync(path.join(repo, name), text);
};
const commit = (message: string) => {
  run("add", "-A");
  run("commit", "-qm", message);
  return run("rev-parse", "HEAD");
};

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-gitview-"));
  process.env.SEEWORK_DATA_DIR = path.join(dir, "data");
  repo = path.join(dir, "proj");
  mkdirSync(repo);
  run("init", "-q", "-b", "main");
});
afterEach(() => removeLater(dir));

describe("تبويب Git: القراءة", () => {
  it("مستودع بدون commit، ومجلد مو مستودع", async () => {
    write("a.txt", "1\n");
    expect(await gitOverview(repo)).toEqual({ branch: "main", files: [{ path: "a.txt", status: "added" }], fileCount: 1, commits: [], more: false });
    expect(await gitFiles(repo)).toEqual([{ path: "a.txt", status: "added", before: "", after: "1\n" }]);
    await expect(gitOverview(dir)).rejects.toThrow("ليس مستودع git");
  });

  it("التغييرات والسجل، وما يلمس index ولا الملفات", async () => {
    write("a b.txt", "1\n");
    write("gone.txt", "x\n");
    const first = commit("أول، بفاصلة");
    write("a b.txt", "2\n");
    run("tag", "v1");
    const second = commit("fix: ثاني");
    write("a b.txt", "3\n");
    write("src/جديد.ts", "n\n");
    run("rm", "-q", "gone.txt");
    write("staged.txt", "s\n");
    run("add", "staged.txt");
    const before = run("status", "--porcelain");
    const o = await gitOverview(path.join(repo, "src"));
    expect(o).toMatchObject({ branch: "main", fileCount: 4, more: false });
    expect(Object.fromEntries(o.files.map((f) => [f.path, f.status]))).toEqual({ "a b.txt": "modified", "gone.txt": "deleted", "src/جديد.ts": "added", "staged.txt": "added" });
    expect(o.commits).toMatchObject([{ sha: second, subject: "fix: ثاني", author: "سارة", refs: ["main"] }, { sha: first, subject: "أول، بفاصلة", refs: ["tag: v1"] }]);
    expect(o.commits[0]!.unpushed).toBeUndefined();
    expect(Math.abs(Date.now() - o.commits[0]!.at)).toBeLessThan(120_000);
    expect((await gitFiles(repo)).find((f) => f.path === "a b.txt")).toMatchObject({ before: "2\n", after: "3\n" });
    expect(await gitFiles(repo, second)).toEqual([{ path: "a b.txt", status: "modified", before: "1\n", after: "2\n" }]);
    expect((await gitFiles(repo, first)).map((f) => f.status)).toEqual(["added", "added"]);
    expect(run("status", "--porcelain")).toBe(before);
  });

  it("المعرّف الغريب ما يصير خياراً لـ git", async () => {
    write("a", "1");
    commit("a");
    for (const bad of ["--output=x", "HEAD", "main", "abc", null]) await expect(gitFiles(repo, bad)).rejects.toThrow("غير صالح");
  });

  it("المقدّم والمتأخر عن GitHub، و«حدّث» يجلب الجديد بدون ما يغيّر الملفات", async () => {
    write("a", "1");
    const base = commit("base");
    const remote = path.join(dir, "remote.git");
    execFileSync("git", ["clone", "-q", "--bare", repo, remote], { stdio: "ignore" });
    run("remote", "add", "origin", remote);
    run("fetch", "-q");
    run("branch", "-q", "-u", "origin/main");
    write("b", "2");
    const mine = commit("mine");
    // زميل رفع commit
    const other = path.join(dir, "other");
    execFileSync("git", ["clone", "-q", remote, other], { stdio: "ignore" });
    execFileSync("git", ["-c", "user.name=x", "-c", "user.email=x@example.com", "commit", "-q", "--allow-empty", "-m", "theirs"], { cwd: other });
    execFileSync("git", ["push", "-q"], { cwd: other, stdio: "ignore" });
    const o = await gitOverview(repo);
    expect(o).toMatchObject({ upstream: "origin/main", ahead: 1, behind: 0 });
    expect(o.commits.map((c) => [c.sha, c.unpushed])).toEqual([[mine, true], [base, undefined]]);
    const f = await gitOverview(repo, { fetch: true });
    expect(f).toMatchObject({ ahead: 1, behind: 1 });
    expect(f.fetchError).toBeUndefined();
    expect(run("rev-parse", "HEAD")).toBe(mine);
    run("remote", "set-url", "origin", path.join(dir, "missing.git"));
    const broken = await gitOverview(repo, { fetch: true });
    expect(broken.fetchError).toBeTruthy();
    expect(broken.commits).toHaveLength(2);
  });

  it("السجل بالصفحات، ومستودع GitHub من origin بدون بيانات الدخول", async () => {
    write("a", "1");
    commit("c0");
    for (let i = 1; i <= 31; i++) run("commit", "-q", "--allow-empty", "-m", `c${i}`);
    run("remote", "add", "origin", "https://user:secret@github.com/o/r.git");
    const o = await gitOverview(repo);
    expect([o.commits.length, o.more, o.commits[0]!.subject, o.repo]).toEqual([30, true, "c31", "o/r"]);
    expect(JSON.stringify(o)).not.toContain("secret");
    const next = await gitOverview(repo, { skip: 30 });
    expect([next.commits.map((c) => c.subject), next.more]).toEqual([["c1", "c0"], false]);
    expect(next.commits[1]!.unpushed).toBe(true);
  }, 60_000);

  it("ملف متعارض وHEAD منفصل", () => {
    const z = ["# branch.oid 1", "# branch.head (detached)", "u UU N... 100644 100644 100644 100644 a b c src/x y.ts", "1 AM N... 0 1 1 a b new.ts", "1 .D N... 1 1 0 a b old.ts", "? z.ts", ""].join("\0");
    expect(parseStatus(z)).toEqual({ branch: null, empty: false, fileCount: 4, files: [{ path: "src/x y.ts", status: "modified" }, { path: "new.ts", status: "added" }, { path: "old.ts", status: "deleted" }, { path: "z.ts", status: "added" }] });
  });
});

describe("تبويب Git: طلبات الدمج", () => {
  const ok = (v: unknown) => ({ code: 0, stdout: JSON.stringify(v), stderr: "" });
  const pull = (number: number, extra = {}) => ({ number, title: `PR ${number}`, url: `https://github.com/o/r/pull/${number}`, author: { login: "sam" }, headRefName: "seework/12345678", baseRefName: "main", state: "OPEN", isDraft: false, updatedAt: "2026-12-01T00:00:00Z", reviewDecision: "", mergeable: "MERGEABLE", statusCheckRollup: [], ...extra });
  const calls: string[][] = [];
  const gh = (list: unknown, fail?: string): GhRunner => async (args) => {
    calls.push([...args]);
    if (args[0] === "repo") return ok({ nameWithOwner: "o/r" });
    if (args[0] !== "pr") return ok("");
    return fail ? { code: 1, stdout: "", stderr: fail } : ok(list);
  };

  it("الحالة والفحوص والمراجعة، والرد الناقص ينشال", async () => {
    const done = (conclusion: string) => ({ name: conclusion, status: "COMPLETED", conclusion });
    const r = await gitPulls("C:/p", true, gh([
      pull(4, { statusCheckRollup: [done("SUCCESS"), done("FAILURE")], reviewDecision: "CHANGES_REQUESTED", mergeable: "CONFLICTING" }),
      pull(3, { isDraft: true, statusCheckRollup: [done("SUCCESS"), { name: "x", status: "IN_PROGRESS" }] }),
      pull(2, { state: "MERGED", statusCheckRollup: [done("SUCCESS")], reviewDecision: "APPROVED" }),
      pull(1, { url: "javascript:1" }), null, { number: 9 },
    ]));
    expect(r.pulls.map(({ number, state, checks, review, conflicts }) => [number, state, checks, review, conflicts])).toEqual([
      [4, "open", "failed", "changes", true], [3, "draft", "pending", undefined, undefined], [2, "merged", "passed", undefined, undefined],
    ]);
    expect(calls.at(-1)).toContain("all");
    await gitPulls("C:/p", false, gh([]));
    expect(calls.at(-1)).toContain("open");
    await expect(gitPulls("C:/p", false, gh([], "HTTP 404"))).rejects.toThrow(/o\/r: HTTP 404/);
    await expect(gitPulls("C:/p", false, async () => ({ code: -1, stdout: "", stderr: "gh not found" }))).rejects.toThrow(/gh/);
  });
});
