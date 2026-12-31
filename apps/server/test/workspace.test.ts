import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { isMerged, WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@seework/shared";
import { CodexAdapter } from "../src/engines/codex.js";
import { assertBranchName, assertRepoPath, assertSafePath, assertSessionBranch, assertSha, git } from "../src/git.js";
import { Logger, setLogger, type LogRecord } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { Session, WORKSPACE_MISSING_MESSAGE } from "../src/session.js";
import { SnapshotTimeout, takeSnapshot } from "../src/snapshot.js";
import { SessionStore } from "../src/store.js";
import { createWorktree, discardWorktree, worktreesRoot } from "../src/workspace.js";
import { FakeAdapter } from "./fake-adapter.js";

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
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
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
  for (const s of sessions.splice(0)) s.close();
  for (const s of servers.splice(0)) await s.stop();
  setLogger(null);
  for (const d of [dataDir, repo, logDir]) {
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

describe("نسخة لكل جلسة (worktree)", () => {
  it("مستودع git: الجلسة تشتغل في نسخة مستقلة بفرع seework/<معرّف> داخل مجلد البيانات", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    const ws = s.workspace;
    expect(ws.mode).toBe("worktree");
    expect(ws.branch).toMatch(/^seework\/[0-9a-f]{8}$/);
    expect(ws.branch).toBe(`seework/${s.id.slice(0, 8)}`);
    expect(ws.originalDir).toBe(path.resolve(repo));
    expect(ws.baseBranch).toBe("main");
    expect(ws.baseCommit).toBe(head(repo));
    // النسخة داخل مجلد البيانات، مو داخل المشروع
    expect(ws.worktreePath!.startsWith(path.join(dataDir, "worktrees"))).toBe(true);
    expect(s.cwd).toBe(ws.worktreePath);
    expect(adapters[0].options.cwd).toBe(ws.worktreePath);
    expect(readFileSync(path.join(s.cwd, "a.txt"), "utf8")).toBe("hello\nworld\n");
    expect(branches(repo)).toContain(ws.branch);
    expect(sh(repo, "worktree", "list", "--porcelain")).toContain(path.basename(ws.worktreePath!));
    // المجلد الأصلي ما تغيّر
    expect(status(repo)).toBe("");
    expect(readdirSync(repo).sort()).toEqual([".git", ".gitignore", "a.txt", "keep.txt"]);
  });

  it("مجلد فرعي داخل المستودع: الجلسة تشتغل في نفس المجلد الفرعي داخل النسخة", async () => {
    mkdirSync(path.join(repo, "sub"));
    writeFileSync(path.join(repo, "sub", "s.txt"), "s\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "sub");
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, path.join(repo, "sub"));
    expect(s.cwd).toBe(path.join(s.workspace.worktreePath!, "sub"));
  });

  it("المجلد الأصلي فيه تعديلات غير محفوظة: فحص المجلد يرجع عددها للتنبيه", async () => {
    writeFileSync(path.join(repo, "a.txt"), "changed\n");
    writeFileSync(path.join(repo, "new.txt"), "untracked\n");
    const { h } = await boot();
    const c = await connect(h);
    const r = await c.ask({ type: "inspect-folder", path: repo }, "folder-info");
    expect(r.info).toMatchObject({ git: true, branch: "main", dirtyFiles: 2 });
    // والنسخة تبدأ من آخر commit بدونها
    const s = await startIn(c, repo);
    expect(readFileSync(path.join(s.cwd, "a.txt"), "utf8")).toBe("hello\nworld\n");
    expect(existsSync(path.join(s.cwd, "new.txt"))).toBe(false);
  });

  it("مجلد مو git: الجلسة تشتغل مباشرة فيه مع ملاحظة إن العزل غير متوفر، وما نسوي git init", async () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), "seework-ws-plain-"));
    try {
      const { h } = await boot();
      const c = await connect(h);
      const r = await c.ask({ type: "inspect-folder", path: plain }, "folder-info");
      expect(r.info.git).toBe(false);
      expect(r.info.reason).toContain("ليس مستودع git");
      const s = await startIn(c, plain);
      expect(s.workspace).toEqual({ mode: "direct", originalDir: path.resolve(plain), git: false });
      expect(s.cwd).toBe(path.resolve(plain));
      expect(existsSync(path.join(plain, ".git"))).toBe(false);
      // طلب worktree صريح على مجلد مو git يُرفض برسالة واضحة
      await expect(startIn(c, plain, "worktree")).rejects.toThrow(/لا يمكن إنشاء نسخة مستقلة/);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it("خيار «العمل مباشرة في المجلد» على مستودع git: بدون نسخة", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo, "direct");
    expect(s.workspace).toEqual({ mode: "direct", originalDir: path.resolve(repo), git: true });
    expect(branches(repo)).toEqual(["main"]);
  });
});

