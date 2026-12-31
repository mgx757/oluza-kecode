import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, toEnglish, type ClientCommand, type ServerEvent } from "@seework/shared";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let repo: string;
const servers: ServerHandle[] = [];
const savedData = process.env.SEEWORK_DATA_DIR;
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-up-data-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "seework-up-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "SeeWork Test"], ["user.email", "test@seework.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh(repo, "config", k, v);
  writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n");
  writeFileSync(path.join(repo, "[b].txt"), "one\ntwo\n");
  writeFileSync(path.join(repo, "gone.txt"), "one\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  if (savedData === undefined) delete process.env.SEEWORK_DATA_DIR;
  else process.env.SEEWORK_DATA_DIR = savedData;
  for (const d of [repo, dataDir]) rmSync(d, { recursive: true, force: true, maxRetries: 40, retryDelay: 100 });
});

async function waitFor(cond: () => boolean, what: string, ms = 10_000) {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

async function boot() {
  const adapters: FakeAdapter[] = [];
  const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], createAdapter: () => (adapters.push(new FakeAdapter()), adapters.at(-1)!) });
  servers.push(h);
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "sync"), "sync");
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  return { h, ws, adapters, send, of, session: () => of("session").at(-1)!.session };
}

async function started() {
  const t = await boot();
  t.send({ type: "start-session", cwd: repo, isolation: "worktree" });
  await waitFor(() => t.of("session").length > 0, "الجلسة");
  const { id, workspace } = t.session();
  const turn = async () => {
    const before = t.of("turn-done").length;
    t.send({ type: "prompt", sessionId: id, text: "عدّل" });
    await waitFor(() => t.session().status === "running", "الدور بدأ");
    t.adapters[0].host.onTurnDone({ isError: false });
    await waitFor(() => t.of("turn-done").length > before, "الدور خلص");
  };
  return { ...t, id, copy: workspace.worktreePath!, turn };
}

const put = (dir: string, name: string, text: string) => writeFileSync(path.join(dir, name), text);
const read = (dir: string, name: string) => readFileSync(path.join(dir, name), "utf8");
const commit = (dir: string, msg: string) => {
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", msg);
};
/** كل اللي يهم المستخدم في مجلده: الـ commit والحالة والملفات */
const original = () => [sh(repo, "rev-parse", "HEAD"), sh(repo, "status", "--porcelain"), ...["a.txt", "[b].txt"].map((f) => read(repo, f))].join("|");

type Started = Awaited<ReturnType<typeof started>>;
const results = (t: Started) => t.of("workspace-result");
async function run(t: Started, cmd: ClientCommand) {
  const n = results(t).length;
  t.send(cmd);
  await waitFor(() => results(t).length > n, `رد ${cmd.type}`, 30_000);
  return results(t).at(-1)!;
}
const merge = (t: Started) => run(t, { type: "merge-workspace", sessionId: t.id, message: "شغل الجلسة" });
const update = (t: Started, extra: object = {}) => run(t, { type: "update-workspace", sessionId: t.id, ...extra } as ClientCommand);

/** الجلسة والمشروع غيّروا نفس الأسطر في ملفين */
async function conflicted() {
  const t = await started();
  put(t.copy, "a.txt", "session\ntwo\n");
  put(t.copy, "[b].txt", "one\nsession\n");
  put(t.copy, "mine.txt", "mine\n");
  await t.turn();
  put(repo, "a.txt", "main\ntwo\n");
  put(repo, "[b].txt", "one\nmain\n");
  put(repo, "base-only.txt", "base\n");
  commit(repo, "main moved");
  return { ...t, before: original() };
}
const done = async (t: Started) => {
  const n = t.of("turn-done").length;
  t.adapters[0]!.host.onTurnDone({ isError: false });
  await waitFor(() => t.of("turn-done").length > n, "الدور خلص");
};

