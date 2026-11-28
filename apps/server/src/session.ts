import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ASK_TOOL,
  COMMAND_OUTPUT_SESSION_CAP_BYTES,
  COMMAND_OUTPUT_TAIL_BYTES,
  DEFAULT_MODEL,
  EDIT_TOOLS,
  MODEL_ID,
  MAX_ATTACHMENT_BYTES,
  SHELL_TOOLS,
  emptyUsage,
  tailBytes,
  isReadOnlyCommand,
  protectedVerdict,
  type ApprovalMode,
  type EditFile,
  type PendingEdit,
  type ProtectedVerdict,
  type AskQuestion,
  type Attachment,
  type ChangedFile,
  type Engine,
  type EngineCommand,
  type HistoryEvent,
  type InstallInfo,
  type MovedTo,
  type PlanLimit,
  type ServerEvent,
  type SessionInfo,
  type WorkspaceOp,
  type SessionStatus,
  type TaskFailedCommand,
  type UsageTotals,
  type WorkspaceInfo,
  SESSION_TITLE_MAX,
} from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { buildEdit, buildEditFromProposals } from "./edit.js";
import { detectInstall, runProcess, type RunningProc } from "./install.js";
import { buildBrainPrompt, projectKey } from "./brain.js";
import { appendActivity } from "./activity.js";
import { createAdapter } from "./engines/index.js";
import { clip, engineSource, scope, type ScopedLogger } from "./log.js";
import { checkAnswers, parseQuestions } from "./questions.js";
import { describeChanges, diffTrees, locateRepo, restoreChanges, SnapshotTimeout, takeSnapshot, type RepoLocation } from "./snapshot.js";
import type { SessionMeta, SessionStore, SessionWriter, TurnRecord } from "./store.js";
import { discardWorktree, unmergedCount, workspaceChanges, worktreeMissing } from "./workspace.js";
import type { ApprovalDecision, CloseOptions, EngineAdapter, EngineHost, EngineUsage, SavedAttachment, ToolResult } from "./engines/types.js";

type Emit = (event: ServerEvent) => void;

interface Waiter {
  resolve: (decision: ApprovalDecision) => void;
  input: Record<string, unknown>;
  /** للسجل فقط: اسم الأداة والملف، بدون أي مدخلات أخرى (قد تحوي أوامر أو محتوى) */
  tool: string;
  file?: string;
  /** معرّف استدعاء الأداة عند المحرّك (يرجع في onToolDone) */
  callId?: string;
  /** طلب AskUserQuestion: ما ينحل إلا بجواب (answer)، مو بموافقة */
  questions?: AskQuestion[];
  /** حكم فلتر «محمي» على الطلب (بعد ما تنعرض بطاقته)؛ بدونه = ينتظر المستخدم دائماً */
  verdict?: () => ProtectedVerdict;
  /** ms: وقت الطلب (للنظرة العامة) */
  at?: number;
  /** التعديل كما انعرض في البطاقة (للنظرة العامة) */
  edit?: PendingEdit;
  /** البطاقة انعرضت في الواجهة */
  shown?: boolean;
}

/** نهاية تشغيل الجلسة (للمهام): ok = انتهى الدور بنجاح، failed = خطأ، stopped = أوقفها المستخدم */
export type RunEnd = { result: "ok" | "failed" | "stopped"; reason?: string; failedCommand?: TaskFailedCommand };

/** أمر shell وافق عليه المستخدم وننتظر نهايته: لقطة ما قبله، أو سبب عدم المقارنة */
interface ShellRun {
  /** معرّف طلب الموافقة (يصير معرّف بطاقة التغييرات) */
  id: string;
  command: string;
  before?: string;
  skip?: { note: "slow" | "not-git" | "failed"; message?: string };
}

const isShell = (tool: string) => (SHELL_TOOLS as readonly string[]).includes(tool);

/** يظهر لما الجلسة ما تقدر تشتغل لأن نسختها انتهت أو انحذفت */
export const WORKSPACE_MISSING_MESSAGE = "نسخة هذه الجلسة (worktree) انحذفت من برا SeeWork، فالجلسة ما تقدر تشتغل. تقدر تحذفها من القائمة.";
const WORKSPACE_ENDED_MESSAGE = "انتهت هذه الجلسة (حُفظت ودُمجت). افتح جلسة جديدة للمتابعة.";
/** نسخة انتهت بغير الدمج: جلسات انحفظت قبل توحيد الحذف بحالة discarded («حذف النسخة» القديم) */
export const WORKSPACE_GONE_MESSAGE = "انتهت نسخة هذه الجلسة (worktree)، فالجلسة ما تقدر تشتغل. افتح جلسة جديدة للمتابعة، أو احذفها من القائمة.";
const DELETE_FAILED_MESSAGE = "تعذّر حذف هذه الجلسة وتوقّف وكيلها؛ أعد محاولة الحذف من القائمة.";

/** الملف المستهدف إن وُجد في مدخلات الأداة (نصّ فقط) */
function targetFile(input: Record<string, unknown>): string | undefined {
  const f = input.file_path ?? input.notebook_path ?? input.path;
  return typeof f === "string" ? f : undefined;
}

/** ينتظر الوعد حتى مهلة؛ بعدها يرمي رسالة عربية (الوعد الأصلي يكمل وحده) */
function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)))]).finally(() => clearTimeout(timer));
}

/** يظهر في سجل جلسة كان فيها دور شغّال لما توقف الخادم */
export const INTERRUPTED_NOTICE = "انقطع الدور بسبب إعادة تشغيل الخادم.";
/** يظهر لما المحرّك ما لقى جلسته السابقة وبدأ جلسة جديدة */
export const RESUME_FAILED_NOTICE =
  "ذاكرة المحادثة السابقة ما انحفظت عند المحرّك، فبدأت جلسة جديدة في نفس المجلد. السجل المعروض هنا باقي، لكن المحرّك ما يتذكّر ما قبل هذا السطر.";

export interface SessionOptions {
  /** مخزن الحفظ على القرص؛ بدونه الجلسة في الذاكرة فقط */
  store?: SessionStore;
  /** جلسة محفوظة نستعيدها: نفس المعرّف والتكلفة ومعرّف جلسة المحرّك، وحالتها idle */
  restore?: SessionMeta;
  /** معرّف الجلسة الجديدة (لو انحجز قبلها، مثلاً لتسمية فرع النسخة) */
  id?: string;
  /** أين تشتغل الجلسة الجديدة؛ بدونه: مباشرة في cwd بدون لقطات git */
  workspace?: WorkspaceInfo;
  /** سطر توضيحي يُكتب في سجل الجلسة الجديدة عند إنشائها (مثل: الملفات اللي نُسخت للنسخة) */
  notice?: string;
  /** نموذج الجلسة الجديدة (بدونه أو default = الافتراضي) */
  model?: string;
  /** الجلسات الثانية الموجودة (الخادم يعطينا قائمتها): نعرف منها مين يشاركنا نفس النسخة بعد /clear */
  siblings?: (self: Session) => Session[];
  /** وضع الموافقة (بدونه = يدوي) */
  approvalMode?: ApprovalMode;
  /** الجلسة تشغّل مهمة */
  task?: { id: string; title: string };
}

/** default أو فاضي = بدون نموذج محدد؛ غير كذا لازم يكون بشكل معرّف نموذج */
export function normalizeModel(model: unknown): string | undefined {
  if (model === undefined || model === null || model === "" || model === DEFAULT_MODEL) return undefined;
  if (typeof model !== "string" || !MODEL_ID.test(model)) throw new Error("اسم النموذج غير صالح.");
  return model;
}

/** تأكيد التراجع عن أمر shell: ملفات البطاقة، واللي تغيّر منها بعد الأمر */
export interface UndoPreview {
  files: string[];
  changed: string[];
}

/**
 * جلسة عامة لأي محرّك: تملك المحوّل وتدير الحالة والموافقات المعلّقة،
 * وتحتفظ بالمنطق المشترك (حماية المسارات، بناء الـ diff، حفظ المرفقات، حساب التكلفة، الحفظ على القرص).
 */
