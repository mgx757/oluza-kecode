import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toEnglish, type ServerEvent, type WorkLimits } from "@seework/shared";
import { writeChecks } from "../src/checks.js";
import { Logger, setLogger } from "../src/log.js";
import { memoryScope } from "../src/projectMemory.js";
import { Session } from "../src/session.js";
import { limitClock } from "../src/sessionLimit.js";
import { SessionStore } from "../src/store.js";
import { addTasks, readTasks, setTaskLimits, updateTask } from "../src/tasks.js";
import { readLimits, writeLimits } from "../src/workLimits.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;
const sessions: Session[] = [];
const minuteMs = limitClock.minuteMs;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-limit-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-limit-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-limit-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  limitClock.minuteMs = minuteMs;
  for (const s of sessions.splice(0)) await s.close();
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, what: string, ms = 10_000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class CostAdapter extends FakeAdapter {
  stops = 0;
  override async interrupt() {
    this.stops++;
    await super.interrupt();
  }
}

function setup(limits: WorkLimits) {
  writeLimits(projectDir, limits);
  const events: ServerEvent[] = [];
  const adapter = new CostAdapter();
  const s = new Session(projectDir, (e) => events.push(e), "claude-code", adapter, { store: new SessionStore(path.join(dataDir, "sessions")), workspace: { mode: "direct", originalDir: projectDir, git: false } });
  sessions.push(s);
  const notices = () => events.flatMap((e) => (e.type === "notice" ? [e.text] : []));
  const done = (costUsd?: number) => adapter.host.onTurnDone({ isError: false, ...(costUsd !== undefined ? { usage: { costUsd } } : {}) });
  return { s, adapter, notices, done };
}

