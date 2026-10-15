import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  EDIT_TOOLS,
  MAX_ATTACHMENT_BYTES,
  emptyUsage,
  type Attachment,
  type Engine,
  type HistoryEvent,
  type ServerEvent,
  type SessionInfo,
  type SessionStatus,
  type UsageTotals,
} from "@kecode/shared";
import { userDataDir } from "./datadir.js";
import { buildEdit, buildEditFromProposals } from "./edit.js";
import { createAdapter } from "./engines/index.js";
import { clip, engineSource, scope, type ScopedLogger } from "./log.js";
import type { SessionMeta, SessionStore, SessionWriter } from "./store.js";
import type { ApprovalDecision, EngineAdapter, EngineHost, EngineUsage, SavedAttachment } from "./engines/types.js";

type Emit = (event: ServerEvent) => void;

interface Waiter {
  resolve: (decision: ApprovalDecision) => void;
  input: Record<string, unknown>;
  /** للسجل فقط: اسم الأداة والملف، بدون أي مدخلات أخرى (قد تحوي أوامر أو محتوى) */
  tool: string;
  file?: string;
}

/** الملف المستهدف إن وُجد في مدخلات الأداة (نصّ فقط) */
function targetFile(input: Record<string, unknown>): string | undefined {
  const f = input.file_path ?? input.notebook_path ?? input.path;
  return typeof f === "string" ? f : undefined;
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
    this.id = saved?.id ?? randomUUID();
    this.uploadsDir = uploadsDirFor(this.id);
    this.adapter = adapter;
    this.log = scope("session", { sessionId: this.id, engine });
    this.engineLog = scope(engineSource(engine), { sessionId: this.id, engine });
    this.store = options.store ?? null;
    this.writer = this.store?.writer(this.id) ?? null;
    const now = Date.now();
    this.createdAt = saved?.createdAt ?? now;
    this.lastActivity = saved?.lastActivity ?? now;
    this.engineSessionId = saved?.engineSessionId;
    // محرّك يبلّغ عن التكلفة يبدأ من 0، وغيره يبقى غير متوفر
    const zero = adapter.reportsCost ? { ...emptyUsage(), costUsd: 0 } : emptyUsage();
    this.usageBase = saved ? { ...zero, ...saved.usage } : zero;
    this.usage = { ...this.usageBase };

    if (saved) {
      this.log.info("استُعيدت جلسة محفوظة", { data: { cwd, resumable: !!saved.engineSessionId } });
      // الخادم توقف والدور شغّال: نكتب إنه انقطع، والجلسة ترجع idle وما يشتغل المحرّك إلا برسالة جديدة
      if (saved.status === "running" || saved.status === "awaiting-approval") {
        this.log.info("كان فيها دور شغّال وقت توقف الخادم؛ انعرض إنه انقطع");
        this.persist({ type: "notice", sessionId: this.id, text: INTERRUPTED_NOTICE });
      }
    } else this.log.info("بدأت الجلسة", { data: { cwd } });
    this.saveMeta();
    if (!saved && this.store && !this.unsaved) this.log.info("حُفظت الجلسة على القرص", { data: { dir: this.store.dir } });

    this.adapter.start({ cwd, uploadsDir: this.uploadsDir, log: this.engineLog, resumeId: this.engineSessionId }, this.host);
  }

  info(): SessionInfo {
    return {
      id: this.id,
      cwd: this.cwd,
      engine: this.engine,
      status: this.status,
      usage: this.usage,
      createdAt: this.createdAt,
      lastActivity: this.lastActivity,
      ...(this.unsaved ? { unsaved: true } : {}),
    };
  }

  /** الجلسة تعمل أو تنتظر موافقة: ما تنحذف حتى تتوقف */
  get busy() {
    return this.status === "running" || this.status === "awaiting-approval";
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
      status: this.status,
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
      this.log.info("تغيّرت حالة الجلسة", { data: { from: this.status, to: status } });
      this.status = status;
      this.saveMeta();
    }
    this.emitLive({ type: "session", session: this.info() });
  }

  async send(text: string, attachments: Attachment[] = []) {
    // الطول وعدد المرفقات فقط؛ النص نفسه يُكتب في debug (مقطوعاً) ولا يُكتب في info
    this.log.info("رسالة من المستخدم", { data: { chars: text.length, attachments: attachments.length } });
    this.log.content("نص رسالة المستخدم", text);
    const saved = await this.saveAttachments(attachments);
    // المرفقات تبقى في مجلدها؛ السجل يحفظ الاسم والمسار فقط
    const files = saved.map(({ name, path }) => ({ name, path }));
    this.publish({ type: "user-text", sessionId: this.id, text, ...(files.length ? { files } : {}) });
    this.adapter.send(text, saved);
    this.setStatus("running");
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
      else if (e.type === "approval-resolved") open.delete(e.id);
    }
    for (const id of open) {
      if (!this.waiters.has(id)) events.push({ type: "approval-resolved", sessionId: this.id, id, approved: false, cancelled: true, restart: true });
    }
    this.log.info("حُمّل سجل الجلسة", { data: { events: events.length } });
    return events;
  }

  /** يحذف الجلسة وملفاتها من القرص (ومرفقاتها)؛ يُرفض والجلسة تعمل */
  delete() {
    if (this.busy) throw new Error("الجلسة تعمل الحين. أوقفها أولاً ثم احذفها.");
    this.close();
    this.store?.remove(this.id);
    rmSync(this.uploadsDir, { recursive: true, force: true });
    this.log.info("حُذفت الجلسة وملفاتها");
  }

  approve(id: string) {
    const w = this.waiters.get(id);
    if (!w) return;
    this.waiters.delete(id);
    w.resolve({ approved: true, input: w.input });
    this.logDecision(w, "approved");
    this.afterDecision(id, true);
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
    this.afterDecision(id, false);
  }

  private logDecision(w: Waiter, decision: "approved" | "rejected" | "cancelled") {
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
    for (const id of [...this.waiters.keys()]) this.reject(id, "أوقف المستخدم التنفيذ.");
    await this.adapter.interrupt();
  }

  /**
   * يقفل الجلسة (إيقاف الخادم أو الحذف). بعدها ما نكتب على القرص ولا نبث: الحالة والموافقات المعلّقة
   * تبقى في الملف كما هي، فعند التحميل التالي تنعرض "انقطع" و"أُلغي بسبب إعادة التشغيل".
   */
  close() {
    if (!this.closed) {
      this.closed = true;
      this.writer = null;
      this.log.info("انتهت الجلسة");
    }
    this.adapter.close();
    this.cancelAll("انتهت الجلسة.");
  }

  private afterDecision(id: string, approved: boolean) {
    this.publish({ type: "approval-resolved", sessionId: this.id, id, approved });
    this.setStatus(this.waiters.size ? "awaiting-approval" : "running");
  }

  /** ما يراه المحوّل منّا: كل ما يطلقه يتحول هنا إلى ServerEvent */
  private host: EngineHost = {
    onText: (text) => {
      this.engineLog.content("نص ردّ المحرّك", text);
      this.publish({ type: "assistant-text", sessionId: this.id, text });
    },

    // الملخّص قد يحوي أمراً أو مساراً حساساً، فنسجّل اسم الأداة فقط
    onToolUse: (tool, summary) => {
      this.log.debug("استخدام أداة", { data: { tool } });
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
      // الواجهة ما تعرف الطلب إلا بعد إرسال البطاقة؛ قبل كذا الإلغاء صامت
      let announced = false;
      const decision = new Promise<ApprovalDecision>((resolve) => {
        this.waiters.set(id, { resolve, input, tool, file });
        this.log.info("طلب موافقة", { data: { tool, file, files } });
        // المحرّك ألغى الطلب بنفسه: نقفل البطاقة في الواجهة كـ "أُلغي" بدل ما تبقى معلّقة
        req.signal.addEventListener("abort", () => {
          if (!this.waiters.delete(id)) return;
          resolve({ approved: false, reason: "أُلغي الطلب." });
          this.logDecision({ resolve, input, tool, file }, "cancelled");
          if (!announced) return;
          this.publish({ type: "approval-resolved", sessionId: this.id, id, approved: false, cancelled: true });
          this.setStatus(this.waiters.size ? "awaiting-approval" : "running");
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
          this.publish({ type: "edit-request", sessionId: this.id, edit });
        } catch (err) {
          this.waiters.delete(id);
          this.log.warn("تعذّر تجهيز التعديل للموافقة", { err, data: { tool, file } });
          return { approved: false, reason: `تعذّر تجهيز التعديل: ${(err as Error).message}` };
        }
      } else if (req.kind === "tool") {
        announced = true;
        this.publish({ type: "tool-request", sessionId: this.id, request: { id, tool: req.tool, input } });
      }
      this.setStatus("awaiting-approval");
      return decision;
    },

    onTurnDone: ({ usage, isError, errorMessage }) => {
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
      });
      this.log.info("انتهى الدور", { data: { isError, inputTokens: this.usage.inputTokens, outputTokens: this.usage.outputTokens, costUsd: this.usage.costUsd, saved: !!this.writer && !this.unsaved } });
      if (isError) this.publish({ type: "error", sessionId: this.id, message: errorMessage ?? "انتهى الدور بخطأ." });
      this.setStatus("idle");
    },

    onError: (message) => {
      if (this.closed) return;
      this.log.error("خطأ من المحوّل", { data: { message } });
      this.publish({ type: "error", sessionId: this.id, message });
      this.setStatus("error");
    },

    onEnded: () => {
      if (this.closed) return;
      // نلغي المعلّق بدون تغيير الحالة: إذا طاح المحرّك بخطأ تبقى error، وإلا نرجع idle
      this.log.info("انتهى تشغيل المحرّك");
      this.cancelAll("انتهت الجلسة.");
      if (this.status !== "error") this.setStatus("idle");
    },

    onEngineSessionId: (id) => {
      if (this.closed || id === this.engineSessionId) return;
      this.engineSessionId = id;
      // المعرّف UUID من المحرّك وليس سراً؛ يفيد لمتابعة الاستئناف في السجل
      this.log.info("حُفظ معرّف جلسة المحرّك للاستئناف", { data: { engineSessionId: id } });
      this.saveMeta();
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
