import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { LEGACY_LABEL, LEGACY_NAME } from "@seework/shared";

/**
 * مجلد البيانات، أو مجلد الاسم السابق لو هو اللي فيه البيانات. نكمل عليه بدون نقل:
 * نسخ المحادثات (git worktrees) وسجلات المحرّكات محفوظة بمساراتها الكاملة، فنقله يقطعها.
 */
export function existingDataDir(dir: string): string {
  if (existsSync(dir)) return dir;
  const old = dir.split(path.sep).map((p) => (p === "SeeWork" ? LEGACY_LABEL : p === "seework" ? LEGACY_NAME : p)).join(path.sep);
  return old !== dir && existsSync(old) ? old : dir;
}

/** مجلد بيانات خاص بالمستخدم الحالي (مو داخل المشروع ولا مجلد مؤقت مشترك) */
export function userDataDir(): string {
  if (process.env.SEEWORK_DATA_DIR) return process.env.SEEWORK_DATA_DIR;
  const home = os.homedir();
  if (process.platform === "win32") return existingDataDir(path.join(process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "SeeWork"));
  if (process.platform === "darwin") return existingDataDir(path.join(home, "Library", "Application Support", "SeeWork"));
  return existingDataDir(path.join(process.env.XDG_STATE_HOME ?? path.join(home, ".local", "state"), "seework"));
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
