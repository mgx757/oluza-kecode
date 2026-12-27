import { describe, expect, it, vi } from "vitest";
import { scope } from "../src/log.js";
import type { EngineHost } from "../src/engines/types.js";

// SDK وهمي: ما في أي عملية Claude حقيقية. الاستعلام اللي فيه resume يرد بنفس رد SDK الحقيقي
// لما الجلسة غير موجودة، والاستعلام الجديد يرد init ثم نتيجة ناجحة
const sdk = vi.hoisted(() => ({
  calls: [] as { options: Record<string, unknown>; received: string[] }[],
}));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ prompt, options }: { prompt: AsyncIterable<{ message: { content: string } }>; options: Record<string, unknown> }) => {
    const call = { options, received: [] as string[] };
    sdk.calls.push(call);
    const gen = (async function* () {
      const it = prompt[Symbol.asyncIterator]();
      const first = await it.next();
      call.received.push(first.value.message.content);
      if (options.resume) {
        yield { type: "result", subtype: "error_during_execution", is_error: true, session_id: options.resume, errors: [`No conversation found with session ID: ${options.resume}`], modelUsage: {}, total_cost_usd: 0 };
        return;
      }
      yield { type: "system", subtype: "init", session_id: "new-engine-id", tools: [] };
      // تفكير ظاهر، ومشفّر (redacted)، وفاضي (عرض التفكير مخفي): الأول بس ينعرض
      yield { type: "assistant", session_id: "new-engine-id", message: { content: [{ type: "thinking", thinking: "أفكّر بالرد", signature: "s" }, { type: "redacted_thinking", data: "x" }, { type: "thinking", thinking: "", signature: "s" }, { type: "text", text: "أهلاً" }] } };
      // نتيجة أداة كما يرسلها SDK للنموذج: نهاية تنفيذها
      yield { type: "user", session_id: "new-engine-id", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] } };
      yield { type: "result", subtype: "success", is_error: false, session_id: "new-engine-id", modelUsage: {}, total_cost_usd: 0.02 };
      await new Promise(() => {}); // العملية تبقى حيّة بانتظار الرسالة الجاية
    })();
    return Object.assign(gen, { close() {}, interrupt: async () => {} });
  },
}));

const { ClaudeAdapter, stderrLevel } = await import("../src/engines/claude.js");

function fakeHost() {
  const calls: string[] = [];
  const host: EngineHost = {
    onText: (t) => calls.push(`text:${t}`),
    onThinking: (t) => calls.push(`think:${t}`),
    onToolUse: () => {},
    requestApproval: async () => ({ approved: false, reason: "x" }),
    onToolDone: (id) => calls.push(`done:${id}`),
    onTurnDone: (r) => calls.push(`turn:${r.usage?.costUsd}`),
    onError: (m) => calls.push(`error:${m}`),
    onEnded: () => calls.push("ended"),
    onEngineSessionId: (id) => calls.push(`id:${id}`),
    onResumeFailed: () => calls.push("resume-failed"),
  };
  return { host, calls };
}

async function waitFor(cond: () => boolean) {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(cond()).toBe(true);
}

describe("ClaudeAdapter: الاستئناف", () => {
  it("يمرر resumeId لخيار resume، ولما يفشل يبدأ جلسة جديدة ويعيد إرسال الرسالة", async () => {
    sdk.calls.length = 0;
    const { host, calls } = fakeHost();
    const a = new ClaudeAdapter();
    a.start({ cwd: process.cwd(), uploadsDir: `${process.env.SEEWORK_DATA_DIR}/uploads`, log: scope("engine:claude"), resumeId: "old-engine-id" }, host);
    a.send("وش الرقم؟", []);
    await waitFor(() => calls.includes("turn:0.02"));

    expect(sdk.calls).toHaveLength(2);
    expect(sdk.calls[0].options.resume).toBe("old-engine-id");
    expect(sdk.calls[1].options.resume).toBeUndefined();
    expect(sdk.calls[1].received).toEqual(["وش الرقم؟"]);
    // ما في onEnded ولا onError ولا دور منتهي للمحاولة الفاشلة
    expect(calls).toEqual(["resume-failed", "id:new-engine-id", "think:أفكّر بالرد", "text:أهلاً", "done:toolu_1", "turn:0.02"]);
    // ما نستخدم أي وضع "اسمح بالكل"
    expect(sdk.calls.every((c) => c.options.permissionMode === "default")).toBe(true);
    a.close();
  });

  it("بدون resumeId ما يمرر resume، ويبلّغ عن session_id مرة وحدة", async () => {
    sdk.calls.length = 0;
    const { host, calls } = fakeHost();
    const a = new ClaudeAdapter();
    a.start({ cwd: process.cwd(), uploadsDir: `${process.env.SEEWORK_DATA_DIR}/uploads`, log: scope("engine:claude") }, host);
    a.send("مرحبا", []);
    await waitFor(() => calls.includes("turn:0.02"));
    expect(sdk.calls).toHaveLength(1);
    expect("resume" in sdk.calls[0].options).toBe(false);
    expect(calls.filter((c) => c.startsWith("id:"))).toEqual(["id:new-engine-id"]);
    a.close();
  });
});

describe("مستوى stderr", () => {
  it("debug للعادي، وwarn لما يبان خطأ", () => {
    expect(stderrLevel("Loading project settings")).toBe("debug");
    expect(stderrLevel("No conversation found with session ID: x")).toBe("debug");
    expect(stderrLevel("Error: spawn ENOENT")).toBe("warn");
    expect(stderrLevel("FATAL: out of memory")).toBe("warn");
  });
});