export class Session {
  readonly id: string;
  private status: SessionStatus = "idle";
  private usage: UsageTotals;
  /** ما انحفظ من استخدام قبل إعادة تشغيل الخادم؛ المحوّل الجديد يبلّغ من الصفر فوقه */
  private readonly usageBase: UsageTotals;
  private engineUsage: EngineUsage = {};
  private readonly createdAt: number;
  private lastActivity: number;
  private engineSessionId: string | undefined;
  /** النموذج للرسائل الجاية (undefined = الافتراضي) */
  private model: string | undefined;
  private waiters = new Map<string, Waiter>();
  private adapter: EngineAdapter;
  private readonly log: ScopedLogger;
  private readonly engineLog: ScopedLogger;
  private readonly store: SessionStore | null;
  /** null = بدون حفظ (ما في مخزن، أو بعد الإغلاق) */
  private writer: SessionWriter | null;
  /** فشلت آخر كتابة على القرص */
  private unsaved = false;
  private closed = false;
  /** أُعيد بناؤها من سجلها بعد تلف ملفها الوصفي */
  private restored: boolean;
  private workspace: WorkspaceInfo;
  /** أوامر shell موافَق عليها تنتظر نهايتها، بمعرّف الاستدعاء */
  private shellRuns = new Map<string, ShellRun>();
  /** أوامر shell المسموح بها وننتظر نتيجتها (رمز الخروج والمخرجات) */
  private commandRuns = new Map<string, { id: string; tool: string; command: string; started: number }>();
  /** تعديلات وافقنا عليها وننتظر نهاية تنفيذها: معرّف استدعاء الأداة ← معرّف الطلب */
  private editRuns = new Map<string, string>();
  /** مجموع بايتات مخرجات الأوامر المحفوظة في هذا التشغيل (سقف الجلسة) */
  private commandOutputBytes = 0;
  /** لقطات بطاقات التغييرات في هذا التشغيل (بمعرّف البطاقة)؛ بعد إعادة التشغيل نقرأها من السجل */
  private shellTrees = new Map<string, { before: string; after: string }>();
  private undone = new Set<string>();
  private repo: Promise<RepoLocation | null> | null = null;
  /** عملية على النسخة (دمج أو حذف) شغّالة؛ تنبث للواجهة في SessionInfo حتى تقفل الإرسال والموافقات */
  private workspaceOp: WorkspaceOp | null = null;
  /** آخر قائمة أوامر جابها المحرّك لهذي الجلسة */
  private commandsCache: EngineCommand[] = [];
  private readonly siblings: (self: Session) => Session[];
  /** الحذف بدأ وتوقف الوكيل لكن النسخة ما انحذفت: الجلسة مقفلة لين يتكرر الحذف */
  private deleteFailed = false;
  /** «تثبيت الحزم» شغّال (بضغطة المستخدم فقط) */
  private installProc: RunningProc | null = null;
  /** عمليات ثانية ماسكة مجلد الجلسة (الطرفيات): تنقفل مع الجلسة وقبل حذف نسختها أو دمجها */
  private releasers: (() => Promise<void>)[] = [];
  private approvalMode: ApprovalMode;
  /** عنوان اختاره المستخدم */
  private title?: string;
  readonly task: { id: string; title: string } | undefined;
  /** دردشة منفصلة انتقلت إلى جلسة في مشروع */
  private movedTo?: MovedTo;
  /** المستخدم أوقف الدور الحالي (interrupt): نهايته «أُوقفت» مو «نجحت» */
  private stopRequested = false;
  private runEndListeners: ((end: RunEnd) => void)[] = [];
  private needsUserListeners: (() => void)[] = [];
  /** آخر أمر shell فشل في الدور الحالي (يرافق نهاية تشغيل فاشلة أو متوقفة للمهام) */
  private lastFailedCommand: TaskFailedCommand | undefined;

  /**
   * المرفقات تُحفظ خارج المشروع حتى ما تتلخبط ملفاته، ونعطي المحرّك صلاحية قراءتها.
   * مكانها مجلد خاص بالجلسة داخل مجلد البيانات (مو %TEMP% اللي ممكن ينظّفه النظام)، وينحذف مع حذف الجلسة.
   */
  readonly uploadsDir: string;

  constructor(
    readonly cwd: string,
    private emit: Emit,
    readonly engine: Engine = "claude-code",
    // يرمي createAdapter خطأ عربي إذا كان المحرّك غير مدعوم، قبل ما تُسجَّل الجلسة؛ والمحوّل يُحقن للاختبارات
    adapter: EngineAdapter = createAdapter(engine),
    options: SessionOptions = {},
  ) {
    const saved = options.restore;
    this.id = saved?.id ?? options.id ?? randomUUID();
    // جلسات محفوظة قبل ميزة النسخ ما فيها workspace: كانت تشتغل مباشرة في cwd
    this.workspace = { ...(saved?.workspace ?? options.workspace ?? { mode: "direct", originalDir: cwd, git: false }) };
    delete this.workspace.missing;
    this.uploadsDir = uploadsDirFor(this.id);
    this.adapter = adapter;
    this.siblings = options.siblings ?? (() => []);
    this.log = scope("session", { sessionId: this.id, engine });
    this.engineLog = scope(engineSource(engine), { sessionId: this.id, engine });
    this.store = options.store ?? null;
    this.writer = this.store?.writer(this.id) ?? null;
    const now = Date.now();
    this.createdAt = saved?.createdAt ?? now;
    this.lastActivity = saved?.lastActivity ?? now;
    this.engineSessionId = saved?.engineSessionId;
    this.restored = !!saved?.restored;
    this.model = saved ? saved.model : normalizeModel(options.model);
    this.approvalMode = (saved ? saved.approvalMode : options.approvalMode) === "protected" ? "protected" : "manual";
    this.task = saved?.task ?? options.task;
    this.title = saved?.title;
    this.movedTo = saved?.movedTo;
    // محرّك يبلّغ عن التكلفة يبدأ من 0، وغيره يبقى غير متوفر
    const zero = adapter.reportsCost ? { ...emptyUsage(), costUsd: 0 } : emptyUsage();
    this.usageBase = saved ? { ...zero, ...saved.usage } : zero;
    this.usage = { ...this.usageBase };

    if (worktreeMissing(this.workspace)) {
      this.workspace.missing = true;
      this.log.warn("نسخة الجلسة مفقودة (انحذفت من برا)؛ الجلسة تنعرض وما تشتغل", { data: { worktree: this.workspace.worktreePath } });
    }
    if (saved) {
      this.log.info("استُعيدت جلسة محفوظة", { data: { cwd, resumable: !!saved.engineSessionId, mode: this.workspace.mode } });
      // الخادم توقف والدور شغّال: نكتب إنه انقطع، والجلسة ترجع idle وما يشتغل المحرّك إلا برسالة جديدة
      if (saved.status === "running" || saved.status === "awaiting-approval" || saved.status === "awaiting-answer") {
        this.log.info("كان فيها دور شغّال وقت توقف الخادم؛ انعرض إنه انقطع");
        this.persist({ type: "notice", sessionId: this.id, text: INTERRUPTED_NOTICE });
      }
    } else this.log.info("بدأت الجلسة", { data: { cwd, mode: this.workspace.mode, branch: this.workspace.branch, git: this.workspace.git } });
    this.saveMeta();
    if (!saved && this.store && !this.unsaved) this.log.info("حُفظت الجلسة على القرص", { data: { dir: this.store.dir } });
    if (!saved && options.notice) this.persist({ type: "notice", sessionId: this.id, text: options.notice });

    // عقل المشروع: بصمته من المجلد الأصلي للمشروع (مو مجلد النسخة المؤقت)
    const brain = buildBrainPrompt(this.workspace.originalDir ?? cwd);
    this.adapter.start({ cwd, uploadsDir: this.uploadsDir, log: this.engineLog, resumeId: this.engineSessionId, ...(this.model ? { model: this.model } : {}), ...(brain ? { brain } : {}) }, this.host);
  }

  /** زر «تثبيت الحزم»: لنسخة شغّالة فيها ملف lock فقط (نفحص القرص كل مرة: الوكيل ممكن يضيف الملف أو يحذفه) */
  private installInfo(): InstallInfo | undefined {
    if (!this.hasActiveWorktree || !this.workspace.worktreePath) return undefined;
    const plan = detectInstall(this.workspace.worktreePath, this.cwd);
    if (!plan) return undefined;
    return { manager: plan.manager, command: plan.command, dir: plan.dir, ...(this.installProc ? { running: true } : {}) };
  }

  info(): SessionInfo {
    const install = this.installInfo();
    return {
      id: this.id,
      ...(this.title ? { title: this.title } : {}),
      cwd: this.cwd,
      workspace: { ...this.workspace, ...(this.sharers().length ? { sharedBy: this.sharers().length } : {}) },
      ...(install ? { install } : {}),
      engine: this.engine,
      ...(this.model ? { model: this.model } : {}),
      status: this.status,
      usage: this.usage,
      createdAt: this.createdAt,
      lastActivity: this.lastActivity,
      ...(this.unsaved ? { unsaved: true } : {}),
      ...(this.workspaceOp ? { workspaceOp: this.workspaceOp } : {}),
      ...(this.restored ? { restored: true } : {}),
      approvalMode: this.approvalMode,
      ...(this.title ? { title: this.title } : {}),
      ...(this.task ? { task: this.task } : {}),
      ...(this.movedTo ? { movedTo: this.movedTo } : {}),
    };
  }

