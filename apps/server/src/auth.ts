import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { WS_PROTOCOL, WS_TOKEN_PREFIX } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

const log = scope("server");

/** رمز عشوائي من 32 بايت (256 بت) بصيغة hex */
export const generateToken = () => randomBytes(32).toString("hex");

/** مقارنة بزمن ثابت؛ نهشّر الطرفين أولاً حتى لا يتسرب الطول ولا يرمي timingSafeEqual */
export function tokensEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** يستخرج الرمز من ترويسة Sec-WebSocket-Protocol؛ يشترط وجود البروتوكول الثابت أيضاً */
export function tokenFromProtocolHeader(header: string | string[] | undefined): string | null {
  const list = (Array.isArray(header) ? header.join(",") : (header ?? "")).split(",").map((p) => p.trim());
  if (!list.includes(WS_PROTOCOL)) return null;
  const t = list.find((p) => p.startsWith(WS_TOKEN_PREFIX));
  return t ? t.slice(WS_TOKEN_PREFIX.length) : null;
}

export { userDataDir };

export const defaultTokenFile = () => path.join(userDataDir(), "dev-token");

/** يكتب الرمز ذرّياً (ملف مؤقت ثم rename) حتى ما يقرأ Vite نصف ملف؛ الصلاحيات للمستخدم فقط (في ويندوز تعتمد على ACL مجلد المستخدم) */
export function writeTokenFile(file: string, token: string): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // بعض الأنظمة (ويندوز) ما تدعم chmod؛ نكمل
    log.debug("تعذّر ضبط صلاحيات مجلد البيانات (chmod)");
  }
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, token, { mode: 0o600 });
  renameSync(tmp, file);
}

/** يحذف الملف فقط إذا كان ما زال يحمل رمزنا؛ لو نسخة جديدة من الخادم كتبت رمزها (إعادة تشغيل) ما نمسحه */
export function removeTokenFile(file: string, token: string): void {
  try {
    if (tokensEqual(readFileSync(file, "utf8").trim(), token)) rmSync(file, { force: true });
  } catch (err) {
    // الملف غير موجود أو غير مقروء؛ ما عندنا شي نحذفه
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn("تعذّر حذف ملف الرمز عند الإيقاف", { err });
  }
}
