import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync, type Stats } from "node:fs";
import path from "node:path";
import { MAX_EDITOR_FILE_BYTES, MAX_EDITOR_WRITE_BYTES, type FsEntry, type FsReadProblem, type GitMark } from "@seework/shared";
import { git } from "./git.js";

/**
 * ملفات مساحة العمل (المستكشف والمحرر) داخل «جذر»: مجلد مشروع أو نسخة جلسة.
 * كل مسار من الواجهة نسبي، ويمر على resolveInRoot قبل أي قراءة أو كتابة:
 *   - بدون .. ولا مسار مطلق ولا حرف قرص ولا NUL، وبدون .git (الكتابة فيه = hooks تنشغّل)
 *   - المسار الحقيقي (بعد فك الروابط الرمزية) لازم يبقى داخل المسار الحقيقي للجذر؛ رابط معلّق يُرفض
 * أي مخالفة ترمي FsError وما يتلمس شي.
 */

export class FsError extends Error {
  constructor(
    message: string,
    readonly problem: FsReadProblem = "invalid",
  ) {
    super(message);
    this.name = "FsError";
  }
}

/** مجلدات ما تنعرض في المستكشف أبداً (بأي عمق) */
export const HIDDEN_DIRS = new Set([".git", "node_modules", "dist"]);
/** أقصى عدد عناصر في مجلد واحد بالمستكشف */
export const MAX_LIST_ENTRIES = 5000;
/** أقصى عدد ملفات في خريطة حالة git */
export const MAX_STATUS_ENTRIES = 10_000;

