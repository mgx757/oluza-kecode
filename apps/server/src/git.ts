import { spawn } from "node:child_process";
import path from "node:path";
import { SESSION_BRANCH } from "@kecode/shared";
import { killTree } from "./engines/check.js";

/**
 * تشغيل git للنسخ (worktree) واللقطات. القواعد:
 *  - spawn مباشر بوسائط ثابتة، بدون shell أبداً؛ أي نص من المستخدم (رسالة commit) يدخل كوسيط مستقل.
 *  - معرّفات الفروع والـ commits والمسارات تتحقق قبل الاستخدام (assert*).
 *  - بيئة نظيفة: نشيل متغيرات GIT_* الموروثة (مثل GIT_DIR وGIT_INDEX_FILE) حتى ما توجّه الأمر لمستودع أو index ثاني،
 *    وما نسمح بأي سؤال تفاعلي، وما نأخذ قفل الـ index الاختياري (git status ما يكتب في index المستخدم).
 */

export interface GitResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** git رجع كود غير صفر */
export class GitError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly stderr: string,
  ) {
    super(message);
    this.name = "GitError";
  }
}

/** تجاوز الأمر مهلته فأوقفناه (بمعرّف عمليته) */
export class GitTimeout extends Error {
  constructor(readonly ms: number) {
    super(`تجاوز أمر git المهلة (${ms} ملي ثانية)`);
    this.name = "GitTimeout";
  }
}

export interface GitOptions {
  cwd: string;
  /** متغيرات إضافية (مثل GIT_INDEX_FILE للـ index المؤقت) */
  env?: Record<string, string>;
  /** المهلة بالملي ثانية؛ بعدها نقتل العملية بمعرّفها ونرمي GitTimeout */
  timeoutMs?: number;
  /** كود غير صفر ما يرمي (للأوامر اللي كودها جواب، مثل diff --quiet) */
  allowFail?: boolean;
}

const DEFAULT_TIMEOUT_MS = 120_000;

/** بيئة git بدون GIT_* الموروثة، وبدون أسئلة تفاعلية */
export function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) env[k] = v;
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", ...extra };
}

/** يرفض أي وسيط فيه NUL أو سطر جديد (ما يلزمنا أبداً، وممكن يلخبط مخرجات سطرية) */
function assertArgs(args: readonly string[]) {
  for (const a of args) if (/[\0\r\n]/.test(a)) throw new Error("وسيط git غير صالح");
}

/** يشغّل git بوسائط ثابتة بدون shell */
export function git(args: readonly string[], opts: GitOptions): Promise<GitResult> {
  try {
    assertArgs(args);
  } catch (err) {
    return Promise.reject(err);
  }
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...args], {
      cwd: opts.cwd,
      env: gitEnv(opts.env),
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    const out: Buffer[] = [];
    let stderr = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      if (child.pid) killTree(child.pid);
      finish(() => reject(new GitTimeout(timeoutMs)));
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d: string) => {
      if (stderr.length < 20_000) stderr += d;
    });
    child.on("error", (err) =>
      finish(() => reject((err as NodeJS.ErrnoException).code === "ENOENT" ? new GitError("git غير مثبّت على هذا الجهاز أو غير موجود في PATH.", -1, "") : err)),
    );
    child.on("close", (code) =>
      finish(() => {
        const res = { code: code ?? -1, stdout: Buffer.concat(out), stderr };
        if (res.code !== 0 && !opts.allowFail) reject(new GitError(gitMessage(args, res), res.code, stderr));
        else resolve(res);
      }),
    );
  });
}

/** نص المخرجات بعد قص المسافات */
export async function gitText(args: readonly string[], opts: GitOptions): Promise<string> {
  return (await git(args, opts)).stdout.toString("utf8").trim();
}

/** رسالة خطأ مفهومة: اسم الأمر الفرعي وأول أسطر stderr */
function gitMessage(args: readonly string[], res: GitResult): string {
  // نتخطى الخيارات العامة قبل الأمر الفرعي (-c مفتاح=قيمة)
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) i += args[i] === "-c" ? 2 : 1;
  const sub = args[i] ?? "";
  const detail = res.stderr.trim().split(/\r?\n/).slice(0, 4).join(" / ");
  return `فشل أمر git ${sub} (الكود ${res.code})${detail ? `: ${detail}` : ""}`;
}

// ---------------------------------------------------------------- التحقق من المدخلات

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** معرّف commit أو tree كامل (40 أو 64 حرف hex) */
export function assertSha(s: string): string {
  if (!SHA.test(s)) throw new Error("معرّف git غير صالح");
  return s;
}

/** فرع جلسة: kecode/ ثم 8 حروف hex فقط؛ أي شي ثاني (مسافات، ..، ~، ^، :) يُرفض */
export function assertSessionBranch(b: string): string {
  if (!SESSION_BRANCH.test(b)) throw new Error("اسم فرع غير صالح");
  return b;
}

/** اسم فرع المستخدم كما رجّعه git: نرفض أي رمز ممنوع في أسماء الفروع أو يبدأ بشرطة */
export function assertBranchName(b: string): string {
  if (!b || b.startsWith("-") || b.startsWith("/") || b.endsWith("/") || b.endsWith(".lock") || b.includes("..") || b.includes("@{") || /[\x00-\x20\x7f~^:?*[\\]/.test(b)) {
    throw new Error("اسم فرع غير صالح");
  }
  return b;
}

/** مسار مطلق بدون رموز تحكم وما يبدأ بشرطة (ما يُقرأ كخيار) */
export function assertSafePath(p: string): string {
  if (!path.isAbsolute(p) || /[\0\r\n]/.test(p) || p.startsWith("-")) throw new Error("مسار غير صالح");
  return p;
}

/** مسار نسبي داخل المستودع كما يطلعه git (-z): بدون .. ولا مسار مطلق */
export function assertRepoPath(p: string): string {
  if (!p || /[\0\r\n]/.test(p) || path.isAbsolute(p) || p.split(/[\\/]/).some((s) => s === "..")) throw new Error("مسار غير صالح");
  return p;
}

/** يفصل مخرجات -z */
export const splitZ = (buf: Buffer) => buf.toString("utf8").split("\0").filter(Boolean);
