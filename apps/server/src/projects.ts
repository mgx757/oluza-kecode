import { createHash } from "node:crypto";
import { copyFileSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_MERGE_GUARD, MAX_COPY_PATTERNS, MERGE_GUARD_LIMITS, type CopyInfo, type MergeGuardInfo, type MergeGuardSettings } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { git, splitZ } from "./git.js";
import { scope } from "./log.js";

/**
 * إعداد المشروع («ملفات تنسخ للنسخة»):
 *   المكان: <مجلد البيانات>/projects/<بصمة مسار المستودع>.json  (ممنوع داخل المستودع نفسه)
 *   الشكل:  { v: 1, repo: "<جذر المستودع>", copyFiles?: ["<نمط>", ...], mergeGuard?: {...}, updatedAt }
 *
 * نسخة الجلسة تبدأ من آخر commit، فالملفات المتجاهلة (.env) ما تنتقل. الإعداد يحدد أي ملفات
 * نسخها من المجلد الأصلي للنسخة عند إنشائها. الافتراضي فاضي: ما ننسخ شي بدون موافقة صريحة،
 * لأن النسخ يكرر أسرارك في مجلد ثاني على جهازك.
 *
 * الأمان: الأنماط تطابق ملفات داخل المستودع فقط (بدون .. ولا مسار مطلق ولا .git)، والمصدر يتحقق
 * بـ realpath إنه داخل المستودع (الرابط الرمزي اللي يطلع برا يُرفض)، والوجهة داخل النسخة، ولا نكتب فوق ملف موجود.
 * في السجل نكتب أسماء الملفات المنسوخة بس، مو محتواها.
 */

const log = scope("project");

/** حد حجم الملف المنسوخ وعدد الملفات (ملف يتعدى هذا مو ملف إعداد) */
export const MAX_COPY_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_COPY_FILES = 100;
const MAX_PATTERN_LENGTH = 200;
/** أقصى ملفات .env* نقترحها */
const MAX_SUGGESTED = 20;

export class ProjectConfigError extends Error {}

export const projectsDir = () => path.join(userDataDir(), "projects");

/** بصمة ثابتة لمسار المستودع (ويندوز غير حساس لحالة الحروف) */
function repoKey(top: string): string {
  const norm = path.resolve(top);
  return createHash("sha256").update(process.platform === "win32" ? norm.toLowerCase() : norm).digest("hex").slice(0, 32);
}

/** ملف إعداد المستودع، ويرفض أن يكون داخل المستودع نفسه */
function configFile(top: string): string {
  const file = path.join(projectsDir(), `${repoKey(top)}.json`);
  const rel = path.relative(path.resolve(top), file);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    throw new ProjectConfigError("مجلد بيانات SeeWork داخل المشروع نفسه؛ لا يُحفظ إعداد المشروع داخل المستودع. غيّر SEEWORK_DATA_DIR إلى مكان خارج المشروع.");
  }
  return file;
}

// ---------------------------------------------------------------- الأنماط

const hasDotGit = (segments: string[]) => segments.some((s) => s.toLowerCase() === ".git");

/**
 * يتحقق من نمط ويرجّعه بصيغة موحّدة (/ فاصل). يرمي ProjectConfigError لو النمط يطلع عن المستودع.
 * الصيغة: * أي حروف داخل المجلد، ** أي عمق، ? حرف واحد. النمط بدون / يطابق الجذر فقط (للبحث في كل المجلدات اكتب نجمتين وبعدهم / قبل الاسم).
 */
