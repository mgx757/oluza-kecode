import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Overview, OverviewAttention, ProjectEntry } from "@seework/shared";
import { hashFor, parseHash } from "../src/nav";
import { Onboarding, OverviewPage } from "../src/Overview";
import { ATTENTION_VIEW, attentionSlice, attentionTarget, greeting, kpiTiles, money, onboardingSteps, showOnboarding, sparkline } from "../src/overviewModel";
import { EMPTY_FILTER, filterTasks } from "../src/tasksModel";

const NOW = 1_800_000_000_000;
const empty = (): Overview => ({
  at: NOW,
  pending: { approvals: 0, questions: 0 },
  running: 0,
  openTasks: 0,
  review: 0,
  cost: { claudeDays: [0, 0, 0, 0, 0, 0, 0], claudeWeek: 0, codex: false },
  attention: [],
  agents: [],
  projects: [],
  projectCount: 0,
  schedules: [],
  recent: [],
  names: {},
  totalTasks: 0,
  onboarding: { project: false, brain: false, task: false, reviewed: false },
});
const att = (i: number, over: Partial<OverviewAttention> = {}): OverviewAttention => ({ id: `a${i}`, kind: "review", title: `مهمة ${i}`, project: { key: "k1", name: "alpha" }, at: NOW - i * 1000, taskId: `t${i}`, sessionId: `s${i}`, ...over });
const proj: ProjectEntry = { key: "k1", dir: "/w/alpha", name: "alpha", addedAt: 1, source: "local", git: null, openTasks: 0, exists: true };
const filled = (): Overview => ({
  ...empty(),
  projectCount: 1,
  totalTasks: 3,
  pending: { approvals: 2, questions: 1 },
  running: 1,
  openTasks: 4,
  review: 2,
  cost: { claudeDays: [0, 1, 0, 0, 2, 0, 1.5], claudeWeek: 4.5, codex: true },
  attention: [att(1), att(2, { kind: "failed" })],
  agents: [{ sessionId: "s1", engine: "claude-code", title: "إصلاح الدخول", project: { key: "k1", name: "alpha" }, status: "running", mode: "protected", lastLine: "editing src/app.ts", isTask: true }],
  projects: [{ key: "k1", name: "alpha", source: "github", branch: "main", changed: 3, openTasks: 4, pending: 2, lastAt: NOW }],
  recent: [{ at: NOW - 5000, type: "task-status", project: "k1", taskId: "t1", title: "إصلاح الدخول", from: "running", to: "review" }],
  names: { k1: "alpha" },
  onboarding: { project: true, brain: true, task: true, reviewed: true },
});
const render = (o: Overview | null, connected = true) =>
  renderToStaticMarkup(createElement(OverviewPage, { overview: o, connected, projects: [proj], send: () => {}, onNewSession: () => {}, onOpenSession: () => {}, onOpenChat: () => {}, onNavigate: () => {} }));

