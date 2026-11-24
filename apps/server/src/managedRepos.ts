import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, promises as fsp, readFileSync, renameSync, rmSync, rmdirSync } from "node:fs";
import type { ManagedInfo } from "@seework/shared";
import path from "node:path";
import { appendActivity } from "./activity.js";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { killTree } from "./engines/check.js";
import { git } from "./git.js";
import { GithubError, assertRepo, parseProgress, scrub, validateTarget } from "./github.js";
import { retargetStores } from "./githubIdentity.js";
import { relocateProject } from "./projectRegistry.js";
import { ghApi, parseJson } from "./githubApi.js";
import { scope } from "./log.js";
import { toolPath } from "./toolPath.js";

/**
 * النسخ المُدارة: أول «تشغيل وكيل» أو «مساحة العمل» لمشروع عن بعد ينسخه في
 *   <مجلد البيانات>/repos/<owner>/<repo>
 * بـ git clone --filter=blob:none (الملفات تنزل لما تنطلب)، وgh مساعد بيانات الدخول (ما نخزّن توكن ولا نقرأه).
 * بعدها المشروع يتصرف كأي مشروع محلي (الجلسات تاخذ نسخ worktree منه).
 *   <مجلد البيانات>/repos/index.json   { v: 1, repos: { "<مفتاح المشروع>": { repo, dir, nodeId?, clonedAt, lastUsedAt } } }
 */

const log = scope("project");

export const MANAGED_CLONE_TIMEOUT_MS = 60 * 60_000;
export const MANAGED_FETCH_TIMEOUT_MS = 120_000;
/** فوق هذا الحجم نطلب تأكيداً قبل النسخ */
export const LARGE_REPO_BYTES = 1024 * 1024 * 1024;

export const reposRoot = () => path.join(userDataDir(), "repos");
const indexFile = () => path.join(reposRoot(), "index.json");

/** مجلد النسخة المُدارة لمستودع (owner/repo متحقق منهم) */
export function managedDir(full: string): string {
  const r = assertRepo(full);
  return path.join(reposRoot(), r.owner, r.name);
}

const norm = (p: string) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));

/** المجلد نسخة مُدارة (داخل repos/<owner>/<repo> بالضبط) */
export function isManagedDir(dir: string): boolean {
  const rel = path.relative(norm(reposRoot()), norm(dir));
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel) && rel.split(/[\\/]/).length === 2;
}

// ---------------------------------------------------------------- مساعد بيانات الدخول

/**
 * وسائط git اللي تخلي gh مساعد بيانات الدخول الوحيد لهذا الأمر:
 *   -c credential.helper=            يفرّغ المساعدات الموروثة (مدير ويندوز وغيره)
 *   -c credential.helper=!'<gh>' auth git-credential
 * git يشغّل القيمة اللي تبدأ بـ ! عبر sh: المسار بين علامتي ' (حرفي)، وعلى ويندوز بشرطات / عشان sh.
 * مسار فيه ' أو سطر جديد مرفوض (ما يمدي نقتبسه بأمان).
 */
