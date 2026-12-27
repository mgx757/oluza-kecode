import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { AcpAdapter } from "../src/engines/acp.js";
import { CodexAdapter } from "../src/engines/codex.js";
import { OpenCodeAdapter } from "../src/engines/opencode.js";
import { LIVE_BATCH_MS, LiveText } from "../src/liveText.js";
import { Session } from "../src/session.js";
import { DEFAULT_WS_LIMITS, WsClient } from "../src/wsClient.js";
import { FakeAdapter } from "./fake-adapter.js";

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("تجميع النص اللي ينكتب", () => {
  it("كلمات كثيرة = بث واحد كل فترة، وat يكمل من مكانه", () => {
    vi.useFakeTimers();
    const out: [number, string][] = [];
    const live = new LiveText((at, text) => out.push([at, text]));
    live.add("a", true);
    live.add("b", false);
    vi.advanceTimersByTime(LIVE_BATCH_MS);
    live.add("cd", false);
    vi.advanceTimersByTime(LIVE_BATCH_MS);
    expect(out).toEqual([[0, "ab"], [2, "cd"]]);
    // نص جديد قبل ما يكتمل الأول (إعادة محاولة): يبدأ من صفر
    live.add("x", true);
    vi.advanceTimersByTime(LIVE_BATCH_MS);
    expect(out.at(-1)).toEqual([0, "x"]);
    expect(live.take()).toBe("x");
    live.add("y", true);
    live.clear();
    vi.advanceTimersByTime(LIVE_BATCH_MS * 2);
    expect(out).toHaveLength(3);
  });
});

describe("البث في الجلسة", () => {
  const wait = (ms = LIVE_BATCH_MS * 2) => new Promise((r) => setTimeout(r, ms));
  async function start() {
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const cwd = mkdtempSync(path.join(tmpdir(), "seework-live-"));
    dirs.push(cwd);
    const s = new Session(cwd, (e) => events.push(e), "claude-code", adapter, {});
    await s.submit("سؤال", []);
    await vi.waitFor(() => expect(s.status).toBe("running"));
    const of = (type: ServerEvent["type"]) => events.filter((e) => e.type === type) as unknown as { text: string; at?: number; seq?: number }[];
    return { s, adapter, of };
  }

  it("الأجزاء بدون seq، والنهائي بعدها مرة وحدة", async () => {
    const { s, adapter, of } = await start();
    adapter.host.onTextDelta!("أه", true);
    adapter.host.onTextDelta!("لاً", false);
    await wait();
    expect(of("assistant-delta")).toMatchObject([{ at: 0, text: "أهلاً" }]);
    expect(of("assistant-delta")[0]!.seq).toBeUndefined();
    adapter.host.onText("أهلاً");
    adapter.host.onTurnDone({ isError: false });
    await wait();
    expect(of("assistant-text").map((e) => e.text)).toEqual(["أهلاً"]);
    expect(of("assistant-delta")).toHaveLength(1);
    await s.close();
  });

  it("الدور وقف وسط النص: اللي انكتب ينحفظ بدل ما يختفي", async () => {
    const { s, adapter, of } = await start();
    adapter.host.onTextDelta!("نصف رد ", true);
    adapter.host.onTurnDone({ isError: false });
    expect(of("assistant-text").map((e) => e.text)).toEqual(["نصف رد"]);
    await s.close();
  });
});

describe("كل محرّك يبلّغ عن أجزاء رده", () => {
  /** المحوّل نفسه بدون عملية: نمرّر له أحداث المحرّك مباشرة */
  function rig(adapter: object, fields: Record<string, unknown>) {
    const seen: string[] = [];
    const host = { onText: (t: string) => seen.push(`text:${t}`), onTextDelta: (t: string, first: boolean) => seen.push(`${first ? "first" : "delta"}:${t}`) };
    return { seen, a: Object.assign(adapter, { host, options: { cwd: process.cwd() }, ...fields }) as unknown as Record<string, (...args: unknown[]) => void> };
  }

  it("Codex: رد جديد بمعرّف جديد", () => {
    const { seen, a } = rig(new CodexAdapter(), { threadId: "t" });
    const delta = (itemId: string, text: string, threadId = "t") => a.onNotification!("item/agentMessage/delta", { threadId, turnId: "1", itemId, delta: text });
    delta("a", "x");
    delta("a", "y");
    delta("a", "غريب", "other");
    a.onNotification!("item/completed", { threadId: "t", turnId: "1", item: { type: "agentMessage", id: "a", text: "xy" } });
    delta("b", "z");
    expect(seen).toEqual(["first:x", "delta:y", "text:xy", "first:z"]);
  });

  it("OpenCode: كل نص بترتيبه في الرسالة", () => {
    const { seen, a } = rig(new OpenCodeAdapter(), { sessionId: "t" });
    const ev = (type: string, ordinal: number, data: object) => a.onEvent!({ type, data: { sessionID: "t", assistantMessageID: "m", ordinal, ...data } });
    ev("session.text.delta", 0, { delta: "x" });
    ev("session.text.delta", 0, { delta: "y" });
    ev("session.text.ended", 0, { text: "xy" });
    ev("session.text.delta", 1, { delta: "z" });
    expect(seen).toEqual(["first:x", "delta:y", "text:xy", "first:z"]);
  });

  it("ACP: الأجزاء ثم النص المجمّع", () => {
    const { seen, a } = rig(new AcpAdapter("cursor" as never), { sessionId: "t", busy: true });
    const chunk = (text: string, messageId: string) => a.onUpdate!({ sessionId: "t", update: { sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } } });
    chunk("x", "1");
    chunk("y", "1");
    chunk("z", "2");
    expect(seen).toEqual(["first:x", "delta:y", "text:xy", "first:z"]);
  });
});

describe("مين يوصله البث", () => {
  it("النافذة المفتوحة على الجلسة بس", () => {
    const sent: string[] = [];
    const ws = { readyState: 1, OPEN: 1, bufferedAmount: 0, send: (d: string) => sent.push(d) };
    const client = new WsClient(ws as never, 1, DEFAULT_WS_LIMITS, () => null, { warn: () => {}, info: () => {}, debug: () => {} } as never);
    const e: ServerEvent = { type: "assistant-delta", sessionId: "s", at: 0, text: "a" };
    client.markReady();
    client.deliver(e, "delta");
    expect(sent).toEqual([]);
    client.loaded("s", 0);
    client.deliver(e, "delta");
    client.deliver({ ...e, sessionId: "other" }, "other");
    expect(sent).toEqual(["delta"]);
  });
});
