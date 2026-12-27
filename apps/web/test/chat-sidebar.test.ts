import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@seework/shared";
import { buildBlocks, summarizeTools } from "../src/chatModel";
import { bucketByDay, filterProjects, groupProjects, isProjectOpen, projectPulse, quickChats, relTime } from "../src/sidebarModel";
import { deriveTitle } from "../src/titles";
import type { FeedItem } from "../src/useServer";

const tool = (key: string, t: string): FeedItem => ({ kind: "tool", key, tool: t, summary: "x" });

describe("chat blocks", () => {
  it("يجمّع الأدوات المتتالية ويربط نهاية الدور بنص الرد", () => {
    const feed: FeedItem[] = [
      { kind: "user", key: "u", text: "hi" },
      tool("t1", "Read"),
      tool("t2", "Read"),
      tool("t3", "Grep"),
      { kind: "assistant", key: "a", text: "تمام" },
      { kind: "turn", key: "d" },
    ];
    const b = buildBlocks(feed);
    expect(b.map((x) => x.kind)).toEqual(["item", "tools", "item", "turn"]);
    expect(b[3]).toMatchObject({ kind: "turn", reply: "تمام" });
    expect(summarizeTools([{ tool: "Read" }, { tool: "Read" }, { tool: "Grep" }])).toBe("قرأ ملفين وبحث في المشروع");
  });
});

const sess = (id: string, dir: string, last: number): SessionInfo =>
  ({ id, cwd: dir, engine: "claude-code", status: "idle", usage: {}, createdAt: 0, lastActivity: last, workspace: { mode: "direct", originalDir: dir, git: false } }) as unknown as SessionInfo;

describe("sidebar model", () => {
  it("المشروع = المجلد الأصلي، ويرتب بالأحدث", () => {
    const p = groupProjects([sess("a", "D:\\x\\zarx", 1), sess("b", "d:/x/zarx/", 5), sess("c", "D:\\x\\site", 3)]);
    expect(p.map((x) => x.name)).toEqual(["zarx", "site"]);
    expect(p[0].sessions.map((s) => s.id)).toEqual(["b", "a"]);
  });
  it("الفلترة بالاسم أو العنوان", () => {
    const p = groupProjects([sess("a", "D:\\zarx", 1), sess("c", "D:\\site", 3)]);
    const title = (s: SessionInfo) => (s.id === "a" ? "إصلاح الدخول" : "غيره");
    expect(filterProjects(p, "zar", title).map((x) => x.name)).toEqual(["zarx"]);
    expect(filterProjects(p, "الدخول", title)[0].sessions).toHaveLength(1);
    expect(filterProjects(p, "", title)).toHaveLength(2);
  });
  it("المحادثات السريعة منفصلة عن المشاريع", () => {
    const chat = (id: string, last: number) => {
      const s = sess(id, `C:\\data\\chats\\${id}`, last);
      s.workspace.scratch = true;
      return s;
    };
    const all = [sess("a", "D:\\zarx", 1), chat("q1", 2), chat("q2", 9)];
    expect(groupProjects(all).map((x) => x.name)).toEqual(["zarx"]);
    const title = (s: SessionInfo) => (s.id === "q1" ? "سؤال عن regex" : "ترجمة");
    expect(quickChats(all, "", title).map((s) => s.id)).toEqual(["q2", "q1"]);
    expect(quickChats(all, "regex", title).map((s) => s.id)).toEqual(["q1"]);
  });
  it("تقسيم حسب اليوم والوقت النسبي ونبض المشروع", () => {
    const now = new Date(2026, 11, 2, 15, 0).getTime();
    const h = 3_600_000;
    const g = bucketByDay([{ lastActivity: now - h }, { lastActivity: now - 20 * h }, { lastActivity: now - 72 * h }, { lastActivity: now - 400 * h }], now);
    expect(g.map((x) => x.bucket)).toEqual(["today", "yesterday", "week", "older"]);
    expect(relTime(now - 10_000, now)).toBe("الآن");
    expect(relTime(now - 5 * 60_000, now)).toBe("5 د");
    expect(relTime(now - 3 * h, now)).toBe("3 س");
    const a = sess("a", "D:\\x", 1);
    const b = { ...sess("b", "D:\\x", 1), status: "running" } as SessionInfo;
    const c = { ...sess("c", "D:\\x", 1), status: "awaiting-approval" } as SessionInfo;
    expect(projectPulse([a])).toBe(null);
    expect(projectPulse([a, b])).toBe("run");
    expect(projectPulse([a, b, c])).toBe("wait");
  });
  it("المشاريع مطوية افتراضياً، وتنفتح بفتح المستخدم أو أثناء البحث فقط", () => {
    expect(isProjectOpen({}, "d:/x/zarx")).toBe(false);
    expect(isProjectOpen({ "d:/x/zarx": true }, "d:/x/zarx")).toBe(true);
    expect(isProjectOpen({ "d:/x/zarx": false }, "d:/x/zarx")).toBe(false);
    expect(isProjectOpen({}, "d:/x/zarx", true)).toBe(true);
  });
  it("عنوان من أول سطر", () => {
    expect(deriveTitle("  سطر أول\nثاني")).toBe("سطر أول");
  });
});
