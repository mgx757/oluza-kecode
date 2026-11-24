import { describe, expect, it } from "vitest";
import { emptyUsage, type ServerEvent, type SessionInfo } from "@seework/shared";
import { emptyState, reducer } from "../src/useServer";

const session = (id: string): SessionInfo => ({ id, cwd: "C:\tmp\p", workspace: { mode: "direct", originalDir: "C:\tmp\p", git: true }, engine: "claude-code", status: "idle", usage: emptyUsage(), createdAt: 1, lastActivity: 2 });
const ev = (event: ServerEvent) => ({ type: "event" as const, event });

describe("تثبيت الحزم والتراجع", () => {
  it("نتيجة التثبيت تظهر في المحادثة بنجاحها أو فشلها ومخرجاتها، ومن السجل المحفوظ أيضاً", () => {
    let s = reducer(emptyState(), ev({ type: "session", session: session("a") }));
    s = reducer(s, ev({ type: "install-result", sessionId: "a", command: "pnpm install --frozen-lockfile", ok: false, code: 3, output: "ERR", message: "فشل التثبيت (الكود 3)." }));
    expect(s.feeds.a[0]).toMatchObject({ kind: "install", ok: false, code: 3, output: "ERR", command: "pnpm install --frozen-lockfile" });
    const h = reducer(s, ev({ type: "history", sessionId: "a", events: [{ type: "install-result", sessionId: "a", command: "npm ci", ok: true, code: 0, output: "" }] }));
    expect(h.feeds.a).toHaveLength(1);
    expect(h.feeds.a[0]).toMatchObject({ kind: "install", ok: true });
  });

  it("تأكيد التراجع ما يضيف شي للمحادثة (الواجهة تعرضه كنافذة)", () => {
    const s = reducer(emptyState(), ev({ type: "session", session: session("a") }));
    expect(reducer(s, ev({ type: "shell-undo-confirm", sessionId: "a", id: "x", files: ["a.txt"], changed: ["a.txt"] }))).toBe(s);
  });
});
