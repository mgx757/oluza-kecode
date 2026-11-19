import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@kecode/shared";
import { emptyUsage } from "@kecode/shared";
import { NotificationList } from "../src/Notifications";
import { Shell } from "../src/Shell";
import { DEFAULT_NOTIF_TYPES, badgeText, bellLabel, buildNotifications, loadRead, saveRead, tabItems, unreadCount, withRead, type BuildInput, type Notif } from "../src/notificationsModel";
import type { FeedItem } from "../src/useServer";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const sess = (id: string, status: SessionInfo["status"] = "idle"): SessionInfo => ({ id, cwd: `C:\\p\\${id}`, workspace: { mode: "direct", originalDir: `C:\\p\\${id}`, git: false }, engine: "claude-code", status, usage: emptyUsage(), createdAt: 1, lastActivity: 1 });
const reqItem = (key: string, state: "pending" | "approved" = "pending"): FeedItem => ({ kind: "request", key, request: { id: key, tool: "PowerShell", input: { command: "ls" } }, state });
const input = (over: Partial<BuildInput> = {}): BuildInput => ({ sessions: [], feeds: {}, lost: {}, rows: [], projects: {}, titleOf: (s) => `جلسة ${s.id}`, seenAt: () => 1000, types: DEFAULT_NOTIF_TYPES, projectOf: (s) => s.id, ...over });
const rec = (type: string, extra: Record<string, unknown> = {}, at = 5000) => ({ id: `${type}${at}`, rec: { at, type, ...extra } });

const shell = (over: Partial<Parameters<typeof Shell>[0]> = {}) =>
  renderToStaticMarkup(createElement(Shell, { route: { page: "workspace", tab: "parallel" }, onNavigate: () => {}, crumbs: ["kecode", "مساحة العمل"], connected: true, waiting: 0, onSearch: () => {}, children: createElement("p", null, "x"), ...over }));

describe("الشريط العلوي: بدون مبدّل مشروع", () => {
  it("لا مبدّل ولا «اختر مشروعاً» ولا نقطة اتصال دائمة", () => {
    const html = shell();
    expect(html).not.toMatch(/اختر مشروعاً|switcher|المشروع الحالي/);
    expect(html).not.toMatch(/class="connection|متصل بالخادم/);
  });
});

describe("شريط الانقطاع", () => {
  it("متصل: لا شريط. منقطع: شريط role=status بالنص وزر «إعادة الاتصال»", () => {
    expect(shell({ connected: true })).not.toContain("conn-banner");
    const html = shell({ connected: false });
    expect(html).toMatch(/class="conn-banner" role="status"/);
    expect(html).toContain("انقطع الاتصال بالخادم — جارٍ إعادة المحاولة…");
    expect(html).toContain("إعادة الاتصال");
  });
  it("CSS: مطلق الموضع تحت الشريط (بدون إزاحة للصفحة)، 13px بألوان --danger", () => {
    const css = read("../src/shell.css");
    expect(css).toMatch(/\.conn-banner \{ position: absolute;[^}]*inset-block-start: 100%/);
    expect(css).toMatch(/\.conn-banner \{[^}]*var\(--danger-bg\)[^}]*color: var\(--danger\)[^}]*font-size: 13px/);
  });
  it("الزر يستدعي onReconnect (الخادم يلغي مهلة الانتظار ويحاول فوراً)", () => {
    expect(read("../src/Shell.tsx")).toMatch(/onClick=\{props\.onReconnect\}/);
    expect(read("../src/useServer.ts")).toMatch(/reconnectRef\.current = \(\) => \{[^}]*clearTimeout\(retry\)[^}]*void connect\(\)/);
  });
});

