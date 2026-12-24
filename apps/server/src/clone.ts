import { spawn as nodeSpawn } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { checkCloneBranch, checkCloneFolderName, parseCloneProgress, redactRepoUrl, redactUrlsInText, validateRepoUrl } from "@kecode/shared";
import { killTree } from "./engines/check.js";
import { gitEnv, gitProgram } from "./git.js";
import { clip, scope } from "./log.js";
import { trackProcess } from "./procs.js";

const log = scope("clone");

/**
 * الاستنساخ من Git. القواعد:
 *  - الرابط https أو ssh فقط (validateRepoUrl)؛ file:// وext:: والمسارات المحلية مرفوضة، وكمان من git نفسه
 *    (-c protocol.ext.allow=never -c protocol.file.allow=never).
 *  - الوسائط مصفوفة لـ spawn بدون shell، والرابط والمجلد بعد "--" فما يُقرآن كخيارات.
 *  - المجلد الهدف غير موجود أو فاضي؛ الإلغاء أو الفشل يحذف اللي انكتب فيه.
 *  - الدخول من git المستخدم نفسه (Credential Manager أو مفاتيح SSH)؛ Kecode ما يطلب ولا يحفظ كلمة مرور أو رمز،
 *    وما يكتب معلومات الدخول في أي سجل (redactRepoUrl).
 */

export interface CloneRequest {
  url: string;
  parent: string;
  name: string;
  branch?: string;
}

/** وسائط git clone (بدون "git" نفسه) */
export function cloneArgs(url: string, target: string, branch?: string): string[] {
  const b = branch?.trim();
  return ["-c", "protocol.ext.allow=never", "-c", "protocol.file.allow=never", "clone", "--progress", ...(b ? ["--branch", b] : []), "--", url, target];
}

/** يتحقق من الطلب كاملاً ويرجّع الرابط النظيف والمجلد الهدف، أو يرمي برسالة عربية */
export function prepareClone(req: CloneRequest): { url: string; target: string; branch?: string; created: boolean } {
  const v = validateRepoUrl(req.url);
  if (!v.ok) throw new Error(v.error);
  const nameProblem = checkCloneFolderName(req.name);
  if (nameProblem) throw new Error(nameProblem);
  const branchProblem = checkCloneBranch(req.branch);
  if (branchProblem) throw new Error(branchProblem);
  const parent = String(req.parent ?? "").trim();
  if (!parent || !path.isAbsolute(parent) || /[\0\r\n]/.test(parent) || parent.startsWith("-")) throw new Error("اختر المجلد اللي ينحط فيه المشروع.");
  if (!existsSync(parent) || !statSync(parent).isDirectory()) throw new Error(`المجلد غير موجود: ${parent}`);
  const target = path.join(path.resolve(parent), req.name);
  // الاسم اسم واحد (checkCloneFolderName)، فالهدف داخل المجلد الأب مباشرة
  if (path.dirname(target) !== path.resolve(parent)) throw new Error("اسم المجلد غير صالح.");
  const created = checkTarget(target);
  const branch = req.branch?.trim();
  return { url: v.url, target, created, ...(branch ? { branch } : {}) };
}

/** الهدف غير موجود (true = بنسويه نحن) أو مجلد فاضي (false)؛ غير كذا يرمي */
export function checkTarget(target: string): boolean {
  if (!existsSync(target)) return true;
  if (!statSync(target).isDirectory()) throw new Error(`فيه ملف بنفس الاسم: ${target}. اختر اسماً ثانياً للمجلد.`);
  if (readdirSync(target).length > 0) throw new Error(`المجلد موجود وفيه ملفات: ${target}. اختر اسماً ثانياً أو مجلداً فاضياً.`);
  return false;
}

