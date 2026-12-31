import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { MAX_TASK_ATTEMPTS, WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { memoryScope } from "../src/projectMemory.js";
import { startServer } from "../src/server.js";
import { MAX_TASKS, TasksError, addTasks, deleteTask, readTasks, splitPlan, taskPrompt, updateTask } from "../src/tasks.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-tasks-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-tasks-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-tasks-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(() => {
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
}

describe("تقسيم الخطة لمهام", () => {
  it("بنود القائمة الأعلى مستوى (مرقّمة) والأسطر تحتها تفاصيل، بدون تنسيق markdown في العنوان", () => {
    const plan = [
      "# خطة تسجيل الخروج",
      "",
      "مقدمة قصيرة.",
      "",
      "1. **أضف زر الخروج** في `Header.tsx`",
      "   - استخدم الأيقونة الموجودة",
      "   - نص الزر بالعربي",
      "2. نظّف الجلسة في الخادم",
      "3. [اختبارات](tests.md) للخروج",
      "",
      "## المخاطر",
      "لا شي.",
    ].join("\n");
    expect(splitPlan(plan)).toEqual([
      { title: "أضف زر الخروج في Header.tsx", detail: "- استخدم الأيقونة الموجودة\n- نص الزر بالعربي" },
      { title: "نظّف الجلسة في الخادم" },
      { title: "اختبارات للخروج" },
    ]);
  });

  it("العناوين (## أو ###) لو فيها أكثر من عنوان: كل عنوان مهمة وتحته تفاصيله", () => {
    const plan = "## Step 1: Schema\nAdd the table.\n- with an index\n\n## Step 2: API\nExpose it.\n";
    expect(splitPlan(plan)).toEqual([
      { title: "Step 1: Schema", detail: "Add the table.\n- with an index" },
      { title: "Step 2: API", detail: "Expose it." },
    ]);
  });

  it("بنود نقطية، وخطة بلا خطوات = مهمة وحدة، وفاضية = لا شي", () => {
    expect(splitPlan("- one\n- two\n  more about two\n").map((t) => t.title)).toEqual(["one", "two"]);
    expect(splitPlan("Just refactor the parser.\nKeep behavior.")).toEqual([{ title: "Just refactor the parser.", detail: "Just refactor the parser.\nKeep behavior." }]);
    expect(splitPlan("   \n")).toEqual([]);
  });
});

describe("لوحة المهام: التخزين", () => {
  it("إضافة وتعديل و«تمت» وحذف، في مجلد البيانات مو المشروع", () => {
    const scope = memoryScope(projectDir);
    let tasks = addTasks(scope, projectDir, [{ title: "  أولى  ", detail: "تفاصيل" }, { title: "ثانية" }], "الخطة كاملة");
    expect(tasks.map((t) => [t.title, t.detail, t.plan])).toEqual([["أولى", "تفاصيل", "الخطة كاملة"], ["ثانية", undefined, "الخطة كاملة"]]);
    expect(readdirSync(projectDir)).toEqual([]);
    const id = tasks[0]!.id;
    tasks = updateTask(scope, projectDir, id, { title: "أولى معدّلة", done: true, sessionId: "s1" });
    expect(tasks[0]).toMatchObject({ title: "أولى معدّلة", sessionId: "s1" });
    expect(typeof tasks[0]!.doneAt).toBe("number");
    expect(updateTask(scope, projectDir, id, { done: false, detail: "" })[0]).not.toHaveProperty("doneAt");
    expect(readTasks(scope)[0]).not.toHaveProperty("detail");
    expect(deleteTask(scope, projectDir, id).map((t) => t.title)).toEqual(["ثانية"]);
  });

  it("يرفض العنوان الفاضي والقائمة الفاضية والمهمة غير الموجودة وتجاوز الحد", () => {
    const scope = memoryScope(projectDir);
    expect(() => addTasks(scope, projectDir, [{ title: " " }])).toThrow(TasksError);
    expect(() => addTasks(scope, projectDir, [])).toThrow(TasksError);
    expect(() => updateTask(scope, projectDir, "x", { title: "y" })).toThrow(TasksError);
    expect(() => addTasks(scope, projectDir, Array.from({ length: MAX_TASKS + 1 }, (_, i) => ({ title: `t${i}` })))).toThrow(TasksError);
  });

  it("رسالة جلسة المهمة: المهمة وتفاصيلها والخطة للسياق، بلغة الواجهة", () => {
    const t = { id: "1", title: "أضف الزر", detail: "في الهيدر", plan: "1. أضف الزر\n2. اختبر", createdAt: 1 };
    const ar = taskPrompt(t, "ar");
    expect(ar.startsWith("نفّذ هذه المهمة من خطة المشروع: أضف الزر\n\nفي الهيدر")).toBe(true);
    expect(ar).toContain("1. أضف الزر\n2. اختبر");
    expect(taskPrompt({ id: "2", title: "Do X", createdAt: 1 }, "en")).toBe("Do this task from the project plan: Do X");
  });
});

