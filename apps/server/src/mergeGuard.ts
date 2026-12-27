import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync, type Stats } from "node:fs";
import path from "node:path";
import { LEGACY_NAME, type MergeGuardSettings, type MergeReview, type MergeReviewReason } from "@seework/shared";
import { git, splitZ } from "./git.js";
import type { CodeScan } from "./codeScan.js";
import type { SecretScan } from "./secretScan.js";
import type { PackageScan } from "./vulnScan.js";

/**
 * فحص ما قبل «حفظ ودمج»: وش بيدخل الـ commit لو شغّلنا git add -A في النسخة، بدون ما نلمس index.
 *
 * المصدر: git status --porcelain=v1 -z --untracked-files=all (قراءة فقط). الأحجام بـ lstat: الرابط الرمزي
 * (أو junction في ويندوز) حجمه صفر وما ندخل داخله، ولا داخل أي ملف تحت مجلد هو رابط.
 *
 * الاستبعاد: info/exclude ما يصلح لنسخة worktree (git يقرأ info/exclude المشترك في .git المستودع الأصلي فقط،
 * فالكتابة فيه تخفي الملفات في المجلد الأصلي كمان وتبقى بعد حذف النسخة). بدلها نحفظ القائمة في ملف داخل
 * مجلد git الخاص بالنسخة (.git/worktrees/<اسم>/seework-exclude) وننفّذها كـ pathspec استبعاد على status وadd.
 * الملف ينحذف مع النسخة، و.gitignore المشروع وinfo/exclude الأصلي ما يتلمسون.
 */

export interface PendingEntry {
  /** المسار نسبة لجذر النسخة بصيغة git (بدون / في الآخر) */
  path: string;
  /** رمز الحالة XY */
  status: string;
  untracked: boolean;
  deleted: boolean;
  bytes: number;
  mtime: number;
  /** رابط رمزي أو junction */
  link: boolean;
  dir: boolean;
}

const MAX_SUSPICIOUS_SHOWN = 50;
const MAX_LARGEST = 20;
const MAX_TRACKED_SHOWN = 50;
/** حدود قائمة الاستبعاد (كل عنصر وسيط لـ git؛ سطر الأوامر في ويندوز محدود) */
const MAX_EXCLUDES = 500;
const MAX_EXCLUDE_CHARS = 20_000;

const MB = 1024 * 1024;

