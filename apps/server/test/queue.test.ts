import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { MAX_QUEUE, WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent, type SessionInfo } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;
const servers: ServerHandle[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-queue-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-queue-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-queue-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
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

describe("قائمة انتظار الرسائل", () => {
  it("والوكيل شغّال: الرسائل تنتظر بالترتيب، تتعدّل وتنحذف، وتنرسل وحدة وحدة بعد كل دور بنموذجها", async () => {
    const c = await boot();
    c.send({ type: "prompt", sessionId: c.id, text: "first" });
    await waitFor(() => c.a.sent.length === 1 && c.info().status === "running", "الدور الأول شغّال");
    c.send({ type: "queue-add", sessionId: c.id, text: "  second  ", model: "model-b" });
    c.send({ type: "queue-add", sessionId: c.id, text: "third" });
    c.send({ type: "queue-add", sessionId: c.id, text: "drop me" });
    await waitFor(() => c.info().queue?.length === 3, "ثلاث في الانتظار");
    expect(c.info().queue!.map((q) => [q.text, q.model])).toEqual([["second", "model-b"], ["third", undefined], ["drop me", undefined]]);
    const [, third, drop] = c.info().queue!;
    c.send({ type: "queue-update", sessionId: c.id, id: third!.id, text: "third edited" });
    c.send({ type: "queue-remove", sessionId: c.id, id: drop!.id });
    await waitFor(() => c.info().queue?.length === 2 && c.info().queue![1]!.text === "third edited", "التعديل والحذف");
    // ما ينرسل شي والدور شغّال
    expect(c.a.sent).toEqual(["first"]);

    c.a.host.onTurnDone({ isError: false });
    await waitFor(() => c.a.sent.length === 2, "الثانية انرسلت");
    expect(c.a.sent[1]).toBe("second");
    expect(c.a.models.at(-1)).toBe("model-b");
    expect(c.info().queue!.map((q) => q.text)).toEqual(["third edited"]);

    c.a.host.onTurnDone({ isError: false });
    await waitFor(() => c.a.sent.length === 3, "الثالثة انرسلت");
    expect(c.a.sent[2]).toBe("third edited");
    await waitFor(() => !c.info().queue, "القائمة فضيت");
    c.ws.close();
  });

  it("رسالة معها ملف والوكيل شغّال: تنتظر آخر القائمة بملفها، وما تدخل الدور", async () => {
    const c = await boot();
    c.send({ type: "prompt", sessionId: c.id, text: "first" });
    await waitFor(() => c.a.sent.length === 1 && c.info().status === "running", "الدور الأول شغّال");
    c.send({ type: "queue-add", sessionId: c.id, text: "second" });
    const file = { name: "note.txt", mime: "text/plain", dataBase64: Buffer.from("hi").toString("base64") };
    c.send({ type: "prompt", sessionId: c.id, text: "with file", attachments: [file], later: true, clientId: "k1" });
    await waitFor(() => c.got.some((e) => e.type === "prompt-ack" && e.clientId === "k1" && e.queued === true), "التأكيد");
    await waitFor(() => c.info().queue?.length === 2, "اثنتين في الانتظار");
    expect(c.info().queue!.map((q) => [q.text, q.files?.map((f) => f.name)])).toEqual([["second", undefined], ["with file", ["note.txt"]]]);
    expect(c.a.sent).toEqual(["first"]);
    c.a.host.onTurnDone({ isError: false });
    await waitFor(() => c.a.sent.length === 2, "الثانية انرسلت");
    c.a.host.onTurnDone({ isError: false });
    await waitFor(() => c.a.sent.length === 3, "رسالة الملف انرسلت");
    await waitFor(() => c.got.some((e) => e.type === "user-text" && e.text === "with file" && e.files?.[0]?.name === "note.txt"), "الملف مع الرسالة");
    c.ws.close();
  });

  it("الجلسة فاضية: الرسالة تنرسل على طول", async () => {
    const c = await boot();
    c.send({ type: "queue-add", sessionId: c.id, text: "now" });
    await waitFor(() => c.a.sent.length === 1, "انرسلت");
    expect(c.a.sent).toEqual(["now"]);
    c.ws.close();
  });

  it("الخطأ أو الإيقاف يوقف القائمة بدون مسحها؛ «كمّل» يرسل، و«امسح» يفضيها", async () => {
    const c = await boot();
    c.send({ type: "prompt", sessionId: c.id, text: "first" });
    await waitFor(() => c.info().status === "running", "شغّال");
    c.send({ type: "queue-add", sessionId: c.id, text: "after error" });
    await waitFor(() => c.info().queue?.length === 1, "في الانتظار");
    c.a.host.onTurnDone({ isError: true, errorMessage: "boom" });
    await waitFor(() => c.info().queuePaused === true, "توقفت");
    await new Promise((r) => setTimeout(r, 100));
    expect(c.a.sent).toEqual(["first"]);

    c.send({ type: "queue-resume", sessionId: c.id });
    await waitFor(() => c.a.sent.length === 2, "انرسلت بعد كمّل");
    expect(c.a.sent[1]).toBe("after error");

    c.send({ type: "queue-add", sessionId: c.id, text: "a" });
    c.send({ type: "queue-add", sessionId: c.id, text: "b" });
    await waitFor(() => c.info().queue?.length === 2, "اثنتين");
    c.send({ type: "interrupt", sessionId: c.id });
    await waitFor(() => c.info().queuePaused === true, "الإيقاف وقّفها");
    expect(c.info().queue!.map((q) => q.text)).toEqual(["a", "b"]);
    c.send({ type: "queue-clear", sessionId: c.id });
    await waitFor(() => !c.info().queue && !c.info().queuePaused, "انمسحت");
    c.ws.close();
  });

  it("تنحفظ مع الجلسة، وترفض الفاضية وتجاوز الحد", async () => {
    const c = await boot();
    c.send({ type: "prompt", sessionId: c.id, text: "first" });
    await waitFor(() => c.info().status === "running", "شغّال");
    c.send({ type: "queue-add", sessionId: c.id, text: "   " });
    await waitFor(() => c.errors().some((m) => m.includes("فاضية")), "رفض الفاضية");
    for (let i = 0; i < MAX_QUEUE; i++) c.send({ type: "queue-add", sessionId: c.id, text: `m${i}` });
    await waitFor(() => c.info().queue?.length === MAX_QUEUE, "الحد");
    c.send({ type: "queue-add", sessionId: c.id, text: "one more" });
    await waitFor(() => c.errors().some((m) => m.includes(`أقصى عدد ${MAX_QUEUE}`)), "رفض الزيادة");
    const metas = readdirSync(dataDir, { recursive: true }).map(String).filter((f) => f.endsWith(".json") && !f.endsWith(".bak"));
    const saved = metas.map((f) => readFileSync(path.join(dataDir, f), "utf8")).find((t) => t.includes(`"queue"`));
    expect(saved && JSON.parse(saved).queue).toHaveLength(MAX_QUEUE);
    c.ws.close();
  });

  it("طلب توجيه لمحرّك بدون caps.steer (Claude): يرجع تأكيد queued والرسالة تنتظر، والمحرّك ما يستلمها وسط الدور", async () => {
    const c = await boot();
    c.send({ type: "prompt", sessionId: c.id, text: "first" });
    await waitFor(() => c.a.sent.length === 1 && c.info().status === "running", "الدور الأول شغّال");
    c.send({ type: "prompt", sessionId: c.id, text: "steer me", steer: true, clientId: "c1" });
    await waitFor(() => c.got.some((e) => e.type === "prompt-ack" && e.clientId === "c1"), "التأكيد");
    expect(c.got.find((e) => e.type === "prompt-ack" && e.clientId === "c1")).toMatchObject({ queued: true });
    expect(c.info().queue!.map((q) => q.text)).toEqual(["steer me"]);
    expect(c.a.sent).toEqual(["first"]);
    c.a.host.onTurnDone({ isError: false });
    await waitFor(() => c.a.sent.length === 2, "انرسلت بعد الدور");
    expect(c.a.sent).toEqual(["first", "steer me"]);
  });
});