describe("نموذج النظرة العامة", () => {
  it("التحية حسب الساعة", () => {
    expect(greeting(new Date(2026, 0, 1, 8))).toBe("صباح الخير");
    expect(greeting(new Date(2026, 0, 1, 15))).toBe("مساء الخير");
    expect(greeting(new Date(2026, 0, 1, 2))).toBe("مساء الخير");
  });

  it("خمس بلاطات؛ «تنتظرك» تتلوّن تحذيراً لما يكون العدد > 0 فقط", () => {
    expect(kpiTiles(empty()).map((t) => t.id)).toEqual(["waiting", "agents", "open", "review", "cost"]);
    expect(kpiTiles(empty())[0].tone).toBe("neutral");
    const t = kpiTiles(filled());
    expect(t[0]).toMatchObject({ value: "3", tone: "warning" });
    expect(t[4]).toMatchObject({ value: "$4.50", sub: "Codex: ضمن اشتراكك" });
    expect(kpiTiles({ ...filled(), cost: { ...filled().cost, codex: false } })[4].sub).toBe("Claude");
  });

  it("التكلفة الصغيرة جداً ما تبان صفراً", () => {
    expect(money(0)).toBe("$0.00");
    expect(money(0.004)).toBe("$0.004");
    expect(money(12.345)).toBe("$12.35");
  });

  it("المنحنى: مسار لكل يوم، وكله أصفار خط مسطّح", () => {
    const s = sparkline([0, 1, 2, 0, 0, 0, 4]);
    expect(s.line.match(/[ML]/g)).toHaveLength(7);
    const flat = sparkline([0, 0, 0, 0, 0, 0, 0]).line.match(/[\d.]+ ([\d.]+)/g)!;
    expect(new Set(flat.map((p) => p.split(" ")[1])).size).toBe(1);
  });

  it("«يحتاج انتباهك»: أقصى 8 ثم «عرض الكل»", () => {
    const all = Array.from({ length: 11 }, (_, i) => att(i));
    expect(attentionSlice(all, false)).toMatchObject({ hidden: 3 });
    expect(attentionSlice(all, false).shown).toHaveLength(8);
    expect(attentionSlice(all, true)).toMatchObject({ hidden: 0 });
    expect(attentionSlice(all, true).shown).toHaveLength(11);
  });

  it("الإجراء الأساسي لكل نوع", () => {
    expect(Object.fromEntries(Object.entries(ATTENTION_VIEW).map(([k, v]) => [k, v.actionLabel]))).toMatchObject({ approval: "فتح", question: "فتح", review: "مراجعة", failed: "إعادة المحاولة", stopped: "استئناف" });
    expect(attentionTarget(att(1, { kind: "approval" }))).toEqual({ openSession: "s1" });
    expect(attentionTarget(att(1))).toEqual({ route: { page: "review", session: "s1" } });
    expect(attentionTarget(att(1, { kind: "failed" })).command).toBe("task-retry");
    expect(attentionTarget(att(1, { kind: "missed" })).route).toEqual({ page: "tasks", tasks: { project: "k1" } });
  });
});

describe("الروابط تحمل المرشّحات", () => {
  it("مرشّحات المهام تروح وترجع من الرابط", () => {
    const r = { page: "tasks" as const, tasks: { project: "k1", status: "review" } };
    expect(hashFor(r)).toBe("#/tasks?project=k1&status=review");
    expect(parseHash("#/tasks?project=k1&status=review")).toEqual(r);
    expect(parseHash("#/tasks?status=open")).toEqual({ page: "tasks", tasks: { status: "open" } });
    expect(parseHash("#/tasks?new=1")).toEqual({ page: "tasks", tasks: { new: true } });
    // حالة مجهولة تُتجاهل، والصفحة بدون استعلام عادية
    expect(parseHash("#/tasks?status=zzz")).toEqual({ page: "tasks" });
    expect(hashFor({ page: "tasks" })).toBe("#/tasks");
  });

  it("مرشّح «مفتوحة» يطابق الجديدة والمنتظرة والجارية والمراجعة فقط", () => {
    const mk = (status: string) => ({ id: status, listId: "l", title: status, description: "", engine: "claude-code", approvalMode: "protected", status, createdAt: 1, updatedAt: 1 }) as never;
    const tasks = ["new", "queued", "blocked", "running", "review", "done", "failed", "stopped"].map(mk);
    expect(filterTasks(tasks, { ...EMPTY_FILTER, status: "open" }).map((t: { id: string }) => t.id)).toEqual(["new", "queued", "blocked", "running", "review"]);
  });

  it("بلاطات القياس روابط لصفحاتها المرشّحة", () => {
    const html = render(filled());
    const href = (id: string) => new RegExp(`data-kpi="${id}" href="([^"]+)"`).exec(html)?.[1];
    expect(href("waiting")).toBe("#/workspace/sessions");
    expect(href("agents")).toBe("#/workspace/sessions");
    expect(href("open")).toBe("#/tasks?status=open");
    expect(href("review")).toBe("#/tasks?status=review");
    expect(href("cost")).toBe("#/settings");
  });

  it("روابط اللوحات: المشروع، المشاريع، سجل النشاط، مهمة جديدة", () => {
    const html = render(filled());
    expect(html).toContain('href="#/tasks?project=k1"');
    expect(html).toContain('href="#/projects"');
    expect(html).toContain('href="#/activity"');
    expect(html).toContain('href="#/tasks?new=1"');
  });
});

