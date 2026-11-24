import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@seework/shared";
import { Logger, setLogger, type LogRecord } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { Session, WORKSPACE_GONE_MESSAGE } from "../src/session.js";
import { FakeAdapter } from "./fake-adapter.js";
import { gatedMerge, slowCommitHook } from "./gated-merge.js";
import { removeDirs } from "./tmp-helper.js";
import { GIT_TEST_TIMEOUT } from "./timeouts.js";

// كل اختبار: مستودع git مؤقت، ومجلد بيانات مؤقت (SEEWORK_DATA_DIR)؛ ما نلمس مجلد SeeWork ولا أي محرّك حقيقي
let dataDir: string;
let repo: string;
let logDir: string;
const servers: ServerHandle[] = [];
const sessions: Session[] = [];

const FAKE_CODEX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-codex", "fake-codex.mjs");

/** git للاختبار نفسه، بدون أي متغيرات GIT_* موروثة */
function sh(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 }).trim();
}

/** مستودع مؤقت بملفين وcommit واحد، وإعدادات محلية ثابتة (ما نلمس إعدادات المستخدم العامة) */
function makeRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "seework-ws-repo-"));
  sh(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "SeeWork Test"], ["user.email", "test@seework.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh(dir, "config", k, v);
  writeFileSync(path.join(dir, "a.txt"), "hello\nworld\n");
  writeFileSync(path.join(dir, "keep.txt"), "keep\n");
  writeFileSync(path.join(dir, ".gitignore"), "ignored/\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "init");
  return dir;
}

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-ws-data-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-ws-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
  repo = makeRepo();
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  for (const s of servers.splice(0)) await s.stop();
  setLogger(null);
  await removeDirs([dataDir, repo, logDir]);
});

async function waitFor(cond: () => boolean, what = "الشرط") {
  for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

const logRecords = () =>
  readdirSync(logDir)
    .flatMap((n) => readFileSync(path.join(logDir, n), "utf8").split("\n"))
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LogRecord);

async function boot() {
  const adapters: FakeAdapter[] = [];
  const h = await startServer({
    port: 0,
    host: "127.0.0.1",
    checkEngines: async () => [],
    createAdapter: () => {
      const a = new FakeAdapter();
      adapters.push(a);
      return a;
    },
  });
  servers.push(h);
  return { h, adapters };
}

async function connect(h: ServerHandle) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "sync"), "sync");
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  /** يرسل أمراً وينتظر أول حدث جديد من النوع المطلوب */
  const ask = async <T extends ServerEvent["type"]>(cmd: ClientCommand, t: T) => {
    const n = of(t).length;
    send(cmd);
    await waitFor(() => of(t).length > n, t);
    return of(t).at(-1)!;
  };
  const session = (id: string) => of("session").filter((e) => e.session.id === id).at(-1)!.session;
  return { ws, got, send, of, ask, session };
}

type Conn = Awaited<ReturnType<typeof connect>>;

async function startIn(c: Conn, cwd: string, isolation?: "worktree" | "direct") {
  const n = new Set(c.of("session").map((e) => e.session.id)).size;
  const errors = c.of("error").length;
  c.send({ type: "start-session", cwd, ...(isolation ? { isolation } : {}) });
  await waitFor(() => new Set(c.of("session").map((e) => e.session.id)).size > n || c.of("error").length > errors, "بدء الجلسة");
  if (c.of("error").length > errors) throw new Error(c.of("error").at(-1)!.message);
  return c.of("session").at(-1)!.session;
}

const branches = (dir: string) => sh(dir, "branch", "--format=%(refname:short)").split(/\r?\n/).filter(Boolean);
const head = (dir: string) => sh(dir, "rev-parse", "HEAD");
const status = (dir: string) => sh(dir, "status", "--porcelain");


describe("get-commands", () => {
  it("يرجع أوامر محرّك الجلسة للطالب فقط، ويشغّل المحرّك بدون رسالة", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo, "direct");
    adapters[0].commandList = [{ name: "compact", description: "تلخيص" }, { name: "oluza-remap", description: "خريطة", argumentHint: "[x]" }];
    const r = await c.ask({ type: "get-commands", sessionId: s.id }, "commands");
    expect(r.commands.map((x) => x.name)).toEqual(["compact", "oluza-remap"]);
    expect(r.error).toBeUndefined();
    expect(adapters[0].sent).toEqual([]);
  });

  it("المحرّك يفشل: يرجع آخر قائمة معروفة مع رسالة الخطأ", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo, "direct");
    adapters[0].commandList = [{ name: "compact", description: "تلخيص" }];
    await c.ask({ type: "get-commands", sessionId: s.id }, "commands");
    adapters[0].commandsError = "المحرّك ما رد";
    const r = await c.ask({ type: "get-commands", sessionId: s.id }, "commands");
    expect(r.error).toBe("المحرّك ما رد");
    expect(r.commands.map((x) => x.name)).toEqual(["compact"]);
  });

  it("تحديث من المحرّك أثناء الجلسة (سكل جديد) يوصل كل الواجهات", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo, "direct");
    adapters[0].host.onCommands!([{ name: "fresh-skill", description: "جديد" }]);
    await waitFor(() => c.of("commands").length === 1, "بث الأوامر");
    expect(c.of("commands")[0]).toMatchObject({ sessionId: s.id, commands: [{ name: "fresh-skill" }] });
  });
});