/** يحذف ما انكتب: المجلد كله لو سويناه نحن، وإلا محتواه فقط (المجلد الفاضي كان موجوداً قبلنا) */
export function cleanupTarget(target: string, created: boolean): void {
  try {
    if (!existsSync(target)) return;
    if (created) return rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    for (const e of readdirSync(target)) rmSync(path.join(target, e), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (err) {
    log.warn("تعذّر حذف المجلد نصف المستنسخ", { err, data: { target } });
  }
}

/** رسالة عربية واضحة من مخرجات git عند الفشل */
export function cloneErrorMessage(stderr: string, code: number | null, branch?: string): string {
  const s = stderr;
  if (/Remote branch .* not found|couldn't find remote ref/i.test(s)) return `الفرع «${branch ?? ""}» غير موجود في المستودع.`;
  if (/Authentication failed|could not read (Username|Password)|terminal prompts disabled|Permission denied \(publickey|Invalid username or password|HTTP Basic: Access denied|returned error: 403|Host key verification failed/i.test(s)) {
    return "فشل التحقق من الهوية. سجّل دخولك في git (مدير بيانات الاعتماد Credential Manager) أو تأكد من مفتاح SSH، ثم حاول مرة ثانية. Kecode ما يطلب كلمة المرور ولا يحفظها.";
  }
  if (/Repository not found|repository '.*' not found|does not appear to be a git repository|returned error: 404|not found/i.test(s)) {
    return "المستودع غير موجود، أو ما عندك صلاحية عليه. تأكد من الرابط ومن حسابك.";
  }
  if (/Could not resolve host|Failed to connect|Connection timed out|Connection refused|Network is unreachable|unable to access|early EOF|RPC failed|SSL|TLS|Operation timed out|Could not read from remote repository/i.test(s)) {
    return "خطأ في الشبكة: ما قدرنا نوصل للخادم. تأكد من اتصالك بالإنترنت ومن الرابط، ثم حاول مرة ثانية.";
  }
  if (/already exists and is not an empty directory/i.test(s)) return "المجلد موجود وفيه ملفات. اختر اسماً ثانياً أو مجلداً فاضياً.";
  const last = redactUrlsInText(s.trim().split(/\r?\n/).filter(Boolean).pop() ?? "");
  return last ? `فشل الاستنساخ: ${clip(last, 300)}` : `فشل الاستنساخ (كود ${code ?? "؟"}).`;
}

export const GIT_MISSING = "git غير مثبّت على هذا الجهاز أو غير موجود في PATH. ثبّته من git-scm.com ثم أعد المحاولة.";

/** ما يلزمنا من عملية git (للاختبار بعملية وهمية) */
export interface CloneChild {
  pid?: number;
  stderr: { setEncoding(e: "utf8"): unknown; on(e: "data", cb: (d: string) => void): unknown } | null;
  on(e: "error", cb: (err: NodeJS.ErrnoException) => void): unknown;
  on(e: "close", cb: (code: number | null) => void): unknown;
  once(e: "exit", cb: () => void): unknown;
}
export type CloneSpawn = (cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; shell: false; windowsHide: true; stdio: ["ignore", "ignore", "pipe"]; detached: boolean }) => CloneChild;

export type CloneEvent =
  | { type: "progress"; percent: number | null; phase: string; line: string }
  | { type: "done"; path: string }
  | { type: "failed"; error: string; cancelled?: true };

interface Running {
  child: CloneChild;
  target: string;
  created: boolean;
  cancelled: boolean;
}

/** الاستنساخات الشغّالة (بمعرّف من الواجهة)؛ الإلغاء يقتل العملية وأبناءها ويحذف المجلد */
export class CloneManager {
  private readonly running = new Map<string, Running>();
  private readonly spawn: CloneSpawn;
  private readonly kill: (pid: number) => void;
  private readonly track: (child: CloneChild, cmd: string) => void;
  /** أقل فرق بين رسالتين تقدّم (ملي ثانية) */
  private readonly throttleMs: number;

  constructor(opts: { spawn?: CloneSpawn; kill?: (pid: number) => void; track?: (child: CloneChild, cmd: string) => void; throttleMs?: number } = {}) {
    this.spawn = opts.spawn ?? (nodeSpawn as unknown as CloneSpawn);
    this.kill = opts.kill ?? killTree;
    this.track = opts.track ?? ((c, cmd) => trackProcess(c, cmd));
    this.throttleMs = opts.throttleMs ?? 120;
  }

  has(id: string): boolean {
    return this.running.has(id);
  }

  /** يبدأ الاستنساخ؛ الأحداث تجي على emit. يرمي فوراً لو الطلب نفسه غير صالح (ولا يُنشأ أي مجلد) */
  start(id: string, req: CloneRequest, emit: (e: CloneEvent) => void): void {
    if (!/^[\w-]{1,64}$/.test(id)) throw new Error("معرّف استنساخ غير صالح.");
    if (this.running.has(id)) throw new Error("هذا الاستنساخ شغّال.");
    const { url, target, branch, created } = prepareClone(req);
    const args = cloneArgs(url, target, branch);
    log.info("بدأ الاستنساخ", { data: { url: redactRepoUrl(url), target, branch: branch ?? null } });
    // المجلد الأب هو مكان التشغيل؛ git ينشئ الهدف بنفسه
    const child = this.spawn(gitProgram(), args, { cwd: path.dirname(target), env: gitEnv(), shell: false, windowsHide: true, stdio: ["ignore", "ignore", "pipe"], detached: process.platform !== "win32" });
    const run: Running = { child, target, created, cancelled: false };
    this.running.set(id, run);
    this.track(child, "git");

    let stderr = "";
    let lastSent = 0;
    let pending: CloneEvent | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      if (pending && this.running.get(id) === run) emit(pending);
      pending = null;
      lastSent = Date.now();
    };
    const progress = (e: CloneEvent) => {
      pending = e;
      const wait = this.throttleMs - (Date.now() - lastSent);
      if (wait <= 0) flush();
      else timer ??= setTimeout(flush, wait);
    };

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (d: string) => {
      if (stderr.length < 40_000) stderr += d;
      // git يحدّث السطر نفسه بـ \r؛ ناخذ آخر جزء فيه نص
      const parts = d.split(/[\r\n]+/).map((x) => x.trim()).filter(Boolean);
      for (const raw of parts) {
        const line = redactUrlsInText(raw);
        const p = parseCloneProgress(line);
        if (p) progress({ type: "progress", ...p, line: clip(line, 200) });
        else progress({ type: "progress", percent: null, phase: "", line: clip(line, 200) });
      }
    });

    let finished = false;
    const finish = (e: CloneEvent) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      this.running.delete(id);
      if (e.type !== "done") cleanupTarget(target, created);
      emit(e);
    };
    child.on("error", (err) => {
      log.warn("تعذّر تشغيل git للاستنساخ", { data: { code: err.code ?? null } });
      finish({ type: "failed", error: err.code === "ENOENT" ? GIT_MISSING : `تعذّر تشغيل git: ${clip(err.message, 200)}` });
    });
    child.on("close", (code) => {
      if (run.cancelled) {
        log.info("انلغى الاستنساخ", { data: { target } });
        return finish({ type: "failed", error: "انلغى الاستنساخ وانحذف المجلد.", cancelled: true });
      }
      if (code === 0) {
        log.info("انتهى الاستنساخ", { data: { target } });
        return finish({ type: "done", path: target });
      }
      const error = cloneErrorMessage(stderr, code, branch);
      log.warn("فشل الاستنساخ", { data: { code, url: redactRepoUrl(url), reason: clip(redactUrlsInText(stderr.trim().split(/\r?\n/).pop() ?? ""), 300) } });
      finish({ type: "failed", error });
    });
  }

  /** يوقف الاستنساخ: يقتل git وأبناءه، والحذف يصير لما تنتهي العملية (close) */
  cancel(id: string): boolean {
    const run = this.running.get(id);
    if (!run) return false;
    run.cancelled = true;
    if (run.child.pid) this.kill(run.child.pid);
    return true;
  }

  /** يوقف كل الاستنساخات (إغلاق الخادم أو انقطاع صاحبها) */
  cancelAll(ids?: Iterable<string>): void {
    for (const id of ids ?? [...this.running.keys()]) this.cancel(id);
  }
}
