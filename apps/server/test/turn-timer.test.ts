import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "seework-timer-"));
  dirs.push(dir);
  const store = new SessionStore(dir);
  const events: ServerEvent[] = [];
  const adapter = new FakeAdapter();
  const session = new Session(process.cwd(), (e) => events.push(e), "claude-code", adapter, { store });
  return { store, events, adapter, session };
}

const usage = { inputTokens: 1, outputTokens: 1 };

describe("مؤقّت الدور", () => {
  it("turnStartedAt من الخادم وقت بداية الدور، ويُمسح بنهايته مع مدته في turn-done", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T10:00:00Z"));
    const { events, adapter, session } = setup();
    expect(session.info().turnStartedAt).toBeUndefined();
    await session.send("ابدأ");
    const started = session.info().turnStartedAt;
    expect(started).toBe(Date.parse("2026-12-03T10:00:00Z"));

    // رسالة ثانية وسط الدور ما تعيد المؤقّت
    vi.setSystemTime(new Date("2026-12-03T10:01:00Z"));
    await session.send("وكمان");
    expect(session.info().turnStartedAt).toBe(started);

    vi.setSystemTime(new Date("2026-12-03T10:02:14Z"));
    adapter.host.onTurnDone({ usage, isError: false });
    const done = events.filter((e): e is Extract<ServerEvent, { type: "turn-done" }> => e.type === "turn-done").at(-1);
    expect(done?.durationMs).toBe(134_000);
    expect(session.info().turnStartedAt).toBeUndefined();
  });

  it("المدة تنحفظ في السجل (الأدوار القديمة تعرضها بعد إعادة التحميل)", async () => {
    const { store, adapter, session } = setup();
    await session.send("hi");
    adapter.host.onTurnDone({ usage, isError: false });
    const turn = store.readEvents(session.id).find((e) => e.type === "turn-done");
    expect(turn && turn.type === "turn-done" ? typeof turn.durationMs : "").toBe("number");
    expect((await store.turnLog(session.id))[0].durationMs).toBeTypeOf("number");
  });

  it("طيحان المحرّك يمسح المؤقّت", async () => {
    const { adapter, session } = setup();
    await session.send("hi");
    adapter.host.onError("انقطع");
    expect(session.info().turnStartedAt).toBeUndefined();
  });
});
