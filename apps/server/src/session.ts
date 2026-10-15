import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  query,
  type CanUseTool,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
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

type Emit = (event: ServerEvent) => void;

interface Waiter {
  resolve: (result: PermissionResult) => void;
  input: Record<string, unknown>;
}

/** طابور رسائل المستخدم: نغذّي به query() كمدخل متدفق، فتبقى جلسة واحدة حيّة عبر عدة رسائل */
class PromptQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;

  push(text: string) {
    this.items.push({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
    } as SDKUserMessage);
    this.wake?.();
  }

  close() {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator]() {
    while (true) {
      const next = this.items.shift();
      if (next) {
        yield next;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

export class Session {
  readonly id = randomUUID();
  private status: SessionStatus = "idle";
  private usage: UsageTotals = emptyUsage();
  private prompts = new PromptQueue();
  private waiters = new Map<string, Waiter>();
  private q: Query | null = null;

  /** المرفقات تُحفظ خارج المشروع حتى ما تتلخبط ملفاته، ونعطي Claude صلاحية قراءتها */
  readonly uploadsDir = path.join(os.tmpdir(), "kecode-uploads", this.id);

  constructor(
    readonly cwd: string,
    private emit: Emit,
    readonly engine: Engine = "claude-code",
  ) {}

  info(): SessionInfo {
    return { id: this.id, cwd: this.cwd, engine: this.engine, status: this.status, usage: this.usage };
  }

  private setStatus(status: SessionStatus) {
    this.status = status;
    this.emit({ type: "session", session: this.info() });
  }

  async send(text: string, attachments: Attachment[] = []) {
    const saved = await this.saveAttachments(attachments);
    let body = text;
    if (saved.length) {
      const list = saved.map((p) => `- ${p}`).join("\n");
      body = `${text}\n\nأرفق المستخدم هذه الملفات (اقرأها بأداة Read):\n${list}`;
    }
    if (!this.q) this.start();
    this.prompts.push(body);
    this.setStatus("running");
  }

  private async saveAttachments(attachments: Attachment[]): Promise<string[]> {
    if (!attachments.length) return [];
    mkdirSync(this.uploadsDir, { recursive: true });
    const paths: string[] = [];
    for (const a of attachments) {
      const data = Buffer.from(a.dataBase64, "base64");
      if (data.length > MAX_ATTACHMENT_BYTES) throw new Error(`الملف ${a.name} أكبر من الحد المسموح`);
      // نأخذ اسم الملف فقط وننظفه، حتى ما يقدر اسم مثل ../../x يكتب خارج مجلد المرفقات
      const safe = path.basename(a.name).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_") || "file";
      const target = path.join(this.uploadsDir, `${Date.now().toString(36)}-${safe}`);
      await writeFile(target, data);
      paths.push(target);
    }
    return paths;
  }

  approve(id: string) {
    const w = this.waiters.get(id);
    if (!w) return;
    this.waiters.delete(id);
    w.resolve({ behavior: "allow", updatedInput: w.input });
    this.afterDecision(id, true);
  }

  reject(id: string, reason?: string) {
    const w = this.waiters.get(id);
    if (!w) return;
    this.waiters.delete(id);
    w.resolve({
      behavior: "deny",
      message: reason?.trim() || "رفض المستخدم هذا الإجراء. اسأله كيف يفضّل المتابعة.",
    });
    this.afterDecision(id, false);
  }

  async interrupt() {
    for (const id of [...this.waiters.keys()]) this.reject(id, "أوقف المستخدم التنفيذ.");
    await this.q?.interrupt();
  }

  close() {
    this.prompts.close();
    this.q?.close();
  }

  private afterDecision(id: string, approved: boolean) {
    this.emit({ type: "approval-resolved", sessionId: this.id, id, approved });
    this.setStatus(this.waiters.size ? "awaiting-approval" : "running");
  }

  /** كل أداة تحتاج إذن تمر من هنا؛ نوقفها حتى يضغط المستخدم موافقة أو رفض */
  private canUseTool: CanUseTool = async (toolName, input, { signal }) => {
    const id = randomUUID();
    const decision = new Promise<PermissionResult>((resolve) => {
      this.waiters.set(id, { resolve, input });
      signal.addEventListener("abort", () => {
        if (this.waiters.delete(id)) resolve({ behavior: "deny", message: "أُلغي الطلب." });
      });
    });

    if ((EDIT_TOOLS as readonly string[]).includes(toolName)) {
      try {
        const edit = await this.buildEdit(id, toolName as PendingEdit["tool"], input);
        this.emit({ type: "edit-request", sessionId: this.id, edit });
      } catch (err) {
        this.waiters.delete(id);
        return { behavior: "deny", message: `تعذّر تجهيز التعديل: ${(err as Error).message}` };
      }
    } else {
      this.emit({ type: "tool-request", sessionId: this.id, request: { id, tool: toolName, input } });
    }
    this.setStatus("awaiting-approval");
    return decision;
  };

  /** نحسب الملف قبل وبعد التعديل حتى تعرضه الواجهة كـ diff */
  private async buildEdit(
    id: string,
    tool: PendingEdit["tool"],
    input: Record<string, unknown>,
  ): Promise<PendingEdit> {
    const filePath = path.resolve(this.cwd, String(input.file_path ?? ""));
    const rel = path.relative(this.cwd, filePath);
    // نمنع عرض أو تعديل ملفات خارج مجلد المشروع
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("المسار خارج مجلد المشروع");
    const before = await readFile(filePath, "utf8").catch(() => "");
    let after = before;

    if (tool === "Write") {
      after = String(input.content ?? "");
    } else {
      const edits =
        tool === "MultiEdit"
          ? (input.edits as Array<Record<string, unknown>>)
          : [input];
      for (const e of edits) {
        const oldStr = String(e.old_string ?? "");
        const newStr = String(e.new_string ?? "");
        if (oldStr && !after.includes(oldStr)) throw new Error("النص المراد استبداله غير موجود في الملف");
        // نفس قاعدة الأداة: بدون replace_all لازم يكون النص فريداً، وإلا الـ diff يختلف عن التعديل الفعلي
        if (oldStr && !e.replace_all && after.split(oldStr).length > 2) throw new Error("النص المراد استبداله يتكرر أكثر من مرة");
        after = e.replace_all ? after.split(oldStr).join(newStr) : after.replace(oldStr, () => newStr);
      }
    }
    return { id, tool, filePath: rel, before, after };
  }

  private start() {
    mkdirSync(this.uploadsDir, { recursive: true });
    this.q = query({
      prompt: this.prompts,
      options: {
        cwd: this.cwd,
        additionalDirectories: [this.uploadsDir],
        permissionMode: "default",
        canUseTool: this.canUseTool,
        settingSources: ["user", "project", "local"],
      },
    });
    void this.consume(this.q);
  }

  private async consume(q: Query) {
    try {
      for await (const msg of q) this.handle(msg);
    } catch (err) {
      this.emit({ type: "error", sessionId: this.id, message: (err as Error).message });
      this.setStatus("error");
    } finally {
      this.q = null;
      // الطابور القديم انتهى مع الاستعلام؛ نجهّز طابوراً جديداً حتى تعمل الرسالة التالية
      this.prompts = new PromptQueue();
      for (const id of [...this.waiters.keys()]) this.reject(id, "انتهت الجلسة.");
    }
  }

  private handle(msg: SDKMessage) {
    if (msg.type === "assistant") {
      for (const block of msg.message.content) {
        if (block.type === "text" && block.text.trim()) {
          this.emit({ type: "assistant-text", sessionId: this.id, text: block.text });
        } else if (block.type === "tool_use") {
          this.emit({
            type: "tool-use",
            sessionId: this.id,
            tool: block.name,
            summary: summarizeTool(block.name, block.input as Record<string, unknown>),
          });
        }
      }
      return;
    }

    if (msg.type === "result") {
      const prevCost = this.usage.costUsd;
      const totals = emptyUsage();
      for (const m of Object.values(msg.modelUsage ?? {})) {
        totals.inputTokens += m.inputTokens;
        totals.outputTokens += m.outputTokens;
        totals.cacheReadTokens += m.cacheReadInputTokens;
        totals.cacheCreationTokens += m.cacheCreationInputTokens;
      }
      // القيم تراكمية عبر الجلسة، فنأخذ آخر نتيجة بدل الجمع
      totals.costUsd = msg.total_cost_usd;
      this.usage = totals;
      this.emit({
        type: "turn-done",
        sessionId: this.id,
        usage: totals,
        turnCostUsd: Math.max(0, totals.costUsd - prevCost),
      });
      if (msg.is_error) {
        this.emit({ type: "error", sessionId: this.id, message: "انتهى الدور بخطأ." });
      }
      this.setStatus("idle");
    }
  }
}

function summarizeTool(name: string, input: Record<string, unknown>): string {
  const pick = input.file_path ?? input.command ?? input.pattern ?? input.path ?? input.url ?? input.description;
  return pick ? String(pick).slice(0, 160) : "";
}
