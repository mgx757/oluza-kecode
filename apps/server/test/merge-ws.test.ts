import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent, type SessionInfo } from "@kecode/shared";
import { readActivity } from "../src/activity.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";
import { gatedMerge } from "./gated-merge.js";
import { removeDirs } from "./tmp-helper.js";

vi.setConfig({ testTimeout: 120_000 });

let dataDir: string;
let repo: string;
const servers: ServerHandle[] = [];
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const lf = (s: string) => s.replace(/\r\n/g, "\n");

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-mergews-data-"));
  process.env.KECODE_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "kecode-mergews-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "T"], ["user.email", "t@kecode.local"], ["commit.gpgsign", "false"]]) sh(repo, "config", k, v);
  writeFileSync(path.join(repo, "a.txt"), "one\ntwo\nthree\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
  sh(repo, "branch", "release");
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  await removeDirs([dataDir, repo]);
});

async function waitFor(cond: () => boolean, what: string, ms = 30_000) {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

async function boot() {
  const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], createAdapter: () => new FakeAdapter() });
  servers.push(h);
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "sync"), "sync");
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const ask = async <T extends ServerEvent["type"]>(cmd: ClientCommand, t: T) => {
    const n = of(t).length;
    ws.send(JSON.stringify(cmd));
    await waitFor(() => of(t).length > n, t);
    return of(t).at(-1)!;
  };
  const send = (c: ClientCommand) => ws.send(JSON.stringify(c));
  const start = async (): Promise<SessionInfo> => {
    const known = new Set(of("session").map((e) => e.session.id));
    send({ type: "start-session", cwd: repo, isolation: "worktree" });
    await waitFor(() => of("session").some((e) => !known.has(e.session.id)), "جلسة جديدة");
    return of("session").find((e) => !known.has(e.session.id))!.session;
  };
  const review = (sessionId: string) => ask({ type: "review-get", sessionId }, "review");
  const merge = (cmd: ClientCommand) => ask(cmd, "merge-result");
  /** فحوص المشروع: إلزامي ينجح دائماً (أو يفشل) */
  const setChecks = (ok = true) => ask({ type: "review-checks-save", path: repo, checks: [{ id: "c1", command: ok ? "git --version" : "git not-a-real-command", required: true }] }, "review-checks");
  const runChecks = async (sessionId: string, type: "review-run-checks" | "merge-run-checks" = "review-run-checks") => {
    const count = (e: Extract<ServerEvent, { type: "review" }>) => (type === "review-run-checks" ? e.runs.length : (e.mergeState?.runs.length ?? 0));
    const had = count(await review(sessionId));
    const n = of("review").length;
    send({ type, sessionId } as ClientCommand);
    await waitFor(() => of("review").slice(n).some((e) => e.sessionId === sessionId && !e.running && !e.mergeState?.running && count(e) > had), "انتهاء الفحوص", 60_000);
  };
  const approve = async (sessionId: string) => {
    const rv = await review(sessionId);
    await ask({ type: "review-decide", sessionId, decision: "approved", note: "تمام", diffHash: rv.diffHash! }, "review");
    return (await review(sessionId)).diffHash!;
  };
  return { ask, of, send, start, review, merge, setChecks, runChecks, approve };
}

describe("ما فيه دمج ولا دفع بدون بوابة المراجعة", () => {
  it("الخادم يرفض أوامر «حفظ ودمج» و«Pull request» القديمة ولا يغيّر شي", async () => {
    const c = await boot();
    const s = await c.start();
    writeFileSync(path.join(s.workspace.worktreePath!, "b.txt"), "b\n");
    const before = sh(repo, "rev-parse", "HEAD");
    for (const type of ["merge-workspace", "create-pr"]) {
      const n = c.of("error").length;
      c.send({ type, sessionId: s.id, message: "x", title: "x" } as unknown as ClientCommand);
      await waitFor(() => c.of("error").length > n, "رفض " + type);
      expect(c.of("error").at(-1)!.message).toContain("صفحة المراجعة");
    }
    expect(c.of("merge-result")).toEqual([]);
    expect(c.of("pr-result")).toEqual([]);
    expect(sh(repo, "rev-parse", "HEAD")).toBe(before);
    expect(sh(repo, "branch", "--list", "kecode/*").split("\n").length).toBe(1);
    expect(existsSync(path.join(repo, "b.txt"))).toBe(false);
  });

  it("الأوامر الجديدة نفسها ما تدمج بدون اعتماد، ولا تفتح PR بدون اعتماد", async () => {
    const c = await boot();
    const s = await c.start();
    writeFileSync(path.join(s.workspace.worktreePath!, "b.txt"), "b\n");
    const plan = (await c.ask({ type: "merge-plan", sessionId: s.id }, "merge-plan")).plan;
    const hash = (await c.review(s.id)).diffHash!;
    expect(await c.merge({ type: "merge-start", sessionId: s.id, target: "main", targetHead: plan.targetHead!, diffHash: hash })).toMatchObject({ ok: false });
    const pr = await c.ask({ type: "review-pr", sessionId: s.id, base: "main", diffHash: hash }, "pr-result");
    expect(pr.ok).toBe(false);
    expect(sh(repo, "rev-parse", "HEAD")).toBe(sh(repo, "rev-parse", "refs/heads/main"));
    expect(existsSync(path.join(repo, "b.txt"))).toBe(false);
  });
});