describe("حفظ ودمج", () => {
  it("دمج نظيف: التعديل يوصل للفرع الأصلي، والمحادثة تكمل في نفس النسخة وتندمج مرة ثانية", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    writeFileSync(path.join(s.cwd, "a.txt"), "hello\nseework\n");
    writeFileSync(path.join(s.cwd, "added.txt"), "new\n");

    const changes = await c.ask({ type: "get-changes", sessionId: s.id }, "workspace-changes");
    expect(changes.files.map((f) => [f.path, f.status]).sort()).toEqual([["a.txt", "modified"], ["added.txt", "added"]]);
    expect(changes.files.find((f) => f.path === "a.txt")).toMatchObject({ before: "hello\nworld\n", after: "hello\nseework\n" });

    const r = await c.ask({ type: "merge-workspace", sessionId: s.id, message: "تعديل من الجلسة" }, "workspace-result");
    expect(r).toMatchObject({ action: "merge", ok: true });
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("hello\nseework\n");
    expect(readFileSync(path.join(repo, "added.txt"), "utf8")).toBe("new\n");
    expect(sh(repo, "log", "-1", "--format=%s")).toBe("تعديل من الجلسة");
    expect(status(repo)).toBe("");
    // النسخة وفرعها على آخر الفرع الأصلي، والمحرّك ما انقفل
    const after = () => c.session(s.id).workspace;
    expect(after()).toMatchObject({ state: "active", baseCommit: head(repo) });
    expect(isMerged(after())).toBe(true);
    expect(head(s.cwd)).toBe(head(repo));
    expect(status(s.cwd)).toBe("");
    expect(adapters[0].closed).toBe(false);
    expect((await c.ask({ type: "get-changes", sessionId: s.id }, "workspace-changes")).files).toEqual([]);

    // الرسالة الجاية تشتغل، والتغييرات تنحسب من بعد الدمج بس
    c.send({ type: "prompt", sessionId: s.id, text: "كمّل" });
    await waitFor(() => adapters[0].sent.includes("كمّل"), "وصول الرسالة");
    expect(c.of("error")).toEqual([]);
    writeFileSync(path.join(s.cwd, "added.txt"), "new\nmore\n");
    adapters[0].host.onTurnDone({ isError: false });
    await waitFor(() => c.session(s.id).unmerged === 1, "عدد اللي ما اندمج");
    expect(isMerged(after())).toBe(false);
    const again = await c.ask({ type: "get-changes", sessionId: s.id }, "workspace-changes");
    expect(again.files.map((f) => [f.path, f.status])).toEqual([["added.txt", "modified"]]);
    expect(await c.ask({ type: "merge-workspace", sessionId: s.id, message: "الدفعة الثانية" }, "workspace-result")).toMatchObject({ ok: true });
    expect(readFileSync(path.join(repo, "added.txt"), "utf8")).toBe("new\nmore\n");
    expect(isMerged(after())).toBe(true);
    // الحذف بعد الدمج ما يسأل، وما يترك فرعاً ولا مجلداً
    await c.ask({ type: "delete-session", sessionId: s.id }, "session-deleted");
    expect(existsSync(s.workspace.worktreePath!)).toBe(false);
    expect(branches(repo)).toEqual(["main"]);
  }, 30_000);

  it("الفرع الأصلي سبق الجلسة: بعد الدمج النسخة فيها شغل الاثنين، وتغييراتها فاضية", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    writeFileSync(path.join(s.cwd, "added.txt"), "new\n");
    writeFileSync(path.join(repo, "user.txt"), "user\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "user change");
    expect(await c.ask({ type: "merge-workspace", sessionId: s.id, message: "من الجلسة" }, "workspace-result")).toMatchObject({ ok: true });
    expect(readFileSync(path.join(s.cwd, "user.txt"), "utf8")).toBe("user\n");
    expect(head(s.cwd)).toBe(head(repo));
    expect((await c.ask({ type: "get-changes", sessionId: s.id }, "workspace-changes")).files).toEqual([]);
  });

  it("جلسة اندمجت في إصدار قديم وانحذفت نسختها: أول رسالة تفتح لها نسخة جديدة بنفس المكان", async () => {
    const a = await boot();
    const c1 = await connect(a.h);
    const s = await startIn(c1, repo);
    c1.ws.close();
    await a.h.stop();
    servers.splice(servers.indexOf(a.h), 1);
    // مثل ما كان الدمج يسوي: النسخة وفرعها ينحذفون والحالة merged
    sh(repo, "worktree", "remove", "--force", s.workspace.worktreePath!);
    rmSync(path.dirname(s.workspace.worktreePath!), { recursive: true, force: true });
    sh(repo, "branch", "-D", s.workspace.branch!);
    writeFileSync(path.join(repo, "later.txt"), "later\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "later");
    const file = path.join(dataDir, "sessions", `${s.id}.json`);
    const meta = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...meta, workspace: { ...meta.workspace, state: "merged" } }));

    const b = await boot();
    const c2 = await connect(b.h);
    expect(isMerged(c2.session(s.id).workspace)).toBe(true);
    c2.send({ type: "prompt", sessionId: s.id, text: "كمّل" });
    await waitFor(() => b.adapters[0].sent.includes("كمّل"), "وصول الرسالة");
    expect(c2.session(s.id).workspace).toMatchObject({ state: "active", worktreePath: s.workspace.worktreePath, branch: s.workspace.branch, baseCommit: head(repo) });
    expect(readFileSync(path.join(s.cwd, "later.txt"), "utf8")).toBe("later\n");
    expect(c2.of("notice").some((e) => e.text.includes("فُتحت نسخة جديدة"))).toBe(true);
    expect(c2.of("error")).toEqual([]);
  });

  it("تعارض: الدمج يُلغى والمجلد الأصلي يبقى زي ما كان، والنسخة باقية", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    writeFileSync(path.join(s.cwd, "a.txt"), "hello\nfrom session\n");
    // المستخدم عدّل نفس السطر في المجلد الأصلي وحفظه
    writeFileSync(path.join(repo, "a.txt"), "hello\nfrom user\n");
    sh(repo, "commit", "-q", "-am", "user change");
    const before = head(repo);

    const r = await c.ask({ type: "merge-workspace", sessionId: s.id, message: "من الجلسة" }, "workspace-result");
    expect(r.ok).toBe(false);
    expect(r.message).toContain("تعارض");
    expect(r.message).toContain("a.txt");
    expect(r.message).toContain("وعاد المجلد الأصلي كما كان");
    expect(head(repo)).toBe(before);
    expect(status(repo)).toBe("");
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("hello\nfrom user\n");
    expect(existsSync(path.join(repo, ".git", "MERGE_HEAD"))).toBe(false);
    // النسخة وفرعها باقيين، والجلسة لسا شغّالة
    expect(existsSync(s.workspace.worktreePath!)).toBe(true);
    expect(branches(repo)).toContain(s.workspace.branch);
    expect(c.session(s.id).workspace.state).toBe("active");
  });

  it("المجلد الأصلي مو نظيف: الدمج يُرفض قبل أي تغيير", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    writeFileSync(path.join(s.cwd, "keep.txt"), "from session\n");
    writeFileSync(path.join(repo, "a.txt"), "uncommitted user work\n");
    const before = head(repo);

    const r = await c.ask({ type: "merge-workspace", sessionId: s.id, message: "من الجلسة" }, "workspace-result");
    expect(r.ok).toBe(false);
    expect(r.message).toContain("نظيف");
    expect(head(repo)).toBe(before);
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("uncommitted user work\n");
    expect(readFileSync(path.join(repo, "keep.txt"), "utf8")).toBe("keep\n");
    // ما صار commit في النسخة بعد (الشروط تتفحص قبل)
    expect(sh(repo, "rev-parse", s.workspace.branch!)).toBe(before);
  });

  it("المجلد الأصلي على فرع ثاني: الدمج يُرفض وما نغيّر الفرع", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    writeFileSync(path.join(s.cwd, "keep.txt"), "x\n");
    sh(repo, "switch", "-q", "-c", "other");
    const r = await c.ask({ type: "merge-workspace", sessionId: s.id, message: "م" }, "workspace-result");
    expect(r.ok).toBe(false);
    expect(r.message).toContain("other");
    expect(sh(repo, "branch", "--show-current")).toBe("other");
  });
});