describe("سقف التكلفة والوقت", () => {
  it("الإعداد: يتحقق من القيم، والفاضي بدون حد", () => {
    const scope = memoryScope(projectDir);
    expect(readLimits(scope)).toEqual({});
    expect(writeLimits(projectDir, { costUsd: 2.5, minutes: 30 })).toEqual({ costUsd: 2.5, minutes: 30 });
    expect(readLimits(scope)).toEqual({ costUsd: 2.5, minutes: 30 });
    for (const bad of [{ costUsd: 0 }, { costUsd: "5" }, { costUsd: 1001 }]) expect(() => writeLimits(projectDir, bad)).toThrow("حد التكلفة");
    for (const bad of [{ minutes: 0 }, { minutes: 1.5 }, { minutes: 1441 }]) expect(() => writeLimits(projectDir, bad)).toThrow("حد الوقت");
    expect(readLimits(scope)).toEqual({ costUsd: 2.5, minutes: 30 });
    writeLimits(projectDir, {});
    expect(readLimits(scope)).toEqual({});
  });

  it("الوقت: يوقف الدور ويبلّغ مرة وحدة، ورسالة جديدة تبدأ عدّ جديد", async () => {
    limitClock.minuteMs = 150;
    const t = setup({ minutes: 1 });
    await t.s.send("سو");
    await waitFor(() => t.adapter.stops === 1, "الإيقاف");
    expect(t.s.info().limitHit).toBe("time");
    expect(t.notices()).toEqual(["أوقف SeeWork العمل: وصل حد الوقت (1 دقيقة). أرسل رسالة إذا أردت المتابعة."]);
    t.done();
    limitClock.minuteMs = minuteMs;
    await t.s.send("كمّل");
    expect(t.s.info().limitHit).toBeUndefined();
    expect(t.s.status).toBe("running");
    await sleep(200);
    expect(t.adapter.stops).toBe(1);
  });

  it("الوقت: انتظار الموافقة أو الشبكة ما ينحسب، والوقت قبله ينحسب", async () => {
    limitClock.minuteMs = 400;
    const t = setup({ minutes: 1 });
    await t.s.send("سو");
    await sleep(100);
    t.s.setStatus("awaiting-approval");
    await sleep(500);
    expect(t.adapter.stops).toBe(0);
    t.s.setStatus("running");
    t.adapter.host.onNetwork!(true);
    await sleep(500);
    expect(t.adapter.stops).toBe(0);
    expect(t.s.work!.workedMs).toBeGreaterThanOrEqual(90);
    t.adapter.host.onNetwork!(false);
    await waitFor(() => t.adapter.stops === 1, "الإيقاف بعد رجوع الشبكة");
  });

  it("التكلفة وسط الدور: توقف أول ما توصل الحد، من بداية الشغل مو الجلسة", async () => {
    const t = setup({ costUsd: 1 });
    await t.s.send("أول");
    t.adapter.host.onUsage!({ costUsd: 0.6 });
    t.done(0.6);
    await t.s.send("ثاني");
    t.adapter.host.onUsage!({ costUsd: 1.5 });
    expect(t.adapter.stops).toBe(0);
    t.adapter.host.onUsage!({ costUsd: 1.7 });
    await waitFor(() => t.adapter.stops === 1, "الإيقاف");
    t.adapter.host.onUsage!({ costUsd: 1.9 });
    t.done(1.9);
    expect(t.adapter.stops).toBe(1);
    expect(t.notices()).toEqual(["أوقف SeeWork العمل: وصلت التكلفة إلى $1.10 والحد $1.00. أرسل رسالة إذا أردت المتابعة."]);
    expect(t.s.info().limitHit).toBe("cost");
    expect(toEnglish(t.notices()[0]!)).toBe("SeeWork stopped the work: the cost reached $1.10 and the limit is $1.00. Send a message to continue.");
  });

  it("التكلفة بعد الدور: القائمة توقف، وتكميلها من المستخدم يبدأ عدّ جديد", async () => {
    const t = setup({ costUsd: 1 });
    await t.s.send("أول");
    t.s.queueAdd("بعدها");
    t.done(1.2);
    await sleep(80);
    expect(t.adapter.sent).toEqual(["أول"]);
    expect(t.adapter.stops).toBe(0);
    expect(t.notices()[0]).toContain("فلن نبدأ شيئاً جديداً تلقائياً");
    t.s.queueResume();
    await waitFor(() => t.adapter.sent.length === 2, "رسالة القائمة");
    expect(t.s.info().limitHit).toBeUndefined();
    expect(t.s.work!.costStart).toBe(1.2);
  });

  it("رسائل القائمة تنحسب مع نفس الشغل", async () => {
    const t = setup({ costUsd: 1 });
    await t.s.send("أول");
    t.s.queueAdd("ثاني");
    t.done(0.7);
    await waitFor(() => t.adapter.sent.length === 2 && t.s.status === "running", "رسالة القائمة");
    t.done(1.3);
    expect(t.s.info().limitHit).toBe("cost");
  });

  it("الإصلاح التلقائي ما يبدأ بعد الوصول للحد", async () => {
    const t = setup({ costUsd: 1 });
    writeFileSync(path.join(projectDir, "check.js"), "console.error('broken');process.exit(2)");
    writeChecks(memoryScope(projectDir), projectDir, ["node check.js"], true, { fix: true });
    await t.s.send("سو");
    const approval = t.adapter.host.requestApproval({ kind: "tool", tool: "Write", input: { file_path: "new.txt", content: "x" }, signal: new AbortController().signal });
    await waitFor(() => t.s.history().some((e) => e.type === "edit-request"), "طلب التعديل");
    for (const e of t.s.history()) if (e.type === "edit-request") t.s.approve(e.edit.id);
    await approval;
    t.done(1.5);
    await waitFor(() => t.s.history().some((e) => e.type === "checks-result"), "الفحص");
    await sleep(150);
    expect(t.adapter.sent).toEqual(["سو"]);
    expect(t.s.info().fix).toBeUndefined();
  });

  it("سقف المهمة: يتحقق وينحفظ، والفاضي يشيله", () => {
    const scope = memoryScope(projectDir);
    const id = addTasks(scope, projectDir, [{ title: "مهمة" }])[0]!.id;
    expect(setTaskLimits(scope, projectDir, id, { costUsd: 1, minutes: 10 })[0]!.limits).toEqual({ costUsd: 1, minutes: 10 });
    expect(() => setTaskLimits(scope, projectDir, id, { minutes: 0 })).toThrow("حد الوقت");
    expect(() => setTaskLimits(scope, projectDir, "x", { minutes: 5 })).toThrow("المهمة غير موجودة");
    expect(readTasks(scope)[0]!.limits).toEqual({ costUsd: 1, minutes: 10 });
    expect(setTaskLimits(scope, projectDir, id, {})[0]!.limits).toBeUndefined();
  });

  it("سقف المهمة يغلب سقف المشروع كل حد لحاله، ولكل محاولاتها، وما يمس الجلسات الثانية", async () => {
    limitClock.minuteMs = 150;
    const first = setup({ costUsd: 5, minutes: 1000 });
    const second = setup({ costUsd: 5, minutes: 1000 });
    const other = setup({ costUsd: 5, minutes: 1000 });
    const scope = memoryScope(projectDir);
    const id = addTasks(scope, projectDir, [{ title: "مهمة" }])[0]!.id;
    updateTask(scope, projectDir, id, { sessionId: first.s.id });
    updateTask(scope, projectDir, id, { attempt: second.s.id });
    setTaskLimits(scope, projectDir, id, { minutes: 1 });
    for (const t of [first, second, other]) await t.s.send("سو");
    await waitFor(() => first.adapter.stops === 1 && second.adapter.stops === 1, "إيقاف المحاولتين");
    expect([first, second].map((t) => t.s.info().limitHit)).toEqual(["time", "time"]);
    expect(other.adapter.stops).toBe(0);
    expect(other.s.info().limitHit).toBeUndefined();
    // حد التكلفة ما انحط للمهمة، فيبقى حد المشروع
    first.done();
    setTaskLimits(scope, projectDir, id, { minutes: 1000 });
    await first.s.send("كمّل");
    first.done(6);
    expect(first.s.info().limitHit).toBe("cost");
  });

  it("وقت الشغل الفعلي: يتجمّع من كل الأدوار بدون انتظار الموافقة، وينحفظ مع الجلسة", async () => {
    const t = setup({});
    expect(t.s.info().workMs).toBeUndefined();
    await t.s.send("سو");
    await sleep(120);
    t.s.setStatus("awaiting-approval");
    const before = t.s.info().workMs!;
    expect(before).toBeGreaterThanOrEqual(100);
    await sleep(150);
    expect(t.s.info().workMs).toBe(before);
    // الجهاز المضغوط يطوّل النوم، فنقارن بالوقت اللي مر فعلاً: المهم إن انتظار الموافقة (150) ما انحسب
    const resumed = Date.now();
    t.s.setStatus("running");
    await sleep(60);
    t.done();
    const ran = Date.now() - resumed;
    const total = t.s.info().workMs!;
    expect(total).toBeGreaterThan(before);
    expect(total).toBeLessThanOrEqual(before + ran + 20);
    await t.s.send("كمّل");
    await sleep(40);
    t.done();
    expect(t.s.info().workMs).toBeGreaterThan(total);
    const saved = new SessionStore(path.join(dataDir, "sessions")).listMeta().find((m) => m.id === t.s.id);
    expect(saved?.workMs).toBeGreaterThan(total);
  });

  it("الدور الفاشل يبان على الجلسة وينحفظ، والإيقاف بيد المستخدم مو فشل، ورسالة جديدة تشيله", async () => {
    const t = setup({});
    const saved = () => new SessionStore(path.join(dataDir, "sessions")).listMeta().find((m) => m.id === t.s.id)?.turnFailed;
    await t.s.send("سو");
    t.adapter.host.onTurnDone({ isError: true, errorMessage: "boom" });
    expect(t.s.info()).toMatchObject({ status: "idle", turnFailed: true });
    expect(saved()).toBe(true);
    await t.s.send("كمّل");
    expect(t.s.info().turnFailed).toBeUndefined();
    t.s.stopRequested = true;
    t.adapter.host.onTurnDone({ isError: true, errorMessage: "aborted" });
    expect(t.s.info().turnFailed).toBeUndefined();
    expect(saved()).toBeUndefined();
  });

  it("بدون سقف ما يوقف شي", async () => {
    limitClock.minuteMs = 5;
    const t = setup({});
    await t.s.send("سو");
    t.adapter.host.onUsage!({ costUsd: 500 });
    await sleep(100);
    t.done(500);
    expect(t.adapter.stops).toBe(0);
    expect(t.notices()).toEqual([]);
  });
});
