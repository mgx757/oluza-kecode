import { createReadStream } from "node:fs";
import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { AddressInfo } from "node:net";
import { REMOTE_API, REMOTE_WS_PATH } from "@seework/shared";
import { scope } from "../log.js";
import type { ChallengeStore } from "./challenges.js";
import type { PairingManager } from "./pairing.js";
import { resolveStatic } from "./staticFiles.js";
import type { TlsMaterial } from "./tailnet.js";

const log = scope("remote");

/** أقصى حجم لطلب الإقران */
export const MAX_PAIR_BODY = 8 * 1024;
/** معرّف طلب إقران (128 بت base64url) */
const REQUEST_ID = /^[A-Za-z0-9_-]{22}$/;

export interface RemoteListenerOptions {
  /** عنوان الربط: عنوان Tailscale بس (والاختبارات 127.0.0.1) */
  bindHost: string;
  port: number;
  /** اسم الجهاز في الـ tailnet: Host والـ Origin لازم يطابقونه */
  dnsName: string;
  tls: TlsMaterial;
  webRoot: string;
  challenges: ChallengeStore;
  pairing: PairingManager;
  /** زر في إشعار الجوال؛ false = الرمز غلط أو منتهي أو الطلب انحل */
  onPushAction?: (token: unknown, approve: unknown) => Promise<boolean>;
  /** طلب ترقية WebSocket عدّى فحص المسار والـ Host والـ Origin؛ المصادقة عند المستدعي */
  onUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
}