describe("لوحة المهام عبر الخادم", () => {
  it("الخطة تنقسم لمهام تُبث، والمهمة تبدأ جلستها برسالتها وتنربط بها", async () => {
    const adapters: FakeAdapter[] = [];
    const h = await startServer({
      port: 0,
      host: "127.0.0.1",
      checkEngines: async () => [],
      createAdapter: () => {
        const a = new FakeAdapter();
        adapters.push(a);
        return a;
      },
    });
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
      const got: ServerEvent[] = [];
      ws.on("message", (m) => got.push(JSON.parse(m.toString())));
      await new Promise((r) => ws.once("open", r));
      const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
      const tasks = () => got.filter((e): e is Extract<ServerEvent, { type: "tasks" }> => e.type === "tasks");
      const sessions = () => got.filter((e): e is Extract<ServerEvent, { type: "session" }> => e.type === "session");
      send({ type: "start-session", cwd: projectDir, isolation: "direct", planMode: true });
      await waitFor(() => sessions().length > 0);
      const id = sessions()[0]!.session.id;
      send({ type: "prompt", sessionId: id, text: "خطط للخروج" });
      await waitFor(() => adapters[0]!.sent.length === 1);
      adapters[0]!.host.onTurnDone({ isError: false, plan: "1. أضف الزر\n2. نظّف الجلسة" });
      await waitFor(() => sessions().some((e) => e.session.id === id && !!e.session.pendingPlan));
      const plan = sessions().filter((e) => e.session.id === id).at(-1)!.session.pendingPlan!;

      send({ type: "plan-to-tasks", sessionId: id, planId: "wrong" });
      await waitFor(() => tasks().some((e) => e.error));
      send({ type: "plan-to-tasks", sessionId: id, planId: plan.id });
      await waitFor(() => tasks().some((e) => e.tasks.length === 2));
      const board = tasks().find((e) => e.tasks.length === 2)!;
      expect(board).toMatchObject({ scope: memoryScope(projectDir), dir: path.resolve(projectDir) });
      expect(board.tasks.map((t) => t.title)).toEqual(["أضف الزر", "نظّف الجلسة"]);

      const before = sessions().length;
      send({ type: "start-session", cwd: projectDir, isolation: "direct", task: { id: board.tasks[1]!.id, lang: "en" } });
      await waitFor(() => adapters.length === 2 && adapters[1]!.sent.length === 1);
      expect(adapters[1]!.sent[0]).toMatch(/^Do this task from the project plan: نظّف الجلسة/);
      expect(adapters[1]!.sent[0]).toContain("1. أضف الزر\n2. نظّف الجلسة");
      // الرسالة توصل المحوّل داخل العملية قبل ما يوصل بث الجلسة للعميل
      await waitFor(() => sessions().slice(before).some((e) => e.session.id !== id));
      const newId = sessions().slice(before).find((e) => e.session.id !== id)!.session.id;
      await waitFor(() => tasks().some((e) => e.tasks[1]?.sessionId === newId));

      // محاولات متوازية: تنضاف جنب الأولى بدل ما تحل محلها، والحد MAX_TASK_ATTEMPTS
      const taskId = board.tasks[1]!.id;
      for (let i = 0; i < MAX_TASK_ATTEMPTS - 1; i++) send({ type: "start-session", cwd: projectDir, isolation: "direct", task: { id: taskId, attempt: true } });
      await waitFor(() => tasks().some((e) => e.tasks[1]?.attempts?.length === MAX_TASK_ATTEMPTS));
      const linked = tasks().find((e) => e.tasks[1]?.attempts?.length === MAX_TASK_ATTEMPTS)!.tasks[1]!;
      expect(linked.sessionId).toBe(newId);
      expect(linked.attempts![0]).toBe(newId);
      expect(new Set(linked.attempts).size).toBe(MAX_TASK_ATTEMPTS);
      const count = adapters.length;
      send({ type: "start-session", cwd: projectDir, isolation: "direct", task: { id: taskId, attempt: true } });
      await waitFor(() => got.some((e) => e.type === "error" && e.message.includes(`أقصى ${MAX_TASK_ATTEMPTS} محاولات`)));
      // الرفض قبل ما تنشأ الجلسة
      expect(adapters.length).toBe(count);
      // البدء العادي يرجّعها محاولة وحدة
      send({ type: "start-session", cwd: projectDir, isolation: "direct", task: { id: taskId } });
      await waitFor(() => tasks().at(-1)?.tasks[1]?.attempts?.length === 1);

      send({ type: "start-session", cwd: projectDir, isolation: "direct", task: { id: "missing" } });
      await waitFor(() => got.some((e) => e.type === "error" && e.message.includes("المهمة غير موجودة")));
      ws.close();
    } finally {
      await h.stop();
    }
  });
});
