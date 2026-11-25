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

/** علامة داخل المجلد الجديد: يعني إنه انرحّل من Kecode، فنحافظ على رابط المسار القديم */
const MIGRATED_MARK = ".migrated-from-kecode";

/**
 * يربط المسار القديم بالجديد (junction في ويندوز، symlink في غيره).
 * ليش: بيانات كثيرة فيها مسارات مطلقة للمجلد القديم (النسخ المُدارة repos/، وملفات git داخل worktrees/،
 * ومفاتيح مشتقة من المسار مثل إعداد المشروع وعقله). الرابط يخليها كلها تشتغل بدون إعادة كتابة.
 */
function linkLegacy(next: string, legacy: string) {
  try {
    if (fs.existsSync(legacy)) return;
    fs.symlinkSync(next, legacy, process.platform === "win32" ? "junction" : "dir");
  } catch {
    /* فشل الربط لا يمنع التشغيل */
  }
}

/** ترحيل لمرة واحدة: ينقل مجلد البيانات القديم (Kecode/kecode) إلى الجديد إذا القديم موجود والجديد لا، ويترك رابط مكان القديم */
function migrateLegacyDataDir(next: string, legacy: string) {
  if (migrated) return;
  migrated = true;
  try {
    if (fs.existsSync(legacy) && !fs.existsSync(next)) {
      fs.mkdirSync(path.dirname(next), { recursive: true });
      fs.renameSync(legacy, next);
      fs.writeFileSync(path.join(next, MIGRATED_MARK), "");
    }
    // الرابط يرجع لو انحذف (أو لو الترحيل صار قبل إضافة هذي الخطوة وانحطت العلامة يدوياً)
    if (fs.existsSync(path.join(next, MIGRATED_MARK))) linkLegacy(next, legacy);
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
