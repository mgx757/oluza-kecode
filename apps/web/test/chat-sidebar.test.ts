import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@seework/shared";
import { buildBlocks, summarizeTools } from "../src/chatModel";
import { filterProjects, groupProjects } from "../src/sidebarModel";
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
  it("عنوان من أول سطر", () => {
    expect(deriveTitle("  سطر أول\nثاني")).toBe("سطر أول");
  });
});
