import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { GithubRepo } from "@seework/shared";
import { appendActivity } from "./activity.js";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { killTree } from "./engines/check.js";
import { scope } from "./log.js";
import { freshPathValue, refreshToolPaths, toolPath } from "./toolPath.js";

/**
 * الاستيراد من GitHub عبر GitHub CLI (gh). القواعد:
 *  - SeeWork ما يخزّن توكن GitHub ولا يقرأه: gh يدير تسجيل الدخول، وما نرسل للواجهة أي مخرجات خام من gh
 *    (نمرّر حقولاً محددة فقط، وكل نص خطأ يمرّ على scrub اللي يشيل أي شكل توكن).
 *  - spawn مباشر بوسائط ثابتة بدون shell، واسم المستودع والمالك يتحققان بنمط صارم قبل الاستخدام.
 *  - مهلة على كل أمر gh، والنسخ (clone) له مهلة كلية وزر إلغاء يقتل شجرة العملية.
 */

const log = scope("project");

export const GH_QUICK_TIMEOUT_MS = 10_000;
export const GH_LIST_TIMEOUT_MS = 30_000;
export const GH_CLONE_TIMEOUT_MS = 30 * 60_000;

export class GithubError extends Error {}

// ---------------------------------------------------------------- تشغيل gh (قابل للاستبدال في الاختبارات)

export interface GhResult {
  /** null = المهلة */
  code: number | null;
  stdout: string;
  stderr: string;
  /** gh غير موجود على الجهاز */
  missing?: boolean;
}
export interface GhProc {
  done: Promise<GhResult>;
  kill(): void;
}
export type GhSpawn = (args: string[], opts: { timeoutMs: number; onStderr?: (chunk: string) => void }) => GhProc;

/** بيئة أبناء gh: PATH الحديث (gh يشغّل git اللي ممكن انثبّت بعد تشغيل SeeWork) */
export function ghEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  const fresh = freshPathValue();
  if (fresh) {
    for (const k of Object.keys(env)) if (k.toLowerCase() === "path") delete env[k];
    env.PATH = fresh;
  }
  return env;
}

const realSpawn: GhSpawn = (args, opts) => {
  // المسار المطلق المحلول بآخر فحص (بدون shell، وسائط مصفوفة)
  const child = spawn(toolPath("gh") ?? "gh", args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32", env: ghEnv({ GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" }) });
  const done = new Promise<GhResult>((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (r: GhResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      if (child.pid) killTree(child.pid);
      finish({ code: null, stdout, stderr });
    }, opts.timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      if (stdout.length < 8_000_000) stdout += d;
    });
    child.stderr.on("data", (d: string) => {
      if (stderr.length < 20_000) stderr += d;
      opts.onStderr?.(d);
    });
    child.on("error", (err) => finish({ code: -1, stdout, stderr, missing: (err as NodeJS.ErrnoException).code === "ENOENT" }));
    child.on("close", (code) => finish({ code: code ?? -1, stdout, stderr }));
  });
  return {
    done,
    kill: () => {
      if (child.pid) killTree(child.pid);
    },
  };
};

let spawnGh: GhSpawn = realSpawn;
/** للاختبارات فقط */
export function setGhSpawnForTests(fn?: GhSpawn) {
  spawnGh = fn ?? realSpawn;
}

/** يشيل أي شكل توكن GitHub من نص قبل ما يطلع من الخادم */
export function scrub(text: string): string {
  return text.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,})\b/g, "***").replace(/(authorization:\s*)\S+(\s+\S+)?/gi, "$1***");
}

const run = (args: string[], timeoutMs: number) => spawnGh(args, { timeoutMs }).done;
/** تشغيل gh بوسائط مصفوفة ومهلة (للوحدات الثانية: githubApi) */
export const ghRun = run;

// ---------------------------------------------------------------- التحقق من المدخلات

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_NAME = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/;
/** معرّف GraphQL لمستودع (node_id) */
export const NODE_ID = /^[A-Za-z0-9_=-]{4,100}$/;

export function assertOwner(owner: string): string {
  if (typeof owner !== "string" || !OWNER.test(owner)) throw new GithubError("اسم المالك غير صالح.");
  return owner;
}