export function normalizePattern(raw: string): string {
  if (typeof raw !== "string") throw new ProjectConfigError("يجب أن يكون النمط نصاً.");
  let p = raw.trim().replace(/\\/g, "/");
  while (p.startsWith("./")) p = p.slice(2);
  if (!p) throw new ProjectConfigError("النمط فارغ.");
  if (p.length > MAX_PATTERN_LENGTH) throw new ProjectConfigError(`النمط أطول من ${MAX_PATTERN_LENGTH} حرف.`);
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(p)) throw new ProjectConfigError("يحتوي النمط على رموز تحكم.");
  if (p.startsWith("/") || /^[a-zA-Z]:/.test(p) || path.isAbsolute(p)) throw new ProjectConfigError(`«${raw.trim()}»: المسار المطلق ممنوع؛ اكتب المسار نسبةً لجذر المشروع.`);
  if (p.startsWith("!")) throw new ProjectConfigError("النفي (!) غير مدعوم.");
  const segments = p.split("/");
  if (segments.some((s) => s === "..")) throw new ProjectConfigError(`«${raw.trim()}»: .. ممنوع؛ الأنماط تطابق ملفات داخل المشروع فقط.`);
  if (segments.some((s) => s === "" ) ) throw new ProjectConfigError(`«${raw.trim()}»: مسار غير صالح.`);
  if (hasDotGit(segments)) throw new ProjectConfigError(`«${raw.trim()}»: لا يُنسخ مجلد .git أبداً.`);
  if (p.endsWith("/")) throw new ProjectConfigError(`«${raw.trim()}»: يجب أن يكون النمط ملفاً لا مجلداً.`);
  return p;
}

/** قائمة أنماط موحّدة بدون تكرار */
export function normalizePatterns(list: unknown): string[] {
  if (!Array.isArray(list)) throw new ProjectConfigError("قائمة الأنماط غير صالحة.");
  const out: string[] = [];
  for (const raw of list) {
    const p = normalizePattern(raw as string);
    if (!out.includes(p)) out.push(p);
  }
  if (out.length > MAX_COPY_PATTERNS) throw new ProjectConfigError(`الحد الأقصى ${MAX_COPY_PATTERNS} نمط.`);
  return out;
}

function patternRegex(pattern: string): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        // **/ = أي عمق (أو لا شي)؛ ** لحاله = أي شي
        if (pattern[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, process.platform === "win32" ? "i" : "");
}

// ---------------------------------------------------------------- الحفظ

export interface ProjectConfig {
  copyFiles: string[];
}

/** إعداد المستودع المحفوظ، أو null لو ما له إعداد (أو الملف تالف) */
export function readProjectConfig(top: string): ProjectConfig | null {
  let file: string;
  try {
    file = configFile(top);
  } catch {
    return null;
  }
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { v?: number; copyFiles?: unknown };
    if (raw.v !== 1 || !Array.isArray(raw.copyFiles)) return null;
    // ملف الإعداد ممكن يتعدّل يدوياً: نتحقق من الأنماط كل مرة، والغلط يُتجاهل
    const ok: string[] = [];
    for (const p of raw.copyFiles) {
      try {
        ok.push(normalizePattern(p as string));
      } catch (err) {
        log.warn("نمط غير صالح في إعداد المشروع؛ تم تجاهله", { data: { reason: (err as Error).message } });
      }
    }
    return { copyFiles: ok };
  } catch (err) {
    log.warn("تعذّرت قراءة إعداد المشروع؛ يُعتبر بدون إعداد", { err });
    return null;
  }
}