export function credentialArgs(ghPath: string, platform: NodeJS.Platform = process.platform): string[] {
  if (!ghPath || /['\0\r\n]/.test(ghPath)) throw new GithubError("مسار gh غير صالح لمساعد بيانات الدخول.");
  const p = platform === "win32" ? ghPath.replace(/\\/g, "/") : ghPath;
  return ["-c", "credential.helper=", "-c", `credential.helper=!'${p}' auth git-credential`];
}

/** وسائط المساعد بمسار gh المحلول (أو gh من PATH) */
export const ghCredentialArgs = () => credentialArgs(toolPath("gh") ?? "gh");

// ---------------------------------------------------------------- الفهرس

export interface ManagedRecord {
  repo: string;
  dir: string;
  nodeId?: string;
  clonedAt: number;
  lastUsedAt: number;
  /** صلاحية الدفع وقت النسخ (false = للقراءة فقط) */
  canPush?: boolean;
  /** آخر أسباب منعت الحذف التلقائي (للعرض) */
  blockers?: string[];
}

export function readManaged(): Record<string, ManagedRecord> {
  try {
    const raw = (JSON.parse(readFileSync(indexFile(), "utf8")) as { repos?: unknown }).repos;
    if (!raw || typeof raw !== "object") return {};
    const out: Record<string, ManagedRecord> = {};
    for (const [key, v] of Object.entries(raw as Record<string, Partial<ManagedRecord>>)) {
      if (!/^[0-9a-f]{32}$/.test(key) || typeof v?.repo !== "string" || typeof v.dir !== "string" || !isManagedDir(v.dir)) continue;
      out[key] = { repo: v.repo, dir: v.dir, ...(typeof v.nodeId === "string" ? { nodeId: v.nodeId } : {}), clonedAt: Number(v.clonedAt) || 0, lastUsedAt: Number(v.lastUsedAt) || 0, ...(typeof v.canPush === "boolean" ? { canPush: v.canPush } : {}), ...(Array.isArray(v.blockers) ? { blockers: v.blockers.filter((b): b is string => typeof b === "string") } : {}) };
    }
    return out;
  } catch {
    return {};
  }
}

function writeManaged(all: Record<string, ManagedRecord>) {
  mkdirSync(reposRoot(), { recursive: true });
  atomicWriteFileSync(indexFile(), JSON.stringify({ v: 1, repos: all }, null, 2));
}

export function updateManaged(key: string, fn: (r: ManagedRecord | undefined) => ManagedRecord | undefined) {
  const all = readManaged();
  const next = fn(all[key]);
  if (next) all[key] = next;
  else delete all[key];
  writeManaged(all);
}

/** سجل النسخة المُدارة لمجلد (أو undefined) */
export function managedOf(dir: string): { key: string; rec: ManagedRecord } | undefined {
  if (!isManagedDir(dir)) return undefined;
  const n = norm(dir);
  for (const [key, rec] of Object.entries(readManaged())) if (norm(rec.dir) === n) return { key, rec };
  return undefined;
}

/** «استُخدم الحين» (بداية جلسة أو فتح مساحة العمل): يأخّر الحذف التلقائي */
export function touchManaged(dir: string) {
  const m = managedOf(dir);
  if (m) updateManaged(m.key, (r) => r && { ...r, lastUsedAt: Date.now() });
}

// ---------------------------------------------------------------- تشغيل git مع التقدّم (قابل للاستبدال في الاختبارات)

export interface GitProc {
  done: Promise<{ code: number | null; stderr: string }>;
  kill(): void;
}
export type GitSpawn = (args: string[], opts: { cwd: string; timeoutMs: number; onStderr?: (chunk: string) => void }) => GitProc;

const realGitSpawn: GitSpawn = (args, opts) => {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) env[k] = v;
  const child = spawn("git", args, { cwd: opts.cwd, shell: false, windowsHide: true, stdio: ["ignore", "ignore", "pipe"], detached: process.platform !== "win32", env: { ...env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } });
  const done = new Promise<{ code: number | null; stderr: string }>((resolve) => {
    let stderr = "";
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stderr });
    };
    const timer = setTimeout(() => {
      if (child.pid) killTree(child.pid);
      finish(null);
    }, opts.timeoutMs);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d: string) => {
      stderr = (stderr + d).slice(-20_000);
      opts.onStderr?.(d);
    });
    child.on("error", () => finish(-1));
    child.on("close", (code) => finish(code ?? -1));
  });
  return { done, kill: () => void (child.pid && killTree(child.pid)) };
};

let spawnGit: GitSpawn = realGitSpawn;
/** للاختبارات فقط */
export function setGitSpawnForTests(fn?: GitSpawn) {
  spawnGit = fn ?? realGitSpawn;
}

