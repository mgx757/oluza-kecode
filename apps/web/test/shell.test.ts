import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@kecode/shared";
import { emptyUsage } from "@kecode/shared";
import { COMING_SOON, ComingSoon, serverCheckStatus } from "../src/PageParts";
import { filterSearch, searchItems } from "../src/searchModel";
import { groupProjects } from "../src/sidebarModel";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("RTL في الهيكل", () => {
  it("الوثيقة عربية RTL", () => {
    expect(read("../index.html")).toMatch(/<html[^>]*lang="ar"[^>]*dir="rtl"/);
  });
  it("أنماط الهيكل بخصائص منطقية فقط: لا left/right ولا margin/padding-left/right", () => {
    const css = read("../src/shell.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const bad = css.split("\n").filter((l) => /(^|[\s{;])(left|right)\s*:|(margin|padding|border)-(left|right)|text-align\s*:\s*(left|right)|float\s*:\s*(left|right)/.test(l));
    expect(bad).toEqual([]);
  });
});

describe("الصفحات الفاضية «قريباً»", () => {
  it("نظرة عامة: نفس تصميم الحالة الفاضية", () => {
    for (const page of ["overview"] as const) {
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
