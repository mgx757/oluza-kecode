import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProjectTask } from "@seework/shared";
import { CriteriaNote } from "../src/seework/TasksPage";

const task = (reports?: ProjectTask["reports"]): ProjectTask => ({ id: "t", title: "A", createdAt: 1, criteria: ["الاختبارات تنجح", "الصفحة تفتح"], ...(reports ? { reports } : {}) });
const html = (t: ProjectTask, attempts: { id: string; status: "idle" | "running" }[] = []) => renderToStaticMarkup(createElement(CriteriaNote, { task: t, attempts }));
const yes = { met: true, how: "24 نجحت" };
const no = { met: false, how: "خطأ 500" };

describe("شروط المهمة في الصفحة", () => {
  it("بدون شروط ما يطلع شي، وقبل البدء عددها بس", () => {
    expect(html({ id: "t", title: "A", createdAt: 1 })).toBe("");
    expect(html(task())).toContain("الشروط: 2");
    expect(html(task())).toContain("ما انفحص");
  });
  it("النتيجة وكيف تأكد، وأفضل محاولة لو أكثر من وحدة", () => {
    const t = task({ a: { at: 1, results: [no, no] }, b: { at: 1, results: [yes, no] } });
    const out = html(t, [{ id: "a", status: "idle" }, { id: "b", status: "idle" }]);
    for (const x of ["تحقق 1 من 2", "24 نجحت", "خطأ 500", "text-warning"]) expect(out).toContain(x);
    expect(html(task({ a: { at: 1, results: [yes, yes] } }), [{ id: "a", status: "idle" }])).toContain("text-success");
  });
  it("ما بلّغ: يقول لك تراجعها، إلا وهو لسا يشتغل", () => {
    const t = task({ a: { at: 1, results: [] } });
    expect(html(t, [{ id: "a", status: "idle" }])).toContain("ما بلّغ عنها");
    expect(html(t, [{ id: "a", status: "running" }])).not.toContain("ما بلّغ عنها");
  });
});
