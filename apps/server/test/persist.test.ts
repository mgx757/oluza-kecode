import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type HistoryEvent, type ServerEvent } from "@kecode/shared";
import { Logger, setLogger, type LogRecord } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { INTERRUPTED_NOTICE, RESUME_FAILED_NOTICE, Session } from "../src/session.js";
import { MAX_STORED_EDIT_BYTES, SessionStore, compactForStorage, lineDelta, sessionsDir } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

// كل اختبار: مجلد بيانات مؤقت (KECODE_DATA_DIR)، ومجلد مشروع مؤقت، وسجل في مجلد مؤقت
let dataDir: string;
let projectDir: string;
let logDir: string;
const servers: ServerHandle[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-persist-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "kecode-persist-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "kecode-persist-log-"));
  process.env.KECODE_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true });
});

const logRecords = () =>
  readdirSync(logDir)
    .flatMap((n) => readFileSync(path.join(logDir, n), "utf8").split("\n"))
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LogRecord);

async function waitFor(cond: () => boolean) {
  for (let i = 0; i < 150 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
}

/** خادم بمحرّك وهمي؛ adapters يجمع كل محوّل انبنى (للجلسات الجديدة والمستعادة) */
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
  await waitFor(() => got.some((e) => e.type === "sync"));
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const history = async (sessionId: string) => {
    const before = of("history").length;
    send({ type: "load-history", sessionId });
    await waitFor(() => of("history").length > before);
    return of("history").at(-1)!.events;
  };
  return { ws, got, send, of, history };
}

async function stop(h: ServerHandle) {
  await h.stop();
  servers.splice(servers.indexOf(h), 1);
}

/** يبدأ جلسة في المجلد المؤقت ويرجع معرّفها */
async function startSession(c: Awaited<ReturnType<typeof connect>>) {
  c.send({ type: "start-session", cwd: projectDir });
  await waitFor(() => c.of("session").length > 0);
  return c.of("session")[0].session.id;
}

