import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ChangedFile } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { resolveInProject } from "./edit.js";
import { assertRepoPath, assertSha, git, gitText, GitTimeout, splitZ } from "./git.js";

/**
 * لقطة لحالة ملفات المجلد كـ tree في git، بدون لمس index المستخدم ولا فروعه:
 *   1. ننسخ index المستودع لملف مؤقت (نسخة فقط، للسرعة: git يتخطى الملفات اللي ما تغيّرت حسب بيانات stat)
 *   2. GIT_INDEX_FILE=المؤقت  git add -A -- .   (المجلد الحالي فقط، والملفات المتجاهلة في .gitignore ما تدخل)
 *   3. GIT_INDEX_FILE=المؤقت  git write-tree    → معرّف الـ tree
 *   4. نحذف الملف المؤقت
 * الـ tree والـ blobs تنكتب في مخزن كائنات المستودع (.git/objects) بدون أي مرجع، وgit gc ينظفها لاحقاً.
 */

/** مهلة اللقطة الافتراضية لأوامر shell: لو المستودع ضخم نتجاوز المقارنة بدل ما نأخّر الأمر */
export const SNAPSHOT_TIMEOUT_MS = 5_000;

/** حد حجم الملف المعروض في الـ diff (كل جهة) */
export const MAX_DIFF_BYTES = 256 * 1024;

/** أقصى عدد ملفات نقرأ محتواها للعرض؛ الباقي يظهر باسمه وحالته */
export const MAX_DIFF_FILES = 60;

export class SnapshotTimeout extends Error {
  constructor(readonly ms: number) {
    super(`استغرقت اللقطة أكثر من ${Math.round(ms / 1000)} ثوانٍ`);
    this.name = "SnapshotTimeout";
  }
}

/** مكان المستودع بالنسبة لمجلد الجلسة */
export interface RepoLocation {
  /** جذر المستودع (أو الـ worktree) */
  top: string;
  /** مجلد الجلسة نسبةً للجذر، بصيغة git (فارغ أو ينتهي بـ /) */
  prefix: string;
}

/** أسماء أجهزة ويندوز المحجوزة: ملف بهذا الاسم (أو باسم + امتداد) ما يقدر git يقرأه على ويندوز */
const WINDOWS_RESERVED_NAMES = ["con", "prn", "aux", "nul", "com[1-9]", "lpt[1-9]"] as const;

/**
 * استثناءات لـ git add على ويندوز: ملف اسمه nul (يطلع من أوامر مثل `2>nul` تشتغل في shell يكتب ملفات حقيقية) يكسر
 * add -A كله («short read while indexing nul»)، فتتعطل لوحة التغييرات والدمج ونقاط الحفظ. الملف يبقى في النسخة غير متتبَّع.
 * على غير ويندوز ما فيه استثناء: الاسم عادي هناك.
 * git يقارن كل ملف في المستودع بكل استثناء، فعددها يفرق كثير في المستودعات الكبيرة: لهذا com وlpt بنمط واحد لكل الأرقام.
 */
export function reservedNameExcludes(platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== "win32") return [];
  return WINDOWS_RESERVED_NAMES.flatMap((n) => [`:(top,exclude,glob,icase)**/${n}`, `:(top,exclude,glob,icase)**/${n}.*`]);
}

/** يرجع null لو المجلد مو داخل مستودع git */
export async function locateRepo(cwd: string, timeoutMs = 10_000): Promise<RepoLocation | null> {
  const r = await git(["rev-parse", "--is-inside-work-tree", "--show-toplevel", "--show-prefix"], { cwd, allowFail: true, offline: true, timeoutMs });
  if (r.code !== 0) return null;
  const [inside, top, prefix = ""] = r.stdout.toString("utf8").split(/\r?\n/);
  if (inside !== "true" || !top) return null;
  return { top: path.resolve(top), prefix: prefix.trim() };
}

/** مكان index المستودع لكل مجلد، ومعه بصمة المستودع اللي انسأل عنه git */
const indexFiles = new Map<string, { mark: string; file: string }>();

/**
 * بصمة أقرب ‎.git فوق المجلد: مكانه وهويته (ومحتواه لو ملف، في النسخ والوحدات الفرعية). تتغيّر لو المستودع انحذف أو انعمل من جديد
 * أو صار فيه مستودع أقرب، فنسأل git من جديد. null = ما لقينا، فنسأله كل مرة
 */
function repoMark(cwd: string): string | null {
  try {
    for (let dir = realpathSync.native(cwd); ; dir = path.dirname(dir)) {
      const dot = path.join(dir, ".git");
      const st = lstatSync(dot, { throwIfNoEntry: false });
      if (st) return [dot, st.ino, st.birthtimeMs, st.isFile() ? readFileSync(dot, "utf8") : existsSync(path.join(dot, "HEAD"))].join("|");
      if (path.dirname(dir) === dir) return null;
    }
  } catch {
    return null;
  }
}