/** أوامر النسخ والجلب: وسائط المساعد أولاً ثم الأمر */
export function cloneArgs(full: string, target: string, cred: string[]): string[] {
  const r = assertRepo(full);
  return [...cred, "clone", "--filter=blob:none", "--progress", "--", `https://github.com/${r.owner}/${r.name}.git`, target];
}

// ---------------------------------------------------------------- النسخ

export type ManagedEvent = { repo: string; state: "confirm" | "running" | "done" | "failed" | "cancelled"; percent?: number; dir?: string; error?: string; sizeBytes?: number };

/** حجم المستودع من GitHub (بالبايت؛ GitHub يرجعه بالكيلوبايت) أو null */
export async function remoteSize(full: string): Promise<number | null> {
  const r = assertRepo(full);
  const raw = parseJson<{ size?: unknown }>((await ghApi(`repos/${r.owner}/${r.name}`, { cache: true })).body);
  return typeof raw.size === "number" ? raw.size * 1024 : null;
}

export class ManagedCloner {
  private readonly jobs = new Map<string, { proc: GitProc; target: string; cancelled: boolean }>();

  constructor(
    private readonly deps: {
      emit: (e: ManagedEvent) => void;
      /** بعد نجاح النسخ: تسجيل المشروع وربط الهوية؛ يرجّع مفتاح المشروع */
      registered: (dir: string, repo: string) => Promise<{ key: string; nodeId?: string }>;
      size?: (full: string) => Promise<number | null>;
      /** صلاحية الدفع على المستودع (undefined = ما نعرف) */
      permission?: (full: string) => Promise<boolean | undefined>;
    },
  ) {}

  running(full: string) {
    return this.jobs.has(full.toLowerCase());
  }

  /** يبدأ النسخ (أو يرجّع done لو موجود). المستودع الأكبر من 1 غيغابايت يحتاج confirmLarge */
  async start(full: string, confirmLarge = false): Promise<void> {
    const repo = assertRepo(full);
    const id = repo.full.toLowerCase();
    if (this.jobs.has(id)) return;
    const target = managedDir(repo.full);
    if (existsSync(path.join(target, ".git"))) {
      const { key, nodeId } = await this.deps.registered(target, repo.full);
      if (!readManaged()[key]) {
        const canPush = await this.deps.permission?.(repo.full).catch(() => undefined);
        updateManaged(key, () => ({ repo: repo.full, dir: target, ...(nodeId ? { nodeId } : {}), ...(canPush !== undefined ? { canPush } : {}), clonedAt: Date.now(), lastUsedAt: Date.now() }));
      }
      return this.deps.emit({ repo: repo.full, state: "done", dir: target, percent: 100 });
    }
    let size: number | null = null;
    try {
      size = await (this.deps.size ?? remoteSize)(repo.full);
    } catch (err) {
      if (!(err instanceof GithubError)) throw err;
      return this.deps.emit({ repo: repo.full, state: "failed", error: err.message });
    }
    if (size !== null && size > LARGE_REPO_BYTES && !confirmLarge) return this.deps.emit({ repo: repo.full, state: "confirm", sizeBytes: size });
    // بقايا نسخة ناقصة (بدون .git) تنمسح؛ المجلد داخل repos حقنا فقط
    if (existsSync(target)) rmSync(target, { recursive: true, force: true });
    mkdirSync(path.dirname(target), { recursive: true });
    let last = -1;
    const proc = spawnGit(cloneArgs(repo.full, target, ghCredentialArgs()), {
      cwd: reposRoot(),
      timeoutMs: MANAGED_CLONE_TIMEOUT_MS,
      onStderr: (chunk) => {
        const p = parseProgress(chunk);
        if (p !== null && p !== last) {
          last = p;
          this.deps.emit({ repo: repo.full, state: "running", percent: p });
        }
      },
    });
    const job = { proc, target, cancelled: false };
    this.jobs.set(id, job);
    this.deps.emit({ repo: repo.full, state: "running", percent: 0, ...(size !== null ? { sizeBytes: size } : {}) });
    const res = await proc.done;
    this.jobs.delete(id);
    if (job.cancelled || res.code !== 0) {
      rmSync(target, { recursive: true, force: true });
      const reason = job.cancelled ? undefined : res.code === null ? "انتهت مهلة النسخ" : scrub(res.stderr.trim().split(/\r?\n/).filter((l) => !/\d+%/.test(l)).at(-1) ?? "فشل النسخ");
      appendActivity({ type: "managed-clone", repo: repo.full, folder: target, result: job.cancelled ? "cancelled" : "failed", ...(reason ? { reason } : {}) });
      return this.deps.emit({ repo: repo.full, state: job.cancelled ? "cancelled" : "failed", ...(reason ? { error: reason } : {}) });
    }
    // الجلب والدفع اللاحقة (من الجلسات وPR) تمر بنفس المساعد: نحفظه في إعداد النسخة المحلي
    await setLocalCredentialHelper(target).catch((err: unknown) => log.warn("تعذّر حفظ مساعد بيانات الدخول في النسخة", { data: { reason: (err as Error).message } }));
    const { key, nodeId } = await this.deps.registered(target, repo.full);
    const canPush = await this.deps.permission?.(repo.full).catch(() => undefined);
    updateManaged(key, () => ({ repo: repo.full, dir: target, ...(nodeId ? { nodeId } : {}), ...(canPush !== undefined ? { canPush } : {}), clonedAt: Date.now(), lastUsedAt: Date.now() }));
    appendActivity({ type: "managed-clone", project: key, repo: repo.full, folder: target, result: "cloned" });
    log.info("نُسخ مستودع كنسخة مُدارة", { data: { repo: repo.full } });
    this.deps.emit({ repo: repo.full, state: "done", percent: 100, dir: target });
  }

