import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { canTransition, TASK_STATUSES, type Task, type TaskStatus } from "@kecode/shared";
import { activityFile, readActivity } from "../src/activity.js";
import { projectKey } from "../src/brain.js";
import { TaskError, TaskRunner, approveTask, deleteList, deleteTask, readBoard, readConcurrency, resetTask, saveList, saveTask, taskPrompt, transition, writeConcurrency, type TaskRunEnd } from "../src/tasks.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "kecode-tasks-proj-"));
  rmSync(activityFile(), { force: true });
});

const add = (title: string, extra: Partial<Parameters<typeof saveTask>[1] & object> = {}) =>
  saveTask(dir, { listId: "default", title, description: `وصف ${title}`, engine: "claude-code", approvalMode: "protected", ...extra });
const statusOf = (id: string) => readBoard(dir).tasks.find((t) => t.id === id)!.status;
const taskEvents = () => readActivity().filter((e) => e.type === "task-status");

describe("تخزين المهام", () => {
  it("لكل مشروع ملف بمفتاح المشروع، وقائمة افتراضية، والحقول تنحفظ", () => {
    expect(readBoard(dir).lists.map((l) => l.id)).toEqual(["default"]);
    const t = add("A", { acceptance: "يمر الاختبار", engine: "codex", approvalMode: "manual" });
    const back = readBoard(dir).tasks[0];
    expect(back).toMatchObject({ id: t.id, title: "A", acceptance: "يمر الاختبار", engine: "codex", approvalMode: "manual", status: "new" });
    expect(readBoard(path.join(dir, "..", path.basename(dir))).tasks).toHaveLength(1);
    expect(projectKey(dir)).toMatch(/^[0-9a-f]{32}$/);
  });

  it("التحقق: عنوان مطلوب، محرّك ووضع معروفين، قائمة موجودة", () => {
    expect(() => add("  ")).toThrow(TaskError);
    expect(() => add("x", { engine: "cursor" as never })).toThrow(/محرّك/);
    expect(() => add("x", { approvalMode: "yolo" as never })).toThrow(/وضع/);
    expect(() => add("x", { listId: "nope" })).toThrow(/القائمة/);
  });

  it("القوائم: إنشاء وإعادة تسمية وحذف مع مهامها", () => {
    const l = saveList(dir, { name: "سبرنت 1" });
    saveTask(dir, { listId: l.id, title: "في القائمة", description: "", engine: "claude-code", approvalMode: "protected" });
    saveList(dir, { id: l.id, name: "سبرنت 2" });
    expect(readBoard(dir).lists.find((x) => x.id === l.id)?.name).toBe("سبرنت 2");
    deleteList(dir, l.id);
    expect(readBoard(dir).tasks).toHaveLength(0);
  });

  it("الرسالة فيها العنوان والوصف ومعايير القبول", () => {
    const p = taskPrompt({ title: "T", description: "do it", acceptance: "- tests pass" });
    expect(p).toContain("# Task: T");
    expect(p).toContain("do it");
    expect(p).toContain("## Acceptance criteria\n\n- tests pass");
    expect(taskPrompt({ title: "T", description: "" })).not.toContain("Acceptance");
  });
});

describe("انتقالات الحالة", () => {
  it("المسموح فقط: جديدة → قيد التنفيذ → بانتظار المراجعة → مكتملة، وفشلت، وإعادة الفاشلة", () => {
    const allowed: [TaskStatus, TaskStatus][] = [
      ["new", "running"],
      ["running", "review"],
      ["running", "failed"],
      ["review", "done"],
      ["review", "failed"],
      ["failed", "new"],
    ];
    for (const from of TASK_STATUSES) for (const to of TASK_STATUSES) expect(canTransition(from, to), `${from}→${to}`).toBe(allowed.some(([a, b]) => a === from && b === to));
  });

  it("transition يرفض المرفوض بدون ما يغيّر شي، وكل تغيير ينكتب في سجل النشاط", () => {
    const t = add("A");
    expect(transition(dir, t.id, "review")).toBeNull();
    expect(transition(dir, t.id, "running", { sessionId: "s1" })?.status).toBe("running");
    expect(transition(dir, t.id, "review")?.status).toBe("review");
    expect(() => resetTask(dir, t.id)).toThrow(TaskError);
    approveTask(dir, t.id);
    expect(statusOf(t.id)).toBe("done");
    expect(() => approveTask(dir, t.id)).toThrow(TaskError);
    expect(taskEvents().map((e) => e.type === "task-status" && `${e.from}→${e.to}`)).toEqual(["null→new", "new→running", "running→review", "review→done"]);
    expect(taskEvents()[1]).toMatchObject({ project: projectKey(dir), taskId: t.id, title: "A", sessionId: "s1" });
  });

  it("الفاشلة فيها السبب وترجع جديدة؛ المهمة الشغّالة ما تنعدّل ولا تنحذف", () => {
    const t = add("A");
    transition(dir, t.id, "running");
    expect(() => add("A2", { id: t.id })).toThrow(TaskError);
    expect(() => deleteTask(dir, t.id)).toThrow(TaskError);
    transition(dir, t.id, "failed", { reason: "خطأ المحرّك" });
    expect(readBoard(dir).tasks[0]).toMatchObject({ status: "failed", error: "خطأ المحرّك" });
    resetTask(dir, t.id);
    expect(readBoard(dir).tasks[0].error).toBeUndefined();
    deleteTask(dir, t.id);
    expect(readBoard(dir).tasks).toHaveLength(0);
  });
});