/** مسار index المستودع. git يجاوب مرة لكل مستودع، بدل عملية زيادة مع كل لقطة */
async function indexFile(cwd: string, timeoutMs: number): Promise<string> {
  const mark = repoMark(cwd);
  const known = indexFiles.get(cwd);
  if (mark && known?.mark === mark) return known.file;
  const file = path.resolve(cwd, await gitText(["rev-parse", "--git-path", "index"], { cwd, timeoutMs }));
  if (mark) indexFiles.set(cwd, { mark, file });
  return file;
}

/** يأخذ لقطة لمجلد الجلسة ويرجع معرّف الـ tree؛ يرمي SnapshotTimeout لو تجاوز المهلة (مجموع كل الأوامر) */
export async function takeSnapshot(cwd: string, timeoutMs = SNAPSHOT_TIMEOUT_MS): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  const left = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new SnapshotTimeout(timeoutMs);
    return ms;
  };
  const tmpDir = path.join(userDataDir(), "tmp");
  mkdirSync(tmpDir, { recursive: true });
  const tmpIndex = path.join(tmpDir, `index-${randomUUID()}`);
  try {
    const real = await indexFile(cwd, left());
    try {
      copyFileSync(real, tmpIndex);
    } catch {
      // مستودع بدون index بعد: نبدأ من index فاضي (أبطأ، لكن صحيح)
    }
    const env = { GIT_INDEX_FILE: tmpIndex };
    await git(["add", "-A", "--", ".", ...reservedNameExcludes()], { cwd, env, hooks: false, timeoutMs: left() });
    return assertSha(await gitText(["write-tree"], { cwd, env, hooks: false, timeoutMs: left() }));
  } catch (err) {
    if (err instanceof GitTimeout) throw new SnapshotTimeout(timeoutMs);
    throw err;
  } finally {
    rmSync(tmpIndex, { force: true });
    rmSync(`${tmpIndex}.lock`, { force: true });
  }
}

/** تغيير ملف واحد بين tree-ين: المسار من جذر المستودع، ومعرّفا الـ blob قبل وبعد (أصفار = غير موجود) */
export interface TreeChange {
  status: ChangedFile["status"];
  /** المسار من جذر المستودع */
  repoPath: string;
  /** المسار من مجلد الجلسة */
  path: string;
  oldBlob: string;
  newBlob: string;
}

const ZERO = /^0+$/;

/** الملفات اللي تغيّرت بين tree-ين داخل مجلد الجلسة فقط (بدون تتبّع إعادة التسمية: النقل = حذف + إضافة) */
export async function diffTrees(loc: RepoLocation, a: string, b: string, timeoutMs = 30_000): Promise<TreeChange[]> {
  // نفس الـ tree = ما تغيّر شي، وهذا حال أغلب الأوامر
  if (a === b) return [];
  const out = await git(["diff-tree", "-r", "-z", "--no-renames", "--no-ext-diff", assertTreeish(a), assertTreeish(b)], { cwd: loc.top, timeoutMs });
  const parts = splitZ(out.stdout);
  const changes: TreeChange[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    // :100644 100644 <old> <new> M  ثم المسار
    const [oldMode, newMode, oldBlob, newBlob, code] = parts[i].replace(/^:/, "").split(" ");
    const repoPath = assertRepoPath(parts[i + 1]);
    if (loc.prefix && !repoPath.startsWith(loc.prefix)) continue;
    // الوحدات الفرعية (160000) والروابط الرمزية (120000) مو ملفات نقدر نعرضها أو نرجّعها بأمان
    if ([oldMode, newMode].some((m) => m === "160000" || m === "120000")) continue;
    const status = code === "A" ? "added" : code === "D" ? "deleted" : "modified";
    changes.push({ status, repoPath, path: repoPath.slice(loc.prefix.length), oldBlob, newBlob });
  }
  return changes;
}

/** tree أو commit^{tree} بمعرّف كامل */
function assertTreeish(s: string): string {
  const m = /^([0-9a-f]+)(\^\{tree\})?$/.exec(s);
  if (!m) throw new Error("معرّف git غير صالح");
  assertSha(m[1]);
  return s;
}

/** كم نفحص من أول الملف لنعرف إنه ثنائي (نفس git) */
const BINARY_BYTES = 8000;

/** محتوى ملف من مخزن git. الأكبر من MAX_DIFF_BYTES ما ينعرض، فنحتفظ بأوله بس */
interface Blob {
  size: number;
  content: Buffer;
}
const NO_BLOB: Blob = { size: 0, content: Buffer.alloc(0) };

/**
 * يقرأ مخرجات cat-file --batch وهي توصل: سطر «معرّف نوع حجم» ثم المحتوى ثم سطر جديد.
 * ينقرأ بالحجم مو بالأسطر، فالمحتوى يقدر يكون فيه أي شي
 */