  cancel(full: string): boolean {
    const j = this.jobs.get(String(full).toLowerCase());
    if (!j) return false;
    j.cancelled = true;
    j.proc.kill();
    return true;
  }

  closeAll() {
    for (const id of [...this.jobs.keys()]) this.cancel(id);
  }
}

/** مساعد gh في إعداد النسخة (local): يفرّغ الموروث ثم يضيف gh */
async function setLocalCredentialHelper(dir: string) {
  const [, empty, , helper] = ghCredentialArgs();
  const value = (s: string) => s.slice("credential.helper=".length);
  await git(["config", "--local", "--replace-all", "credential.helper", value(empty!)], { cwd: dir, timeoutMs: 10_000 });
  await git(["config", "--local", "--add", "credential.helper", value(helper!)], { cwd: dir, timeoutMs: 10_000 });
}

// ---------------------------------------------------------------- الحداثة

export interface FreshResult {
  /** كم commit كان الفرع الحالي متأخر عن upstream بعد الجلب */
  behind: number;
  /** تقدّم للأحدث (fast-forward) */
  forwarded: boolean;
}

/**
 * git fetch للنسخة المُدارة (بمساعد gh)، ولو forward: تقديم الفرع الحالي للأحدث بـ --ff-only
 * لو النسخة نظيفة (الجلسات تشتغل في نسخ worktree، فالنسخة المُدارة نفسها ما تتعدّل عادةً).
 * يرمي GithubError بسبب عربي لو فشل الجلب.
 */
