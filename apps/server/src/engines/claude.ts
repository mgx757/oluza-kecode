import { mkdirSync } from "node:fs";
import {
  query,
  type CanUseTool,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { EngineAdapter, EngineHost, EngineStartOptions, EngineUsage, SavedAttachment } from "./types.js";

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

/** محوّل Claude Code عبر Claude Agent SDK */
export class ClaudeAdapter implements EngineAdapter {
  readonly id = "claude-code" as const;
  readonly reportsCost = true;
  private prompts = new PromptQueue();
  private q: Query | null = null;
  private options!: EngineStartOptions;
  private host!: EngineHost;
  private get log() {
    return this.options.log;
  }

  start(options: EngineStartOptions, host: EngineHost) {
    this.options = options;
    this.host = host;
  }

  send(text: string, attachments: SavedAttachment[]) {
    let body = text;
    if (attachments.length) {
      const list = attachments.map((a) => `- ${a.path}`).join("\n");
      body = `${text}\n\nأرفق المستخدم هذه الملفات (اقرأها بأداة Read):\n${list}`;
    }
    if (!this.q) this.launch();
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
  private canUseTool: CanUseTool = async (toolName, input, { signal }) => {
    const decision = await this.host.requestApproval({ kind: "tool", tool: toolName, input, signal });
    return decision.approved
      ? { behavior: "allow", updatedInput: decision.input }
      : { behavior: "deny", message: decision.reason };
  };

  private launch() {
    mkdirSync(this.options.uploadsDir, { recursive: true });
    this.q = query({
      prompt: this.prompts,
      options: {
        cwd: this.options.cwd,
        additionalDirectories: [this.options.uploadsDir],
        permissionMode: "default",
        canUseTool: this.canUseTool,
        settingSources: ["user", "project", "local"],
        // مخرجات stderr من عملية Claude الجانبية: تُسجَّل مقطوعة بدل ما تضيع
        stderr: (data) => this.log.stderr(data),
      },
    });
    this.log.info("شُغّلت عملية Claude الجانبية");
    void this.consume(this.q);
  }

  private async consume(q: Query) {
    try {
      for await (const msg of q) this.handle(msg);
    } catch (err) {
      this.log.error("فشل تدفّق Claude", { err });
      this.host.onError((err as Error).message);
    } finally {
      this.q = null;
      // الطابور القديم انتهى مع الاستعلام؛ نجهّز طابوراً جديداً حتى تعمل الرسالة التالية
      this.prompts = new PromptQueue();
      this.host.onEnded();
    }
  }

  private handle(msg: SDKMessage) {
    if (msg.type === "assistant") {
      for (const block of msg.message.content) {
        if (block.type === "text" && block.text.trim()) {
          this.host.onText(block.text);
        } else if (block.type === "tool_use") {
          this.host.onToolUse(block.name, summarizeTool(block.name, block.input as Record<string, unknown>));
        }
      }
      return;
    }

    if (msg.type === "result") {
      const usage: Required<EngineUsage> = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0 };
      for (const m of Object.values(msg.modelUsage ?? {})) {
        usage.inputTokens += m.inputTokens;
        usage.outputTokens += m.outputTokens;
        usage.cacheReadTokens += m.cacheReadInputTokens;
        usage.cacheCreationTokens += m.cacheCreationInputTokens;
      }
      // القيم تراكمية عبر الجلسة، فنمرر آخر نتيجة كما هي
      usage.costUsd = msg.total_cost_usd;
      this.host.onTurnDone({ usage, isError: !!msg.is_error });
    }
  }
}

function summarizeTool(name: string, input: Record<string, unknown>): string {
  const pick = input.file_path ?? input.command ?? input.pattern ?? input.path ?? input.url ?? input.description;
  return pick ? String(pick).slice(0, 160) : "";
}
