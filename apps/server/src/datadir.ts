import os from "node:os";
import path from "node:path";

/** مجلد بيانات خاص بالمستخدم الحالي (مو داخل المشروع ولا مجلد مؤقت مشترك) */
export function userDataDir(): string {
  if (process.env.KECODE_DATA_DIR) return process.env.KECODE_DATA_DIR;
  const home = os.homedir();
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "Kecode");
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "Kecode");
  return path.join(process.env.XDG_STATE_HOME ?? path.join(home, ".local", "state"), "kecode");
}

/** مجلد السجلات داخل مجلد البيانات */
export const logsDir = () => path.join(userDataDir(), "logs");

/** مجلدات المحادثات السريعة (جلسات بلا مشروع): مجلد فاضي لكل محادثة داخل مجلد البيانات */
export const scratchDir = () => path.join(userDataDir(), "chats");

/** المسار مجلد محادثة سريعة مباشرة داخل scratchDir (حماية قبل الحذف) */
export function isScratchPath(p: string): boolean {
  const rel = path.relative(scratchDir(), path.resolve(p));
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel) && !rel.includes(path.sep) && !rel.includes("/");
}