/** «owner/repo» بنمط صارم: ما يبدأ بـ - ولا فيه مسافات أو رموز shell، والاسم مو . ولا .. */
export function assertRepo(spec: string): { owner: string; name: string; full: string } {
  if (typeof spec !== "string") throw new GithubError("اسم المستودع غير صالح.");
  const parts = spec.split("/");
  if (parts.length !== 2) throw new GithubError("اسم المستودع لازم يكون بصيغة owner/repo.");
  const [owner, name] = parts;
  if (!OWNER.test(owner) || !REPO_NAME.test(name) || name === "." || name === ".." || name.endsWith(".git")) throw new GithubError("اسم المستودع غير صالح.");
  return { owner, name, full: `${owner}/${name}` };
}

/** المجلد الهدف = <مجلد أب>/<اسم المستودع>: لازم ما يكون موجوداً أو يكون فاضياً. يرجّع المسار أو يرمي بسبب عربي */
export function validateTarget(parent: string, name: string): string {
  if (typeof parent !== "string" || !parent.trim() || !path.isAbsolute(parent)) throw new GithubError("اختر مجلداً أباً بمسار كامل.");
  if (!REPO_NAME.test(name) || name === "." || name === "..") throw new GithubError("اسم المستودع غير صالح كاسم مجلد.");
  const p = path.resolve(parent);
  if (!existsSync(p) || !statSync(p).isDirectory()) throw new GithubError(`المجلد الأب غير موجود: ${p}`);
  const target = path.join(p, name);
  if (existsSync(target)) {
    if (!statSync(target).isDirectory()) throw new GithubError(`في ${target} ملف بنفس الاسم.`);
    if (readdirSync(target).length > 0) throw new GithubError(`المجلد ${target} موجود وفيه ملفات؛ اختر مجلداً أباً ثانياً.`);
  }
  return target;
}

// ---------------------------------------------------------------- حالة gh

export type GhState = "missing" | "logged-out" | "ready";
export interface GhStatus {
  state: GhState;
  login?: string;
  orgs?: string[];
  /** صلاحيات التوكن من «gh auth status» (الأسماء فقط) */
  scopes?: string[];
  /** المسار المطلق لـ gh كما انحلّ */
  path?: string;
  error?: string;
}

/** «Token scopes: 'gist', 'read:org', 'repo'» → الأسماء؛ أي شي غير اسم صلاحية يُهمل */
export function parseGhScopes(out: string): string[] | undefined {
  const line = /Token scopes:\s*(.*)/i.exec(out)?.[1];
  if (line === undefined) return undefined;
  return [...line.matchAll(/'([a-z][a-z0-9:_-]{0,40})'/gi)].map((m) => m[1]!);
}

/** يكتشف gh وتسجيل الدخول. ما يرجّع أي مخرجات خام: الحالة والمعرّف والمنظمات فقط */
export async function ghStatus(): Promise<GhStatus> {
  // كل فحص يعيد حلّ مسار gh بـ PATH حديث (انثبّت وSeeWork شغّال)؛ مع مشغّل الاختبارات الوهمي ما نلمس الجهاز
  if (spawnGh === realSpawn) await refreshToolPaths(["gh"]);
  const at = spawnGh === realSpawn ? toolPath("gh") : null;
  const where = at ? { path: at } : {};
  const v = await run(["--version"], GH_QUICK_TIMEOUT_MS);
  if (v.missing) return { state: "missing" };
  if (v.code === null) return { state: "missing", error: "انتهت مهلة gh" };
  if (v.code !== 0) return { state: "missing", error: "تعذّر تشغيل gh" };
  const a = await run(["auth", "status", "--hostname", "github.com"], GH_QUICK_TIMEOUT_MS);
  if (a.code === null) return { state: "logged-out", error: "انتهت مهلة فحص تسجيل الدخول" };
  if (a.code !== 0) return { state: "logged-out", ...where };
  const me = await run(["api", "user", "--jq", ".login"], GH_QUICK_TIMEOUT_MS);
  const login = me.code === 0 ? me.stdout.trim() : "";
  const orgsRes = await run(["api", "user/orgs", "--paginate", "--jq", ".[].login"], GH_QUICK_TIMEOUT_MS);
  const orgs = orgsRes.code === 0 ? orgsRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => OWNER.test(l)) : [];
  const scopes = parseGhScopes(`${a.stdout}
${a.stderr}`);
  return { state: "ready", ...(OWNER.test(login) ? { login } : {}), orgs, ...(scopes ? { scopes } : {}), ...where };
}

// ---------------------------------------------------------------- القائمة

