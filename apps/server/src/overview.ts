import {
  ATTENTION_TASK_STATUSES,
  OVERVIEW_COST_DAYS,
  OVERVIEW_LINE_MAX,
  OVERVIEW_PREVIEW_LINES,
  OVERVIEW_PROJECTS,
  OVERVIEW_RECENT,
  OVERVIEW_SCHEDULES,
  OVERVIEW_STEPS,
  isOpenTask,
  requestCommand,
  requestPath,
  requestRisks,
  riskLevel,
  type Engine,
  type OverviewDay,
  type OverviewDecision,
  type OverviewPeriod,
  type OverviewPreviewLine,
  type OverviewStat,
  type OverviewStep,
  type OverviewTip,
  type PendingEdit,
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
  sessions: () => OverviewSessionInput[];
  schedule: (dir: string) => ProjectSchedule | null;
  /** آخر أحداث النشاط (الأحدث أولاً) */
  recent: (limit: number) => ActivityRecord[];
  /** عدد وثائق عقل المشروع للمجلد، أو العامة لو null */
  brainDocs: (dir: string | null) => number;
}

/** ما يلزم من كل جلسة (كله من الذاكرة أو كاش سجلها) */
export interface OverviewSessionInput {
  info: SessionInfo;
  pending: { approvals: number; questions: number };
  lastLine: string;
  turns: { ts: number; startTs?: number; costUsd?: number }[];
  /** آخر خطوات الوكيل (الأحدث أولاً) */
  steps?: { at: number; tool: string; summary: string }[];
  /** بداية الدور الشغّال */
  since?: number;
  /** طلبات الموافقة المعروضة (بدون الأسئلة) */
  decisions?: { id: string; at: number; tool: string; input: Record<string, unknown>; edit?: PendingEdit }[];
}

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** فعل الخطوة بالعربي من اسم الأداة */
function stepVerb(tool: string): string {
  if (/^(Edit|MultiEdit|Write|NotebookEdit|Delete|apply_patch)$/i.test(tool)) return "يعدّل";
  if (/^(Read|NotebookRead|LS)$/i.test(tool)) return "يقرأ";
  if (/^(Bash|Shell|PowerShell|exec)$/i.test(tool)) return "يشغّل";
  if (/^(Grep|Glob)$/i.test(tool)) return "يبحث عن";
  if (/^(WebSearch|WebFetch)$/i.test(tool)) return "يبحث في الويب";
  if (/^(Task|Agent)$/i.test(tool)) return "يكلّف وكيلاً فرعياً";
  if (/^TodoWrite$/i.test(tool)) return "يحدّث خطته";
  return `يستخدم ${tool}`;
}

/** مسار نسبي لمجلد الجلسة لو داخلها (أقصر وأوضح)، وإلا كما هو */
function rel(p: string, cwd: string): string {
  if (!p || !cwd || !path.isAbsolute(p)) return p.replace(/\\/g, "/");
  const r = path.relative(cwd, p);
  return r && !r.startsWith("..") && !path.isAbsolute(r) ? r.replace(/\\/g, "/") : p;
}

/** نص الخطوة: «يعدّل src/x.ts» */
export function stepText(tool: string, summary: string, cwd: string): string {
  const verb = stepVerb(tool);
  const what = summary
    .split("، ")
    .map((x) => rel(x.trim(), cwd))
    .join("، ")
    .replace(/\s+/g, " ")
    .trim();
  return (what ? `${verb} ${what}` : verb).slice(0, 160);
}

/** عدد الأسطر المضافة والمحذوفة (تقريبي: مقارنة متعددة المجموعات) وأول الأسطر المتغيّرة للمعاينة */
export function editStats(e: PendingEdit): { add: number; del: number; preview: OverviewPreviewLine[] } {
  const files = [e, ...(e.more ?? [])];
  let add = 0;
  let del = 0;
  const preview: OverviewPreviewLine[] = [];
  const push = (k: OverviewPreviewLine["k"], t: string) => {
    if (preview.length < OVERVIEW_PREVIEW_LINES) preview.push({ k, t: t.slice(0, 160) });
  };
  const minus = (a: string[], b: string[]) => {
    const left = new Map<string, number>();
    for (const l of b) left.set(l, (left.get(l) ?? 0) + 1);
    return a.filter((l) => {
      const n = left.get(l) ?? 0;
      if (n > 0) {
        left.set(l, n - 1);
        return false;
      }
      return true;
    });
  };
  for (const f of files) {
    if (f.truncated) {
      add += f.truncated.added;
      del += f.truncated.removed;
      continue;
    }
    if (f.raw) {
      for (const l of f.raw.split("\n")) {
        if (l.startsWith("+") && !l.startsWith("+++")) {
          add++;
          push("+", l.slice(1));
        } else if (l.startsWith("-") && !l.startsWith("---")) {
          del++;
          push("-", l.slice(1));
        }
      }
      continue;
    }
    const before = f.before ? f.before.split("\n") : [];
    const after = f.after ? f.after.split("\n") : [];
    const added = minus(after, before);
    const removed = minus(before, after);
    add += added.length;
    del += removed.length;
    for (const l of removed) push("-", l);
    for (const l of added) push("+", l);
  }
  return { add, del, preview };
}

