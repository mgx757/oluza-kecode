import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@kecode/shared";
import { emptyUsage } from "@kecode/shared";
import { COMING_SOON, ComingSoon, serverCheckStatus } from "../src/PageParts";
import { filterSearch, searchItems } from "../src/searchModel";
import { Shell, initialCollapsed } from "../src/Shell";
import { groupProjects } from "../src/sidebarModel";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

const shell = (over: Partial<Parameters<typeof Shell>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(Shell, { route: { page: "workspace", tab: "parallel" }, onNavigate: () => {}, crumbs: ["kecode", "مساحة العمل"], projects: [], projectKey: null, onSelectProject: () => {}, connected: true, waiting: 0, onSearch: () => {}, children: createElement("p", null, "x"), ...over }),
  );

describe("الهيكل: القائمة والشريط العلوي", () => {
  it("الأقسام العشرة في ثلاث مجموعات بعناوينها العربية، وبدون ما يبان شي بالإنجليزي كعنوان قسم", () => {
    const html = shell();
    for (const g of ["العمل", "الكود", "النظام"]) expect(html).toContain(`aria-label="${g}"`);
    const items = [...html.matchAll(/data-nav="(\w+)"/g)].map((m) => m[1]);
    expect(items).toEqual(["overview", "projects", "workspace", "chats", "tasks", "review", "brain", "agents", "activity", "settings"]);
    for (const label of ["نظرة عامة", "المشاريع", "مساحة العمل", "المحادثات", "المهام", "المراجعة وGit", "عقل المشروع", "الوكلاء", "النشاط", "الإعدادات"]) expect(html).toContain(label);
  });

  it("الصفحة الحالية فقط aria-current، وتتغير مع المسار", () => {
    const cur = (route: Parameters<typeof Shell>[0]["route"]) => [...shell({ route }).matchAll(/data-nav="(\w+)"[^>]*aria-current="page"/g)].map((m) => m[1]);
    expect(cur({ page: "review" })).toEqual(["review"]);
    expect(cur({ page: "settings" })).toEqual(["settings"]);
  });

  it("الشريط العلوي: المسار، والبحث بـ Ctrl K، واختيار المشروع", () => {
    const html = shell();
    expect(html).toContain('aria-label="المسار"');
    expect(html).toContain('aria-current="page"><span title="مساحة العمل">');
    expect(html).toMatch(/aria-keyshortcuts="Control\+K Meta\+K"/);
    expect(html).toContain('aria-label="المشروع الحالي"');
  });

  it("شارة «تنتظر قرارك» على مساحة العمل بس لما يكون فيه شي ينتظر", () => {
    expect(shell({ waiting: 0 })).not.toContain("nav-count");
    expect(shell({ waiting: 3 })).toMatch(/<b class="nav-count" aria-label="3 تنتظر قرارك">3<\/b>/);
  });

  it("اختيار المشروع يعرض المشاريع المتاحة", () => {
    const s = (id: string, dir: string): SessionInfo => ({ id, cwd: dir, workspace: { mode: "direct", originalDir: dir, git: false }, engine: "claude-code", status: "idle", usage: emptyUsage(), createdAt: 1, lastActivity: 1 });
    const projects = groupProjects([s("a", "C:\\p\\alpha"), s("b", "C:\\p\\beta")]);
    const html = shell({ projects, projectKey: projects[0].key });
    expect(html).toContain("<option");
    expect(html).toMatch(/<option value="[^"]+" selected="">/);
  });
});

describe("الهيكل: حالة الطي", () => {
  it("المحفوظ يغلب، وبدونه تنطوي القائمة في الشاشة الضيقة بس", () => {
    expect(initialCollapsed("1", false)).toBe(true);
    expect(initialCollapsed("0", true)).toBe(false);
    expect(initialCollapsed(null, true)).toBe(true);
    expect(initialCollapsed(null, false)).toBe(false);
  });
  it("الشكل المبدئي مفتوح (لا يوجد localStorage في الاختبار)", () => {
    expect(shell()).toContain('data-collapsed="false"');
    expect(shell()).toContain('aria-expanded="true"');
  });
});

describe("RTL في الهيكل", () => {
  it("الوثيقة عربية RTL", () => {
    expect(read("../index.html")).toMatch(/<html[^>]*lang="ar"[^>]*dir="rtl"/);
  });
  it("أنماط الهيكل بخصائص منطقية فقط: لا left/right ولا margin/padding-left/right", () => {
    const css = read("../src/shell.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const bad = css.split("\n").filter((l) => /(^|[\s{;])(left|right)\s*:|(margin|padding|border)-(left|right)|text-align\s*:\s*(left|right)|float\s*:\s*(left|right)/.test(l));
    expect(bad).toEqual([]);
  });
  it("الكود والمسارات معزولة LTR داخل الواجهة: اسم المشروع bdi dir=ltr", () => {
    const sess = { id: "a", cwd: "C:\\p\\alpha", workspace: { mode: "direct", originalDir: "C:\\p\\alpha", git: false }, engine: "claude-code", status: "idle", usage: emptyUsage(), createdAt: 1, lastActivity: 1 } as SessionInfo;
    const [p] = groupProjects([sess]);
    expect(shell({ projects: [p], projectKey: p.key })).toContain('<bdi dir="ltr" class="mono">alpha</bdi>');
  });
});

describe("الصفحات الفاضية «قريباً»", () => {
  it("نظرة عامة والمهام وعقل المشروع والنشاط: نفس تصميم الحالة الفاضية", () => {
    for (const page of ["overview", "tasks", "brain", "activity"] as const) {
      const c = COMING_SOON[page];
      const html = renderToStaticMarkup(createElement(ComingSoon, { page, ...c }));
      expect(html).toContain('class="empty"');
      expect(html).toContain("<h2>قريباً</h2>");
      expect(html).toContain(`data-page="${page}"`);
    }
  });
});

describe("البحث السريع", () => {
  const s = (id: string, dir: string): SessionInfo => ({ id, cwd: dir, workspace: { mode: "direct", originalDir: dir, git: false }, engine: "claude-code", status: "idle", usage: emptyUsage(), createdAt: 1, lastActivity: 1 });
  const items = searchItems([s("s1", "C:\\p\\alpha"), s("s2", "C:\\p\\beta")], (x) => (x.id === "s1" ? "إصلاح الدخول" : "ثيم داكن"));
  it("فاضي: الأقسام بس", () => {
    expect(filterSearch(items, "").every((i) => i.kind === "page")).toBe(true);
  });
  it("يلقى قسماً ومشروعاً وجلسة، والتطابق من البداية أولاً", () => {
    expect(filterSearch(items, "المراجعة")[0]).toMatchObject({ kind: "page", route: { page: "review" } });
    expect(filterSearch(items, "alp")[0]).toMatchObject({ kind: "project", sessionId: "s1" });
    expect(filterSearch(items, "الدخول")[0]).toMatchObject({ kind: "session", sessionId: "s1" });
    expect(filterSearch(items, "zzzz")).toEqual([]);
  });
});

describe("تحقق من الخادم", () => {
  it("غير متصل = خطأ، وأثناء الفحص = تحذير، وإلا نجاح", () => {
    expect(serverCheckStatus({ connected: false, checking: false }).tone).toBe("danger");
    expect(serverCheckStatus({ connected: true, checking: true }).tone).toBe("warning");
    expect(serverCheckStatus({ connected: true, checking: false, checkedAt: Date.now() })).toMatchObject({ tone: "success" });
  });
});