/** محتوى ملف الإعداد كما هو (للحفاظ على الحقول الثانية عند الحفظ)، أو {} */
function readRaw(file: string): Record<string, unknown> {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return raw && typeof raw === "object" && !Array.isArray(raw) && (raw as { v?: unknown }).v === 1 ? (raw as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** يكتب حقلاً واحداً من الإعداد ويخلي الباقي (كتابة لملف مؤقت ثم rename)؛ undefined يشيل الحقل */
function writeField(top: string, key: "copyFiles" | "mergeGuard", value: unknown) {
  const file = configFile(top);
  mkdirSync(path.dirname(file), { recursive: true });
  const next: Record<string, unknown> = { ...readRaw(file), v: 1, repo: path.resolve(top), updatedAt: Date.now() };
  if (value === undefined) delete next[key];
  else next[key] = value;
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2));
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** يحفظ أنماط النسخ للمستودع؛ يرمي ProjectConfigError لو رُفض نمط */
export function writeProjectConfig(top: string, copyFiles: unknown): ProjectConfig {
  const patterns = normalizePatterns(copyFiles);
  writeField(top, "copyFiles", patterns);
  log.info("حُفظ إعداد المشروع", { data: { patterns: patterns.length } });
  return { copyFiles: patterns };
}

// ---------------------------------------------------------------- فحص ما قبل الدمج

/** نمط اسم واحد (مجلد أو ملف): * و ? فقط، وبدون / */
function normalizeNamePattern(raw: unknown, allowNegation: boolean): string {
  if (typeof raw !== "string") throw new ProjectConfigError("يجب أن يكون النمط نصاً.");
  const p = raw.trim();
  if (!p || p === "!") throw new ProjectConfigError("النمط فارغ.");
  if (p.length > MERGE_GUARD_LIMITS.patternLength) throw new ProjectConfigError(`النمط أطول من ${MERGE_GUARD_LIMITS.patternLength} حرف.`);
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(p)) throw new ProjectConfigError("يحتوي النمط على رموز تحكم.");
  if (/[/\\]/.test(p)) throw new ProjectConfigError(`«${p}»: اكتب اسماً بدون / (النمط يطابق اسم مجلد أو ملف في أي مكان).`);
  if (p.startsWith("!") && !allowNegation) throw new ProjectConfigError("النفي (!) غير مدعوم في أنماط المجلدات.");
  if (/^!?\.{1,2}$/.test(p)) throw new ProjectConfigError(`«${p}»: نمط غير صالح.`);
  return p;
}

function namePatterns(list: unknown, allowNegation: boolean): string[] {
  if (!Array.isArray(list)) throw new ProjectConfigError("قائمة الأنماط غير صالحة.");
  const out: string[] = [];
  for (const raw of list) {
    const p = normalizeNamePattern(raw, allowNegation);
    if (!out.includes(p)) out.push(p);
  }
  if (out.length > MERGE_GUARD_LIMITS.patterns) throw new ProjectConfigError(`الحد الأقصى ${MERGE_GUARD_LIMITS.patterns} نمط.`);
  return out;
}

function boundedInt(v: unknown, [min, max]: readonly [number, number], label: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new ProjectConfigError(`يجب أن يكون ${label} عدداً صحيحاً من ${min} إلى ${max}.`);
  return v;
}

/** يتحقق من إعداد الفحص؛ يرمي ProjectConfigError بالسبب */
export function normalizeMergeGuard(raw: unknown): MergeGuardSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ProjectConfigError("إعداد فحص الدمج غير صالح.");
  const r = raw as Record<string, unknown>;
  return {
    maxUntracked: boundedInt(r.maxUntracked, MERGE_GUARD_LIMITS.maxUntracked, "حد الملفات الجديدة"),
    maxFileMB: boundedInt(r.maxFileMB, MERGE_GUARD_LIMITS.maxFileMB, "حد حجم الملف"),
    maxTotalMB: boundedInt(r.maxTotalMB, MERGE_GUARD_LIMITS.maxTotalMB, "حد الحجم الكلي"),
    generatedDirs: namePatterns(r.generatedDirs, false),
    sensitive: namePatterns(r.sensitive, true),
  };
}

/** إعداد الفحص للمستودع: المحفوظ، أو الافتراضي لو ما فيه أو تالف */
export function readMergeGuard(top: string): MergeGuardInfo {
  const fallback = (): MergeGuardInfo => ({ settings: structuredClone(DEFAULT_MERGE_GUARD), custom: false });
  let file: string;
  try {
    file = configFile(top);
  } catch {
    return fallback();
  }
  if (!existsSync(file)) return fallback();
  const raw = readRaw(file).mergeGuard;
  if (raw === undefined) return fallback();
  try {
    return { settings: normalizeMergeGuard(raw), custom: true };
  } catch (err) {
    // ملف الإعداد ممكن يتعدّل يدوياً: الغلط يرجّعنا للافتراضي (الأحوط)، مو يطفّي الفحص
    log.warn("إعداد فحص الدمج غير صالح؛ يُستخدم الافتراضي", { data: { reason: (err as Error).message } });
    return fallback();
  }
}