describe("حفظ الجلسات واستعادتها", () => {
  it("جلسة تنحفظ، ويُعاد تشغيل الخادم، وترجع بنفس السجل والتكلفة ويُمرَّر resumeId", async () => {
    const a = await boot();
    const c1 = await connect(a.h);
    const id = await startSession(c1);
    c1.send({ type: "prompt", sessionId: id, text: "الرقم السري هو 7731" });
    await waitFor(() => a.adapters[0].sent.length === 1);
    const eng = a.adapters[0];
    eng.host.onEngineSessionId("engine-session-1");
    eng.host.onText("تمام، حفظته.");
    eng.host.onTurnDone({ usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.25 }, isError: false });
    await waitFor(() => c1.of("turn-done").length === 1);
    const firstHistory = await c1.history(id);
    c1.ws.close();
    await stop(a.h);

    const b = await boot();
    const c2 = await connect(b.h);
    const restored = c2.of("session").find((e) => e.session.id === id)!.session;
    expect(restored).toMatchObject({ status: "idle", cwd: projectDir, usage: { costUsd: 0.25, inputTokens: 100 } });
    expect(c2.of("sync")[0].sessionIds).toEqual([id]);
    // المحرّك ما يشتغل عند التحميل، لكن يعرف وش يستأنف
    expect(b.adapters[0].sent).toEqual([]);
    expect(b.adapters[0].options.resumeId).toBe("engine-session-1");

    const events = await c2.history(id);
    expect(events).toEqual(firstHistory);
    expect(events.map((e) => e.type)).toEqual(["user-text", "assistant-text", "turn-done"]);
    expect(events[0]).toMatchObject({ type: "user-text", text: "الرقم السري هو 7731" });

    // المحوّل الجديد يبلّغ من الصفر؛ التكلفة تنضاف فوق المحفوظ
    c2.send({ type: "prompt", sessionId: id, text: "وش الرقم؟" });
    await waitFor(() => b.adapters[0].sent.length === 1);
    b.adapters[0].host.onTurnDone({ usage: { inputTokens: 10, costUsd: 0.1 }, isError: false });
    await waitFor(() => c2.of("turn-done").length === 1);
    expect(c2.of("turn-done")[0].usage.costUsd).toBeCloseTo(0.35);
    expect(c2.of("turn-done")[0].turnCostUsd).toBeCloseTo(0.1);
    expect(c2.of("turn-done")[0].usage.inputTokens).toBe(110);

    // الملفات داخل مجلد البيانات بس، ومجلد المشروع ما انكتب فيه شي، وما فيها رمز الاتصال
    const dir = sessionsDir();
    expect(dir.startsWith(dataDir)).toBe(true);
    // .bak = نسخة الحقول الثابتة لإعادة بناء الجلسة لو تلف الملف الوصفي
    expect(readdirSync(dir).sort()).toEqual([`${id}.json`, `${id}.json.bak`, `${id}.jsonl`]);
    expect(readdirSync(projectDir)).toEqual([]);
    for (const f of readdirSync(dir)) {
      const text = readFileSync(path.join(dir, f), "utf8");
      expect(text).not.toContain(a.h.token);
      expect(text).not.toContain(b.h.token);
      expect(text).not.toMatch(/kecode\.token/i);
    }

    // الحفظ والتحميل ظاهرين في السجل، والرقم ما يظهر في info
    const recs = logRecords();
    expect(recs.some((r) => r.msg === "حُفظت الجلسة على القرص")).toBe(true);
    expect(recs.some((r) => r.msg === "حُمّلت الجلسات المحفوظة" && r.data?.count === 1)).toBe(true);
    expect(recs.some((r) => r.msg === "استُعيدت جلسة محفوظة" && r.data?.resumable === true)).toBe(true);
    expect(recs.filter((r) => r.level !== "debug").some((r) => JSON.stringify(r).includes("7731"))).toBe(false);
  });

  it("موافقة معلّقة ودور شغّال وقت الإيقاف: ترجع «أُلغي بسبب إعادة التشغيل» والدور منقطع", async () => {
    const a = await boot();
    const c1 = await connect(a.h);
    const id = await startSession(c1);
    c1.send({ type: "prompt", sessionId: id, text: "شغّل ls" });
    await waitFor(() => a.adapters[0].sent.length === 1);
    void a.adapters[0].host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "ls" }, signal: new AbortController().signal });
    await waitFor(() => c1.of("tool-request").length === 1);
    const reqId = c1.of("tool-request")[0].request.id;
    c1.ws.close();
    await stop(a.h);

    const b = await boot();
    const c2 = await connect(b.h);
    expect(c2.of("session").find((e) => e.session.id === id)!.session.status).toBe("idle");
    const events = await c2.history(id);
    expect(events.find((e) => e.type === "approval-resolved")).toEqual({ type: "approval-resolved", sessionId: id, id: reqId, approved: false, cancelled: true, restart: true });
    expect(events.some((e) => e.type === "notice" && e.text === INTERRUPTED_NOTICE)).toBe(true);
    expect(b.adapters[0].sent).toEqual([]);
  });

  it("سؤال AskUserQuestion: الجواب ينحفظ ويرجع بعد إعادة التشغيل، والسؤال المعلّق يرجع «أُلغي بسبب إعادة التشغيل»", async () => {
    const input = { questions: [{ question: "أي لغة؟", header: "اللغة", multiSelect: false, options: [{ label: "TS", description: "" }, { label: "Go", description: "" }] }] };
    const a = await boot();
    const c1 = await connect(a.h);
    const id = await startSession(c1);
    c1.send({ type: "prompt", sessionId: id, text: "اسألني" });
    await waitFor(() => a.adapters[0].sent.length === 1);
    const eng = a.adapters[0];
    const first = eng.host.requestApproval({ kind: "tool", tool: "AskUserQuestion", input, signal: new AbortController().signal });
    await waitFor(() => c1.of("question-request").length === 1);
    expect(c1.of("session").at(-1)!.session.status).toBe("awaiting-answer");
    c1.send({ type: "answer", sessionId: id, id: c1.of("question-request")[0].id, answers: { "أي لغة؟": "Go" } });
    expect(await first).toEqual({ approved: true, input: { ...input, answers: { "أي لغة؟": "Go" } } });
    // سؤال ثاني يبقى معلّقاً وقت الإيقاف
    void eng.host.requestApproval({ kind: "tool", tool: "AskUserQuestion", input, signal: new AbortController().signal });
    await waitFor(() => c1.of("question-request").length === 2);
    const [q1, q2] = c1.of("question-request").map((e) => e.id);
    c1.ws.close();
    await stop(a.h);

    const b = await boot();
    const c2 = await connect(b.h);
    expect(c2.of("session").find((e) => e.session.id === id)!.session.status).toBe("idle");
    const events = await c2.history(id);
    expect(events.filter((e) => e.type === "question-request").map((e) => e.id)).toEqual([q1, q2]);
    const resolved = events.filter((e) => e.type === "approval-resolved");
    expect(resolved).toEqual([
      { type: "approval-resolved", sessionId: id, id: q1, approved: true, answers: { "أي لغة؟": "Go" } },
      { type: "approval-resolved", sessionId: id, id: q2, approved: false, cancelled: true, restart: true },
    ]);
    expect(events.some((e) => e.type === "notice" && e.text === INTERRUPTED_NOTICE)).toBe(true);
  });

  it("النموذج: يبدأ بالمختار، يتغيّر بـ set-model، ويرجع بعد إعادة التشغيل؛ وقائمة النماذج تنرسل للاتصالات الجديدة", async () => {
    const a = await boot();
    const c1 = await connect(a.h);
    c1.send({ type: "start-session", cwd: projectDir, model: "sonnet" });
    await waitFor(() => c1.of("session").length > 0);
    const id = c1.of("session")[0].session.id;
    expect(c1.of("session")[0].session.model).toBe("sonnet");
    expect(a.adapters[0].options.model).toBe("sonnet");

    c1.send({ type: "set-model", sessionId: id, model: "haiku" });
    await waitFor(() => c1.of("session").at(-1)!.session.model === "haiku");
    expect(a.adapters[0].models).toEqual(["haiku"]);
    c1.send({ type: "set-model", sessionId: id, model: "مو نموذج!" });
    await waitFor(() => c1.of("error").length === 1);
    expect(c1.of("error")[0].message).toContain("اسم النموذج غير صالح");

    a.adapters[0].host.onModels?.([{ value: "haiku", label: "Haiku" }]);
    await waitFor(() => c1.of("models").length === 1);
    const late = await connect(a.h);
    expect(late.of("models")).toEqual([{ type: "models", engine: "claude-code", models: [{ value: "haiku", label: "Haiku" }] }]);
    c1.ws.close();
    late.ws.close();
    await stop(a.h);

    const b = await boot();
    const c2 = await connect(b.h);
    expect(c2.of("session").find((e) => e.session.id === id)!.session.model).toBe("haiku");
    expect(b.adapters[0].options.model).toBe("haiku");
    c2.send({ type: "set-model", sessionId: id, model: "default" });
    await waitFor(() => c2.of("session").filter((e) => e.session.id === id).length > 1);
    expect(c2.of("session").at(-1)!.session.model).toBeUndefined();
  });

  it("الحذف يمسح الملفات، وحذف جلسة شغّالة يُرفض", async () => {
    const { h } = await boot();
    const c = await connect(h);
    const id = await startSession(c);
    c.send({ type: "prompt", sessionId: id, text: "مرحبا" });
    await waitFor(() => c.of("session").some((e) => e.session.status === "running"));
    const files = [`${id}.json`, `${id}.jsonl`].map((f) => path.join(sessionsDir(), f));
    expect(files.every((f) => existsSync(f))).toBe(true);

    c.send({ type: "delete-session", sessionId: id });
    await waitFor(() => c.of("error").length === 1);
    expect(c.of("error")[0]).toMatchObject({ sessionId: id, message: expect.stringContaining("أوقفها") });
    expect(files.every((f) => existsSync(f))).toBe(true);
    expect(c.of("session-deleted")).toEqual([]);
  });

  it("حذف جلسة متوقفة يمسح ملفاتها ويبلّغ الواجهة، وما ترجع بعد إعادة التشغيل", async () => {
    const a = await boot();
    const c = await connect(a.h);
    const id = await startSession(c);
    c.send({ type: "prompt", sessionId: id, text: "مرحبا" });
    await waitFor(() => a.adapters[0].sent.length === 1);
    a.adapters[0].host.onTurnDone({ isError: false });
    await waitFor(() => c.of("turn-done").length === 1);

    c.send({ type: "delete-session", sessionId: id });
    await waitFor(() => c.of("session-deleted").length === 1);
    expect(readdirSync(sessionsDir())).toEqual([]);
    expect(logRecords().some((r) => r.msg === "حُذفت الجلسة وملفاتها")).toBe(true);
    c.ws.close();
    await stop(a.h);

    const b = await boot();
    const c2 = await connect(b.h);
    expect(c2.of("sync")[0].sessionIds).toEqual([]);
  });

  /** جلستان محفوظتان: الثانية فيها محادثة ودور منتهي بتكلفة، ثم الخادم يتوقف */
  async function twoSavedSessions() {
    const a = await boot();
    const c = await connect(a.h);
    const id1 = await startSession(c);
    c.send({ type: "start-session", cwd: projectDir });
    await waitFor(() => new Set(c.of("session").map((e) => e.session.id)).size === 2);
    const id2 = c.of("session").map((e) => e.session.id).find((x) => x !== id1)!;
    c.send({ type: "prompt", sessionId: id2, text: "سؤال قبل التلف" });
    await waitFor(() => a.adapters[1].sent.length === 1);
    a.adapters[1].host.onTurnDone({ usage: { inputTokens: 40, costUsd: 0.25 }, isError: false });
    await waitFor(() => c.of("turn-done").length === 1);
    c.ws.close();
    await stop(a.h);
    return { id1, id2 };
  }

  it("ملف وصفي تالف: الجلسة ما تختفي، تنبني من النسخة وسجلها وتنعلّم «مستعادة»، والأصل التالف يبقى للفحص", async () => {
    const { id1, id2 } = await twoSavedSessions();
    writeFileSync(path.join(sessionsDir(), `${id2}.json`), "{نص تالف");

    const b = await boot();
    const c2 = await connect(b.h);
    expect([...c2.of("sync")[0].sessionIds].sort()).toEqual([id1, id2].sort());
    const s = c2.of("session").map((e) => e.session).find((x) => x.id === id2)!;
    expect(s).toMatchObject({ restored: true, cwd: projectDir, engine: "claude-code" });
    expect(s.usage.costUsd).toBeCloseTo(0.25);
    expect(c2.of("session").map((e) => e.session).find((x) => x.id === id1)!.restored).toBeUndefined();
    expect(logRecords().some((r) => r.level === "warn" && r.msg === "أُعيد بناء جلسة من سجلها")).toBe(true);
    // الأصل التالف محفوظ بجانبه، والملف الوصفي الجديد سليم وفيه العلامة
    expect(readFileSync(path.join(sessionsDir(), `${id2}.json.corrupt`), "utf8")).toBe("{نص تالف");
    expect(JSON.parse(readFileSync(path.join(sessionsDir(), `${id2}.json`), "utf8"))).toMatchObject({ id: id2, restored: true });

    // السجل كامل مع سطر يشرح الاستعادة، وبعد تشغيل ثالث تبقى العلامة
    c2.send({ type: "load-history", sessionId: id2 });
    await waitFor(() => c2.of("history").length === 1);
    const events = c2.of("history")[0].events;
    expect(events.some((e) => e.type === "user-text" && e.text === "سؤال قبل التلف")).toBe(true);
    expect(events.some((e) => e.type === "notice" && e.text.includes("استُعيدت هذه الجلسة"))).toBe(true);
    c2.ws.close();
    await stop(b.h);
    const c3 = await connect((await boot()).h);
    expect(c3.of("session").map((e) => e.session).find((x) => x.id === id2)!.restored).toBe(true);
  });

  it("ملف وصفي مفقود تماماً (والسجل موجود): نفس الاستعادة", async () => {
    const { id2 } = await twoSavedSessions();
    rmSync(path.join(sessionsDir(), `${id2}.json`));
    const c2 = await connect((await boot()).h);
    expect(c2.of("session").map((e) => e.session).find((x) => x.id === id2)).toMatchObject({ restored: true, cwd: projectDir });
  });

  it("تالف وبدون نسخة احتياطية ولا شي يُنقذ منه (ما نعرف المجلد ولا المحرّك): تُتجاهل مع warn، وما يُحذف شي", async () => {
    const { id1, id2 } = await twoSavedSessions();
    writeFileSync(path.join(sessionsDir(), `${id2}.json`), "{نص تالف");
    rmSync(path.join(sessionsDir(), `${id2}.json.bak`));

    const c2 = await connect((await boot()).h);
    expect(c2.of("sync")[0].sessionIds).toEqual([id1]);
    expect(logRecords().some((r) => r.level === "warn" && r.msg === "ملف جلسة تالف؛ تجاهلته")).toBe(true);
    expect(existsSync(path.join(sessionsDir(), `${id2}.json`))).toBe(true);
    expect(existsSync(path.join(sessionsDir(), `${id2}.jsonl`))).toBe(true);
  });
});