describe("التشغيل والطابور", () => {
  function runner(cap = 3, failStart = new Set<string>()) {
    const started: { task: Task; end: (e: TaskRunEnd) => void; sessionId: string }[] = [];
    let n = 0;
    const r = new TaskRunner({
      concurrency: () => cap,
      changed: () => {},
      start: async (_dir, task, onEnd) => {
        if (failStart.has(task.title)) throw new Error("المجلد مو مستودع git.");
        const sessionId = `s${++n}`;
        started.push({ task, end: onEnd, sessionId });
        return { sessionId };
      },
    });
    return { r, started, setCap: (c: number) => (cap = c) };
  }
  const settle = () => new Promise((res) => setTimeout(res, 10));

  it("السقف 3: الباقي «في الانتظار»، وكل مهمة تخلص تفتح مكاناً للي بعدها", async () => {
    const ids = ["1", "2", "3", "4", "5"].map((x) => add(x).id);
    const { r, started } = runner(3);
    expect(r.enqueue(dir, ids)).toBe(5);
    await settle();
    expect(started.map((s) => s.task.title)).toEqual(["1", "2", "3"]);
    expect(r.runningCount).toBe(3);
    const board = readBoard(dir).tasks;
    expect(board.filter((t) => t.status === "running").map((t) => t.sessionId)).toEqual(["s1", "s2", "s3"]);
    expect(board.filter((t) => t.queued).map((t) => t.title)).toEqual(["4", "5"]);

    started[0].end({ result: "ok" });
    await settle();
    expect(statusOf(ids[0])).toBe("review");
    expect(started.map((s) => s.task.title)).toEqual(["1", "2", "3", "4"]);
    expect(readBoard(dir).tasks.find((t) => t.id === ids[3])?.queued).toBeUndefined();

    started[1].end({ result: "failed", reason: "انتهى الدور بخطأ." });
    started[2].end({ result: "stopped" });
    await settle();
    expect(statusOf(ids[1])).toBe("failed");
    expect(statusOf(ids[2])).toBe("failed");
    expect(readBoard(dir).tasks.find((t) => t.id === ids[2])?.error).toMatch(/أُوقفت/);
    expect(started).toHaveLength(5);
    expect(r.runningCount).toBe(2);
  });

  it("السقف ما يتعدّى أبداً حتى مع تشغيل متكرر، ورفع السقف يبدأ المنتظر", async () => {
    const ids = ["a", "b", "c"].map((x) => add(x).id);
    const { r, started, setCap } = runner(1);
    r.enqueue(dir, ids);
    r.enqueue(dir, ids); // تكرار: يتجاهل
    await settle();
    expect(started).toHaveLength(1);
    setCap(3);
    await r.pump();
    await settle();
    expect(started).toHaveLength(3);
  });

  it("نهاية مكررة أو لمهمة ما عادت قيد التنفيذ ما تغيّر شي", async () => {
    const id = add("x").id;
    const { r, started } = runner(1);
    r.enqueue(dir, [id]);
    await settle();
    started[0].end({ result: "ok" });
    started[0].end({ result: "failed" });
    await settle();
    expect(statusOf(id)).toBe("review");
  });

  it("فشل البدء = فشلت مع السبب، والمكان يتحرر", async () => {
    const a = add("bad").id;
    const b = add("good").id;
    const { r, started } = runner(1, new Set(["bad"]));
    r.enqueue(dir, [a, b]);
    await settle();
    expect(readBoard(dir).tasks.find((t) => t.id === a)).toMatchObject({ status: "failed", error: expect.stringContaining("مو مستودع git") });
    expect(started.map((s) => s.task.title)).toEqual(["good"]);
  });

  it("إلغاء الانتظار، وغير الجديدة ما تدخل الطابور", async () => {
    const a = add("a").id;
    const b = add("b").id;
    const { r, started } = runner(1);
    r.enqueue(dir, [a, b]);
    await settle();
    expect(r.dequeue(dir, b)).toBe(true);
    expect(readBoard(dir).tasks.find((t) => t.id === b)?.queued).toBeUndefined();
    started[0].end({ result: "ok" });
    await settle();
    expect(started).toHaveLength(1);
    expect(r.enqueue(dir, [a])).toBe(0); // بانتظار المراجعة
  });

  it("بعد إعادة التشغيل: قيد التنفيذ = فشلت، وفي الانتظار ترجع للطابور", async () => {
    const a = add("a").id;
    const b = add("b").id;
    const first = runner(1);
    first.r.enqueue(dir, [a, b]);
    await settle();
    first.r.stop();
    const second = runner(1);
    second.r.restore();
    await settle();
    expect(readBoard(dir).tasks.find((t) => t.id === a)).toMatchObject({ status: "failed", error: expect.stringContaining("إعادة تشغيل") });
    expect(second.started.map((s) => s.task.title)).toEqual(["b"]);
  });

  it("السقف إعداد محفوظ بحدود", () => {
    expect(readConcurrency()).toBe(3);
    expect(writeConcurrency(5)).toBe(5);
    expect(readConcurrency()).toBe(5);
    expect(() => writeConcurrency(0)).toThrow(TaskError);
    expect(() => writeConcurrency(99)).toThrow(TaskError);
    writeConcurrency(3);
  });
});