describe("جرس التنبيهات: الزر", () => {
  it("آخر عنصر بعد الإعدادات، aria-label بالعدد وhaspopup=dialog وexpanded=false", () => {
    const items: Notif[] = buildNotifications(input({ sessions: [sess("a", "awaiting-approval")] }));
    const html = shell({ notifs: { items, read: [], onMarkRead: () => {}, onOpen: () => {}, onHistory: () => {} } });
    expect(html).toMatch(/class="icon-btn notif-btn" aria-label="التنبيهات \(1 غير مقروءة\)" aria-haspopup="dialog" aria-expanded="false"/);
    expect(html.indexOf('aria-label="الإعدادات" title')).toBeLessThan(html.indexOf("notif-btn"));
    expect(html.indexOf("notif-btn")).toBeGreaterThan(html.indexOf('class="search-trigger"'));
    expect(html).not.toContain("notif-pop");
  });
  it("العدّاد: بدون شارة عند الصفر، و«9+» عند الزيادة، وحلقة 2px من --bg-1", () => {
    expect(shell()).not.toContain("notif-badge");
    expect(badgeText(3)).toBe("3");
    expect(badgeText(9)).toBe("9");
    expect(badgeText(10)).toBe("9+");
    expect(bellLabel(0)).toBe("التنبيهات (0 غير مقروءة)");
    const css = read("../src/shell.css");
    expect(css).toMatch(/\.notif-badge \{[^}]*background: var\(--danger\)[^}]*box-shadow: 0 0 0 2px var\(--bg-1\)/);
  });
  it("النافذة: 360px، حد أقصى 70vh، زوايا 14px، --bg-1 وحد 1px و--shadow-2، 160ms", () => {
    const css = read("../src/shell.css");
    expect(css).toMatch(/\.notif-pop \{[^}]*width: 360px[^}]*max-height: 70vh[^}]*background: var\(--bg-1\)[^}]*border: 1px solid var\(--border\)[^}]*border-radius: 14px[^}]*box-shadow: var\(--shadow-2\)/);
    expect(css).toMatch(/\.notif-pop \{[^}]*animation: notif-in 160ms/);
    expect(css).toMatch(/\.notif-pop \{[^}]*inset-inline-end: 0/);
  });
  it("الوصول: role=dialog، حبس التركيز، Esc، والنقر خارجها", () => {
    const src = read("../src/Notifications.tsx");
    expect(src).toMatch(/role="dialog"/);
    expect(src).toMatch(/e\.key === "Escape"/);
    expect(src).toMatch(/e\.key === "Tab"/);
    expect(src).toMatch(/addEventListener\("pointerdown"/);
  });
});

describe("النافذة: التبويبات والعناصر", () => {
  const list = (items: Notif[], tab: "action" | "all" = "all", readIds: string[] = []) =>
    renderToStaticMarkup(createElement(NotificationList, { items, read: readIds, onMarkRead: () => {}, onOpen: () => {}, onHistory: () => {}, tab, onTab: () => {}, panelId: "p", now: 6000 }));
  const items = buildNotifications(
    input({ sessions: [sess("a", "awaiting-approval")], feeds: { a: [reqItem("r1")] }, rows: [rec("task-status", { to: "done", title: "إصلاح", sessionId: "a", project: "C:\\p\\a" })] }),
  );

  it("تبويبان role=tab داخل tablist، وإجراءات الرأس والسجل", () => {
    const html = list(items);
    expect(html).toContain('role="tablist"');
    expect([...html.matchAll(/role="tab"/g)]).toHaveLength(2);
    expect(html).toContain("تحتاج إجراء");
    expect(html).toContain("الكل");
    expect(html).toContain("تعليم الكل كمقروء");
    expect(html).toMatch(/href="#\/activity"[^>]*>عرض السجل/);
  });
  it("حالات فاضية لكل تبويب", () => {
    expect(list([], "action")).toContain("ما فيه شي ينتظرك");
    expect(list([], "all")).toContain("لا توجد تنبيهات");
  });
  it("العنصر: عنوان، شارة المشروع والجلسة، الوقت النسبي، ونقطة غير مقروء تختفي بعد القراءة", () => {
    const done = items.find((n) => n.type === "task-done")!;
    const html = list([done]);
    expect(html).toContain("قبل لحظات");
    expect(html).toContain('data-unread="true"');
    expect(html).toContain("notif-dot");
    expect(html).toContain('class="notif-chip mono">a</bdi>');
    const after = list([done], "all", [done.id]);
    expect(after).toContain('data-unread="false"');
    expect(after).not.toContain("notif-dot");
  });
});