/** مستودعات مالك (أو المستخدم لو owner فاضي)؛ نمرّر حقولاً محددة فقط */
export async function listRepos(owner?: string): Promise<GithubRepo[]> {
  const args = ["repo", "list"];
  if (owner) args.push(assertOwner(owner));
  args.push("--limit", "200", "--json", "nameWithOwner,isPrivate,defaultBranchRef,updatedAt,description");
  const r = await run(args, GH_LIST_TIMEOUT_MS);
  if (r.code === null) throw new GithubError("انتهت مهلة جلب المستودعات.");
  if (r.code !== 0) throw new GithubError(scrub(r.stderr.trim().split(/\r?\n/)[0] || "تعذّر جلب المستودعات."));
  let raw: unknown;
  try {
    raw = JSON.parse(r.stdout);
  } catch {
    throw new GithubError("رد غير متوقع من gh.");
  }
  if (!Array.isArray(raw)) throw new GithubError("رد غير متوقع من gh.");
  const out: GithubRepo[] = [];
  for (const x of raw as Record<string, unknown>[]) {
    const full = typeof x.nameWithOwner === "string" ? x.nameWithOwner : "";
    try {
      assertRepo(full);
    } catch {
      continue;
    }
    const branch = (x.defaultBranchRef as { name?: unknown } | null)?.name;
    out.push({
      nameWithOwner: full,
      isPrivate: x.isPrivate === true,
      ...(typeof branch === "string" ? { defaultBranch: branch } : {}),
      updatedAt: typeof x.updatedAt === "string" ? Date.parse(x.updatedAt) || 0 : 0,
      ...(typeof x.description === "string" && x.description ? { description: x.description.slice(0, 200) } : {}),
    });
  }
  return out;
}

/** «owner/repo» من رابط ويب لـ remote (github.com فقط) بحروف صغيرة، أو null */
export function githubSlug(remoteWebUrl: string | null | undefined): string | null {
  if (!remoteWebUrl) return null;
  try {
    const u = new URL(remoteWebUrl);
    if (u.hostname !== "github.com") return null;
    const m = /^\/([^/]+)\/([^/]+)$/.exec(u.pathname);
    return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** يوصل كل مستودع بمشروع محلي مسجّل له نفس origin (localDir) */
export function markLocal(repos: GithubRepo[], locals: { dir: string; remoteUrl?: string }[]): GithubRepo[] {
  const bySlug = new Map<string, string>();
  for (const l of locals) {
    const s = githubSlug(l.remoteUrl);
    if (s && !bySlug.has(s)) bySlug.set(s, l.dir);
  }
  return repos.map((r) => {
    const dir = bySlug.get(r.nameWithOwner.toLowerCase());
    return dir ? { ...r, localDir: dir } : r;
  });
}

// ---------------------------------------------------------------- الإعداد المحفوظ (مجلد النسخ الافتراضي فقط)

const settingsFile = () => path.join(userDataDir(), "github.json");

/** إعداد GitHub المحفوظ: مجلد النسخ الافتراضي، الملّاك المستبعدون من القائمة التلقائية، المستودعات المخفية (node id) */
export interface GithubSettings {
  cloneParent?: string;
  excludedOwners: string[];
  hiddenRepos: string[];
  /** حذف النسخ المُدارة غير المستخدمة بعد N يوم (0 = أبداً) */
  cleanupDays: number;
}

export function readGithubSettings(): GithubSettings {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(readFileSync(settingsFile(), "utf8")) as Record<string, unknown>;
  } catch {
    /* ما فيه إعداد */
  }
  const list = (v: unknown, re: RegExp) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && re.test(x)))].slice(0, 2000) : []);
  const cp = raw.cloneParent;
  return {
    ...(typeof cp === "string" && cp && path.isAbsolute(cp) ? { cloneParent: cp } : {}),
    excludedOwners: list(raw.excludedOwners, OWNER),
    hiddenRepos: list(raw.hiddenRepos, NODE_ID),
    cleanupDays: typeof raw.cleanupDays === "number" && Number.isInteger(raw.cleanupDays) && raw.cleanupDays >= 0 && raw.cleanupDays <= 3650 ? raw.cleanupDays : 30,
  };
}