/** طلب معلّق → صف «تنتظر قرارك» */
export function decisionOf(d: NonNullable<OverviewSessionInput["decisions"]>[number], s: { id: string; engine: Engine; cwd: string; title: string; project: OverviewProjectRef }): OverviewDecision {
  const base = { id: d.id, sessionId: s.id, engine: s.engine, title: s.title, project: s.project, at: d.at };
  const lines = (text: string, k: OverviewPreviewLine["k"]) =>
    text
      .split("\n")
      .slice(0, OVERVIEW_PREVIEW_LINES)
      .map((t) => ({ k, t: t.slice(0, 160) }));
  if (d.edit) {
    const files = [d.edit, ...(d.edit.more ?? [])];
    const danger = files.some((f) => f.tool === "Delete" || riskLevel(requestRisks({ tool: f.tool, input: { file_path: f.filePath } }, s.cwd)) === "danger");
    const st = editStats(d.edit);
    const verb = d.edit.tool === "Delete" ? "حذف" : d.edit.before || d.edit.truncated?.newFile === false ? "تعديل" : "إنشاء";
    const more = files.length > 1 ? ` (+${files.length - 1})` : "";
    return { ...base, target: `${verb} ${rel(d.edit.filePath, s.cwd)}${more}`, kind: danger ? "danger" : "edit", add: st.add, del: st.del, preview: st.preview };
  }
  const req = { tool: d.tool, input: d.input };
  const command = requestCommand(req);
  const p = requestPath(req);
  const level = riskLevel(requestRisks(req, s.cwd));
  const kind = level === "danger" ? "danger" : level === "outside" ? "outside" : "tool";
  if (command) return { ...base, kind, target: `تشغيل ${command.replace(/\s+/g, " ").slice(0, 120)}`, preview: lines(command, "$") };
  if (p) return { ...base, kind, target: `${stepVerb(d.tool)} ${rel(p, s.cwd)}`, preview: [{ k: " ", t: `${d.tool} ${p}`.slice(0, 160) }] };
  let json = "";
  try {
    json = JSON.stringify(d.input, null, 1) ?? "";
  } catch {
    /* مدخلات غريبة */
  }
  return { ...base, kind, target: d.tool, preview: lines(json, " ") };
}

/** نوافذ الفترات: البداية وحجم الخانة وعددها (الفترة السابقة بنفس الطول قبلها مباشرة) */
function windows(now: number): Record<OverviewPeriod, { start: number; size: number; count: number }> {
  const today = startOfDay(now);
  return {
    day: { start: today, size: 3 * HOUR, count: 8 },
    week: { start: today - 6 * DAY, size: DAY, count: 7 },
    month: { start: today - 29 * DAY, size: DAY, count: 30 },
  };
}