describe("المصدر: تحتاج إجراء مقابل الكل", () => {
  it("الطلبات المعلّقة والأسئلة في «تحتاج إجراء»؛ السجل في «الكل» فقط", () => {
    const q: FeedItem = { kind: "question", key: "q1", questions: [], state: "pending" };
    const items = buildNotifications(
      input({
        sessions: [sess("a", "awaiting-approval")],
        feeds: { a: [reqItem("r1"), q] },
        rows: [rec("task-status", { to: "failed", title: "ت" }), rec("merge-done", { target: "main" }, 5100), rec("review-pr", { result: "opened", base: "main" }, 5200), rec("schedule-run", { result: "failed" }, 5300), rec("task-status", { to: "running" }, 5400)],
        engines: [{ engine: "codex", state: "needs-login" } as never, { engine: "claude-code", state: "ready" } as never],
      }),
    );
    expect(tabItems(items, "action").map((n) => n.type).sort()).toEqual(["permission", "question"]);
    const all = items.map((n) => n.type).sort();
    expect(all).toEqual(["engine", "merge", "permission", "pr", "question", "schedule", "task-failed"]);
  });
  it("الطلب يبقى حتى يُحسم: القراءة لا تزيله، وحسمه (state ≠ pending) أو انتهاء الجلسة يزيله", () => {
    const pending = input({ sessions: [sess("a", "awaiting-approval")], feeds: { a: [reqItem("r1")] } });
    const [n] = buildNotifications(pending);
    expect(unreadCount([n], [])).toBe(1);
    // قُرئ: يبقى في التبويب، لكن العدّاد صفر
    expect(unreadCount([n], [n.id])).toBe(0);
    expect(tabItems(buildNotifications(pending), "action")).toHaveLength(1);
    // حُسم
    expect(tabItems(buildNotifications(input({ sessions: [sess("a", "running")], feeds: { a: [reqItem("r1", "approved")] } })), "action")).toHaveLength(0);
    // جلسة منقطعة
    expect(buildNotifications({ ...pending, lost: { a: true } })).toHaveLength(0);
  });
  it("جلسة تنتظر وسجلها ما انحمّل = إشعار واحد", () => {
    expect(buildNotifications(input({ sessions: [sess("a", "awaiting-answer")] })).map((n) => n.type)).toEqual(["question"]);
  });
  it("إعدادات الأنواع تخفي النوع المعطّل", () => {
    const base = input({ sessions: [sess("a", "awaiting-approval")], feeds: { a: [reqItem("r1")] }, rows: [rec("merge-done", { target: "main" })] });
    expect(buildNotifications({ ...base, types: { ...DEFAULT_NOTIF_TYPES, approvals: false } }).map((n) => n.type)).toEqual(["merge"]);
    expect(buildNotifications({ ...base, types: { ...DEFAULT_NOTIF_TYPES, merge: false } }).map((n) => n.type)).toEqual(["permission"]);
  });
  it("الحدث الحي المكرر (نفس الوقت والنوع) يظهر مرة واحدة", () => {
    const r = rec("merge-done", { target: "main" });
    expect(buildNotifications(input({ rows: [{ id: "live-1", rec: r.rec }, r] }))).toHaveLength(1);
  });
});

describe("التوجيه عند الضغط", () => {
  it("الطلب → مساحة العمل مع فتح جلسته؛ المراجعة → #/review/<جلسة>؛ المهام → #/tasks؛ المحرّك → الإعدادات", () => {
    const items = buildNotifications(
      input({
        sessions: [sess("a", "awaiting-approval")],
        feeds: { a: [reqItem("r1")] },
        rows: [rec("task-status", { to: "review", sessionId: "s9" }, 5100), rec("task-status", { to: "done", title: "x" }, 5200), rec("merge-conflicts", { target: "main", sessionId: "s9" }, 5300), rec("schedule-run", { result: "failed" }, 5400)],
        engines: [{ engine: "codex", state: "needs-api-key" } as never],
      }),
    );
    const by = (t: string) => items.find((n) => n.type === t)!;
    expect(by("permission")).toMatchObject({ sessionId: "a", route: { page: "workspace", tab: "parallel" } });
    expect(by("task-review").route).toEqual({ page: "review", session: "s9" });
    expect(by("task-done").route).toEqual({ page: "tasks" });
    expect(by("merge").route).toEqual({ page: "review", session: "s9" });
    expect(by("schedule").route).toEqual({ page: "tasks" });
    expect(by("engine").route).toEqual({ page: "settings" });
  });
  it("الضغط يعلّم مقروءاً ثم يفتح الهدف (الجرس + التطبيق)", () => {
    expect(read("../src/Notifications.tsx")).toMatch(/props\.onMarkRead\(\[n\.id\]\);\s*close\(false\);\s*props\.onOpen\(n\)/);
    expect(read("../src/App.tsx")).toMatch(/if \(n\.sessionId\) openSession\(n\.sessionId\);\s*else navigate\(n\.route\)/);
  });
});

describe("حالة المقروء", () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };
  it("تُحفظ وتُسترجع، ويُقتصر على آخر 500", () => {
    const st = mem();
    expect(loadRead(st)).toEqual([]);
    saveRead(["a", "b"], st);
    expect(loadRead(st)).toEqual(["a", "b"]);
    expect(withRead(["a"], ["a", "c"])).toEqual(["a", "c"]);
    expect(withRead(["a"], ["a"])).toEqual(["a"]);
    expect(withRead([], Array.from({ length: 600 }, (_, i) => String(i)))).toHaveLength(500);
  });
  it("التخزين المعطّل لا يرمي خطأ", () => {
    const bad = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); } };
    expect(loadRead(bad)).toEqual([]);
    expect(() => saveRead(["a"], bad)).not.toThrow();
    expect(loadRead(undefined)).toEqual([]);
  });
});

describe("إعدادات «التنبيهات»", () => {
  it("قسم الإعدادات يعرض مفتاحاً لكل نوع", () => {
    const src = read("../src/Settings.tsx");
    expect(src).toMatch(/NOTIF_GROUPS\.map/);
    expect(read("../src/useAlerts.ts")).toMatch(/t\.questions : t\.approvals/);
  });
});