describe("get-usage", () => {
  it("اليوم والأسبوع من سجل الجلسات المنتهية، وحدود الخطة برد ثاني", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo, "direct");
    c.send({ type: "prompt", sessionId: s.id, text: "اشتغل" });
    await waitFor(() => adapters[0].sent.length === 1, "الرسالة");
    adapters[0].host.onTurnDone({ usage: { inputTokens: 400, outputTokens: 100, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.25 }, isError: false });
    await waitFor(() => c.of("turn-done").length === 1, "نهاية الدور");
    adapters[0].plan = { subscription: "max", limits: [{ label: "كل 5 ساعات", utilization: 20, resetsAt: null }] };

    const n = c.of("usage-report").length;
    c.send({ type: "get-usage", sessionId: s.id });
    await waitFor(() => c.of("usage-report").length >= n + 2, "ردّا الاستهلاك");
    const [first, second] = c.of("usage-report").slice(n);
    expect(first.today).toEqual({ turns: 1, tokens: 500, costUsd: 0.25 });
    expect(first.week).toEqual({ turns: 1, tokens: 500, costUsd: 0.25 });
    expect(first.plan).toBeUndefined();
    expect(second.plan).toEqual({ subscription: "max", limits: [{ label: "كل 5 ساعات", utilization: 20, resetsAt: null }] });
  });

  it("محرّك بدون حدود خطة: رد واحد بس", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo, "direct");
    const r = await c.ask({ type: "get-usage", sessionId: s.id }, "usage-report");
    expect(r.today).toEqual({ turns: 0, tokens: 0 });
    await new Promise((res) => setTimeout(res, 150));
    expect(c.of("usage-report")).toHaveLength(1);
  });
});

