import { randomUUID } from "node:crypto";
import { PLAN_READ_ONLY, type HistoryEvent, type WorkspaceInfo } from "@kecode/shared";
import { clip, type ScopedLogger } from "./log.js";
import { trustRoot } from "./projectTrust.js";
import { describeChanges, diffTrees, locateRepo, restoreChanges, SnapshotTimeout, takeSnapshot, type RepoLocation } from "./snapshot.js";

/** مجلدات فيها تراجع أو رجوع شغّال الحين (جذر المستودع): عملية وحدة لكل مجلد، حتى بين الجلسات */
const undoInProgress = new Set<string>();

export const UNDO_RUNNING_MESSAGE = "جاري التراجع عن تغييرات أمر في هذا المجلد.";

/** فيه تراجع أو رجوع شغّال على مجلد هذي الجلسة؟ */
export function undoRunning(cwd: string): boolean {
  return undoInProgress.size > 0 && undoInProgress.has(trustRoot(cwd));
}

/** تأكيد التراجع عن أمر shell: ملفات البطاقة، واللي تغيّر منها بعد الأمر */
export interface UndoPreview {
  files: string[];
  changed: string[];
}

/** أمر shell وافق عليه المستخدم وننتظر نهايته: لقطة ما قبله، أو سبب عدم المقارنة */
interface ShellRun {
  /** معرّف طلب الموافقة (يصير معرّف بطاقة التغييرات) */
  id: string;
  command: string;
  before?: string;
  skip?: { note: "slow" | "not-git" | "failed"; message?: string };
  /** الأمر من وكيل فرعي (معرّف التفويض) */
  sub?: string;
}

/** اللي تحتاجه لقطات الملفات من الجلسة (الجلسة تبنيه وتمرّر حالتها الحالية بدوال) */
export interface FilesHost {
  readonly id: string;
  readonly cwd: string;
  log(): ScopedLogger;
  workspace(): WorkspaceInfo;
  /** وضع التخطيط شغّال */
  planning(): boolean;
  /** التخطيط شغّال أو جاري تبديله: الملفات للقراءة فقط */
  planLocked(): boolean;
  /** سبب إن الجلسة ما تقدر تشتغل أصلاً (نسختها انتهت أو انحذفت) */
  unusable(): string | null;
  /** عملية ثانية على المجلد (دمج، حذف، تبديل محرّك…) */
  workspaceOpBlock(): string | null;
  /** فيه دور شغّال أو طلبات تنتظر */
  turnActive(): boolean;
  /** السجل المحفوظ (بعد إعادة التشغيل نقرأ منه اللقطات) */
  savedEvents(): HistoryEvent[];
  publish(event: HistoryEvent): void;
  track<T>(operation: () => Promise<T>): Promise<T>;
}

/**
 * لقطات ملفات الجلسة: تغييرات أوامر shell والتراجع عنها، ونقاط الرجوع لكل رسالة.
 * اللقطات trees في git (snapshot.ts) بدون لمس index المستودع ولا فروعه.
 */
export class SessionFiles {
  /** أوامر shell موافَق عليها تنتظر نهايتها، بمعرّف الاستدعاء */
  private shellRuns = new Map<string, ShellRun>();
  /** لقطات بطاقات التغييرات في هذا التشغيل (بمعرّف البطاقة)؛ بعد إعادة التشغيل نقرأها من السجل */
  private shellTrees = new Map<string, { before: string; after: string }>();
  private undone = new Set<string>();
  /** نقاط الرجوع لكل رسالة (معرّف ← tree)؛ بعد إعادة التشغيل تنقرأ من السجل */
  private checkpoints = new Map<string, string>();
  private repo: Promise<RepoLocation | null> | null = null;

  constructor(private host: FilesHost) {}

  private get log() {
    return this.host.log();
  }

  private repoLocation() {
    return (this.repo ??= locateRepo(this.host.cwd).catch(() => null));
  }

  // ---------------------------------------------------------------- أوامر shell

  /** أوامر المحرّك السابق ما عادت تنتظر نهايتها (تبديل المحرّك) */
  clearShellRuns() {
    this.shellRuns.clear();
  }

  hasShellRun(callId: string): boolean {
    return this.shellRuns.has(callId);
  }

