import { mkdirSync } from "node:fs";
import {
  query,
  type CanUseTool,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { stderrLevel } from "../log.js";
import type { EngineAdapter, EngineHost, EngineStartOptions, EngineUsage, SavedAttachment } from "./types.js";

export { stderrLevel };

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

/**
 * رد Claude لما resume يشير لجلسة غير موجودة: نتيجة error_during_execution قبل رسالة init.
 * (جرّبناه فعلياً مع SDK 0.3.x: errors = ["No conversation found with session ID: …"])
 */
const RESUME_NOT_FOUND = /no conversation found/i;

type Usage = Required<EngineUsage>;
const zeroUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0 });
const sumUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
  costUsd: a.costUsd + b.costUsd,
});

/** محوّل Claude Code عبر Claude Agent SDK */
export class ClaudeAdapter implements EngineAdapter {
  readonly id = "claude-code" as const;
  readonly reportsCost = true;
  private prompts = new PromptQueue();
  private q: Query | null = null;
  private options!: EngineStartOptions;
  private host!: EngineHost;
  /** الجلسة اللي نستأنفها في التشغيل القادم؛ تتحدث بآخر session_id حتى لو طاحت العملية نكمل بنفس الذاكرة */
  private resumeId: string | undefined;
  /** التشغيل الحالي طلب resume وما وصلت رسالة init بعد */
  private resuming = false;
  private lastReportedId: string | undefined;
  /** رسائل أُرسلت للعملية الحالية وما انتهى دورها؛ نعيد إرسالها لو فشل الاستئناف */
  private unanswered: string[] = [];
  /** الاستخدام في SDK تراكمي لكل عملية؛ نجمع العمليات السابقة حتى يبقى تراكمياً منذ start() */
  private carried = zeroUsage();
  private current = zeroUsage();
  private get log() {
    return this.options.log;
  }

  start(options: EngineStartOptions, host: EngineHost) {
    this.options = options;
    this.host = host;
    this.resumeId = options.resumeId;
  }

  send(text: string, attachments: SavedAttachment[]) {
    let body = text;
    if (attachments.length) {
      const list = attachments.map((a) => `- ${a.path}`).join("\n");
      body = `${text}\n\nأرفق المستخدم هذه الملفات (اقرأها بأداة Read):\n${list}`;
    }
    if (!this.q) this.launch();
    this.unanswered.push(body);
    this.prompts.push(body);
  }

  async interrupt() {
    await this.q?.interrupt();
  }

  close() {
    this.prompts.close();
    this.q?.close();
  }

  /** كل أداة تحتاج إذن تمر من هنا؛ لا نستخدم أي وضع يسمح بالكل، والقرار دائماً من المستخدم عبر Session */
  private canUseTool: CanUseTool = async (toolName, input, { signal, toolUseID }) => {
    const decision = await this.host.requestApproval({ kind: "tool", tool: toolName, input, callId: toolUseID, signal });
    return decision.approved
      ? { behavior: "allow", updatedInput: decision.input }
      : { behavior: "deny", message: decision.reason };
  };

  private launch() {
    mkdirSync(this.options.uploadsDir, { recursive: true });
    const resume = this.resumeId;
    this.resuming = !!resume;
    this.q = query({
      prompt: this.prompts,
      options: {
        cwd: this.options.cwd,
        additionalDirectories: [this.options.uploadsDir],
        permissionMode: "default",
        canUseTool: this.canUseTool,
        settingSources: ["user", "project", "local"],
        // الخيار الرسمي في SDK: يحمّل محادثة الجلسة المحددة بنفس المعرّف (forkSession غير مفعّل)
        ...(resume ? { resume } : {}),
        // مخرجات stderr من عملية Claude الجانبية: debug لأنها ممكن تحوي جزءاً من المحادثة، وwarn لما تبان خطأ
        stderr: (data) => this.log.stderr(data, undefined, stderrLevel),
      },
    });
    if (resume) this.log.info("شُغّلت عملية Claude الجانبية لاستئناف جلسة سابقة", { data: { engineSessionId: resume } });
    else this.log.info("شُغّلت عملية Claude الجانبية");
    void this.consume(this.q);
  }