describe("/clear (clear-session)", () => {
  const clearFrom = async (c: Conn, id: string) => {
    c.send({ type: "clear-session", sessionId: id });
    await waitFor(() => new Set(c.of("session").map((e) => e.session.id)).size === 2, "الجلسة الجديدة");
    return c.of("session").map((e) => e.session).find((x) => x.id !== id)!;
  };

  it("مجلد مباشر: جلسة جديدة بنفس المجلد والمحرّك، والقديمة تبقى", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const old = await startIn(c, repo, "direct");
    const fresh = await clearFrom(c, old.id);
    expect(fresh.cwd).toBe(old.cwd);
    expect(fresh.engine).toBe(old.engine);
    expect(fresh.workspace.mode).toBe("direct");
    expect(adapters).toHaveLength(2);
    // القديمة لسا شغّالة وما انحذفت
    expect(adapters[0].closed).toBe(false);
    expect(adapters[1].closed).toBe(false);
  });

  it("نسخة مستقلة: نفس النسخة (مسارها وفرعها) بدون worktree جديد، ويعرف كل واحد إن النسخة مشتركة", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const old = await startIn(c, repo);
    const fresh = await clearFrom(c, old.id);
    expect(fresh.workspace).toMatchObject({ mode: "worktree", worktreePath: old.workspace.worktreePath, branch: old.workspace.branch, baseCommit: old.workspace.baseCommit });
    expect(fresh.cwd).toBe(old.cwd);
    // ما انعمل worktree ثاني
    expect(sh(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
    expect(branches(repo).filter((b) => b.startsWith("seework/"))).toHaveLength(1);
    await waitFor(() => c.session(old.id).workspace.sharedBy === 1 && c.session(fresh.id).workspace.sharedBy === 1, "علم المشاركة");
  });

  it("حذف إحدى الجلستين المشتركتين: النسخة تبقى بتعديلاتها بدون تأكيد، وحذف الأخيرة يسأل ثم يحذفها", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const old = await startIn(c, repo);
    writeFileSync(path.join(old.cwd, "work.txt"), "work in progress\n");
    const fresh = await clearFrom(c, old.id);

    c.send({ type: "delete-session", sessionId: old.id });
    await waitFor(() => c.of("session-deleted").length === 1, "حذف الأولى");
    expect(c.of("workspace-confirm")).toEqual([]);
    expect(existsSync(path.join(old.cwd, "work.txt"))).toBe(true);
    expect(branches(repo)).toContain(old.workspace.branch);
    await waitFor(() => c.session(fresh.id).workspace.sharedBy === undefined, "انتهاء المشاركة");

    const confirm = await c.ask({ type: "delete-session", sessionId: fresh.id }, "workspace-confirm");
    expect(confirm.files).toBe(1);
    c.send({ type: "delete-session", sessionId: fresh.id, confirmFiles: 1 });
    await waitFor(() => c.of("session-deleted").length === 2, "حذف الأخيرة");
    expect(existsSync(old.workspace.worktreePath!)).toBe(false);
    expect(branches(repo)).toEqual(["main"]);
  }, GIT_TEST_TIMEOUT);

  it("دمج أو PR والنسخة مشتركة مع جلسة تعمل (أو عندها أداة معلّقة): مرفوض بذكر الجلسة، ويشتغل بعد ما تتوقف", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const old = await startIn(c, repo);
    writeFileSync(path.join(old.cwd, "a.txt"), "hello\nchanged\n");
    const fresh = await clearFrom(c, old.id);
    // الجلسة الثانية على نفس النسخة تشتغل (المحرّك الوهمي ما يخلّص الدور)
    c.send({ type: "prompt", sessionId: fresh.id, text: "اشتغل" });
    await waitFor(() => c.of("session").filter((e) => e.session.id === fresh.id).at(-1)?.session.status === "running", "الثانية تعمل");

    const g = await gatedMerge(c, old.id);
    const rv = await c.ask({ type: "review-get", sessionId: old.id }, "review");
    expect(rv.blockers).toEqual([expect.objectContaining({ sessionId: fresh.id, status: "running" })]);
    const refused = await g.result();
    expect(refused).toMatchObject({ ok: false, message: expect.stringContaining("جلسة ثانية تشتغل على نفس النسخة") });
    const pr = await c.ask({ type: "review-pr", sessionId: old.id, base: "main", diffHash: g.diffHash }, "pr-result");
    expect(pr).toMatchObject({ ok: false, message: expect.stringContaining("جلسة ثانية") });
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).not.toContain("changed");

    c.send({ type: "delete-session", sessionId: fresh.id });
    await waitFor(() => c.of("session-deleted").length === 1, "حذف الثانية");
    expect(await g.result()).toMatchObject({ ok: true });
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toContain("changed");
  }, GIT_TEST_TIMEOUT);

  it("/clear أثناء دمج النسخة: الخادم يرفضه، وما تنشأ جلسة على نسخة بتنحذف", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    writeFileSync(path.join(s.cwd, "a.txt"), "hello merged");
    slowCommitHook(repo);
    const g = await gatedMerge(c, s.id);
    const errors = c.of("error").length;
    c.send(g.cmd);
    await waitFor(() => c.of("session").some((e) => e.session.id === s.id && e.session.workspaceOp === "merging"), "بدء الدمج");
    c.send({ type: "clear-session", sessionId: s.id });
    await waitFor(() => c.of("error").length > errors && c.of("merge-result").length > 0, "رفض /clear ونتيجة الدمج");
    expect(c.of("error").at(-1)!.message).toContain("/clear");
    expect(c.of("merge-result").at(-1)!.ok).toBe(true);
    expect(new Set(c.of("session").map((e) => e.session.id)).size).toBe(1);
  }, GIT_TEST_TIMEOUT);

  it("/clear أثناء حذف الجلسة: الخادم يرفضه، والنسخة تنحذف بدون جلسة يتيمة عليها", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    const errors = c.of("error").length;
    c.send({ type: "delete-session", sessionId: s.id });
    c.send({ type: "clear-session", sessionId: s.id });
    await waitFor(() => c.of("error").length > errors && c.of("session-deleted").length === 1, "رفض /clear والحذف");
    expect(c.of("error").at(-1)!.message).toContain("/clear");
    expect(new Set(c.of("session").map((e) => e.session.id)).size).toBe(1);
    expect(existsSync(s.workspace.worktreePath!)).toBe(false);
  }, GIT_TEST_TIMEOUT);

  it("جلسة قديمة بحالة discarded («حذف النسخة» القديم): رسالة صحيحة بدل «حُفظت ودُمجت»", async () => {
    const workspace = { mode: "worktree" as const, originalDir: repo, git: true, worktreePath: path.join(dataDir, "gone"), branch: "seework/gone", state: "discarded" as unknown as "active" };
    const s = new Session(repo, () => {}, "claude-code", new FakeAdapter(), { workspace });
    sessions.push(s);
    await expect(s.send("مرحبا")).rejects.toThrow(WORKSPACE_GONE_MESSAGE);
    await expect(s.send("مرحبا")).rejects.not.toThrow("دُمجت");
  });

  it("نسخة انتهت (اندمجت): ما يمدي /clear عليها", async () => {
    const workspace = { mode: "worktree" as const, originalDir: repo, git: true, worktreePath: path.join(dataDir, "gone"), branch: "seework/gone", state: "merged" as const };
    const s = new Session(repo, () => {}, "claude-code", new FakeAdapter(), { workspace });
    sessions.push(s);
    expect(() => s.workspaceForClear()).toThrow(/انتهت/);
  });
});