describe("تأكيد استلام الرسالة (prompt-ack)", () => {
  it("المرسل يوصله prompt-ack بنفس clientId بعد ما توصل الرسالة للمحرّك، والنوافذ الثانية لا", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const other = await connect(h);
    const s = await startIn(c, repo);
    const ack = await c.ask({ type: "prompt", sessionId: s.id, text: "مرحبا", clientId: "m1" }, "prompt-ack");
    expect(ack).toEqual({ type: "prompt-ack", sessionId: s.id, clientId: "m1" });
    expect(adapters[0].sent).toContain("مرحبا");
    await waitFor(() => other.of("user-text").length > 0, "الرسالة في النافذة الثانية");
    expect(other.of("prompt-ack")).toEqual([]);
  });

  it("الرسالة المرفوضة: error فيه clientId وما فيه ack", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    writeFileSync(path.join(s.cwd, "a.txt"), "hello\nseework\n");
    c.send({ type: "merge-workspace", sessionId: s.id, message: "دمج" });
    const err = await c.ask({ type: "prompt", sessionId: s.id, text: "كمّل", clientId: "m2" }, "error");
    expect(err).toMatchObject({ sessionId: s.id, clientId: "m2" });
    expect(c.of("prompt-ack")).toEqual([]);
    await waitFor(() => c.of("workspace-result").length > 0, "نتيجة الدمج");
  });
});

