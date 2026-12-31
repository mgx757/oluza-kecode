import { stat } from "node:fs/promises";
import path from "node:path";
import { relativeIfInside } from "./engines/acp-map.js";
import type { Session } from "./session.js";

/** ملف أكبر من كذا ينقرأ كامل = تنبيه: محتواه يبقى في السياق وينرسل مع كل خطوة بعده */
export const LARGE_READ_BYTES = 50 * 1024;

/** الصور وPDF ما تنحسب بحجم الملف */
const NOT_TEXT = /\.(png|jpe?g|gif|webp|bmp|ico|avif|pdf)$/i;

/** طلب يبدأ من نص الملف أو يحدد عدد أسطر قليل = الوكيل يقرأ اللي يحتاجه بس */
export function partialRead(input: Record<string, unknown> | undefined): boolean {
  const n = (v: unknown) => (typeof v === "number" || typeof v === "string" ? Number(v) : NaN);
  const limit = n(input?.limit);
  return n(input?.offset) > 1 || (limit > 0 && limit < 1000);
}

/** أوامر تعرض جزءاً من الملف (Codex يقرأ بأوامر shell) */
export const partialCommand = (command: string) => /\b(sed|head|tail|awk|select-object|select-string)\b|-(totalcount|tail|first|last|head)\b/i.test(command);

/** سطر لتعليمات الوكيل: يمنع الاستهلاك من أساسه بدل ما ننبه بعده */
export const LARGE_READS_PROMPT = `# Large files\nBefore reading a file larger than ${LARGE_READ_BYTES / 1024} KB, search it and read only the part you need. A whole file stays in the context and is sent again with every step.`;

/** الوكيل قرأ ملفاً كاملاً (بعد ما نجحت القراءة): أول مرة تنبيه بالحجم، والثانية تنبيه بالتكرار، وبعدها نسكت */
export async function noteFileRead(s: Session, file: string): Promise<void> {
  if (!s.largeReadsFn() || NOT_TEXT.test(file)) return;
  const full = path.resolve(s.cwd, file);
  const info = await stat(full).catch(() => null);
  if (!info?.isFile() || info.size <= LARGE_READ_BYTES || s.closed) return;
  const key = process.platform === "win32" ? full.toLowerCase() : full;
  const reads = (s.largeReads.get(key) ?? 0) + 1;
  s.largeReads.set(key, reads);
  if (reads > 2) return;
  const name = relativeIfInside(s.cwd, full);
  const size = info.size < 1024 * 1024 ? `${Math.round(info.size / 1024)} KB` : `${(info.size / 1024 / 1024).toFixed(1)} MB`;
  s.log.info("قراءة ملف كبير", { data: { bytes: info.size, reads } });
  s.publish({
    type: "notice",
    sessionId: s.id,
    text: reads === 1
      ? `قرأ الوكيل ملفاً كبيراً كاملاً: ${name} (${size}). يُرسل محتواه مع كل خطوة بعدها، فيرفع الاستهلاك.`
      : `قرأ الوكيل الملف الكبير نفسه مرة أخرى: ${name} (${size}). إذا أردت التوفير، فاطلب منه قراءة الجزء الذي يحتاجه فقط.`,
  });
}
