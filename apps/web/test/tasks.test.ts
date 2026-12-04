import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PendingPlan, ProjectTask, SessionInfo } from "@kecode/shared";
import { PlanCard } from "../src/PlanCard";
import { TasksPanel, taskStart, taskStatus } from "../src/Tasks";
import { reducer } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const sess = (id: string, extra: Partial<SessionInfo> = {}) => ({ id, status: "idle", ...extra }) as SessionInfo;
const task = (id: string, extra: Partial<ProjectTask> = {}): ProjectTask => ({ id, title: `task ${id}`, createdAt: 1, ...extra });

describe("لوحة مهام المشروع في الواجهة", () => {
  it("الحالة تنحسب من الجلسة المربوطة: ما بدأت، شغّالة، تنتظرك، تمت (يدوياً أو بعد الدمج)", () => {
    const sessions = {
      r: sess("r", { status: "running" }),
      a: sess("a", { status: "awaiting-approval" }),
      i: sess("i"),
      m: sess("m", { workspace: { state: "merged" } as SessionInfo["workspace"] }),
    };
    expect(taskStatus(task("1"), sessions)).toBe("todo");
    expect(taskStatus(task("2", { sessionId: "gone" }), sessions)).toBe("todo");
    expect(taskStatus(task("3", { sessionId: "r" }), sessions)).toBe("running");
    expect(taskStatus(task("4", { sessionId: "a" }), sessions)).toBe("waiting");
    expect(taskStatus(task("5", { sessionId: "i" }), sessions)).toBe("waiting");
    expect(taskStatus(task("6", { sessionId: "m" }), sessions)).toBe("done");
    expect(taskStatus(task("7", { sessionId: "r", doneAt: 2 }), sessions)).toBe("done");
  });

  it("حدث tasks ما يدخل المحادثة، وبدء المهمة بلغة الواجهة", () => {
    const state = { sessions: {}, feeds: {}, lost: {}, loaded: {} };
    expect(reducer(state, { type: "event", event: { type: "tasks", sessionId: "s", scope: "x", dir: "/p", tasks: [] } })).toBe(state);
    stubLang("en");
    expect(taskStart(task("1"))).toEqual({ id: "1", lang: "en" });
    stubLang("ar");
    expect(taskStart(task("1"))).toEqual({ id: "1", lang: "ar" });
  });

  it("اللوحة: العدّاد والحالات، «افتح الجلسة» للمربوطة و«ابدأ» لغيرها، وإضافة مهمة", () => {
    stubLang("en");
    const tasks = { dir: "/p", at: 1, tasks: [task("1", { title: "Add the button", detail: "in the header" }), task("2", { sessionId: "r" }), task("3", { doneAt: 5 })] };
    const props = { sessionId: "s", tasks, sessions: { r: sess("r", { status: "running" }) }, disabled: null, send: () => true, onStart: () => {}, onOpenSession: () => {}, onClose: () => {} };
    const html = renderToStaticMarkup(createElement(TasksPanel, props));
    for (const t of ["Tasks · 1/3", "Add the button", "in the header", "To do", "Running", "Done", "Open session", "Start session", "New task", "Delete task: task 3"]) expect(html).toContain(t);
    // المهمة اللي تمت بدون جلسة ما لها زر بدء
    expect(html.match(/Start session/g)).toHaveLength(1);
    const off = renderToStaticMarkup(createElement(TasksPanel, { ...props, disabled: "Offline" }));
    expect(off).toContain("Offline");
    expect(off).toMatch(/<button type="button" class="btn primary small" disabled=""/);
    stubLang("ar");
    const empty = renderToStaticMarkup(createElement(TasksPanel, { ...props, tasks: { dir: "/p", at: 1, tasks: [], error: "مرفوض" } }));
    expect(empty).toContain("ما فيه مهام بعد.");
    expect(empty).toContain("مرفوض");
    expect(renderToStaticMarkup(createElement(TasksPanel, { ...props, tasks: undefined }))).toContain("جاري التحميل…");
  });

  it("بطاقة الخطة: زر «قسّمها لمهام» يظهر للمشاريع بس", () => {
    stubLang("en");
    const plan = { id: "p", text: "1. a\n2. b" } as PendingPlan;
    const base = { plan, sessionId: "s", disabled: false, send: () => {} };
    expect(renderToStaticMarkup(createElement(PlanCard, { ...base, onSplit: () => {} }))).toContain("Split into tasks");
    expect(renderToStaticMarkup(createElement(PlanCard, base))).not.toContain("Split into tasks");
  });
});