describe("حذف النسخة والفرع بعد الدمج", () => {
  const cleanup = (c: Awaited<ReturnType<typeof boot>>, sessionId: string) => c.merge({ type: "review-cleanup", sessionId });

  it("قبل أي دمج أو PR: مرفوض والنسخة تبقى", async () => {
    const c = await boot();
    const s = await c.start();
    expect(await cleanup(c, s.id)).toMatchObject({ ok: false, action: "cleanup", message: expect.stringContaining("ما فيه دمج") });
    expect(existsSync(s.workspace.worktreePath!)).toBe(true);
  });

  it("بعد دمج ناجح: تنحذف النسخة وفرعها، وتنتهي الجلسة كـ «اندمجت»، والدمج يبقى", async () => {
    const c = await boot();
    const s = await c.start();
    writeFileSync(path.join(s.workspace.worktreePath!, "b.txt"), "b\n");
    const merged = await (await gatedMerge(c, s.id, "release")).result();
    expect(merged).toMatchObject({ ok: true });
    // الدمج وحده ما يحذف شي
    expect(existsSync(s.workspace.worktreePath!)).toBe(true);
    expect(sh(repo, "branch", "--list", s.workspace.branch!)).not.toBe("");
    const r = await cleanup(c, s.id);
    expect(r).toMatchObject({ ok: true, action: "cleanup" });
    expect(existsSync(s.workspace.worktreePath!)).toBe(false);
    expect(sh(repo, "branch", "--list", s.workspace.branch!)).toBe("");
    expect(sh(repo, "rev-parse", "refs/heads/release")).toBe(merged.commit);
    expect(c.of("session").filter((e) => e.session.id === s.id).at(-1)!.session.workspace.state).toBe("merged");
    expect(readActivity().find((e) => e.type === "review-cleanup")).toMatchObject({ sessionId: s.id, after: "merge" });
    // مرة ثانية: ما عاد فيه نسخة تنشاف من المراجعة
    expect((await cleanup(c, s.id)).ok).toBe(false);
  });

  it("شغل جديد في النسخة بعد الدمج: مرفوض ما يضيع شي", async () => {
    const c = await boot();
    const s = await c.start();
    writeFileSync(path.join(s.workspace.worktreePath!, "b.txt"), "b\n");
    await (await gatedMerge(c, s.id, "release")).result();
    writeFileSync(path.join(s.workspace.worktreePath!, "later.txt"), "after merge\n");
    expect(await cleanup(c, s.id)).toMatchObject({ ok: false, message: expect.stringContaining("ما انحفظت") });
    sh(s.workspace.worktreePath!, "add", "-A");
    sh(s.workspace.worktreePath!, "commit", "-q", "-m", "later");
    expect(await cleanup(c, s.id)).toMatchObject({ ok: false, message: expect.stringContaining("ما اندمجت") });
    expect(existsSync(s.workspace.worktreePath!)).toBe(true);
    expect(sh(repo, "branch", "--list", s.workspace.branch!)).not.toBe("");
  });

  it("والدمج معلّق: مرفوض، وبعد إلغاء الدمج ما فيه دمج ناجح فيبقى مرفوض", async () => {
    const c = await boot();
    const s = await c.start();
    writeFileSync(path.join(s.workspace.worktreePath!, "a.txt"), "one\nAGENT\nthree\n");
    writeFileSync(path.join(repo, "a.txt"), "one\nMINE\nthree\n");
    sh(repo, "commit", "-q", "-am", "mine");
    const g = await gatedMerge(c, s.id);
    expect(await g.result()).toMatchObject({ ok: true, conflicts: ["a.txt"] });
    expect(await cleanup(c, s.id)).toMatchObject({ ok: false, message: expect.stringContaining("دمج معلّق") });
    expect(existsSync(s.workspace.worktreePath!)).toBe(true);
    await c.merge({ type: "merge-abort", sessionId: s.id });
    expect(await cleanup(c, s.id)).toMatchObject({ ok: false });
    expect(existsSync(s.workspace.worktreePath!)).toBe(true);
  });
});