describe("الإرسال والنسخة تُدمج أو تُحذف", () => {
  it("رسالة أثناء «حفظ ودمج»: تنرفض بخطأ واضح وما توصل للمحرّك، والحالة تنبث للواجهة", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    writeFileSync(path.join(s.cwd, "a.txt"), "hello\nseework\n");
    const errors = c.of("error").length;

    // ورا بعض على نفس الاتصال: الخادم يبدأ الدمج قبل ما يوصل للرسالة
    c.send({ type: "merge-workspace", sessionId: s.id, message: "دمج" });
    c.send({ type: "prompt", sessionId: s.id, text: "وأضف اختبار لهذا" });
    await waitFor(() => c.of("workspace-result").length > 0, "نتيجة الدمج");
    await waitFor(() => c.of("error").length > errors, "رفض الرسالة");

    expect(c.of("workspace-result").at(-1)).toMatchObject({ action: "merge", ok: true });
    expect(c.of("error").at(-1)!.message).toContain("جارٍ حفظ النسخة ودمجها");
    expect(adapters[0].sent).not.toContain("وأضف اختبار لهذا");
    const ops = c.of("session").filter((e) => e.session.id === s.id).map((e) => e.session.workspaceOp);
    expect(ops).toContain("merging");
    expect(c.session(s.id).workspaceOp).toBeUndefined();
  });

  it("رسالة أثناء حذف الجلسة: تنرفض، وبعد ما يرجع طلب التأكيد تنفك الحالة", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    writeFileSync(path.join(s.cwd, "added.txt"), "new\n");
    const errors = c.of("error").length;

    c.send({ type: "delete-session", sessionId: s.id });
    c.send({ type: "prompt", sessionId: s.id, text: "كمّل" });
    await waitFor(() => c.of("workspace-confirm").length > 0, "طلب التأكيد");
    await waitFor(() => c.of("error").length > errors, "رفض الرسالة");

    expect(adapters[0].sent).toEqual([]);
    // طلب التأكيد ما لمس شي: النسخة باقية والجلسة ترجع تقبل رسائل
    expect(existsSync(s.workspace.worktreePath!)).toBe(true);
    await waitFor(() => c.session(s.id).workspaceOp === undefined, "انتهاء العملية");
    c.send({ type: "prompt", sessionId: s.id, text: "كمّل" });
    await waitFor(() => adapters[0].sent.includes("كمّل"), "وصول الرسالة بعد العملية");
  }, 20_000);
});