export function blobReader(onBlob: (sha: string, blob: Blob) => void): { push(chunk: Buffer): void; done(): boolean } {
  let header = "";
  let now: { sha: string; size: number; left: number; keep: number; parts: Buffer[] } | null = null;
  return {
    push(chunk) {
      for (let at = 0; at < chunk.length; ) {
        if (!now) {
          const end = chunk.indexOf(0x0a, at);
          header += chunk.toString("latin1", at, end < 0 ? chunk.length : end);
          if (end < 0) return;
          at = end + 1;
          const m = /^([0-9a-f]+) blob (\d+)$/.exec(header);
          if (!m) throw new Error(`تعذّرت قراءة محتوى الملف من git: ${header.slice(0, 100)}`);
          const size = Number(m[2]);
          now = { sha: m[1], size, left: size, keep: size > MAX_DIFF_BYTES ? BINARY_BYTES : size, parts: [] };
          header = "";
          continue;
        }
        if (now.left > 0) {
          const part = chunk.subarray(at, at + now.left);
          if (now.keep > 0) {
            // نسخة، حتى ما يبقى الجزء الكامل من المخرجات محجوزاً عشان أوله
            const kept = Buffer.from(part.subarray(0, now.keep));
            now.parts.push(kept);
            now.keep -= kept.length;
          }
          now.left -= part.length;
          at += part.length;
          continue;
        }
        // السطر الجديد بعد المحتوى
        at++;
        onBlob(now.sha, { size: now.size, content: Buffer.concat(now.parts) });
        now = null;
      }
    },
    done: () => !now && !header,
  };
}

/** محتوى blobs كثيرة بعملية وحدة (cat-file --batch)؛ المعرّفات تتحقق قبل الإرسال */
async function readBlobs(top: string, shas: string[]): Promise<Map<string, Blob>> {
  const wanted = [...new Set(shas.filter((s) => !ZERO.test(s)).map(assertSha))];
  const map = new Map<string, Blob>();
  if (!wanted.length) return map;
  const reader = blobReader((sha, blob) => map.set(sha, blob));
  await git(["cat-file", "--batch"], { cwd: top, timeoutMs: 60_000, input: `${wanted.join("\n")}\n`, onStdout: reader.push });
  if (!reader.done() || map.size !== wanted.length) throw new Error("مخرجات git ناقصة أثناء قراءة محتوى الملفات.");
  return map;
}

const isBinary = (b: Buffer) => b.subarray(0, BINARY_BYTES).includes(0);

/** يحوّل التغييرات لملفات معروضة (المحتوى من مخزن git)، مع حدود الحجم والعدد */
export async function describeChanges(loc: RepoLocation, changes: TreeChange[]): Promise<ChangedFile[]> {
  const shown = changes.slice(0, MAX_DIFF_FILES);
  const blobs = await readBlobs(loc.top, shown.flatMap((c) => [c.oldBlob, c.newBlob]));
  const files: ChangedFile[] = shown.map((c) => {
    const before = blobs.get(c.oldBlob) ?? NO_BLOB;
    const after = blobs.get(c.newBlob) ?? NO_BLOB;
    const base = { path: c.path, status: c.status };
    if (isBinary(before.content) || isBinary(after.content)) return { ...base, before: "", after: "", binary: true };
    if (before.size > MAX_DIFF_BYTES || after.size > MAX_DIFF_BYTES) return { ...base, before: "", after: "", truncated: true };
    return { ...base, before: before.content.toString("utf8"), after: after.content.toString("utf8") };
  });
  // ملفات فوق الحد: باسمها وحالتها بدون محتوى
  for (const c of changes.slice(MAX_DIFF_FILES)) files.push({ path: c.path, status: c.status, before: "", after: "", truncated: true });
  return files;
}

/**
 * يرجّع ملفات مجلد الجلسة لحالة الـ tree "before" لكل ملف تغيّر بين before وafter:
 * المعدّل والمحذوف يرجع بمحتواه القديم (مع تحويلات git للملف نفسه، مثل نهايات الأسطر)، والجديد ينحذف.
 * كل المسارات تتحقق إنها داخل مجلد الجلسة قبل ما نلمس أي ملف. يرجع عدد الملفات.
 */
export async function restoreChanges(loc: RepoLocation, before: string, after: string): Promise<number> {
  const changes = await diffTrees(loc, before, after);
  // مجلد الجلسة كما يشوفه git (مو المسار النصي من المستخدم: ويندوز ممكن يعطي اسماً مختصراً لنفس المجلد)
  const root = path.join(loc.top, loc.prefix);
  const targets = changes.map((c) => ({ c, abs: resolveInProject(root, path.join(loc.top, c.repoPath)).abs }));
  // نجهّز المحتوى كله أولاً: لو فشلت قراءة أي ملف ما نكون غيّرنا شي
  const contents = new Map<string, Buffer>();
  for (const { c } of targets) {
    if (c.status === "added") continue;
    const r = await git(["cat-file", "--filters", `--path=${c.repoPath}`, assertSha(c.oldBlob)], { cwd: loc.top, timeoutMs: 30_000 });
    contents.set(c.repoPath, r.stdout);
  }
  for (const { c, abs } of targets) {
    if (c.status === "added") rmSync(abs, { force: true });
    else {
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, contents.get(c.repoPath)!);
    }
  }
  return targets.length;
}