  /** المجلد اللي اختاره المستخدم (مو مسار النسخة) */
  get projectDir(): string {
    return this.workspace.originalDir ?? this.cwd;
  }

  /** نسخة الجلسة موجودة وشغّالة (مو مدموجة ولا محذوفة ولا مفقودة) */
  get hasActiveWorktree() {
    return this.workspace.mode === "worktree" && this.workspace.state === "active" && !this.workspace.missing;
  }

  /** الجلسة ما تقبل رسائل: نسختها انتهت أو انحذفت من برا */
  private get unusable(): string | null {
    if (this.workspace.missing) return WORKSPACE_MISSING_MESSAGE;
    if (this.workspace.mode === "worktree" && this.workspace.state === "merged") return WORKSPACE_ENDED_MESSAGE;
    if (this.workspace.mode === "worktree" && this.workspace.state !== "active") return WORKSPACE_GONE_MESSAGE;
    return null;
  }

  /** رسالة الرفض والنسخة تُدمج أو تُحذف: المحرّك لو اشتغل الحين يكتب في مجلد ينحذف بعد لحظات */
  private get workspaceOpBlock(): string | null {
    if (this.workspaceOp === "merging") return "جاري دمج النسخة؛ ما تقدر ترسل رسالة حتى يخلص.";
    if (this.workspaceOp === "deleting") return "جاري حذف الجلسة؛ ما تقدر ترسل رسالة.";
    if (this.workspaceOp === "pr") return "جاري إنشاء pull request؛ ما تقدر ترسل رسالة حتى يخلص.";
    if (this.workspaceOp === "cleaning") return "جاري حذف النسخة والفرع؛ ما تقدر ترسل رسالة.";
    if (this.deleteFailed) return DELETE_FAILED_MESSAGE;
    return null;
  }

  /** جلسات ثانية نشطة على نفس النسخة (بعد /clear): النسخة ما تنحذف ولا تندمج وهي مستخدمة */
  private sharers(): Session[] {
    const wt = this.workspace.worktreePath;
    if (!wt || !this.hasActiveWorktree) return [];
    return this.siblings(this).filter((o) => o !== this && !o.closed && o.hasActiveWorktree && o.workspace.worktreePath === wt);
  }

  /** يسجّل عملية تنقفل مع الجلسة، وقبل حذف نسختها أو حذفها بعد الدمج */
  onRelease(fn: () => Promise<void>) {
    this.releasers.push(fn);
  }

  private async releaseWorkspace() {
    await Promise.all(this.releasers.map((fn) => fn().catch((err) => this.log.warn("تعذّر إنهاء عملية ماسكة مجلد الجلسة", { err }))));
  }

  /** سبب منع فتح طرفية لهذي الجلسة (null = مسموح) */
  get terminalBlock(): string | null {
    if (this.closed) return "انتهت الجلسة.";
    return this.unusable ?? this.workspaceOpBlock;
  }

  /** نسخة من معلومات مكان الجلسة (بدون الحقول اللي نحسبها)، لجلسة /clear الجديدة اللي تشاركها */
  workspaceForClear(): WorkspaceInfo {
    // الدمج والحذف يحسبون اللي يشاركون النسخة مرة وحدة في البداية: جلسة جديدة بعدها تنحذف نسختها من تحتها
    if (this.workspaceOp === "cleaning") throw new Error("جاري حذف النسخة؛ ما يمدي تبدأ جلسة جديدة عليها (/clear).");
    if (this.workspaceOp === "merging") throw new Error("جاري دمج النسخة؛ ما يمدي تبدأ جلسة جديدة عليها (/clear) لين يخلص.");
    if (this.workspaceOp === "deleting" || this.deleteFailed) throw new Error("الجلسة تنحذف؛ ما يمدي تبدأ جلسة جديدة عليها (/clear).");
    if (this.workspace.mode === "worktree" && !this.hasActiveWorktree) throw new Error(this.unusable ?? "نسخة الجلسة ما عادت شغّالة.");
    const { missing: _m, sharedBy: _s, ...ws } = this.workspace;
    return ws;
  }

  /** النموذج المختار للرسائل الجاية (undefined = الافتراضي) */
  get currentModel(): string | undefined {
    return this.model;
  }

  /** الجلسة تعمل أو تنتظر موافقة أو جواباً: ما تنحذف حتى تتوقف */
  get busy() {
    return this.status === "running" || this.status === "awaiting-approval" || this.status === "awaiting-answer";
  }

  /** الطلبات المعلّقة الحين: أسئلة وموافقات (للنظرة العامة) */
  pendingCounts(): { approvals: number; questions: number } {
    let questions = 0;
    for (const w of this.waiters.values()) if (w.questions) questions++;
    return { approvals: this.waiters.size - questions, questions };
  }

  /** آخر سطر من ناتج المحرّك في هذي العملية (بدون تخزين؛ للنظرة العامة فقط) */
  lastLine = "";

  /** آخر خطوات الوكيل (أدوات) في هذي العملية، الأحدث أولاً (بدون تخزين؛ للنظرة العامة فقط) */
  recentSteps: { at: number; tool: string; summary: string }[] = [];

  /** ms: بداية الدور الشغّال الحالي */
  busySince = 0;

  /** طلبات الموافقة المعلّقة المعروضة (بدون الأسئلة) للنظرة العامة */
  pendingDecisions(): { id: string; at: number; tool: string; input: Record<string, unknown>; edit?: PendingEdit }[] {
    const out: { id: string; at: number; tool: string; input: Record<string, unknown>; edit?: PendingEdit }[] = [];
    for (const [id, w] of this.waiters) if (w.shown && !w.questions) out.push({ id, at: w.at ?? this.lastActivity, tool: w.tool, input: w.input, ...(w.edit ? { edit: w.edit } : {}) });
    return out;
  }

  /** الحالة وقت الدور الشغّال حسب المعلّق: سؤال يتقدّم على الموافقة لأنه يحتاج كتابة من المستخدم */
  private waitingStatus(): SessionStatus {
    const all = [...this.waiters.values()];
    if (all.some((w) => w.questions)) return "awaiting-answer";
    return all.length ? "awaiting-approval" : "running";
  }

  private meta(): SessionMeta {
    return {
      v: 1,
      id: this.id,
      engine: this.engine,
      cwd: this.cwd,
      createdAt: this.createdAt,
      lastActivity: this.lastActivity,
      usage: this.usage,
      engineSessionId: this.engineSessionId,
      ...(this.model ? { model: this.model } : {}),
      status: this.status,
      workspace: (({ missing: _m, ...ws }) => ws)(this.workspace),
      ...(this.restored ? { restored: true } : {}),
      approvalMode: this.approvalMode,
      ...(this.title ? { title: this.title } : {}),
      ...(this.task ? { task: this.task } : {}),
      ...(this.movedTo ? { movedTo: this.movedTo } : {}),
    };
  }

  /** كل كتابة على القرص تمر هنا: الفشل ما يطيّح الجلسة، يُسجَّل error مرة لكل سلسلة فشل وتنبَّه الواجهة */
  private write(op: (w: SessionWriter) => void) {
    if (!this.writer) return;
    try {
      op(this.writer);
      if (this.unsaved) {
        this.unsaved = false;
        this.log.info("رجع حفظ الجلسة على القرص يشتغل");
        this.emitLive({ type: "session", session: this.info() });
      }
    } catch (err) {
      if (this.unsaved) return;
      this.unsaved = true;
      this.log.error("تعذّر حفظ الجلسة على القرص؛ الجلسة تكمل بدون حفظ", { err });
      this.emitLive({ type: "session", session: this.info() });
    }
  }

  private saveMeta() {
    this.write((w) => w.writeMeta(this.meta()));
  }

  /** يكتب الحدث في سجل الجلسة؛ نكتب قبل البث حتى يكون أي سجل يُقرأ بعده شاملاً له */
  private persist(event: HistoryEvent) {
    this.lastActivity = Date.now();
    this.write((w) => {
      w.append(event);
      w.writeMeta(this.meta());
    });
  }

  private publish(event: HistoryEvent) {
    this.persist(event);
    this.emitLive(event);
  }

  /** بعد الإغلاق (إيقاف الخادم أو الحذف) ما نبث شي: ما نبي حدثاً متأخراً يرجّع جلسة محذوفة للواجهة */
  private emitLive(event: ServerEvent) {
    if (!this.closed) this.emit(event);
  }