/** عنوان المرسل بدون بادئة IPv6 للـ IPv4 */
export const remoteAddress = (req: IncomingMessage) => (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");

/**
 * المستمع البعيد: HTTPS بس، على عنوان واحد. كل طلب يمر بفحص Host (ضد DNS rebinding)؛ /api و/ws يحتاجون Origin مطابق
 * (أو Sec-Fetch-Site: same-origin لطلبات GET اللي ما يرسل فيها المتصفح Origin). الملفات الثابتة محصورة في webRoot.
 * الردود للبعيد عامة؛ السبب في السجل بس.
 */
export class RemoteListener {
  private server: Server;
  private sockets = new Set<Duplex>();
  readonly origin: string;
  private readonly host: string;

  constructor(private readonly opts: RemoteListenerOptions) {
    this.host = `${opts.dnsName}:${opts.port}`.toLowerCase();
    this.origin = `https://${this.host}`;
    this.server = createServer({ cert: opts.tls.cert, key: opts.tls.key, minVersion: "TLSv1.2" }, (req, res) => this.handle(req, res));
    this.server.on("connection", (s) => {
      this.sockets.add(s);
      s.once("close", () => this.sockets.delete(s));
    });
    this.server.on("tlsClientError", () => {
      // مسح منافذ أو عميل ما يثق بالشهادة: ما يستاهل أكثر من debug
      log.debug("فشل مصافحة TLS");
    });
    this.server.on("upgrade", (req, socket, head) => this.upgrade(req, socket, head));
  }

  async start(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      this.server.once("error", onError);
      this.server.listen(this.opts.port, this.opts.bindHost, () => {
        this.server.off("error", onError);
        resolve();
      });
    });
    this.server.on("error", (err) => log.error("خطأ في المستمع البعيد", { err }));
    return (this.server.address() as AddressInfo).port;
  }

  /** شهادة جديدة بدون إعادة تشغيل */
  setTls(tls: TlsMaterial) {
    this.server.setSecureContext({ cert: tls.cert, key: tls.key });
  }

  /** يقفل المنفذ ويقطع كل الاتصالات (HTTP والـ WebSocket) فوراً */
  stop(): Promise<void> {
    return new Promise((resolve) => {
      this.server.close(() => resolve());
      for (const s of this.sockets) s.destroy();
      this.sockets.clear();
    });
  }

  private hostOk(req: IncomingMessage) {
    return (req.headers.host ?? "").toLowerCase() === this.host;
  }

  /** Origin مطابق بالضبط؛ بدونه نقبل GET لو المتصفح قال same-origin */
  private originOk(req: IncomingMessage, requireOrigin: boolean) {
    const origin = req.headers.origin;
    if (origin !== undefined) return origin.toLowerCase() === this.origin;
    return !requireOrigin && req.headers["sec-fetch-site"] === "same-origin";
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      "Content-Security-Policy": `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self' wss://${this.host}; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'`,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Strict-Transport-Security": "max-age=31536000",
      ...extra,
    };
  }

  private deny(res: ServerResponse, status: number, reason: string, req: IncomingMessage) {
    log.warn("رُفض طلب بعيد", { data: { reason, status, ip: remoteAddress(req), path: (req.url ?? "").slice(0, 80).replace(/#.*/, "") } });
    res.writeHead(status, this.headers({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }));
    res.end("مرفوض");
  }

  private json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, this.headers({ "Content-Type": "application/json", "Cache-Control": "no-store" }));
    res.end(JSON.stringify(body));
  }

  private handle(req: IncomingMessage, res: ServerResponse) {
    if (!this.hostOk(req)) return this.deny(res, 421, "Host غير مطابق", req);
    const url = req.url ?? "/";
    const pathOnly = url.split("?")[0]!;
    if (pathOnly === "/api" || pathOnly.startsWith("/api/")) return void this.api(req, res, pathOnly).catch((err) => {
      log.error("خطأ في طلب بعيد", { err });
      if (!res.headersSent) this.json(res, 500, { error: "failed" });
    });
    if (req.method !== "GET" && req.method !== "HEAD") return this.deny(res, 405, "طريقة غير مسموحة", req);
    const r = resolveStatic(this.opts.webRoot, url);
    if (r.status !== 200) {
      res.writeHead(r.status, this.headers({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }));
      return void res.end(r.status === 404 ? "غير موجود" : "طلب غير صالح");
    }
    // index.html وsw.js بدون كاش (التحديثات توصل)، والباقي ملفات ببصمة
    const fresh = /(index\.html|sw\.js|manifest\.webmanifest)$/.test(r.file) ? "no-cache" : "public, max-age=31536000, immutable";
    res.writeHead(200, this.headers({ "Content-Type": r.mime, "Cache-Control": fresh }));
    if (req.method === "HEAD") return void res.end();
    createReadStream(r.file).on("error", () => res.destroy()).pipe(res);
  }

  private async api(req: IncomingMessage, res: ServerResponse, p: string) {
    const ip = remoteAddress(req);
    const isGet = req.method === "GET";
    if (!this.originOk(req, !isGet)) return this.deny(res, 403, "Origin غير مطابق", req);
    if (isGet && p === REMOTE_API.challenge) {
      const challenge = this.opts.challenges.issue(ip);
      if (!challenge) {
        log.warn("الحد العام للـ challenges ممتلي", { data: { ip } });
        return this.json(res, 503, { error: "busy" });
      }
      return this.json(res, 200, { challenge });
    }
    if (req.method === "POST" && p === REMOTE_API.pair) {
      if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return this.deny(res, 415, "نوع المحتوى", req);
      const body = await readBody(req, MAX_PAIR_BODY);
      if (body === null) return this.deny(res, 413, "طلب إقران كبير", req);
      let input: Record<string, unknown>;
      try {
        input = JSON.parse(body) as Record<string, unknown>;
        if (!input || typeof input !== "object") throw new Error("not object");
      } catch {
        return this.json(res, 400, { error: "bad-request" });
      }
      const r = await this.opts.pairing.submit(input, ip);
      return r.status === 200 ? this.json(res, 200, { requestId: r.requestId, code: r.code }) : this.json(res, r.status, { error: r.error });
    }
    if (req.method === "POST" && p === REMOTE_API.pushAction) {
      if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return this.deny(res, 415, "نوع المحتوى", req);
      const body = await readBody(req, 1024);
      if (body === null) return this.deny(res, 413, "طلب إشعار كبير", req);
      let input: { token?: unknown; approve?: unknown } | null;
      try {
        input = JSON.parse(body) as typeof input;
      } catch {
        return this.json(res, 400, { error: "bad-request" });
      }
      const ok = (await this.opts.onPushAction?.(input?.token, input?.approve)) ?? false;
      return this.json(res, ok ? 200 : 410, { ok });
    }
    if (isGet && p.startsWith(REMOTE_API.pair + "/")) {
      const id = p.slice(REMOTE_API.pair.length + 1);
      const r = REQUEST_ID.test(id) ? this.opts.pairing.poll(id) : null;
      return r ? this.json(res, 200, r) : this.json(res, 404, { error: "not-found" });
    }
    return this.json(res, 404, { error: "not-found" });
  }

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const refuse = (status: number, reason: string) => {
      log.warn("رُفض اتصال بعيد", { data: { reason, ip: remoteAddress(req) } });
      socket.end(`HTTP/1.1 ${status} Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if ((req.url ?? "").split("?")[0] !== REMOTE_WS_PATH) return refuse(404, "مسار غير معروف");
    if (!this.hostOk(req)) return refuse(421, "Host غير مطابق");
    // المتصفح يرسل Origin دائماً مع WebSocket: بدونه أو غير مطابق = مرفوض
    if ((req.headers.origin ?? "").toLowerCase() !== this.origin) return refuse(403, "Origin غير مطابق");
    this.opts.onUpgrade(req, socket, head);
  }
}

/** يقرأ جسم الطلب بحد؛ null لو تعدّاه */
function readBody(req: IncomingMessage, max: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > max) {
        over = true;
        chunks.length = 0;
        return;
      }
      if (!over) chunks.push(c);
    });
    req.on("end", () => resolve(over ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