export async function refreshManaged(dir: string, opts: { forward: boolean }): Promise<FreshResult> {
  const fetch = await git([...ghCredentialArgs(), "fetch", "--prune", "--quiet", "origin"], { cwd: dir, allowFail: true, timeoutMs: MANAGED_FETCH_TIMEOUT_MS });
  if (fetch.code !== 0) throw new GithubError(`تعذّر جلب آخر التغييرات من GitHub: ${scrub(fetch.stderr.trim().split(/\r?\n/).at(-1) ?? "")}`);
  const count = await git(["rev-list", "--count", "HEAD..@{u}"], { cwd: dir, allowFail: true, timeoutMs: 30_000 });
  const behind = count.code === 0 ? Number(count.stdout.toString("utf8").trim()) || 0 : 0;
  if (!opts.forward || !behind) return { behind, forwarded: false };
  const status = await git(["status", "--porcelain"], { cwd: dir, timeoutMs: 30_000 });
  if (status.stdout.length) return { behind, forwarded: false };
  const ff = await git(["merge", "--ff-only", "--quiet", "@{u}"], { cwd: dir, allowFail: true, timeoutMs: 60_000 });
  return { behind, forwarded: ff.code === 0 };
}

/** قبل جلسة جديدة في نسخة مُدارة: جلب + تقديم، ونسجّل النشاط. الفشل ما يمنع الجلسة (يرجع سطر تنبيه) */
export async function freshenForSession(dir: string): Promise<string | undefined> {
  const m = managedOf(dir);
  if (!m) return undefined;
  touchManaged(dir);
  try {
    const r = await refreshManaged(m.rec.dir, { forward: true });
    appendActivity({ type: "managed-fetch", project: m.key, repo: m.rec.repo, result: "updated", behind: r.behind, forwarded: r.forwarded });
    if (r.behind && !r.forwarded) return `النسخة المُدارة متأخرة عن GitHub بـ ${r.behind} commit وما تقدّمت (فيها تغييرات محلية)؛ الجلسة تبدأ من آخر نسخة محلية.`;
    return undefined;
  } catch (err) {
    const reason = (err as Error).message;
    appendActivity({ type: "managed-fetch", project: m.key, repo: m.rec.repo, result: "failed", reason });
    log.warn("تعذّر جلب النسخة المُدارة قبل الجلسة", { data: { reason } });
    return `${reason} الجلسة تبدأ من آخر نسخة محلية.`;
  }
}

// ---------------------------------------------------------------- الحجم وبيانات البطاقة

/** حجم مجلد (بدون الروابط الرمزية)، مع حد للملفات حتى ما يعلّق على مستودع ضخم */
export async function dirSize(dir: string, maxEntries = 300_000): Promise<number> {
  let total = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length && seen < maxEntries) {
    const d = stack.pop()!;
    let list: import("node:fs").Dirent[];
    try {
      list = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of list) {
      seen++;
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) total += (await fsp.stat(p).catch(() => ({ size: 0 }))).size;
    }
  }
  return total;
}

const SIZE_TTL_MS = 10 * 60_000;
const sizes = new Map<string, { bytes: number; at: number }>();
const sizing = new Set<string>();

/**
 * يضيف بيانات النسخة المُدارة لبطاقات المشاريع. الحجم ينحسب بالخلفية (كل 10 دقائق كحد أقصى)
 * وonSized يعيد البث لما يجهز.
 */
export function withManaged<T extends { key: string; dir: string }>(entries: T[], onSized: () => void): (T & { managed?: ManagedInfo })[] {
  const index = readManaged();
  return entries.map((e) => {
    const rec = index[e.key];
    if (!rec || !isManagedDir(e.dir)) return e;
    const s = sizes.get(e.key);
    if ((!s || Date.now() - s.at > SIZE_TTL_MS) && !sizing.has(e.key)) {
      sizing.add(e.key);
      void dirSize(rec.dir)
        .then((bytes) => {
          sizes.set(e.key, { bytes, at: Date.now() });
          onSized();
        })
        .finally(() => sizing.delete(e.key));
    }
    return { ...e, managed: { repo: rec.repo, lastUsedAt: rec.lastUsedAt, ...(rec.canPush === false ? { readOnly: true } : {}), ...(s ? { sizeBytes: s.bytes } : {}), ...(rec.blockers?.length ? { blockers: rec.blockers } : {}) } };
  });
}

