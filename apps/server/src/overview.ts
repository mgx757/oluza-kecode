import {
  ATTENTION_TASK_STATUSES,
  OVERVIEW_COST_DAYS,
  OVERVIEW_LINE_MAX,
  OVERVIEW_PROJECTS,
  OVERVIEW_RECENT,
  OVERVIEW_SCHEDULES,
  isOpenTask,
  unmetDeps,
  type ActivityRecord,
  type Overview,
  type OverviewAgent,
  type OverviewAttention,
  type OverviewProject,
  type OverviewProjectRef,
  type OverviewSchedule,
  type ProjectEntry,
  type ProjectSchedule,
  type SessionInfo,
  type Task,
  type TaskList,
} from "@seework/shared";
import path from "node:path";
import { projectKey } from "./brain.js";

/** قراءات المخازن المحلية فقط (ما فيه git ولا شبكة): كلها متزامنة وتنحقن للاختبار */
export interface OverviewDeps {
  now: () => number;
  /** المشاريع من السجل مع حالة git المخزّنة */
  projects: () => ProjectEntry[];
  board: (dir: string) => { lists: TaskList[]; tasks: Task[] };
  sessions: () => { info: SessionInfo; pending: { approvals: number; questions: number }; lastLine: string; turns: { ts: number; costUsd?: number }[] }[];
  schedule: (dir: string) => ProjectSchedule | null;
  /** آخر أحداث النشاط (الأحدث أولاً) */
  recent: (limit: number) => ActivityRecord[];
  /** عدد وثائق عقل المشروع للمجلد، أو العامة لو null */
  brainDocs: (dir: string | null) => number;
}

const DAY = 86_400_000;

/** بداية اليوم المحلي (منتصف الليل بتوقيت الجهاز) */
const startOfDay = (t: number) => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** التكلفة لكل يوم من آخر 7 أيام (الأقدم أولاً، اليوم آخر عنصر) */
export function dailyCost(turns: { ts: number; costUsd?: number }[], now: number): number[] {
  const today = startOfDay(now);
  const out = new Array<number>(OVERVIEW_COST_DAYS).fill(0);
  for (const t of turns) {
    if (t.costUsd === undefined) continue;
    const ago = Math.round((today - startOfDay(t.ts)) / DAY);
    if (ago >= 0 && ago < OVERVIEW_COST_DAYS) out[OVERVIEW_COST_DAYS - 1 - ago] += t.costUsd;
  }
  return out;
}