describe("حذف الجلسة", () => {
  const sessionFiles = (id: string) => [`${id}.json`, `${id}.jsonl`].map((f) => path.join(dataDir, "sessions", f));
  const uploads = (id: string) => path.join(dataDir, "uploads", id);

  it("تغييرات غير مدموجة: يحتاج تأكيداً بعدد الملفات، وبعده تنحذف النسخة والفرع وملفات الجلسة كلها", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    mkdirSync(uploads(s.id), { recursive: true });
    writeFileSync(path.join(uploads(s.id), "x.png"), "x");
    writeFileSync(path.join(s.cwd, "a.txt"), "changed\n");
    writeFileSync(path.join(s.cwd, "b.txt"), "new\n");
    c.send({ type: "prompt", sessionId: s.id, text: "سجّل" });
    await waitFor(() => sessionFiles(s.id).every((f) => existsSync(f)), "ملفات الجلسة");
    await waitFor(() => adapters[0].sent.length === 1, "وصول الرسالة");
    adapters[0].host.onTurnDone({ isError: false });
    await waitFor(() => c.session(s.id).status === "idle", "انتهاء الدور");

    const ask1 = await c.ask({ type: "delete-session", sessionId: s.id }, "workspace-confirm");
    expect(ask1).toMatchObject({ action: "delete", files: 2 });
    // طلب التأكيد ما حذف شي ولا أوقف الوكيل
    expect(existsSync(s.workspace.worktreePath!)).toBe(true);
    expect(sessionFiles(s.id).every((f) => existsSync(f))).toBe(true);
    expect(adapters[0].closed).toBe(false);
    // عدد غلط = ما تأكّد على نفس الشي
    const ask2 = await c.ask({ type: "delete-session", sessionId: s.id, confirmFiles: 1 }, "workspace-confirm");
    expect(ask2.files).toBe(2);
    expect(existsSync(s.workspace.worktreePath!)).toBe(true);

    c.send({ type: "delete-session", sessionId: s.id, confirmFiles: 2 });
    await waitFor(() => c.of("session-deleted").length === 1, "حذف الجلسة");
    expect(adapters[0].closed).toBe(true);
    // ما يبقى شي: لا worktree ولا فرع ولا ملفات جلسة ولا مرفقات
    expect(existsSync(s.workspace.worktreePath!)).toBe(false);
    expect(branches(repo)).toEqual(["main"]);
    expect(sh(repo, "worktree", "list", "--porcelain")).not.toContain(s.workspace.branch!);
    expect(readdirSync(path.join(dataDir, "sessions"))).toEqual([]);
    expect(existsSync(uploads(s.id))).toBe(false);
    // المجلد الأصلي ما تأثر
    expect(status(repo)).toBe("");
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("hello\nworld\n");
  }, 20_000);

  it("بدون تعديلات: تنحذف مباشرة بدون تأكيد، ومعها النسخة والفرع", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    c.send({ type: "delete-session", sessionId: s.id });
    await waitFor(() => c.of("session-deleted").length === 1, "حذف الجلسة");
    expect(c.of("workspace-confirm")).toEqual([]);
    expect(existsSync(s.workspace.worktreePath!)).toBe(false);
    expect(branches(repo)).toEqual(["main"]);
    expect(readdirSync(path.join(dataDir, "sessions"))).toEqual([]);
  });

  it("جلسة شغّالة: يوقف الوكيل بدل ما يرفض، ويحذف كل شي", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    c.send({ type: "prompt", sessionId: s.id, text: "اشتغل" });
    await waitFor(() => adapters[0].sent.length === 1, "وصول الرسالة");
    await waitFor(() => c.session(s.id).status === "running", "تشغيل");

    c.send({ type: "delete-session", sessionId: s.id });
    await waitFor(() => c.of("session-deleted").length === 1, "حذف الجلسة الشغّالة");
    expect(adapters[0].closed).toBe(true);
    expect(existsSync(s.workspace.worktreePath!)).toBe(false);
    expect(branches(repo)).toEqual(["main"]);
    expect(readdirSync(path.join(dataDir, "sessions"))).toEqual([]);
  });

  it("جلسة مجلد مباشر (بدون نسخة): تنحذف ملفاتها والمجلد ما يتأثر", async () => {
    const { h } = await boot();
    const c = await connect(h);
    c.send({ type: "start-session", cwd: repo, engine: "claude-code", isolation: "direct" });
    await waitFor(() => c.of("session").length > 0, "الجلسة");
    const id = c.of("session")[0].session.id;
    writeFileSync(path.join(repo, "mine.txt"), "mine\n");
    c.send({ type: "delete-session", sessionId: id });
    await waitFor(() => c.of("session-deleted").length === 1, "حذف الجلسة");
    expect(c.of("workspace-confirm")).toEqual([]);
    expect(readdirSync(path.join(dataDir, "sessions"))).toEqual([]);
    expect(readFileSync(path.join(repo, "mine.txt"), "utf8")).toBe("mine\n");
    expect(branches(repo)).toEqual(["main"]);
  });

  it("فشل حذف النسخة: الجلسة تبقى (ملفاتها ما انحذفت) ومقفلة، وإعادة الحذف تكمّل", async () => {
    const { h, adapters } = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo);
    c.send({ type: "prompt", sessionId: s.id, text: "سجّل" });
    await waitFor(() => sessionFiles(s.id).every((f) => existsSync(f)), "ملفات الجلسة");
    // نخرّب مسار المستودع الأصلي مؤقتاً حتى يفشل git worktree remove
    const moved = `${repo}-moved`;
    renameSync(repo, moved);
    const errors = c.of("error").length;
    c.send({ type: "delete-session", sessionId: s.id });
    await waitFor(() => c.of("error").length > errors, "خطأ الحذف");
    expect(c.of("session-deleted")).toEqual([]);
    expect(sessionFiles(s.id).every((f) => existsSync(f))).toBe(true);
    expect(c.session(s.id).workspaceOp).toBeUndefined();
    // الجلسة مقفلة: ما تقبل رسائل لوكيل ميت
    c.send({ type: "prompt", sessionId: s.id, text: "هلا" });
    await waitFor(() => c.of("error").length > errors + 1, "رفض الرسالة");
    expect(adapters[0].sent).toEqual(["سجّل"]);

    renameSync(moved, repo);
    c.send({ type: "delete-session", sessionId: s.id });
    await waitFor(() => c.of("session-deleted").length === 1, "إعادة الحذف");
    expect(existsSync(s.workspace.worktreePath!)).toBe(false);
    expect(branches(repo)).toEqual(["main"]);
    expect(readdirSync(path.join(dataDir, "sessions"))).toEqual([]);
  }, 20_000);
});

