import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PLAN_MAX_TASKS, checkPlanDraft, findDraftCycle, parsePlanOutput, validatePlan, type PlanDraftTask } from "@seework/shared";
import { readActivity } from "../src/activity.js";
import { scope } from "../src/log.js";
import { PlannerCancelled, plannerPrompt, runPlanner } from "../src/planner.js";
import { approvePlan, draftToTasks, readBoard } from "../src/tasks.js";
import { FakeAdapter } from "./fake-adapter.js";
import { removeDirs } from "./tmp-helper.js";

let dataDir: string;
let project: string;
beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-plan-data-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  project = mkdtempSync(path.join(os.tmpdir(), "seework-plan-proj-"));
});
afterEach(async () => {
  await removeDirs([dataDir, project]);
});

const task = (title: string, extra: Record<string, unknown> = {}) => ({ title, description: `do ${title}`, acceptanceCriteria: ["tests pass"], engine: "codex", dependsOn: [], ...extra });
const draftTask = (key: string, dependsOn: string[] = [], extra: Partial<PlanDraftTask> = {}): PlanDraftTask => ({ key, title: `T ${key}`, description: "", acceptanceCriteria: [], engine: "claude-code", dependsOn, ...extra });

describe("التحقق من JSON الخطة", () => {
  it("كتلة ```json وسط نص: تتحوّل لمسودة بمفاتيح، والاعتماديات بالرقم أو بالعنوان", () => {
    const text = `هذي الخطة:\n\n\`\`\`json\n${JSON.stringify({ tasks: [task("A"), task("B", { dependsOn: [1] }), task("C", { dependsOn: ["A", "2"], engine: undefined })] })}\n\`\`\`\nتمام.`;
    const r = parsePlanOutput(text, "claude-code");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.tasks.map((t) => [t.key, t.title, t.engine, t.dependsOn])).toEqual([
      ["t1", "A", "codex", []],
      ["t2", "B", "codex", ["t1"]],
      ["t3", "C", "claude-code", ["t1", "t2"]],
    ]);
    expect(r.tasks[0].acceptanceCriteria).toEqual(["tests pass"]);
  });

  it("كائن بدون سياج: آخر كائن فيه tasks، والأقواس داخل النصوص ما تخربه", () => {
    const r = parsePlanOutput(`ملاحظة {غير JSON}\n${JSON.stringify({ tasks: [task("fix } bug {")] })}`, "codex");
    expect(r.ok && r.tasks[0].title).toBe("fix } bug {");
  });

  it("محرّك باسم مختصر يُقبل، والمجهول يُرفض", () => {
    expect(validatePlan({ tasks: [task("A", { engine: "Claude" })] }, "codex")).toMatchObject({ ok: true, tasks: [{ engine: "claude-code" }] });
    expect(validatePlan({ tasks: [task("A", { engine: "gpt" })] }, "codex")).toMatchObject({ ok: false, error: expect.stringContaining("gpt") });
  });

  it("الرد اللي ما ينفع يرجع سبباً واضحاً", () => {
    expect(parsePlanOutput("ما عندي خطة", "codex")).toEqual({ ok: false, error: "ما لقيت في الرد JSON صالحاً فيه tasks." });
    expect(parsePlanOutput("", "codex").ok).toBe(false);
    expect(parsePlanOutput('```json\n{"tasks": [ {"title": "A",, } ]}\n```', "codex").ok).toBe(false);
    const bad = (raw: unknown) => validatePlan(raw, "codex");
    expect(bad([task("A")])).toMatchObject({ ok: false });
    expect(bad({ tasks: "x" })).toMatchObject({ ok: false });
    expect(bad({ tasks: [] })).toMatchObject({ ok: false, error: expect.stringContaining("فاضية") });
    expect(bad({ tasks: [task("")] })).toMatchObject({ ok: false, error: "المهمة 1: العنوان مطلوب." });
    expect(bad({ tasks: [task("A", { description: 5 })] })).toMatchObject({ ok: false });
    expect(bad({ tasks: [task("A", { acceptanceCriteria: "x" })] })).toMatchObject({ ok: false });
    expect(bad({ tasks: [task("A", { acceptanceCriteria: [1] })] })).toMatchObject({ ok: false });
    expect(bad({ tasks: [task("A", { dependsOn: [7] })] })).toMatchObject({ ok: false, error: expect.stringContaining("اعتمادية غير معروفة") });
    expect(bad({ tasks: [task("A"), task("A"), task("B", { dependsOn: ["A"] })] })).toMatchObject({ ok: false });
  });

  it(`الحد الأقصى ${PLAN_MAX_TASKS} مهمة`, () => {
    const many = (n: number) => ({ tasks: Array.from({ length: n }, (_, i) => task(`T${i}`)) });
    expect(validatePlan(many(PLAN_MAX_TASKS), "codex").ok).toBe(true);
    expect(validatePlan(many(PLAN_MAX_TASKS + 1), "codex")).toMatchObject({ ok: false, error: expect.stringContaining(`${PLAN_MAX_TASKS}`) });
  });
});

