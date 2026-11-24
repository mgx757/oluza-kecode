import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** توافق مع الاسم القديم: متغيرات KECODE_* تُقرأ احتياطياً إذا SEEWORK_* غير معرّف */
for (const k of Object.keys(process.env)) {
  if (!k.startsWith("KECODE_")) continue;
  const next = `SEEWORK_${k.slice("KECODE_".length)}`;
  if (process.env[next] === undefined) process.env[next] = process.env[k];
}

let migrated = false;

/** ترحيل لمرة واحدة: ينقل مجلد البيانات القديم (Kecode/kecode) إلى الجديد إذا القديم موجود والجديد لا */
function migrateLegacyDataDir(next: string, legacy: string) {
  if (migrated) return;
  migrated = true;
  try {
    if (!fs.existsSync(legacy) || fs.existsSync(next)) return;
    fs.mkdirSync(path.dirname(next), { recursive: true });
    fs.renameSync(legacy, next);
  } catch {
    /* فشل الترحيل لا يمنع التشغيل */
  }
}

/** مجلد بيانات خاص بالمستخدم الحالي (مو داخل المشروع ولا مجلد مؤقت مشترك) */
export function userDataDir(): string {
  if (process.env.SEEWORK_DATA_DIR) return process.env.SEEWORK_DATA_DIR;
  const home = os.homedir();
  let next: string;
  let legacy: string;
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    next = path.join(base, "SeeWork");
    legacy = path.join(base, "Kecode");
  } else if (process.platform === "darwin") {
    const base = path.join(home, "Library", "Application Support");
    next = path.join(base, "SeeWork");
    legacy = path.join(base, "Kecode");
  } else {
    const base = process.env.XDG_STATE_HOME ?? path.join(home, ".local", "state");
    next = path.join(base, "seework");
    legacy = path.join(base, "kecode");
  }
  migrateLegacyDataDir(next, legacy);
  return next;
}

/** مجلد السجلات داخل مجلد البيانات */
export const logsDir = () => path.join(userDataDir(), "logs");
