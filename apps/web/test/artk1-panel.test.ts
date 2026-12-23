import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo, TaskSchedule } from "@kecode/shared";
import { ArtkInspector, ArtkPageInspector, ArtkSidebar } from "../src/seework/ArtkShell";
import { SwChangesInspector } from "../src/seework/ChangesInspector";
import { lastRunText, SchedulesPanel } from "../src/seework/SchedulesPanel";
import type { ShellProps } from "../src/seework/Shell";
import { L } from "../src/seework/strings";
import { projectKey } from "../src/sidebarModel";
import { unkeptScheduled } from "../src/titles";
import type { ChangesInfo } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const noop = () => {};
const session = (n: number, over: Partial<SessionInfo> = {}) =>
  ({
    id: `s${n}`, cwd: `D:\\p${n}`, engine: "codex", status: "idle", createdAt: n, lastActivity: n, approvalMode: "ask",
    usage: { inputTokens: 1200, outputTokens: 30, cacheReadTokens: 500, costUsd: 0 },
    workspace: { mode: "worktree", originalDir: `D:\\p${n}`, state: "active", branch: `kecode/b${n}`, worktreePath: `D:\\w${n}` }, ...over,
  }) as unknown as SessionInfo;
const shellProps = (over: Partial<ShellProps> = {}): ShellProps => ({
  page: "overview", onPage: noop, canBack: false, canForward: false, onBack: noop, onForward: noop, sessions: [], activeId: null, titleOf: () => "t",
  sessionPreferences: {}, projectPreferences: {}, onSessionPreference: noop, onProjectPreference: noop, onProjectSettings: noop, onSelectSession: noop,
  onNewChat: noop, onNewProject: noop, onNewSessionIn: noop, onDeleteSession: noop, theme: "dark", onTheme: noop, notices: [], children: null, ...over,
});
/** النص الظاهر بس، بدون الوسوم ولا أسماء الأيقونات */
const visible = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("ARTK1: لوحة البيئة", () => {
  const panels = () => [
    renderToStaticMarkup(createElement(ArtkInspector, { session: session(1), onClose: noop, slotRef: noop })),
    renderToStaticMarkup(createElement(SwChangesInspector, { session: session(1), changes: { files: [], loading: false } as unknown as ChangesInfo, loading: false, onClose: noop, docked: true })),
    renderToStaticMarkup(createElement(ArtkPageInspector, { ...shellProps({ page: "tasks", sessions: [session(1), session(2)] }), onClose: noop })),
    renderToStaticMarkup(createElement(ArtkPageInspector, { ...shellProps({ sessions: [session(1), session(2)] }), active: session(1), onClose: noop })),
  ];

  it("العناوين عربية في الواجهة العربية، وإنجليزية في الإنجليزية", () => {
    stubLang("ar");
    const ar = panels();
    for (const html of ar) {
      expect(visible(html)).toMatch(/البيئة|التعديلات/);
      expect(visible(html)).not.toMatch(/\b(Environment|Workspace|Branch|Mode|Engine|Model|usage|Input|Output|Cache|Cost|tok|Board|Total|tasks|status|Project|worktrees|worktree|merged|active|activity|changes|files?|error)\b/);
    }
    expect(visible(ar[0]!)).toContain("نسخة مستقلة");
    stubLang("en");
    for (const html of panels()) expect(visible(html)).toMatch(/Environment|Changes 0 files/);
  });
});

describe("ARTK1: آخر المشاريع", () => {
  const sidebar = (over: Partial<ShellProps>) => renderToStaticMarkup(createElement(ArtkSidebar, { ...shellProps(over), onSearch: noop }));
  const sessions = [1, 2, 3, 4, 5, 6, 7].map((n) => session(n));

  it("بدون شي مثبّت: أحدث 5 مشاريع", () => {
    stubLang("en");
    const html = sidebar({ sessions });
    expect(html).toContain(`aria-label="${L.recentProjects}"`);
    const names = [...visible(html).matchAll(/\bp\d\b/g)].map((m) => m[0]);
    expect([...new Set(names)]).toEqual(["p7", "p6", "p5", "p4", "p3"]);
  });

  it("تختفي لو فيه مشروع أو محادثة مثبّتة، أو ما فيه مشاريع", () => {
    stubLang("en");
    for (const over of [
      { sessions, projectPreferences: { [projectKey("D:\\p1")]: { pinned: true } } },
      { sessions, sessionPreferences: { s2: { pinned: true } } },
      { sessions: [] },
    ]) expect(sidebar(over)).not.toContain(L.recentProjects);
  });
});

describe("تنظيف المهام المجدولة", () => {
  const schedule: TaskSchedule = { id: "x", title: "Deps", engine: "codex", approvalMode: "partial", lang: "en", time: "02:00", days: [1], createdAt: 1 };

  it("النموذج فيه خيار الاحتفاظ، ومبدئياً تبقى كلها", () => {
    stubLang("en");
    const html = renderToStaticMarkup(createElement(SchedulesPanel, { projects: [{ key: "p", name: "p", sessionId: "s" }], engines: ["codex"], creating: true, off: false, send: noop, onOpenSession: noop, onCloseForm: noop }));
    expect(html).toContain(`<option value="0" selected="">${L.scheduleKeepAll}</option>`);
    expect(html).toContain(L.scheduleKeepLast(10));
    expect(html).toContain(L.scheduleKeepHint);
  });

  it("سطر آخر مرة يذكر كم انحذف", () => {
    stubLang("en");
    expect(lastRunText({ ...schedule, last: { at: 1, result: "started", cleaned: 2 } })!.text).toContain("2 old chats deleted");
    expect(lastRunText({ ...schedule, last: { at: 1, result: "started" } })!.text).not.toContain("deleted");
  });

  it("المثبّتة والمسمّاة يتبلّغ عنها الخادم، وبس لو من جدولة وما يدري عنها", () => {
    const list = [
      session(1, { schedule: { id: "x" } }), session(2, { schedule: { id: "x" } }), session(3, { schedule: { id: "x", kept: true } }), session(4), session(5, { schedule: { id: "x" } }),
    ];
    const pinned = { pinned: true };
    expect(unkeptScheduled(list, { s1: pinned, s2: { name: "مهمة" }, s3: pinned, s4: pinned })).toEqual(["s1", "s2"]);
  });
});
