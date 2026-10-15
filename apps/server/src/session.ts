import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  EDIT_TOOLS,
  MAX_ATTACHMENT_BYTES,
  emptyUsage,
  type Attachment,
  type Engine,
  type PendingEdit,
  type ServerEvent,
  type SessionInfo,
  type SessionStatus,
  type UsageTotals,
} from "@kecode/shared";
import { buildEdit } from "./edit.js";
import { createAdapter } from "./engines/index.js";
import type { ApprovalDecision, EngineAdapter, EngineHost, SavedAttachment } from "./engines/types.js";

type Emit = (event: ServerEvent) => void;

interface Waiter {
  resolve: (decision: ApprovalDecision) => void;
  input: Record<string, unknown>;
}

/**
 * جلسة عامة لأي محرّك: تملك المحوّل وتدير الحالة والموافقات المعلّقة،
 * وتحتفظ بالمنطق المشترك (حماية المسارات، بناء الـ diff، حفظ المرفقات، حساب التكلفة).
 */
export class Session {
  readonly id = randomUUID();
  private status: SessionStatus = "idle";
  private usage: UsageTotals = emptyUsage();
  private waiters = new Map<string, Waiter>();
  private adapter: EngineAdapter;

  /** المرفقات تُحفظ خارج المشروع حتى ما تتلخبط ملفاته، ونعطي المحرّك صلاحية قراءتها */
  readonly uploadsDir = path.join(os.tmpdir(), "kecode-uploads", this.id);

  constructor(
    readonly cwd: string,
    private emit: Emit,
    readonly engine: Engine = "claude-code",
  ) {
    // يرمي خطأ عربي إذا كان المحرّك غير مدعوم، قبل ما تُسجَّل الجلسة
    this.adapter = createAdapter(engine);
    this.adapter.start({ cwd, uploadsDir: this.uploadsDir }, this.host);
  }

  info(): SessionInfo {
    return { id: this.id, cwd: this.cwd, engine: this.engine, status: this.status, usage: this.usage };
  }

  private setStatus(status: SessionStatus) {
    this.status = status;
    this.emit({ type: "session", session: this.info() });
  }

  async send(text: string, attachments: Attachment[] = []) {
    const saved = await this.saveAttachments(attachments);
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

  approve(id: string) {
    const w = this.waiters.get(id);
    if (!w) return;
    this.waiters.delete(id);
    w.resolve({ approved: true, input: w.input });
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
    this.afterDecision(id, false);
  }

  async interrupt() {
    for (const id of [...this.waiters.keys()]) this.reject(id, "أوقف المستخدم التنفيذ.");
    await this.adapter.interrupt();
  }

  close() {
    this.adapter.close();
  }

  private afterDecision(id: string, approved: boolean) {
    this.emit({ type: "approval-resolved", sessionId: this.id, id, approved });
    this.setStatus(this.waiters.size ? "awaiting-approval" : "running");
  }

  /** ما يراه المحوّل منّا: كل ما يطلقه يتحول هنا إلى ServerEvent */
  private host: EngineHost = {
    onText: (text) => this.emit({ type: "assistant-text", sessionId: this.id, text }),

    onToolUse: (tool, summary) => this.emit({ type: "tool-use", sessionId: this.id, tool, summary }),

    /** كل أداة تحتاج إذن تمر من هنا؛ نوقفها حتى يضغط المستخدم موافقة أو رفض */
    requestApproval: async ({ tool, input, signal }) => {
      const id = randomUUID();
      const decision = new Promise<ApprovalDecision>((resolve) => {
        this.waiters.set(id, { resolve, input });
        signal.addEventListener("abort", () => {
          if (this.waiters.delete(id)) resolve({ approved: false, reason: "أُلغي الطلب." });
        });
      });

      if ((EDIT_TOOLS as readonly string[]).includes(tool)) {
        try {
          const edit = await buildEdit(this.cwd, id, tool as PendingEdit["tool"], input);
          this.emit({ type: "edit-request", sessionId: this.id, edit });
        } catch (err) {
          this.waiters.delete(id);
          return { approved: false, reason: `تعذّر تجهيز التعديل: ${(err as Error).message}` };
        }
      } else {
        this.emit({ type: "tool-request", sessionId: this.id, request: { id, tool, input } });
      }
      this.setStatus("awaiting-approval");
      return decision;
    },

    onTurnDone: ({ usage, isError }) => {
      const prevCost = this.usage.costUsd;
      this.usage = usage;
      this.emit({
        type: "turn-done",
        sessionId: this.id,
        usage,
        turnCostUsd: Math.max(0, usage.costUsd - prevCost),
      });
      if (isError) this.emit({ type: "error", sessionId: this.id, message: "انتهى الدور بخطأ." });
      this.setStatus("idle");
    },

    onError: (message) => {
      this.emit({ type: "error", sessionId: this.id, message });
      this.setStatus("error");
    },

    onEnded: () => {
      for (const id of [...this.waiters.keys()]) this.reject(id, "انتهت الجلسة.");
    },
  };
}
