import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@kecode/shared";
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
