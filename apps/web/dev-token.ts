import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import type { Plugin } from "vite";
import { DEV_TOKEN_PATH } from "../../packages/shared/src/constants";

// نفس مكان الكتابة في apps/server/src/auth.ts (userDataDir)؛ منفصل لأن الواجهة ما تستورد كود الخادم
export function defaultTokenFile(): string {
  const dir = process.env.SEEWORK_DATA_DIR
    ? process.env.SEEWORK_DATA_DIR
    : process.platform === "win32"
      ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "SeeWork")
      : process.platform === "darwin"
        ? path.join(os.homedir(), "Library", "Application Support", "SeeWork")
        : path.join(process.env.XDG_STATE_HOME ?? path.join(os.homedir(), ".local", "state"), "seework");
  return path.join(dir, "dev-token");
}

// حماية من DNS rebinding: موقع خارجي يوجّه اسمه لـ 127.0.0.1 فيصل Host غريب
const ALLOWED_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/;

/**
 * معالج يقدّم رمز الاتصال للواجهة في وضع التطوير. يقرأ الملف من جديد في كل طلب لأن
 * الخادم يعيد التشغيل (tsx watch) ويتغير الرمز. ما يرسل أي ترويسات CORS عمداً.
 */
export function tokenHandler(file: string) {
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (req.url?.split("?")[0] !== DEV_TOKEN_PATH) return next();
    const deny = (status: number, message: string) => {
      res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      res.end(message);
    };
    if (req.method !== "GET") return deny(405, "الطريقة غير مسموحة");
    if (!ALLOWED_HOST.test(req.headers.host ?? "")) return deny(403, "Host غير مسموح");
    // المتصفح يرسل same-origin فقط لو الطلب من صفحة الواجهة نفسها
    if (req.headers["sec-fetch-site"] !== "same-origin") return deny(403, "الطلب لازم يكون من نفس الأصل");
    let token: string;
    try {
      token = readFileSync(file, "utf8").trim();
    } catch {
      return deny(503, "الخادم غير جاهز بعد");
    }
    if (!token) return deny(503, "الخادم غير جاهز بعد");
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ token }));
  };
}

export function seeworkDevToken(file = defaultTokenFile()): Plugin {
  return {
    name: "seework-dev-token",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(tokenHandler(file));
    },
  };
}