describe("صفحة النظرة العامة", () => {
  it("لوحات كاملة: انتباه ووكلاء ومشاريع ونشاط وجدولة، مع آخر سطر LTR", () => {
    const html = render(filled());
    for (const p of ["attention", "agents", "projects", "recent", "schedules"]) expect(html).toContain(`data-panel="${p}"`);
    expect(html).toContain('data-kind="failed"');
    expect(html).toContain("إعادة المحاولة");
    expect(html).toContain("المحادثة");
    expect(html).toMatch(/<bdi[^>]*dir="ltr"[^>]*>editing src\/app\.ts/);
    expect(html).toContain("محمي");
    expect(html).toContain("GitHub");
    expect(html).toContain("3 ملف متغيّر");
  });

  it("لا شي ينتظرك: رسالة الفراغ", () => {
    expect(render({ ...filled(), attention: [] })).toContain("ما فيه شي ينتظرك ✓");
  });

  it("أكثر من 8: يعرض 8 وزر «عرض الكل»", () => {
    const html = render({ ...filled(), attention: Array.from({ length: 10 }, (_, i) => att(i)) });
    expect(html.match(/data-kind="review"/g)).toHaveLength(8);
    expect(html).toContain("عرض الكل (10)");
  });

  it("التحميل والانقطاع", () => {
    expect(render(null)).toContain("جارٍ تحميل");
    expect(render(null, false)).toContain("بانتظار الاتصال");
    expect(render(filled(), false)).toContain("الخادم غير متصل");
  });
});

describe("الحالة الفاضية والتهيئة", () => {
  it("بدون مشاريع: قائمة الخطوات الأربع بدون قياسات، والتقدّم 0 من 4", () => {
    const html = render(empty());
    expect(showOnboarding(empty())).toBe(true);
    expect(html).toContain('data-panel="onboarding"');
    expect(html).toContain("0 من 4");
    expect(html).not.toContain("data-kpi=");
    expect(onboardingSteps(empty()).map((s) => s.label)).toEqual(["إضافة مشروع", "كتابة قواعد في عقل المشروع", "إنشاء أول مهمة", "تشغيلها ومراجعتها"]);
  });

  it("كل خطوة تفتح صفحتها", () => {
    const hrefs = onboardingSteps(empty()).map((s) => hashFor(s.to));
    expect(hrefs).toEqual(["#/projects", "#/brain", "#/tasks?new=1", "#/tasks"]);
  });

  it("تتعلّم الخطوات تلقائياً من بيانات الخادم، والتالية فقط عليها زر «ابدأ»", () => {
    const o = { ...empty(), projectCount: 1, onboarding: { project: true, brain: false, task: false, reviewed: false } };
    const html = renderToStaticMarkup(createElement(Onboarding, { o }));
    expect(html).toContain("1 من 4");
    expect(html.match(/data-done="true"/g)).toHaveLength(1);
    expect(html.match(/>ابدأ</g)).toHaveLength(1);
    expect(html).toContain('aria-valuenow="1"');
  });

  it("مشروع بدون مهام: التهيئة تظهر مع القياسات؛ بعد أول مهمة تختفي", () => {
    const o = { ...empty(), projectCount: 1, projects: filled().projects, onboarding: { project: true, brain: false, task: false, reviewed: false } };
    const html = render(o);
    expect(html).toContain('data-panel="onboarding"');
    expect(html).toContain("data-kpi=");
    expect(showOnboarding({ ...o, totalTasks: 1 })).toBe(false);
  });
});
