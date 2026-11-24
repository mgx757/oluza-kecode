import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@seework/shared";
import { agentRows, lastOutputLine, liveTail } from "../src/agentsModel";
import type { FeedItem } from "../src/useServer";

const s = (id: string, o: Partial<SessionInfo> = {}) => ({ id, cwd: "/x", engine: "claude-code", status: "idle", usage: {}, createdAt: 0, lastActivity: 0, workspace: { mode: "direct", originalDir: "/x", git: false }, ...o }) as unknown as SessionInfo;
const f: Record<string, FeedItem[]> = {
  a: [
    { kind: "user", key: "1", text: "اصلح الدخول\nتفاصيل" },
    { kind: "assistant", key: "2", text: "جاري العمل\nانتهيت من الملف الأول" },
    { kind: "tool", key: "3", tool: "Bash", summary: "pnpm test" },
  ],
};
const titleOf = (x: SessionInfo) => `t-${x.id}`;

describe("لوحة الوكلاء", () => {
  it("آخر سطر مخرجات: الأداة أو آخر سطر من ردّ الوكيل", () => {
    expect(lastOutputLine(f.a)).toBe("Bash: pnpm test");
    expect(lastOutputLine(f.a.slice(0, 2))).toBe("انتهيت من الملف الأول");
    expect(lastOutputLine(undefined)).toBe("");
  });
  it("الصف: المحرّك والوضع والحالة والمهمة وعدّاد الطلبات", () => {
    const rows = agentRows([s("a", { status: "running", approvalMode: "protected" }), s("b", { status: "awaiting-approval", task: { id: "1", title: "مهمة ب" }, lastActivity: 5 })], f, {}, titleOf);
    expect(rows.map((r) => r.id)).toEqual(["b", "a"]);
    const b = rows[0], a = rows[1];
    expect(b).toMatchObject({ task: "مهمة ب", pending: 1, canStop: true, modeLabel: "يدوي", status: { kind: "wait" } });
    expect(a).toMatchObject({ task: "اصلح الدخول", protectedMode: true, canStop: true, last: "Bash: pnpm test", status: { label: "يعمل" } });
  });
  it("«إيقاف» معطّل لجلسة خاملة أو منقطعة", () => {
    const rows = agentRows([s("a"), s("l", { status: "running" })], {}, { l: true }, titleOf);
    expect(rows.every((r) => !r.canStop)).toBe(true);
  });
  it("الذيل الحي: آخر n سطر فقط ويتجاهل بنود غير نصية", () => {
    const feed: FeedItem[] = Array.from({ length: 10 }, (_, i) => ({ kind: "assistant", key: `k${i}`, text: `l${i}` }) as FeedItem);
    expect(liveTail(feed, 3).map((x) => x.text)).toEqual(["l7", "l8", "l9"]);
    expect(liveTail([{ kind: "turn", key: "t" }])).toEqual([]);
  });
});

import { reportedErrors, sessionLog, testRuns } from "../src/agentsModel";

describe("اللوحة السفلية", () => {
  const feed: FeedItem[] = [
    { kind: "user", key: "u", text: "شغّل الاختبارات" },
    { kind: "tool", key: "t1", tool: "Bash", summary: "pnpm test" },
    { kind: "tool", key: "t2", tool: "Bash", summary: "ls -la" },
    { kind: "tool", key: "t3", tool: "Bash", summary: "npx vitest run" },
    { kind: "error", key: "e", text: "فشل الاتصال\nتفاصيل" },
    { kind: "assistant", key: "a", text: "تم" },
  ];
  it("السجل يشمل الطلب والأدوات والأخطاء", () => {
    expect(sessionLog(feed).map((l) => l.key)).toEqual(["u", "t1", "t2", "t3", "e", "a"]);
    expect(sessionLog(feed)[0].text).toBe("> شغّل الاختبارات");
  });
  it("الاختبارات: أوامر الاختبار فقط", () => {
    expect(testRuns(feed).map((l) => l.key)).toEqual(["t1", "t3"]);
  });
  it("الأخطاء المبلَّغ عنها", () => {
    expect(reportedErrors(feed)).toEqual([{ key: "e", kind: "error", text: "فشل الاتصال\nتفاصيل" }]);
    expect(reportedErrors(undefined)).toEqual([]);
  });
});

import { failedCommands, testCommands } from "../src/agentsModel";
import { reducer, emptyState } from "../src/useServer";

describe("نتائج الأوامر في اللوحة السفلية", () => {
  const cmd = (key: string, command: string, o: Partial<Extract<FeedItem, { kind: "command" }>> = {}): FeedItem => ({ kind: "command", key, tool: "Bash", command, exitCode: 0, durationMs: 900, output: "out", ...o });
  const feed: FeedItem[] = [
    { kind: "tool", key: "t", tool: "Bash", summary: "pnpm test" },
    cmd("a", "pnpm test", { exitCode: 1, output: "FAIL x" }),
    cmd("b", "pnpm vitest run", { exitCode: 0 }),
    cmd("c", "ls", { exitCode: 0 }),
    cmd("d", "node build.js", { exitCode: null, failed: true }),
  ];
  it("الاختبارات: أوامر الاختبار فقط، نجاح/فشل بحسب رمز الخروج مع المخرجات", () => {
    expect(testCommands(feed).map((r) => [r.key, r.ok, r.exitCode, r.output])).toEqual([
      ["a", false, 1, "FAIL x"],
      ["b", true, 0, "out"],
    ]);
  });
  it("الأخطاء: كل أمر فشل (رمز غير صفر أو فشل بلا رمز) حتى لو مو اختبار", () => {
    expect(failedCommands(feed).map((r) => r.key)).toEqual(["a", "d"]);
  });
  it("الجلسة فيها نتائج أوامر: سطر الأداة القديم ما يتكرر", () => {
    expect(testRuns(feed)).toEqual([]);
  });
  it("الحدث command-result يتحول لبند في السجل (حتى عند إعادة التشغيل من history)", () => {
    const ev = { type: "command-result" as const, sessionId: "a", id: "r1", tool: "Bash", command: "pnpm test", exitCode: 1, durationMs: 5, output: "x" };
    const s = reducer(emptyState(), { type: "event", event: ev });
    expect(s.feeds.a[0]).toMatchObject({ kind: "command", key: "cmd-r1", exitCode: 1, output: "x" });
  });
});