const WIN = process.platform === "win32";
const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** يفكك المسار النسبي لأجزاء آمنة أو يرمي. "" أو "." = الجذر نفسه */
export function splitRel(rel: unknown): string[] {
  if (typeof rel !== "string" || rel.length > 4096 || /[\0\r\n]/.test(rel)) throw new FsError("مسار غير صالح.");
  const norm = rel.replace(/\\/g, "/");
  if (norm.startsWith("/") || /^[a-zA-Z]:/.test(norm)) throw new FsError("المسار لازم يكون نسبياً داخل مساحة العمل.");
  const parts = norm.split("/").filter((s) => s !== "" && s !== ".");
  for (const s of parts) {
    if (s === "..") throw new FsError("المسار يطلع برا مساحة العمل.");
    if (s.toLowerCase() === ".git") throw new FsError("مجلد .git ممنوع.");
    // ويندوز: تدفقات بديلة (a.txt:x)، وأسماء الأجهزة، والنقطة أو المسافة بالنهاية تشير لملف ثاني
    if (WIN && (/[<>:"|?*]/.test(s) || /[. ]$/.test(s) || WIN_RESERVED.test(s))) throw new FsError("اسم ملف غير صالح.");
  }
  return parts;
}

/** p داخل root (أو هو نفسه)؛ path.relative في ويندوز ما يفرّق بين الحروف الكبيرة والصغيرة */
export function isInside(root: string, p: string): boolean {
  const r = path.relative(root, p);
  return r === "" || (r !== ".." && !r.startsWith(".." + path.sep) && !path.isAbsolute(r));
}

const lstatOrNull = (p: string): Stats | null => {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
};

/** المسار الحقيقي للجذر (يرمي لو ما هو مجلد موجود) */
export function realRoot(root: string): string {
  let real: string;
  try {
    real = realpathSync.native(root);
  } catch {
    throw new FsError("مجلد مساحة العمل غير موجود.", "missing");
  }
  if (!statSync(real).isDirectory()) throw new FsError("مساحة العمل مو مجلد.");
  return real;
}

/**
 * يحوّل مساراً نسبياً لمسار حقيقي داخل الجذر. الأجزاء غير الموجودة بعد (ملف جديد) تُلحق
 * بالمسار الحقيقي لأعمق أب موجود. rootReal لازم يكون من realRoot.
 */
export function resolveInRoot(rootReal: string, rel: unknown): { real: string; parts: string[]; exists: boolean } {
  const parts = splitRel(rel);
  const lexical = path.join(rootReal, ...parts);
  if (!isInside(rootReal, lexical)) throw new FsError("المسار يطلع برا مساحة العمل.");
  let probe = lexical;
  const rest: string[] = [];
  // lstat (مو exists): رابط رمزي معلّق موجود كرابط، ونرفضه تحت بدل ما نكتب عبره لبرا
  while (!lstatOrNull(probe)) {
    if (probe === rootReal) break;
    rest.unshift(path.basename(probe));
    probe = path.dirname(probe);
  }
  let realProbe: string;
  try {
    realProbe = realpathSync.native(probe);
  } catch {
    throw new FsError("رابط رمزي معلّق أو مسار غير صالح.");
  }
  if (!isInside(rootReal, realProbe)) throw new FsError("المسار (عبر رابط رمزي) يطلع برا مساحة العمل.");
  return { real: path.join(realProbe, ...rest), parts, exists: rest.length === 0 };
}

export const hashBytes = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

/** ثنائي: فيه NUL في أول 8KB، أو مو UTF-8 صالح */
export function isBinary(buf: Buffer): boolean {
  if (buf.subarray(0, 8192).includes(0)) return true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return false;
  } catch {
    return true;
  }
}

/** الأسماء اللي يتجاهلها .gitignore بين names داخل dir (بدون git أو برا مستودع: ولا شي) */
async function ignoredNames(dir: string, entries: FsEntry[]): Promise<Set<string>> {
  const out = new Set<string>();
  // أسماء فيها سطر جديد ما تمر على git (ونخفيها أصلاً)
  const args = entries.map((e) => (e.dir ? `${e.name}/` : e.name));
  for (let i = 0; i < args.length; i += 100) {
    const batch = args.slice(i, i + 100);
    let r;
    try {
      // -z يحتاج --stdin (والمساعد ما يمرر stdin)، فالمخرجات سطرية؛ الأسماء اللي فيها سطر جديد مستبعدة من قبل
      r = await git(["-c", "core.quotepath=false", "check-ignore", "--", ...batch], { cwd: dir, allowFail: true, timeoutMs: 15_000 });
    } catch {
      return out;
    }
    // 1 = ولا واحد متجاهل؛ 128 = مو مستودع git
    if (r.code !== 0) {
      if (r.code === 1) continue;
      return out;
    }
    for (const p of r.stdout.toString("utf8").split(/\r?\n/)) if (p) out.add(p.replace(/\/$/, ""));
  }
  return out;
}

/** محتوى مجلد واحد (المستكشف يطلب كل مجلد لما ينفتح): المجلدات أولاً ثم الملفات بالترتيب الأبجدي */
export async function listDirIn(rootReal: string, rel: unknown): Promise<FsEntry[]> {
  const { real, exists } = resolveInRoot(rootReal, rel);
  if (!exists) throw new FsError("المجلد غير موجود.", "missing");
  if (!statSync(real).isDirectory()) throw new FsError("المسار مو مجلد.");
  const entries: FsEntry[] = [];
  for (const d of readdirSync(real, { withFileTypes: true })) {
    if (HIDDEN_DIRS.has(d.name) || d.name.toLowerCase() === ".git" || /[\0\r\n]/.test(d.name)) continue;
    let dir = d.isDirectory();
    if (d.isSymbolicLink()) {
      // رابط لبرا الجذر (أو معلّق) ما ينعرض
      try {
        const target = realpathSync.native(path.join(real, d.name));
        if (!isInside(rootReal, target)) continue;
        dir = statSync(target).isDirectory();
      } catch {
        continue;
      }
    }
    entries.push({ name: d.name, dir });
    if (entries.length >= MAX_LIST_ENTRIES) break;
  }
  const ignored = await ignoredNames(real, entries);
  return entries.filter((e) => !ignored.has(e.name)).sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
}

export interface FileRead {
  content: string;
  hash: string;
  mtimeMs: number;
  size: number;
}

export async function readFileIn(rootReal: string, rel: unknown): Promise<FileRead> {
  const { real, exists, parts } = resolveInRoot(rootReal, rel);
  if (!parts.length) throw new FsError("اختر ملفاً.");
  if (!exists) throw new FsError("الملف غير موجود.", "missing");
  const st = statSync(real);
  if (!st.isFile()) throw new FsError("المسار مو ملف.");
  if (st.size > MAX_EDITOR_FILE_BYTES) throw new FsError(`الملف أكبر من ${MAX_EDITOR_FILE_BYTES / 1024} KB، فما ينفتح في المحرر.`, "too-large");
  const buf = readFileSync(real);
  if (buf.length > MAX_EDITOR_FILE_BYTES) throw new FsError(`الملف أكبر من ${MAX_EDITOR_FILE_BYTES / 1024} KB، فما ينفتح في المحرر.`, "too-large");
  if (isBinary(buf)) throw new FsError("ملف ثنائي؛ ما ينفتح في المحرر.", "binary");
  // ignoreBOM: علامة BOM تبقى في النص فترجع مع الحفظ
  return { content: new TextDecoder("utf-8", { ignoreBOM: true }).decode(buf), hash: hashBytes(buf), mtimeMs: st.mtimeMs, size: buf.length };
}

export type WriteResult = { ok: true; hash: string; mtimeMs: number } | { ok: false; conflict: true; hash: string | null };

/**
 * يحفظ ملفاً. baseHash = hash الملف وقت فتحه (null = ملف جديد). لو تغيّر الملف على القرص (أو انحذف أو انوجد)
 * يرجع conflict بدون كتابة، إلا مع force («استبدال»). الأب لازم يكون موجوداً.
 * الكتابة مباشرة فوق الملف (مو rename): تبقى صلاحياته وروابطه كما هي.
 */
export function writeFileIn(rootReal: string, rel: unknown, content: unknown, baseHash: unknown, force = false): WriteResult {
  if (typeof content !== "string") throw new FsError("محتوى غير صالح.");
  if (baseHash !== null && typeof baseHash !== "string") throw new FsError("بيانات الحفظ غير صالحة.");
  const bytes = Buffer.from(content, "utf8");
  if (bytes.length > MAX_EDITOR_WRITE_BYTES) throw new FsError(`الملف أكبر من ${MAX_EDITOR_WRITE_BYTES / 1024 / 1024} MB، فما ينحفظ من المحرر.`, "too-large");
  const { real, exists, parts } = resolveInRoot(rootReal, rel);
  if (!parts.length) throw new FsError("اختر ملفاً.");
  let current: string | null = null;
  if (exists) {
    const st = statSync(real);
    if (!st.isFile()) throw new FsError("المسار مو ملف.");
    current = hashBytes(readFileSync(real));
  } else {
    const parent = lstatOrNull(path.dirname(real));
    if (!parent?.isDirectory()) throw new FsError("المجلد الأب غير موجود.", "missing");
  }
  if (!force && current !== baseHash) return { ok: false, conflict: true, hash: current };
  writeFileSync(real, bytes);
  return { ok: true, hash: hashBytes(bytes), mtimeMs: statSync(real).mtimeMs };
}

/**
 * يقرأ مخرجات git status --porcelain=v1 -z. المسارات نسبةً لجذر المستودع؛ prefix (من rev-parse --show-prefix)
 * يقصرها على مجلد الجذر ويشيله منها.
 *   ?? = untracked، R/C = الجديد added والقديم (لـ R) deleted، D في أي عمود = deleted،
 *   A = added، تعارض الدمج (U أو AA) = modified، وDD = deleted، والباقي modified.
 * لو المسار جا مرتين (مثلاً "D " ثم "??" لملف انحذف من الـ index وبقى على القرص) الحالة غير المحذوفة تغلب.
 */
export function parsePorcelain(out: string, prefix = "", limit = MAX_STATUS_ENTRIES): { files: Record<string, GitMark>; truncated: boolean } {
  const files: Record<string, GitMark> = {};
  let count = 0;
  let truncated = false;
  const pre = prefix.replace(/\\/g, "/");
  const put = (p: string, mark: GitMark) => {
    if (pre && !p.startsWith(pre)) return;
    const rel = pre ? p.slice(pre.length) : p;
    if (!rel) return;
    const prev = files[rel];
    if (prev && mark === "deleted") return;
    if (!prev) {
      if (count >= limit) return void (truncated = true);
      count++;
    }
    files[rel] = mark;
  };
  const parts = out.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4 || e[2] !== " ") continue;
    const x = e[0];
    const y = e[1];
    const p = e.slice(3);
    if (x === "!") continue;
    if (x === "?" && y === "?") put(p, "untracked");
    else if (x === "R" || x === "C") {
      const old = parts[++i];
      if (x === "R" && old) put(old, "deleted");
      put(p, y === "D" ? "deleted" : "added");
    } else if (x === "D" && y === "D") put(p, "deleted");
    else if (x === "U" || y === "U" || (x === "A" && y === "A")) put(p, "modified");
    else if (x === "D" || y === "D") put(p, "deleted");
    else if (x === "A") put(p, "added");
    else put(p, "modified");
  }
  return { files, truncated };
}

/** حالة git للجذر؛ git = false لو الجذر مو داخل مستودع */
export async function gitStatusIn(rootReal: string): Promise<{ git: boolean; files: Record<string, GitMark>; truncated: boolean }> {
  const pre = await git(["rev-parse", "--show-prefix"], { cwd: rootReal, allowFail: true, timeoutMs: 15_000 }).catch(() => null);
  if (!pre || pre.code !== 0) return { git: false, files: {}, truncated: false };
  const r = await git(["-c", "core.quotepath=false", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"], { cwd: rootReal, timeoutMs: 60_000 });
  return { git: true, ...parsePorcelain(r.stdout.toString("utf8"), pre.stdout.toString("utf8").trim()) };
}
