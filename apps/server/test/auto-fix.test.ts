import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toEnglish, type HistoryEvent, type ServerEvent } from "@seework/shared";
import { readChecks, writeChecks } from "../src/checks.js";
import { Logger, setLogger } from "../src/log.js";
import { memoryScope } from "../src/projectMemory.js";
import { Session } from "../src/session.js";
import { failureSignature, MAX_FIX_ROUNDS } from "../src/sessionFix.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;
const sessions: Session[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-fix-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-fix-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-fix-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, what: string, ms = 15_000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** الفحص يطبع محتوى state.txt وينجح لو كان ok */
function setup(config: { fix?: boolean; lang?: "ar" | "en"; command?: string } = {}) {
  writeFileSync(path.join(projectDir, "check.js"), "const t=require('fs').readFileSync('state.txt','utf8');console.error(t);process.exit(t==='ok'?0:2)");
  writeChecks(memoryScope(projectDir), projectDir, [config.command ?? "node check.js"], true, { fix: config.fix ?? true, lang: config.lang });
  const events: ServerEvent[] = [];
  const adapter = new FakeAdapter();
  const s = new Session(projectDir, (e) => events.push(e), "claude-code", adapter, { store: new SessionStore(path.join(dataDir, "sessions")), workspace: { mode: "direct", originalDir: projectDir, git: false } });
  sessions.push(s);
  const results = () => events.filter((e) => e.type === "checks-result").length;
  const notices = () => events.flatMap((e) => (e.type === "notice" ? [e.text] : []));
  /** الوكيل يعدّل ملف (بموافقة) ويخلص دوره */
  const work = async (state: string) => {
    writeFileSync(path.join(projectDir, "state.txt"), state);
    const edits = () => s.history().filter((e): e is Extract<HistoryEvent, { type: "edit-request" }> => e.type === "edit-request");
    const before = edits().length;
    const approval = adapter.host.requestApproval({ kind: "tool", tool: "Write", input: { file_path: "new.txt", content: `x${before}` }, signal: new AbortController().signal });
    await waitFor(() => edits().length > before, "طلب التعديل");
    s.approve(edits().at(-1)!.edit.id);
    await approval;
    adapter.host.onTurnDone({ isError: false });
  };
  const sent = (n: number) => waitFor(() => adapter.sent.length === n && s.status === "running", `الرسالة ${n}`);
  const ended = () => waitFor(() => !s.info().fix && !s.info().checks && s.status === "idle", "انتهت الحلقة");
  return { s, adapter, results, notices, work, sent, ended, events };
}

describe("حلقة الإصلاح التلقائية", () => {
  it("ترسل الفشل، وتعيد الفحص بعد الإصلاح، وتوقف لما ينجح", async () => {
    const t = setup();
    await t.s.send("سو المهمة");
    await t.work("two tests failed");
    await t.sent(2);
    expect(t.adapter.sent[1]).toContain("two tests failed");
    expect(t.adapter.sent[1]).toContain("node check.js");
    expect(t.adapter.sent[1]).toContain("لا تحذف الاختبارات");
    expect(t.s.info().fix).toEqual({ round: 1, max: MAX_FIX_ROUNDS });
    // ظاهرة في المحادثة مثل أي رسالة
    expect(t.s.history().some((e) => e.type === "user-text" && e.text === t.adapter.sent[1])).toBe(true);
    await t.work("ok");
    await waitFor(() => t.results() === 2, "الفحص الثاني");
    await t.ended();
    expect(t.adapter.sent).toHaveLength(2);
    expect(t.notices()).toEqual(["الإصلاح التلقائي: المحاولة 1 من 3.", "نجحت الفحوص بعد الإصلاح التلقائي. عدد المحاولات: 1."]);
  });

  it("بحد أقصى ثلاث محاولات، والرسائل لها ترجمة", async () => {
    const t = setup({ lang: "en" });
    await t.s.send("go");
    for (let i = 1; i <= MAX_FIX_ROUNDS; i++) {
      await t.work(`failure number ${i}`);
      await t.sent(i + 1);
    }
    expect(t.adapter.sent[1]).toContain("don’t delete or disable tests");
    await t.work("failure number 4");
    await waitFor(() => t.results() === 4, "آخر فحص");
    await t.ended();
    await sleep(100);
    expect(t.adapter.sent).toHaveLength(1 + MAX_FIX_ROUNDS);
    expect(t.notices().at(-1)).toContain("بعد 3 محاولات");
    for (const n of t.notices()) expect(toEnglish(n)).not.toMatch(/[\u0600-\u06FF]/);
  });

  it("توقف لو تكرر نفس الخطأ، أو الوكيل ما غيّر شي", async () => {
    const same = setup();
    await same.s.send("سو");
    await same.work("same failure");
    await same.sent(2);
    await same.work("same failure");
    await waitFor(() => same.results() === 2, "الفحص الثاني");
    await same.ended();
    expect(same.adapter.sent).toHaveLength(2);
    expect(same.notices().at(-1)).toContain("تكرر الخطأ نفسه");

    const idle = setup();
    await idle.s.send("سو");
    await idle.work("broken");
    await idle.sent(2);
    idle.adapter.host.onTurnDone({ isError: false });
    await idle.ended();
    expect(idle.notices().at(-1)).toContain("لم يغيّر الوكيل أي ملف");
  });

  it("إيقاف المستخدم أو رسالة منه أو خطأ من المحرّك يوقفها", async () => {
    const stop = setup();
    await stop.s.send("سو");
    await stop.work("broken a");
    await stop.sent(2);
    await stop.s.interrupt();
    expect(stop.s.info().fix).toBeUndefined();
    await stop.work("broken b");
    await waitFor(() => stop.results() === 2, "الفحص بعد الإيقاف");
    await sleep(150);
    expect(stop.adapter.sent).toHaveLength(2);

    const message = setup();
    await message.s.send("سو");
    await message.work("broken");
    await message.sent(2);
    await message.s.send("خلها أنا أصلحها");
    expect(message.s.info().fix).toBeUndefined();

    const failed = setup();
    await failed.s.send("سو");
    await failed.work("broken");
    await failed.sent(2);
    failed.adapter.host.onTurnDone({ isError: true, errorMessage: "usage limit reached" });
    await failed.ended();
    expect(failed.adapter.sent).toHaveLength(2);
  });

  it("إطفاء الفحص التلقائي وسط المحاولة ينهيها، وما تبقى معلّمة شغّالة", async () => {
    const t = setup();
    await t.s.send("سو");
    await t.work("broken");
    await t.sent(2);
    writeChecks(memoryScope(projectDir), projectDir, ["node check.js"], false);
    await t.work("still broken");
    await t.ended();
    await sleep(100);
    expect(t.results()).toBe(1);
    expect(t.adapter.sent).toHaveLength(2);
  });

  it("ما تبدأ: مطفّية، أو أمر الفحص نفسه ما اشتغل، أو فيه رسالة تنتظر", async () => {
    const off = setup({ fix: false });
    await off.s.send("سو");
    await off.work("broken");
    await waitFor(() => off.results() === 1, "الفحص");
    await sleep(150);
    expect(off.adapter.sent).toHaveLength(1);

    const missing = setup({ command: "seework-no-such-tool" });
    await missing.s.send("سو");
    await missing.work("broken");
    await waitFor(() => missing.results() === 1, "الفحص");
    await sleep(150);
    expect(missing.adapter.sent).toHaveLength(1);

    const queued = setup();
    await queued.s.send("سو");
    queued.s.queueAdd("بعدها");
    await queued.work("broken");
    await queued.sent(2);
    await waitFor(() => queued.results() === 1, "الفحص");
    await sleep(150);
    expect(queued.adapter.sent).toEqual(["سو", "بعدها"]);
  });

  it("الإعداد: مع التشغيل التلقائي بس، والبصمة ما تتأثر بالأوقات", () => {
    const scope = memoryScope(projectDir);
    writeChecks(scope, projectDir, ["node a.js"], false, { fix: true });
    expect(readChecks(scope)).toEqual({ commands: ["node a.js"], auto: false });
    writeChecks(scope, projectDir, ["node a.js"], true, { fix: true, lang: "en" });
    expect(readChecks(scope)).toEqual({ commands: ["node a.js"], auto: true, fix: true, lang: "en" });
    expect(() => writeChecks(scope, projectDir, ["node a.js"], true, { fix: "yes" })).toThrow("الإصلاح التلقائي");
    const run = (output: string) => failureSignature([{ command: "t", ok: false, code: 1, output }]);
    expect(run("1 failed  Duration 1.52s at 10:11:12")).toBe(run("1 failed Duration 980ms at 10:14:59"));
    expect(run("3 failed")).not.toBe(run("2 failed"));
  });
});
