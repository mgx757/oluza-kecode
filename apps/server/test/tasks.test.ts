import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { blockedReason, canTransition, findDependencyCycle, planTaskRun, TASK_STATUSES, type Task, type TaskStatus } from "@seework/shared";
import { activityFile, readActivity } from "../src/activity.js";
import { projectKey } from "../src/brain.js";
import { TaskError, TaskRunner, allBoards, approveTask, deleteList, deleteTask, readBoard, readConcurrency, resetTask, saveList, saveTask, taskPrompt, tasksDir, transition, writeConcurrency, type TaskRunEnd } from "../src/tasks.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-tasks-proj-"));
  rmSync(activityFile(), { force: true });
  // كل اختبار يبدأ بدون مهام مشاريع سابقة (restore يقرأ كل الملفات)
  rmSync(tasksDir(), { recursive: true, force: true });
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
  it("المسموح فقط: الثماني حالات وانتقالاتها", () => {
    const allowed: [TaskStatus, TaskStatus][] = [
      ["new", "queued"],
      ["new", "blocked"],
      ["queued", "running"],
      ["queued", "new"],
      ["blocked", "queued"],
      ["blocked", "new"],
      ["running", "review"],
      ["running", "failed"],
      ["running", "stopped"],
      ["review", "done"],
      ["review", "failed"],
      ["review", "running"],
      ["failed", "queued"],
      ["failed", "blocked"],
      ["failed", "new"],
      ["stopped", "queued"],
      ["stopped", "blocked"],
      ["stopped", "new"],
    ];
    expect(TASK_STATUSES).toHaveLength(8);
    for (const from of TASK_STATUSES) for (const to of TASK_STATUSES) expect(canTransition(from, to), `${from}→${to}`).toBe(allowed.some(([a, b]) => a === from && b === to));
  });

  it("transition يرفض المرفوض بدون ما يغيّر شي، وكل تغيير ينكتب في سجل النشاط", () => {
    const t = add("A");
    expect(transition(dir, t.id, "review")).toBeNull();
    expect(transition(dir, t.id, "running")).toBeNull();
    transition(dir, t.id, "queued");
    expect(transition(dir, t.id, "running", { sessionId: "s1" })?.status).toBe("running");
    expect(transition(dir, t.id, "review")?.status).toBe("review");
    expect(() => resetTask(dir, t.id)).toThrow(TaskError);
    approveTask(dir, t.id);
    expect(statusOf(t.id)).toBe("done");
    expect(() => approveTask(dir, t.id)).toThrow(TaskError);
    expect(taskEvents().map((e) => e.type === "task-status" && `${e.from}→${e.to}`)).toEqual(["null→new", "new→queued", "queued→running", "running→review", "review→done"]);
    expect(taskEvents()[2]).toMatchObject({ project: projectKey(dir), taskId: t.id, title: "A", sessionId: "s1" });
  });

  it("الفاشلة فيها السبب وترجع جديدة؛ المهمة الشغّالة ما تنعدّل ولا تنحذف", () => {
    const t = add("A");
    transition(dir, t.id, "queued");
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
    expect(r.enqueue(dir, ids)).toEqual({ queued: 5, blocked: 0 });
    await settle();
    expect(started.map((s) => s.task.title)).toEqual(["1", "2", "3"]);
    expect(r.runningCount).toBe(3);
    const board = readBoard(dir).tasks;
    expect(board.filter((t) => t.status === "running").map((t) => t.sessionId)).toEqual(["s1", "s2", "s3"]);
    expect(board.filter((t) => t.status === "queued").map((t) => t.title)).toEqual(["4", "5"]);

    started[0].end({ result: "ok" });
    await settle();
    expect(statusOf(ids[0])).toBe("review");
    expect(started.map((s) => s.task.title)).toEqual(["1", "2", "3", "4"]);
    expect(statusOf(ids[3])).toBe("running");

    started[1].end({ result: "failed", reason: "انتهى الدور بخطأ." });
    started[2].end({ result: "stopped" });
    await settle();
    expect(statusOf(ids[1])).toBe("failed");
    expect(statusOf(ids[2])).toBe("stopped");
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
    expect(statusOf(b)).toBe("new");
    started[0].end({ result: "ok" });
    await settle();
    expect(started).toHaveLength(1);
    expect(r.enqueue(dir, [a])).toEqual({ queued: 0, blocked: 0 }); // بانتظار المراجعة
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

// ---------------------------------------------------------------- المهام v2: الاعتماديات والأقفال والتحويل

function mkRunner(cap = 3) {
  const started: { task: Task; end: (e: TaskRunEnd) => void; sessionId: string }[] = [];
  let n = 0;
  const r = new TaskRunner({
    concurrency: () => cap,
    changed: () => {},
    start: async (_dir, task, onEnd) => {
      const sessionId = `s${++n}`;
      started.push({ task, end: onEnd, sessionId });
      return { sessionId };
    },
  });
  return { r, started, titles: () => started.map((s) => s.task.title), endOf: (title: string) => started.find((s) => s.task.title === title)!.end };
}
const tick = () => new Promise((res) => setTimeout(res, 10));

describe("الاعتماديات: كشف الحلقات", () => {
  it("findDependencyCycle: نفسها، حلقة مباشرة، حلقة غير مباشرة، وبدون حلقة", () => {
    const tasks = [
      { id: "a", dependsOn: ["b"] },
      { id: "b", dependsOn: ["c"] },
      { id: "c" },
    ];
    expect(findDependencyCycle(tasks, "c", ["a"])).toEqual(["c", "a", "b", "c"]);
    expect(findDependencyCycle(tasks, "b", ["a"])).toEqual(["b", "a", "b"]);
    expect(findDependencyCycle(tasks, "a", ["a"])).toEqual(["a", "a"]);
    expect(findDependencyCycle(tasks, "c", [])).toBeNull();
    expect(findDependencyCycle(tasks, "new", ["a", "c"])).toBeNull();
  });

  it("الحفظ يرفض الحلقة بأسماء المهام، ويرفض الاعتماد على نفسها أو مهمة من مشروع ثاني، والملف ما يتغيّر", () => {
    const a = add("أ");
    const b = add("ب", { dependsOn: [a.id] });
    const c = add("ج", { dependsOn: [b.id] });
    expect(() => add("أ", { id: a.id, dependsOn: [c.id] })).toThrow(/حلقة: هذي المهمة ← «ج» ← «ب» ← هذي المهمة/);
    expect(() => add("أ", { id: a.id, dependsOn: [a.id] })).toThrow(/نفسها/);
    expect(() => add("د", { dependsOn: ["من-مشروع-ثاني"] })).toThrow(/غير موجودة/);
    expect(readBoard(dir).tasks.find((t) => t.id === a.id)?.dependsOn).toBeUndefined();
    // اعتماديات بدون حلقة تنحفظ بدون تكرار
    expect(add("د", { dependsOn: [a.id, c.id, a.id] }).dependsOn).toEqual([a.id, c.id]);
  });

  it("حذف مهمة عليها اعتماد ينرفض بالاسم، ولو المعتمدة مكتملة ينشال المرجع", () => {
    const a = add("أ");
    const b = add("ب", { dependsOn: [a.id] });
    expect(() => deleteTask(dir, a.id)).toThrow(/«ب»/);
    void b;
    deleteList(dir, "default"); // نفس القائمة: الاثنتين ينحذفن مع بعض
    expect(readBoard(dir).tasks).toHaveLength(0);
    const x = add("x");
    const y = add("y", { dependsOn: [x.id] });
    for (const s of ["queued", "running", "review", "done"] as const) transition(dir, y.id, s);
    deleteTask(dir, x.id);
    expect(readBoard(dir).tasks.find((t) => t.id === y.id)?.dependsOn).toBeUndefined();
  });
});

describe("الاعتماديات: الانتظار والفك", () => {
  it("المعتمدة ما تبدأ لما تنتهي جلسة اعتماديتها (مراجعة)، وتبدأ بعد الاعتماد فقط", async () => {
    const a = add("A");
    const b = add("B", { dependsOn: [a.id] });
    const { r, titles, endOf } = mkRunner(3);
    expect(r.enqueue(dir, [a.id, b.id])).toEqual({ queued: 1, blocked: 1 });
    await tick();
    expect(titles()).toEqual(["A"]);
    expect(statusOf(b.id)).toBe("blocked");
    endOf("A")({ result: "ok" });
    await tick();
    expect(statusOf(a.id)).toBe("review");
    expect(statusOf(b.id)).toBe("blocked");
    expect(titles()).toEqual(["A"]);
    r.approve(dir, a.id);
    await tick();
    expect(statusOf(a.id)).toBe("done");
    expect(titles()).toEqual(["A", "B"]);
    const ev = readActivity();
    expect(ev.find((e) => e.type === "task-blocked")).toMatchObject({ taskId: b.id, waitingOn: [{ id: a.id, title: "A", status: "queued" }] });
    expect(ev.find((e) => e.type === "task-unblocked")).toMatchObject({ taskId: b.id, by: a.id });
  });

  it("تحتاج كل اعتمادياتها: وحدة مكتملة ما تكفي", async () => {
    const a = add("A");
    const b = add("B");
    const c = add("C", { dependsOn: [a.id, b.id] });
    const { r, titles, endOf } = mkRunner(3);
    r.enqueue(dir, [a.id, b.id, c.id]);
    await tick();
    endOf("A")({ result: "ok" });
    await tick();
    r.approve(dir, a.id);
    await tick();
    expect(statusOf(c.id)).toBe("blocked");
    expect(blockedReason(readBoard(dir).tasks.find((t) => t.id === c.id)!, readBoard(dir).tasks)).toBe("بانتظار: «B»");
    endOf("B")({ result: "ok" });
    await tick();
    r.approve(dir, b.id);
    await tick();
    expect(titles()).toEqual(["A", "B", "C"]);
  });

  it("اعتمادية فشلت أو توقفت: المعتمدة تبقى تنتظر بالسبب، وإعادة المحاولة ثم الاعتماد تفكّها", async () => {
    const a = add("A");
    const b = add("B", { dependsOn: [a.id] });
    const { r, titles, endOf, started } = mkRunner(3);
    r.enqueue(dir, [a.id, b.id]);
    await tick();
    endOf("A")({ result: "failed", reason: "خطأ", failedCommand: { command: "pnpm test", exitCode: 1, output: "1 failed" } });
    await tick();
    const board = readBoard(dir).tasks;
    expect(statusOf(a.id)).toBe("failed");
    expect(board.find((t) => t.id === a.id)).toMatchObject({ error: "خطأ", failedCommand: { command: "pnpm test", exitCode: 1 } });
    expect(statusOf(b.id)).toBe("blocked");
    expect(blockedReason(board.find((t) => t.id === b.id)!, board)).toMatch(/«A» فشلت/);
    expect(readActivity().filter((e) => e.type === "task-blocked").at(-1)).toMatchObject({ taskId: b.id, reason: "«A» فشلت" });

    // إعادة المحاولة: حدث retry برقم التشغيل، والمعتمدة لسا تنتظر
    r.retry(dir, a.id);
    await tick();
    expect(readActivity().find((e) => e.type === "task-retry")).toMatchObject({ taskId: a.id, from: "failed", attempt: 2 });
    expect(titles()).toEqual(["A", "A"]);
    expect(statusOf(b.id)).toBe("blocked");
    started.at(-1)!.end({ result: "ok" });
    await tick();
    r.approve(dir, a.id);
    await tick();
    expect(titles()).toEqual(["A", "A", "B"]);
    const runs = readBoard(dir).tasks.find((t) => t.id === a.id)!.runs!;
    expect(runs.map((x) => x.result)).toEqual(["failed", "done"]);
    expect(runs[0].failedCommand?.command).toBe("pnpm test");
  });

  it("التوقف حالة مستقلة، وإعادة المحاولة متاحة لها؛ غير الفاشلة والمتوقفة ترفض", async () => {
    const a = add("A");
    const { r, endOf } = mkRunner(1);
    expect(() => r.retry(dir, a.id)).toThrow(TaskError);
    r.enqueue(dir, [a.id]);
    await tick();
    endOf("A")({ result: "stopped", reason: "أوقف المستخدم التنفيذ." });
    await tick();
    expect(readBoard(dir).tasks[0]).toMatchObject({ status: "stopped", error: "أوقف المستخدم التنفيذ." });
    expect(r.retry(dir, a.id)).toEqual({ queued: 1, blocked: 0 });
  });

  it("الطابور والاعتماديات معاً: السقف يحكم الجاهزة فقط، والمفكوكة تدخل آخر الطابور", async () => {
    const a = add("A");
    const b = add("B");
    const c = add("C");
    const d = add("D", { dependsOn: [a.id] });
    const { r, titles, endOf } = mkRunner(2);
    expect(r.enqueue(dir, [a.id, b.id, c.id, d.id])).toEqual({ queued: 3, blocked: 1 });
    await tick();
    expect(titles()).toEqual(["A", "B"]);
    expect([c, d].map((t) => statusOf(t.id))).toEqual(["queued", "blocked"]);
    endOf("A")({ result: "ok" });
    await tick();
    // A انتهت: C تأخذ مكانها، وD لسا تنتظر الاعتماد
    expect(titles()).toEqual(["A", "B", "C"]);
    r.approve(dir, a.id);
    await tick();
    // D صارت في الطابور، والسقف ممتلئ (B وC)
    expect(statusOf(d.id)).toBe("queued");
    expect(r.queued.map((q) => q.taskId)).toEqual([d.id]);
    endOf("B")({ result: "ok" });
    await tick();
    expect(titles()).toEqual(["A", "B", "C", "D"]);
  });

  it("إلغاء الانتظار يرجعها جديدة، وما تنفك لما تكتمل الاعتمادية", async () => {
    const a = add("A");
    const b = add("B", { dependsOn: [a.id] });
    const { r, titles, endOf } = mkRunner(2);
    r.enqueue(dir, [a.id, b.id]);
    await tick();
    expect(r.dequeue(dir, b.id)).toBe(true);
    expect(statusOf(b.id)).toBe("new");
    endOf("A")({ result: "ok" });
    await tick();
    r.approve(dir, a.id);
    await tick();
    expect(titles()).toEqual(["A"]);
    expect(statusOf(b.id)).toBe("new");
  });

  it("بعد إعادة التشغيل: المنتظرة اللي اكتملت اعتمادياتها تدخل الطابور", async () => {
    const a = add("A");
    const b = add("B", { dependsOn: [a.id] });
    transition(dir, b.id, "blocked");
    for (const s of ["queued", "running", "review", "done"] as const) transition(dir, a.id, s);
    const { r, titles } = mkRunner(2);
    r.restore();
    await tick();
    expect(titles()).toEqual(["B"]);
  });

  it("معاينة التشغيل: يبدأ الحين حسب الأماكن الفاضية، والباقي طابور، والمعتمدة تنتظر", () => {
    const tasks = [
      { id: "1", status: "new" as const },
      { id: "2", status: "new" as const },
      { id: "3", status: "new" as const, dependsOn: ["1"] },
      { id: "4", status: "new" as const, dependsOn: ["9"] },
      { id: "9", status: "done" as const },
      { id: "5", status: "review" as const },
    ];
    const p = planTaskRun(tasks, ["1", "2", "3", "4", "5"], 1);
    expect(p.start.map((t) => t.id)).toEqual(["1"]);
    expect(p.queue.map((t) => t.id)).toEqual(["2", "4"]);
    expect(p.wait.map((w) => [w.task.id, w.on.map((o) => o.id)])).toEqual([["3", ["1"]]]);
    expect(planTaskRun(tasks, ["1", "2"], 0).queue).toHaveLength(2);
  });
});


describe("أقفال التعديل والقوائم", () => {
  it("التعديل (والمحرّك) مسموح فقط وهي جديدة أو فشلت أو توقفت", () => {
    const t = add("A");
    for (const s of ["queued", "running", "review", "done"] as const) {
      transition(dir, t.id, s);
      expect(() => add("A", { id: t.id, engine: "codex" }), s).toThrow(/ما تنعدّل/);
    }
    const f = add("F");
    transition(dir, f.id, "queued");
    transition(dir, f.id, "running");
    transition(dir, f.id, "stopped");
    expect(add("F2", { id: f.id, engine: "codex" })).toMatchObject({ title: "F2", engine: "codex", status: "stopped" });
    const blocked = add("B", { dependsOn: [t.id] });
    transition(dir, blocked.id, "blocked");
    expect(() => add("B", { id: blocked.id })).toThrow(/ما تنعدّل/);
  });

  it("قائمة جديدة من نموذج المهمة تنشأ وتنحط فيها المهمة، والفاشل في التحقق ما ينشئ قائمة", () => {
    const t = add("A", { listId: "", newList: "سبرنت 3" });
    const board = readBoard(dir);
    const l = board.lists.find((x) => x.name === "سبرنت 3")!;
    expect(t.listId).toBe(l.id);
    expect(() => add("", { listId: "", newList: "يتيمة" })).toThrow(TaskError);
    expect(readBoard(dir).lists.some((x) => x.name === "يتيمة")).toBe(false);
    // نقل لقائمة ثانية
    expect(add("A", { id: t.id, listId: "default" }).listId).toBe("default");
  });
});

describe("تحويل بيانات النسخة 1", () => {
  it("جديدة+queued → في الطابور، فشلت بسبب إيقاف → توقفت، آخر جلسة → تشغيل، والملف ينكتب بالنسخة 2", () => {
    mkdirSync(tasksDir(), { recursive: true });
    const file = path.join(tasksDir(), `${projectKey(dir)}.json`);
    const base = { listId: "default", description: "", engine: "codex", approvalMode: "protected", createdAt: 1, updatedAt: 5 };
    writeFileSync(
      file,
      JSON.stringify({
        v: 1,
        dir,
        lists: [{ id: "default", name: "المهام", createdAt: 0 }],
        tasks: [
          { ...base, id: "q", title: "Q", status: "new", queued: true },
          { ...base, id: "n", title: "N", status: "new" },
          { ...base, id: "s", title: "S", status: "failed", error: "أُوقفت المهمة.", sessionId: "sx" },
          { ...base, id: "f", title: "F", status: "failed", error: "انتهى الدور بخطأ.", sessionId: "sf" },
          { ...base, id: "r", title: "R", status: "review", sessionId: "sr" },
          { ...base, id: "w", title: "W", status: "weird" },
        ],
      }),
    );
    const tasks = readBoard(dir).tasks;
    const st = Object.fromEntries(tasks.map((t) => [t.id, t.status]));
    expect(st).toEqual({ q: "queued", n: "new", s: "stopped", f: "failed", r: "review", w: "new" });
    expect(tasks.some((t) => "queued" in t)).toBe(false);
    expect(tasks.find((t) => t.id === "f")!.runs).toEqual([{ sessionId: "sf", engine: "codex", startedAt: 5, endedAt: 5, result: "failed", error: "انتهى الدور بخطأ." }]);
    expect(tasks.find((t) => t.id === "r")!.runs?.[0]).toMatchObject({ sessionId: "sr", result: "review" });
    const raw = JSON.parse(readFileSync(file, "utf8"));
    expect(raw.v).toBe(2);
    expect(raw.tasks.find((t: { id: string }) => t.id === "q").status).toBe("queued");
    expect(allBoards().find((b) => projectKey(b.dir) === projectKey(dir))?.tasks).toHaveLength(6);
  });

  it("المهام اللي في الطابور من النسخة 1 ترجع للطابور بعد إعادة التشغيل", async () => {
    mkdirSync(tasksDir(), { recursive: true });
    writeFileSync(
      path.join(tasksDir(), `${projectKey(dir)}.json`),
      JSON.stringify({ v: 1, dir, lists: [], tasks: [{ id: "q", listId: "default", title: "Q", description: "", engine: "claude-code", approvalMode: "protected", status: "new", queued: true, createdAt: 1, updatedAt: 1 }] }),
    );
    const { r, titles } = mkRunner(1);
    r.restore();
    await tick();
    expect(titles()).toEqual(["Q"]);
  });
});
