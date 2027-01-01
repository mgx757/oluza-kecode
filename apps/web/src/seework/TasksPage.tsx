/**
 * المهام (docs/seework-design/stitch/seework_5): لوحة مهام كل المشاريع ببيانات SeeWork الحقيقية.
 * - المهام لكل مشروع (ProjectTask)، وحالتها تنحسب من الجلسة المربوطة بها (taskStatus).
 * - الأولوية (عالية/متوسطة) ونسبة التقدّم ما لها بيانات في SeeWork، فما تنعرض.
 * - أزرار البطاقة (ابدأ، افتح الجلسة، تمت، حذف) تظهر عند المرور أو التركيز، والإضافة من زر +.
 * - «شغّلها في الخلفية»: الجلسة تبدأ بنسختها المستقلة وتبقى في اللوحة (تقدر تشغّل كذا مهمة ورا بعض).
 * - «جرّبها بأكثر من محرّك»: محاولات متوازية لنفس المهمة، كل محرّك بنسخته، وتنعرض تحت المهمة بحالة كل وحدة.
 */
import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ENGINES, GENERAL_BOARD, isMerged, MAX_CRITERIA, MAX_CRITERION, MAX_TASK_ATTEMPTS, type ClientCommand, type Engine, type ProjectTask, type SessionInfo, type TaskCondition, type TaskIssue, type WorkLimits, waitsFor } from "@seework/shared";
import type { ChangesInfo, JudgeState, SchedulesInfo, TasksInfo } from "../useServer";
import { SchedulesPanel, type ScheduleProject } from "./SchedulesPanel";
import { AutomationsPanel, type AutomationsInfo } from "./AutomationsPanel";
import { roleLabel, TeamDialog, teamProgress, TeamStrip, type TeamPlanState } from "./TeamDialog";
import { groupProjects, projectKey } from "../sidebarModel";
import { linkTargets, taskSessions, taskStatus } from "../Tasks";
import { isRemoteMode } from "../deviceAuth";
import { composerText as tx, isEnglish, serverText } from "../composerLocale";
import { EXTERNAL_REL, externalHref } from "../safeUrl";
import { taskQueueStore } from "../taskQueueStore";
import { AttemptCompare } from "./AttemptCompare";
import { GithubMark } from "../icons";
import { IssuesPicker } from "./IssuesPicker";
import type { MsName } from "./icons.gen";
import { MENU_ROW, useRowMenu } from "./Shell";
import { EngineIcon } from "../icons";
import { LimitFields, limitsText, limitsToDraft, parseLimitsDraft } from "./limits";
import { Modal } from "../Modal";
import { Ms } from "./Ms";
import { L } from "./strings";
import { ArtkUi } from "./design";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const COL = "rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-md space-y-gutter-sm";
const ICON_BTN = `inline-flex size-6 items-center justify-center rounded ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface disabled:opacity-40`;
const FIELD = `w-full rounded-sm border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest px-gutter-sm py-gutter-xs font-body text-body-sm ${TS} focus:outline-none focus:border-light-outline dark:focus:border-dark-outline`;
const VIEW_KEY = "seework.tasksView";
const engineLabel = (engine: string) => ENGINES.find((e) => e.id === engine)?.label ?? engine;

type Filter = "all" | "todo" | "progress" | "approval" | "done";
type Column = "todo" | "progress" | "done";
/** dir = مجلد اللوحة؛ general = لوحة «عام» اللي ما لها مشروع */
type Row = { task: ProjectTask; scope: string; dir: string; general?: true; project: string; sessionId: string; session?: SessionInfo; attempts: SessionInfo[]; column: Column; approval: boolean; running: boolean; /** تنتظر دورها على هذي المحرّكات */ queued: Engine[] };
export type StartTaskOptions = { background?: boolean; attempt?: boolean };
const waitingOnUser = (s: SessionInfo) => s.status === "awaiting-approval" || s.status === "awaiting-answer";

