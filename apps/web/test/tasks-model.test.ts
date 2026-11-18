import { describe, expect, it } from "vitest";
import type { ServerEvent, Task } from "@kecode/shared";
import { EMPTY_FILTER, filterTasks, runnable, statusCounts, taskActions, taskStatusLabel } from "../src/tasksModel";
import { emptyState, reducer } from "../src/useServer";

const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, listId: "l1", title: `مهمة ${id}`, description: "", engine: "claude-code", approvalMode: "protected", status: "new", createdAt: 0, updatedAt: 0, ...extra });

describe("نموذج المهام", () => {
  const tasks = [
    task("1", { title: "إصلاح الدخول", description: "صفحة تسجيل الدخول" }),
    task("2", { queued: true }),
    task("3", { status: "running", engine: "codex" }),
    task("4", { status: "review", acceptance: "الاختبارات تمر" }),
    task("5", { status: "failed", listId: "l2" }),
  ];

  it("فلتر الحالة (وفي الانتظار) والمحرّك", () => {
    expect(filterTasks(tasks, { ...EMPTY_FILTER, status: "new" }).map((t) => t.id)).toEqual(["1", "2"]);
    expect(filterTasks(tasks, { ...EMPTY_FILTER, status: "queued" }).map((t) => t.id)).toEqual(["2"]);
    expect(filterTasks(tasks, { ...EMPTY_FILTER, engine: "codex" }).map((t) => t.id)).toEqual(["3"]);
  });

  it("البحث في العنوان والوصف ومعايير القبول، ومتسامح مع الهمزات", () => {
    expect(filterTasks(tasks, { ...EMPTY_FILTER, query: "اصلاح" }).map((t) => t.id)).toEqual(["1"]);
    expect(filterTasks(tasks, { ...EMPTY_FILTER, query: "تسجيل" }).map((t) => t.id)).toEqual(["1"]);
    expect(filterTasks(tasks, { ...EMPTY_FILTER, query: "الاختبارات" }).map((t) => t.id)).toEqual(["4"]);
  });

  it("العدّادات والتسميات والجاهز للتشغيل", () => {
    expect(statusCounts(tasks)).toMatchObject({ all: 5, new: 1, queued: 1, running: 1, review: 1, failed: 1, done: 0 });
    expect(taskStatusLabel(tasks[1])).toBe("في الانتظار");
    expect(taskStatusLabel(tasks[3])).toBe("بانتظار المراجعة");
    expect(runnable(tasks, "l1").map((t) => t.id)).toEqual(["1"]);
  });

  it("الإجراءات حسب الحالة", () => {
    expect(taskActions(tasks[0])).toMatchObject({ run: true, dequeue: false, edit: true, remove: true });
    expect(taskActions(tasks[1])).toMatchObject({ run: false, dequeue: true, edit: false });
    expect(taskActions(tasks[2])).toMatchObject({ run: false, edit: false, remove: false });
    expect(taskActions(tasks[3])).toMatchObject({ approve: true });
    expect(taskActions(tasks[4])).toMatchObject({ reset: true });
  });
});

describe("الموافقة التلقائية في المحادثة", () => {
  it("approval-resolved فيه auto يعلّم البطاقة", () => {
    const ev = (e: ServerEvent) => (s: ReturnType<typeof emptyState>) => reducer(s, { type: "event", event: e });
    let s = emptyState();
    s = ev({ type: "tool-request", sessionId: "s", request: { id: "r1", tool: "Read", input: { file_path: "a" } } })(s);
    s = ev({ type: "tool-request", sessionId: "s", request: { id: "r2", tool: "Bash", input: { command: "ls" } } })(s);
    s = ev({ type: "approval-resolved", sessionId: "s", id: "r1", approved: true, auto: true })(s);
    s = ev({ type: "approval-resolved", sessionId: "s", id: "r2", approved: true })(s);
    expect(s.feeds.s.map((i) => (i.kind === "request" ? [i.state, i.auto ?? false] : null))).toEqual([
      ["approved", true],
      ["approved", false],
    ]);
  });
});