describe("حفظ معلومات النسخة", () => {
  it("تنحفظ مع الجلسة وترجع بعد إعادة التشغيل؛ ولو انحذفت النسخة من برا: الجلسة تنعرض مفقودة وما تشتغل", async () => {
    const a = await boot();
    const c1 = await connect(a.h);
    const s = await startIn(c1, repo);
    c1.ws.close();
    await a.h.stop();
    servers.splice(servers.indexOf(a.h), 1);

    const meta = new SessionStore(path.join(dataDir, "sessions")).listMeta()[0];
    expect(meta.workspace).toMatchObject({ mode: "worktree", branch: s.workspace.branch, worktreePath: s.workspace.worktreePath, baseCommit: s.workspace.baseCommit, originalDir: path.resolve(repo), state: "active" });

    // بعد إعادة التشغيل والنسخة موجودة: ترجع عادي
    const b = await boot();
    const c2 = await connect(b.h);
    expect(c2.session(s.id).workspace.missing).toBeUndefined();
    c2.ws.close();
    await b.h.stop();
    servers.splice(servers.indexOf(b.h), 1);

    // المستخدم حذف مجلد النسخة بنفسه
    rmSync(s.workspace.worktreePath!, { recursive: true, force: true });
    const d = await boot();
    const c3 = await connect(d.h);
    const restored = c3.session(s.id);
    expect(restored.workspace).toMatchObject({ mode: "worktree", missing: true });
    c3.send({ type: "prompt", sessionId: s.id, text: "مرحبا" });
    await waitFor(() => c3.of("error").length > 0, "رفض الرسالة");
    expect(c3.of("error").at(-1)!.message).toBe(WORKSPACE_MISSING_MESSAGE);
    expect(d.adapters[0].sent).toEqual([]);
    expect(logRecords().some((r) => r.level === "warn" && r.msg.startsWith("نسخة الجلسة مفقودة"))).toBe(true);
  });
});