/** نمط اسم (* و ?) → regex لاسم كامل */
function nameRegex(glob: string): RegExp {
  const re = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${re}$`, process.platform === "win32" ? "i" : "");
}

/** pathspec استبعاد حرفي من جذر النسخة */
export const excludeSpec = (p: string) => `:(top,exclude,literal)${p}`;

function safeLstat(abs: string): Stats | null {
  try {
    return lstatSync(abs);
  } catch {
    return null;
  }
}

/**
 * الملفات اللي بتدخل الـ commit. excludes = مسارات مستبعدة (pathspec) ما تنحسب.
 * ما يغيّر شي في النسخة.
 */
export async function pendingEntries(worktreePath: string, excludes: readonly string[] = []): Promise<PendingEntry[]> {
  const specs = excludes.length ? ["--", ".", ...excludes.map(excludeSpec)] : [];
  const out = await git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none", ...specs], { cwd: worktreePath, timeoutMs: 5 * 60_000 });
  const parts = splitZ(out.stdout);
  // مجلد (أو جدّ) هو رابط: ما ندخل تحته؛ نحفظ النتيجة لكل مجلد
  const linkDirs = new Map<string, boolean>();
  const underLink = (rel: string): boolean => {
    const segs = rel.split("/");
    let cur = "";
    for (let i = 0; i < segs.length - 1; i++) {
      cur = cur ? `${cur}/${segs[i]}` : segs[i]!;
      let v = linkDirs.get(cur);
      if (v === undefined) {
        v = !!safeLstat(path.join(worktreePath, ...cur.split("/")))?.isSymbolicLink();
        linkDirs.set(cur, v);
      }
      if (v) return true;
    }
    return false;
  };
  const entries: PendingEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const m = /^([ MADRCTU?!]{2}) (.*)$/s.exec(parts[i]!);
    if (!m) continue;
    const status = m[1]!;
    // إعادة التسمية والنسخ: المسار القديم يجي بعدها كعنصر مستقل
    if (/[RC]/.test(status)) i++;
    const raw = m[2]!;
    const dirMark = raw.endsWith("/");
    const rel = dirMark ? raw.slice(0, -1) : raw;
    const deleted = status[1] === "D" || (status[0] === "D" && status[1] === " ");
    const st = deleted || underLink(rel) ? null : safeLstat(path.join(worktreePath, ...rel.split("/")));
    const link = !!st?.isSymbolicLink();
    const dir = dirMark || !!st?.isDirectory();
    entries.push({ path: rel, status, untracked: status === "??", deleted, link, dir, bytes: st && !link && !dir ? st.size : 0, mtime: st ? Math.trunc(st.mtimeMs) : 0 });
  }
  return entries;
}

/** المجلدات المتتبَّعة في HEAD النسخة (مجلد build فيه كود محفوظ ما ينحسب مولّداً) */
export async function trackedDirs(worktreePath: string): Promise<Set<string>> {
  const r = await git(["ls-tree", "-r", "-d", "--name-only", "-z", "HEAD"], { cwd: worktreePath, allowFail: true, timeoutMs: 60_000 });
  return new Set(r.code === 0 ? splitZ(r.stdout) : []);
}

export interface GuardResult {
  /** null = ما فيه شي يستاهل مراجعة */
  review: MergeReview | null;
  /** مسارات «استبعد المشبوهة» (مجلدات مولّدة كاملة، وملفات حساسة أو كبيرة جديدة) */
  excludable: string[];
}

/** بصمة قائمة الملفات وحالتها والإعداد (تتغيّر لو تغيّر أي شي بين العرض والتأكيد) */
export function fingerprint(entries: readonly PendingEntry[], settings: MergeGuardSettings, secrets = ""): string {
  const h = createHash("sha256").update(JSON.stringify(settings));
  for (const e of [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) h.update(`${e.status}\0${e.path}\0${e.bytes}\0${e.mtime}\0${e.link ? 1 : 0}\n`);
  if (secrets) h.update(secrets);
  return h.digest("hex").slice(0, 32);
}

export interface Scans {
  secrets?: SecretScan;
  packages?: PackageScan;
  code?: CodeScan;
}

/** يقيّم القائمة حسب الإعداد. دالة صافية (للاختبار) */
export function evaluate(entries: readonly PendingEntry[], settings: MergeGuardSettings, tracked: ReadonlySet<string> = new Set(), { secrets, packages, code }: Scans = {}): GuardResult {
  const generated = settings.generatedDirs.map(nameRegex);
  const sensInclude = settings.sensitive.filter((p) => !p.startsWith("!")).map(nameRegex);
  const sensExclude = settings.sensitive.filter((p) => p.startsWith("!")).map((p) => nameRegex(p.slice(1)));
  const isSensitive = (name: string) => sensInclude.some((r) => r.test(name)) && !sensExclude.some((r) => r.test(name));
  const maxFile = settings.maxFileMB * MB;

  const live = entries.filter((e) => !e.deleted);
  const untracked = entries.filter((e) => e.untracked);
  const suspicious = new Map<string, "generated" | "sensitive" | "large">();
  const trackedSensitive: string[] = [];
  let genCount = 0;
  let sensCount = 0;
  let largeCount = 0;
  let bytes = 0;
  for (const e of live) {
    bytes += e.bytes;
    const segs = e.path.split("/");
    const name = segs[segs.length - 1]!;
    if (e.untracked) {
      // أنماط المجلدات المولّدة: على الجديد غير المتتبَّع فقط، وعلى مجلد مو متتبَّع أصلاً (build فيه كود محفوظ ما يطلق الفحص،
      // واستبعاده كان بيشيل تعديلات ملفاته المتتبَّعة). آخر جزء ينحسب مجلداً لو هو مجلد أو رابط (node_modules كرابط = ملف واحد عند git)
      const dirSegs = e.dir || e.link ? segs.length : segs.length - 1;
      const at = segs.slice(0, dirSegs).findIndex((s, i) => generated.some((r) => r.test(s)) && !tracked.has(segs.slice(0, i + 1).join("/")));
      if (at >= 0) {
        genCount++;
        const key = segs.slice(0, at + 1).join("/");
        if (!suspicious.has(key)) suspicious.set(key, "generated");
        continue;
      }
      if (isSensitive(name)) {
        sensCount++;
        suspicious.set(e.path, "sensitive");
        continue;
      }
      if (e.bytes > maxFile) {
        largeCount++;
        suspicious.set(e.path, "large");
      }
    } else {
      if (isSensitive(name)) {
        sensCount++;
        trackedSensitive.push(e.path);
      }
      if (e.bytes > maxFile) largeCount++;
    }
  }

  const reasons: MergeReviewReason[] = [];
  if (untracked.length > settings.maxUntracked) reasons.push("count");
  if (genCount) reasons.push("generated");
  if (sensCount) reasons.push("sensitive");
  if (largeCount) reasons.push("file-size");
  if (bytes > settings.maxTotalMB * MB) reasons.push("total-size");
  if (secrets?.findings.length) reasons.push("secret");
  if (packages?.findings.length) reasons.push("package");
  if (code?.findings.length) reasons.push("code");

  const excludable = [...suspicious.keys()];
  if (!reasons.length) return { review: null, excludable };

  const top = [...live].filter((e) => e.bytes > 0).sort((a, b) => b.bytes - a.bytes).slice(0, MAX_LARGEST);
  const groups = new Map<string, { path: string; bytes: number }[]>();
  for (const e of top) {
    const dir = e.path.includes("/") ? e.path.slice(0, e.path.lastIndexOf("/")) : "";
    const g = groups.get(dir) ?? [];
    g.push({ path: e.path, bytes: e.bytes });
    groups.set(dir, g);
  }
  const largest = [...groups].map(([dir, files]) => ({ dir, files })).sort((a, b) => b.files[0]!.bytes - a.files[0]!.bytes);

  return {
    excludable,
    review: {
      fingerprint: fingerprint(entries, settings, `${secrets?.digest ?? ""}${packages?.digest ?? ""}${code?.digest ?? ""}`),
      reasons,
      settings,
      counts: { files: entries.length, untracked: untracked.length, bytes, generated: genCount, sensitive: sensCount, large: largeCount },
      largest,
      suspicious: [...suspicious].slice(0, MAX_SUSPICIOUS_SHOWN).map(([p, why]) => ({ path: p, why })),
      trackedSensitive: trackedSensitive.slice(0, MAX_TRACKED_SHOWN),
      ...(secrets?.findings.length ? { secrets: secrets.findings } : {}),
      ...(packages?.findings.length ? { packages: packages.findings } : {}),
      ...(code?.findings.length ? { code: code.findings } : {}),
    },
  };
}

// ---------------------------------------------------------------- قائمة الاستبعاد الخاصة بالنسخة

/** ملف الاستبعاد داخل مجلد git الخاص بالنسخة (.git/worktrees/<اسم>/)؛ نتأكد إنه فعلاً مجلد worktree */
async function excludeFile(worktreePath: string): Promise<string> {
  const r = await git(["rev-parse", "--absolute-git-dir"], { cwd: worktreePath, timeoutMs: 10_000 });
  const gitDir = path.resolve(r.stdout.toString("utf8").trim());
  if (path.basename(path.dirname(gitDir)) !== "worktrees") throw new Error("مجلد git للنسخة غير متوقع.");
  return path.join(gitDir, "seework-exclude");
}

/** المسارات المستبعدة المحفوظة للنسخة ([] لو ما فيه) */
export async function readExcludes(worktreePath: string): Promise<string[]> {
  try {
    const file = await excludeFile(worktreePath);
    // نسخة أقدم من تغيير الاسم: استبعاداتها في الملف القديم، وأول إضافة تنقلها للجديد
    const raw = JSON.parse(readFileSync(existsSync(file) ? file : path.join(path.dirname(file), `${LEGACY_NAME}-exclude`), "utf8")) as unknown;
    return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === "string" && validExclude(p)) : [];
  } catch {
    return [];
  }
}

const validExclude = (p: string) => !!p && !/[\0\r\n]/.test(p) && !p.startsWith("/") && !p.split("/").includes("..");

/** يضيف مسارات للاستبعاد؛ يرجع القائمة الكاملة، أو null لو القائمة طويلة على سطر أوامر git */
export async function addExcludes(worktreePath: string, paths: readonly string[]): Promise<string[] | null> {
  const file = await excludeFile(worktreePath);
  const all = [...new Set([...(await readExcludes(worktreePath)), ...paths.filter(validExclude)])];
  if (all.length > MAX_EXCLUDES || all.reduce((n, p) => n + p.length + 24, 0) > MAX_EXCLUDE_CHARS) return null;
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(all));
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
  return all;
}