describe("إطفاء الخادم", () => {
  it("كل الجلسات تاخذ نفس الموعد النهائي (مهلة إجمالية وحدة)، والإطفاء ينتظر إغلاقها", async () => {
    const a = await boot();
    const c = await connect(a.h);
    await startSession(c);
    c.send({ type: "start-session", cwd: projectDir });
    await waitFor(() => new Set(c.of("session").map((e) => e.session.id)).size === 2);
    for (const ad of a.adapters) ad.closeDelayMs = 300;

    const t0 = Date.now();
    await a.h.stop();
    servers.splice(servers.indexOf(a.h), 1);
    const elapsed = Date.now() - t0;

    const deadlines = a.adapters.map((ad) => ad.closeOpts[0]?.deadline);
    expect(deadlines[0]).toBeTypeOf("number");
    expect(deadlines[1]).toBe(deadlines[0]);
    expect(deadlines[0]! - t0).toBeGreaterThan(1500);
    expect(deadlines[0]! - t0).toBeLessThanOrEqual(2100);
    // ينتظر الإغلاق (300 مللي ثانية) لكن بالتوازي: مو 600
    expect(elapsed).toBeGreaterThanOrEqual(280);
    expect(elapsed).toBeLessThan(580);
  });
});

describe("المرفقات", () => {
  it("تنحفظ في مجلد الجلسة داخل مجلد البيانات، وتنحذف مع حذف الجلسة", async () => {
    const store = new SessionStore(path.join(dataDir, "sessions"));
    const adapter = new FakeAdapter();
    const s = new Session(projectDir, () => {}, "claude-code", adapter, { store });
    await s.send("شوف الملف", [{ name: "../../note.txt", mime: "text/plain", dataBase64: Buffer.from("محتوى").toString("base64") }]);
    const ev = s.history().find((e): e is Extract<HistoryEvent, { type: "user-text" }> => e.type === "user-text")!;
    const file = ev.files![0];
    expect(path.dirname(file.path)).toBe(path.join(dataDir, "uploads", s.id));
    expect(s.uploadsDir).toBe(path.join(dataDir, "uploads", s.id));
    expect(readFileSync(file.path, "utf8")).toBe("محتوى");
    expect(file.missing).toBeUndefined();
    expect(adapter.options.uploadsDir).toBe(s.uploadsDir);
    adapter.host.onTurnDone({ isError: false });
    s.delete();
    expect(existsSync(s.uploadsDir)).toBe(false);
  });

  it("مرفق قديم ما عاد موجوداً (مثل %TEMP% بعد التنظيف): السجل يعلّمه missing وما ينقل شي", () => {
    const store = new SessionStore(path.join(dataDir, "sessions"));
    const id = "11111111-2222-4333-8444-666666666666";
    const gone = path.join(os.tmpdir(), "kecode-uploads", id, "x-old.png");
    store.writer(id).append({ type: "user-text", sessionId: id, text: "صورة", files: [{ name: "old.png", path: gone }] });
    const s = new Session(projectDir, () => {}, "claude-code", new FakeAdapter(), {
      store,
      restore: { v: 1, id, engine: "claude-code", cwd: projectDir, createdAt: 1, lastActivity: 1, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }, status: "idle" },
    });
    const ev = s.history()[0] as Extract<HistoryEvent, { type: "user-text" }>;
    expect(ev.files).toEqual([{ name: "old.png", path: gone, missing: true }]);
    // الملف المحفوظ نفسه ما تغيّر (العلامة تُحسب عند التحميل)
    expect(readFileSync(path.join(store.dir, `${id}.jsonl`), "utf8")).not.toContain("missing");
    s.close();
  });
});