describe("لقطة قبل وبعد أوامر shell", () => {
  /** جلسة مباشرة على المستودع المؤقت بمحرّك وهمي */
  function directSession() {
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const s = new Session(repo, (e) => events.push(e), "claude-code", adapter, { workspace: { mode: "direct", originalDir: repo, git: true } });
    sessions.push(s);
    const of = <T extends ServerEvent["type"]>(t: T) => events.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
    return { s, adapter, of };
  }

  it("تعديل وإنشاء وحذف ملف تنكشف، والتراجع يرجّعها كلها، وindex المستخدم وفروعه ما تتغير", async () => {
    // ملف مضاف للـ index (staged) قبل الأمر: لازم يبقى بعد كل شي
    writeFileSync(path.join(repo, "staged.txt"), "staged\n");
    sh(repo, "add", "staged.txt");
    const indexFile = path.join(repo, ".git", "index");
    const indexBefore = readFileSync(indexFile);
    const statusBefore = status(repo);
    const refsBefore = sh(repo, "show-ref");

    const { s, adapter, of } = directSession();
    const decision = adapter.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "سكربت يعدّل الملفات" }, callId: "toolu_1", signal: new AbortController().signal });
    await waitFor(() => of("tool-request").length === 1, "طلب الأمر");
    await s.approve(of("tool-request")[0].request.id);
    expect(await decision).toMatchObject({ approved: true });

    // "الأمر" نفسه
    writeFileSync(path.join(repo, "a.txt"), "hello\nchanged by shell\n");
    writeFileSync(path.join(repo, "created.txt"), "created\n");
    rmSync(path.join(repo, "keep.txt"));
    // ملف متجاهل: ما يظهر (والبطاقة تنبّه عنه)
    mkdirSync(path.join(repo, "ignored"));
    writeFileSync(path.join(repo, "ignored", "x.log"), "log\n");
    adapter.host.onToolDone("toolu_1");
    await waitFor(() => of("shell-changes").length === 1, "بطاقة التغييرات");

    const card = of("shell-changes")[0];
    expect(card).toMatchObject({ note: "changed", command: "سكربت يعدّل الملفات" });
    expect(card.files.map((f) => [f.path, f.status]).sort()).toEqual([
      ["a.txt", "modified"],
      ["created.txt", "added"],
      ["keep.txt", "deleted"],
    ]);
    expect(card.files.find((f) => f.path === "a.txt")).toMatchObject({ before: "hello\nworld\n", after: "hello\nchanged by shell\n" });
    // index المستخدم وفروعه ما تغيّرت
    expect(readFileSync(indexFile).equals(indexBefore)).toBe(true);
    expect(sh(repo, "show-ref")).toBe(refsBefore);

    await s.undoShell(card.id);
    await waitFor(() => of("shell-undone").length === 1, "التراجع");
    expect(of("shell-undone")[0]).toMatchObject({ ok: true });
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("hello\nworld\n");
    expect(readFileSync(path.join(repo, "keep.txt"), "utf8")).toBe("keep\n");
    expect(existsSync(path.join(repo, "created.txt"))).toBe(false);
    expect(existsSync(path.join(repo, "ignored", "x.log"))).toBe(true);
    expect(readFileSync(indexFile).equals(indexBefore)).toBe(true);
    expect(status(repo)).toBe(statusBefore);
    // ما نتراجع مرتين
    await expect(s.undoShell(card.id)).rejects.toThrow(/من قبل/);
  });

  it("أمر ما غيّر شي: ما في بطاقة", async () => {
    const { s, adapter, of } = directSession();
    void adapter.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "node build.js" }, callId: "c1", signal: new AbortController().signal });
    await waitFor(() => of("tool-request").length === 1, "طلب الأمر");
    await s.approve(of("tool-request")[0].request.id);
    adapter.host.onToolDone("c1");
    await waitFor(() => logRecords().some((r) => r.msg === "مقارنة الملفات بعد أمر shell"), "المقارنة");
    expect(of("shell-changes")).toEqual([]);
  });

  it("مجلد مو git وأمر يقرأ بس (Test-Path، ls): ما في لقطة ولا بطاقة «تغييرات غير معروفة»", async () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), "seework-ws-plain-"));
    try {
      const events: ServerEvent[] = [];
      const adapter = new FakeAdapter();
      const s = new Session(plain, (e) => events.push(e), "claude-code", adapter, { workspace: { mode: "direct", originalDir: plain, git: false } });
      sessions.push(s);
      const reqs = () => events.filter((e): e is Extract<ServerEvent, { type: "tool-request" }> => e.type === "tool-request");
      for (const [i, command] of ["Test-Path x.txt", "ls -la 2>/dev/null | head"].entries()) {
        void adapter.host.requestApproval({ kind: "tool", tool: "PowerShell", input: { command }, callId: `r${i}`, signal: new AbortController().signal });
        await waitFor(() => reqs().length === i + 1, "طلب الأمر");
        await s.approve(reqs()[i].request.id);
        adapter.host.onToolDone(`r${i}`);
      }
      await new Promise((r) => setTimeout(r, 50));
      expect(events.filter((e) => e.type === "shell-changes")).toEqual([]);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it("مجلد مو git: البطاقة تذكر إن المقارنة غير متوفرة", async () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), "seework-ws-plain-"));
    try {
      const events: ServerEvent[] = [];
      const adapter = new FakeAdapter();
      const s = new Session(plain, (e) => events.push(e), "claude-code", adapter, { workspace: { mode: "direct", originalDir: plain, git: false } });
      sessions.push(s);
      void adapter.host.requestApproval({ kind: "tool", tool: "PowerShell", input: { command: "Set-Content x.txt 1" }, callId: "c1", signal: new AbortController().signal });
      await waitFor(() => events.some((e) => e.type === "tool-request"), "طلب الأمر");
      await s.approve((events.find((e) => e.type === "tool-request") as Extract<ServerEvent, { type: "tool-request" }>).request.id);
      adapter.host.onToolDone("c1");
      await waitFor(() => events.some((e) => e.type === "shell-changes"), "البطاقة");
      expect(events.find((e) => e.type === "shell-changes")).toMatchObject({ note: "not-git", files: [] });
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it("لقطة تتجاوز المهلة: SnapshotTimeout (والجلسة تتجاوز المقارنة)", async () => {
    await expect(takeSnapshot(repo, 1)).rejects.toBeInstanceOf(SnapshotTimeout);
    // ما يبقى index مؤقت في مجلد البيانات
    await new Promise((r) => setTimeout(r, 300));
    expect(readdirSync(path.join(dataDir, "tmp")).filter((n) => !n.endsWith(".lock"))).toEqual([]);
  });

  it("Codex يعدّل ملفاً بأمر shell داخل نسخة الجلسة: بطاقة بالـ diff الصحيح والتراجع يرجّعه", async () => {
    const { workspace, cwd } = await createWorktree(repo, randomUUID().replace(/-/g, "").slice(0, 8));
    const fakeLog = path.join(dataDir, "fake-codex.jsonl");
    const adapter = new CodexAdapter({ launchSpec: () => ({ file: process.execPath, args: [FAKE_CODEX, fakeLog] }) });
    const events: ServerEvent[] = [];
    const s = new Session(cwd, (e) => events.push(e), "codex", adapter, { workspace });
    sessions.push(s);
    const of = <T extends ServerEvent["type"]>(t: T) => events.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
    await s.send("scenario:command:write");
    await waitFor(() => of("tool-request").length === 1, "طلب الأمر");
    await s.approve(of("tool-request")[0].request.id);
    await waitFor(() => of("shell-changes").length === 1, "بطاقة التغييرات");
    const card = of("shell-changes")[0];
    expect(card.files).toEqual([{ path: "a.txt", status: "modified", before: "hello\nworld\n", after: "hello\nfrom shell\n" }]);
    // المجلد الأصلي ما تغيّر
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("hello\nworld\n");

    await s.undoShell(card.id);
    await waitFor(() => of("shell-undone").length === 1, "التراجع");
    expect(readFileSync(path.join(cwd, "a.txt"), "utf8")).toBe("hello\nworld\n");
    // الحذف مباشرة بعد الإغلاق: عملية codex لسا ماسكة المجلد لحظات، والحذف ينتظرها بدون ما يفشل
    s.close();
    await discardWorktree(workspace);
    expect(existsSync(workspace.worktreePath!)).toBe(false);
  });
});