  /** الأمر ما راح يشتغل (انرفض بعد اللقطة): ما ننتظر نهايته */
  dropShellRun(callId: string) {
    this.shellRuns.delete(callId);
  }

  /** لقطة قبل الأمر؛ أي مشكلة تُسجَّل وتتحول لسبب يظهر في البطاقة، وما توقف الأمر */
  async snapshotBefore(id: string, callId: string, command: string, sub?: string) {
    // نفس الاستدعاء ممكن يطلب أكثر من موافقة (مثل أوامر فرعية في Codex): اللقطة الأولى هي الأساس
    if (this.shellRuns.has(callId)) return;
    const tag = sub ? { sub } : {};
    if (!this.host.workspace().git) return void this.shellRuns.set(callId, { id, command, skip: { note: "not-git" }, ...tag });
    const started = Date.now();
    try {
      const before = await takeSnapshot(this.host.cwd);
      this.shellRuns.set(callId, { id, command, before, ...tag });
      this.log.debug("لقطة قبل أمر shell", { data: { ms: Date.now() - started } });
    } catch (err) {
      const slow = err instanceof SnapshotTimeout;
      this.log.warn(slow ? "اللقطة تجاوزت 5 ثواني؛ تجاوزت مقارنة الملفات لهذا الأمر" : "تعذّرت اللقطة قبل أمر shell؛ تجاوزت المقارنة", { err: slow ? undefined : err, data: { ms: Date.now() - started } });
      this.shellRuns.set(callId, { id, command, skip: slow ? { note: "slow" } : { note: "failed", message: (err as Error).message }, ...tag });
    }
  }

  /** الأمر انتهى: لقطة ثانية ومقارنة، وبطاقة لو فيه ملفات تغيّرت */
  async snapshotAfter(callId: string) {
    const run = this.shellRuns.get(callId);
    if (!run) return;
    this.shellRuns.delete(callId);
    const base = { type: "shell-changes" as const, sessionId: this.host.id, id: run.id, command: clip(run.command, 2000), ...(run.sub ? { sub: run.sub } : {}) };
    if (run.skip) return this.host.publish({ ...base, note: run.skip.note, files: [], ...(run.skip.message ? { message: run.skip.message } : {}) });
    const started = Date.now();
    try {
      const after = await takeSnapshot(this.host.cwd);
      const loc = await this.repoLocation();
      if (!loc) throw new Error("المجلد ما عاد مستودع git");
      const changes = await diffTrees(loc, run.before!, after);
      this.log.info("مقارنة الملفات بعد أمر shell", { data: { files: changes.length, ms: Date.now() - started } });
      if (!changes.length) return;
      const files = await describeChanges(loc, changes);
      this.shellTrees.set(run.id, { before: run.before!, after });
      this.host.publish({ ...base, note: "changed", files, trees: { before: run.before!, after } });
    } catch (err) {
      const slow = err instanceof SnapshotTimeout;
      this.log.warn(slow ? "اللقطة بعد الأمر تجاوزت 5 ثواني؛ تجاوزت المقارنة" : "تعذّرت مقارنة الملفات بعد أمر shell", { err: slow ? undefined : err });
      this.host.publish({ ...base, note: slow ? "slow" : "failed", files: [], ...(slow ? {} : { message: (err as Error).message }) });
    }
  }

  /** لقطات بطاقة الأمر (من الذاكرة أو من السجل بعد إعادة التشغيل)؛ يرمي لو التراجع غير ممكن */
  private undoTrees(id: string): { before: string; after: string } {
    if (this.host.planLocked()) throw new Error(PLAN_READ_ONLY);
    const blocked = this.host.unusable();
    if (blocked) throw new Error(blocked);
    let trees = this.shellTrees.get(id);
    let done = this.undone.has(id);
    if (!trees || !done) {
      // بعد إعادة التشغيل: من السجل المحفوظ
      for (const e of this.host.savedEvents()) {
        if (e.type === "shell-changes" && e.id === id && e.trees) trees ??= e.trees;
        if (e.type === "shell-undone" && e.id === id && e.ok) done = true;
      }
    }
    if (!trees) throw new Error("ما لقيت لقطة هذا الأمر، فما أقدر أتراجع عنه.");
    if (done) throw new Error("تم التراجع عن هذا الأمر من قبل.");
    return trees;
  }

