import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent, type WorkspaceInfo } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { PrError, cleanPrText, errorLines, githubRepoOf, prTarget, runGh, suggestBody, suggestTitle, type GhResult, type GhRunner } from "../src/pr.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let logDir: string;
let repo: string;
let origin: string;
const servers: ServerHandle[] = [];

function sh(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** مستودع بـ commit واحد، وorigin = مستودع bare محلي (الرفع يصير فعلاً بدون شبكة) */
function makeRepo() {
  origin = mkdtempSync(path.join(os.tmpdir(), "seework-pr-origin-"));
  sh(origin, "init", "-q", "--bare", "-b", "main");
  repo = mkdtempSync(path.join(os.tmpdir(), "seework-pr-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "SeeWork Test"], ["user.email", "test@seework.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh(repo, "config", k, v);
  writeFileSync(path.join(repo, "a.txt"), "hello\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
  sh(repo, "remote", "add", "origin", origin);
  sh(repo, "push", "-q", "origin", "main");
}

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-pr-data-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-pr-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
  makeRepo();
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  setLogger(null);
  for (const d of [dataDir, logDir, repo, origin]) {
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(d, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }
});

async function waitFor(cond: () => boolean, what = "الشرط") {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

interface GhCall {
  args: string[];
  input?: string;
}
/** gh وهمي: يسجّل الاستدعاءات ويرد حسب أول وسيطين */
function fakeGh(over: Partial<Record<"version" | "auth" | "view" | "create", GhResult>> = {}) {
  const calls: GhCall[] = [];
  const ok = (stdout = ""): GhResult => ({ code: 0, stdout, stderr: "" });
  const gh: GhRunner = async (args, opts) => {
    calls.push({ args: [...args], ...(opts.input !== undefined ? { input: opts.input } : {}) });
    if (args[0] === "--version") return over.version ?? ok("gh version 2.60.0");
    if (args[0] === "auth") return over.auth ?? ok();
    if (args[0] === "repo") return over.view ?? ok(JSON.stringify({ nameWithOwner: "acme/app", defaultBranchRef: { name: "main" } }));
    if (args[0] === "pr") return over.create ?? ok("https://github.com/acme/app/pull/7\n");
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  return { gh, calls };
}

async function boot(gh: GhRunner) {
  const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], createAdapter: () => new FakeAdapter(), gh });
  servers.push(h);
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const ask = async <T extends ServerEvent["type"]>(cmd: ClientCommand, t: T) => {
    const n = of(t).length;
    send(cmd);
    await waitFor(() => of(t).length > n, t);
    return of(t).at(-1)!;
  };
  send({ type: "start-session", cwd: repo, isolation: "worktree" });
  await waitFor(() => of("session").length > 0, "الجلسة");
  const info = of("session")[0]!.session;
  return { ws, got, send, of, ask, id: info.id, ws_: info.workspace! };
}

describe("طلب دمج (PR) من SeeWork بأداة gh", () => {
  it("تجهيز بلا أي تغيير، ثم بعد التأكيد: commit بالعنوان، push لفرع الجلسة، وgh pr create بالوصف المعدّل", async () => {
    const { gh, calls } = fakeGh();
    const c = await boot(gh);
    const wt = c.ws_.worktreePath!;
    writeFileSync(path.join(wt, "b.txt"), "new\n");

    const draft = await c.ask({ type: "prepare-pr", sessionId: c.id }, "pr-draft");
    expect(draft).toMatchObject({ repo: "acme/app", head: c.ws_.branch, base: "main", branch: c.ws_.branch, files: 1, title: `Changes from ${c.ws_.branch}` });
    expect(draft.body).toContain("- `b.txt` (added)");
    // التجهيز ما يغيّر شي: لا commit ولا push ولا طلب
    expect(sh(wt, "status", "--porcelain")).toContain("b.txt");
    expect(sh(origin, "branch", "--list", c.ws_.branch!)).toBe("");
    expect(calls.map((x) => x.args.slice(0, 2).join(" "))).toEqual(["--version", "auth status", "repo view"]);

    const wrong = await c.ask({ type: "create-pr", sessionId: c.id, draftId: "old", title: "x", body: "" }, "pr-result");
    expect(wrong).toMatchObject({ ok: false, error: expect.stringContaining("انتهى هذا التأكيد") });
    const empty = await c.ask({ type: "create-pr", sessionId: c.id, draftId: draft.draftId, title: "  ", body: "" }, "pr-result");
    expect(empty).toMatchObject({ ok: false, error: expect.stringContaining("عنوان") });

    const done = await c.ask({ type: "create-pr", sessionId: c.id, draftId: draft.draftId, title: "Add b.txt", body: "My edited description" }, "pr-result");
    expect(done).toEqual({ type: "pr-result", sessionId: c.id, ok: true, url: "https://github.com/acme/app/pull/7" });
    expect(sh(wt, "log", "-1", "--format=%s")).toBe("Add b.txt");
    expect(sh(origin, "rev-parse", `refs/heads/${c.ws_.branch}`)).toBe(sh(wt, "rev-parse", "HEAD"));
    const create = calls.find((x) => x.args[0] === "pr")!;
    expect(create.args).toEqual(["pr", "create", "--repo", "acme/app", "--base", "main", "--head", c.ws_.branch, "--title", "Add b.txt", "--body-file", "-"]);
    expect(create.input).toBe("My edited description");
    await waitFor(() => c.of("session").some((e) => e.session.id === c.id && e.session.workspace?.pr?.url === "https://github.com/acme/app/pull/7"), "رابط الطلب في الجلسة");
    // مجلد المستخدم الأصلي ما تغيّر
    expect(sh(repo, "status", "--porcelain")).toBe("");
    // التأكيد يُستخدم مرة وحدة
    const again = await c.ask({ type: "create-pr", sessionId: c.id, draftId: draft.draftId, title: "Add b.txt", body: "" }, "pr-result");
    expect(again.ok).toBe(false);
    c.ws.close();
  });

  it("gh مو مثبّت أو مو مسجّل أو المستودع مو على GitHub: رسالة واضحة بدون أي تغيير", async () => {
    const missing = fakeGh({ version: { code: -1, stdout: "", stderr: "" } });
    const c = await boot(missing.gh);
    expect((await c.ask({ type: "prepare-pr", sessionId: c.id }, "pr-result")).error).toMatch(/GitHub CLI \(gh\) غير مثبّتة/);
    c.ws.close();
    const noAuth = fakeGh({ auth: { code: 1, stdout: "", stderr: "not logged in" } });
    const c2 = await boot(noAuth.gh);
    expect((await c2.ask({ type: "prepare-pr", sessionId: c2.id }, "pr-result")).error).toMatch(/gh auth login/);
    expect(noAuth.calls.some((x) => x.args[0] === "pr")).toBe(false);
    c2.ws.close();
  });

  it("فشل الرفع: التجهيز يبقى صالح لإعادة المحاولة، وما يفتح طلب", async () => {
    const { gh, calls } = fakeGh();
    const c = await boot(gh);
    writeFileSync(path.join(c.ws_.worktreePath!, "b.txt"), "new\n");
    const draft = await c.ask({ type: "prepare-pr", sessionId: c.id }, "pr-draft");
    sh(repo, "remote", "set-url", "origin", path.join(os.tmpdir(), "seework-pr-no-such-origin"));
    const failed = await c.ask({ type: "create-pr", sessionId: c.id, draftId: draft.draftId, title: "T", body: "" }, "pr-result");
    expect(failed).toMatchObject({ ok: false, error: expect.stringContaining("تعذّر رفع الفرع") });
    expect(calls.some((x) => x.args[0] === "pr")).toBe(false);
    sh(repo, "remote", "set-url", "origin", origin);
    expect((await c.ask({ type: "create-pr", sessionId: c.id, draftId: draft.draftId, title: "T", body: "" }, "pr-result")).ok).toBe(true);
    c.ws.close();
  });

  it("طلب مفتوح من قبل لنفس الفرع: نرجّع رابطه", async () => {
    const { gh } = fakeGh({ create: { code: 1, stdout: "", stderr: 'a pull request for branch "seework/x" into branch "main" already exists:\nhttps://github.com/acme/app/pull/3\n' } });
    const c = await boot(gh);
    writeFileSync(path.join(c.ws_.worktreePath!, "b.txt"), "new\n");
    const draft = await c.ask({ type: "prepare-pr", sessionId: c.id }, "pr-draft");
    expect(await c.ask({ type: "create-pr", sessionId: c.id, draftId: draft.draftId, title: "T", body: "" }, "pr-result")).toMatchObject({ ok: true, existed: true, url: "https://github.com/acme/app/pull/3" });
    c.ws.close();
  });
});

describe("أدوات طلب الدمج", () => {
  it("fork: الفرع ينرفع لنسخة المستخدم والرأس owner:branch", async () => {
    sh(repo, "remote", "set-url", "origin", "git@github.com:me/app.git");
    const { gh } = fakeGh();
    const ws = { mode: "worktree", originalDir: repo, git: true, worktreePath: repo, branch: "seework/abcd1234", baseCommit: "0".repeat(40), baseBranch: null, state: "active" } as WorkspaceInfo;
    expect(await prTarget(ws, gh)).toEqual({ repo: "acme/app", head: "me:seework/abcd1234", base: "main" });
    await expect(prTarget({ ...ws, mode: "direct" }, gh)).rejects.toThrow(PrError);
  });

  it("المستودع من الرابط، والعنوان والوصف المقترحين، وتنظيف الأخطاء من بيانات الدخول", () => {
    expect(githubRepoOf("https://github.com/acme/app.git")).toBe("acme/app");
    expect(githubRepoOf("git@github.com:acme/app")).toBe("acme/app");
    expect(githubRepoOf("https://gitlab.com/acme/app")).toBeNull();
    expect(suggestTitle("  \nFix the login button\nmore", "seework/1")).toBe("Fix the login button");
    expect(suggestTitle("x".repeat(100), "b")).toHaveLength(72);
    expect(suggestTitle(undefined, "seework/1")).toBe("Changes from seework/1");
    const body = suggestBody(Array.from({ length: 32 }, (_, i) => ({ path: `f${i}`, status: "modified" as const })));
    expect(body).toContain("- …and 2 more");
    expect(body).toContain("Opened from SeeWork.");
    expect(errorLines("fatal: https://user:ghp_secret@github.com/a/b denied\nline2")).toBe("fatal: https://github.com/a/b denied / line2");
    expect(cleanPrText(" a\n b ", "x\r\ny")).toEqual({ title: "a b", body: "x\ny" });
    expect(() => cleanPrText("t".repeat(300), "")).toThrow(PrError);
  });

  it("gh الحقيقي: لو مو موجود في PATH يرجع -1 بدون ما يرمي", async () => {
    const saved = { PATH: process.env.PATH, Path: process.env.Path };
    process.env.PATH = logDir;
    delete process.env.Path;
    try {
      expect((await runGh(["--version"], { cwd: logDir })).code).toBe(-1);
    } finally {
      process.env.PATH = saved.PATH;
      if (saved.Path !== undefined) process.env.Path = saved.Path;
    }
  });
});
