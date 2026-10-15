import { existsSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { ClientCommand, EngineStatus, ServerEvent } from "@kecode/shared";
import { checkEngines as realCheckEngines } from "./engines/check.js";
import { listDir } from "./dirs.js";
import { Session } from "./session.js";

export interface ServerOptions {
  port: number;
  host: string;
  /** فاحص المحرّكات؛ يُستبدل في الاختبارات حتى لا تشتغل أدوات حقيقية */
  checkEngines?: () => Promise<EngineStatus[]>;
}

export interface ServerHandle {
  /** المنفذ الفعلي (يفيد إذا طُلب المنفذ 0) */
  port: number;
  host: string;
  /** يقفل كل الجلسات والاتصالات والمنفذ؛ آمن الاستدعاء أكثر من مرة */
  stop(): Promise<void>;
}

const MAX_RETRIES = 20;

/**
 * يشغّل الخادم ويرجع عند بدء الاستماع. ما يلمس process (لا exit ولا signals)،
 * فيصلح للتشغيل داخل العملية الرئيسية في Electron؛ الأخطاء تُرمى للمستدعي.
 */
export async function startServer({ port, host, checkEngines = realCheckEngines }: ServerOptions): Promise<ServerHandle> {
  const sessions = new Map<string, Session>();
  const clients = new Set<WebSocket>();

  const broadcast = (event: ServerEvent) => {
    const data = JSON.stringify(event);
    for (const ws of clients) if (ws.readyState === ws.OPEN) ws.send(data);
  };

  // نفحص المحرّكات مرة عند التشغيل ونحفظ النتيجة؛ أي طلب فحص أثناء فحص جارٍ يشارك نفس الوعد
  let enginesEvent: Extract<ServerEvent, { type: "engines-status" }> | null = null;
  let inflight: Promise<Extract<ServerEvent, { type: "engines-status" }>> | null = null;
  const runEngineCheck = () =>
    (inflight ??= checkEngines()
      .then((statuses) => (enginesEvent = { type: "engines-status", statuses, checkedAt: Date.now() }))
      .finally(() => (inflight = null)));
  const initialCheck = runEngineCheck().catch(() => null);

  const http = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("kecode server ok");
  });

  const wss = new WebSocketServer({
    server: http,
    // المرفقات تمر عبر هذا الاتصال كـ base64، فنرفع الحد فوق حجم أكبر ملف مسموح
    maxPayload: 64 * 1024 * 1024,
    // نرفض الاتصالات من مواقع غريبة؛ أي صفحة في متصفحك تقدر تحاول تتصل بـ localhost
    verifyClient: ({ origin }: { origin?: string }) => !origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin),
  });
  // مكتبة ws تعيد بث أخطاء المنفذ هنا؛ نعالجها في listen فنتجاهلها هنا حتى ما تتحول لخطأ غير معالج
  wss.on("error", () => {});

  wss.on("connection", (ws) => {
    clients.add(ws);
    for (const s of sessions.values()) ws.send(JSON.stringify({ type: "session", session: s.info() } satisfies ServerEvent));
    if (enginesEvent) ws.send(JSON.stringify(enginesEvent));
    else void initialCheck.then((e) => e && ws.readyState === ws.OPEN && ws.send(JSON.stringify(e)));

    ws.on("message", (raw) => {
      let cmd: ClientCommand;
      try {
        cmd = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const reply = (e: ServerEvent) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(e));
      handle(cmd, reply).catch((err) => {
        const sessionId = "sessionId" in cmd ? cmd.sessionId : undefined;
        reply({ type: "error", sessionId, message: (err as Error).message });
      });
    });
    ws.on("close", () => clients.delete(ws));
  });

  async function handle(cmd: ClientCommand, reply: (e: ServerEvent) => void) {
    if (cmd.type === "list-dir") {
      // نرد على اللي طلب فقط، ما نبث لكل النوافذ
      return reply(await listDir(cmd.path));
    }

    if (cmd.type === "check-engines") {
      return broadcast(await runEngineCheck());
    }

    if (cmd.type === "start-session") {
      const engine = cmd.engine ?? "claude-code";
      // نمنع البدء برسالة واضحة إذا ثبت أن المحرّك غير جاهز؛ غير معروف/خطأ في الفحص لا يمنع
      await initialCheck;
      const status = enginesEvent?.statuses.find((x) => x.engine === engine);
      if (status?.state === "not-installed") throw new Error(`المحرّك غير مثبّت على هذا الجهاز. ثبّته من الطرفية بالأمر: ${status.installCommand} ثم اضغط «إعادة الفحص».`);
      if (status?.state === "needs-login") throw new Error(`المحرّك يحتاج تسجيل دخول. شغّل في الطرفية: ${status.loginCommand} ثم اضغط «إعادة الفحص».`);
      const cwd = path.resolve(cmd.cwd);
      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`المجلد غير موجود: ${cwd}`);
      // Session ترمي خطأ عربي واضح إذا المحرّك غير معروف أو غير مدعوم
      const s = new Session(cwd, broadcast, engine);
      sessions.set(s.id, s);
      broadcast({ type: "session", session: s.info() });
      return;
    }

    const s = sessions.get(cmd.sessionId);
    if (!s) throw new Error("الجلسة غير موجودة");
    switch (cmd.type) {
      case "prompt":
        return s.send(cmd.text, cmd.attachments);
      case "approve":
        return s.approve(cmd.id);
      case "reject":
        return s.reject(cmd.id, cmd.reason);
      case "interrupt":
        return void s.interrupt();
    }
  }

  await listen(http, port, host);

  let stopping: Promise<void> | null = null;
  const stop = () =>
    (stopping ??= new Promise<void>((resolve) => {
      for (const s of sessions.values()) s.close();
      sessions.clear();
      for (const ws of clients) ws.terminate();
      clients.clear();
      wss.close();
      http.close(() => resolve());
      // اتصالات HTTP الخاملة (keep-alive) تمنع الإغلاق، فنقطعها
      http.closeAllConnections();
    }));

  return { port: (http.address() as AddressInfo).port, host, stop };
}

/** نفتح المنفذ مع إعادة محاولة إذا كان محجوز مؤقتاً (مثلاً أثناء إعادة التشغيل التلقائي) */
function listen(http: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let attempt = 0;
    const onError = (err: NodeJS.ErrnoException) => {
      // النسخة السابقة من الخادم ممكن لسا ماسكة المنفذ لثواني بعد إعادة التشغيل، فننتظر بدل ما نطيح
      if (err.code === "EADDRINUSE" && attempt < MAX_RETRIES) {
        attempt++;
        if (attempt === 1) console.warn(`Kecode: المنفذ ${port} مشغول، أعيد المحاولة…`);
        setTimeout(() => http.listen(port, host), 500);
        return;
      }
      http.off("error", onError);
      reject(err);
    };
    http.on("error", onError);
    http.once("listening", () => {
      http.off("error", onError);
      resolve();
    });
    http.listen(port, host);
  });
}