describe("الدمج من المراجعة", () => {
  it("«دمج» ممنوع بدون اعتماد، ومع فحص إلزامي فاشل، ومع هدف تغيّر؛ ويتم في نسخة مؤقتة لما الهدف مو مفتوح", async () => {
    const c = await boot();
    const s = await c.start();
    writeFileSync(path.join(s.workspace.worktreePath!, "b.txt"), "b\n");
    const plan = (await c.ask({ type: "merge-plan", sessionId: s.id, target: "release" }, "merge-plan")).plan;
    expect(plan).toMatchObject({ target: "release", where: "temp", uncommitted: 1 });
    const hash = (await c.review(s.id)).diffHash!;
    const go = () => c.merge({ type: "merge-start", sessionId: s.id, target: "release", targetHead: plan.targetHead!, diffHash: hash });

    expect(await go()).toMatchObject({ ok: false, message: expect.stringContaining("ما اعتُمد") });
    await c.setChecks(false);
    await c.approve(s.id);
    await c.runChecks(s.id);
    expect(await go()).toMatchObject({ ok: false, message: expect.stringContaining("فحص إلزامي فشل") });
    await c.setChecks(true);
    await c.runChecks(s.id);
    // الهدف تغيّر من بعد الخطة
    expect(await c.merge({ type: "merge-start", sessionId: s.id, target: "release", targetHead: "f".repeat(40), diffHash: hash })).toMatchObject({ ok: false, message: expect.stringContaining("تغيّر") });
    const before = sh(repo, "rev-parse", "HEAD");
    const r = await go();
    expect(r).toMatchObject({ ok: true, action: "start" });
    expect(sh(repo, "rev-parse", "refs/heads/release")).toBe(r.commit);
    expect(sh(repo, "rev-parse", "HEAD")).toBe(before);
    expect(existsSync(path.join(repo, "b.txt"))).toBe(false);
    const rv = await c.review(s.id);
    expect(rv.merged).toMatchObject({ target: "release", where: "temp", commit: r.commit });
    expect(readActivity().find((e) => e.type === "merge-done")).toMatchObject({ sessionId: s.id, target: "release", where: "temp", commit: r.commit });
  });

  it("مجلد المشروع غير نظيف والهدف مفتوح فيه: رفض بدون لمس شي", async () => {
    const c = await boot();
    const s = await c.start();
    writeFileSync(path.join(s.workspace.worktreePath!, "b.txt"), "b\n");
    writeFileSync(path.join(repo, "a.txt"), "local edit\n");
    const plan = (await c.ask({ type: "merge-plan", sessionId: s.id }, "merge-plan")).plan;
    expect(plan).toMatchObject({ target: "main", where: "project", dirty: ["a.txt"] });
    expect(plan.targetProblem).toContain("غير نظيف");
    const hash = await c.approve(s.id);
    const r = await c.merge({ type: "merge-start", sessionId: s.id, target: "main", targetHead: plan.targetHead!, diffHash: hash });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("غير نظيف") });
    expect(lf(readFileSync(path.join(repo, "a.txt"), "utf8"))).toBe("local edit\n");
    expect(existsSync(path.join(repo, "b.txt"))).toBe(false);
    expect(sh(repo, "log", "--format=%s")).toBe("init");
  });

  it("تعارض → الملفات تنعرض وتنفتح في المحرر، و«إلغاء الدمج» يرجّع المجلد ويُسجّل", async () => {
    const c = await boot();
    const s = await c.start();
    writeFileSync(path.join(s.workspace.worktreePath!, "a.txt"), "one\nAGENT\nthree\n");
    writeFileSync(path.join(repo, "a.txt"), "one\nMINE\nthree\n");
    sh(repo, "commit", "-q", "-am", "mine");
    const before = sh(repo, "rev-parse", "HEAD");
    const plan = (await c.ask({ type: "merge-plan", sessionId: s.id }, "merge-plan")).plan;
    const hash = await c.approve(s.id);
    const r = await c.merge({ type: "merge-start", sessionId: s.id, target: "main", targetHead: plan.targetHead!, diffHash: hash });
    expect(r).toMatchObject({ ok: true, conflicts: ["a.txt"] });
    const rv = await c.review(s.id);
    expect(rv.mergeState).toMatchObject({ target: "main", where: "project", conflicted: ["a.txt"], files: ["a.txt"] });
    // المحرر يفتح الملف من مجلد الدمج
    const f = await c.ask({ type: "fs-read", reqId: "r1", root: { kind: "merge", sessionId: s.id }, file: "a.txt" }, "fs-file");
    expect((f as { content?: string }).content).toContain("<<<<<<<");
    // «إكمال الدمج» ممنوع والملف متعارض
    expect(await c.merge({ type: "merge-complete", sessionId: s.id, resultHash: rv.mergeState!.resultHash! })).toMatchObject({ ok: false });
    const a = await c.merge({ type: "merge-abort", sessionId: s.id });
    expect(a).toMatchObject({ ok: true });
    expect(sh(repo, "rev-parse", "HEAD")).toBe(before);
    expect(sh(repo, "status", "--porcelain")).toBe("");
    expect((await c.review(s.id)).mergeState).toBeUndefined();
    const acts = readActivity();
    expect(acts.find((e) => e.type === "merge-conflicts")).toMatchObject({ files: ["a.txt"], where: "project" });
    expect(acts.find((e) => e.type === "merge-aborted")).toMatchObject({ by: "user", target: "main" });
  });

  it("تعارض → حل «نسخة الوكيل» ثم الفحوص الإلزامية واعتماد النتيجة الجديدة قبل «إكمال الدمج»", async () => {
    const c = await boot();
    await c.setChecks(true);
    const s = await c.start();
    writeFileSync(path.join(s.workspace.worktreePath!, "a.txt"), "one\nAGENT\nthree\n");
    writeFileSync(path.join(repo, "a.txt"), "one\nMINE\nthree\n");
    sh(repo, "commit", "-q", "-am", "mine");
    const plan = (await c.ask({ type: "merge-plan", sessionId: s.id }, "merge-plan")).plan;
    const hash = await c.approve(s.id);
    await c.runChecks(s.id);
    await c.merge({ type: "merge-start", sessionId: s.id, target: "main", targetHead: plan.targetHead!, diffHash: hash });
    expect(await c.merge({ type: "merge-resolve", sessionId: s.id, file: "a.txt", side: "theirs" })).toMatchObject({ ok: true });
    let rv = await c.review(s.id);
    const result = rv.mergeState!.resultHash!;
    expect(rv.mergeState!.conflicted).toEqual([]);
    // بدون فحوص على النتيجة وبدون اعتمادها: ممنوع
    const no = await c.merge({ type: "merge-complete", sessionId: s.id, resultHash: result });
    expect(no.ok).toBe(false);
    expect(no.message).toContain("شغّل الفحوص الإلزامية");
    await c.runChecks(s.id, "merge-run-checks");
    expect(await c.merge({ type: "merge-complete", sessionId: s.id, resultHash: result })).toMatchObject({ ok: false, message: expect.stringContaining("اعتمد نتيجة الدمج") });
    expect(await c.merge({ type: "merge-approve", sessionId: s.id, resultHash: result })).toMatchObject({ ok: true });
    const done = await c.merge({ type: "merge-complete", sessionId: s.id, resultHash: result });
    expect(done).toMatchObject({ ok: true });
    expect(sh(repo, "rev-parse", "HEAD")).toBe(done.commit);
    expect(lf(readFileSync(path.join(repo, "a.txt"), "utf8"))).toBe("one\nAGENT\nthree\n");
    rv = await c.review(s.id);
    expect(rv.mergeState).toBeUndefined();
    expect(readActivity().find((e) => e.type === "merge-done")).toMatchObject({ afterConflicts: true, commit: done.commit });
  });

  it("«رفع الفرع وفتح PR» يلتزم بشروط المراجعة قبل أي git push أو gh", async () => {
    const c = await boot();
    const s = await c.start();
    writeFileSync(path.join(s.workspace.worktreePath!, "b.txt"), "b\n");
    const hash = (await c.review(s.id)).diffHash!;
    const r = await c.ask({ type: "review-pr", sessionId: s.id, base: "main", diffHash: hash }, "pr-result");
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("ما اعتُمد") });
    const h2 = await c.approve(s.id);
    // بدون origin: رسالة واضحة (gh غير مستدعى لو ما هو مثبّت؛ في الحالتين ما ينفتح شي)
    const r2 = await c.ask({ type: "review-pr", sessionId: s.id, base: "--repo=x", diffHash: h2 }, "pr-result");
    expect(r2.ok).toBe(false);
    expect(readActivity().find((e) => e.type === "review-pr")).toMatchObject({ result: "failed", base: "--repo=x" });
  });
});
