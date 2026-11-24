import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { CLIENT_LOG_LIMIT_PER_MIN, WS_PROTOCOL, WS_TOKEN_PREFIX, createRateLimiter, type ServerEvent } from "@seework/shared";
import { chatsDir } from "../src/chats.js";
import { userDataDir } from "../src/datadir.js";
import { Logger, setLogger, type LogRecord } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { removeDir } from "./tmp-helper.js";

let dir: string;
let server: ServerHandle | null = null;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-srvlog-"));
  setLogger(new Logger({ dir, level: "debug", console: false }));
});
afterEach(async () => {
  await server?.stop();
  server = null;
  setLogger(null);
  await removeDir(dir);
});

const logs = () => {
  const text = readdirSync(dir)
    .map((n) => readFileSync(path.join(dir, n), "utf8"))
    .join("");
  return { text, records: text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as LogRecord) };
};

const start = async (maxPayload?: number) => (server = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], maxPayload }));

const connect = (port: number, protocols: string[], origin?: string) => new WebSocket(`ws://127.0.0.1:${port}`, protocols, origin ? { origin } : undefined);

/** يرجع "open" أو رمز الرفض أو "closed" */
const outcome = (ws: WebSocket) =>
  new Promise<string | number>((resolve) => {
    ws.once("open", () => resolve("open"));
    ws.once("unexpected-response", (_r, res) => resolve(res.statusCode ?? 0));
    ws.once("error", () => {});
  });

async function waitFor(cond: () => boolean) {
  for (let i = 0; i < 150 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
}

describe("سجل الاتصالات", () => {
  it("يسجّل تشغيل الخادم وإيقافه والمنفذ", async () => {
    const h = await start();
    await h.stop();
    const { records } = logs();
    expect(records.find((r) => r.msg === "الخادم يعمل")).toMatchObject({ source: "server", level: "info", data: { port: h.port } });
    expect(records.find((r) => r.msg === "إيقاف الخادم")).toBeTruthy();
  });

  it("رفض بدون رمز / برمز غلط / Origin غريب: يُسجَّل السبب بدون أي رمز", async () => {
    const h = await start();
    const wrong = "w".repeat(8) + "RONG-token-value-9999";
    expect(await outcome(connect(h.port, []))).toBe(401);
    expect(await outcome(connect(h.port, [WS_PROTOCOL, WS_TOKEN_PREFIX + wrong]))).toBe(401);
    expect(await outcome(connect(h.port, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token], "https://evil.example"))).toBe(401);

    const { text, records } = logs();
    const rejects = records.filter((r) => r.msg === "رُفض اتصال");
    expect(rejects.map((r) => r.data?.reason)).toEqual(["رمز ناقص", "رمز غلط", "Origin مرفوض"]);
    expect(rejects.every((r) => r.source === "ws" && r.level === "warn")).toBe(true);
    expect(text).not.toContain(h.token);
    expect(text).not.toContain(wrong);
    expect(text).not.toMatch(/seework\.token/i);
  });

  it("اتصال مقبول يُسجَّل، والرسالة الكبيرة تُسجَّل كسبب قطع", async () => {
    const h = await start(2048);
    const ws = connect(h.port, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    await outcome(ws);
    ws.on("error", () => {});
    ws.send("x".repeat(5000));
    await waitFor(() => logs().records.some((r) => r.data?.reason === "رسالة كبيرة"));
    const { text, records } = logs();
    expect(records.some((r) => r.msg === "قُبل اتصال")).toBe(true);
    expect(text).not.toContain(h.token);
    expect(text).not.toContain("x".repeat(100));
  });

  it("يرسل sync بمعرّفات الجلسات الحيّة بعد الاتصال", async () => {
    const h = await start();
    const ws = connect(h.port, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    const got: ServerEvent[] = [];
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await outcome(ws);
    await waitFor(() => got.some((e) => e.type === "sync"));
    // username: اسم مستخدم النظام لعرضه في الواجهة؛ chatsDir: مجلد الدردشات المنفصلة داخل مجلد البيانات، وينتشأ فعلاً
    expect(got.find((e) => e.type === "sync")).toEqual({ type: "sync", sessionIds: [], terminalIds: [], username: os.userInfo().username, chatsDir: chatsDir() });
    expect(statSync(chatsDir()).isDirectory()).toBe(true);
    expect(chatsDir().startsWith(userDataDir())).toBe(true);
  });
});

describe("client-log", () => {
  it("يسجَّل بالمصدر ui ويُقص الطويل وتُنقّى الأسرار", async () => {
    const h = await start();
    const ws = connect(h.port, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    await outcome(ws);
    const key = "sk-ant-api03-ABCDEFGH12345678abcdefgh";
    ws.send(JSON.stringify({ type: "client-log", level: "error", origin: "window.onerror", message: "م".repeat(5000) + key, stack: "at x ".repeat(2000) }));
    ws.send(JSON.stringify({ type: "client-log", level: "error", origin: "unhandledrejection", message: `فشل مع ${key}` }));
    await waitFor(() => logs().records.filter((r) => r.source === "ui").length === 2);
    const { text, records } = logs();
    const ui = records.filter((r) => r.source === "ui");
    expect(ui[0].msg.length).toBeLessThanOrEqual(500);
    expect(ui[0].err?.stack?.length).toBeLessThanOrEqual(2000);
    expect(ui[0].data).toMatchObject({ origin: "window.onerror" });
    expect(text).not.toContain(key);
  });

  it("يحترم حد العدد في الدقيقة لكل اتصال", async () => {
    const h = await start();
    const ws = connect(h.port, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    await outcome(ws);
    for (let i = 0; i < CLIENT_LOG_LIMIT_PER_MIN + 15; i++) ws.send(JSON.stringify({ type: "client-log", level: "error", origin: "t", message: `خطأ ${i}` }));
    await waitFor(() => logs().records.some((r) => r.msg.startsWith("تجاوزت الواجهة حد")));
    const ui = logs().records.filter((r) => r.source === "ui");
    expect(ui).toHaveLength(CLIENT_LOG_LIMIT_PER_MIN);
    expect(logs().records.filter((r) => r.msg.startsWith("تجاوزت الواجهة حد"))).toHaveLength(1); // تحذير واحد فقط
  });

  it("رسالة client-log بصيغة خاطئة لا تطيّح الخادم", async () => {
    const h = await start();
    const ws = connect(h.port, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    await outcome(ws);
    ws.send(JSON.stringify({ type: "client-log", level: "error", origin: 5, message: { a: 1 } }));
    ws.send("ليس JSON");
    await waitFor(() => logs().records.some((r) => r.msg === "رسالة JSON غير صالحة"));
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });

  it("JSON سليم بس مو أمر (null ورقم ونص وبدون type): تحذير بس، بدون خطأ غير معالج", async () => {
    const h = await start();
    const ws = connect(h.port, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    await outcome(ws);
    for (const raw of ["null", "5", '"x"', "{}", '{"type":7}']) ws.send(raw);
    await waitFor(() => logs().records.filter((r) => r.msg === "رسالة بدون أمر؛ تجاهلناها").length === 5);
    expect(logs().records.some((r) => r.level === "error")).toBe(false);
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });
});

describe("createRateLimiter", () => {
  it("يسمح بـ max داخل النافذة ثم يمنع، ويفتح بعد انقضائها", () => {
    let t = 0;
    const rl = createRateLimiter(3, 1000, () => t);
    expect([rl.allow(), rl.allow(), rl.allow(), rl.allow()]).toEqual([true, true, true, false]);
    t = 1001;
    expect(rl.allow()).toBe(true);
  });
});