describe("رفض الحلقات", () => {
  it("حلقة بين مهمتين أو أكثر، أو مهمة تعتمد على نفسها", () => {
    expect(validatePlan({ tasks: [task("A", { dependsOn: [2] }), task("B", { dependsOn: [1] })] }, "codex")).toMatchObject({ ok: false, error: expect.stringContaining("حلقة") });
    const three = validatePlan({ tasks: [task("A", { dependsOn: [3] }), task("B", { dependsOn: [1] }), task("C", { dependsOn: [2] })] }, "codex");
    expect(three).toMatchObject({ ok: false, error: expect.stringMatching(/حلقة: «.» ← «.» ← «.» ← «.»/) });
    expect(validatePlan({ tasks: [task("A", { dependsOn: [1] })] }, "codex")).toMatchObject({ ok: false, error: "المهمة 1: ما تعتمد على نفسها." });
  });

  it("findDraftCycle: مسار الحلقة، وnull للشجرة (حتى مع اعتماديات مشتركة)", () => {
    expect(findDraftCycle([draftTask("a", ["b"]), draftTask("b", ["c"]), draftTask("c", ["a"])])).toEqual(["a", "b", "c", "a"]);
    expect(findDraftCycle([draftTask("a"), draftTask("b", ["a"]), draftTask("c", ["a", "b"]), draftTask("d", ["b", "c"])])).toBeNull();
  });

  it("checkPlanDraft (مسودة معدّلة من الواجهة): حلقة، ومفتاح مكرر، واعتمادية خارج الخطة", () => {
    expect(checkPlanDraft([draftTask("a", ["b"]), draftTask("b", ["a"])])).toMatchObject({ ok: false, error: expect.stringContaining("حلقة") });
    expect(checkPlanDraft([draftTask("a"), draftTask("a")])).toMatchObject({ ok: false });
    expect(checkPlanDraft([draftTask("a", ["zzz"])])).toMatchObject({ ok: false, error: expect.stringContaining("مو في الخطة") });
    expect(checkPlanDraft([draftTask("a", [], { engine: "cursor" as never })])).toMatchObject({ ok: false });
    expect(checkPlanDraft([draftTask("a"), draftTask("b", ["a", "a"])])).toMatchObject({ ok: true, tasks: [{}, { dependsOn: ["a"] }] });
  });
});

describe("المسودة → مهام", () => {
  it("draftToTasks: نفس الترتيب، جديدة، معايير القبول أسطر، والاعتماديات بمعرّفات المهام الجديدة", () => {
    let n = 0;
    const tasks = draftToTasks([draftTask("x", [], { acceptanceCriteria: ["a", "b"], engine: "codex" }), draftTask("y", ["x"])], "L1", { newId: () => `id${++n}`, now: 5 });
    expect(tasks).toEqual([
      { id: "id1", listId: "L1", title: "T x", description: "", acceptance: "- a\n- b", engine: "codex", approvalMode: "protected", status: "new", createdAt: 5, updatedAt: 5 },
      { id: "id2", listId: "L1", title: "T y", description: "", engine: "claude-code", approvalMode: "protected", status: "new", dependsOn: ["id1"], createdAt: 5, updatedAt: 5 },
    ]);
  });

  it("approvePlan: يحفظ المهام في قائمة جديدة، ويسجّلها جديدة في النشاط", () => {
    const r = approvePlan(project, { listId: "", newList: "خطة 1", tasks: [draftTask("a"), draftTask("b", ["a"])] });
    const board = readBoard(project);
    expect(board.lists.find((l) => l.id === r.listId)?.name).toBe("خطة 1");
    expect(board.tasks.map((t) => [t.title, t.status, t.listId])).toEqual([
      ["T a", "new", r.listId],
      ["T b", "new", r.listId],
    ]);
    expect(board.tasks[1].dependsOn).toEqual([board.tasks[0].id]);
    expect(readActivity().filter((e) => e.type === "task-status" && e.to === "new")).toHaveLength(2);
  });

  it("approvePlan يرفض الحلقة والقائمة المجهولة بدون ما يحفظ شي", () => {
    expect(() => approvePlan(project, { listId: "default", tasks: [draftTask("a", ["b"]), draftTask("b", ["a"])] })).toThrow(/حلقة/);
    expect(() => approvePlan(project, { listId: "nope", tasks: [draftTask("a")] })).toThrow("القائمة غير موجودة.");
    expect(readBoard(project).tasks).toEqual([]);
  });
});