/** يحفظ إعداد الفحص (null = يرجع للافتراضي)؛ يرمي ProjectConfigError لو رُفض */
export function writeMergeGuard(top: string, raw: unknown): MergeGuardInfo {
  if (raw === null) {
    writeField(top, "mergeGuard", undefined);
    log.info("عاد فحص الدمج إلى الافتراضي");
    return { settings: structuredClone(DEFAULT_MERGE_GUARD), custom: false };
  }
  const settings = normalizeMergeGuard(raw);
  writeField(top, "mergeGuard", settings);
  log.info("حُفظ إعداد فحص الدمج", { data: { maxUntracked: settings.maxUntracked, maxFileMB: settings.maxFileMB, maxTotalMB: settings.maxTotalMB } });
  return { settings, custom: true };
}

// ---------------------------------------------------------------- إيجاد الملفات

/**
 * الملفات الموجودة في المجلد الأصلي ولا تنتقل بـ git: المتجاهلة وغير المتتبَّعة.
 * (المتتبَّعة موجودة في النسخة أصلاً من آخر commit، فنسخها يخلط تعديلات غير محفوظة.)
 * المجلدات المتجاهلة (node_modules) ما نفتحها: git يرجعها كاسم مجلد ننتهي منه.
 */
async function candidateFiles(top: string): Promise<string[]> {
  const untracked = await git(["ls-files", "-z", "-o", "--exclude-standard"], { cwd: top, offline: true, timeoutMs: 60_000 });
  const ignored = await git(["ls-files", "-z", "-o", "-i", "--exclude-standard", "--directory"], { cwd: top, offline: true, timeoutMs: 60_000 });
  const all = [...splitZ(untracked.stdout), ...splitZ(ignored.stdout)].filter((f) => !f.endsWith("/"));
  return [...new Set(all)].filter((f) => !hasDotGit(f.split("/")));
}

/** الملفات اللي تطابق الأنماط، مرتبة */
export async function matchFiles(top: string, patterns: string[]): Promise<string[]> {
  if (!patterns.length) return [];
  const regs = patterns.map(patternRegex);
  return (await candidateFiles(top)).filter((f) => regs.some((r) => r.test(f))).sort();
}

/** ملفات .env* الموجودة (اقتراح لمشروع بدون إعداد) */
export async function suggestEnvFiles(top: string): Promise<string[]> {
  return (await matchFiles(top, ["**/.env*"])).slice(0, MAX_SUGGESTED);
}

/** معلومات الإعداد لنافذة بدء الجلسة */
export async function copyInfo(top: string, error?: string): Promise<CopyInfo> {
  const cfg = readProjectConfig(top);
  const info: CopyInfo = { configured: !!cfg, patterns: cfg?.copyFiles ?? [], files: [], suggested: [], ...(error ? { error } : {}) };
  try {
    if (cfg) info.files = await matchFiles(top, cfg.copyFiles);
    else info.suggested = await suggestEnvFiles(top);
  } catch (err) {
    log.warn("تعذّر سرد ملفات النسخ", { err });
  }
  return info;
}

// ---------------------------------------------------------------- النسخ