export function SwTasks(props: {
  /** مهام هذا المشروع بس، قائمة داخل صفحته */
  only?: string;
  sessions: SessionInfo[];
  lost: Record<string, true>;
  tasks: Record<string, TasksInfo | undefined>;
  /** المهام المجدولة لكل مشروع */
  schedules?: Record<string, SchedulesInfo | undefined>;
  connected: boolean;
  send: (cmd: ClientCommand) => boolean | void;
  onOpenSession: (id: string) => void;
  /** آخر نموذج استخدمه المستخدم لهذا المحرّك (للمهام اللي تبدأ لحالها) */
  modelFor?: (engine: Engine) => string | undefined;
  onStartTask: (task: ProjectTask, dir: string, engine: SessionInfo["engine"], opts?: StartTaskOptions) => void;
  /** محرّك الحَكَم من الإعدادات (فاضي = مطفّي)، وحالة سؤاله لكل مهمة بمفتاح «المشروع:المهمة» */
  judgeEngine?: Engine | "" | undefined;
  judging?: Record<string, JudgeState | undefined>;
  /** خطة الفريق لكل مشروع بمفتاح لوحته */
  teamPlans?: Record<string, TeamPlanState | undefined>;
  /** قواعد الأحداث لكل مشروع */
  automations?: Record<string, AutomationsInfo | undefined>;
  /** المحرّكات الجاهزة للمحاولات المتوازية */
  readyEngines?: Engine[];
  /** آخر تغييرات كل جلسة (للمقارنة بين المحاولات) */
  changes?: Record<string, ChangesInfo | undefined>;
  /** «احفظ وادمج» لمحاولة: نافذة الدمج المعتادة */
  onMerge?: (s: SessionInfo) => void;
}) {
  const [comparing, setComparing] = useState<{ scope: string; id: string } | null>(null);
  const artk = useContext(ArtkUi);
  const projects = useMemo(() => groupProjects(props.sessions), [props.sessions]);
  // جلسة حيّة لكل مشروع: أوامر المهام تمر عبر جلسة من نفس المشروع
  const anchors = useMemo(() => {
    const out = new Map<string, SessionInfo>();
    for (const p of projects) {
      const s = [...p.sessions].sort((a, b) => b.lastActivity - a.lastActivity).find((x) => !props.lost[x.id]);
      if (s) out.set(p.key, s);
    }
    return out;
  }, [projects, props.lost]);
  // لوحة «عام» ما لها مشروع، فأوامرها تمر عبر أي محادثة
  const general = useMemo(() => [...props.sessions].sort((a, b) => b.lastActivity - a.lastActivity).find((x) => !props.lost[x.id]), [props.sessions, props.lost]);
  const boards = [
    ...projects.filter((p) => anchors.has(p.key)).map((p) => ({ key: p.key, name: p.name, sessionId: anchors.get(p.key)!.id })),
    ...(general ? [{ key: GENERAL_BOARD, name: L.generalBoard, sessionId: general.id, general: true as const }] : []),
  ];
  const anchorIds = boards.map((b) => b.sessionId).join(",");
  useEffect(() => {
    if (!props.connected) return;
    for (const b of boards) props.send({ type: "get-tasks", sessionId: b.sessionId, ...("general" in b ? { general: true } : {}) });
  }, [anchorIds, props.connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const queue = useSyncExternalStore(taskQueueStore.subscribe, taskQueueStore.get, taskQueueStore.get);
  const byId = useMemo(() => Object.fromEntries(props.sessions.map((s) => [s.id, s])), [props.sessions]);
  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    for (const [scope, info] of Object.entries(props.tasks)) {
      if (!info) continue;
      const isGeneral = scope === GENERAL_BOARD;
      const key = projectKey(info.dir);
      const anchor = isGeneral ? general : anchors.get(key);
      if (!anchor) continue;
      const project = isGeneral ? L.generalBoard : (projects.find((p) => p.key === key)?.name ?? info.dir);
      for (const task of info.tasks) {
        const status = taskStatus(task, byId);
        const attempts = taskSessions(task, byId);
        const session = (task.sessionId ? byId[task.sessionId] : undefined) ?? attempts[0];
        const approval = status !== "done" && attempts.some(waitingOnUser);
        out.push({ task, scope, dir: info.dir, ...(isGeneral ? { general: true as const } : {}), project, sessionId: anchor.id, ...(session ? { session } : {}), attempts, column: status === "todo" ? "todo" : status === "done" ? "done" : "progress", approval, running: status === "running", queued: queue.filter((q) => q.scope === scope && q.id === task.id).map((q) => q.engine) });
      }
    }
    return out.sort((a, b) => a.task.createdAt - b.task.createdAt);
  }, [props.tasks, anchors, general, projects, byId, queue]);

  const [filter, setFilter] = useState<Filter>("all");
  const [view, setView] = useState<"board" | "list">(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "board";
    } catch {
      return "board";
    }
  });
  const toggleView = () => {
    const next = view === "board" ? "list" : "board";
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      /* التخزين ممنوع */
    }
  };
  const [adding, setAdding] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [importing, setImporting] = useState(false);
  const [teaming, setTeaming] = useState(false);
  const [automating, setAutomating] = useState(false);
  const issueProjects = boards.filter((b) => !("general" in b) && (props.only === undefined || b.key === projectKey(props.only)))
    .map((b) => ({ key: b.key, name: b.name, sessionId: b.sessionId, tasks: Object.values(props.tasks).find((t) => t && projectKey(t.dir) === b.key)?.tasks ?? [] }));
  const picker = importing && issueProjects.length > 0 && <IssuesPicker projects={issueProjects} connected={props.connected} send={props.send} onClose={() => setImporting(false)} />;
  const teamProjects = boards.filter((b) => !("general" in b) && (props.only === undefined || b.key === projectKey(props.only))).map((b) => {
    const scope = Object.entries(props.tasks).find(([, t]) => t && projectKey(t.dir) === b.key)?.[0];
    const plan = scope ? props.teamPlans?.[scope] : undefined;
    return { key: b.key, name: b.name, sessionId: b.sessionId, ...(plan ? { plan } : {}) };
  });
  const autoProjects = teamProjects.map(({ plan: _, ...b }) => {
    const info = Object.values(props.automations ?? {}).find((x) => x && projectKey(x.dir) === b.key);
    return { ...b, ...(info ? { info } : {}) };
  });
  const autoTitle = autoProjects.length ? L.eventRule : L.openProjectFirst;
  const automations = (
    <AutomationsPanel projects={autoProjects} engines={props.readyEngines ?? []} modelFor={props.modelFor} creating={automating && autoProjects.length > 0} off={!props.connected} send={props.send} onOpenSession={props.onOpenSession} onCloseForm={() => setAutomating(false)} />
  );
  const teamTitle = teamProjects.length ? L.agentTeam : L.openProjectFirst;
  const team = teaming && teamProjects.length > 0 && <TeamDialog projects={teamProjects} engines={props.readyEngines ?? []} modelFor={props.modelFor} connected={props.connected} send={props.send} onClose={() => setTeaming(false)} />;
  const scheduleProjects: ScheduleProject[] = boards.map((b) => {
    const info = "general" in b ? props.schedules?.[GENERAL_BOARD] : Object.values(props.schedules ?? {}).find((x) => x && projectKey(x.dir) === b.key);
    return { ...b, ...(info ? { info } : {}) };
  });
  const schedulesPanel = (
    <SchedulesPanel projects={scheduleProjects} engines={props.readyEngines ?? []} {...(props.modelFor ? { modelFor: props.modelFor } : {})} creating={scheduling && scheduleProjects.length > 0} off={!props.connected} send={props.send} onOpenSession={props.onOpenSession} onCloseForm={() => setScheduling(false)} />
  );
  const match = (r: Row, f: Filter) => f === "all" || (f === "todo" ? r.column === "todo" : f === "progress" ? r.column === "progress" : f === "approval" ? r.approval : r.column === "done");
  const shown = rows.filter((r) => match(r, filter));
  const count = (f: Filter) => rows.filter((r) => match(r, f)).length;
  const tab = (f: Filter, label: string) => (
    <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={filter === f ? `rounded-sm bg-light-surface-container-high dark:bg-dark-surface-container-high px-gutter-md py-gutter-xs font-label text-label-sm ${TS}` : `rounded-sm px-gutter-md py-gutter-xs font-label text-label-sm ${TV} hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low`}>{label} ({count(f)})</button>
  );
  const off = !props.connected;
  const actions = {
    start: (r: Row) => {
      const s = byId[r.sessionId];
      if (s) props.onStartTask(r.task, r.dir, s.engine);
    },
    background: (r: Row) => {
      const s = byId[r.sessionId];
      if (s) props.onStartTask(r.task, r.dir, s.engine, { background: true });
    },
    tryEngines: (r: Row, engines: Engine[]) => {
      const s = byId[r.sessionId];
      if (s) for (const engine of engines) props.onStartTask(r.task, r.dir, engine, { background: true, attempt: true });
    },
    readyEngines: props.readyEngines ?? [],
    linkTargets: (r: Row) => linkTargets(r.task, rows.filter((x) => x.scope === r.scope).map((x) => x.task), byId),
    before: (r: Row) => waitsFor(r.task).flatMap((id) => rows.find((x) => x.task.id === id) ?? []),
    link: (r: Row, after: { task: string; when?: TaskCondition; engine: Engine; approvalMode: "partial" }) =>
      props.send({ type: "link-task", sessionId: r.sessionId, ...(r.general ? { general: true as const } : {}), id: r.task.id, after: { ...after, lang: isEnglish() ? "en" : "ar", ...(props.modelFor?.(after.engine) ? { model: props.modelFor(after.engine) } : {}) } }),
    unlink: (r: Row) => props.send({ type: "link-task", sessionId: r.sessionId, ...(r.general ? { general: true as const } : {}), id: r.task.id, after: null }),
    limit: (r: Row, limits: WorkLimits) => props.send({ type: "limit-task", sessionId: r.sessionId, ...(r.general ? { general: true as const } : {}), id: r.task.id, limits }),
    done: (r: Row) => props.send({ type: "update-task", sessionId: r.sessionId, ...(r.general ? { general: true as const } : {}), id: r.task.id, done: !r.task.doneAt }),
    edit: (r: Row, title: string, detail: string, criteria: string[]) => props.send({ type: "update-task", sessionId: r.sessionId, ...(r.general ? { general: true as const } : {}), id: r.task.id, title, detail, criteria }),
    remove: (r: Row) => props.send({ type: "delete-task", sessionId: r.sessionId, ...(r.general ? { general: true as const } : {}), id: r.task.id }),
    open: (id: string) => props.onOpenSession(id),
    queue: (r: Row, action: "start" | "cancel") => props.send({ type: "task-queue", action, scope: r.scope, id: r.task.id }),
    compare: (r: Row) => setComparing({ scope: r.scope, id: r.task.id }),
  };
  const only = props.only === undefined ? null : projectKey(props.only);
  const compareRow = comparing ? rows.find((r) => r.scope === comparing.scope && r.task.id === comparing.id) : undefined;
  const judging = compareRow && props.judging?.[`${compareRow.scope}:${compareRow.task.id}`];
  const compare = compareRow && compareRow.attempts.length > 1 && (
    <AttemptCompare
      task={compareRow.task}
      attempts={compareRow.attempts}
      changes={props.changes ?? {}}
      send={props.send}
      onOpen={(id) => { setComparing(null); props.onOpenSession(id); }}
      onMerge={(s) => { setComparing(null); props.onMerge?.(s); }}
      onClose={() => setComparing(null)}
      judge={props.judgeEngine ? {
        engine: props.judgeEngine,
        running: !!judging?.running,
        ...(judging?.error ? { error: judging.error } : {}),
        onAsk: () => props.send({ type: "judge-task", sessionId: compareRow.sessionId, id: compareRow.task.id, lang: isEnglish() ? "en" : "ar" }),
      } : undefined}
    />
  );
  const columns: Array<{ id: Column; title: string }> = [
    { id: "todo", get title() { return L.todo; } },
    { id: "progress", get title() { return L.inProgress; } },
    { id: "done", get title() { return L.done; } },
  ];

  if (only !== null) {
    const mine = rows.filter((r) => !r.general && projectKey(r.dir) === only);
    const board = boards.filter((b) => b.key === only);
    return (
      <div className="space-y-gutter-sm">
        <div className="relative flex gap-gutter-sm">
          <button type="button" disabled={!issueProjects.length || off} onClick={() => setImporting(true)} className={`flex-1 h-11 inline-flex items-center justify-center gap-gutter-xs rounded-xl border border-dashed border-light-outline-variant dark:border-dark-outline-variant font-label text-label-lg ${TV} hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low hover:text-light-on-surface dark:hover:text-dark-on-surface disabled:opacity-40`}>
            <GithubMark size={16} />
            {L.fromGithub}
          </button>
          <button type="button" aria-haspopup="dialog" disabled={!teamProjects.length || off} onClick={() => setTeaming(true)} className={`flex-1 h-11 inline-flex items-center justify-center gap-gutter-xs rounded-xl border border-dashed border-light-outline-variant dark:border-dark-outline-variant font-label text-label-lg ${TV} hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low hover:text-light-on-surface dark:hover:text-dark-on-surface disabled:opacity-40`}>
            <Ms n="smart_toy" className="text-icon-md" />
            {L.agentTeam}
          </button>
          <button type="button" aria-haspopup="dialog" disabled={!board.length || off} onClick={() => setAdding(true)} className={`flex-1 h-11 inline-flex items-center justify-center gap-gutter-xs rounded-xl border border-dashed border-light-outline-variant dark:border-dark-outline-variant font-label text-label-lg ${TV} hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low hover:text-light-on-surface dark:hover:text-dark-on-surface disabled:opacity-40`}>
            <Ms n="add" className="text-icon-md" />
            {L.newTask}
          </button>
          {adding && board.length > 0 && <AddTask projects={board} send={props.send} onClose={() => setAdding(false)} />}
        </div>
        {mine.length === 0 && <p className={`py-gutter-md text-center font-body text-body-md ${TV}`}>{L.noProjectTasks}</p>}
        <TeamStrip teams={teamProgress(mine)} />
        {mine.map((r) => <ArtkTaskRow key={r.task.id} row={r} off={off} actions={actions} />)}
        {compare}
        {picker}
        {team}
      </div>
    );
  }
  if (artk) {
    return (
      <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
        <div className="mx-auto max-w-[1160px] space-y-gutter-lg">
          <div className="relative flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant/70 dark:border-dark-outline-variant/70 pb-gutter-sm">
            <div className="sw-ring-tabs flex flex-wrap items-center gap-1" role="tablist" aria-label={L.filterTasks}>
              {tab("all", L.all)}
              {tab("todo", L.notStarted)}
              {tab("progress", L.inProgress)}
              {tab("approval", L.needsApproval)}
              {tab("done", L.done)}
            </div>
            <div className="flex items-center gap-gutter-xs">
            <button type="button" title={L.fromGithub} aria-label={L.fromGithub} disabled={!issueProjects.length || off} onClick={() => setImporting(true)} className="gh-connect">
              <span className="gh-connect-in"><GithubMark size={16} /><span>{L.fromGithub}</span></span>
            </button>
            <button type="button" title={teamTitle} aria-label={teamTitle} aria-haspopup="dialog" disabled={!teamProjects.length || off} onClick={() => setTeaming(true)} className={TASK_BTN}>
              <Ms n="smart_toy" className="text-icon-xl" />
            </button>
            <button type="button" title={autoTitle} aria-label={autoTitle} aria-haspopup="dialog" disabled={!autoProjects.length || off} onClick={() => setAutomating(true)} className={TASK_BTN}>
              <Ms n="bolt" className="text-icon-xl" />
            </button>
            <button type="button" title={boards.length ? L.newSchedule : L.openProjectFirst} aria-label={L.newSchedule} aria-haspopup="dialog" disabled={!boards.length || off} onClick={() => setScheduling(true)} className={TASK_BTN}>
              <Ms n="schedule" className="text-icon-xl" />
            </button>
            <button type="button" title={boards.length ? L.newTask : L.openProjectFirst} aria-label={L.newTask} aria-haspopup="dialog" disabled={!boards.length || off} onClick={() => setAdding(true)} className="size-9 inline-flex items-center justify-center rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-50 transition-opacity duration-state-change">
              <Ms n="add" className="text-icon-xl" />
            </button>
            </div>
            {adding && <AddTask projects={boards} send={props.send} onClose={() => setAdding(false)} />}
          </div>
          {schedulesPanel}
          {automations}
          <TeamStrip teams={teamProgress(rows)} />
          <section aria-label={L.tasks} className="space-y-gutter-sm">
            {shown.map((r) => <ArtkTaskRow key={`${r.scope}:${r.task.id}`} row={r} off={off} actions={actions} />)}
          </section>
        </div>
        {compare}
        {picker}
        {team}
      </main>
    );
  }
  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-[1160px] mx-auto space-y-gutter-lg">
        <div className="relative flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-sm">
          <div className="sw-ring-tabs flex flex-wrap items-center gap-gutter-xs" role="tablist" aria-label={L.filterTasks}>
            {tab("all", L.all)}
            {tab("progress", L.inProgress)}
            {tab("approval", L.needsApproval)}
            {tab("done", L.done)}
          </div>
          <div className="flex items-center gap-gutter-xs">
            <button type="button" title={view === "board" ? L.listView : L.boardView} aria-label={L.listView} aria-pressed={view === "list"} onClick={toggleView} className={`inline-flex size-8 items-center justify-center rounded ${view === "list" ? `bg-light-surface-container-high dark:bg-dark-surface-container-high ${TS}` : TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface`}>
              <Ms n="format_list_bulleted" className="text-icon-md" />
            </button>
            <button type="button" title={L.fromGithub} aria-label={L.fromGithub} disabled={!issueProjects.length || off} onClick={() => setImporting(true)} className="inline-flex size-8 items-center justify-center rounded text-light-primary dark:text-dark-primary hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high disabled:opacity-40">
              <GithubMark size={16} />
            </button>
            <button type="button" title={teamTitle} aria-label={teamTitle} aria-haspopup="dialog" disabled={!teamProjects.length || off} onClick={() => setTeaming(true)} className="inline-flex size-8 items-center justify-center rounded text-light-primary dark:text-dark-primary hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high disabled:opacity-40">
              <Ms n="smart_toy" className="text-icon-md" />
            </button>
            <button type="button" title={autoTitle} aria-label={autoTitle} aria-haspopup="dialog" disabled={!autoProjects.length || off} onClick={() => setAutomating(true)} className="inline-flex size-8 items-center justify-center rounded text-light-primary dark:text-dark-primary hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high disabled:opacity-40">
              <Ms n="bolt" className="text-icon-md" />
            </button>
            <button type="button" title={boards.length ? L.newSchedule : L.openProjectFirst} aria-label={L.newSchedule} aria-haspopup="dialog" disabled={!boards.length || off} onClick={() => setScheduling(true)} className="inline-flex size-8 items-center justify-center rounded text-light-primary dark:text-dark-primary hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high disabled:opacity-40">
              <Ms n="schedule" className="text-icon-md" />
            </button>
            <button type="button" title={boards.length ? L.newTask : L.openProjectFirst} aria-label={L.newTask} aria-haspopup="dialog" disabled={!boards.length || off} onClick={() => setAdding(true)} className="inline-flex size-8 items-center justify-center rounded text-light-primary dark:text-dark-primary hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high disabled:opacity-40">
              <Ms n="add" className="text-icon-md" />
            </button>
          </div>
          {adding && <AddTask projects={boards} send={props.send} onClose={() => setAdding(false)} />}
        </div>

        {schedulesPanel}
        {automations}
        <TeamStrip teams={teamProgress(rows)} />

        {view === "board" ? (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-gutter-md">
            {columns.map((c) => {
              const list = shown.filter((r) => r.column === c.id);
              return (
                <section key={c.id} aria-label={c.title} data-sw-glass="panel" className={COL}>
                  <div className="flex items-center justify-between pb-gutter-xs border-b border-light-outline-variant dark:border-dark-outline-variant">
                    <h2 className={`font-title text-title-md ${TS}`}>{c.title}</h2>
                    <span className={`font-mono text-mono-sm ${TV} tabular-nums`}>{list.length}</span>
                  </div>
                  {list.map((r) => <TaskCard key={`${r.scope}:${r.task.id}`} row={r} off={off} actions={actions} />)}
                </section>
              );
            })}
          </div>
        ) : (
          <section aria-label={L.tasks} data-sw-glass="panel" className="rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
            {shown.map((r) => (
              <div key={`${r.scope}:${r.task.id}`} className="group px-gutter-md py-gutter-sm flex items-center gap-gutter-md">
                <Ms n={r.column === "done" ? "check_circle" : r.column === "progress" ? "pending" : "radio_button_unchecked"} className={`text-icon-md shrink-0 ${r.column === "done" ? "text-success" : r.column === "progress" ? "text-warning" : TV}`} />
                <div className="min-w-0 flex-1">
                  <p className={`font-label text-label-lg ${TS} truncate`} dir="auto">{r.task.title}</p>
                  {r.task.detail && <p className={`font-body text-body-sm ${TV} truncate`} dir="auto">{r.task.detail}</p>}
                  <QueueNote row={r} off={off} actions={actions} />
                </div>
                {r.task.issue && <IssueLink issue={r.task.issue} />}{r.task.source && <SourceLink source={r.task.source} />}
                <span className={`font-label text-label-sm ${TV} shrink-0`}>{r.project}</span>
                {r.session && <EngineTag session={r.session} />}
                <StatusBadge row={r} />
                <CardActions row={r} off={off} actions={actions} />
              </div>
            ))}
          </section>
        )}
      </div>
      {compare}
      {picker}
      {team}
    </main>
  );
}