export function writeGithubSettings(patch: Partial<GithubSettings>): GithubSettings {
  const next = { ...readGithubSettings(), ...patch };
  try {
    mkdirSync(userDataDir(), { recursive: true });
    atomicWriteFileSync(settingsFile(), JSON.stringify({ v: 1, ...next }));
  } catch (err) {
    log.warn("تعذّر حفظ إعداد GitHub", { data: { reason: (err as Error).message } });
  }
  return next;
}

export const readCloneParent = (): string | undefined => readGithubSettings().cloneParent;
export function writeCloneParent(parent: string) {
  writeGithubSettings({ cloneParent: parent });
}

// ---------------------------------------------------------------- النسخ

export type CloneEvent = { id: string; repo: string; state: "running" | "done" | "failed" | "cancelled"; percent?: number; dir?: string; error?: string };

/** نسبة التقدم من مخرجات git ("Receiving objects:  42% ...") */
export function parseProgress(chunk: string): number | null {
  const all = [...chunk.matchAll(/(\d{1,3})%/g)];
  const last = all.at(-1);
  return last ? Math.min(100, Number(last[1])) : null;
}

/** يدير عمليات النسخ الجارية (واحدة لكل مستودع) */
export class CloneManager {
  private readonly jobs = new Map<string, { repo: string; proc: GhProc; target: string; createdByUs: boolean; cancelled: boolean }>();

  constructor(private readonly deps: { emit: (e: CloneEvent) => void; registered: (dir: string, repo: string) => void }) {}

  /** يبدأ النسخ؛ يرمي GithubError لو المدخلات أو المجلد مرفوضة (قبل أي تشغيل) */
  start(repoSpec: string, parent: string): string {
    const repo = assertRepo(repoSpec);
    const target = validateTarget(parent, repo.name);
    for (const j of this.jobs.values()) if (j.repo === repo.full) throw new GithubError("هذا المستودع قيد النسخ الحين.");
    const id = randomUUID();
    const createdByUs = !existsSync(target);
    let last = -1;
    const proc = spawnGh(["repo", "clone", repo.full, target, "--", "--progress"], {
      timeoutMs: GH_CLONE_TIMEOUT_MS,
      onStderr: (chunk) => {
        const p = parseProgress(chunk);
        if (p !== null && p !== last) {
          last = p;
          this.deps.emit({ id, repo: repo.full, state: "running", percent: p });
        }
      },
    });
    const job = { repo: repo.full, proc, target, createdByUs, cancelled: false };
    this.jobs.set(id, job);
    this.deps.emit({ id, repo: repo.full, state: "running", percent: 0 });
    void proc.done.then((res) => {
      this.jobs.delete(id);
      if (job.cancelled) return this.finish(id, job, "cancelled");
      if (res.code === 0) {
        writeCloneParent(path.resolve(parent));
        this.deps.registered(target, repo.full);
        appendActivity({ type: "github-import", repo: repo.full, folder: target, result: "cloned" });
        return this.deps.emit({ id, repo: repo.full, state: "done", percent: 100, dir: target });
      }
      const reason = res.code === null ? "انتهت مهلة النسخ" : res.missing ? "gh غير موجود" : scrub(res.stderr.trim().split(/\r?\n/).filter((l) => !/\d+%/.test(l)).at(-1) ?? "فشل النسخ");
      this.finish(id, job, "failed", reason);
    });
    return id;
  }

  private finish(id: string, job: { repo: string; target: string; createdByUs: boolean }, state: "failed" | "cancelled", reason?: string) {
    // ننظّف الجزء المنسوخ: المجلد كان غير موجود أو فاضياً (تحققنا قبل البدء)، فما نمسح شي للمستخدم
    try {
      if (existsSync(job.target)) rmSync(job.target, { recursive: true, force: true });
      if (!job.createdByUs) mkdirSync(job.target, { recursive: true });
    } catch (err) {
      log.warn("تعذّر تنظيف نسخة ناقصة", { data: { reason: (err as Error).message } });
    }
    appendActivity({ type: "github-import", repo: job.repo, folder: job.target, result: state, ...(reason ? { reason } : {}) });
    this.deps.emit({ id, repo: job.repo, state, ...(reason ? { error: reason } : {}) });
  }

  cancel(id: string): boolean {
    const j = this.jobs.get(id);
    if (!j) return false;
    j.cancelled = true;
    j.proc.kill();
    return true;
  }

  /** إيقاف الخادم: نقتل كل النسخ الجارية */
  closeAll() {
    for (const id of [...this.jobs.keys()]) this.cancel(id);
  }
}
