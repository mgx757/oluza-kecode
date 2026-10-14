import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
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
  emptyUsage,
  type PendingEdit,
  type ServerEvent,
  type SessionInfo,
  type SessionStatus,
  type UsageTotals,
} from "@sanad/shared";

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

  constructor(
    readonly cwd: string,
    private emit: Emit,
  ) {}

  info(): SessionInfo {
    return { id: this.id, cwd: this.cwd, status: this.status, usage: this.usage };
  }

  private setStatus(status: SessionStatus) {
    this.status = status;
    this.emit({ type: "session", session: this.info() });
  }

  send(text: string) {
    if (!this.q) this.start();
    this.prompts.push(text);
    this.setStatus("running");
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
        after = e.replace_all ? after.split(oldStr).join(newStr) : after.replace(oldStr, () => newStr);
      }
    }
    return { id, tool, filePath: path.relative(this.cwd, filePath) || filePath, before, after };
  }

  private start() {
    this.q = query({
      prompt: this.prompts,
      options: {
        cwd: this.cwd,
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