describe("التحقق من المدخلات الخطرة", () => {
  it("أسماء فروع ومسارات فيها رموز خطرة تُرفض", () => {
    for (const b of ["seework/../x", "seework/abc; rm", "seework/ABCDEF12", "-f", "seework/1234567", "seework/12345678 ", "main"]) expect(() => assertSessionBranch(b)).toThrow();
    expect(assertSessionBranch("seework/0a1b2c3d")).toBe("seework/0a1b2c3d");
    for (const b of ["--force", "a b", "a..b", "x~1", "x^", "a:b", "a\\b", "x.lock", "@{-1}x@{"]) expect(() => assertBranchName(b)).toThrow();
    expect(assertBranchName("feature/x-1")).toBe("feature/x-1");
    for (const p of ["-rf", "relative/dir", "C:\\x\ny"]) expect(() => assertSafePath(p)).toThrow();
    for (const p of ["../x", "a/../../b", "", "x\0y"]) expect(() => assertRepoPath(p)).toThrow();
    for (const s of ["HEAD", "abc", "--all", "0".repeat(39)]) expect(() => assertSha(s)).toThrow();
  });

  it("git نفسه يرفض أي وسيط فيه سطر جديد أو NUL قبل التشغيل", async () => {
    await expect(git(["log", "--format=%s\n--exec=x"], { cwd: repo })).rejects.toThrow("وسيط git غير صالح");
    await expect(git(["log", "a\0b"], { cwd: repo })).rejects.toThrow("وسيط git غير صالح");
  });

  it("معرّف قصير غير صالح ما ينشئ نسخة، ومسار نسخة محفوظ خارج مجلد worktrees ما يُحذف", async () => {
    await expect(createWorktree(repo, "../../evil")).rejects.toThrow("اسم فرع غير صالح");
    await expect(createWorktree(repo, "ABCDEF12")).rejects.toThrow("اسم فرع غير صالح");
    expect(branches(repo)).toEqual(["main"]);
    // ملف جلسة متلاعب فيه: يحاول يحذف مجلد المستخدم الأصلي
    const evil = { mode: "worktree" as const, originalDir: repo, git: true, worktreePath: repo, branch: "seework/0a1b2c3d", baseCommit: head(repo), baseBranch: "main", state: "active" as const };
    await expect(discardWorktree(evil)).rejects.toThrow("مسار النسخة غير صالح");
    await expect(discardWorktree({ ...evil, worktreePath: path.join(worktreesRoot(), "..", "x", "y") })).rejects.toThrow("مسار النسخة غير صالح");
    expect(existsSync(path.join(repo, "a.txt"))).toBe(true);
  });
});