/** أرقام «الملخص» لكل فترة من نقاط زمنية موزونة؛ السلسلة غير المتوفرة ما تظهر */
export function summaryStats(now: number, series: { id: OverviewStat["id"]; points: { at: number; v: number }[]; available: boolean }[]): Record<OverviewPeriod, OverviewStat[]> {
  const w = windows(now);
  const out: Record<OverviewPeriod, OverviewStat[]> = { day: [], week: [], month: [] };
  for (const period of Object.keys(w) as OverviewPeriod[]) {
    const { start, size, count } = w[period];
    const end = start + size * count;
    const prevStart = start - size * count;
    for (const s of series) {
      if (!s.available) continue;
      const buckets = new Array<number>(count).fill(0);
      let value = 0;
      let prev = 0;
      for (const p of s.points) {
        if (p.at >= start && p.at < end) {
          value += p.v;
          buckets[Math.min(count - 1, Math.floor((p.at - start) / size))] += p.v;
        } else if (p.at >= prevStart && p.at < start) prev += p.v;
      }
      out[period].push({ id: s.id, value, prev, series: buckets });
    }
  }
  return out;
}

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
  const donePoints: { at: number; v: number }[] = [];
  const taskTouches = new Map<string, number[]>();

  for (const p of entries) {
    let board: { lists: TaskList[]; tasks: Task[] };
    try {
      board = d.board(p.dir);
    } catch {
      board = { lists: [], tasks: [] };
    }
    totalTasks += board.tasks.length;
    const touches: number[] = [];
    taskTouches.set(p.key, touches);
    for (const t of board.tasks) {
      touch(p.key, t.updatedAt);
      touches.push(t.updatedAt);
      if (t.status === "done") donePoints.push({ at: t.updatedAt, v: 1 });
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
  const today = startOfDay(now);
  const steps: OverviewStep[] = [];
  const decisions: OverviewDecision[] = [];
  const sessionPoints: { at: number; v: number }[] = [];
  const timePoints: { at: number; v: number }[] = [];
  const costPoints: { at: number; v: number }[] = [];
  let hasTime = false;
  let hasCost = false;
  /** يوم (0 = قبل 6 أيام … 6 = اليوم) → الجلسات النشطة لكل محرّك */
  const weekSets = Array.from({ length: 7 }, () => ({ claude: new Set<string>(), codex: new Set<string>() }));
  const dayIndex = (t: number) => 6 - Math.round((today - startOfDay(t)) / DAY);
  const projActivity = new Map<string, number[]>();
  const bumpActivity = (key: string, t: number) => {
    const i = dayIndex(t);
    if (i < 0 || i > 6) return;
    const a = projActivity.get(key) ?? new Array<number>(7).fill(0);
    a[i]++;
    projActivity.set(key, a);
  };
  for (const [key, ts] of taskTouches) for (const t of ts) bumpActivity(key, t);
  const projEngines = new Map<string, Set<Engine>>();
  const liveProjects = new Set<string>();
  const unreviewed: { id: string; title: string; at: number }[] = [];
  for (const s of d.sessions()) {
    const i = s.info;
    const proj = projectOf(i.workspace.originalDir);
    if (proj) touch(proj.key, i.lastActivity);
    const title = i.title ?? i.task?.title ?? path.basename(i.workspace.originalDir);
    const pr: OverviewProjectRef = proj ? ref(proj) : { key: "", name: path.basename(i.workspace.originalDir) };
    const cwd = i.cwd;
    sessionPoints.push({ at: i.createdAt, v: 1 });
    for (const t of s.turns) {
      if (t.costUsd !== undefined) {
        hasCost = true;
        costPoints.push({ at: t.ts, v: t.costUsd });
      }
      if (t.startTs !== undefined) {
        hasTime = true;
        timePoints.push({ at: t.ts, v: Math.max(0, t.ts - t.startTs) });
      }
      const di = dayIndex(t.ts);
      if (di >= 0 && di <= 6) (i.engine === "codex" ? weekSets[di].codex : weekSets[di].claude).add(i.id);
      if (proj) bumpActivity(proj.key, t.ts);
    }
    if (proj) {
      const set = projEngines.get(proj.key) ?? new Set<Engine>();
      set.add(i.engine);
      projEngines.set(proj.key, set);
    }
    for (const st of s.steps ?? []) steps.push({ at: st.at, sessionId: i.id, engine: i.engine, text: stepText(st.tool, st.summary, cwd) });
    for (const x of s.decisions ?? []) decisions.push(decisionOf(x, { id: i.id, engine: i.engine, cwd, title, project: pr }));
    // انتهت في نسخة مستقلة وما اندمجت ولا انحذفت: تنتظر مراجعتك
    if (i.status === "idle" && i.workspace.mode === "worktree" && (!i.workspace.state || i.workspace.state === "active") && !i.workspace.missing && s.turns.length > 0) unreviewed.push({ id: i.id, title, at: i.lastActivity });
    if (i.status === "running" || i.status === "awaiting-approval" || i.status === "awaiting-answer") {
      running++;
      if (proj) liveProjects.add(proj.key);
      const step = s.steps?.[0];
      agents.push({
        sessionId: i.id,
        engine: i.engine,
        title,
        project: pr,
        status: i.status,
        mode: i.approvalMode ?? "manual",
        ...(s.lastLine ? { lastLine: s.lastLine.slice(0, OVERVIEW_LINE_MAX) } : {}),
        isTask: !!i.task,
        since: s.since || i.lastActivity,
        ...(step && step.at >= (s.since ?? 0) ? { step: stepText(step.tool, step.summary, cwd) } : {}),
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
      activity: projActivity.get(p.key) ?? new Array<number>(7).fill(0),
      engines: [...(projEngines.get(p.key) ?? [])].sort(),
      live: liveProjects.has(p.key),
    }))
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, OVERVIEW_PROJECTS);

  const week: OverviewDay[] = weekSets.map((x, n) => ({ at: today - (6 - n) * DAY, claude: x.claude.size, codex: x.codex.size }));

  const tips: OverviewTip[] = [];
  if (unreviewed.length) {
    unreviewed.sort((a, b) => b.at - a.at);
    tips.push({ id: `unreviewed:${unreviewed[0].id}:${unreviewed.length}`, kind: "unreviewed", count: unreviewed.length, titles: unreviewed.slice(0, 3).map((x) => x.title), sessionId: unreviewed[0].id });
  }
  const noBrain = [...entries].sort((a, b) => (lastAtByProject.get(b.key) ?? 0) - (lastAtByProject.get(a.key) ?? 0)).find((p) => d.brainDocs(p.dir) === 0);
  if (noBrain) tips.push({ id: `brain:${noBrain.key}`, kind: "brain", project: ref(noBrain) });

  return {
    at: now,
    steps: steps.sort((a, b) => b.at - a.at).slice(0, OVERVIEW_STEPS),
    decisions: decisions.sort((a, b) => a.at - b.at),
    summary: summaryStats(now, [
      { id: "sessions", points: sessionPoints, available: true },
      { id: "time", points: timePoints, available: hasTime },
      { id: "cost", points: costPoints, available: hasCost },
      { id: "tasks", points: donePoints, available: true },
    ]),
    week,
    tips,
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