  private setStatus(status: SessionStatus) {
    if (status !== this.status) {
      const wasBusy = this.busy;
      this.log.info("تغيّرت حالة الجلسة", { data: { from: this.status, to: status } });
      if (!wasBusy && (status === "running" || status === "awaiting-approval" || status === "awaiting-answer")) this.busySince = Date.now();
      this.status = status;
      this.saveMeta();
    }
    this.emitLive({ type: "session", session: this.info() });
  }

  async send(text: string, attachments: Attachment[] = []) {
    // المحرّك نفسه ما يقدر يشتغل (مثل Claude بدون مفتاح API): نرفض قبل ما تنكتب الرسالة في السجل
    const blocked = this.unusable ?? this.workspaceOpBlock ?? this.adapter.blocked?.() ?? this.adapter.rejectInput?.(text, attachments.length) ?? null;
    if (blocked) throw new Error(blocked);
    // فحوص المحرّك غير المتزامنة (Claude بطريقة المفتاح: عنوان API من الإعدادات المُدارة)
    const problem = (await this.adapter.preflight?.()) ?? null;
    if (problem) throw new Error(problem);
    // الطول وعدد المرفقات فقط؛ النص نفسه يُكتب في debug (مقطوعاً) ولا يُكتب في info
    this.log.info("رسالة من المستخدم", { data: { chars: text.length, attachments: attachments.length } });
    this.log.content("نص رسالة المستخدم", text);
    const saved = await this.saveAttachments(attachments);
    // الدمج أو الحذف ممكن بدأ وإحنا نحفظ المرفقات
    const late = this.unusable ?? this.workspaceOpBlock;
    if (late) throw new Error(late);
    // المرفقات تبقى في مجلدها؛ السجل يحفظ الاسم والمسار فقط
    const files = saved.map(({ name, path }) => ({ name, path }));
    this.publish({ type: "user-text", sessionId: this.id, text, ...(files.length ? { files } : {}) });
    this.adapter.send(text, saved);
    this.setStatus("running");
  }

  /** يغيّر النموذج للرسائل الجاية بدون إعادة تشغيل الجلسة، وينحفظ معها */
  setModel(model: unknown) {
    if (!this.adapter.setModel) throw new Error("تغيير النموذج غير مدعوم لهذا المحرّك بعد.");
    const next = normalizeModel(model);
    if (next === this.model) return;
    this.model = next;
    this.adapter.setModel(next);
    this.log.info("اختار المستخدم نموذجاً للرسائل الجاية", { data: { model: next ?? DEFAULT_MODEL } });
    this.saveMeta();
    this.emitLive({ type: "session", session: this.info() });
  }

  /** آخر قائمة أوامر عرفناها (بدون سؤال المحرّك) */
  get cachedCommands(): EngineCommand[] {
    return this.commandsCache;
  }

  /** أوامر المحرّك وسكلزه لهذي الجلسة (قد يشغّل عملية المحرّك الخاملة)؛ الجلسة المنتهية ترجع آخر قائمة */
  async loadCommands(): Promise<EngineCommand[]> {
    if (!this.adapter.commands || this.closed || this.unusable) return this.commandsCache;
    this.commandsCache = await withTimeout(this.adapter.commands(), 30_000, "المحرّك ما رد بقائمة الأوامر");
    return this.commandsCache;
  }

  /** حدود خطة الاشتراك لو المحرّك يعطيها (null = ما تنطبق) */
  async planUsage(): Promise<{ subscription: string | null; limits: PlanLimit[] } | null> {
    if (!this.adapter.planUsage || this.closed || this.unusable) return null;
    return withTimeout(this.adapter.planUsage(), 15_000, "المحرّك ما رد بحدود الخطة");
  }

  /** أدوار الجلسة المنتهية من سجلها على القرص (للاستهلاك اليوم والأسبوع) */
  turnLog(): TurnRecord[] {
    return this.store?.turnLog(this.id) ?? [];
  }

  private async saveAttachments(attachments: Attachment[]): Promise<SavedAttachment[]> {
    if (!attachments.length) return [];
    mkdirSync(this.uploadsDir, { recursive: true });
    const saved: SavedAttachment[] = [];
    for (const a of attachments) {
      const data = Buffer.from(a.dataBase64, "base64");
      if (data.length > MAX_ATTACHMENT_BYTES) throw new Error(`الملف ${a.name} أكبر من الحد المسموح`);
      // نأخذ اسم الملف فقط وننظفه، حتى ما يقدر اسم مثل ../../x يكتب خارج مجلد المرفقات
      const safe = path.basename(a.name).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_") || "file";
      const target = path.join(this.uploadsDir, `${Date.now().toString(36)}-${safe}`);
      await writeFile(target, data);
      saved.push({ name: a.name, mime: a.mime, path: target });
    }
    return saved;
  }

  /**
   * سجل الجلسة من القرص للواجهة. أي طلب موافقة ما انحل في السجل وما ينتظر الحين
   * كان معلّقاً لما توقف الخادم، فنرجعه "أُلغي بسبب إعادة التشغيل" بدل ما يبان كأنه لسا ينتظر.
   */
  history(): HistoryEvent[] {
    if (!this.store) return [];
    const events = this.store.readEvents(this.id).map(markMissingFiles);
    const open = new Set<string>();
    for (const e of events) {
      if (e.type === "edit-request") open.add(e.edit.id);
      else if (e.type === "tool-request") open.add(e.request.id);
      else if (e.type === "question-request") open.add(e.id);
      else if (e.type === "approval-resolved") open.delete(e.id);
    }
    for (const id of open) {
      if (!this.waiters.has(id)) events.push({ type: "approval-resolved", sessionId: this.id, id, approved: false, cancelled: true, restart: true });
    }
    this.log.info("حُمّل سجل الجلسة", { data: { events: events.length } });
    return events;
  }

  /**
   * يحذف الجلسة كلها: يوقف الوكيل ويقتل عملياته، ويحذف النسخة (worktree) وفرعها لو موجودة، ثم ملفات الجلسة
   * (الوصف والسجل والمرفقات). لو في النسخة ملفات ما اندمجت لازم confirmFiles = عددها بالضبط (تأكيد صريح)،
   * وإلا يرجع needConfirm بالعدد بدون ما يلمس شي. لو تعذّر حذف النسخة تبقى ملفات الجلسة (حتى ما تضيع النسخة يتيمة)
   * وتُقفل الجلسة، وإعادة الحذف تكمّل.
   */
  async delete(confirmFiles?: number): Promise<{ needConfirm: number } | { ok: true }> {
    if (this.workspaceOp) throw new Error("فيه عملية على النسخة شغّالة؛ انتظر تخلص.");
    const ws = this.workspace;
    const hasWorktree = ws.mode === "worktree" && ws.state === "active";
    let pending = 0;
    // نسخة يشاركنا فيها جلسة ثانية (بعد /clear): تبقى لها، وما فيه شي بيضيع بحذفنا
    const shared = hasWorktree && this.sharers().length > 0;
    // القفل من أول لحظة: رسالة تدخل أثناء عدّ الملفات كانت تشتغل في نسخة بتنحذف
    this.setWorkspaceOp("deleting");
    try {
      if (hasWorktree && !ws.missing && !shared) {
        pending = await unmergedCount(ws);
        if (pending > 0 && confirmFiles !== pending) {
          this.setWorkspaceOp(null);
          return { needConfirm: pending };
        }
      }
      // الوكيل وعملياته لازم تموت قبل حذف النسخة (عمليته ماسكة مجلدها)
      await this.close();
      if (hasWorktree && !shared) {
        try {
          await discardWorktree(ws);
        } catch (err) {
          // نسخة انحذفت من برا والمستودع الأصلي ما عاد يردّ: ما نمنع حذف الجلسة بسببها
          if (!ws.missing) throw err;
          this.log.warn("تعذّر تنظيف نسخة مفقودة؛ نكمل حذف الجلسة", { err });
        }
      }
    } catch (err) {
      // فشل قبل ما يتوقف الوكيل (مثل عدّ الملفات): الجلسة سليمة وتبقى تشتغل
      if (!this.closed) {
        this.setWorkspaceOp(null);
        throw err;
      }
      this.deleteFailed = true;
      this.workspaceOp = null;
      // الجلسة مقفلة (closed) فنبث حالتها بأنفسنا حتى ينفك قفل الواجهة
      this.emit({ type: "session", session: this.info() });
      this.log.warn("تعذّر حذف الجلسة", { err });
      throw err;
    }
    this.workspaceOp = null;
    this.store?.remove(this.id);
    rmSync(this.uploadsDir, { recursive: true, force: true });
    this.log.info("حُذفت الجلسة وملفاتها", { data: { worktree: hasWorktree, files: pending, ...(hasWorktree ? { branch: ws.branch } : {}) } });
    // جلسة مهمة شغّالة انحذفت: المهمة فشلت (المشغّل يتجاهلها لو ما كانت قيد التنفيذ)
    this.runEnded({ result: "stopped", reason: "انحذفت جلسة المهمة." });
    return { ok: true };
  }