  /**
   * ملفات البطاقة، واللي منها تغيّر بعد الأمر (الوكيل أو المستخدم عدّلها): نأخذ لقطة الحين ونقارنها بلقطة «بعد الأمر».
   * التراجع يرجّع الملف لحالة «قبل الأمر»، فأي تعديل جديد عليه بيضيع؛ لهذا يُعرض للمستخدم قبل التراجع.
   */
  private async undoState(id: string): Promise<{ trees: { before: string; after: string }; loc: RepoLocation; preview: UndoPreview }> {
    const trees = this.undoTrees(id);
    const loc = await this.repoLocation();
    if (!loc) throw new Error("مجلد الجلسة ما عاد مستودع git.");
    let drift: Set<string>;
    let card: Awaited<ReturnType<typeof diffTrees>>;
    try {
      card = await diffTrees(loc, trees.before, trees.after);
      const now = await takeSnapshot(this.host.cwd, 30_000);
      drift = new Set((await diffTrees(loc, trees.after, now)).map((c) => c.repoPath));
    } catch (err) {
      // ما نتراجع بدون ما نتأكد إن ملفاتك ما تتمسح
      throw new Error(`تعذّر التحقق من حالة الملفات قبل التراجع: ${(err as Error).message}`);
    }
    return { trees, loc, preview: { files: card.map((c) => c.path), changed: card.filter((c) => drift.has(c.repoPath)).map((c) => c.path) } };
  }

  /** يجهّز تأكيد «تراجع» للواجهة بدون ما يغيّر شي */
  async undoPreview(id: string): Promise<UndoPreview> {
    return this.host.track(async () => (await this.undoState(id)).preview);
  }

  /**
   * «تراجع»: يرجّع ملفات البطاقة لحالة ما قبل الأمر، داخل مجلد الجلسة فقط (النسخة، أو المجلد الأصلي في العمل المباشر).
   * acknowledged = الملفات اللي تغيّرت بعد الأمر وشافها المستخدم في التأكيد؛ لو فيه ملف تغيّر وما هو فيها
   * ما نتراجع ونرجع التأكيد الجديد (null = تم التراجع، أو فشل ونُشر السبب).
   */
  async undoShell(id: string, acknowledged: string[] = []): Promise<UndoPreview | null> {
    if (this.host.planLocked()) throw new Error(PLAN_READ_ONLY);
    return this.exclusive(() => this.host.track(() => this.performUndo(id, acknowledged)));
  }

  private async performUndo(id: string, acknowledged: string[]): Promise<UndoPreview | null> {
    const { trees, loc, preview } = await this.undoState(id);
    if (preview.changed.some((p) => !acknowledged.includes(p))) return preview;
    try {
      const n = await restoreChanges(loc, trees.before, trees.after);
      this.undone.add(id);
      this.log.info("تراجع عن تغييرات أمر shell", { data: { files: n, changedAfter: preview.changed.length } });
      this.host.publish({ type: "shell-undone", sessionId: this.host.id, id, ok: true, message: `رجّعت ${n} ${n === 1 ? "ملف" : "ملفات"} لحالة ما قبل الأمر.` });
    } catch (err) {
      this.log.warn("تعذّر التراجع عن تغييرات أمر shell", { err });
      this.host.publish({ type: "shell-undone", sessionId: this.host.id, id, ok: false, message: `تعذّر التراجع: ${(err as Error).message}` });
    }
    return null;
  }

