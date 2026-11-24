import { describe, expect, it } from "vitest";
import type { ProjectEntry, ProjectSchedule, SessionInfo, Task } from "@seework/shared";
import { projectKey } from "../src/brain.js";
import { buildOverview, dailyCost, type OverviewDeps } from "../src/overview.js";

const NOW = new Date(2026, 10, 19, 15, 0, 0).getTime();
const DAY = 86_400_000;
const dir = (n: string) => `/work/${n}`;

const entry = (name: string, over: Partial<ProjectEntry> = {}): ProjectEntry => ({
  key: projectKey(dir(name)),
  dir: dir(name),
  name,
  addedAt: 1,
  source: "local",
  git: null,
  openTasks: 0,
  exists: true,
  ...over,
});

const task = (id: string, status: Task["status"], over: Partial<Task> = {}): Task => ({
  id,
  listId: "l1",
  title: `مهمة ${id}`,
  description: "",
  engine: "claude-code",
  approvalMode: "protected",
  status,
  createdAt: 1,
  updatedAt: NOW - 1000,
  ...over,
});

const session = (id: string, over: Partial<SessionInfo> = {}, extra: Partial<ReturnType<OverviewDeps["sessions"]>[number]> = {}): ReturnType<OverviewDeps["sessions"]>[number] => ({
  info: {
    id,
    cwd: dir("a"),
    workspace: { mode: "direct", originalDir: dir("a"), git: false },
    engine: "claude-code",
    status: "idle",
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
    createdAt: 1,
    lastActivity: NOW - 500,
    ...over,
  } as SessionInfo,
  pending: { approvals: 0, questions: 0 },
  lastLine: "",
  turns: [],
  ...extra,
});

function deps(over: Partial<OverviewDeps> = {}): OverviewDeps {
  return {
    now: () => NOW,
    projects: () => [],
    board: () => ({ lists: [], tasks: [] }),
    sessions: () => [],
    schedule: () => null,
    recent: () => [],
    brainDocs: () => 0,
    ...over,
  };
}

describe("dailyCost", () => {
  it("يوزّع تكلفة الأدوار على آخر 7 أيام (اليوم آخر عنصر) ويتجاهل الأقدم وغير المعرّف", () => {
    const out = dailyCost(
      [
        { ts: NOW - 1000, costUsd: 0.5 },
        { ts: NOW - 2000, costUsd: 0.25 },
        { ts: NOW - DAY, costUsd: 1 },
        { ts: NOW - 6 * DAY, costUsd: 2 },
        { ts: NOW - 8 * DAY, costUsd: 99 },
        { ts: NOW - 1000 },
      ],
      NOW,
    );
    expect(out).toEqual([2, 0, 0, 0, 0, 1, 0.75]);
  });
});