  /** الموافقة على أمر shell تأخذ لقطة الملفات أولاً (حد أقصى 5 ثواني) ثم تسمح للمحرّك ينفّذه */
  async approve(id: string) {
    return this.approveRequest(id, false);
  }

  /** نفس مسار موافقة المستخدم بالضبط؛ auto = وافق عليه فلتر «محمي» (يظهر في البطاقة وسجل النشاط) */
  private async approveRequest(id: string, auto: boolean) {
    const w = this.waiters.get(id);
    // السؤال ما يُوافق عليه بدون جواب (مثلاً «موافقة على الكل»)؛ ينحل بـ answer أو reject
    if (!w || w.questions) return;
    this.waiters.delete(id);
    // أوامر القراءة (ls، Test-Path، git status…) ما تغيّر ملفات: لا لقطة ولا بطاقة «تغييرات غير معروفة»
    if (w.callId && isShell(w.tool) && !isReadOnlyCommand(String(w.input.command ?? ""))) await this.snapshotBefore(id, w);
    // نبدأ عدّ المدة من لحظة السماح للمحرّك بالتنفيذ؛ نهايتها في onToolDone
    if (w.callId && isShell(w.tool)) this.commandRuns.set(w.callId, { id, tool: w.tool, command: String(w.input.command ?? ""), started: Date.now() });
    if (w.callId && (w.tool === "edit" || (EDIT_TOOLS as readonly string[]).includes(w.tool))) this.editRuns.set(w.callId, id);
    w.resolve({ approved: true, input: w.input });
    this.logDecision(w, auto ? "auto-approved" : "approved");
    if (!auto) this.logHumanDecision(id, w, "approved");
    this.afterDecision(id, true, undefined, auto);
  }

  /**
   * فلتر «محمي» قبل انتظار المستخدم: يوافق تلقائياً فقط لو الجلسة في نسخة شغّالة والحكم آمن.
   * أي شك (خطر، خارج المشروع، تثبيت، غير معروف، أو جلسة بدون نسخة) = البطاقة تبقى للمستخدم.
   */
  private tryAutoApprove(id: string): boolean {
    const w = this.waiters.get(id);
    if (!w?.verdict || w.questions || this.approvalMode !== "protected" || !this.hasActiveWorktree || this.closed) return false;
    let verdict: ProtectedVerdict;
    try {
      verdict = w.verdict();
    } catch {
      return false;
    }
    if (!verdict.auto) {
      this.log.info("محمي: الطلب ينتظر المستخدم", { data: { tool: w.tool, hold: verdict.hold } });
      return false;
    }
    appendActivity({ type: "auto-approved", sessionId: this.id, requestId: id, tool: w.tool, ...(w.file ? { file: w.file } : {}), ...(this.task ? { taskId: this.task.id } : {}), ...this.activityRefs() });
    void this.approveRequest(id, true).catch((err) => this.log.warn("تعذّرت الموافقة التلقائية", { err }));
    return true;
  }

  get mode(): ApprovalMode {
    return this.approvalMode;
  }

  /** يغيّر وضع الموافقة؛ «محمي» يحتاج نسخة مستقلة، ويُطبَّق فوراً على الطلبات المعلّقة الآمنة */
  setApprovalMode(mode: unknown) {
    if (mode !== "manual" && mode !== "protected") throw new Error("وضع الموافقة غير معروف.");
    if (mode === "protected" && this.workspace.mode !== "worktree") throw new Error("وضع «محمي» لجلسات النسخة المستقلة (worktree) فقط.");
    if (mode === this.approvalMode) return;
    this.approvalMode = mode;
    this.log.info("تغيّر وضع الموافقة", { data: { mode } });
    this.saveMeta();
    this.emitLive({ type: "session", session: this.info() });
    if (mode === "protected") for (const id of [...this.waiters.keys()]) this.tryAutoApprove(id);
  }

  /** يعيد تسمية الجلسة: ينظّف الأسطر والمسافات، 1–SESSION_TITLE_MAX حرفاً، ويحفظ ويبث ويسجّل في النشاط */
  rename(raw: unknown, current: string) {
    const title = typeof raw === "string" ? raw.replace(/[\r\n\0]+/g, " ").trim() : "";
    if (!title || [...title].length > SESSION_TITLE_MAX) throw new Error(`العنوان من 1 إلى ${SESSION_TITLE_MAX} حرفاً.`);
    if (title === (this.title ?? current)) return;
    const from = this.title ?? current;
    this.title = title;
    this.saveMeta();
    appendActivity({ type: "session-renamed", sessionId: this.id, from, to: title });
    this.emitLive({ type: "session", session: this.info() });
  }

  /** يعلّم إن الدردشة كمّلت في جلسة بمشروع؛ يتحفظ ويُبث، والدردشة نفسها ما تتغيّر */
  markMoved(target: Session) {
    this.movedTo = { sessionId: target.id, project: path.basename(target.projectDir) };
    this.log.info("انتقلت الدردشة إلى جلسة في مشروع", { data: { to: target.id } });
    this.saveMeta();
    this.emitLive({ type: "session", session: this.info() });
  }

  /** يشترك في نهاية تشغيل الجلسة (للمهام) */
  onRunEnd(fn: (end: RunEnd) => void) {
    this.runEndListeners.push(fn);
  }

  /** يشترك في «الجلسة وقفت تنتظر قرار المستخدم» (موافقة ما مرّت تلقائياً: «محمي» حجزها أو الوضع يدوي) */
  onNeedsApproval(fn: () => void) {
    this.needsUserListeners.push(fn);
  }

  private runEnded(end: RunEnd) {
    if (end.result !== "ok" && this.lastFailedCommand && !end.failedCommand) end = { ...end, failedCommand: this.lastFailedCommand };
    this.lastFailedCommand = undefined;
    for (const fn of this.runEndListeners) {
      try {
        fn(end);
      } catch (err) {
        this.log.warn("فشل مستمع نهاية التشغيل", { err });
      }
    }
  }

  reject(id: string, reason?: string) {
    const w = this.waiters.get(id);
    if (!w) return;
    this.waiters.delete(id);
    w.resolve({
      approved: false,
      reason: reason?.trim() || "رفض المستخدم هذا الإجراء. اسأله كيف يفضّل المتابعة.",
    });
    this.logDecision(w, "rejected");
    if (!w.questions) this.logHumanDecision(id, w, "rejected");
    this.afterDecision(id, false);
  }

  /**
   * جواب المستخدم على AskUserQuestion: يرجع للمحرّك كمدخلات الأداة نفسها مع answers
   * (صيغة SDK: updatedInput.answers = نص السؤال ← الجواب). جواب ناقص يرمي ويبقى السؤال معلّقاً.
   */
  answer(id: string, answers: unknown) {
    const w = this.waiters.get(id);
    if (!w?.questions) return;
    const clean = checkAnswers(w.questions, answers);
    this.waiters.delete(id);
    w.resolve({ approved: true, input: { ...w.input, answers: clean } });
    // الجواب نفسه ما يُكتب في السجل (ممكن يكون نصاً حراً من المستخدم)
    this.logDecision(w, "answered");
    this.afterDecision(id, true, clean);
  }

  /** مفتاح المشروع والمحرّك لأحداث النشاط (لتصفية صفحة النشاط) */
  private activityRefs(): { project?: string; engine: string } {
    let project: string | undefined;
    try {
      project = this.workspace.originalDir ? projectKey(this.workspace.originalDir) : undefined;
    } catch {
      project = undefined;
    }
    return { ...(project ? { project } : {}), engine: this.engine };
  }

  /** قرار المستخدم على البطاقة في سجل النشاط: الأداة والملف وتصنيف «محمي» (بدون الأمر أو المحتوى) */
  private logHumanDecision(id: string, w: Waiter, decision: "approved" | "rejected") {
    let hold: string | undefined;
    try {
      const v = w.verdict?.();
      hold = v && !v.auto ? v.hold : undefined;
    } catch {
      hold = undefined;
    }
    appendActivity({ type: "approval-decided", sessionId: this.id, requestId: id, tool: w.tool, decision, ...(w.file ? { file: w.file } : {}), ...(hold ? { hold } : {}), ...(this.task ? { taskId: this.task.id } : {}), ...this.activityRefs() });
  }

