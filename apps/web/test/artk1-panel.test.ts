import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo, TaskSchedule } from "@seework/shared";
import { Artk2Shell } from "../src/seework/Artk2Shell";
import { fileTree, PANEL_PAGES, sidePanelStore } from "../src/sidePanelStore";
import { PanelHome, pagesFor } from "../src/SidePanel";
import { ArtkPageInspector, ArtkShell, ArtkSidebar } from "../src/seework/ArtkShell";
import { ArtkInspector } from "../src/seework/ArtkPanel";
import { ArtkQuickSearch } from "../src/seework/ArtkQuickSearch";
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
const TERMINAL = { open: false, off: null, toggle: () => {} };
const session = (n: number, over: Partial<SessionInfo> = {}) =>
  ({
    id: `s${n}`, cwd: `D:\\p${n}`, engine: "codex", status: "idle", createdAt: n, lastActivity: n, approvalMode: "partial",
    usage: { inputTokens: 1200, outputTokens: 30, cacheReadTokens: 500, costUsd: 0 },
    workspace: { mode: "worktree", originalDir: `D:\\p${n}`, state: "active", branch: `seework/b${n}`, worktreePath: `D:\\w${n}` }, ...over,
  }) as unknown as SessionInfo;
const shellProps = (over: Partial<ShellProps> = {}): ShellProps => ({
  page: "overview", onPage: noop, canBack: false, canForward: false, onBack: noop, onForward: noop, sessions: [], activeId: null, titleOf: () => "t",
  sessionPreferences: {}, projectPreferences: {}, onSessionPreference: noop, onProjectPreference: noop, onProjectSettings: noop, onSelectSession: noop,
  onNewChat: noop, onNewProject: noop, onNewSessionIn: noop, onDeleteSession: noop, notices: [], children: null, ...over,
});
/** النص الظاهر بس، بدون الوسوم ولا أسماء الأيقونات */
const visible = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("ARTK1: لوحة البيئة", () => {
  const panels = () => [
    renderToStaticMarkup(createElement(ArtkInspector, { page: "home", pages: [...PANEL_PAGES], onClose: noop, slotRef: noop, look: "" })),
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

  it("الاستهلاك في زر داخل المحادثة، مو في اللوحة؛ وما يطلع قبل أول استهلاك", () => {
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

describe("ARTK1: القائمة اليسار", () => {
  it("الرئيسية فيها كل الصفحات بترتيبها، والمفتوحة تبويبات تنقفل", () => {
    stubLang("en");
    sidePanelStore.close("browser");
    sidePanelStore.open("diff");
    sidePanelStore.open("files");
    sidePanelStore.open("diff");
    expect(sidePanelStore.get()).toEqual({ tabs: ["diff", "files"], active: "diff" });
    // «+» يفتح الرئيسية في تبويب جديد، والصفحة المختارة منها تاخذ مكانه
    sidePanelStore.open("home");
    expect(sidePanelStore.get()).toEqual({ tabs: ["diff", "files", "home"], active: "home" });
    sidePanelStore.open("device");
    expect(sidePanelStore.get()).toEqual({ tabs: ["diff", "files", "device"], active: "device" });
    // المفتوحة من قبل: ننتقل لها، وتبويب الرئيسية ينقفل
    sidePanelStore.open("home");
    sidePanelStore.open("diff");
    expect(sidePanelStore.get()).toEqual({ tabs: ["diff", "files", "device"], active: "diff" });
    sidePanelStore.close("device");
    const html = renderToStaticMarkup(createElement(ArtkInspector, { page: "home", pages: [...PANEL_PAGES], onClose: noop, slotRef: noop, look: "" }));
    const list = visible(html.slice(html.indexOf("sp-home")));
    const at = ["Environment", "Browser", "Files", "Diff", "Pull request", "Linked pull requests", "Device"].map((t) => list.indexOf(t));
    expect(at.every((x) => x >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(html).toContain('aria-label="Close Files"');
    sidePanelStore.close("diff");
    expect(sidePanelStore.get()).toEqual({ tabs: ["files"], active: "files" });
    sidePanelStore.close("files");
    expect(sidePanelStore.get().active).toBe("home");
  });

  it("صفحة محفوظة ما تنفع لهذي المحادثة: الرئيسية هي المختارة، والعرض ياخذ قيمة الفاصل", () => {
    stubLang("en");
    sidePanelStore.open("browser");
    const html = renderToStaticMarkup(createElement(ArtkInspector, { page: "home", pages: ["env", "files"], onClose: noop, slotRef: noop, look: "" }));
    expect(html).toMatch(/aria-selected="true"[^>]*>[\s\S]*?Home/);
    expect(html).not.toContain('aria-label="Close Home"');
    expect(html).toContain("flex:var(--panel-size, 0 1 300px)");
    sidePanelStore.close("browser");
  });

  it("القائمة نفسها في التصاميم الثلاثة، والهيكل يعطي شكل اللوح بس", () => {
    const read = (f: string) => readFileSync(new URL(`../src/seework/${f}.tsx`, import.meta.url), "utf8");
    for (const f of ["ArtkShell", "Artk2Shell", "Artk3Shell"]) {
      expect(read(f), f).toMatch(/<ArtkPanelScope panel=\{panel\}>/);
      expect(read(f), f).toMatch(/<ArtkPanelDock panel=\{panel\} look=/);
      expect(read(f), f).not.toMatch(/InspectorSlot|envEmpty/);
    }
  });

  it("الرئيسية تعرض كل الصفحات دائماً، واللي ما تنفع للمحادثة مقفولة بسببها", () => {
    stubLang("en");
    const home = (pages: (typeof PANEL_PAGES)[number][]) => renderToStaticMarkup(createElement(PanelHome, { pages }));
    const quick = home(pagesFor({ workspace: { mode: "direct", originalDir: "D:/c", git: false, scratch: true } }, false));
    expect(quick.match(/<li>/g)).toHaveLength(PANEL_PAGES.length);
    expect(quick.match(/aria-disabled="true"/g)).toHaveLength(3);
    expect(quick.match(/Only in project chats/g)).toHaveLength(3);
    const remote = home(pagesFor({ workspace: { mode: "direct", originalDir: "D:/p", git: true } }, true));
    expect(remote.match(/Only on the computer/g)).toHaveLength(2);
    expect(home([...PANEL_PAGES])).not.toContain("aria-disabled");
  });

  it("محادثة بدون مشروع أو من جهاز بعيد: بدون الصفحات اللي ما تنفع لها", () => {
    expect(pagesFor({ workspace: { mode: "direct", originalDir: "D:/c", git: false, scratch: true } }, false)).toEqual(["env", "browser", "files", "device"]);
    expect(pagesFor({ workspace: { mode: "direct", originalDir: "D:/p", git: true } }, true)).toEqual(["env", "files", "diff", "pr", "linked"]);
  });

  it("شجرة الملفات من مساراتها", () => {
    const t = fileTree(["a.md", "src/a.ts", "src/ui/b.ts"]);
    expect([t.files.map((f) => f.path), t.dirs.map((d) => d.name)]).toEqual([["a.md"], ["src"]]);
    expect([t.dirs[0]!.files.map((f) => f.name), t.dirs[0]!.dirs[0]!.files[0]!.path]).toEqual([["a.ts"], "src/ui/b.ts"]);
  });
});

describe("ARTK1: النافذة الضيقة", () => {
  const render = (narrow: boolean) => {
    const mq = (q: string) => ({ matches: narrow && q.includes("1099px"), addEventListener: noop, removeEventListener: noop });
    vi.stubGlobal("window", { matchMedia: mq, addEventListener: noop, removeEventListener: noop, location: { protocol: "http:" } });
    const s = session(1);
    return renderToStaticMarkup(createElement(ArtkShell, shellProps({ page: "chat", sessions: [s], activeId: s.id, chatTools: { changes: true, onChanges: noop, terminal: TERMINAL } })));
  };
  it("لوحة البيئة المفتوحة تخفي القائمة الجانبية تحت 1100px، عشان المحادثة ما تنضغط لعمود ضيق", () => {
    const wide = render(false);
    expect(wide).toContain(`aria-label="${L.unifiedSidebar}"`);
    expect(wide).toContain(`aria-label="${L.environmentPanel}"`);
    const narrow = render(true);
    expect(narrow).not.toContain(`aria-label="${L.unifiedSidebar}"`);
    expect(narrow).toContain(`aria-label="${L.environmentPanel}"`);
    // زر القائمة يبيّن إنها مقفلة، وضغطه يفتحها ويقفل اللوحة
    expect(narrow).toMatch(new RegExp(`aria-label="${L.toggleSidebar}"[^>]*aria-pressed="false"|aria-pressed="false"[^>]*aria-label="${L.toggleSidebar}"`));
  });
});

describe("ARTK1: القائمة اليمين", () => {
  const sidebar = (over: Partial<ShellProps>) => renderToStaticMarkup(createElement(ArtkSidebar, { ...shellProps(over), onSearch: noop }));
  const sessions = [1, 2, 3].map((n) => session(n));

  it("محادثة جديدة، ثم البحث والمشاريع والمهام، ثم المثبتة، ثم المحادثات من الأحدث باسم مشروعها", () => {
    stubLang("en");
    const text = visible(sidebar({ sessions, sessionPreferences: { s2: { pinned: true } }, projectPreferences: { [projectKey("D:\\p1")]: { pinned: true } } })).replace(/\s+/g, " ");
    const at = [L.newChat, L.search, L.projects, L.tasks, L.pinned, L.chats].map((t) => text.indexOf(t));
    expect(at.every((x) => x >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    const list = text.slice(text.indexOf(L.viewAll));
    expect([...list.matchAll(/\bp\d\b/g)].map((m) => m[0])).toEqual(["p3", "p1"]);
  });

  it("بدون مثبّت ما يطلع قسمه", () => {
    stubLang("en");
    expect(visible(sidebar({ sessions }))).not.toContain(L.pinned);
    expect(visible(sidebar({ sessions: [] }))).toContain(L.noChatsYet);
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
    for (const t of [L.linkEngine, L.startsPartial, L.scheduleKeepHint, L.scheduleLimitHint, L.scheduleDays]) expect(html).not.toContain(t);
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

  it("الاستهلاك فوق «المزيد» مباشرة، ولوحة البيئة في الشريط العلوي قبل التنبيهات وقبلها الطرفية، وبدون متصفح ومظهر", () => {
    stubLang("ar");
    const chatTools = { changes: false, onChanges: () => {}, terminal: TERMINAL };
    const html = renderToStaticMarkup(createElement(Artk2Shell, shellProps({ sessions: [session(1)], chatTools })));
    const at = html.indexOf("data-artk2-dock");
    const names = (part: string) => [...part.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
    expect(names(html.slice(at)).slice(-3)).toEqual([L.settings, L.envUsage, L.more]);
    expect(names(html)).not.toContain(L.browser);
    expect(names(html)).not.toContain(L.toggleTheme);
    const top = names(html.slice(0, at));
    expect(top.indexOf(L.environmentPanel)).toBe(top.findIndex((n) => n!.includes(L.notifications)) - 1);
    expect(top.indexOf(L.terminal)).toBe(top.indexOf(L.environmentPanel) - 1);
    // بدون محادثة ما لها فايدة
    const page = renderToStaticMarkup(createElement(Artk2Shell, shellProps({ sessions: [session(1)] })));
    expect(page).not.toContain("data-artk2-tools");
  });
});
