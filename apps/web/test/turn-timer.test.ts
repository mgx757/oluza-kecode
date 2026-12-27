import { describe, expect, it } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { elapsedSince, formatElapsed } from "../src/turnTimer";
import { emptyState, reducer } from "../src/useServer";

describe("مؤقّت الدور", () => {
  it("m:ss ثم h:mm:ss", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(9_400)).toBe("0:09");
    expect(formatElapsed(134_000)).toBe("2:14");
    expect(formatElapsed(59 * 60_000 + 59_999)).toBe("59:59");
    expect(formatElapsed(3600_000)).toBe("1:00:00");
    expect(formatElapsed(3 * 3600_000 + 5 * 60_000 + 7_000)).toBe("3:05:07");
  });

  it("ما يعرض سالب ولا NaN", () => {
    expect(formatElapsed(-5000)).toBe("0:00");
    expect(formatElapsed(Number.NaN)).toBe("0:00");
    expect(elapsedSince(2000, 1000)).toBe(0);
  });

  it("مدة الدور تنحفظ في عنصر الدور (الأدوار القديمة من السجل تعرضها)", () => {
    const e: ServerEvent = { type: "turn-done", sessionId: "s", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 }, durationMs: 134_000 };
    const feed = reducer(emptyState(), { type: "event", event: e }).feeds.s ?? [];
    expect(feed.at(-1)).toMatchObject({ kind: "turn", durationMs: 134_000 });
  });
});
