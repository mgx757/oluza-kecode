import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Overview, OverviewAttention, ProjectEntry } from "@seework/shared";
import { hashFor, parseHash } from "../src/nav";
import { OverviewPage } from "../src/Overview";
import { ATTENTION_VIEW, addDismissed, attentionSlice, attentionTarget, bulkSafe, elapsed, greeting, kpiTiles, money, nowHeadline, onboardingSteps, parseDismissed, showOnboarding, sparkline, statDelta, statValue, tipsFor } from "../src/overviewModel";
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
  steps: [],
  decisions: [],
  summary: { day: [], week: [], month: [] },
  week: Array.from({ length: 7 }, (_, i) => ({ at: NOW - (6 - i) * 86_400_000, claude: 0, codex: 0 })),
  tips: [],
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
  agents: [{ sessionId: "s1", engine: "claude-code", title: "إصلاح الدخول", project: { key: "k1", name: "alpha" }, status: "running", mode: "protected", lastLine: "editing src/app.ts", isTask: true, since: NOW - 125_000, step: "يعدّل src/app.ts" }],
  projects: [{ key: "k1", name: "alpha", source: "github", branch: "main", changed: 3, openTasks: 4, pending: 2, lastAt: NOW, activity: [0, 1, 2, 0, 1, 3, 2], engines: ["claude-code"], live: true }],
  steps: [{ at: NOW - 3000, sessionId: "s1", engine: "claude-code", text: "يعدّل src/app.ts" }],
  decisions: [
    { id: "d1", sessionId: "s1", engine: "claude-code", target: "تعديل src/app.ts", title: "إصلاح الدخول", project: { key: "k1", name: "alpha" }, kind: "edit", add: 3, del: 1, preview: [{ k: "+", t: "ok()" }], at: NOW - 60_000 },
    { id: "d2", sessionId: "s1", engine: "claude-code", target: "تشغيل rm -rf dist", title: "إصلاح الدخول", project: { key: "k1", name: "alpha" }, kind: "danger", preview: [{ k: "$", t: "rm -rf dist" }], at: NOW - 30_000 },
  ],
  summary: {
    day: [{ id: "sessions", value: 2, prev: 1, series: [0, 0, 1, 1, 0, 0, 0, 0] }],
    week: [
      { id: "sessions", value: 10, prev: 8, series: [1, 2, 1, 2, 1, 2, 1] },
      { id: "cost", value: 4.5, prev: 5, series: [0, 1, 0, 0, 2, 0, 1.5] },
    ],
    month: [],
  },
  week: Array.from({ length: 7 }, (_, i) => ({ at: NOW - (6 - i) * 86_400_000, claude: i, codex: 1 })),
  tips: [{ id: "brain:k1", kind: "brain", project: { key: "k1", name: "alpha" } }],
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

});

describe("نموذج v4", () => {
  it("عنوان «الحين» من البيانات، ونسخة هادئة بدون انتظار", () => {
    expect(nowHeadline(0, 0)).toMatchObject({ calm: true, parts: ["كل شي هادي الحين"] });
    expect(nowHeadline(3, 0).calm).toBe(true);
    expect(nowHeadline(3, 4).parts).toEqual([{ n: 3 }, " وكلاء يشتغلون", "، و", { n: 4 }, " قرارات تنتظرك"]);
  });

  it("الفرق والقيم والوقت المنقضي", () => {
    expect(statDelta(12, 10)).toEqual({ text: "+20%", dir: "up" });
    expect(statDelta(5, 10)).toEqual({ text: "−50%", dir: "dn" });
    expect(statDelta(3, 0)).toEqual({ text: "جديد", dir: "up" });
    expect(statValue("time", 5_400_000)).toBe("1.5 س");
    expect(statValue("cost", 6.4)).toBe("$6.40");
    expect(elapsed(45_000)).toBe("45 ث");
    expect(elapsed(125 * 60_000)).toBe("2 س 5 د");
  });

  it("«موافقة على غير الخطرة» ما تشمل الخطر أبداً", () => {
    expect(bulkSafe(filled().decisions).map((d) => d.id)).toEqual(["d1"]);
  });

  it("النصائح: المخفية ما ترجع، والنماذج الجديدة فقط", () => {
    expect(tipsFor(filled().tips, {}, [])).toHaveLength(1);
    expect(tipsFor(filled().tips, {}, ["brain:k1"])).toHaveLength(0);
    const tips = tipsFor([], { codex: [{ value: "brand-new-model", label: "Brand New" }] }, []);
    expect(tips[0]).toMatchObject({ id: "model:codex", ids: ["model:codex:brand-new-model"] });
    expect(parseDismissed(addDismissed(["a"], ["b", "a"]))).toEqual(["b", "a"]);
  });
});

describe("صفحة النظرة العامة", () => {
  it("الأقسام بالترتيب: الحين، الملخص، القرارات، النشاط، المشاريع، الفريق، النصائح", () => {
    const html = render(filled());
    const order = ["now", "summary", "decisions", "week", "projects", "team", "tips"].map((p) => html.indexOf(`data-panel="${p}"`));
    expect(order.every((x) => x >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain("يعدّل src/app.ts");
    expect(html).toContain("فتح في Kecode");
    expect(html).toContain("موافقة على غير الخطرة");
    expect(html).toContain("موافقة رغم الخطر");
  });

  it("لا شي ينتظرك: رسالة الفراغ", () => {
    expect(render({ ...filled(), decisions: [], attention: [] })).toContain("ما فيه شي ينتظرك");
  });

  it("مستخدم جديد: الجولة بدل «الحين» والأرقام والقرارات", () => {
    const html = render(empty());
    expect(showOnboarding(empty())).toBe(true);
    expect(html).toContain('data-panel="tour"');
    expect(html).toContain("تخطّي الجولة");
    expect(html).toContain('aria-valuenow="0"');
    for (const p of ["now", "summary", "decisions", "week"]) expect(html).not.toContain(`data-panel="${p}"`);
    expect(onboardingSteps(empty()).map((s) => s.label)).toEqual(["إضافة مشروع", "كتابة قواعد في عقل المشروع", "إنشاء أول مهمة", "تشغيلها ومراجعتها"]);
    expect(onboardingSteps(empty()).map((s) => hashFor(s.to))).toEqual(["#/projects", "#/brain", "#/tasks?new=1", "#/tasks"]);
  });

  it("التحميل والانقطاع", () => {
    expect(render(null)).toContain("جارٍ تحميل");
    expect(render(null, false)).toContain("بانتظار الاتصال");
    expect(render(filled(), false)).toContain("الخادم غير متصل");
  });
});
