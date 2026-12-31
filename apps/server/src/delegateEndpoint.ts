import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { callSeeWorkTool, seeworkToolList } from "./seeworkTools.js";
import type { DelegateStdio, EngineAdapter } from "./engines/types.js";
import { getLogger, scope } from "./log.js";
import type { McpGate } from "./mcpGate.js";
import type { Session } from "./session.js";

const log = scope("server");

export const DELEGATE_PATH = "/delegate";
/** أقصى حجم لطلب التفويض */
export const MAX_DELEGATE_BODY = 1024 * 1024;

/** مكان seework-mcp.mjs: جنب الكود اللي يشتغل (src في التطوير، وdist أو runtime بعد البناء)؛ null = ما انبنى معه */
export function shimPath(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const file = path.join(here, "seework-mcp.mjs");
  return existsSync(file) ? file : null;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

interface Grant {
  hash: Buffer;
  session: Session;
  /** الرمز صالح بس وهذا المحوّل هو محرّك الجلسة (تبديل المحرّك أو إغلاقه يبطله) */
  adapter: EngineAdapter;
}

/**
 * نقطة /delegate لخادم MCP المحلي: رمز عشوائي لكل جلسة أصلية (ينبطل لما محرّكها يقفل أو يتبدّل)،
 * والطلب ما يفوّض إلا لنفس الجلسة وكل استدعاء يمر على بطاقتها. loopback بس، وJSON بس، وبدون CORS، وأي طلب فيه Origin ينرفض.
 * الرمز ما ينكتب في أي سجل ولا رسالة خطأ (ومسجّل كسر عند المسجّل احتياطاً).
 */
export class DelegateEndpoint {
  private grants = new Map<string, Grant>();

  constructor(private readonly opts: { port: () => number | null; timeoutMin: () => number; gate?: McpGate; /** خوادم المستخدم الشغّالة الحين */ gates?: () => string[] }) {}

  /** أمر تشغيل الخادم المحلي لجلسة؛ رمز جديد يحل محل القديم لنفس الجلسة. null = ما يتوفر (ما انبنى الملف أو المنفذ ما انفتح) */
  stdio(s: Session): DelegateStdio | null {
    const port = this.opts.port();
    const file = shimPath();
    if (!port || !file) {
      log.warn("خادم التفويض المحلي غير متوفر؛ لن تُعرض الأداة لهذا المحرّك", { sessionId: s.id, data: { shim: !!file, port: !!port } });
      return null;
    }
    this.prune();
    const token = randomBytes(32).toString("base64url");
    getLogger().addSecret(token);
    this.grants.set(s.id, { hash: digest(token), session: s, adapter: s.adapter });
    return {
      command: process.execPath,
      args: [file],
      env: {
        SEEWORK_DELEGATE_URL: `http://127.0.0.1:${port}${DELEGATE_PATH}`,
        SEEWORK_DELEGATE_TOKEN: token,
        // الخادم داخل Electron في نسخة سطح المكتب: نفس الملف التنفيذي يشتغل كـ node
        ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
      },
      timeoutSec: this.opts.timeoutMin() * 60 + 120,
      ...(this.opts.gate ? { gates: this.opts.gates?.() ?? [] } : {}),
    };
  }

  /** يشيل الرموز اللي ما عادت صالحة (الجلسة انقفلت أو تبدّل محرّكها) */
  private prune() {
    for (const [id, g] of this.grants) if (!this.valid(g)) this.grants.delete(id);
  }

  private valid(g: Grant) {
    return !g.session.closed && g.session.adapter === g.adapter;
  }

  /** الجلسة صاحبة الرمز؛ المقارنة ثابتة الوقت مع كل الرموز (بدون خروج مبكر) */
  private find(token: string): Grant | null {
    const given = digest(token);
    let found: Grant | null = null;
    for (const g of this.grants.values()) if (timingSafeEqual(given, g.hash)) found = g;
    return found && this.valid(found) ? found : null;
  }

  /** يعالج الطلب لو مساره /delegate؛ false = مو له */
  handle(req: IncomingMessage, res: ServerResponse): boolean {
    const url = req.url ?? "";
    if (url !== DELEGATE_PATH && !url.startsWith(`${DELEGATE_PATH}?`)) return false;
    const send = (status: number, body: Record<string, unknown>) => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const refuse = (status: number, reason: string, message = "Request refused.") => {
      // السبب والعنوان بس؛ لا الرمز ولا الترويسات
      log.warn("رُفض طلب تفويض محلي", { data: { reason, status, remote: req.socket.remoteAddress } });
      send(status, { error: message });
      if (status === 413) req.destroy();
    };
    if (!LOOPBACK.has(req.socket.remoteAddress ?? "")) return refuse(403, "not-loopback"), true;
    if (req.headers.origin !== undefined) return refuse(403, "origin"), true;
    // حماية إضافية من DNS rebinding: Host لازم يكون العنوان المحلي ومنفذنا نفسه
    const port = this.opts.port();
    if (!port || (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`)) return refuse(403, "host"), true;
    if (req.method !== "POST") return refuse(405, "method"), true;
    const type = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (type !== "application/json") return refuse(415, "content-type"), true;
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > MAX_DELEGATE_BODY) return refuse(413, "too-large"), true;
    const auth = String(req.headers.authorization ?? "");
    const grant = auth.startsWith("Bearer ") ? this.find(auth.slice(7)) : null;
    if (!grant) return refuse(401, "token", "Invalid or expired token."), true;

    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_DELEGATE_BODY) {
        over = true;
        refuse(413, "too-large");
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (over) return;
      let body: { op?: unknown; args?: unknown };
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof body;
      } catch {
        return refuse(400, "json", "Invalid JSON.");
      }
      if (!body || typeof body !== "object") return refuse(400, "json", "Invalid JSON.");
      const s = grant.session;
      const { server } = body as { server?: unknown };
      if (server !== undefined) {
        const { gate } = this.opts;
        if (!gate || typeof server !== "string" || !/^[a-z0-9][\w-]{0,63}$/i.test(server)) return refuse(400, "server", "Unknown server.");
        if (body?.op === "describe") return void gate.tools(s, server).then((tools) => send(200, { tools }));
        const { tool } = body as { tool?: unknown };
        if (body?.op !== "call" || typeof tool !== "string" || !tool || tool.length > 200) return refuse(400, "op", "Unknown operation.");
        const ac = new AbortController();
        res.on("close", () => {
          if (!res.writableFinished) ac.abort();
        });
        return void gate.call(s, server, tool, body.args, ac.signal).then((result) => send(200, { result }));
      }
      // describe: أدوات الجلسة الحين (تتغيّر مع الإعدادات ووضع التخطيط)
      if (body?.op === "describe") return send(200, { tools: seeworkToolList(s) });
      if (body?.op !== "call") return refuse(400, "op", "Unknown operation.");
      // بدون اسم = delegate (الاستدعاء القديم)
      const tool = (body as { tool?: unknown }).tool ?? "delegate";
      if (typeof tool !== "string" || !/^[a-z_]{1,40}$/.test(tool)) return refuse(400, "tool", "Unknown tool.");
      // العميل قطع الاتصال (مهلة أداته أو إلغاء): التفويض يكمّل ونتيجته تنضاف للرسالة الجاية
      const ac = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) ac.abort();
      });
      void callSeeWorkTool(s, tool, body.args, ac.signal).then(
        (r) => send(200, { text: r.text, isError: r.isError, ...(r.images?.length ? { images: r.images } : {}) }),
        (err: unknown) => send(200, { text: `SeeWork tool failed: ${(err as Error).message}`, isError: true }),
      );
    });
    return true;
  }
}