const inside = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/** سبب رفض نسخ ملف، أو null لو آمن. المسار نسبي لجذر المستودع بصيغة git */
export function sourceProblem(top: string, rel: string): string | null {
  const segments = rel.split("/");
  if (!rel || segments.some((s) => s === ".." || s === "") || path.isAbsolute(rel) || hasDotGit(segments)) return "مسار غير مسموح";
  const abs = path.join(top, ...segments);
  let real: string;
  try {
    // realpath يمشي الروابط الرمزية (وroutes الـ junction في ويندوز) في كل المسار
    real = realpathSync.native(abs);
  } catch {
    return "الملف غير موجود";
  }
  if (!inside(realpathSync.native(top), real)) return "رابط رمزي يشير إلى خارج المستودع";
  const st = statSync(real);
  if (!st.isFile()) return "ليس ملفاً عادياً";
  if (st.size > MAX_COPY_FILE_BYTES) return "الملف كبير";
  return null;
}

export interface CopyResult {
  copied: string[];
  skipped: { path: string; reason: string }[];
}

/**
 * ينسخ الملفات المطابقة لإعداد المشروع من المجلد الأصلي لنسخة الجلسة.
 * ما يرمي: أي مشكلة تنسجّل وتنرجع في skipped، والجلسة تكمل (النسخة نفسها نجحت).
 */
export async function copyConfiguredFiles(top: string, worktreePath: string): Promise<CopyResult> {
  const result: CopyResult = { copied: [], skipped: [] };
  try {
    const cfg = readProjectConfig(top);
    if (!cfg?.copyFiles.length) return result;
    const files = await matchFiles(top, cfg.copyFiles);
    const realTree = realpathSync.native(worktreePath);
    for (const rel of files) {
      if (result.copied.length >= MAX_COPY_FILES) {
        result.skipped.push({ path: rel, reason: `تجاوز الحد (${MAX_COPY_FILES} ملف)` });
        continue;
      }
      const problem = sourceProblem(top, rel);
      if (problem) {
        result.skipped.push({ path: rel, reason: problem });
        continue;
      }
      const dest = path.join(worktreePath, ...rel.split("/"));
      try {
        // الوجهة لازم تبقى داخل النسخة حتى لو فيها رابط رمزي مرتبط من commit
        mkdirSync(path.dirname(dest), { recursive: true });
        const destDir = realpathSync.native(path.dirname(dest));
        if (destDir !== realTree && !inside(realTree, destDir)) {
          result.skipped.push({ path: rel, reason: "الوجهة خارج النسخة" });
          continue;
        }
        if (existsSync(dest) || isLink(dest)) {
          result.skipped.push({ path: rel, reason: "موجود في النسخة" });
          continue;
        }
        copyFileSync(path.join(top, ...rel.split("/")), dest, constants.COPYFILE_EXCL);
        result.copied.push(rel);
      } catch (err) {
        result.skipped.push({ path: rel, reason: (err as NodeJS.ErrnoException).code ?? "تعذّر النسخ" });
      }
    }
  } catch (err) {
    log.warn("تعذّر نسخ ملفات المشروع إلى النسخة", { err });
    result.skipped.push({ path: "", reason: (err as Error).message });
  }
  // أسماء فقط، بدون محتوى
  log.info("نُسخت ملفات المشروع إلى النسخة", { data: { copied: result.copied.join(", "), skipped: result.skipped.map((s) => `${s.path}: ${s.reason}`).join(", ") } });
  return result;
}

/** سطر للسجل يوضّح للمستخدم وش نُسخ للنسخة (أسماء الملفات فقط)؛ null لو ما صار شي */
export function describeCopy(r: CopyResult): string | null {
  if (!r.copied.length && !r.skipped.length) return null;
  const parts: string[] = [];
  if (r.copied.length) parts.push(`نُسخ ${r.copied.length === 1 ? "ملف" : `${r.copied.length} ملفات`} من المجلد الأصلي إلى نسخة الجلسة (لا تأتي مع الـ commit): ${r.copied.join("، ")}.`);
  if (r.skipped.length) parts.push(`لم يُنسخ: ${r.skipped.map((s) => (s.path ? `${s.path} (${s.reason})` : s.reason)).join("، ")}.`);
  return parts.join(" ");
}

function isLink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}