describe("ملف سجل الجلسة", () => {
  const ev = (text: string): HistoryEvent => ({ type: "assistant-text", sessionId: "11111111-2222-4333-8444-555555555555", text });

  it("سطر أخير تالف يتجاهل مع warn، والباقي يحمّل، والكتابة بعده تبدأ سطر جديد", () => {
    const store = new SessionStore(path.join(dataDir, "sessions"));
    const id = "11111111-2222-4333-8444-555555555555";
    const w = store.writer(id);
    w.append(ev("أول"));
    w.append(ev("ثاني"));
    // الخادم طاح في نص كتابة سطر
    appendFileSync(path.join(store.dir, `${id}.jsonl`), '{"ts":1,"type":"assistant-te');
    expect(store.readEvents(id).map((e) => (e as { text: string }).text)).toEqual(["أول", "ثاني"]);
    expect(logRecords().some((r) => r.level === "warn" && r.msg === "سطر أخير تالف في سجل الجلسة؛ تجاهلته")).toBe(true);

    // بعد إعادة التشغيل: كاتب جديد يكمل على نفس الملف بدون ما يلتصق بالسطر التالف
    store.writer(id).append(ev("ثالث"));
    expect(store.readEvents(id).map((e) => (e as { text: string }).text)).toEqual(["أول", "ثاني", "ثالث"]);
  });

  it("المعرّف لازم يكون UUID (ما نكتب أو نحذف خارج المجلد)", () => {
    const store = new SessionStore(path.join(dataDir, "sessions"));
    expect(() => store.writer("../../evil")).toThrow();
    expect(() => store.remove("..\\x")).toThrow();
  });

  it("طلب تعديل كبير بعدة ملفات وتغيير خام: كل الملفات تنقطع مع عدد أسطرها", () => {
    const big = "y\n".repeat(150_000);
    const ev: HistoryEvent = {
      type: "edit-request",
      sessionId: "s",
      edit: {
        id: "e",
        tool: "Edit",
        filePath: "a.txt",
        before: "",
        after: "",
        raw: "@@ -1 +1,2 @@\n-a\n+b\n+c\n",
        more: [{ tool: "Write", filePath: "big.txt", before: "", after: big }, { tool: "Delete", filePath: "gone.txt", before: "x\n", after: "" }],
      },
    };
    const out = compactForStorage(ev) as Extract<HistoryEvent, { type: "edit-request" }>;
    expect(out.edit).toMatchObject({ raw: "", truncated: { added: 2, removed: 1, newFile: false } });
    expect(out.edit.more).toEqual([
      { tool: "Write", filePath: "big.txt", before: "", after: "", truncated: { added: 150_000, removed: 0, newFile: true } },
      { tool: "Delete", filePath: "gone.txt", before: "", after: "", truncated: { added: 0, removed: 1, newFile: false } },
    ]);
  });

  it("تعديل كبير ينحفظ مقطوعاً مع العلامة وعدد الأسطر، والصغير كما هو", () => {
    const small: HistoryEvent = { type: "edit-request", sessionId: "s", edit: { id: "e", tool: "Edit", filePath: "a.txt", before: "a\nb", after: "a\nc" } };
    expect(compactForStorage(small)).toBe(small);
    const before = Array.from({ length: 30000 }, (_, i) => `line ${i}`).join("\n");
    const after = before.replace("line 5\n", "") + "\nnew 1\nnew 2";
    expect(Buffer.byteLength(before) + Buffer.byteLength(after)).toBeGreaterThan(MAX_STORED_EDIT_BYTES);
    const big = compactForStorage({ ...small, edit: { ...small.edit, before, after } }) as Extract<HistoryEvent, { type: "edit-request" }>;
    expect(big.edit).toEqual({ id: "e", tool: "Edit", filePath: "a.txt", before: "", after: "", truncated: { added: 2, removed: 1, newFile: false } });
    expect(lineDelta("", "x\ny")).toEqual({ added: 2, removed: 0 });
  });

  it("تعديل كبير عبر الجلسة: الواجهة تشوف المحتوى كاملاً، والسجل المحفوظ مقطوع", async () => {
    const store = new SessionStore(path.join(dataDir, "sessions"));
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const s = new Session(projectDir, (e) => events.push(e), "claude-code", adapter, { store });
    const content = "x\n".repeat(200_000);
    void adapter.host.requestApproval({ kind: "tool", tool: "Write", input: { file_path: "big.txt", content }, signal: new AbortController().signal });
    await waitFor(() => events.some((e) => e.type === "edit-request"));
    const live = events.find((e): e is Extract<ServerEvent, { type: "edit-request" }> => e.type === "edit-request")!;
    expect(live.edit.after).toBe(content);
    const stored = s.history().find((e): e is Extract<HistoryEvent, { type: "edit-request" }> => e.type === "edit-request")!;
    expect(stored.edit).toMatchObject({ filePath: "big.txt", before: "", after: "", truncated: { added: 200_000, removed: 0, newFile: true } });
    s.close();
  });
});

