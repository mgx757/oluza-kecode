import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_MEDIA_BYTES, MEDIA_CHUNK_BYTES, STORED_MEDIA, fileType, isSensitivePath, mediaType, type MediaChunk, type ServerEvent } from "@seework/shared";
import type { EngineMedia } from "./engines/types.js";
import type { Session } from "./session.js";

/**
 * صور وفيديوهات المحادثة. الواجهة تطلب الملف بأجزاء من نفس الاتصال الموثّق، فما فيه منفذ HTTP ثاني ولا رمز في رابط.
 * المسار يجي من نص الوكيل: ما ينقرأ إلا ملف نوعه معروف (fileType) ومو من ملفات الأسرار، ومكانه الحقيقي داخل مجلد الجلسة.
 */

/** أكبر صورة يحفظها SeeWork من رد المحرّك نفسه، وأكثر عدد في الدور الواحد */
export const MAX_STORED_MEDIA_BYTES = 25 * 1024 * 1024;
export const MAX_STORED_PER_TURN = 24;

const within = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return !!rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

/** المسار مثل ما كتبه الوكيل، بصيغة النظام. null = مسار ما نلمسه */
function toLocal(p: string): string | null {
  let out = p.trim();
  if (/^file:/i.test(out)) {
    try { out = fileURLToPath(out); } catch { return null; }
  }
  if (!out || out.includes("\0")) return null;
  if (process.platform === "win32") {
    // Git Bash يكتب ‎/d/app بدل D:\app
    out = out.replace(/^\/([a-zA-Z])\//, "$1:/");
    // مجرى بيانات بديل (x.txt:y.png)
    if (out.replace(/^[a-zA-Z]:/, "").includes(":")) return null;
  }
  return out;
}

/** مجلدات الجلسة: مجلدها، ونسختها، والمجلد الأصلي (النسخة تنحذف بعد الدمج وملفاتها تصير فيه) */
export function mediaRoots(s: Pick<Session, "cwd" | "workspace">): string[] {
  const { worktreePath, originalDir } = s.workspace;
  return [...new Set([s.cwd, worktreePath, originalDir].filter((d): d is string => !!d).map((d) => path.resolve(d)))];
}

/**
 * الملف الحقيقي للمسار، أو null. نقارن النص أول ثم نلمس القرص: مسار شبكة (\\server\x.png) لو انفتح يرسل بيانات دخول ويندوز.
 * وبعدها realpath، فرابط رمزي داخل المجلد ما يطلّع ملفاً من برّاه
 */
export function resolveMedia(roots: string[], wanted: string): string | null {
  const local = toLocal(wanted);
  if (!local || !fileType(local) || isSensitivePath(local)) return null;
  const candidates: string[] = [];
  for (const root of roots) {
    const abs = path.resolve(root, local);
    if (!within(root, abs)) continue;
    // نفس الملف في باقي مجلدات الجلسة
    const rel = path.relative(root, abs);
    for (const r of [root, ...roots]) candidates.push(path.join(r, rel));
  }
  for (const file of new Set(candidates)) {
    try {
      const real = realpathSync.native(file);
      if (!fileType(real) || isSensitivePath(real) || !roots.some((r) => existsSync(r) && within(realpathSync.native(r), real))) continue;
      if (statSync(real).isFile()) return real;
    } catch {
      // ما هو موجود هنا
    }
  }
  return null;
}

/** جزء من الملف يبدأ من offset. rev يتغيّر لو تغيّر الملف بين جزأين */
export function readMediaChunk(s: Pick<Session, "cwd" | "workspace" | "uploadsDir">, wanted: unknown, offset: unknown): MediaChunk {
  if (typeof wanted !== "string" || wanted.length > 2000 || typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) return { error: "missing" };
  const stored = wanted.startsWith(STORED_MEDIA);
  const file = stored ? resolveMedia([path.resolve(s.uploadsDir)], wanted.slice(STORED_MEDIA.length)) : resolveMedia(mediaRoots(s), wanted);
  if (!file) return { error: "missing" };
  let fd: number | undefined;
  try {
    const info = statSync(file);
    if (info.size > MAX_MEDIA_BYTES) return { error: "large", size: info.size };
    if (offset > info.size) return { error: "missing" };
    const data = Buffer.alloc(Math.min(MEDIA_CHUNK_BYTES, info.size - offset));
    fd = openSync(file, "r");
    const read = data.length ? readSync(fd, data, 0, data.length, offset) : 0;
    return { offset, size: info.size, mime: fileType(file)!.mime, rev: `${info.size}-${Math.round(info.mtimeMs)}`, data: data.toString("base64", 0, read) };
  } catch {
    return { error: "missing" };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** نوع الملف من بدايته، مو من اسمه ولا من اللي قاله المحرّك. SVG ما ينقبل هنا (نص) */
export function sniffMedia(b: Buffer): string | null {
  const ascii = (from: number, to: number) => b.toString("latin1", from, to);
  if (b.length < 12) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (ascii(0, 4) === "GIF8") return "gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (ascii(4, 8) === "ftyp") return /^avi[fs]/.test(ascii(8, 12)) ? "avif" : "mp4";
  if (b.readUInt32BE(0) === 0x1a45dfa3) return "webm";
  return null;
}

/** يحفظ صورة رجّعها المحرّك نفسه (مو ملف في المشروع) مع مرفقات الجلسة، فتنحذف معها. null = مو صورة أو كبيرة */
export function storeMedia(uploadsDir: string, media: EngineMedia): { file: string; size: number } | null {
  let data: Buffer;
  if ("path" in media) {
    if (!mediaType(media.path) || !path.isAbsolute(media.path) || /^[\\/]{2}/.test(media.path) || statSync(media.path).size > MAX_STORED_MEDIA_BYTES) return null;
    data = readFileSync(media.path);
  } else {
    if (media.data.length > (MAX_STORED_MEDIA_BYTES * 4) / 3 + 100) return null;
    data = Buffer.from(media.data.replace(/^data:[^,]{0,100},/, ""), "base64");
  }
  const ext = sniffMedia(data);
  if (!ext || data.length > MAX_STORED_MEDIA_BYTES) return null;
  const file = `media-${createHash("sha256").update(data).digest("hex").slice(0, 24)}.${ext}`;
  const target = path.join(uploadsDir, file);
  if (!existsSync(target)) {
    mkdirSync(uploadsDir, { recursive: true });
    if ("path" in media) copyFileSync(media.path, target);
    else writeFileSync(target, data);
  }
  return { file, size: data.length };
}

/** عدد الصور المحفوظة في الدور الحالي لكل جلسة */
const perTurn = new WeakMap<Session, { turn: number; files: Set<string> }>();

/** الأداة رجّعت صورة أو المحرّك ولّدها: تنحفظ وينكتب حدثها. الفشل ينسجّل وما يوقف الدور */
export function publishMedia(s: Session, media: EngineMedia, turn: number, sub?: string): void {
  try {
    const seen = perTurn.get(s)?.turn === turn ? perTurn.get(s)! : { turn, files: new Set<string>() };
    perTurn.set(s, seen);
    if (seen.files.size >= MAX_STORED_PER_TURN) return;
    const saved = storeMedia(s.uploadsDir, media);
    if (!saved || seen.files.has(saved.file)) return;
    seen.files.add(saved.file);
    s.publish({ type: "media", sessionId: s.id, path: `${STORED_MEDIA}${saved.file}`, ...(sub ? { sub } : {}) } satisfies Extract<ServerEvent, { type: "media" }>);
  } catch (err) {
    s.log.warn("تعذّر حفظ صورة من المحرّك", { err });
  }
}
