import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { HISTORY_EVENT_TYPES, type ProjectTask, type ServerEvent, type SessionInfo } from "@seework/shared";
import { Feed } from "../src/Chat";
import { SwTasks, taskMenu } from "../src/seework/TasksPage";
import { emptyState, reducer } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const events = [
  { type: "user-text", sessionId: "s", text: "أضف مهمة" },
  { type: "tasks-added", sessionId: "s", id: "1", tasks: [{ id: "t1", title: "صلّح الدخول" }, { id: "t2", title: "Update docs" }] },
  { type: "tasks-added", sessionId: "s", id: "2", tasks: [], schedule: { id: "c1", title: "Nightly update", time: "21:30", days: [0, 1, 2, 3, 4, 5, 6], engine: "codex", approvalMode: "partial" } },
] as ServerEvent[];

it("بطاقة المهام المضافة من المحادثة: مباشرةً ومن السجل المحفوظ، بالعربي والإنجليزي", () => {
  expect(HISTORY_EVENT_TYPES).toContain("tasks-added");
  const live = events.reduce((s, event) => reducer(s, { type: "event", event }), emptyState());
  const saved = reducer(emptyState(), { type: "event", event: { type: "history", sessionId: "s", events } as ServerEvent });
  const render = (feed: typeof live.feeds.s) => renderToStaticMarkup(createElement(Feed, { feed: feed!, sessionId: "s", cwd: "/p", engine: "claude-code", worktree: false, running: false, send: () => {} }));
  const ar = render(live.feeds.s);
  expect(render(saved.feeds.s)).toBe(ar);
  for (const t of ["انضافت مهمتين", "صلّح الدخول", "Update docs", "انضافت مهمة مجدولة", "كل يوم", "21:30", "Codex", "وصول جزئي", "افتح المهام"]) expect(ar).toContain(t);
  stubLang("en");
  const en = render(live.feeds.s);
  for (const t of ["2 tasks added", "Scheduled task added", "Every day", "Partial access", "Open Tasks"]) expect(en).toContain(t);
  expect(en.replace("أضف مهمة", "").replace("صلّح الدخول", "")).not.toMatch(/[\u0600-\u06FF]/);
});

it("صفحة المهام: لكل مهمة زر تعديل وزر حذف", () => {
  stubLang("en");
  const session = { id: "a", engine: "claude-code", status: "idle", cwd: "D:/proj", workspace: { mode: "direct", originalDir: "D:/proj", git: true }, lastActivity: 1, createdAt: 1, title: "x" } as unknown as SessionInfo;
  const html = renderToStaticMarkup(createElement(SwTasks, {
    sessions: [session],
    lost: {},
    tasks: { scope: { dir: "D:/proj", at: 1, tasks: [{ id: "t1", title: "Fix login", createdAt: 1 } as ProjectTask] } },
    connected: true,
    send: () => true,
    onOpenSession: () => {},
    onStartTask: () => {},
    readyEngines: ["claude-code"],
  }));
  // التعديل والحذف داخل قائمة المهمة
  expect(html).toContain('aria-label="Task options: Fix login"');
  expect(taskMenu({ column: "todo", attempts: [], task: {} as ProjectTask }, false)).toEqual(["done", "background", "engines", "link", "limit", "edit", "delete"]);
});
