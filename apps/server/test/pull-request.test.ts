import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPullRequest, findUrl, type GhRunner } from "../src/pullRequest.js";
import { createWorktree, discardWorktree } from "../src/workspace.js";

let dataDir: string;
let repo: string;
let remote: string;
let prevData: string | undefined;

function sh(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** مستودع بـ commit واحد، وorigin = مستودع bare محلي (الدفع الحقيقي بدون شبكة) */
function setup(withRemote: boolean) {
  repo = mkdtempSync(path.join(os.tmpdir(), "kecode-pr-repo-"));
  remote = mkdtempSync(path.join(os.tmpdir(), "kecode-pr-remote-"));
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "Kecode Test"], ["user.email", "test@kecode.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh(repo, "config", k, v);
  writeFileSync(path.join(repo, "a.txt"), "hello\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
  if (withRemote) {
    sh(remote, "init", "-q", "--bare");
    sh(repo, "remote", "add", "origin", remote);
  }
}

/** gh وهمي: يسجّل الوسائط ويرد بالنتيجة اللي نحددها */
function fakeGh(pr: { code: number; stdout?: string; stderr?: string }, opts: { installed?: boolean; authed?: boolean } = {}) {
  const calls: string[][] = [];
  const run: GhRunner = async (args) => {
    calls.push([...args]);
    if (opts.installed === false) return { kind: "not-found" };
    if (args[0] === "--version") return { kind: "done", code: 0, stdout: "gh version 2.0.0", stderr: "" };
    if (args[0] === "auth") return { kind: "done", code: opts.authed === false ? 1 : 0, stdout: "", stderr: "" };
    return { kind: "done", code: pr.code, stdout: pr.stdout ?? "", stderr: pr.stderr ?? "" };
  };
  return { run, calls };
}

beforeEach(() => {
  prevData = process.env.KECODE_DATA_DIR;
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-pr-data-"));
  process.env.KECODE_DATA_DIR = dataDir;
});
afterEach(() => {
  if (prevData === undefined) delete process.env.KECODE_DATA_DIR;
  else process.env.KECODE_DATA_DIR = prevData;
  for (const d of [dataDir, repo, remote]) if (d) rmSync(d, { recursive: true, force: true });
});

describe("pull request", () => {
  it("يسوي commit، يدفع فرع الجلسة إلى origin، ويفتح PR بـ gh على الفرع الأصلي", async () => {
    setup(true);
    const { workspace, cwd } = await createWorktree(repo, "abcd1234");
    writeFileSync(path.join(cwd, "new.txt"), "x\n");
    const gh = fakeGh({ code: 0, stdout: "https://github.com/o/r/pull/7\n" });

    const r = await createPullRequest(workspace, "إضافة ملف", gh.run);

    expect(r).toMatchObject({ ok: true, url: "https://github.com/o/r/pull/7" });
    // الفرع وصل للـ remote وفيه الـ commit
    expect(sh(remote, "log", "-1", "--format=%s", "keycode/abcd1234")).toBe("إضافة ملف");
    // gh استلم الوسائط كل واحد لحاله (العنوان ما انكسر)
    const create = gh.calls.find((c) => c[0] === "pr")!;
    expect(create).toEqual(expect.arrayContaining(["--head", "keycode/abcd1234", "--base", "main", "--title", "إضافة ملف"]));
    // المجلد الأصلي ما تغيّر، والنسخة باقية
    expect(sh(repo, "log", "-1", "--format=%s")).toBe("init");
    expect(sh(repo, "status", "--porcelain")).toBe("");
    await discardWorktree(workspace);
  });

  it("gh مو مثبّت: نوقف قبل الدفع، وما يوصل شي للـ remote", async () => {
    setup(true);
    const { workspace, cwd } = await createWorktree(repo, "abcd1234");
    writeFileSync(path.join(cwd, "new.txt"), "x\n");
    await expect(createPullRequest(workspace, "t", fakeGh({ code: 0 }, { installed: false }).run)).rejects.toThrow(/gh/);
    expect(sh(remote, "branch", "--list")).toBe("");
    await discardWorktree(workspace);
  });

  it("gh ما هو مسجّل دخول: نوقف قبل الدفع", async () => {
    setup(true);
    const { workspace, cwd } = await createWorktree(repo, "abcd1234");
    writeFileSync(path.join(cwd, "new.txt"), "x\n");
    await expect(createPullRequest(workspace, "t", fakeGh({ code: 0 }, { authed: false }).run)).rejects.toThrow(/auth login/);
    expect(sh(remote, "branch", "--list")).toBe("");
    await discardWorktree(workspace);
  });

  it("بدون origin: رسالة واضحة، وبدون commit", async () => {
    setup(false);
    const { workspace, cwd } = await createWorktree(repo, "abcd1234");
    writeFileSync(path.join(cwd, "new.txt"), "x\n");
    await expect(createPullRequest(workspace, "t", fakeGh({ code: 0 }).run)).rejects.toThrow(/origin/);
    expect(sh(cwd, "log", "-1", "--format=%s")).toBe("init");
    await discardWorktree(workspace);
  });

  it("نسخة بدون تغييرات: ما ندفع ولا نفتح PR", async () => {
    setup(true);
    const { workspace } = await createWorktree(repo, "abcd1234");
    const gh = fakeGh({ code: 0 });
    const r = await createPullRequest(workspace, "t", gh.run);
    expect(r.ok).toBe(false);
    expect(gh.calls.some((c) => c[0] === "pr")).toBe(false);
    expect(sh(remote, "branch", "--list")).toBe("");
    await discardWorktree(workspace);
  });

  it("فيه PR مفتوح للفرع: نعرض رابطه بدل الفشل", async () => {
    setup(true);
    const { workspace, cwd } = await createWorktree(repo, "abcd1234");
    writeFileSync(path.join(cwd, "new.txt"), "x\n");
    const r = await createPullRequest(workspace, "t", fakeGh({ code: 1, stderr: "a pull request for branch already exists:\nhttps://github.com/o/r/pull/3\n" }).run);
    expect(r).toMatchObject({ ok: true, url: "https://github.com/o/r/pull/3" });
    await discardWorktree(workspace);
  });

  it("فشل gh بعد الدفع: الرسالة تقول إن الفرع اندفع", async () => {
    setup(true);
    const { workspace, cwd } = await createWorktree(repo, "abcd1234");
    writeFileSync(path.join(cwd, "new.txt"), "x\n");
    await expect(createPullRequest(workspace, "t", fakeGh({ code: 1, stderr: "GraphQL: boom" }).run)).rejects.toThrow(/اندفع الفرع/);
    await discardWorktree(workspace);
  });

  it("عنوان فاضي أو جلسة مباشرة: رفض", async () => {
    setup(true);
    const { workspace } = await createWorktree(repo, "abcd1234");
    await expect(createPullRequest(workspace, "   ", fakeGh({ code: 0 }).run)).rejects.toThrow(/عنوان/);
    await expect(createPullRequest({ ...workspace, mode: "direct" }, "t", fakeGh({ code: 0 }).run)).rejects.toThrow(/worktree/);
    await discardWorktree(workspace);
  });

  it("findUrl يلقط أول رابط", () => {
    expect(findUrl("x\nhttps://github.com/o/r/pull/1\ny")).toBe("https://github.com/o/r/pull/1");
    expect(findUrl("لا رابط")).toBeUndefined();
  });
});