// ---------------------------------------------------------------- النقل لمجلد المستخدم

/** عدد نسخ worktree المرتبطة بالمستودع (غير المجلد الرئيسي) */
export async function linkedWorktrees(dir: string): Promise<number> {
  const r = await git(["worktree", "list", "--porcelain"], { cwd: dir, allowFail: true, timeoutMs: 30_000 });
  if (r.code !== 0) return 0;
  return Math.max(0, r.stdout.toString("utf8").split(/\r?\n/).filter((l) => l.startsWith("worktree ")).length - 1);
}

/** ينقل مجلداً (rename، وبين الأقراص نسخ ثم حذف) */
function moveDir(from: string, to: string) {
  // ويندوز ما يقبل rename فوق مجلد فاضي موجود
  if (existsSync(to)) rmdirSync(to);
  try {
    renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    cpSync(from, to, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    rmSync(from, { recursive: true, force: true });
  }
}

/**
 * «نقل لمجلد على جهازي»: النسخة المُدارة تنتقل لـ <parent>/<اسم المستودع> وتصير مشروعاً محلياً عادياً
 * بنفس المفتاح (أول commit)، فالعقل والمهام والجداول تبقى؛ آخر مسار في المخازن يتحدّث.
 * ممنوع وفيه جلسات شغّالة أو نسخ worktree منها (روابطها تنكسر بالنقل).
 */
export async function moveManaged(dir: string, parent: string, deps: { activeSessions: (dir: string) => number }): Promise<{ key: string; to: string }> {
  const m = managedOf(dir);
  if (!m) throw new GithubError("هذا المجلد مو نسخة مُدارة.");
  const { name } = assertRepo(m.rec.repo);
  const to = validateTarget(parent, name);
  if (isManagedDir(to) || norm(to).startsWith(norm(reposRoot()) + path.sep)) throw new GithubError("اختر مجلداً برا مجلد بيانات SeeWork.");
  const active = deps.activeSessions(m.rec.dir);
  if (active) throw new GithubError(`فيه ${active === 1 ? "جلسة شغّالة" : `${active} جلسات شغّالة`} على المشروع؛ أوقفها أولاً.`);
  const wts = await linkedWorktrees(m.rec.dir);
  if (wts) throw new GithubError(`فيه ${wts} نسخة جلسة (worktree) من هذا المشروع؛ احذفها من المراجعة أولاً، وإلا تنكسر بالنقل.`);
  const from = m.rec.dir;
  try {
    moveDir(from, to);
  } catch (err) {
    const reason = (err as NodeJS.ErrnoException).code === "EBUSY" || (err as NodeJS.ErrnoException).code === "EPERM" ? "ملف في النسخة مفتوح في برنامج ثاني؛ سكّره وجرّب." : (err as Error).message;
    appendActivity({ type: "managed-move", project: m.key, repo: m.rec.repo, from, to, result: "failed", reason });
    throw new GithubError(`تعذّر النقل: ${reason}`);
  }
  relocateProject(m.key, to);
  retargetStores(m.key, to);
  updateManaged(m.key, () => undefined);
  sizes.delete(m.key);
  appendActivity({ type: "managed-move", project: m.key, repo: m.rec.repo, from, to, result: "moved" });
  log.info("انتقلت نسخة مُدارة لمجلد المستخدم", { data: { repo: m.rec.repo } });
  return { key: m.key, to };
}

// ---------------------------------------------------------------- الحذف والتنظيف

export const DEFAULT_CLEANUP_DAYS = 30;

/**
 * أسباب تمنع حذف النسخة المُدارة (فاضية = آمن). نحذف فقط لو كل شي فيها موجود على GitHub:
 * ما فيه جلسات شغّالة، ولا نسخ worktree، ولا ملفات متغيّرة، ولا commits ما اندفعت (في أي فرع).
 * أي فشل في الفحص يمنع الحذف.
 */
export async function deleteBlockers(dir: string, activeSessions: number): Promise<string[]> {
  const out: string[] = [];
  if (activeSessions) out.push(activeSessions === 1 ? "فيه جلسة شغّالة على المشروع" : `فيه ${activeSessions} جلسات شغّالة على المشروع`);
  try {
    const wts = await linkedWorktrees(dir);
    if (wts) out.push(`فيه ${wts} نسخة جلسة (worktree) ما انحذفت`);
    const status = await git(["status", "--porcelain"], { cwd: dir, timeoutMs: 60_000 });
    const changed = status.stdout.toString("utf8").split(/\r?\n/).filter(Boolean).length;
    if (changed) out.push(`فيه ${changed} ملف متغيّر ما انحفظ`);
    const unpushed = await git(["rev-list", "--count", "--branches", "--not", "--remotes"], { cwd: dir, timeoutMs: 60_000 });
    const n = Number(unpushed.stdout.toString("utf8").trim()) || 0;
    if (n) out.push(`فيه ${n} commit ما اندفع لـ GitHub`);
  } catch (err) {
    out.push(`تعذّر فحص النسخة: ${(err as Error).message.slice(0, 200)}`);
  }
  return out;
}

export interface DeleteDeps {
  activeSessions: (dir: string) => number;
  /** يشيل المشروع من القائمة (المستودع يرجع يظهر «عن بعد») */
  unregister: (dir: string) => void;
}

/** يحذف نسخة مُدارة بعد الحراسات؛ المنع يرجع الأسباب (وتنحفظ للعرض على البطاقة) */
export async function deleteManaged(dir: string, by: "auto" | "user", deps: DeleteDeps): Promise<{ deleted: boolean; reasons: string[] }> {
  const m = managedOf(dir);
  if (!m) throw new GithubError("هذا المجلد مو نسخة مُدارة.");
  const base = { project: m.key, repo: m.rec.repo, folder: m.rec.dir, by };
  const reasons = await deleteBlockers(m.rec.dir, deps.activeSessions(m.rec.dir));
  if (reasons.length) {
    updateManaged(m.key, (r) => r && { ...r, blockers: reasons });
    appendActivity({ type: "managed-cleanup", ...base, result: "blocked", reasons });
    return { deleted: false, reasons };
  }
  deps.unregister(m.rec.dir);
  try {
    rmSync(m.rec.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (err) {
    const reason = (err as Error).message.slice(0, 200);
    appendActivity({ type: "managed-cleanup", ...base, result: "failed", reasons: [reason] });
    throw new GithubError(`تعذّر حذف النسخة: ${reason}`);
  }
  updateManaged(m.key, () => undefined);
  sizes.delete(m.key);
  appendActivity({ type: "managed-cleanup", ...base, result: "deleted" });
  log.info("انحذفت نسخة مُدارة", { data: { repo: m.rec.repo, by } });
  return { deleted: true, reasons: [] };
}

/** الحذف التلقائي: النسخ اللي ما انستخدمت من N يوم (الممنوعة تبقى مع أسبابها) */
export async function sweepManaged(days: number, deps: DeleteDeps, now = Date.now()): Promise<{ deleted: string[]; blocked: string[] }> {
  const res = { deleted: [] as string[], blocked: [] as string[] };
  if (!(days > 0)) return res;
  for (const rec of Object.values(readManaged())) {
    if (now - rec.lastUsedAt < days * 86_400_000) continue;
    try {
      const r = await deleteManaged(rec.dir, "auto", deps);
      (r.deleted ? res.deleted : res.blocked).push(rec.repo);
    } catch (err) {
      log.warn("تعذّر التنظيف التلقائي لنسخة مُدارة", { data: { reason: (err as Error).message } });
      res.blocked.push(rec.repo);
    }
  }
  return res;
}
