import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProjectTask } from "@seework/shared";
import { CriteriaNote, tooMany } from "../src/seework/TasksPage";
import { taskQueueStore } from "../src/taskQueueStore";

const task = (reports?: ProjectTask["reports"]): ProjectTask => ({ id: "t", title: "A", createdAt: 1, criteria: ["الاختبارات تنجح", "الصفحة تفتح"], ...(reports ? { reports } : {}) });
const html = (t: ProjectTask, attempts: { id: string; status: "idle" | "running" }[] = []) => renderToStaticMarkup(createElement(CriteriaNote, { task: t, attempts }));
const yes = { met: true, how: "24 نجحت" };
const no = { met: false, how: "خطأ 500" };

describe("شروط المهمة في الصفحة", () => {
  it("أكثر من الحد يبين قبل الإرسال، والمكرر ما ينحسب", () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`).join("\n");
    expect([tooMany(lines(12)), tooMany(`${lines(12)}\nc1\n`), tooMany(lines(13))]).toEqual([false, false, true]);
  });

  it("بدون شروط ما يطلع شي، وقبل البدء عددها بس", () => {
    expect(html({ id: "t", title: "A", createdAt: 1 })).toBe("");
    expect(html(task())).toContain("الشروط: 2");
    expect(html(task())).toContain("لم يُفحص");
  });
  it("النتيجة وكيف تأكد، وأفضل محاولة لو أكثر من وحدة", () => {
    const t = task({ a: { at: 1, results: [no, no] }, b: { at: 1, results: [yes, no] } });
    const out = html(t, [{ id: "a", status: "idle" }, { id: "b", status: "idle" }]);
    for (const x of ["تحقق 1 من 2", "24 نجحت", "خطأ 500", "text-warning"]) expect(out).toContain(x);
    expect(html(task({ a: { at: 1, results: [yes, yes] } }), [{ id: "a", status: "idle" }])).toContain("text-success");
  });
  it("ما بلّغ: يقول لك تراجعها، إلا وهو لسا يشتغل", () => {
    const t = task({ a: { at: 1, results: [] } });
    expect(html(t, [{ id: "a", status: "idle" }])).toContain("لم يبلّغ عنها");
    expect(html(t, [{ id: "a", status: "running" }])).not.toContain("لم يبلّغ عنها");
  });
});

describe("المهام اللي تنتظر دورها", () => {
  it("القائمة تتحدّث، والاتصال الجديد يبدأ من الصفر", () => {
    const one = { scope: "s", id: "t", engine: "codex" as const, at: 1 };
    expect(taskQueueStore.handle({ type: "task-queue", waiting: [one] })).toBe(true);
    expect(taskQueueStore.get()).toEqual([one]);
    expect(taskQueueStore.handle({ type: "sync", sessionIds: [], terminalIds: [], epoch: "e" } as never)).toBe(false);
    expect(taskQueueStore.get()).toEqual([]);
  });
});
