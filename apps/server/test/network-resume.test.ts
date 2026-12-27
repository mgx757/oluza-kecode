import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { toEnglish, MAX_QUEUE, WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent, type SessionInfo } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";
import { isConnectionFailure, NETWORK_GAVE_UP_NOTICE, NETWORK_LOST_NOTICE, networkRetry, RESUME_PROMPT } from "../src/sessionNetwork.js";

let dataDir: string;
let projectDir: string;
let logDir: string;
const servers: ServerHandle[] = [];

const realDelays = networkRetry.delaysMs;
beforeEach(() => {
  networkRetry.delaysMs = [30, 30];
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-network-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-network-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-network-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  networkRetry.delaysMs = realDelays;
  for (const s of servers.splice(0)) await s.stop();
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, what = "الشرط") {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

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
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  send({ type: "start-session", cwd: projectDir, isolation: "direct" });
  await waitFor(() => got.some((e) => e.type === "session"), "الجلسة");
  const id = got.find((e): e is Extract<ServerEvent, { type: "session" }> => e.type === "session")!.session.id;
  const info = (): SessionInfo => got.filter((e): e is Extract<ServerEvent, { type: "session" }> => e.type === "session" && e.session.id === id).at(-1)!.session;
  const errors = () => got.filter((e): e is Extract<ServerEvent, { type: "error" }> => e.type === "error").map((e) => e.message);
  return { ws, send, id, info, errors, got, a: adapters[0]! };
}

const LOST = { isError: true, errorMessage: "API Error: Unable to connect to API (ECONNRESET)" };

describe("انقطاع الشبكة وسط الدور", () => {
  const start = async (text = "سو المهمة") => {
    const c = await boot();
    c.send({ type: "prompt", sessionId: c.id, text });
    await waitFor(() => c.a.sent.length === 1 && c.info().status === "running", "الدور شغّال");
    const count = (type: ServerEvent["type"]) => c.got.filter((e) => e.type === type).length;
    const notices = () => c.got.flatMap((e) => (e.type === "notice" ? [e.text] : []));
    return { ...c, count, notices };
  };

  it("يكمّل لحاله: الجلسة تبقى تعمل، والقائمة تنتظر، وما يطلع خطأ", async () => {
    const c = await start();
    c.send({ type: "queue-add", sessionId: c.id, text: "بعدها" });
    await waitFor(() => c.info().queue?.length === 1, "الانتظار");
    c.a.host.onToolUse("Edit", "a.ts");
    c.a.host.onTurnDone(LOST);
    await waitFor(() => c.info().networkWait === true, "ينتظر الشبكة");
    expect(c.info().status).toBe("running");
    await waitFor(() => c.a.sent.length === 2, "الإكمال");
    expect(c.a.sent[1]).toBe(RESUME_PROMPT);
    await waitFor(() => c.info().networkRetryAt === undefined, "المحاولة بدأت");
    c.a.host.onText("كمّلت");
    await waitFor(() => !c.info().networkWait, "رجعت الشبكة");
    c.a.host.onTurnDone({ isError: false });
    await waitFor(() => c.a.sent.length === 3, "رسالة الانتظار");
    expect(c.a.sent[2]).toBe("بعدها");
    expect(c.errors()).toEqual([]);
    expect(c.notices()).toEqual([NETWORK_LOST_NOTICE]);
    // رسالة الإكمال ما تطلع كأن المستخدم كتبها
    expect(c.got.some((e) => e.type === "user-text" && e.text === RESUME_PROMPT)).toBe(false);
  });

  it("ما رجعت الشبكة: يوقف بعد آخر محاولة بالسبب، ونهاية دور وحدة لكل المحاولات الفاشلة", async () => {
    const c = await start();
    c.a.host.onTurnDone(LOST);
    for (const n of [2, 3]) {
      await waitFor(() => c.a.sent.length === n, `المحاولة ${n}`);
      if (n === 2) expect(c.count("turn-done")).toBe(1);
      c.a.host.onTurnDone(LOST);
    }
    await waitFor(() => c.info().status === "idle", "توقف");
    expect(c.info().networkWait).toBeUndefined();
    expect(c.errors()).toHaveLength(1);
    expect(c.notices()).toEqual([NETWORK_LOST_NOTICE, NETWORK_GAVE_UP_NOTICE]);
    // الواجهة الإنجليزية ما يطلع فيها عربي
    for (const n of c.notices()) expect(toEnglish(n)).not.toMatch(/[\u0600-\u06FF]/);
    expect(c.count("turn-done")).toBe(2);
    await new Promise((r) => setTimeout(r, 80));
    expect(c.a.sent).toHaveLength(3);
  });

  it("الإيقاف أثناء الانتظار يلغي الإكمال", async () => {
    networkRetry.delaysMs = [150];
    const c = await start();
    c.a.host.onTurnDone(LOST);
    await waitFor(() => c.info().networkWait === true, "ينتظر");
    c.send({ type: "interrupt", sessionId: c.id });
    await waitFor(() => c.info().status === "idle", "وقف");
    await new Promise((r) => setTimeout(r, 200));
    expect(c.a.sent).toHaveLength(1);
    expect(c.errors()).toEqual([]);
  });

  it("المستخدم أوقف الدور ثم فشل بخطأ اتصال: ما ينعاد", async () => {
    const c = await start();
    c.send({ type: "interrupt", sessionId: c.id });
    await new Promise((r) => setTimeout(r, 50));
    c.a.host.onTurnDone(LOST);
    await waitFor(() => c.info().status === "idle", "انتهى");
    await new Promise((r) => setTimeout(r, 80));
    expect(c.a.sent).toHaveLength(1);
  });

  it("رسالة من المستخدم أثناء الانتظار تحل محل الإكمال", async () => {
    networkRetry.delaysMs = [150];
    const c = await start();
    c.a.host.onTurnDone(LOST);
    await waitFor(() => c.info().networkWait === true, "ينتظر");
    // الواجهة تعرض موعد المحاولة، وزر «جرّب الحين» يرسل رسالة عادية مثل هذي
    expect(c.info().networkRetryAt).toBeGreaterThan(Date.now() - 1000);
    c.send({ type: "prompt", sessionId: c.id, text: "رجعت الشبكة" });
    await waitFor(() => c.a.sent.length === 2, "رسالته");
    await new Promise((r) => setTimeout(r, 200));
    expect(c.a.sent).toEqual(["سو المهمة", "رجعت الشبكة"]);
    expect(c.info().networkRetryAt).toBeUndefined();
  });

  it("عملية المحرّك طلعت ونحن ننتظر: الإكمال يبقى", async () => {
    const c = await start();
    c.a.host.onTurnDone(LOST);
    c.a.host.onEnded();
    await waitFor(() => c.a.sent.length === 2, "الإكمال");
    expect(c.info().status).toBe("running");
  });

  it("Claude يكتب خطأ الاتصال كرد: ما يطلع إلا لو ما قدرنا نكمّل", async () => {
    networkRetry.delaysMs = [30];
    const c = await start();
    c.a.host.onText(LOST.errorMessage, "unknown");
    c.a.host.onTurnDone({ isError: true });
    await waitFor(() => c.a.sent.length === 2, "الإكمال");
    expect(c.count("assistant-text")).toBe(0);
    c.a.host.onText(LOST.errorMessage, "unknown");
    c.a.host.onTurnDone({ isError: true });
    await waitFor(() => c.errors().length === 1, "الخطأ");
    expect(c.errors()[0]).toContain("ECONNRESET");
  });

  it("المحرّك يعيد الاتصال بنفسه: الحالة تنعرض وترجع مع أول شي ينتجه", async () => {
    const c = await start();
    c.a.host.onNetwork!(true);
    await waitFor(() => c.info().networkWait === true, "ينتظر");
    c.a.host.onToolUse("Read", "a.ts");
    await waitFor(() => !c.info().networkWait, "رجع");
    expect(c.a.sent).toHaveLength(1);
  });

  it("ما نعيد إلا أخطاء الاتصال", async () => {
    expect(isConnectionFailure({ isError: true, errorMessage: "API Error: Connection error." })).toBe(true);
    expect(isConnectionFailure({ isError: true, errorMessage: "rate limit exceeded" })).toBe(false);
    expect(isConnectionFailure({ isError: true, errorMessage: "fetch failed", network: false })).toBe(false);
    expect(isConnectionFailure({ isError: false, network: true })).toBe(false);
    const c = await start();
    c.a.host.onTurnDone({ isError: true, errorMessage: "usage limit reached" });
    await waitFor(() => c.errors().length === 1, "الخطأ");
    expect(c.info().status).toBe("idle");
    expect(c.a.sent).toHaveLength(1);
  });
});