describe("تحديث نسخة الجلسة من الفرع الأصلي", () => {
  it("تعارض في ملفين: الدمج ينرفض، والوكيل يحله داخل النسخة، والمجلد الأصلي ما يتغيّر إلا مع الدمج", async () => {
    const t = await conflicted();
    const refused = await merge(t);
    expect(refused).toMatchObject({ action: "merge", ok: false });
    expect([...refused.conflict!].sort()).toEqual(["[b].txt", "a.txt"]);
    expect(original()).toBe(t.before);

    const r = await update(t);
    expect(r).toMatchObject({ action: "update", ok: true });
    expect(r.conflict).toHaveLength(2);
    expect(original()).toBe(t.before);
    expect(read(t.copy, "a.txt")).toMatch(/<<<<<<< [\s\S]*session[\s\S]*main[\s\S]*>>>>>>> /);
    // الطلب وصل للوكيل وفيه الملفات
    const prompt = t.adapters[0]!.sent.at(-1)!;
    expect(prompt).toContain("- a.txt");
    expect(prompt).toContain("- [b].txt");
    expect(t.session().workspace.conflicts).toHaveLength(2);

    // حل ملف واحد بس: الدمج باقي ممنوع
    put(t.copy, "a.txt", "main+session\ntwo\n");
    await done(t);
    await waitFor(() => t.of("notice").some((n) => n.text.includes("ما زال هناك تعارض")), "تنبيه الباقي");
    expect((await merge(t)).message).toContain("ما زال هناك تعارض");
    expect(original()).toBe(t.before);

    // ضغطها مرة ثانية: يرسل الباقي بس
    await update(t);
    expect(t.adapters[0]!.sent.at(-1)).not.toContain("- a.txt\n- [b].txt");
    put(t.copy, "[b].txt", "one\nmain+session\n");
    await done(t);
    await waitFor(() => t.session().workspace.resolved?.length === 2, "انحل");
    expect(t.session().workspace.conflicts).toBeUndefined();
    // تغييرات الجلسة بدون شغل الفرع الأصلي
    await waitFor(() => t.session().unmerged === 3, "ثلاث ملفات للجلسة");

    expect(await merge(t)).toMatchObject({ ok: true });
    expect(read(repo, "a.txt")).toBe("main+session\ntwo\n");
    expect(read(repo, "[b].txt")).toBe("one\nmain+session\n");
    expect(read(repo, "mine.txt")).toBe("mine\n");
    expect(read(repo, "base-only.txt")).toBe("base\n");
    expect(sh(repo, "status", "--porcelain")).toBe("");
  }, 90_000);

  it("بدون تعارض: تتحدّث النسخة، ونقاط الرجوع القديمة تنتهي، وتحديث ثاني ما يسوي شي", async () => {
    const t = await started();
    put(t.copy, "mine.txt", "mine\n");
    await t.turn();
    const point = t.of("user-text")[0]!.checkpoint!.id;
    put(repo, "base-only.txt", "base\n");
    commit(repo, "main moved");
    const before = original();
    expect(await update(t)).toMatchObject({ ok: true });
    expect(read(t.copy, "base-only.txt")).toBe("base\n");
    expect(original()).toBe(before);
    await waitFor(() => t.session().unmerged === 1, "ملف الجلسة بس");
    t.send({ type: "rewind-files", sessionId: t.id, checkpoint: point } as ClientCommand);
    await waitFor(() => t.of("error").some((e) => e.message.includes("نقطة الاستعادة")), "النقطة انتهت");
    expect(read(t.copy, "base-only.txt")).toBe("base\n");
    const heads = sh(t.copy, "rev-parse", "HEAD");
    expect((await update(t)).message).toContain("ولا يوجد جديد");
    expect(sh(t.copy, "rev-parse", "HEAD")).toBe(heads);
  }, 60_000);

  it("الإلغاء يرجّع النسخة لشغل الجلسة، حتى لو الوكيل عدّل ملفات ثانية", async () => {
    const t = await conflicted();
    await update(t);
    put(t.copy, "base-only.txt", "agent edited\n");
    put(t.copy, "a.txt", "half\n");
    await done(t);
    expect(await update(t, { action: "cancel" })).toMatchObject({ ok: true });
    expect(read(t.copy, "a.txt")).toBe("session\ntwo\n");
    expect(read(t.copy, "mine.txt")).toBe("mine\n");
    expect(existsSync(path.join(t.copy, "base-only.txt"))).toBe(false);
    expect(t.session().workspace.conflicts).toBeUndefined();
    await waitFor(() => t.session().unmerged === 3, "تغييرات الجلسة");
    expect(original()).toBe(t.before);
    // التعارض باقي مع الدمج، فما ضاع التنبيه
    expect((await merge(t)).conflict).toHaveLength(2);
  }, 60_000);

  it("ملف انحذف في جهة: يقرره الوكيل أو المستخدم، وما ينحسب محلول لحاله", async () => {
    const t = await started();
    put(t.copy, "gone.txt", "session\n");
    await t.turn();
    rmSync(path.join(repo, "gone.txt"));
    commit(repo, "remove gone");
    await update(t);
    expect(t.adapters[0]!.sent.at(-1)).toContain("ملفات بدون علامات");
    expect(t.session().workspace.conflicts).toEqual(["gone.txt"]);
    // المستخدم أوقف الدور: ما ينحسب إن الوكيل قرر
    t.send({ type: "interrupt", sessionId: t.id });
    await new Promise((r) => setTimeout(r, 200));
    await done(t);
    expect((await merge(t)).message).toContain("ما زال هناك تعارض");
    expect(await update(t, { action: "resolved" })).toMatchObject({ ok: true });
    expect(await merge(t)).toMatchObject({ ok: true });
    expect(read(repo, "gone.txt")).toBe("session\n");
  }, 60_000);

  it("الفرع الأصلي تغيّر مرة ثانية قبل الدمج: تحديث ثاني يحفظ الحل ويكمّل عليه", async () => {
    const t = await conflicted();
    await update(t);
    put(t.copy, "a.txt", "both\ntwo\n");
    put(t.copy, "[b].txt", "one\nboth\n");
    await done(t);
    await waitFor(() => !!t.session().workspace.resolved, "انحل");
    put(repo, "later.txt", "later\n");
    commit(repo, "main moved again");
    expect(await update(t)).toMatchObject({ ok: true });
    expect(read(t.copy, "later.txt")).toBe("later\n");
    expect(read(t.copy, "a.txt")).toBe("both\ntwo\n");
    expect(await merge(t)).toMatchObject({ ok: true });
    expect(read(repo, "a.txt")).toBe("both\ntwo\n");
  }, 60_000);

  it("دمج بدأ في الطرفية: ما نحفظه عنه", async () => {
    const t = await conflicted();
    sh(t.copy, "add", "-A");
    sh(t.copy, "commit", "-q", "-m", "mine");
    expect(() => sh(t.copy, "merge", "-q", "main")).toThrow();
    expect(await update(t)).toMatchObject({ ok: false, message: expect.stringContaining("دمج لم يكتمل") });
    expect(read(t.copy, "a.txt")).toContain("<<<<<<<");
  }, 60_000);

  it("الحالة تبقى بعد إعادة تشغيل الخادم", async () => {
    const t = await conflicted();
    await update(t);
    await done(t);
    t.ws.close();
    await servers.splice(0)[0]!.stop();
    const again = await boot();
    await waitFor(() => again.of("session").some((e) => e.session.id === t.id), "الجلسة رجعت");
    const s = again.of("session").filter((e) => e.session.id === t.id).at(-1)!.session;
    expect(s.workspace.conflicts).toHaveLength(2);
  }, 60_000);

  it("أسرار موجودة أصلاً في الفرع الأصلي ما توقف حفظ التحديث", async () => {
    const t = await conflicted();
    // نص بشكل مفتاح، مركّب وقت التشغيل عشان ما يكون في المستودع
    put(repo, "seed.txt", `token = "${["ghp", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("_")}"\n`);
    commit(repo, "seed");
    await update(t);
    put(t.copy, "a.txt", "both\ntwo\n");
    put(t.copy, "[b].txt", "one\nboth\n");
    await done(t);
    await waitFor(() => !!t.session().workspace.resolved, "انحل");
    const r = await merge(t);
    expect(r.review).toBeUndefined();
    expect(r.ok).toBe(true);
  }, 60_000);

  it("رسائل التحديث لها ترجمة", async () => {
    const t = await conflicted();
    await update(t);
    await done(t);
    for (const m of [...t.of("notice").map((n) => n.text), ...results(t).map((r) => r.message)]) expect(toEnglish(m)).not.toMatch(/[\u0600-\u06ff]/);
  }, 60_000);
});