export function buildOverview(d: OverviewDeps): Overview {
  const now = d.now();
  const entries = d.projects().filter((p) => p.exists);
  const ref = (p: ProjectEntry): OverviewProjectRef => ({ key: p.key, name: p.name });
  const byKey = new Map(entries.map((p) => [p.key, p]));
  const projectOf = (dir: string) => byKey.get(projectKey(path.resolve(dir)));

  const attention: OverviewAttention[] = [];
  const pendingByProject = new Map<string, number>();
  const bump = (key: string, n: number) => pendingByProject.set(key, (pendingByProject.get(key) ?? 0) + n);
  const lastAtByProject = new Map<string, number>();
  const touch = (key: string, at: number) => lastAtByProject.set(key, Math.max(lastAtByProject.get(key) ?? 0, at));

  let openTasks = 0;
  let review = 0;
  let totalTasks = 0;
  let reviewed = false;
  const schedules: OverviewSchedule[] = [];

  for (const p of entries) {
    let board: { lists: TaskList[]; tasks: Task[] };
    try {
      board = d.board(p.dir);
    } catch {
      board = { lists: [], tasks: [] };
    }
    totalTasks += board.tasks.length;
    for (const t of board.tasks) {
      touch(p.key, t.updatedAt);
      if (isOpenTask(t)) openTasks++;
      if (t.status === "review" || t.status === "done") reviewed = true;
      if (t.status === "review") review++;
      if ((ATTENTION_TASK_STATUSES as readonly string[]).includes(t.status)) {
        const last = t.runs?.at(-1);
        const sessionId = t.sessionId ?? last?.sessionId;
        attention.push({
          id: `task:${p.key}:${t.id}`,
          kind: t.status === "review" ? "review" : t.status === "failed" ? "failed" : "stopped",
          title: t.title,
          project: ref(p),
          at: last?.endedAt ?? t.updatedAt,
          taskId: t.id,
          ...(sessionId ? { sessionId } : {}),
        });
        if (t.status === "review") bump(p.key, 1);
      } else if (t.status === "blocked") {
        // «بانتظار مهمة أخرى» عادي؛ يحتاج انتباهك فقط لو اعتماديتها فشلت أو توقفت
        const stuck = unmetDeps(t, board.tasks).some((x) => x.status === "failed" || x.status === "stopped");
        if (stuck) attention.push({ id: `task:${p.key}:${t.id}`, kind: "blocked", title: t.title, project: ref(p), at: t.updatedAt, taskId: t.id });
      }
    }
    const sch = d.schedule(p.dir);
    if (sch?.enabled && sch.nextRun) {
      schedules.push({ project: ref(p), list: board.lists.find((l) => l.id === sch.listId)?.name ?? "", time: sch.time, timeZone: sch.timeZone, nextRun: sch.nextRun });
    }
    if (sch?.lastRun?.result === "missed") {
      attention.push({ id: `missed:${p.key}`, kind: "missed", title: `موعد مجدول فات (${sch.time})`, project: ref(p), at: sch.lastRun.at });
    }
  }

  // الجلسات: موافقات وأسئلة معلّقة، والوكلاء الشغّالين، وتكلفة الأسبوع
  let approvals = 0;
  let questions = 0;
  let running = 0;
  const agents: OverviewAgent[] = [];
  const claudeDays = new Array<number>(OVERVIEW_COST_DAYS).fill(0);
  let codex = false;
  const weekStart = startOfDay(now) - (OVERVIEW_COST_DAYS - 1) * DAY;
  for (const s of d.sessions()) {
    const i = s.info;
    const proj = projectOf(i.workspace.originalDir);
    if (proj) touch(proj.key, i.lastActivity);
    const title = i.task?.title ?? path.basename(i.workspace.originalDir);
    const pr: OverviewProjectRef = proj ? ref(proj) : { key: "", name: path.basename(i.workspace.originalDir) };
    if (i.status === "running" || i.status === "awaiting-approval" || i.status === "awaiting-answer") {
      running++;
      agents.push({
        sessionId: i.id,
        engine: i.engine,
        title,
        project: pr,
        status: i.status,
        mode: i.approvalMode ?? "manual",
        ...(s.lastLine ? { lastLine: s.lastLine.slice(0, OVERVIEW_LINE_MAX) } : {}),
        isTask: !!i.task,
      });
    }
    approvals += s.pending.approvals;
    questions += s.pending.questions;
    if (s.pending.approvals) attention.push({ id: `approval:${i.id}`, kind: "approval", title, project: pr, at: i.lastActivity, sessionId: i.id });
    if (s.pending.questions) attention.push({ id: `question:${i.id}`, kind: "question", title, project: pr, at: i.lastActivity, sessionId: i.id });
    if (proj) bump(proj.key, s.pending.approvals + s.pending.questions);
    if (i.engine === "claude-code") dailyCost(s.turns, now).forEach((c, n) => (claudeDays[n] += c));
    else if (i.engine === "codex" && s.turns.some((t) => t.ts >= weekStart)) codex = true;
  }

  // الأسئلة والموافقات قبل غيرها، ثم الأقدم انتظاراً
  const rank: Record<OverviewAttention["kind"], number> = { question: 0, approval: 1, review: 2, failed: 3, stopped: 4, blocked: 5, missed: 6 };
  attention.sort((a, b) => rank[a.kind] - rank[b.kind] || a.at - b.at);

  const projects: OverviewProject[] = entries
    .map((p) => ({
      key: p.key,
      name: p.name,
      source: p.source,
      ...(p.git?.branch ? { branch: p.git.branch } : {}),
      ...(p.git?.changed !== undefined ? { changed: p.git.changed } : {}),
      openTasks: p.openTasks,
      pending: pendingByProject.get(p.key) ?? 0,
      lastAt: Math.max(lastAtByProject.get(p.key) ?? 0, p.git?.lastCommitAt ?? 0, p.addedAt),
    }))
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, OVERVIEW_PROJECTS);

  return {
    at: now,
    pending: { approvals, questions },
    running,
    openTasks,
    review,
    cost: { claudeDays, claudeWeek: claudeDays.reduce((a, b) => a + b, 0), codex },
    attention,
    agents,
    projects,
    projectCount: entries.length,
    schedules: schedules.sort((a, b) => a.nextRun - b.nextRun).slice(0, OVERVIEW_SCHEDULES),
    recent: d.recent(OVERVIEW_RECENT),
    names: Object.fromEntries(entries.map((p) => [p.key, p.name])),
    totalTasks,
    onboarding: {
      project: entries.length > 0,
      brain: d.brainDocs(null) > 0 || entries.some((p) => d.brainDocs(p.dir) > 0),
      task: totalTasks > 0,
      reviewed,
    },
  };
}
