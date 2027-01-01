import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/** صورة في محادثة محرّك HUOM: ملف في مجلد مرفقات الجلسة، فسجل المحادثة يبقى صغيراً وتنحذف معها */
export interface StoredImage {
  path: string;
  mime: string;
}
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** النوع من محتوى الملف نفسه، مو من اسمه: ملف ثاني باسم صورة ما ينرسل */
export function imageType(b: Buffer): string | null {
  if (b.length < 12) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  const head = b.toString("latin1", 0, 12);
  if (/^GIF8[79]a/.test(head)) return "image/gif";
  if (head.startsWith("RIFF") && head.endsWith("WEBP")) return "image/webp";
  return null;
}

/** نسخة ثابتة: ملف المشروع ممكن يتغيّر أو ينحذف والمحادثة شغّالة */
export function keepImage(dir: string, data: Buffer): StoredImage | null {
  const mime = data.length <= MAX_IMAGE_BYTES ? imageType(data) : null;
  if (!mime) return null;
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `huom-img-${randomUUID()}.${mime.slice(6)}`);
  writeFileSync(file, data);
  return { path: file, mime };
}

/** رابط data للنموذج؛ null = الملف راح أو ما عاد صورة */
export function imageUrl(img: StoredImage): string | null {
  try {
    if (statSync(img.path).size > MAX_IMAGE_BYTES) return null;
    const data = readFileSync(img.path);
    const mime = imageType(data);
    return mime ? `data:${mime};base64,${data.toString("base64")}` : null;
  } catch {
    return null;
  }
}
