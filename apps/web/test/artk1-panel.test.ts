import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo, TaskSchedule } from "@seework/shared";
import { Artk2Shell } from "../src/seework/Artk2Shell";
import { ArtkInspector, ArtkPageInspector, ArtkQuickSearch, ArtkSidebar } from "../src/seework/ArtkShell";
import { SwChangesInspector } from "../src/seework/ChangesInspector";
import { lastRunText, ScheduleForm, SchedulesPanel } from "../src/seework/SchedulesPanel";
import type { ShellProps } from "../src/seework/Shell";
import { usageRows } from "../src/seework/ChatUsage";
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
    workspace: { mode: "worktree", originalDir: `D:\\p${n}`, state: "active", branch: `seework/b${n}`, worktreePath: `D:\\w${n}` }, ...over,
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
    renderToStaticMarkup(createElement(SwChangesInspector, { session: session(1), changes: { files: [{ path: "a.ts", before: "a", after: "b" }] } as unknown as ChangesInfo, loading: false, onClose: noop, docked: true })),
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
    stubLang("en");
    for (const html of panels()) expect(visible(html)).toMatch(/Environment|Changes 1 file/);
  });

  it("الاستهلاك في زر «!» داخل المحادثة، مو في اللوحة؛ وما يطلع قبل أول استهلاك", () => {
    stubLang("ar");
    const cells = (s: SessionInfo) => usageRows(s)?.map((r) => [r.label, r.value]);
    expect(cells(session(1))).toEqual([["الإدخال", "1.2k"], ["الإخراج", "30"], ["الكاش", "500"], ["التكلفة", "$0.00"]]);
    expect(visible(panels()[0]!)).not.toContain("التكلفة");
    // محرّك ما يبلّغ عن التكلفة
    expect(cells(session(2, { usage: { inputTokens: 5, outputTokens: 0, cacheReadTokens: 0 } } as unknown as Partial<SessionInfo>))!.map((c) => c[1])).toEqual(["5", "0", "0", "—"]);
    for (const usage of [undefined, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0 }]) {
      expect(cells(session(2, { usage } as unknown as Partial<SessionInfo>))).toBeUndefined();
    }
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
    const html = renderToStaticMarkup(createElement(ScheduleForm, { schedule, projects: [{ key: "p", name: "p", sessionId: "s" }], engines: ["codex"], send: noop, onClose: noop }));
    expect(html).toContain(`<option value="0" selected="">${L.scheduleKeepAll}</option>`);
    expect(html).toContain(L.scheduleKeepLast(10));
    expect(html).toContain(L.scheduleKeepHint);
  });

  it("الجديد يبدأ تذكير لمرة وحدة: وقت وتاريخ بس، بدون محرّك ولا موافقات", () => {
    stubLang("en");
    const p = { key: "p", name: "p", sessionId: "s" };
    const html = renderToStaticMarkup(createElement(SchedulesPanel, { projects: [p], engines: [], creating: true, off: false, send: noop, onOpenSession: noop, onCloseForm: noop }));
    for (const t of [L.reminderHint, 'type="time"', 'type="date"', L.scheduleKindAgent, L.scheduleRepeats]) expect(html).toContain(t);
    for (const t of [L.linkEngine, L.linkApproval, L.scheduleKeepHint, L.scheduleLimitHint, L.scheduleDays]) expect(html).not.toContain(t);
    const rows = renderToStaticMarkup(createElement(SchedulesPanel, { projects: [{ ...p, info: { dir: "C:/p", schedules: [{ ...schedule, remind: true, days: [], date: "2026-12-27" }] } }], engines: [], creating: false, off: false, send: noop, onOpenSession: noop, onCloseForm: noop }));
    expect(rows).toContain("Sun, Dec 27");
    expect(rows).toContain(L.scheduleKindRemind);
    expect(rows).not.toContain("Codex");
    expect(lastRunText({ ...schedule, last: { at: 1, result: "reminded" } })!.text).toContain("Last shown");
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

describe("نافذة البحث", () => {
  it("لكل محادثة زر ⋯ باسمها، ومو للمشاريع ولا الصفحات", () => {
    stubLang("ar");
    const chats = [session(1), session(2)];
    const props = shellProps({ sessions: chats, titleOf: (s: SessionInfo) => `م-${s.id}` });
    const html = renderToStaticMarkup(createElement(ArtkQuickSearch, { ...props, onClose: () => {} }));
    expect(html.match(/aria-haspopup="menu"/g)).toHaveLength(2);
    for (const s of chats) expect(html).toContain(`aria-label="${L.optionsFor(`م-${s.id}`)}"`);
  });

  it("أسماء الصفحات بلغة الواجهة", () => {
    stubLang("en");
    const html = renderToStaticMarkup(createElement(ArtkQuickSearch, { ...shellProps(), onClose: () => {} }));
    expect(html).toContain("Settings");
    expect(html).not.toMatch(/[\u0600-\u06ff]/);
  });
});

describe("ARTK2: الشريط العائم", () => {
  it("«كل المحادثات» والبحث أول زر فيه، فوق «المحادثات»، ومو في الشريط العلوي", () => {
    stubLang("ar");
    const html = renderToStaticMarkup(createElement(Artk2Shell, shellProps({ sessions: [session(1)] })));
    const at = html.indexOf("data-artk2-dock");
    expect(at).toBeGreaterThan(-1);
    const names = [...html.slice(at).matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
    expect(names.slice(0, 2)).toEqual([L.allChats, L.chats]);
    // الصفحة المفتوحة أيقونة مثل الباقي، بدون اسمها بالطول
    expect(html.slice(at)).not.toContain("writing-mode");
    expect(html.slice(0, at)).not.toContain(`aria-label="${L.allChats}"`);
    expect(html.match(/data-artk2-search/g)).toHaveLength(1);
  });

  it("الاستهلاك فوق «المزيد» مباشرة، والطرفية ولوحة البيئة في الشريط العلوي قبل التنبيهات", () => {
    stubLang("ar");
    const chatTools = { changes: false, terminal: true, onChanges: () => {}, onTerminal: () => {}, terminalDisabled: null };
    const html = renderToStaticMarkup(createElement(Artk2Shell, shellProps({ sessions: [session(1)], chatTools })));
    const at = html.indexOf("data-artk2-dock");
    const names = (part: string) => [...part.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
    expect(names(html.slice(at)).slice(-3)).toEqual([L.settings, L.envUsage, L.more]);
    expect(names(html.slice(at))).not.toContain(L.terminal);
    const top = names(html.slice(0, at));
    expect(top.slice(top.indexOf(L.terminal), top.indexOf(L.terminal) + 2)).toEqual([L.terminal, L.environmentPanel]);
    expect(top.indexOf(L.environmentPanel)).toBe(top.findIndex((n) => n!.includes(L.notifications)) - 1);
    // بدون محادثة ما لها فايدة
    const page = renderToStaticMarkup(createElement(Artk2Shell, shellProps({ sessions: [session(1)] })));
    expect(page).not.toContain("data-artk2-tools");
  });
});