describe("فشل الكتابة والاستئناف", () => {
  it("فشل الكتابة على القرص ما يطيّح الجلسة: error مرة وحدة وتنبيه للواجهة", async () => {
    // مجلد الجلسات مكانه ملف عادي، فأي كتابة تفشل
    const blocked = path.join(dataDir, "not-a-dir");
    writeFileSync(blocked, "");
    const store = new SessionStore(blocked);
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const s = new Session(projectDir, (e) => events.push(e), "claude-code", adapter, { store });
    expect(s.info().unsaved).toBe(true);

    await s.send("مرحبا");
    adapter.host.onText("أهلاً");
    adapter.host.onTurnDone({ usage: { costUsd: 0.01 }, isError: false });
    expect(adapter.sent).toEqual(["مرحبا"]);
    expect(events.some((e) => e.type === "assistant-text")).toBe(true);
    expect(s.info()).toMatchObject({ status: "idle", unsaved: true });
    const errors = logRecords().filter((r) => r.level === "error" && r.msg.startsWith("تعذّر حفظ الجلسة"));
    expect(errors).toHaveLength(1);
    s.close();
  });

  it("فشل الاستئناف: سطر توضيحي في السجل، warn، ومعرّف المحرّك القديم ينمسح", async () => {
    const store = new SessionStore(path.join(dataDir, "sessions"));
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const s = new Session(projectDir, (e) => events.push(e), "claude-code", adapter, { store });
    adapter.host.onEngineSessionId("old-engine-id");
    expect(store.listMeta()[0].engineSessionId).toBe("old-engine-id");

    adapter.host.onResumeFailed("No conversation found with session ID: old-engine-id");
    expect(events.find((e) => e.type === "notice")).toMatchObject({ text: RESUME_FAILED_NOTICE });
    expect(s.history().some((e) => e.type === "notice" && e.text === RESUME_FAILED_NOTICE)).toBe(true);
    expect(store.listMeta()[0].engineSessionId).toBeUndefined();
    expect(logRecords().some((r) => r.level === "warn" && r.msg.startsWith("تعذّر استئناف جلسة المحرّك"))).toBe(true);
    s.close();
  });
});