  private logDecision(w: Waiter, decision: "approved" | "auto-approved" | "rejected" | "cancelled" | "answered") {
    this.log.info("قرار الموافقة", { data: { tool: w.tool, file: w.file, decision } });
  }

  /** تنهي كل الموافقات المعلّقة كـ "أُلغي" بدون لمس حالة الجلسة (يقررها من استدعى) */
  private cancelAll(reason: string) {
    for (const [id, w] of [...this.waiters]) {
      this.waiters.delete(id);
      w.resolve({ approved: false, reason });
      this.logDecision(w, "cancelled");
      this.publish({ type: "approval-resolved", sessionId: this.id, id, approved: false, cancelled: true });
    }
  }

  async interrupt() {
    if (this.busy) this.stopRequested = true;
    for (const id of [...this.waiters.keys()]) this.reject(id, "أوقف المستخدم التنفيذ.");
    await this.adapter.interrupt();
  }

  /**
   * يقفل الجلسة (إيقاف الخادم أو الحذف). بعدها ما نكتب على القرص ولا نبث: الحالة والموافقات المعلّقة
   * تبقى في الملف كما هي، فعند التحميل التالي تنعرض "انقطع" و"أُلغي بسبب إعادة التشغيل".
   */
  close(opts?: CloseOptions): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.writer = null;
      this.log.info("انتهت الجلسة");
    }
    this.installProc?.stop();
    const closing = this.adapter.close(opts);
    this.cancelAll("انتهت الجلسة.");
    // الوعد ينتهي لما تخرج عملية المحرّك أو تنقتل (والطرفيات)؛ فشله ما يفشل الإغلاق
    const engine = Promise.resolve(closing).catch((err) => this.log.warn("تعذّر إغلاق المحرّك بشكل نظيف", { err }));
    return Promise.all([engine, this.releaseWorkspace()]).then(() => {});
  }

  private afterDecision(id: string, approved: boolean, answers?: Record<string, string>, auto = false) {
    this.publish({ type: "approval-resolved", sessionId: this.id, id, approved, ...(answers ? { answers } : {}), ...(auto ? { auto: true as const } : {}) });
    this.setStatus(this.waitingStatus());
  }

  // ---------------------------------------------------------------- لقطات أوامر shell

  /** مكان المستودع (يُحسب مرة لكل جلسة) */
  private repoLocation() {
    return (this.repo ??= locateRepo(this.cwd).catch(() => null));
  }

  /** لقطة قبل الأمر؛ أي مشكلة تُسجَّل وتتحول لسبب يظهر في البطاقة، وما توقف الأمر */
  private async snapshotBefore(id: string, w: Waiter) {
    const callId = w.callId!;
    // نفس الاستدعاء ممكن يطلب أكثر من موافقة (مثل أوامر فرعية في Codex): اللقطة الأولى هي الأساس
    if (this.shellRuns.has(callId)) return;
    const command = String(w.input.command ?? "");
    if (!this.workspace.git) return void this.shellRuns.set(callId, { id, command, skip: { note: "not-git" } });
    const started = Date.now();
    try {
      const before = await takeSnapshot(this.cwd);
      this.shellRuns.set(callId, { id, command, before });
      this.log.debug("لقطة قبل أمر shell", { data: { ms: Date.now() - started } });
    } catch (err) {
      const slow = err instanceof SnapshotTimeout;
      this.log.warn(slow ? "اللقطة تجاوزت 5 ثواني؛ تجاوزت مقارنة الملفات لهذا الأمر" : "تعذّرت اللقطة قبل أمر shell؛ تجاوزت المقارنة", { err: slow ? undefined : err, data: { ms: Date.now() - started } });
      this.shellRuns.set(callId, { id, command, skip: slow ? { note: "slow" } : { note: "failed", message: (err as Error).message } });
    }
  }

  /** نتيجة أمر shell: رمز الخروج والمدة وآخر 8 كيلوبايت من المخرجات، ضمن سقف المخرجات للجلسة */
  private recordCommand(callId: string, result?: ToolResult) {
    const run = this.commandRuns.get(callId);
    if (!run) return;
    this.commandRuns.delete(callId);
    const tail = tailBytes(result?.output ?? "", COMMAND_OUTPUT_TAIL_BYTES);
    const room = COMMAND_OUTPUT_SESSION_CAP_BYTES - this.commandOutputBytes;
    const kept = room >= Buffer.byteLength(tail.text) ? tail.text : "";
    this.commandOutputBytes += Buffer.byteLength(kept);
    const exitCode = result?.exitCode ?? null;
    if ((exitCode !== null && exitCode !== 0) || result?.failed) this.lastFailedCommand = { command: clip(run.command, 500), exitCode, ...(tail.text ? { output: tailBytes(tail.text, 1024).text } : {}) };
    this.publish({
      type: "command-result",
      sessionId: this.id,
      id: run.id,
      tool: run.tool,
      command: clip(run.command, 2000),
      exitCode,
      ...(result?.failed ? { failed: true as const } : {}),
      durationMs: result?.durationMs ?? Date.now() - run.started,
      output: kept,
      ...(tail.truncated || kept !== tail.text ? { truncated: true as const } : {}),
    });
  }

  /** الأمر انتهى: لقطة ثانية ومقارنة، وبطاقة لو فيه ملفات تغيّرت */
  private async snapshotAfter(callId: string) {
    const run = this.shellRuns.get(callId);
    if (!run) return;
    this.shellRuns.delete(callId);
    const base = { type: "shell-changes" as const, sessionId: this.id, id: run.id, command: clip(run.command, 2000) };
    if (run.skip) return this.publish({ ...base, note: run.skip.note, files: [], ...(run.skip.message ? { message: run.skip.message } : {}) });
    const started = Date.now();
    try {
      const after = await takeSnapshot(this.cwd);
      const loc = await this.repoLocation();
      if (!loc) throw new Error("المجلد ما عاد مستودع git");
      const changes = await diffTrees(loc, run.before!, after);
      this.log.info("مقارنة الملفات بعد أمر shell", { data: { files: changes.length, ms: Date.now() - started } });
      if (!changes.length) return;
      const files = await describeChanges(loc, changes);
      this.shellTrees.set(run.id, { before: run.before!, after });
      this.publish({ ...base, note: "changed", files, trees: { before: run.before!, after } });
    } catch (err) {
      const slow = err instanceof SnapshotTimeout;
      this.log.warn(slow ? "اللقطة بعد الأمر تجاوزت 5 ثواني؛ تجاوزت المقارنة" : "تعذّرت مقارنة الملفات بعد أمر shell", { err: slow ? undefined : err });
      this.publish({ ...base, note: slow ? "slow" : "failed", files: [], ...(slow ? {} : { message: (err as Error).message }) });
    }
  }

  /** لقطات بطاقة الأمر (من الذاكرة أو من السجل بعد إعادة التشغيل)؛ يرمي لو التراجع غير ممكن */
  private undoTrees(id: string): { before: string; after: string } {
    const blocked = this.unusable;
    if (blocked) throw new Error(blocked);
    let trees = this.shellTrees.get(id);
    let done = this.undone.has(id);
    if (!trees || !done) {
      // بعد إعادة التشغيل: من السجل المحفوظ
      for (const e of this.store?.readEvents(this.id) ?? []) {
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
      const now = await takeSnapshot(this.cwd, 30_000);
      drift = new Set((await diffTrees(loc, trees.after, now)).map((c) => c.repoPath));
    } catch (err) {
      // ما نتراجع بدون ما نتأكد إن ملفاتك ما تتمسح
      throw new Error(`تعذّر التحقق من حالة الملفات قبل التراجع: ${(err as Error).message}`);
    }
    return { trees, loc, preview: { files: card.map((c) => c.path), changed: card.filter((c) => drift.has(c.repoPath)).map((c) => c.path) } };
  }

  /** يجهّز تأكيد «تراجع» للواجهة بدون ما يغيّر شي */
  async undoPreview(id: string): Promise<UndoPreview> {
    return (await this.undoState(id)).preview;
  }

  /**
   * «تراجع»: يرجّع ملفات البطاقة لحالة ما قبل الأمر، داخل مجلد الجلسة فقط (النسخة، أو المجلد الأصلي في العمل المباشر).
   * acknowledged = الملفات اللي تغيّرت بعد الأمر وشافها المستخدم في التأكيد؛ لو فيه ملف تغيّر وما هو فيها
   * ما نتراجع ونرجع التأكيد الجديد (null = تم التراجع، أو فشل ونُشر السبب).
   */
  async undoShell(id: string, acknowledged: string[] = []): Promise<UndoPreview | null> {
    const { trees, loc, preview } = await this.undoState(id);
    if (preview.changed.some((p) => !acknowledged.includes(p))) return preview;
    try {
      const n = await restoreChanges(loc, trees.before, trees.after);
      this.undone.add(id);
      this.log.info("تراجع عن تغييرات أمر shell", { data: { files: n, changedAfter: preview.changed.length } });
      this.publish({ type: "shell-undone", sessionId: this.id, id, ok: true, message: `رجّعت ${n} ${n === 1 ? "ملف" : "ملفات"} لحالة ما قبل الأمر.` });
    } catch (err) {
      this.log.warn("تعذّر التراجع عن تغييرات أمر shell", { err });
      this.publish({ type: "shell-undone", sessionId: this.id, id, ok: false, message: `تعذّر التراجع: ${(err as Error).message}` });
    }
    return null;
  }

  // ---------------------------------------------------------------- تثبيت الحزم

  /** يثبّت الحزم داخل النسخة بالأمر اللي عرضناه للمستخدم؛ يرجع عند انتهاء التثبيت، والنتيجة تنحفظ في السجل */
  async installPackages(): Promise<void> {
    if (this.installProc) throw new Error("تثبيت الحزم شغّال الحين.");
    this.guardWorkspaceOp();
    const plan = this.workspace.worktreePath ? detectInstall(this.workspace.worktreePath, this.cwd) : null;
    if (!plan) throw new Error("ما لقيت ملف lock في النسخة (pnpm-lock.yaml أو package-lock.json أو yarn.lock أو bun.lockb).");
    this.log.info("بدأ تثبيت الحزم بطلب المستخدم", { data: { command: plan.command, dir: plan.dir } });
    const started = Date.now();
    const proc = runProcess(plan.manager, plan.args, plan.absDir);
    this.installProc = proc;
    this.emitLive({ type: "session", session: this.info() });
    const r = await proc.done;
    this.installProc = null;
    const ok = r.kind === "done" && r.code === 0;
    const message =
      ok ? "اكتمل التثبيت بنجاح."
      : r.kind === "timeout" ? "تجاوز التثبيت المهلة (10 دقائق) فأوقفته."
      : r.kind === "stopped" ? "أُوقف التثبيت."
      : r.kind === "done" ? `فشل التثبيت (الكود ${r.code}).`
      : (r.message ?? "تعذّر تشغيل التثبيت.");
    this.log[ok ? "info" : "warn"]("انتهى تثبيت الحزم", { data: { command: plan.command, result: r.kind, code: r.code, ms: Date.now() - started } });
    this.publish({ type: "install-result", sessionId: this.id, command: plan.command, ok, ...(r.code !== undefined ? { code: r.code } : {}), output: r.output, message });
    this.emitLive({ type: "session", session: this.info() });
  }

  /** يوقف التثبيت الشغّال (العملية وأبناءها) */
  stopInstall() {
    this.installProc?.stop();
  }

  // ---------------------------------------------------------------- نسخة الجلسة

  /** لوحة التغييرات: كل ما تغيّر في النسخة مقارنة بنقطة البداية */
  async changes(): Promise<ChangedFile[]> {
    if (this.workspace.mode !== "worktree") throw new Error("لوحة التغييرات متوفرة لجلسات النسخة المستقلة (worktree) فقط.");
    const blocked = this.unusable;
    if (blocked) throw new Error(blocked);
    return (await workspaceChanges(this.workspace, this.cwd)).files;
  }

  private guardWorkspaceOp() {
    if (this.busy) throw new Error("الجلسة تعمل الحين. أوقفها أولاً.");
    if (this.workspaceOp) throw new Error("فيه عملية على النسخة شغّالة؛ انتظر تخلص.");
    if (this.installProc) throw new Error("تثبيت الحزم شغّال الحين؛ انتظره أو أوقفه.");
    if (!this.hasActiveWorktree) throw new Error(this.unusable ?? "الجلسة ما لها نسخة مستقلة.");
  }

  /** يعلّم بداية عملية على النسخة أو نهايتها ويبثها، فتقفل الواجهة الإرسال والموافقات طول العملية */
  private setWorkspaceOp(op: WorkspaceOp | null) {
    this.workspaceOp = op;
    this.emitLive({ type: "session", session: this.info() });
  }

  /** سبب منع عملية على النسخة الحين (null = مسموح)؛ للمراجعة قبل withWorkspaceOp */
  get workspaceOpRefusal(): string | null {
    try {
      this.guardWorkspaceOp();
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  }

  /** عملية على النسخة من المراجعة (الدمج، PR): الإرسال والموافقات مقفولة طولها */
  async withWorkspaceOp<T>(op: WorkspaceOp, fn: () => Promise<T>): Promise<T> {
    this.guardWorkspaceOp();
    this.setWorkspaceOp(op);
    try {
      // الطرفيات تنقفل قبل الـ commit: أمر شغّال فيها ممكن يعدّل ملفات النسخة وسط الدمج (فتح طرفية جديدة ممنوع وworkspaceOp = merging)
      if (op === "merging" || op === "cleaning") await this.releaseWorkspace();
      return await fn();
    } finally {
      this.setWorkspaceOp(null);
    }
  }

  /**
   * «حذف النسخة والفرع» بعد دمج أو PR: يوقف المحرّك وعملياته، يتأكد (check) إن ما يضيع شغل، يحذف النسخة وفرعها،
   * وتبقى الجلسة في القائمة للقراءة فقط (state). ما يمدي والنسخة مشتركة مع جلسة ثانية (بعد /clear).
   */
  async cleanupWorkspace(state: "merged" | "cleaned", message: string, check: () => Promise<string | null>): Promise<void> {
    const others = this.sharers().length;
    if (others) throw new Error(`هذي النسخة يشتغل عليها ${others === 1 ? "جلسة ثانية" : `${others} جلسات ثانية`} (بعد /clear). احذف الجلسات الثانية أولاً.`);
    await this.withWorkspaceOp("cleaning", async () => {
      const problem = await check();
      if (problem) throw new Error(problem);
      // الوكيل وعملياته لازم تموت قبل حذف النسخة (عمليته ماسكة مجلدها)
      await this.adapter.close();
      await discardWorktree(this.workspace);
      this.endWorkspace(state, message);
    });
  }

  /** النسخة انتهت (اندمجت أو انحذفت): المحرّك يتوقف، والجلسة تبقى في القائمة للقراءة فقط */
  private endWorkspace(state: "merged" | "cleaned", message: string) {
    this.adapter.close();
    this.workspace.state = state;
    this.publish({ type: "notice", sessionId: this.id, text: message });
    this.saveMeta();
    this.emitLive({ type: "session", session: this.info() });
  }

  /** ما يراه المحوّل منّا: كل ما يطلقه يتحول هنا إلى ServerEvent */
  private host: EngineHost = {
    onText: (text) => {
      this.engineLog.content("نص ردّ المحرّك", text);
      const line = text.split("\n").map((l) => l.trim()).filter(Boolean).pop();
      if (line) this.lastLine = line.slice(0, 200);
      this.publish({ type: "assistant-text", sessionId: this.id, text });
    },

    // الملخّص قد يحوي أمراً أو مساراً حساساً، فنسجّل اسم الأداة فقط
    onToolUse: (tool, summary) => {
      this.log.debug("استخدام أداة", { data: { tool } });
      this.recentSteps.unshift({ at: Date.now(), tool, summary });
      this.recentSteps.length = Math.min(this.recentSteps.length, 6);
      this.publish({ type: "tool-use", sessionId: this.id, tool, summary });
    },

    /** كل أداة تحتاج إذن تمر من هنا؛ نوقفها حتى يضغط المستخدم موافقة أو رفض */
    requestApproval: async (req) => {
      if (req.signal.aborted || this.closed) return { approved: false, reason: "أُلغي الطلب." };
      const id = randomUUID();
      const input = req.kind === "tool" ? req.input : {};
      const tool = req.kind === "tool" ? req.tool : "edit";
      // الطلب متعدد الملفات يُسجَّل بأول ملف وعددها
      const file = req.kind === "edit" ? req.files[0]?.filePath : targetFile(input);
      const files = req.kind === "edit" ? req.files.length : undefined;
      const callId = req.callId;
      // سؤال للمستخدم: بطاقة سؤال بدل موافقة (لو شكل المدخلات غريب ينعرض كطلب موافقة عادي)
      const questions = req.kind === "tool" && req.tool === ASK_TOOL ? (parseQuestions(input) ?? undefined) : undefined;
      // الواجهة ما تعرف الطلب إلا بعد إرسال البطاقة؛ قبل كذا الإلغاء صامت
      let announced = false;
      /** ملفات التعديل كما انعرضت في البطاقة (فلتر «محمي» يحكم عليها هي، مو على مدخلات المحرّك) */
      let verdictFiles: EditFile[] | undefined;
      const verdict = () => (verdictFiles ? protectedVerdict({ kind: "edit", files: verdictFiles }, this.cwd) : req.kind === "tool" ? protectedVerdict({ kind: "tool", tool, input }, this.cwd) : ({ auto: false, hold: "unknown" } as const));
      const decision = new Promise<ApprovalDecision>((resolve) => {
        this.waiters.set(id, { resolve, input, tool, file, callId, questions, verdict, at: Date.now() });
        this.log.info("طلب موافقة", { data: { tool, file, files } });
        // المحرّك ألغى الطلب بنفسه: نقفل البطاقة في الواجهة كـ "أُلغي" بدل ما تبقى معلّقة
        req.signal.addEventListener("abort", () => {
          if (!this.waiters.delete(id)) return;
          resolve({ approved: false, reason: "أُلغي الطلب." });
          this.logDecision({ resolve, input, tool, file }, "cancelled");
          if (!announced) return;
          this.publish({ type: "approval-resolved", sessionId: this.id, id, approved: false, cancelled: true });
          this.setStatus(this.waitingStatus());
        });
      });

      const isEdit = req.kind === "edit" || (EDIT_TOOLS as readonly string[]).includes(req.tool);
      if (isEdit) {
        try {
          const edit =
            req.kind === "edit"
              ? await buildEditFromProposals(this.cwd, id, req.files)
              : await buildEdit(this.cwd, id, req.tool as (typeof EDIT_TOOLS)[number], req.input);
          // انلغى الطلب أثناء تجهيز الـ diff: ما نعرض بطاقة ما لها قرار
          if (!this.waiters.has(id)) return decision;
          announced = true;
          verdictFiles = [edit, ...(edit.more ?? [])];
          const w = this.waiters.get(id)!;
          w.edit = edit;
          w.shown = true;
          this.publish({ type: "edit-request", sessionId: this.id, edit });
        } catch (err) {
          this.waiters.delete(id);
          this.log.warn("تعذّر تجهيز التعديل للموافقة", { err, data: { tool, file } });
          return { approved: false, reason: `تعذّر تجهيز التعديل: ${(err as Error).message}` };
        }
      } else if (questions) {
        announced = true;
        this.publish({ type: "question-request", sessionId: this.id, id, questions });
      } else if (req.kind === "tool") {
        announced = true;
        this.waiters.get(id)!.shown = true;
        this.publish({ type: "tool-request", sessionId: this.id, request: { id, tool: req.tool, input } });
      }
      this.setStatus(this.waitingStatus());
      // البطاقة انعرضت وانحفظت أولاً؛ بعدها فلتر «محمي» (لو آمن يمر بنفس مسار موافقة المستخدم)
      if (announced && !questions && !this.tryAutoApprove(id)) {
        for (const fn of this.needsUserListeners) {
          try {
            fn();
          } catch (err) {
            this.log.warn("فشل مستمع انتظار الموافقة", { err });
          }
        }
      }
      return decision;
    },

    onToolDone: (callId, result) => {
      if (this.closed) return;
      this.recordCommand(callId, result);
      const edit = this.editRuns.get(callId);
      if (edit && this.editRuns.delete(callId)) this.emitLive({ type: "edit-done", sessionId: this.id, id: edit });
      if (this.shellRuns.has(callId)) void this.snapshotAfter(callId);
    },

    onTurnDone: ({ usage, isError, errorMessage, models }) => {
      if (this.closed) return;
      const prevCost = this.usage.costUsd ?? 0;
      // القيم تراكمية من المحوّل؛ أي حقل ما بلّغ عنه يبقى على آخر قيمة معروفة، ونضيفها فوق المحفوظ من قبل
      if (usage) this.engineUsage = { ...this.engineUsage, ...definedOnly(usage) };
      this.usage = addUsage(this.usageBase, this.engineUsage);
      const { costUsd } = this.usage;
      this.publish({
        type: "turn-done",
        sessionId: this.id,
        usage: this.usage,
        // بدون تكلفة من المحرّك نترك الحقل غير معرّف، لا نخترع 0
        turnCostUsd: costUsd === undefined ? undefined : Math.max(0, costUsd - prevCost),
        ...(models?.length ? { models } : {}),
      });
      this.log.info("انتهى الدور", { data: { isError, inputTokens: this.usage.inputTokens, outputTokens: this.usage.outputTokens, costUsd: this.usage.costUsd, saved: !!this.writer && !this.unsaved } });
      if (isError) this.publish({ type: "error", sessionId: this.id, message: errorMessage ?? "انتهى الدور بخطأ." });
      this.setStatus("idle");
      const stopped = this.stopRequested;
      this.stopRequested = false;
      this.runEnded(stopped ? { result: "stopped", reason: "أوقف المستخدم التنفيذ." } : isError ? { result: "failed", reason: errorMessage ?? "انتهى الدور بخطأ." } : { result: "ok" });
    },

    onError: (message) => {
      if (this.closed) return;
      this.log.error("خطأ من المحوّل", { data: { message } });
      this.publish({ type: "error", sessionId: this.id, message });
      this.setStatus("error");
      this.runEnded({ result: "failed", reason: message });
    },

    onEnded: () => {
      if (this.closed) return;
      // نلغي المعلّق بدون تغيير الحالة: إذا طاح المحرّك بخطأ تبقى error، وإلا نرجع idle
      this.log.info("انتهى تشغيل المحرّك");
      const wasBusy = this.busy;
      this.cancelAll("انتهت الجلسة.");
      if (this.status !== "error") this.setStatus("idle");
      // المحرّك خرج وسط دور: التشغيل ما اكتمل
      if (wasBusy) this.runEnded({ result: this.stopRequested ? "stopped" : "failed", reason: "انتهى تشغيل المحرّك قبل ما يكمل الدور." });
      this.stopRequested = false;
    },

    onEngineSessionId: (id) => {
      if (this.closed || id === this.engineSessionId) return;
      this.engineSessionId = id;
      // المعرّف UUID من المحرّك وليس سراً؛ يفيد لمتابعة الاستئناف في السجل
      this.log.info("حُفظ معرّف جلسة المحرّك للاستئناف", { data: { engineSessionId: id } });
      this.saveMeta();
    },

    onModels: (models) => {
      if (!this.closed) this.emit({ type: "models", engine: this.engine, models });
    },

    onCommands: (commands) => {
      this.commandsCache = commands;
      this.emitLive({ type: "commands", sessionId: this.id, commands });
    },

    onResumeFailed: (reason) => {
      if (this.closed) return;
      this.log.warn("تعذّر استئناف جلسة المحرّك؛ بدأت جلسة جديدة في نفس المجلد", { data: { reason: clip(reason, 200) } });
      this.engineSessionId = undefined;
      this.saveMeta();
      this.publish({ type: "notice", sessionId: this.id, text: RESUME_FAILED_NOTICE });
    },
  };
}

/** مجلد مرفقات الجلسة داخل مجلد البيانات */
export const uploadsDirFor = (sessionId: string) => path.join(userDataDir(), "uploads", sessionId);

/**
 * المرفق اللي ما عاد موجوداً على القرص (مثلاً مرفقات قديمة كانت في %TEMP% ونظّفها النظام)
 * نعلّمه missing حتى تعرض الواجهة "المرفق غير متوفر" بدل ما توحي إنه موجود.
 */
function markMissingFiles(e: HistoryEvent): HistoryEvent {
  if (e.type !== "user-text" || !e.files?.length) return e;
  return { ...e, files: e.files.map((f) => (existsSync(f.path) ? f : { ...f, missing: true })) };
}

/** يجمع الاستخدام المحفوظ مع ما بلّغ عنه المحوّل في هذا التشغيل؛ التكلفة تبقى غير معرّفة إذا ما عندنا ولا قيمة */
function addUsage(base: UsageTotals, e: EngineUsage): UsageTotals {
  return {
    inputTokens: base.inputTokens + (e.inputTokens ?? 0),
    outputTokens: base.outputTokens + (e.outputTokens ?? 0),
    cacheReadTokens: base.cacheReadTokens + (e.cacheReadTokens ?? 0),
    cacheCreationTokens: base.cacheCreationTokens + (e.cacheCreationTokens ?? 0),
    costUsd: base.costUsd === undefined && e.costUsd === undefined ? undefined : (base.costUsd ?? 0) + (e.costUsd ?? 0),
  };
}

/** نتجاهل الحقول غير المعرّفة حتى ما تمسح القيم السابقة عند الدمج */
function definedOnly<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}