  private async consume(q: Query) {
    let resumeFailed: string | null = null;
    try {
      for await (const msg of q) {
        resumeFailed = this.handle(msg);
        if (resumeFailed) break;
      }
    } catch (err) {
      this.log.error("فشل تدفّق Claude", { err });
      this.host.onError((err as Error).message);
    } finally {
      this.q = null;
      this.resuming = false;
      this.carried = sumUsage(this.carried, this.current);
      this.current = zeroUsage();
      // الطابور القديم انتهى مع الاستعلام؛ نجهّز طابوراً جديداً حتى تعمل الرسالة التالية
      this.prompts = new PromptQueue();
      if (resumeFailed) {
        q.close();
        this.restartFresh(resumeFailed);
      } else {
        this.unanswered = [];
        this.host.onEnded();
      }
    }
  }

  /** الاستئناف فشل: جلسة جديدة في نفس المجلد، ونعيد إرسال ما كان ينتظر رداً */
  private restartFresh(reason: string) {
    this.resumeId = undefined;
    this.lastReportedId = undefined;
    this.host.onResumeFailed(reason);
    const pending = this.unanswered;
    this.unanswered = [];
    if (!pending.length) return;
    this.launch();
    for (const body of pending) {
      this.unanswered.push(body);
      this.prompts.push(body);
    }
  }

  /** يرجع سبب فشل الاستئناف إذا كانت هذه الرسالة رد "ما لقيت الجلسة"، وإلا null */
  private handle(msg: SDKMessage): string | null {
    if (msg.type === "system" && msg.subtype === "init") {
      this.resuming = false;
      this.reportSessionId(msg.session_id);
      return null;
    }

    if (msg.type === "assistant") {
      this.reportSessionId(msg.session_id);
      for (const block of msg.message.content) {
        if (block.type === "text" && block.text.trim()) {
          this.host.onText(block.text);
        } else if (block.type === "tool_use") {
          this.host.onToolUse(block.name, summarizeTool(block.name, block.input as Record<string, unknown>));
        }
      }
      return null;
    }

    // نتيجة الأداة ترجع للنموذج كرسالة user فيها tool_result بنفس tool_use_id: هذي نهاية تنفيذها
    if (msg.type === "user" && Array.isArray(msg.message.content)) {
      for (const block of msg.message.content) {
        if (block.type === "tool_result") this.host.onToolDone(block.tool_use_id);
      }
      return null;
    }

    if (msg.type === "result") {
      if (this.resuming && msg.subtype !== "success") {
        const reason = msg.errors.find((e) => RESUME_NOT_FOUND.test(e));
        if (reason) return reason;
      }
      this.reportSessionId(msg.session_id);
      this.unanswered.shift();
      const usage = zeroUsage();
      for (const m of Object.values(msg.modelUsage ?? {})) {
        usage.inputTokens += m.inputTokens;
        usage.outputTokens += m.outputTokens;
        usage.cacheReadTokens += m.cacheReadInputTokens;
        usage.cacheCreationTokens += m.cacheCreationInputTokens;
      }
      // القيم تراكمية داخل العملية الواحدة؛ نضيف عليها ما قبلها من عمليات
      usage.costUsd = msg.total_cost_usd;
      this.current = usage;
      this.host.onTurnDone({ usage: sumUsage(this.carried, this.current), isError: !!msg.is_error });
    }
    return null;
  }

  private reportSessionId(id: string | undefined) {
    if (!id || id === this.lastReportedId) return;
    this.lastReportedId = id;
    this.resumeId = id;
    this.host.onEngineSessionId(id);
  }
}

function summarizeTool(name: string, input: Record<string, unknown>): string {
  const pick = input.file_path ?? input.command ?? input.pattern ?? input.path ?? input.url ?? input.description;
  return pick ? String(pick).slice(0, 160) : "";
}
