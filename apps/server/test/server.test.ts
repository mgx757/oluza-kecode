import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ServerEvent } from "@seework/shared";
import { startServer } from "../src/server.js";
import { scratchDir } from "../src/datadir.js";

const canListen = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });

/** يفتح اتصالاً مع الرمز المعطى (بدون بروتوكولات لو token غير معرّف) */
const open = (port: number, token?: string, origin?: string) =>
  new WebSocket(`ws://127.0.0.1:${port}`, token === undefined ? [] : [WS_PROTOCOL, WS_TOKEN_PREFIX + token], origin ? { origin } : undefined);

/** يرجع "open" أو رمز HTTP للرفض في المصافحة */
const outcome = (ws: WebSocket, got: ServerEvent[] = []) =>
  new Promise<"open" | number>((resolve) => {
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    ws.once("open", () => resolve("open"));
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.once("error", () => {});
  });

/** مجلد مشروع مؤقت (مو مستودع git): ما نبدأ أي جلسة في مجلد SeeWork نفسه */
const tempProject = () => mkdtempSync(path.join(os.tmpdir(), "seework-server-proj-"));

async function waitFor(cond: () => boolean) {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
}

describe("startServer", () => {
  it("بعد stop() المنفذ يتحرر", async () => {
    const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [] });
    expect(h.port).toBeGreaterThan(0);
    expect(await canListen(h.port)).toBe(false);

    // اتصال مفتوح لا يمنع الإغلاق
    const ws = open(h.port, h.token);
    await new Promise((r) => ws.once("open", r));

    await h.stop();
    await h.stop(); // آمن الاستدعاء مرتين
    expect(await canListen(h.port)).toBe(true);
  });

  it("يرسل engines-status عند الاتصال، ويعيد الفحص عند check-engines", async () => {
    let calls = 0;
    const h = await startServer({
      port: 0,
      host: "127.0.0.1",
      checkEngines: async () => [{ engine: "claude-code", state: "ready", version: `1.0.${++calls}` }],
    });
    const ws = open(h.port, h.token);
    const got: ServerEvent[] = [];
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
    await waitFor(() => got.some((e) => e.type === "engines-status"));

    ws.send(JSON.stringify({ type: "check-engines" }));
    await waitFor(() => got.filter((e) => e.type === "engines-status").length === 2);
    expect(calls).toBe(2);
    await h.stop();
  });

  it("start-session يُرفض برسالة عربية لما Claude غير مثبّت (طريقة تسجيل الدخول الافتراضية)", async () => {
    // التثبيت يهم طريقة تسجيل الدخول فقط؛ طريقة المفتاح تستخدم Claude المضمّن في SDK
    const h = await startServer({
      port: 0,
      host: "127.0.0.1",
      checkEngines: async () => [{ engine: "claude-code", state: "not-installed", installCommand: "install-claude" }],
    });
    const ws = open(h.port, h.token);
    const got: ServerEvent[] = [];
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ type: "start-session", cwd: tempProject() }));
    await waitFor(() => got.some((e) => e.type === "error"));
    const err = got.find((e): e is Extract<ServerEvent, { type: "error" }> => e.type === "error")!;
    expect(err.message).toContain("غير مثبّت");
    expect(err.message).toContain("install-claude");
    const started = () => got.some((e) => e.type === "session" && e.session.engine === "huom");
    expect(started()).toBe(false);
    await h.stop();
  });
});