describe("buildOverview", () => {
  it("بدون مشاريع: أصفار وقائمة تهيئة فاضية", () => {
    const o = buildOverview(deps());
    expect(o).toMatchObject({ pending: { approvals: 0, questions: 0 }, running: 0, openTasks: 0, review: 0, projectCount: 0, totalTasks: 0, attention: [], agents: [], projects: [] });
    expect(o.onboarding).toEqual({ project: false, brain: false, task: false, reviewed: false });
    expect(o.cost.claudeDays).toHaveLength(7);
    expect(o.cost.codex).toBe(false);
  });

  it("يجمّع المهام والموافقات والأسئلة والوكلاء والتكلفة من المخازن", () => {
    const a = entry("a", { openTasks: 4, git: { isRepo: true, branch: "main", changed: 3, checkedAt: 1 } });
    const b = entry("b");
    const boards: Record<string, Task[]> = {
      [a.dir]: [task("r", "review"), task("f", "failed", { sessionId: "s9" }), task("s", "stopped"), task("n", "new"), task("q", "running"), task("d", "done"), task("bl", "blocked", { dependsOn: ["f"] }), task("ok", "blocked", { dependsOn: ["n"] })],
      [b.dir]: [],
    };
    const schedule: ProjectSchedule = { listId: "l1", time: "09:00", timeZone: "Asia/Riyadh", enabled: true, nextRun: NOW + DAY, lastRun: { at: NOW - 3600_000, result: "missed" } };
    const o = buildOverview(
      deps({
        projects: () => [a, b],
        board: (d) => ({ lists: [{ id: "l1", name: "القائمة", createdAt: 1 }], tasks: boards[d] ?? [] }),
        schedule: (d) => (d === a.dir ? schedule : null),
        sessions: () => [
          session("s1", { status: "awaiting-approval", approvalMode: "protected" }, { pending: { approvals: 2, questions: 0 }, lastLine: "editing file.ts", turns: [{ ts: NOW - 100, costUsd: 1.5 }] }),
          session("s2", { status: "awaiting-answer", task: { id: "q", title: "مهمة q" } }, { pending: { approvals: 0, questions: 1 }, turns: [{ ts: NOW - DAY, costUsd: 0.5 }] }),
          session("s3", { status: "idle", engine: "codex" }, { turns: [{ ts: NOW - 100 }] }),
        ],
      }),
    );
    expect(o.pending).toEqual({ approvals: 2, questions: 1 });
    expect(o.running).toBe(2);
    expect(o.review).toBe(1);
    // جديدة + قيد التنفيذ + بانتظار المراجعة + مهمتان معلّقتان
    expect(o.openTasks).toBe(5);
    expect(o.totalTasks).toBe(8);
    expect(o.cost.claudeWeek).toBeCloseTo(2);
    expect(o.cost.claudeDays.at(-1)).toBeCloseTo(1.5);
    expect(o.cost.codex).toBe(true);
    const kinds = o.attention.map((x) => x.kind);
    expect(kinds).toEqual(["question", "approval", "review", "failed", "stopped", "blocked", "missed"]);
    // blocked على مهمة جديدة عادي: ما يظهر
    expect(o.attention.filter((x) => x.kind === "blocked")).toHaveLength(1);
    expect(o.attention.find((x) => x.kind === "failed")).toMatchObject({ sessionId: "s9", taskId: "f", project: { name: "a" } });
    expect(o.agents.map((x) => [x.sessionId, x.mode, x.lastLine])).toEqual([
      ["s1", "protected", "editing file.ts"],
      ["s2", "manual", undefined],
    ]);
    expect(o.schedules).toEqual([{ project: { key: a.key, name: "a" }, list: "القائمة", time: "09:00", timeZone: "Asia/Riyadh", nextRun: NOW + DAY }]);
    const pa = o.projects.find((p) => p.key === a.key)!;
    expect(pa).toMatchObject({ branch: "main", changed: 3, openTasks: 4, pending: 4 });
    expect(o.onboarding).toEqual({ project: true, brain: false, task: true, reviewed: true });
  });

  it("المشاريع: أحدث نشاط أولاً وبحد أقصى 5؛ مشروع مفقود المجلد لا يُعدّ", () => {
    const list = ["a", "b", "c", "d", "e", "f"].map((n, i) => entry(n, { addedAt: 1000 * (i + 1) }));
    list.push(entry("gone", { exists: false }));
    const o = buildOverview(deps({ projects: () => list }));
    expect(o.projectCount).toBe(6);
    expect(o.projects.map((p) => p.name)).toEqual(["f", "e", "d", "c", "b"]);
  });

  it("عقل المشروع (عامة أو للمشروع) يعلّم خطوة القواعد", () => {
    const a = entry("a");
    expect(buildOverview(deps({ projects: () => [a], brainDocs: (d) => (d === a.dir ? 1 : 0) })).onboarding.brain).toBe(true);
    expect(buildOverview(deps({ projects: () => [a], brainDocs: (d) => (d === null ? 2 : 0) })).onboarding.brain).toBe(true);
  });

  it("لوحة تالفة (ترمي) لا تكسر التجميع", () => {
    const o = buildOverview(
      deps({
        projects: () => [entry("a")],
        board: () => {
          throw new Error("bad");
        },
      }),
    );
    expect(o.projectCount).toBe(1);
    expect(o.totalTasks).toBe(0);
  });
});
