import { existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GithubError } from "../src/github.js";
import { LARGE_REPO_BYTES, ManagedCloner, cloneArgs, credentialArgs, isManagedDir, managedDir, readManaged, reposRoot, setGitSpawnForTests, type GitSpawn, type ManagedEvent } from "../src/managedRepos.js";

describe("وسائط مساعد بيانات الدخول", () => {
  it("يفرّغ المساعدات الموروثة ثم gh بمسار حرفي", () => {
    expect(credentialArgs("/usr/local/bin/gh", "linux")).toEqual(["-c", "credential.helper=", "-c", "credential.helper=!'/usr/local/bin/gh' auth git-credential"]);
  });
  it("ويندوز: شرطات / عشان sh، والمسافات داخل الاقتباس", () => {
    expect(credentialArgs("C:\\Program Files\\GitHub CLI\\gh.exe", "win32")[3]).toBe("credential.helper=!'C:/Program Files/GitHub CLI/gh.exe' auth git-credential");
  });
  it("الفراغ قبل gh: الأول بدون قيمة بالضبط (يمسح credential.helper من الإعداد العام)", () => {
    const a = credentialArgs("gh", "linux");
    expect(a[0]).toBe("-c");
    expect(a[1]).toBe("credential.helper=");
  });
  it("يرفض مسار فيه ' أو سطر جديد أو فاضي", () => {
    expect(() => credentialArgs("/tmp/x'; rm -rf ~; '", "linux")).toThrow(GithubError);
    expect(() => credentialArgs("/tmp/a\nb", "linux")).toThrow(GithubError);
    expect(() => credentialArgs("", "linux")).toThrow(GithubError);
  });
  it("أمر النسخ: المساعد قبل clone، وblob:none، وبعد -- الرابط والهدف", () => {
    const cred = credentialArgs("gh", "linux");
    const args = cloneArgs("acme/api", "/data/repos/acme/api", cred);
    expect(args.slice(0, 4)).toEqual(cred);
    expect(args.slice(4)).toEqual(["clone", "--filter=blob:none", "--progress", "--", "https://github.com/acme/api.git", "/data/repos/acme/api"]);
  });
  it("اسم مستودع غير صالح ما يوصل لـ git", () => {
    expect(() => cloneArgs("acme/--upload-pack=x", "/t", [])).toThrow(GithubError);
    expect(() => cloneArgs("-acme/api", "/t", [])).toThrow(GithubError);
  });
});

describe("مسارات النسخ المُدارة", () => {
  it("<البيانات>/repos/<owner>/<repo> فقط", () => {
    expect(managedDir("acme/api")).toBe(path.join(reposRoot(), "acme", "api"));
    expect(isManagedDir(managedDir("acme/api"))).toBe(true);
    expect(isManagedDir(reposRoot())).toBe(false);
    expect(isManagedDir(path.join(reposRoot(), "acme"))).toBe(false);
    expect(isManagedDir(path.join(reposRoot(), "acme", "api", "sub"))).toBe(false);
    expect(isManagedDir(path.join(reposRoot(), "..", "x", "y"))).toBe(false);
  });
});

describe("ManagedCloner", () => {
  let events: ManagedEvent[];
  let calls: string[][];
  beforeEach(() => {
    events = [];
    calls = [];
    rmSync(reposRoot(), { recursive: true, force: true });
  });
  afterEach(() => setGitSpawnForTests());

  const cloner = (size: number | null, code: number | null = 0) => {
    const spawn: GitSpawn = (args, opts) => {
      calls.push(args);
      opts.onStderr?.("Receiving objects:  50% (1/2)");
      const target = args.at(-1)!;
      if (code === 0) mkdirSync(path.join(target, ".git"), { recursive: true });
      return { done: Promise.resolve({ code, stderr: code === 0 ? "" : "fatal: repository not found" }), kill: () => {} };
    };
    setGitSpawnForTests(spawn);
    return new ManagedCloner({ emit: (e) => void events.push(e), registered: async () => ({ key: "0123456789abcdef0123456789abcdef", nodeId: "R_1" }), size: async () => size });
  };

  it("أكبر من 1 غيغابايت: يطلب تأكيد بدون نسخ، وبالتأكيد ينسخ", async () => {
    const c = cloner(LARGE_REPO_BYTES + 1);
    await c.start("acme/big");
    expect(events.at(-1)).toMatchObject({ state: "confirm", sizeBytes: LARGE_REPO_BYTES + 1 });
    expect(calls).toHaveLength(0);
    await c.start("acme/big", true);
    expect(calls).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ state: "done", dir: managedDir("acme/big") });
  });

  it("ينسخ بالمساعد والتقدّم، ويسجّل في الفهرس", async () => {
    const c = cloner(1000);
    await c.start("acme/api");
    expect(calls[0]).toContain("--filter=blob:none");
    expect(calls[0]![1]).toBe("credential.helper=");
    expect(events.map((e) => e.state)).toEqual(["running", "running", "done"]);
    expect(Object.values(readManaged())).toMatchObject([{ repo: "acme/api", dir: managedDir("acme/api"), nodeId: "R_1" }]);
  });

  it("فشل النسخ ينظّف المجلد ويرجع السبب", async () => {
    const c = cloner(1000, 128);
    await c.start("acme/api");
    expect(events.at(-1)).toMatchObject({ state: "failed", error: "fatal: repository not found" });
    expect(existsSync(managedDir("acme/api"))).toBe(false);
  });
});