describe("رمز الاتصال", () => {
  const ready = [{ engine: "claude-code" as const, state: "ready" as const, version: "1.0.0" }];
  const start = (extra = {}) => startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => ready, ...extra });

  it("يولّد رمز عشوائي قوي مختلف في كل تشغيل", async () => {
    const a = await start();
    const b = await start();
    expect(a.token).toMatch(/^[0-9a-f]{64}$/);
    expect(a.token).not.toBe(b.token);
    await a.stop();
    await b.stop();
  });

  it("يقبل token مُمرَّر ويرجّعه", async () => {
    const h = await start({ token: "abc123" });
    expect(h.token).toBe("abc123");
    await h.stop();
  });

  it("اتصال بدون رمز يُرفض ولا يوصله أي حدث", async () => {
    const h = await start();
    const got: ServerEvent[] = [];
    expect(await outcome(open(h.port), got)).toBe(401);
    await new Promise((r) => setTimeout(r, 200));
    expect(got).toEqual([]);
    await h.stop();
  });

  it("رمز غلط يُرفض (وبروتوكول ثابت بدون رمز يُرفض)", async () => {
    const h = await start();
    expect(await outcome(open(h.port, "wrong"))).toBe(401);
    const almost = h.token.slice(0, -1) + (h.token.endsWith("0") ? "1" : "0");
    expect(await outcome(open(h.port, almost))).toBe(401);
    expect(await outcome(new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL]))).toBe(401);
    await h.stop();
  });

  it("رمز صحيح يتصل ويوصله حدث الجلسات وحالة المحرّكات", async () => {
    const h = await start();
    const got: ServerEvent[] = [];
    const ws = open(h.port, h.token);
    expect(await outcome(ws, got)).toBe("open");
    expect(ws.protocol).toBe(WS_PROTOCOL); // الخادم ما يرجّع الرمز في الاستجابة
    await waitFor(() => got.some((e) => e.type === "engines-status"));
    ws.send(JSON.stringify({ type: "start-session", cwd: tempProject() }));
    await waitFor(() => got.some((e) => e.type === "session"));
    await h.stop();
  });

  it("المحادثة السريعة: مجلد فاضي داخل مجلد البيانات، وينحذف مع الجلسة", async () => {
    const h = await start();
    const got: ServerEvent[] = [];
    const ws = open(h.port, h.token);
    expect(await outcome(ws, got)).toBe("open");
    await waitFor(() => got.some((e) => e.type === "engines-status"));
    ws.send(JSON.stringify({ type: "start-session", cwd: "", scratch: true, isolation: "worktree" }));
    const isScratch = (e: ServerEvent): e is Extract<ServerEvent, { type: "session" }> => e.type === "session" && !!e.session.workspace.scratch;
    await waitFor(() => got.some(isScratch));
    const s = got.find(isScratch)!.session;
    expect(s.workspace.mode).toBe("direct");
    expect(path.relative(scratchDir(), s.cwd).startsWith("..")).toBe(false);
    expect(existsSync(s.cwd)).toBe(true);
    ws.send(JSON.stringify({ type: "delete-session", sessionId: s.id }));
    await waitFor(() => got.some((e) => e.type === "session-deleted"));
    expect(existsSync(s.cwd)).toBe(false);
    await h.stop();
  });

  it("رمز صحيح مع Origin غريب يُرفض (طبقة Origin باقية)", async () => {
    const h = await start();
    expect(await outcome(open(h.port, h.token, "https://evil.example"))).toBe(401);
    expect(await outcome(open(h.port, h.token, "http://localhost:5317"))).toBe("open");
    await h.stop();
  });

  it("يقبل أصل واجهة سطح المكتب مع الرمز الصحيح فقط", async () => {
    const ordinary = await start();
    expect(await outcome(open(ordinary.port, ordinary.token, "seework://app"))).toBe(401);
    await ordinary.stop();
    const desktop = await start({ desktopOrigin: "seework://app" });
    expect(await outcome(open(desktop.port, "wrong", "seework://app"))).toBe(401);
    expect(await outcome(open(desktop.port, desktop.token, "seework://other"))).toBe(401);
    expect(await outcome(open(desktop.port, desktop.token, "seework://app"))).toBe("open");
    await desktop.stop();
  });

  it("رسالة أكبر من الحد تُرفض ويُقطع الاتصال", async () => {
    const h = await start({ maxPayload: 1024 });
    const ws = open(h.port, h.token);
    expect(await outcome(ws)).toBe("open");
    const closed = new Promise<number>((r) => ws.once("close", (code) => r(code)));
    ws.send("x".repeat(2048));
    expect(await closed).toBe(1009);
    await h.stop();
  });

  it("stop() يحذف ملف الرمز، ولا يحذف رمز نسخة أحدث", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-test-"));
    const tokenFile = path.join(dir, "sub", "dev-token");
    try {
      const h = await start({ tokenFile });
      expect(readFileSync(tokenFile, "utf8")).toBe(h.token);
      await h.stop();
      expect(existsSync(tokenFile)).toBe(false);

      // إعادة تشغيل: النسخة الجديدة كتبت رمزها قبل ما تنتهي القديمة من الإغلاق
      const old = await start({ tokenFile, token: "old-token" });
      const fresh = await start({ tokenFile, token: "new-token" });
      await old.stop();
      expect(readFileSync(tokenFile, "utf8")).toBe("new-token");
      await fresh.stop();
      expect(existsSync(tokenFile)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("حالة المحرّك بعد فشل الدخول", () => {
  it("وكيل ACP يرد auth_required: حالته تصير «يحتاج تسجيل دخول» لكل النوافذ، وإعادة الفحص ترجّعها", async () => {
    const { AcpAdapter } = await import("../src/engines/acp.js");
    const { acpAgent } = await import("../src/engines/acp-agents.js");
    const { fileURLToPath } = await import("node:url");
    const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-acp", "fake-acp.mjs");
    const fakeLog = path.join(mkdtempSync(path.join(os.tmpdir(), "seework-acp-srv-")), "fake.jsonl");
    const h = await startServer({
      port: 0,
      host: "127.0.0.1",
      checkEngines: async () => [{ engine: "grok", state: "ready", version: "1.0.106", loginCommand: "grok login" }],
      createAdapter: (engine) => new AcpAdapter(acpAgent(engine)!, { launchSpec: () => ({ file: process.execPath, args: [fake, fakeLog, "auth"] }) }),
    });
    const ws = open(h.port, h.token);
    const got: ServerEvent[] = [];
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ type: "start-session", cwd: tempProject(), engine: "grok", isolation: "direct" }));
    await waitFor(() => got.some((e) => e.type === "session"));
    const sessionId = got.find((e): e is Extract<ServerEvent, { type: "session" }> => e.type === "session")!.session.id;
    ws.send(JSON.stringify({ type: "prompt", sessionId, text: "hi" }));
    const grokState = () =>
      got.filter((e): e is Extract<ServerEvent, { type: "engines-status" }> => e.type === "engines-status").at(-1)?.statuses.find((s) => s.engine === "grok")?.state;
    await waitFor(() => grokState() === "needs-login");
    ws.send(JSON.stringify({ type: "check-engines" }));
    await waitFor(() => grokState() === "ready");
    ws.close();
    await h.stop();
  });
});
