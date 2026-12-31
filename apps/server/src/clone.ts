import { spawn as nodeSpawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmdirSync, rmSync, statSync } from "node:fs";
import { cp, rename } from "node:fs/promises";
import path from "node:path";
import { checkCloneBranch, checkCloneFolderName, parseCloneProgress, redactRepoUrl, redactUrlsInText, validateRepoUrl } from "@seework/shared";
import { userDataDir } from "./datadir.js";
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
 *  - الدخول من git المستخدم نفسه (Credential Manager أو مفاتيح SSH)؛ SeeWork ما يطلب ولا يحفظ كلمة مرور أو رمز،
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
  if (!parent || !path.isAbsolute(parent) || /[\0\r\n]/.test(parent) || parent.startsWith("-")) throw new Error("اختر المجلد الذي سيوضع فيه المشروع.");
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
  if (!statSync(target).isDirectory()) throw new Error(`يوجد ملف بالاسم نفسه: ${target}. اختر اسماً آخر للمجلد.`);
  if (readdirSync(target).length > 0) throw new Error(`المجلد موجود ويحتوي على ملفات: ${target}. اختر اسماً آخر أو مجلداً فارغاً.`);
  return false;
}

/** يحذف ما انكتب: المجلد كله لو سويناه نحن، وإلا محتواه فقط (المجلد الفاضي كان موجوداً قبلنا) */
export function cleanupTarget(target: string, created: boolean): void {
  try {
    if (!existsSync(target)) return;
    if (created) return rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    for (const e of readdirSync(target)) rmSync(path.join(target, e), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (err) {
    log.warn("تعذّر حذف المجلد المستنسخ جزئياً", { err, data: { target } });
  }
}

/** ينقل المجلد. لو كان المكان على قرص ثاني أو الملفات ممسوكة: ينسخ ثم يحذف الأصل */
export async function moveFolder(from: string, to: string, move: (a: string, b: string) => Promise<void> = rename): Promise<void> {
  const created = checkTarget(to);
  if (!created) rmdirSync(to);
  try {
    await move(from, to);
  } catch {
    try {
      await cp(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
    } catch (err) {
      cleanupTarget(to, created);
      throw err;
    }
    cleanupTarget(from, true);
  }
}

/** رسالة عربية واضحة من مخرجات git عند الفشل */
export function cloneErrorMessage(stderr: string, code: number | null, branch?: string): string {
  const s = stderr;
  if (/Remote branch .* not found|couldn't find remote ref/i.test(s)) return `الفرع «${branch ?? ""}» غير موجود في المستودع.`;
  if (/Authentication failed|could not read (Username|Password)|terminal prompts disabled|Permission denied \(publickey|Invalid username or password|HTTP Basic: Access denied|returned error: 403|Host key verification failed/i.test(s)) {
    return "فشل التحقق من الهوية. سجّل دخولك في git (مدير بيانات الاعتماد Credential Manager) أو تأكد من مفتاح SSH، ثم حاول مرة أخرى. لا يطلب SeeWork كلمة المرور ولا يحفظها.";
  }
  if (/Repository not found|repository '.*' not found|does not appear to be a git repository|returned error: 404|not found/i.test(s)) {
    return "المستودع غير موجود، أو لا تملك صلاحية عليه. تأكد من الرابط ومن حسابك.";
  }
  if (/Could not resolve host|Failed to connect|Connection timed out|Connection refused|Network is unreachable|unable to access|early EOF|RPC failed|SSL|TLS|Operation timed out|Could not read from remote repository/i.test(s)) {
    return "خطأ في الشبكة: تعذّر الوصول إلى الخادم. تأكد من اتصالك بالإنترنت ومن الرابط، ثم حاول مرة أخرى.";
  }
  if (/already exists and is not an empty directory/i.test(s)) return "المجلد موجود ويحتوي على ملفات. اختر اسماً آخر أو مجلداً فارغاً.";
  const last = redactUrlsInText(s.trim().split(/\r?\n/).filter(Boolean).pop() ?? "");
  return last ? `فشل الاستنساخ: ${clip(last, 300)}` : `فشل الاستنساخ (الرمز ${code ?? "؟"}).`;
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

/** تنزيل ينتظر المستخدم يختار مكانه: dir = مجلده المؤقت، وpath = المستودع داخله (بعد ما ينزل) */
interface Staged {
  dir: string;
  path?: string;
  moving?: boolean;
}

interface Running {
  child: CloneChild;
  target: string;
  created: boolean;
  cancelled: boolean;
}

/** الاستنساخات الشغّالة (بمعرّف من الواجهة)؛ الإلغاء يقتل العملية وأبناءها ويحذف المجلد */
export class CloneManager {
  private readonly running = new Map<string, Running>();
  private readonly staged = new Map<string, Staged>();
  private readonly stagingRoot: () => string;
  private readonly spawn: CloneSpawn;
  private readonly kill: (pid: number) => void;
  private readonly track: (child: CloneChild, cmd: string) => void;
  /** أقل فرق بين رسالتين تقدّم (ملي ثانية) */
  private readonly throttleMs: number;

  constructor(opts: { spawn?: CloneSpawn; kill?: (pid: number) => void; track?: (child: CloneChild, cmd: string) => void; throttleMs?: number; stagingRoot?: () => string } = {}) {
    this.spawn = opts.spawn ?? (nodeSpawn as unknown as CloneSpawn);
    this.kill = opts.kill ?? killTree;
    this.track = opts.track ?? ((c, cmd) => trackProcess(c, cmd));
    this.throttleMs = opts.throttleMs ?? 120;
    this.stagingRoot = opts.stagingRoot ?? (() => path.join(userDataDir(), "clone-downloads"));
  }

  has(id: string): boolean {
    return this.running.has(id);
  }

  /** يبدأ الاستنساخ؛ الأحداث تجي على emit. يرمي فوراً لو الطلب نفسه غير صالح (ولا يُنشأ أي مجلد) */
  start(id: string, req: CloneRequest, emit: (e: CloneEvent) => void): void {
    if (!/^[\w-]{1,64}$/.test(id)) throw new Error("معرّف استنساخ غير صالح.");
    if (this.running.has(id)) throw new Error("هذا الاستنساخ قيد التشغيل.");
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
        log.info("أُلغي الاستنساخ", { data: { target } });
        return finish({ type: "failed", error: "أُلغي الاستنساخ وحُذف المجلد.", cancelled: true });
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

  /** ينزّل المستودع في مجلد مؤقت، ومكانه يختاره المستخدم بعدها (place) */
  startStaged(id: string, req: Omit<CloneRequest, "parent">, emit: (e: CloneEvent) => void): void {
    if (!/^[\w-]{1,64}$/.test(id)) throw new Error("معرّف استنساخ غير صالح.");
    if (this.staged.has(id)) throw new Error("هذا الاستنساخ قيد التشغيل.");
    const root = this.stagingRoot();
    // بقايا تنزيل انقطع بإغلاق مفاجئ
    if (existsSync(root)) for (const e of readdirSync(root)) if (!this.staged.has(e)) cleanupTarget(path.join(root, e), true);
    const dir = path.join(root, id);
    mkdirSync(dir, { recursive: true });
    const entry: Staged = { dir };
    this.staged.set(id, entry);
    try {
      this.start(id, { ...req, parent: dir }, (e) => {
        if (e.type === "done") entry.path = e.path;
        else if (e.type === "failed") this.discard(id);
        emit(e);
      });
    } catch (err) {
      this.discard(id);
      throw err;
    }
  }

  /** ينقل التنزيل للمجلد المختار ويرجّع مكانه. لو فشل، التنزيل يبقى */
  async place(id: string, parent: string): Promise<string> {
    const s = this.staged.get(id);
    if (!s?.path) throw new Error("التنزيل لم يعد موجوداً. نزّله من جديد.");
    if (s.moving) throw new Error("جارٍ نقل المشروع؛ انتظر حتى ينتهي.");
    const to = String(parent ?? "").trim();
    if (!to || !path.isAbsolute(to) || /[\0\r\n]/.test(to)) throw new Error("اختر المجلد الذي سيوضع فيه المشروع.");
    if (!existsSync(to) || !statSync(to).isDirectory()) throw new Error(`المجلد غير موجود: ${to}`);
    const target = path.join(path.resolve(to), path.basename(s.path));
    s.moving = true;
    try {
      await moveFolder(s.path, target);
    } finally {
      s.moving = false;
    }
    log.info("نُقل المستودع إلى مكانه", { data: { target } });
    this.discard(id);
    return target;
  }

  private discard(id: string): boolean {
    const s = this.staged.get(id);
    if (!s || s.moving) return false;
    this.staged.delete(id);
    cleanupTarget(s.dir, true);
    return true;
  }

  /** يوقف الاستنساخ: يقتل git وأبناءه، والحذف يصير لما تنتهي العملية (close) */
  cancel(id: string): boolean {
    const run = this.running.get(id);
    // خلص تنزيله وينتظر مكانه: نحذف التنزيل
    if (!run) return this.discard(id);
    run.cancelled = true;
    if (run.child.pid) this.kill(run.child.pid);
    return true;
  }

  /** يوقف كل الاستنساخات (إغلاق الخادم أو انقطاع صاحبها) */
  cancelAll(ids?: Iterable<string>): void {
    for (const id of ids ?? new Set([...this.running.keys(), ...this.staged.keys()])) this.cancel(id);
  }
}
