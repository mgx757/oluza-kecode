import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { WS_PROTOCOL, WS_TOKEN_PREFIX } from "@kecode/shared";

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

/** مجلد بيانات خاص بالمستخدم الحالي (مو داخل المشروع ولا مجلد مؤقت مشترك) */
export function userDataDir(): string {
  if (process.env.KECODE_DATA_DIR) return process.env.KECODE_DATA_DIR;
  const home = os.homedir();
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "Kecode");
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "Kecode");
  return path.join(process.env.XDG_STATE_HOME ?? path.join(home, ".local", "state"), "kecode");
}

export const defaultTokenFile = () => path.join(userDataDir(), "dev-token");

/** يكتب الرمز ذرّياً (ملف مؤقت ثم rename) حتى ما يقرأ Vite نصف ملف؛ الصلاحيات للمستخدم فقط (في ويندوز تعتمد على ACL مجلد المستخدم) */
export function writeTokenFile(file: string, token: string): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // بعض الأنظمة (ويندوز) ما تدعم chmod؛ نكمل
  }
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, token, { mode: 0o600 });
  renameSync(tmp, file);
}

/** يحذف الملف فقط إذا كان ما زال يحمل رمزنا؛ لو نسخة جديدة من الخادم كتبت رمزها (إعادة تشغيل) ما نمسحه */
export function removeTokenFile(file: string, token: string): void {
  try {
    if (tokensEqual(readFileSync(file, "utf8").trim(), token)) rmSync(file, { force: true });
  } catch {
    // الملف غير موجود أو غير مقروء؛ ما عندنا شي نحذفه
  }
}
