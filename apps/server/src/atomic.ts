import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import path from "node:path";
import { scope } from "./log.js";

const log = scope("store");

/** عدد إعادات المحاولة بعد أول فشل في إعادة التسمية (يعني حتى 6 محاولات كلها) */
export const RENAME_RETRIES = 5;
/** الفواصل بالملي ثانية بين المحاولات: متزايدة (مجموعها أقل من ثانية) */
export const RENAME_DELAYS_MS = [20, 40, 80, 160, 320];
/** ويندوز يرفض rename أحياناً لأن مضاد فيروسات أو مفهرس أو محرر يمسك الملف لحظات */
const RETRYABLE = new Set(["EPERM", "EBUSY"]);

/** العمليات الفعلية على القرص؛ تُستبدل في الاختبارات لمحاكاة رفض ويندوز وترتيب الكتابة */
export interface AtomicIo {
  open(file: string): number;
  write(fd: number, data: Buffer): void;
  fsync(fd: number): void;
  close(fd: number): void;
  rename(from: string, to: string): void;
  remove(file: string): void;
  sleep(ms: number): void;
}

const defaultIo: AtomicIo = {
  open: (file) => openSync(file, "w"),
  write: (fd, data) => {
    let off = 0;
    while (off < data.length) off += writeSync(fd, data, off);
  },
  fsync: fsyncSync,
  close: closeSync,
  rename: renameSync,
  remove: (file) => rmSync(file, { force: true }),
  // انتظار متزامن بدون استهلاك المعالج؛ الكتابة نفسها متزامنة، والانتظار نادر وقصير
  sleep: (ms) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
};

/**
 * كتابة ملف كاملة أو لا شي: ملف مؤقت بجانبه، ثم fsync (البيانات على القرص قبل الاستبدال)، ثم rename.
 * لو انقطعت الكهرباء قبل fsync نلقى الملف القديم سليماً، وبعد rename نلقى الجديد كاملاً؛ ما فيه نص ملف مقطوع.
 * rename يرفضه ويندوز بـ EPERM أو EBUSY وقت يمسك برنامج ثاني الملف: نعيد حتى 5 مرات بفاصل متزايد، وبعدها نرمي.
 */
export function atomicWriteFileSync(file: string, data: string | Buffer, io: AtomicIo = defaultIo): void {
  const tmp = `${file}.${process.pid}.tmp`;
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  try {
    const fd = io.open(tmp);
    try {
      io.write(fd, bytes);
      io.fsync(fd);
    } finally {
      io.close(fd);
    }
    for (let attempt = 0; ; attempt++) {
      try {
        io.rename(tmp, file);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (!code || !RETRYABLE.has(code) || attempt >= RENAME_RETRIES) throw err;
        log.debug("رفض النظام إعادة التسمية؛ نعيد المحاولة", { data: { code, attempt: attempt + 1, file: path.basename(file) } });
        io.sleep(RENAME_DELAYS_MS[attempt] ?? RENAME_DELAYS_MS.at(-1)!);
      }
    }
  } catch (err) {
    // ما نترك ملفاً مؤقتاً يتيماً؛ الملف الأصلي ما انلمس
    try {
      io.remove(tmp);
    } catch {
      /* ما قدرنا ننظف المؤقت: ما يؤثر */
    }
    throw err;
  }
}