describe("المخطّط قراءة فقط", () => {
  const waitSent = async (a: FakeAdapter) => {
    for (let i = 0; i < 100 && !a.sent.length; i++) await new Promise((r) => setTimeout(r, 5));
  };

  it("المحوّل يبدأ بـ readOnly في مجلد المشروع مع العقل، وكل طلب أداة أو تعديل يُرفض، والنص يتحقق منه", async () => {
    const a = new FakeAdapter();
    const run = runPlanner(a, { dir: project, goal: "add login", defaultEngine: "codex", brain: "BRAIN", log: scope("engine:claude") });
    await waitSent(a);
    expect(a.options).toMatchObject({ cwd: project, readOnly: true, brain: "BRAIN" });
    expect(a.sent[0]).toBe(plannerPrompt("add login", "codex"));
    expect(a.sent[0]).toContain("READ-ONLY");
    const signal = new AbortController().signal;
    expect(await a.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "rm -rf ." }, signal })).toMatchObject({ approved: false });
    expect(await a.host.requestApproval({ kind: "tool", tool: "Write", input: { file_path: "x" }, signal })).toMatchObject({ approved: false });
    expect(await a.host.requestApproval({ kind: "edit", files: [{ filePath: "x", change: "delete" }], signal })).toMatchObject({ approved: false });
    a.host.onText(`\`\`\`json\n${JSON.stringify({ tasks: [task("A")] })}\n\`\`\``);
    a.host.onTurnDone({ isError: false });
    const r = await run.done;
    expect(r.plan).toMatchObject({ ok: true, tasks: [{ title: "A" }] });
    expect(a.closed).toBe(true);
  });

  it("ExitPlanMode ينرفض بس خطته تنقرأ", async () => {
    const a = new FakeAdapter();
    const run = runPlanner(a, { dir: project, goal: "g", defaultEngine: "codex", log: scope("engine:claude") });
    await waitSent(a);
    const d = await a.host.requestApproval({ kind: "tool", tool: "ExitPlanMode", input: { plan: JSON.stringify({ tasks: [task("P")] }) }, signal: new AbortController().signal });
    expect(d.approved).toBe(false);
    a.host.onTurnDone({ isError: false });
    expect((await run.done).plan).toMatchObject({ ok: true, tasks: [{ title: "P" }] });
  });

  it("رد مو JSON: النص الخام يرجع مع السبب؛ خطأ المحرّك والإلغاء يرفضون", async () => {
    const a = new FakeAdapter();
    const run = runPlanner(a, { dir: project, goal: "g", defaultEngine: "codex", log: scope("engine:claude") });
    await waitSent(a);
    a.host.onText("I think we should…");
    a.host.onTurnDone({ isError: false });
    expect(await run.done).toMatchObject({ text: "I think we should…", plan: { ok: false } });

    const b = new FakeAdapter();
    const failed = runPlanner(b, { dir: project, goal: "g", defaultEngine: "codex", log: scope("engine:claude") });
    await waitSent(b);
    b.host.onTurnDone({ isError: true, errorMessage: "حد الاستخدام" });
    await expect(failed.done).rejects.toThrow("حد الاستخدام");

    const c = new FakeAdapter();
    const cancelled = runPlanner(c, { dir: project, goal: "g", defaultEngine: "codex", log: scope("engine:claude") });
    cancelled.cancel();
    await expect(cancelled.done).rejects.toBeInstanceOf(PlannerCancelled);
    expect(c.closed).toBe(true);
  });
});