type Actions = {
  start: (r: Row) => void;
  background: (r: Row) => void;
  tryEngines: (r: Row, engines: Engine[]) => void;
  readyEngines: Engine[];
  linkTargets: (r: Row) => ProjectTask[];
  before: (r: Row) => Row[];
  link: (r: Row, after: { task: string; when?: TaskCondition; engine: Engine; approvalMode: "partial" }) => void;
  unlink: (r: Row) => void;
  limit: (r: Row, limits: WorkLimits) => void;
  done: (r: Row) => void;
  edit: (r: Row, title: string, detail: string, criteria: string[]) => boolean | void;
  remove: (r: Row) => void;
  open: (id: string) => void;
  queue: (r: Row, action: "start" | "cancel") => void;
  compare: (r: Row) => void;
};

/** حالة محاولة: نقطة ملوّنة */
const attemptDot = (s: SessionInfo) =>
  isMerged(s.workspace) ? "bg-success" : waitingOnUser(s) ? "bg-warning" : s.status === "running" ? "bg-light-primary dark:bg-dark-primary" : "bg-light-outline dark:bg-dark-outline";

/** المحاولات المتوازية تحت المهمة: كل محرّك بحالته، والضغط يفتح جلستها */
function AttemptList(props: { row: Row; actions: Actions }) {
  if (props.row.attempts.length < 2) return null;
  return (
    <ul aria-label={L.attempts} className="flex flex-wrap gap-gutter-xs pt-gutter-xs">
      {props.row.attempts.map((s) => (
        <li key={s.id}>
          <button type="button" aria-label={L.openAttempt(engineLabel(s.engine))} title={L.openAttempt(engineLabel(s.engine))} onClick={() => props.actions.open(s.id)} className={`inline-flex items-center gap-1 rounded-sm border border-light-outline-variant dark:border-dark-outline-variant px-gutter-xs py-0.5 font-label text-label-sm ${TS} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>
            <span className={`size-2 rounded-full ${attemptDot(s)}`} aria-hidden="true" />
            <EngineIcon engine={s.engine} size={12} />
            {engineLabel(s.engine)}
          </button>
        </li>
      ))}
      <li>
        <button type="button" aria-label={L.compareAttemptsFor(props.row.task.title)} onClick={() => props.actions.compare(props.row)} className={`inline-flex items-center gap-1 rounded-sm px-gutter-xs py-0.5 font-label text-label-sm text-light-primary dark:text-dark-primary hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>
          <Ms n="difference" className="text-icon-sm" />
          {L.compareAttempts}
        </button>
      </li>
    </ul>
  );
}

type TaskTool = "engines" | "link" | "edit" | "limit";
/** وش يطلع في قائمة المهمة: الخالصة تتعدّل وتنحذف بس، والخلفية للي ما بدأت لها محاولة، والربط للي ما بدأت ولا هي مربوطة */
export function taskMenu(r: Pick<Row, "column" | "attempts" | "task">, remote: boolean): Array<"done" | "background" | TaskTool | "delete"> {
  const live = r.column !== "done";
  return [
    "done",
    ...(live && !r.attempts.length ? ["background" as const] : []),
    ...(live && r.attempts.length < MAX_TASK_ATTEMPTS ? ["engines" as const] : []),
    ...(r.column === "todo" && !r.task.after ? ["link" as const] : []),
    ...(live && !remote ? ["limit" as const] : []),
    "edit",
    "delete",
  ];
}
/** زر القائمة: كل اللي تقدر تسويه في المهمة غير فتحها وبدئها. اللي يحتاج بيانات تنفتح نافذته الصغيرة مكان القائمة */
function TaskMenu(props: { row: Row; off: boolean; actions: Actions }) {
  const { row: r, off, actions } = props;
  const { menu, setMenu, wrap, trigger, choose } = useRowMenu();
  const [tool, setTool] = useState<TaskTool | null>(null);
  const close = () => {
    setTool(null);
    trigger.current?.focus();
  };
  const left = MAX_TASK_ATTEMPTS - r.attempts.length;
  const used = new Set(r.attempts.map((s) => s.engine));
  const item = (icon: MsName, label: string, run: () => void, danger = false) => (
    <button key={icon} type="button" role="menuitem" disabled={off} className={`${MENU_ROW} disabled:opacity-40${danger ? " !text-light-error dark:!text-dark-error" : ""}`} onClick={() => choose(run)}>
      <Ms n={icon} className={`text-icon-lg ${danger ? "" : TV}`} /> {label}
    </button>
  );
  return (
    <div ref={wrap} className="relative inline-flex">
      <button ref={trigger} type="button" title={L.more} aria-label={L.taskOptions(r.task.title)} aria-haspopup="menu" aria-expanded={menu} onClick={() => { setTool(null); setMenu((v) => !v); }} className={TASK_BTN}>
        <Ms n="more_horiz" className="text-icon-xl" />
      </button>
      {menu && (
        <div role="menu" aria-label={L.taskOptions(r.task.title)} className="absolute end-0 top-full z-popover mt-1 w-60 rounded-xl border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-low p-gutter-xs shadow-lg">
          {taskMenu(r, isRemoteMode()).map((k) => ({
            done: () => item("check", L.markDone(!!r.task.doneAt), () => actions.done(r)),
            background: () => item("schedule", L.runInBackground, () => actions.background(r)),
            engines: () => item("call_split", L.tryEngines, () => setTool("engines")),
            link: () => item("link", L.linkTask, () => setTool("link")),
            limit: () => item("hourglass_empty", L.limitTask, () => setTool("limit")),
            edit: () => item("edit", L.editTask, () => setTool("edit")),
            delete: () => item("delete", L.deleteTask, () => actions.remove(r), true),
          })[k]())}
        </div>
      )}
      {tool === "engines" && <EnginePicker engines={actions.readyEngines.filter((e) => !used.has(e))} max={left} title={r.task.title} onStart={(list) => { setTool(null); actions.tryEngines(r, list); }} onClose={close} />}
      {tool === "link" && <LinkPicker row={r} actions={actions} onClose={close} />}
      {tool === "limit" && <LimitPicker row={r} actions={actions} onClose={close} />}
      {tool === "edit" && <EditPicker row={r} actions={actions} onClose={close} />}
    </div>
  );
}

const TASK_BTN = `shrink-0 inline-flex size-9 items-center justify-center rounded-full ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface disabled:opacity-40`;
/** افتح محادثة المهمة، أو ابدأها: أيقونة واضحة بدون كلمة */
function TaskGo(props: { row: Row; off: boolean; actions: Actions }) {
  const r = props.row;
  const linked = r.session?.id;
  if (linked) return (
    <button type="button" title={L.openSession} aria-label={L.openSessionFor(r.task.title)} onClick={() => props.actions.open(linked)} className={TASK_BTN}>
      <Ms n="open_in_new" className="text-icon-xl" />
    </button>
  );
  if (r.column === "done" || r.queued.length) return null;
  return (
    <button type="button" title={L.startSession} aria-label={L.startSessionFor(r.task.title)} disabled={props.off} onClick={() => props.actions.start(r)} className={TASK_BTN}>
      <Ms n="play_arrow" className="text-icon-2xl" />
    </button>
  );
}

const LINK_FIELD = "w-full h-8 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface px-gutter-xs font-label text-label-md";

function LinkPicker(props: { row: Row; actions: Actions; onClose: () => void }) {
  const r = props.row;
  const targets = props.actions.linkTargets(r);
  const engines = props.actions.readyEngines;
  // الافتراضي: أقرب مهمة قبلها في اللوحة
  const [task, setTask] = useState((targets.filter((t) => t.createdAt < r.task.createdAt).at(-1) ?? targets[0])?.id ?? "");
  const [engine, setEngine] = useState<Engine | "">(engines[0] ?? "");
  const [when, setWhen] = useState<"" | TaskCondition>("");
  const problem = !targets.length ? L.linkNone : !engines.length ? L.noReadyEngines : null;
  // التركيز يدخل النافذة: أزرار البطاقة تختفي بدون مرور أو تركيز، والنافذة داخلها
  const field = (label: string, value: string, set: (v: string) => void, options: Array<[string, string]>, focus = false) => (
    <label className={`block space-y-1 font-label text-label-sm ${TV}`}>
      <span>{label}</span>
      <select value={value} autoFocus={focus} onChange={(e) => set(e.target.value)} className={`${LINK_FIELD} ${TS}`}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </label>
  );
  return (
    <div role="dialog" aria-label={L.linkTaskFor(r.task.title)} onKeyDown={(e) => e.key === "Escape" && props.onClose()} className="absolute end-0 top-full z-bar mt-1 w-64 rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest p-gutter-sm space-y-gutter-sm shadow-lg">
      <p className={`font-body text-body-sm ${TV}`}>{problem ?? (when === "passed" ? L.linkPassedHint : when === "failed" ? L.linkFailedHint : L.linkTaskHint)}{!problem && <> {L.startsPartial}</>}</p>
      {!problem && (
        <>
          {field(L.linkAfter, task, setTask, targets.map((t) => [t.id, t.title]), true)}
          {field(L.linkWhen, when, (v) => setWhen(v as "" | TaskCondition), [["", L.whenMerged], ["passed", L.whenPassed], ["failed", L.whenFailed]])}
          {field(L.linkEngine, engine, (v) => setEngine(v as Engine), engines.map((e) => [e, engineLabel(e)]))}
        </>
      )}
      <div className="flex justify-end gap-gutter-xs">
        <button type="button" autoFocus={!!problem} onClick={props.onClose} className={`h-7 rounded px-gutter-sm font-label text-label-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>{L.cancel}</button>
        {!problem && (
          <button type="button" disabled={!task || !engine} onClick={() => { if (engine) props.actions.link(r, { task, ...(when ? { when } : {}), engine, approvalMode: "partial" }); props.onClose(); }} className="h-7 rounded bg-light-primary dark:bg-dark-primary px-gutter-sm font-label text-label-sm text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-40">{L.linkSave}</button>
        )}
      </div>
    </div>
  );
}

const criteriaLines = (text: string) => [...new Set(text.split("\n").map((l) => l.trim()).filter(Boolean))];
export const tooMany = (text: string) => criteriaLines(text).length > MAX_CRITERIA;

/** «متى تعتبر خلصت؟»: شرط في كل سطر */
function DoneWhen(props: { value: string; onChange: (v: string) => void }) {
  return (
    <label className={`block space-y-1 font-label text-label-sm ${TV}`}>
      <span>{L.doneWhen}</span>
      <textarea dir={props.value ? "auto" : undefined} placeholder={L.doneWhenHint} rows={3} maxLength={MAX_CRITERIA * MAX_CRITERION} value={props.value} onChange={(e) => props.onChange(e.target.value)} className={`${FIELD} resize-none`} />
      {tooMany(props.value) ? <span role="alert" className="block text-light-error dark:text-dark-error">{L.doneWhenMany(MAX_CRITERIA)}</span> : <span className="block">{L.doneWhenHelp}</span>}
    </label>
  );
}

/** شروط المهمة ونتيجتها من بلاغ الوكيل: عددها في سطر، وتفتحها تشوف كل شرط وكيف تأكد منه */
export function CriteriaNote({ task, attempts }: { task: ProjectTask; attempts: readonly Pick<SessionInfo, "id" | "status">[] }) {
  const { criteria } = task;
  if (!criteria?.length) return null;
  // محاولات متوازية: نعرض أفضل بلاغ
  const score = (id: string) => task.reports?.[id]?.results.filter((r) => r.met).length ?? -1;
  const best = [...attempts].sort((a, b) => score(b.id) - score(a.id))[0];
  const report = best && task.reports?.[best.id];
  const results = report?.results.length === criteria.length ? report.results : undefined;
  const met = results?.filter((r) => r.met).length ?? 0;
  const silent = !!report && !results && best.status !== "running";
  const bad = silent || (!!results && met < criteria.length);
  return (
    <details className={`font-label text-label-sm ${TV}`}>
      <summary className={`w-fit cursor-pointer ${bad ? "text-warning" : results ? "text-success" : ""}`}>
        {results ? tx(`الشروط: تحقق ${met} من ${criteria.length}`, `Conditions: ${met} of ${criteria.length} met`)
          : silent ? tx("الشروط: لم يبلّغ عنها الوكيل، راجعها بنفسك", "Conditions: the agent didn’t report on them, so check them yourself")
          : tx(`الشروط: ${criteria.length}`, `Conditions: ${criteria.length}`)}
      </summary>
      <ul className="m-0 mt-1 list-none space-y-1 p-0">
        {criteria.map((c, i) => {
          const r = results?.[i];
          return (
            <li key={i} className="flex items-start gap-gutter-xs">
              <Ms n={r ? (r.met ? "check_circle" : "cancel") : "radio_button_unchecked"} title={r ? (r.met ? tx("تحقق", "Met") : tx("لم يتحقق", "Not met")) : tx("لم يُفحص", "Not checked")} className={`mt-0.5 shrink-0 text-icon-sm ${r ? (r.met ? "text-success" : "text-light-error dark:text-dark-error") : ""}`} />
              <span className="min-w-0 break-words"><bdi className={TS}>{c}</bdi>{r && <> · <bdi>{r.how}</bdi></>}</span>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/** «تنتظر دورها»: محرّكها عنده أقصى عدد من المهام */
function QueueNote(props: { row: Row; off: boolean; actions: Actions }) {
  const { queued } = props.row;
  if (!queued.length) return null;
  const names = queued.map(engineLabel).join(tx("، ", ", "));
  return (
    <div className={`flex flex-wrap items-center gap-gutter-xs font-label text-label-sm ${TV}`} role="status">
      <Ms n="hourglass_empty" className="text-icon-sm shrink-0" />
      <span className="min-w-0 break-words">{tx("تنتظر دورها على ", "Waiting its turn on ")}<bdi>{names}</bdi></span>
      <button type="button" className="underline underline-offset-2 disabled:opacity-40" disabled={props.off} onClick={() => props.actions.queue(props.row, "start")}>{tx("ابدأ الآن", "Start now")}</button>
      <button type="button" className="underline underline-offset-2 disabled:opacity-40" disabled={props.off} onClick={() => props.actions.queue(props.row, "cancel")}>{tx("إلغاء", "Cancel")}</button>
    </div>
  );
}

/** سطر «تبدأ بعد…» تحت المهمة المربوطة، أو سبب إنها ما بدأت */
function LinkNote(props: { row: Row; off: boolean; actions: Actions }) {
  const r = props.row;
  const after = r.task.after;
  if (!after || r.column !== "todo") return null;
  const before = props.actions.before(r).filter((x) => x.column !== "done");
  const text = after.failed ? L.linkFailed(serverText(after.failed)) : !before.length ? L.linkReady : (after.when === "passed" ? L.startsPassed : after.when === "failed" ? L.startsFailed : L.startsAfter)(before.map((x) => x.task.title).join(tx("» و«", "” and “")), engineLabel(after.engine));
  return (
    <div className={`flex items-center gap-gutter-xs font-label text-label-sm ${after.failed ? "text-light-error dark:text-dark-error" : TV}`}>
      <Ms n={after.failed ? "error" : "link"} className="text-icon-sm shrink-0" />
      <span className="min-w-0 break-words" dir="auto">{text}</span>
      <button type="button" title={L.unlinkTask} aria-label={L.unlinkTaskFor(r.task.title)} disabled={props.off} onClick={() => props.actions.unlink(r)} className={`${ICON_BTN} shrink-0`}>
        <Ms n="link_off" className="text-icon-sm" />
      </button>
    </div>
  );
}

/** تعديل عنوان المهمة وتفاصيلها. محادثة بدأت من المهمة ما تتغيّر، التعديل للمرة الجاية */
function EditPicker(props: { row: Row; actions: Actions; onClose: () => void }) {
  const r = props.row;
  const [title, setTitle] = useState(r.task.title);
  const [detail, setDetail] = useState(r.task.detail ?? "");
  const [done, setDone] = useState((r.task.criteria ?? []).join("\n"));
  const ready = !!title.trim() && !tooMany(done);
  return (
    <form role="dialog" aria-label={L.editTaskFor(r.task.title)} onKeyDown={(e) => e.key === "Escape" && props.onClose()} onSubmit={(e) => { e.preventDefault(); if (ready && props.actions.edit(r, title.trim(), detail.trim(), criteriaLines(done)) !== false) props.onClose(); }} className="absolute end-0 top-full z-bar mt-1 w-80 max-w-[80vw] rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest p-gutter-sm space-y-gutter-sm shadow-lg">
      <input autoFocus type="text" dir={title ? "auto" : undefined} aria-label={L.taskTitle} placeholder={L.taskTitle} maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} className={FIELD} />
      <textarea dir={detail ? "auto" : undefined} aria-label={L.details} placeholder={L.detailsOptional} rows={5} maxLength={4000} value={detail} onChange={(e) => setDetail(e.target.value)} className={`${FIELD} resize-none`} />
      <DoneWhen value={done} onChange={setDone} />
      <div className="flex justify-end gap-gutter-xs">
        <button type="button" onClick={props.onClose} className={`h-7 rounded px-gutter-sm font-label text-label-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>{L.cancel}</button>
        <button type="submit" disabled={!ready} className="h-7 rounded bg-light-primary dark:bg-dark-primary px-gutter-sm font-label text-label-sm text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-40">{L.saveTask}</button>
      </div>
    </form>
  );
}

/** سقف المهمة لحالها. من الكمبيوتر بس، مثل سقف المشروع */
function LimitPicker(props: { row: Row; actions: Actions; onClose: () => void }) {
  const r = props.row;
  const [draft, setDraft] = useState(() => limitsToDraft(r.task.limits));
  const limits = parseLimitsDraft(draft);
  return (
    <form role="dialog" aria-label={L.limitTaskFor(r.task.title)} onKeyDown={(e) => e.key === "Escape" && props.onClose()} onSubmit={(e) => { e.preventDefault(); if (limits) { props.actions.limit(r, limits); props.onClose(); } }} className="absolute end-0 top-full z-bar mt-1 w-64 rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest p-gutter-sm space-y-gutter-sm shadow-lg">
      <p className={`font-body text-body-sm ${TV}`}>{L.limitTaskHint}</p>
      <LimitFields draft={draft} onChange={setDraft} label={`block space-y-1 font-label text-label-sm ${TV}`} input={`${LINK_FIELD} ${TS}`} focus />
      <div className="flex justify-end gap-gutter-xs">
        <button type="button" onClick={props.onClose} className={`h-7 rounded px-gutter-sm font-label text-label-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>{L.cancel}</button>
        <button type="submit" disabled={!limits} className="h-7 rounded bg-light-primary dark:bg-dark-primary px-gutter-sm font-label text-label-sm text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-40">{L.limitSave}</button>
      </div>
    </form>
  );
}

/** سطر السقف تحت المهمة، أو إنها وقفت عنده (سقفها أو سقف المشروع) */
function LimitNote(props: { row: Row }) {
  const r = props.row;
  if (r.column === "done") return null;
  const hit = r.attempts.find((s) => s.limitHit)?.limitHit ?? r.session?.limitHit;
  const text = limitsText(r.task.limits);
  if (!hit && !text) return null;
  return (
    <div className={`flex items-center gap-gutter-xs font-label text-label-sm ${hit ? "text-light-error dark:text-dark-error" : TV}`}>
      <Ms n="hourglass_empty" className="text-icon-sm shrink-0" />
      <span className="min-w-0 break-words">{[...(hit ? [hit === "cost" ? L.limitHitCost : L.limitHitTime] : []), ...(text ? [L.limitNote(text)] : [])].join(" · ")}</span>
    </div>
  );
}

function EnginePicker(props: { engines: Engine[]; max: number; title: string; onStart: (engines: Engine[]) => void; onClose: () => void }) {
  const [chosen, setChosen] = useState<Engine[]>(() => props.engines.slice(0, Math.min(2, props.max)));
  const toggle = (e: Engine) => setChosen((c) => (c.includes(e) ? c.filter((x) => x !== e) : c.length < props.max ? [...c, e] : c));
  return (
    <div role="dialog" aria-label={L.tryEnginesFor(props.title)} onKeyDown={(e) => e.key === "Escape" && props.onClose()} className="absolute end-0 top-full z-bar mt-1 w-64 rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest p-gutter-sm shadow-lg space-y-gutter-sm">
      <p className={`font-body text-body-sm ${TV}`}>{L.tryEnginesHint}</p>
      {props.engines.length ? (
        <ul className="space-y-1">
          {props.engines.map((e) => (
            <li key={e}>
              <label className={`flex items-center gap-gutter-xs font-label text-label-md ${TS}`}>
                <input type="checkbox" checked={chosen.includes(e)} disabled={!chosen.includes(e) && chosen.length >= props.max} onChange={() => toggle(e)} />
                <EngineIcon engine={e} size={14} />
                {engineLabel(e)}
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className={`font-body text-body-sm ${TV}`}>{L.noReadyEngines}</p>
      )}
      <p className={`font-label text-label-sm ${TV}`}>{L.attemptsLeft(props.max)}</p>
      <div className="flex justify-end gap-gutter-xs">
        <button type="button" onClick={props.onClose} className={`h-7 rounded px-gutter-sm font-label text-label-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>{L.cancel}</button>
        <button type="button" autoFocus disabled={!chosen.length} onClick={() => props.onStart(chosen)} className="h-7 rounded bg-light-primary dark:bg-dark-primary px-gutter-sm font-label text-label-sm text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-40">{L.startAttempts(chosen.length)}</button>
      </div>
    </div>
  );
}

function TaskCard(props: { row: Row; off: boolean; actions: Actions }) {
  const r = props.row;
  return (
    <article className={`group rounded-sm border ${r.running ? "border-light-outline dark:border-dark-outline" : "border-light-outline-variant dark:border-dark-outline-variant"} bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest p-gutter-sm space-y-gutter-xs`}>
      <div className="flex items-center justify-between gap-gutter-sm">
        <span className={`font-label text-label-lg ${TS}`} dir="auto">{r.task.title}</span>
        {r.task.team && <span className="team-role small-text" title={r.task.team.goal}>{roleLabel(r.task.team.role)}</span>}
        {r.task.issue && <IssueLink issue={r.task.issue} />}{r.task.source && <SourceLink source={r.task.source} />}
        <StatusBadge row={r} />
      </div>
      {r.task.detail && <p className={`font-body text-body-sm ${TV} line-clamp-2`} dir="auto">{r.task.detail}</p>}
      <CriteriaNote task={r.task} attempts={r.attempts} />
      <AttemptList row={r} actions={props.actions} />
      <QueueNote row={r} off={props.off} actions={props.actions} />
      <LinkNote row={r} off={props.off} actions={props.actions} />
      <LimitNote row={r} />
      <div className={`flex items-center justify-between gap-gutter-sm pt-gutter-xs font-label text-label-sm ${TV}`}>
        <span className="truncate">{r.project}</span>
        <div className="flex items-center gap-gutter-xs">
          <CardActions row={r} off={props.off} actions={props.actions} />
          {r.session && <EngineTag session={r.session} />}
        </div>
      </div>
    </article>
  );
}

function StatusBadge(props: { row: Row }) {
  const r = props.row;
  if (r.column === "done") return <Ms n="check_circle" className="text-icon-sm text-success shrink-0" />;
  if (r.approval) return <span className="shrink-0 rounded-sm bg-warning-container px-gutter-xs py-gutter-xs font-label text-label-sm text-on-warning-container">{L.waitingApproval}</span>;
  if (r.running) return <span className="shrink-0 rounded-sm bg-success-container px-gutter-xs py-gutter-xs font-label text-label-sm text-on-success-container">{L.running}</span>;
  if (r.column === "progress") return <span className={`shrink-0 rounded-sm bg-light-surface-container dark:bg-dark-surface-container px-gutter-xs py-gutter-xs font-label text-label-sm ${TV}`}>{L.waitingForYou}</span>;
  return null;
}

/** رقم الـ Issue اللي جات منه المهمة، يفتحه في GitHub */
function IssueLink(props: { issue: TaskIssue }) {
  const { url } = props.issue;
  return externalHref(url) ? <a href={externalHref(url)} target="_blank" rel={EXTERNAL_REL} title={`${props.issue.repo}#${props.issue.number}`} dir="ltr" className={`shrink-0 font-mono text-mono-sm ${TV} hover:underline`}>#{props.issue.number}</a> : null;
}

/** الحدث اللي بدأت بسببه المهمة، يفتحه في GitHub */
function SourceLink(props: { source: NonNullable<ProjectTask["source"]> }) {
  return externalHref(props.source.url) ? <a href={externalHref(props.source.url)} target="_blank" rel={EXTERNAL_REL} title={props.source.text} className={`max-w-64 truncate font-label text-label-sm ${TV} hover:underline`}><bdi>{props.source.text}</bdi></a> : null;
}

function EngineTag(props: { session: SessionInfo }) {
  return (
    <span className={`inline-flex items-center gap-gutter-xs font-label text-label-sm ${TV} shrink-0`}>
      <EngineIcon engine={props.session.engine} size={12} />
      {engineLabel(props.session.engine)}
    </span>
  );
}

/** أزرار المهمة: فتحها أو بدؤها، والباقي في القائمة */
function CardActions(props: { row: Row; off: boolean; actions: Actions }) {
  return (
    <div className="flex items-center gap-gutter-xs">
      <TaskGo {...props} />
      <TaskMenu {...props} />
    </div>
  );
}

function AddTask(props: { projects: Array<{ key: string; name: string; sessionId: string; general?: true }>; send: (cmd: ClientCommand) => boolean | void; onClose: () => void }) {
  const [project, setProject] = useState(props.projects[0]?.key ?? "");
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [done, setDone] = useState("");
  const target = props.projects.find((p) => p.key === project);
  const submit = () => {
    const t = title.trim();
    if (!t || !target || tooMany(done)) return;
    const d = detail.trim();
    const criteria = criteriaLines(done);
    if (props.send({ type: "add-tasks", sessionId: target.sessionId, ...(target.general ? { general: true as const } : {}), tasks: [{ title: t, ...(d ? { detail: d } : {}), ...(criteria.length ? { criteria } : {}) }] }) !== false) props.onClose();
  };
  return (
    <Modal title={L.newTask} className="form-modal" onClose={props.onClose}>
    <form
      aria-label={L.newTask}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="space-y-gutter-sm"
    >
      {props.projects.length > 1 && (
        <select aria-label={L.project} value={project} onChange={(e) => setProject(e.target.value)} className={FIELD}>
          {props.projects.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
        </select>
      )}
      <input type="text" data-autofocus="" dir={title ? "auto" : undefined} aria-label={L.taskTitle} placeholder={L.taskTitle} maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} className={FIELD} />
      <textarea dir={detail ? "auto" : undefined} aria-label={L.details} placeholder={L.detailsOptional} rows={3} maxLength={2000} value={detail} onChange={(e) => setDetail(e.target.value)} className={`${FIELD} resize-none`} />
      <DoneWhen value={done} onChange={setDone} />
      <div className="flex items-center justify-between">
        <span className={`font-label text-label-sm ${TV} truncate`}>{props.projects.length === 1 ? target?.name : ""}</span>
        <div className="flex items-center gap-gutter-xs">
          <button type="button" onClick={props.onClose} className={`rounded-sm px-gutter-sm py-gutter-xs font-label text-label-sm ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high`}>{L.cancel}</button>
          <button type="submit" disabled={!title.trim() || tooMany(done)} className="rounded-sm bg-light-primary dark:bg-dark-primary px-gutter-sm py-gutter-xs font-label text-label-sm text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-40">{L.add}</button>
        </div>
      </div>
    </form>
    </Modal>
  );
}

/* ===== ARTK1 (stitch_/_3): صف لكل مهمة بنقطة حالة، والمحرّك والمشروع على الطرف، وزر بدء ظاهر ===== */
function ArtkTaskRow(props: { row: Row; off: boolean; actions: Actions }) {
  const r = props.row;
  const dot = r.column === "done"
    ? <Ms n="check_circle" className="text-icon-md text-success shrink-0" />
    : <span className={`size-2.5 rounded-full shrink-0 ${r.approval ? "bg-warning" : r.running ? "bg-light-primary dark:bg-dark-primary" : "bg-light-outline dark:bg-dark-outline"}`} aria-hidden="true" />;
  const badge = r.column === "done"
    ? <span className="shrink-0 rounded-md bg-success-container px-1.5 py-0.5 font-label text-label-sm text-on-success-container">{L.done}</span>
    : r.approval
      ? <span className="shrink-0 rounded-md bg-warning-container px-1.5 py-0.5 font-label text-label-sm text-on-warning-container">{L.waitingApproval}</span>
      : r.running
        ? <span className={`shrink-0 rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface px-1.5 py-0.5 font-label text-label-sm ${TS}`}>{L.running}</span>
        : r.column === "progress"
          ? <span className={`shrink-0 rounded-md bg-light-surface-container dark:bg-dark-surface-container px-1.5 py-0.5 font-label text-label-sm ${TV}`}>{L.waitingForYou}</span>
          : <span className={`shrink-0 rounded-md bg-light-surface-container dark:bg-dark-surface-container px-1.5 py-0.5 font-label text-label-sm ${TV}`}>{L.notStarted}</span>;
  return (
    <article className={`group rounded-xl border ${r.running ? "border-light-primary/50 dark:border-dark-primary/50" : "border-light-outline-variant dark:border-dark-outline-variant"} bg-light-surface-container-low dark:bg-dark-surface-container-low px-gutter-md py-gutter-sm flex items-center justify-between gap-gutter-md shadow-sm`}>
      <div className="min-w-0 flex-1 flex items-start gap-gutter-sm">
        <span className="mt-1.5 inline-flex">{dot}</span>
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-gutter-xs">
            <h3 className={`font-title text-title-md ${TS} truncate`} dir="auto">{r.task.title}</h3>
            {r.task.team && <span className="team-role small-text" title={r.task.team.goal}>{roleLabel(r.task.team.role)}</span>}
            {r.task.issue && <IssueLink issue={r.task.issue} />}{r.task.source && <SourceLink source={r.task.source} />}
            {badge}
          </div>
          {r.task.detail && <p className={`font-body text-body-sm ${TV} line-clamp-1`} dir="auto">{r.task.detail}</p>}
          <CriteriaNote task={r.task} attempts={r.attempts} />
          <AttemptList row={r} actions={props.actions} />
          <QueueNote row={r} off={props.off} actions={props.actions} />
          <LinkNote row={r} off={props.off} actions={props.actions} />
          <LimitNote row={r} />
        </div>
      </div>
      <div className="flex items-center gap-gutter-sm shrink-0">
        <span className={`font-mono text-mono-sm ${TV} truncate max-w-40`} dir="auto">{r.project}</span>
        {r.session && <EngineTag session={r.session} />}
        <CardActions row={r} off={props.off} actions={props.actions} />
      </div>
    </article>
  );
}
