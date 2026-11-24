import { describe, expect, it } from "vitest";
import { COMMAND_OUTPUT_SESSION_CAP_BYTES, COMMAND_OUTPUT_TAIL_BYTES, tailBytes, type ServerEvent } from "@seework/shared";
import { toolResult } from "../src/engines/claude.js";
import { Session } from "../src/session.js";
import { FakeAdapter } from "./fake-adapter.js";

function setup() {
  const events: ServerEvent[] = [];
  const adapter = new FakeAdapter(true);
  const session = new Session(process.cwd(), (e) => events.push(e), "claude-code", adapter);
  const results = () => events.filter((e): e is Extract<ServerEvent, { type: "command-result" }> => e.type === "command-result");
  /** طلب أمر → موافقة → انتهاء بنتيجة */
  const run = async (callId: string, command: string, result?: Parameters<typeof adapter.host.onToolDone>[1]) => {
    void adapter.host.requestApproval({ kind: "tool", tool: "Bash", input: { command }, callId, signal: new AbortController().signal });
    await Promise.resolve();
    const req = [...events].reverse().find((e): e is Extract<ServerEvent, { type: "tool-request" }> => e.type === "tool-request")!;
    await session.approve(req.request.id);
    adapter.host.onToolDone(callId, result);
  };
  return { events, adapter, session, results, run };
}

describe("نتيجة أمر shell في سجل الجلسة", () => {
  it("رمز الخروج والمدة والمخرجات تنحفظ كحدث command-result", async () => {
    const { results, run } = setup();
    await run("c1", "pnpm test", { exitCode: 1, output: "FAIL a.test.ts", durationMs: 1234 });
    expect(results()).toHaveLength(1);
    expect(results()[0]).toMatchObject({ tool: "Bash", command: "pnpm test", exitCode: 1, durationMs: 1234, output: "FAIL a.test.ts" });
    expect(results()[0].truncated).toBeUndefined();
  });

  it("بدون مدة من المحرّك: تُحسب من الموافقة إلى النهاية", async () => {
    const { results, run } = setup();
    await run("c1", "ls", { exitCode: 0, output: "" });
    expect(results()[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(results()[0].exitCode).toBe(0);
  });

  it("المخرجات: آخر 8 كيلوبايت فقط مع علامة القص", async () => {
    const { results, run } = setup();
    const out = "a".repeat(20_000) + "النهاية";
    await run("c1", "pnpm test", { exitCode: 0, output: out });
    const r = results()[0];
    expect(Buffer.byteLength(r.output)).toBeLessThanOrEqual(COMMAND_OUTPUT_TAIL_BYTES);
    expect(r.output.endsWith("النهاية")).toBe(true);
    expect(r.truncated).toBe(true);
  });

  it("سقف الجلسة: بعد تجاوزه نحفظ رمز الخروج والمدة بدون المخرجات", async () => {
    const { results, run } = setup();
    const n = Math.ceil(COMMAND_OUTPUT_SESSION_CAP_BYTES / COMMAND_OUTPUT_TAIL_BYTES) + 1;
    for (let i = 0; i < n; i++) await run(`c${i}`, "cmd", { exitCode: 2, output: "x".repeat(COMMAND_OUTPUT_TAIL_BYTES) });
    const rs = results();
    expect(rs).toHaveLength(n);
    const stored = rs.reduce((t, r) => t + Buffer.byteLength(r.output), 0);
    expect(stored).toBeLessThanOrEqual(COMMAND_OUTPUT_SESSION_CAP_BYTES);
    expect(rs.at(-1)).toMatchObject({ exitCode: 2, output: "", truncated: true });
  });

  it("أمر ما وافق عليه المستخدم أو أداة غير shell: ما في نتيجة", async () => {
    const { adapter, results, events } = setup();
    void adapter.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "rm x" }, callId: "r1", signal: new AbortController().signal });
    await Promise.resolve();
    adapter.host.onToolDone("r1", { exitCode: 1, output: "رُفض" });
    adapter.host.onToolDone("مجهول", { exitCode: 0, output: "" });
    expect(results()).toEqual([]);
    expect(events.some((e) => e.type === "command-result")).toBe(false);
  });
});

describe("tailBytes", () => {
  it("لا يقطع حرفاً متعدد البايتات", () => {
    const t = tailBytes("ب".repeat(100), 51); // الحرف بايتان
    expect(t.truncated).toBe(true);
    expect(t.text).toBe("ب".repeat(25));
  });
});

describe("نتيجة أداة Claude", () => {
  it("«Exit code N» يعطي الرمز والمخرجات بدونه", () => {
    expect(toolResult({ is_error: true, content: "Exit code 2\nboom" })).toEqual({ exitCode: 2, output: "boom" });
  });
  it("نجاح = 0، وخطأ بلا رمز = failed، والمحتوى قد يكون مصفوفة نصوص", () => {
    expect(toolResult({ content: [{ type: "text", text: "ok" }, { type: "text", text: "!" }] })).toEqual({ exitCode: 0, output: "ok\n!" });
    expect(toolResult({ is_error: true, content: "تعذّر" })).toEqual({ failed: true, output: "تعذّر" });
  });
});