  /** تراجع أو رجوع واحد لكل مجلد في نفس الوقت */
  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const root = trustRoot(this.host.cwd);
    if (undoInProgress.has(root)) throw new Error(UNDO_RUNNING_MESSAGE);
    undoInProgress.add(root);
    try {
      return await operation();
    } finally {
      undoInProgress.delete(root);
    }
  }

  // ---------------------------------------------------------------- نقاط الرجوع (لكل رسالة)

  /** لقطة الملفات لحظة إرسال الرسالة؛ ما تمنع الإرسال: لو تعذّرت (أو بطيئة) ترسل الرسالة بدون نقطة رجوع */
  async takeCheckpoint(): Promise<{ id: string; tree: string } | undefined> {
    const workspace = this.host.workspace();
    // التخطيط للقراءة فقط، وما فيه شي يحتاج رجوع
    if (!workspace.git || this.host.planning() || workspace.missing) return undefined;
    const started = Date.now();
    try {
      const tree = await takeSnapshot(this.host.cwd);
      const id = randomUUID();
      this.checkpoints.set(id, tree);
      this.log.debug("نقطة رجوع للرسالة", { data: { ms: Date.now() - started } });
      return { id, tree };
    } catch (err) {
      const slow = err instanceof SnapshotTimeout;
      this.log.warn(slow ? "لقطة نقطة الرجوع تجاوزت المهلة؛ الرسالة بدون نقطة رجوع" : "تعذّرت لقطة نقطة الرجوع؛ الرسالة بدون نقطة رجوع", { err: slow ? undefined : err, data: { ms: Date.now() - started } });
      return undefined;
    }
  }

  /** لقطة نقطة الرجوع (من الذاكرة أو من السجل بعد إعادة التشغيل) */
  private checkpointTree(id: string): string {
    let tree = this.checkpoints.get(id);
    if (!tree) {
      for (const e of this.host.savedEvents()) {
        if (e.type === "user-text" && e.checkpoint?.id === id) {
          tree = e.checkpoint.tree;
          break;
        }
      }
    }
    if (!tree) throw new Error("ما لقيت نقطة الرجوع لهذي الرسالة.");
    this.checkpoints.set(id, tree);
    return tree;
  }

  /** الرجوع يكتب في ملفات المجلد: ما يصير والوكيل شغّال أو المجلد مشغول بعملية ثانية */
  private guardRewind() {
    if (this.host.planLocked()) throw new Error(PLAN_READ_ONLY);
    const blocked = this.host.unusable() ?? this.host.workspaceOpBlock();
    if (blocked) throw new Error(blocked);
    if (this.host.turnActive()) throw new Error("أوقف الدور الحالي أول، وبعدها رجّع الملفات.");
  }

  /** الملفات اللي تغيّرت بين نقطة الرجوع والحين (من مجلد الجلسة)، ومعها اللي يلزم للترجيع */
  private async rewindState(id: string) {
    const tree = this.checkpointTree(id);
    const loc = await this.repoLocation();
    if (!loc) throw new Error("مجلد الجلسة ما عاد مستودع git.");
    try {
      const now = await takeSnapshot(this.host.cwd, 30_000);
      const changes = await diffTrees(loc, tree, now);
      return { tree, now, loc, files: changes.map((c) => c.path) };
    } catch (err) {
      throw new Error(`تعذّر حساب الملفات اللي تغيّرت من بعد الرسالة: ${(err as Error).message}`);
    }
  }

  /** يجهّز تأكيد «رجّع الملفات» بدون ما يغيّر شي */
  async rewindPreview(id: string): Promise<string[]> {
    this.guardRewind();
    return this.host.track(async () => (await this.rewindState(id)).files);
  }

  /**
   * يرجّع ملفات مجلد الجلسة لحالتها لحظة إرسال الرسالة: المعدّل والمحذوف يرجع، والجديد ينحذف.
   * acknowledged = الملفات اللي شافها المستخدم في التأكيد؛ لو تغيّر ملف ثاني من بعدها ما نرجّع
   * ونرد قائمة جديدة (null = تم الترجيع). المحادثة نفسها ما ترجع: المحرّك يتذكر اللي صار.
   */
  async rewindFiles(id: string, acknowledged: string[]): Promise<string[] | null> {
    this.guardRewind();
    return this.exclusive(() =>
      this.host.track(async () => {
        const { tree, now, loc, files } = await this.rewindState(id);
        if (files.some((f) => !acknowledged.includes(f))) return files;
        const n = await restoreChanges(loc, tree, now);
        this.log.info("رجوع الملفات لما قبل رسالة", { data: { files: n } });
        this.host.publish({
          type: "notice",
          sessionId: this.host.id,
          text: n
            ? `رجّعت ${n} ${n === 1 ? "ملف" : "ملفات"} لحالتها قبل الرسالة. المحادثة ما ترجع: الوكيل يتذكر اللي صار، فقل له لو تبيه يتجاهله.`
            : "الملفات أصلاً على حالتها قبل الرسالة؛ ما تغيّر شي.",
        });
        return null;
      }),
    );
  }
}
