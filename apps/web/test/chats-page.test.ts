import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "@seework/shared";
import { filterChats, needsWhy, SwChats } from "../src/seework/ChatsPage";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const sess = (id: string, extra: Partial<SessionInfo> = {}) =>
  ({ id, engine: "codex", status: "idle", lastActivity: 1, createdAt: 1, cwd: "D:/shop", workspace: { mode: "direct", originalDir: "D:/shop", git: true }, ...extra }) as SessionInfo;
const ids = (list: SessionInfo[]) => list.map((s) => s.id);
const merged = { workspace: { mode: "worktree", originalDir: "D:/shop", git: true, state: "merged" } as SessionInfo["workspace"] };
const text = (s: SessionInfo) => `محادثة ${s.id} shop`;

const all = [
  sess("old", { lastActivity: 1 }),
  sess("new", { lastActivity: 9 }),
  sess("ask", { lastActivity: 5, status: "awaiting-approval" }),
  sess("run", { lastActivity: 7, status: "running" }),
  sess("fail", { lastActivity: 3, turnFailed: true } as Partial<SessionInfo>),
];

describe("التصفية", () => {
  it("الكل: الأحدث أول", () => expect(ids(filterChats(all, "all", "", text))).toEqual(["new", "run", "ask", "fail", "old"]));
  it("ينتظرك، ويعمل", () => {
    expect(ids(filterChats(all, "needs", "", text))).toEqual(["ask", "fail"]);
    expect(ids(filterChats(all, "running", "", text))).toEqual(["run"]);
    // انحلّت وتشتغل من جديد: ما عادت تنتظر
    expect(ids(filterChats([sess("x", { status: "running", turnFailed: true } as Partial<SessionInfo>)], "needs", "", text))).toEqual([]);
  });
  it("البحث بالعنوان والمشروع، ومع التصفية", () => {
    expect(ids(filterChats(all, "all", " OLD ", text))).toEqual(["old"]);
    expect(ids(filterChats(all, "needs", "shop", text))).toEqual(["ask", "fail"]);
  });
});

describe("سبب الانتظار", () => {
  it("المدموجة ما تنتظر، والسقف والموافقة لهم سبب", () => {
    stubLang("ar");
    expect(needsWhy(sess("a"))).toBeNull();
    expect(needsWhy(sess("a", { status: "awaiting-approval" }))).toBeTruthy();
    expect(needsWhy(sess("a", { limitHit: "cost" }))).toBeTruthy();
    expect(needsWhy(sess("a", { ...merged, limitHit: "cost" }))).toBeNull();
  });
});

describe("الصفحة", () => {
  const noop = () => {};
  const page = (sessions: SessionInfo[]) => renderToStaticMarkup(createElement(SwChats, {
    sessions, lost: {}, titleOf: (s: SessionInfo) => `محادثة ${s.id}`, projectName: () => "shop", chatPinned: () => false,
    onOpen: noop, onNew: noop, onPin: noop, onRename: noop, onDelete: noop,
  }));
  it("كل المحادثات بعنوانها ومشروعها وسبب انتظارها، بالعربي والإنجليزي", () => {
    stubLang("ar");
    const ar = page(all);
    for (const s of all) expect(ar).toContain(`محادثة ${s.id}`);
    expect(ar).toContain("shop");
    expect(ar).toContain(needsWhy(all[2]!)!);
    stubLang("en");
    expect(page(all)).toContain("Waiting for you");
  });
  it("أول 100 ثم «عرض المزيد»، والفاضية لها كلام", () => {
    stubLang("ar");
    const many = page(Array.from({ length: 130 }, (_, i) => sess(`n${i}`, { lastActivity: 1000 - i })));
    expect(many).toContain("محادثة n99<");
    expect(many).not.toContain("محادثة n100<");
    expect(many).toContain("عرض المزيد");
    expect(page([])).toContain("ما فيه محادثات للحين.");
  });
});
