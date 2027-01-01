import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { orderTeam, type TaskTeam, type TeamPlan } from "@seework/shared";
import { stepWait, TeamDialog, teamProgress } from "../src/seework/TeamDialog";

const steps = orderTeam([
  { title: "الواجهة البرمجية", role: "build", files: ["src/a.ts"], after: [] },
  { title: "الشاشة", role: "ui", files: ["src/a.ts"], after: [] },
  { title: "مراجعة", role: "review", files: [], after: [0, 1] },
]);
const dialog = (plan: { running: boolean; plan?: TeamPlan; error?: string }) =>
  renderToStaticMarkup(<TeamDialog projects={[{ key: "p", name: "P", sessionId: "s", plan: { ...plan, at: 1 } }]} engines={["codex"]} connected send={vi.fn()} onClose={vi.fn()} />);

describe("نافذة الفريق", () => {
  it("سبب الانتظار واضح", () => {
    expect(steps.map(stepWait)).toEqual(["تبدأ الآن", "بعد دمج الخطوة 1، لأنهما تعدّلان src/a.ts", "بعد دمج الخطوة 2"]);
  });

  it("قبل الخطة: الهدف. أثناءها: إيقاف. بعدها: الخطوات وزر البدء", () => {
    expect(dialog({ running: false })).toContain("اقترح الخطوات");
    expect(dialog({ running: true })).toContain("إيقاف");
    const html = dialog({ running: false, plan: { goal: "تسجيل الدخول", steps } });
    for (const text of ["تسجيل الدخول", "الشاشة", "ابدأ الفريق", "خطة أخرى"]) expect(html).toContain(text);
    expect(html).not.toContain("اقترح الخطوات");
  });

  it("تقدم الفريق من مهامه، والخالص ما ينعرض", () => {
    const team = (id: string): TaskTeam => ({ id, goal: id, role: "build" });
    const row = (id: string, column: "todo" | "progress" | "done", running = false) => ({ task: { team: team(id) }, column, running });
    expect(teamProgress([row("a", "done"), row("a", "progress", true), row("a", "progress"), row("a", "todo"), row("b", "done"), { task: {}, column: "todo", running: false }]))
      .toEqual([{ id: "a", goal: "a", total: 4, done: 1, running: 1, waiting: 1 }]);
  });
});
