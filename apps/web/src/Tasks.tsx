import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  APPROVAL_MODE_LABEL,
  SCHEDULE_RESULT_LABEL,
  TASK_CONCURRENCY,
  TASK_ENGINES,
  TASK_MAX_DEPS,
  TASK_MAX_TEXT,
  TASK_MAX_TITLE,
  TASK_STATUSES,
  TASK_STATUS_LABEL,
  unmetDeps,
  type ApprovalMode,
  type ClientCommand,
  type SessionInfo,
  type Task,
  type TaskEngine,
  type TaskList,
  type TaskRun,
} from "@kecode/shared";
import { IconChevron, IconClose, IconPlus, IconRetry, IconTrash } from "./icons";
import { Modal } from "./Modal";
import { PlanDialog } from "./PlanDialog";
import { hashFor } from "./nav";
import { PageHead } from "./PageParts";
import { SCHEDULE_TIME_ZONES, initialScheduleForm, lastRunText, lastRunTone, nextRunText, scheduleProblem, type ScheduleForm } from "./scheduleModel";
import { groupProjects, projectKey } from "./sidebarModel";
import { lsGet, lsSet } from "./sessionUi";
import { TasksRail, type TasksSel } from "./TasksRail";
import { EMPTY_VIEW_FILTER, MoveDialog, QuickAdd, TaskGroupSection, TaskRowItem, TasksHeader, type ViewFilter } from "./TasksList";
import "./tasks.css";
import {
  EMPTY_FILTER,
  RUN_RESULT_LABEL,
  ago,
  dependencyOptions,
  engineLabel,
  filterTasks,
  inSmartView,
  groupTasks,
  taskGroup,
  primaryAction,
  PRIMARY_LABEL,
  SMART_VIEW_LABEL,
  type TaskGroup,
  lastRun,
  matchesTask,
  SMART_VIEWS,
  type SmartView,
  runPreview,
  runTone,
  runnable,
  statusCounts,
  taskActions,
  taskStatusLabel,
  taskTone,
  waitingReason,
  type StatusFilter,
  type TaskFilter,
} from "./tasksModel";
import type { PlanEvent, ScheduleState, TasksState } from "./useServer";

type Send = (c: ClientCommand) => boolean;
type Cmd = (c: ClientCommand) => void;
type SaveInput = Extract<ClientCommand, { type: "task-save" }>["task"];

const NEW_LIST = "__new__";
const fullTime = (at: number) => new Date(at).toLocaleString("ar", { dateStyle: "medium", timeStyle: "short" });

/** نافذة المهمة: إنشاء أو تعديل (والحذف من داخلها). تنفتح للتعديل فقط وهي جديدة أو فشلت أو توقفت */
function TaskDialog(props: { task: Task | null; tasks: Task[]; lists: TaskList[]; listId: string; onSave: (t: SaveInput) => void; onDelete?: () => void; onClose: () => void }) {
  const t = props.task;
  const [title, setTitle] = useState(t?.title ?? "");
  const [description, setDescription] = useState(t?.description ?? "");
  const [acceptance, setAcceptance] = useState(t?.acceptance ?? "");
  const [engine, setEngine] = useState<TaskEngine>(t?.engine ?? "claude-code");
  const [mode, setMode] = useState<ApprovalMode>(t?.approvalMode ?? "protected");
  const [listId, setListId] = useState(t?.listId ?? props.listId);
  const [newList, setNewList] = useState("");
  const [deps, setDeps] = useState<string[]>(t?.dependsOn ?? []);
  const [depQuery, setDepQuery] = useState("");
  const options = useMemo(() => dependencyOptions(props.tasks, t?.id ?? null), [props.tasks, t]);
  const q = depQuery.trim().toLowerCase();
  const shownOptions = options.filter((o) => deps.includes(o.id) || !q || o.title.toLowerCase().includes(q));
  const listName = (id: string) => props.lists.find((l) => l.id === id)?.name ?? "";
  const problem = !title.trim()
    ? "العنوان مطلوب."
    : title.length > TASK_MAX_TITLE
      ? `العنوان أطول من ${TASK_MAX_TITLE} حرف.`
      : description.length > TASK_MAX_TEXT || acceptance.length > TASK_MAX_TEXT
        ? "النص أطول من الحد."
        : listId === NEW_LIST && !newList.trim()
          ? "اكتب اسم القائمة الجديدة."
          : deps.length > TASK_MAX_DEPS
            ? `الحد الأقصى ${TASK_MAX_DEPS} اعتمادية.`
            : null;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (problem) return;
    props.onSave({
      ...(t ? { id: t.id } : {}),
      listId: listId === NEW_LIST ? "" : listId,
      ...(listId === NEW_LIST ? { newList: newList.trim() } : {}),
      title: title.trim(),
      description,
      ...(acceptance.trim() ? { acceptance } : {}),
      engine,
      approvalMode: mode,
      dependsOn: deps,
    });
  };
  const toggleDep = (id: string) => setDeps((d) => (d.includes(id) ? d.filter((x) => x !== id) : [...d, id]));
  return (
    <Modal title={t ? "تعديل المهمة" : "مهمة جديدة"} onClose={props.onClose} className="task-dialog">
      <form className="task-form" onSubmit={submit}>
        <label className="field">
          <span>العنوان</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={TASK_MAX_TITLE} dir="auto" required />
        </label>
        <label className="field">
          <span>الوصف</span>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={4} dir="auto" placeholder="وش المطلوب بالضبط؟ الملفات، السياق، القيود…" />
        </label>
        <label className="field">
          <span>
            معايير القبول <small className="muted">(اختياري)</small>
          </span>
          <textarea value={acceptance} onChange={(e) => setAcceptance(e.target.value)} rows={3} dir="auto" placeholder="- الاختبارات تمر&#10;- …" />
        </label>
        <div className="task-form-row">
          <label className="field">
            <span>المحرّك</span>
            <select value={engine} onChange={(e) => setEngine(e.target.value as TaskEngine)}>
              {TASK_ENGINES.map((e) => (
                <option key={e} value={e}>
                  {engineLabel(e)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>وضع الموافقة</span>
            <select value={mode} onChange={(e) => setMode(e.target.value as ApprovalMode)}>
              <option value="protected">{APPROVAL_MODE_LABEL.protected}</option>
              <option value="manual">{APPROVAL_MODE_LABEL.manual}</option>
            </select>
          </label>
          <label className="field">
            <span>القائمة</span>
            <select value={listId} onChange={(e) => setListId(e.target.value)}>
              {props.lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
              <option value={NEW_LIST}>＋ قائمة جديدة…</option>
            </select>
          </label>
        </div>
        {listId === NEW_LIST && (
          <label className="field">
            <span>اسم القائمة الجديدة</span>
            <input value={newList} onChange={(e) => setNewList(e.target.value)} maxLength={TASK_MAX_TITLE} dir="auto" autoFocus placeholder="مثلاً: سبرنت 4" />
          </label>
        )}
        <fieldset className="field task-deps-field">
          <legend>
            تعتمد على <small className="muted">(تبدأ بعد ما تُعتمد كلها في المراجعة)</small>
          </legend>
          {options.length > 6 && <input type="search" className="task-deps-search" placeholder="بحث في المهام…" aria-label="بحث في مهام الاعتماديات" value={depQuery} onChange={(e) => setDepQuery(e.target.value)} dir="auto" />}
          {options.length ? (
            <ul className="task-deps-pick">
              {shownOptions.map((o) => (
                <li key={o.id}>
                  <label>
                    <input type="checkbox" checked={deps.includes(o.id)} onChange={() => toggleDep(o.id)} />
                    <span dir="auto">{o.title}</span>
                    <span className="muted small-text">{listName(o.listId)}</span>
                    <span className={`badge tone-${taskTone(o)}`}>{taskStatusLabel(o)}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small-text">ما فيه مهام ثانية يمدي تعتمد عليها (المهام اللي تعتمد على هذي ما تنعرض: تصنع حلقة).</p>
          )}
        </fieldset>
        <p className="muted small-text">
          {mode === "protected"
            ? "محمي: يوافق تلقائياً على القراءة والتعديل داخل نسخة المهمة فقط. الحذف وخارج المشروع وتثبيت الحزم وأي أمر غير معروف تنتظرك دائماً."
            : "يدوي: كل طلب من الوكيل ينتظر موافقتك."}
        </p>
        <div className="modal-actions">
          {props.onDelete && (
            <button type="button" className="btn small danger" onClick={props.onDelete}>
              <IconTrash size={14} />
              حذف
            </button>
          )}
          {problem && title && <span className="brain-error">{problem}</span>}
          <button type="button" className="btn small push" onClick={props.onClose}>
            إلغاء
          </button>
          <button type="submit" className="btn primary small" disabled={!!problem}>
            حفظ
          </button>
        </div>
      </form>
    </Modal>
  );
}

function PreviewGroup(props: { title: string; empty?: string; children: React.ReactNode[] }) {
  return (
    <section className="task-preview-group">
      <h3>{props.title}</h3>
      {props.children.length ? <ul>{props.children}</ul> : <p className="muted small-text">{props.empty}</p>}
    </section>
  );
}

/** معاينة «تشغيل القائمة»: وش يبدأ الحين، ووش يدخل الطابور، ووش ينتظر اعتمادية؛ التأكيد يشغّل */
function RunPreviewDialog(props: { scope: string; tasks: Task[]; ids: string[]; state: TasksState; onConfirm: (ids: string[]) => void; onClose: () => void }) {
  const plan = runPreview(props.tasks, props.ids, props.state);
  const all = [...plan.start, ...plan.queue, ...plan.wait.map((w) => w.task)];
  return (
    <Modal title={`تشغيل ${props.scope}`} onClose={props.onClose} className="task-dialog">
      <div className="task-preview">
        <p className="muted small-text">
          السقف {props.state.concurrency} مهام متزامنة؛ الشغّال الحين {props.state.active ?? 0}
          {props.state.queued ? ` وفي الطابور ${props.state.queued}` : ""}. كل مهمة تشتغل في جلستها ونسختها المستقلة (worktree) مع عقل المشروع، والمستقلة تشتغل بالتوازي.
        </p>
        <PreviewGroup title="تبدأ الحين" empty="ولا مهمة (السقف ممتلئ أو كلها تنتظر).">
          {plan.start.map((t) => (
            <li key={t.id}>
              <span dir="auto">{t.title}</span>
              <span className="badge tone-accent">{engineLabel(t.engine)}</span>
            </li>
          ))}
        </PreviewGroup>
        {plan.queue.length > 0 && (
          <PreviewGroup title={`تدخل الطابور حتى يفضى مكان (${TASK_STATUS_LABEL.queued})`}>
            {plan.queue.map((t) => (
              <li key={t.id}>
                <span dir="auto">{t.title}</span>
                <span className="badge tone-neutral">{engineLabel(t.engine)}</span>
              </li>
            ))}
          </PreviewGroup>
        )}
        {plan.wait.length > 0 && (
          <PreviewGroup title={`تنتظر اعتماديات (${TASK_STATUS_LABEL.blocked})`}>
            {plan.wait.map((w) => (
              <li key={w.task.id}>
                <span dir="auto">{w.task.title}</span>
                <span className="muted small-text" dir="auto">
                  بانتظار: {w.on.map((d) => `«${d.title}»`).join("، ")}
                </span>
              </li>
            ))}
          </PreviewGroup>
        )}
        <div className="modal-actions">
          <button type="button" className="btn small push" onClick={props.onClose}>
            إلغاء
          </button>
          <button type="button" className="btn primary small" disabled={!all.length} onClick={() => props.onConfirm(all.map((t) => t.id))}>
            تأكيد التشغيل ({all.length})
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** «الجدولة»: جدول يومي واحد للمشروع؛ وقت الموعد يشغّل المهام «الجديدة» في القائمة وقتها (مو لقطة الإعداد) */
function ScheduleDialog(props: { path: string; lists: TaskList[]; state: ScheduleState | undefined; connected: boolean; cmd: Cmd; onClose: () => void }) {
  const cur = props.state?.schedule ?? null;
  const [form, setForm] = useState<ScheduleForm>(() => initialScheduleForm(cur, props.lists[0]?.id ?? "default"));
  const problem = scheduleProblem(form, props.lists.map((l) => l.id));
  const zones = SCHEDULE_TIME_ZONES.includes(form.timeZone) ? SCHEDULE_TIME_ZONES : [form.timeZone, ...SCHEDULE_TIME_ZONES];
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (problem) return;
    props.cmd({ type: "schedule-save", path: props.path, schedule: form });
  };
  return (
    <Modal title="الجدولة" onClose={props.onClose} className="task-dialog">
      <form className="task-form" onSubmit={save}>
        <p className="muted small-text">
          يشتغل مرة باليوم في الوقت المحدد، وبس والخادم شغّال: لو انطفى الخادم وقت الموعد يظهر «فات» عند التشغيل التالي ولا تُشغَّل المهام تلقائياً. وقت الموعد تشتغل المهام «الجديدة» في القائمة وقتها، وتحترم السقف والاعتماديات.
        </p>
        <label className="field">
          <span>القائمة</span>
          <select value={form.listId} onChange={(e) => setForm({ ...form, listId: e.target.value })}>
            {props.lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        <div className="task-form-row">
          <label className="field">
            <span>الوقت</span>
            <input type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} required />
          </label>
          <label className="field">
            <span>المنطقة الزمنية</span>
            <input list="schedule-zones" value={form.timeZone} onChange={(e) => setForm({ ...form, timeZone: e.target.value })} dir="ltr" />
            <datalist id="schedule-zones">
              {zones.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
          </label>
        </div>
        <label className="check">
          <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
          <span>مفعّل</span>
        </label>
        {cur && (
          <dl className="schedule-status">
            <dt>الموعد الجاي</dt>
            <dd>{nextRunText(cur)}</dd>
            <dt>آخر تشغيل مجدول</dt>
            <dd>
              {cur.lastRun && <span className={`badge tone-${lastRunTone(cur.lastRun.result)}`}>{SCHEDULE_RESULT_LABEL[cur.lastRun.result]}</span>} {lastRunText(cur.lastRun, cur.timeZone)}
            </dd>
          </dl>
        )}
        {(problem || props.state?.error) && (
          <p className="notice-bar" role="alert">
            {problem ?? props.state?.error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="btn small push" onClick={props.onClose}>
            إغلاق
          </button>
          <button type="submit" className="btn primary small" disabled={!props.connected || !!problem}>
            حفظ
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** أزرار حالة المهمة (في السطر الموسّع وفي اللوحة) */
function TaskButtons(props: { task: Task; path: string; cmd: Cmd; connected: boolean; onEdit: () => void }) {
  const { task: t, path, cmd } = props;
  const a = taskActions(t);
  const off = !props.connected;
  return (
    <span className="task-actions">
      {a.run && (
        <button type="button" className="btn small primary" disabled={off} onClick={() => cmd({ type: "task-run", path, taskId: t.id })}>
          تشغيل
        </button>
      )}
      {a.retry && (
        <button type="button" className="btn small primary" disabled={off} onClick={() => cmd({ type: "task-retry", path, taskId: t.id })}>
          <IconRetry size={14} />
          إعادة المحاولة
        </button>
      )}
      {a.dequeue && (
        <button type="button" className="btn small" disabled={off} onClick={() => cmd({ type: "task-dequeue", path, taskId: t.id })}>
          {t.status === "blocked" ? "إلغاء الانتظار" : "إخراج من الطابور"}
        </button>
      )}
      {a.approve && (
        <button type="button" className="btn small primary" disabled={off} title="اعتماد المهمة بدون دمج؛ الدمج وPR من صفحة المراجعة فقط (قرار المراجعة يعتمدها كمان). الاعتماد يفك انتظار المهام المعتمدة عليها" onClick={() => cmd({ type: "task-approve", path, taskId: t.id })}>
          اعتماد
        </button>
      )}
      {a.edit && (
        <button type="button" className="btn small" disabled={off} onClick={props.onEdit}>
          تعديل
        </button>
      )}
      {a.reset && (
        <button type="button" className="btn small" disabled={off} onClick={() => cmd({ type: "task-reset", path, taskId: t.id })}>
          إرجاع لجديدة
        </button>
      )}
    </span>
  );
}

function LastRunCell({ run }: { run?: TaskRun }) {
  if (!run) return <span className="muted">—</span>;
  return (
    <span className="task-lastrun" title={fullTime(run.startedAt)}>
      <span className="muted small-text">{ago(run.endedAt ?? run.startedAt)}</span>
      <span className={`badge tone-${runTone(run)}`}>{RUN_RESULT_LABEL[run.result ?? "running"]}</span>
    </span>
  );
}

/** سبب الفشل أو التوقف: آخر خطأ والأمر الفاشل، و«إعادة المحاولة» */
function FailureBox(props: { task: Task; onRetry?: () => void }) {
  const t = props.task;
  const fc = t.failedCommand;
  return (
    <div className="task-failure" role="alert">
      <strong>{t.status === "stopped" ? "سبب التوقف" : "سبب الفشل"}</strong>
      <p dir="auto">{t.error ?? "—"}</p>
      {fc && (
        <div className="task-failed-cmd">
          <span className="muted small-text">آخر أمر فشل{fc.exitCode !== null ? ` (رمز الخروج ${fc.exitCode})` : ""}:</span>
          <code dir="ltr">{fc.command}</code>
          {fc.output && <pre dir="ltr">{fc.output}</pre>}
        </div>
      )}
      <button type="button" className="btn small primary" disabled={!props.onRetry} onClick={props.onRetry}>
        <IconRetry size={14} />
        إعادة المحاولة
      </button>
    </div>
  );
}

/** لوحة تفاصيل المهمة المختارة */
function TaskDetails(props: { task: Task; tasks: Task[]; lists: TaskList[]; path: string; cmd: Cmd; connected: boolean; alive: Set<string>; onEdit: () => void; onSelect: (id: string) => void; onOpenSession: (id: string) => void; onClose: () => void }) {
  const { task: t, tasks } = props;
  const byId = new Map(tasks.map((x) => [x.id, x]));
  const deps = (t.dependsOn ?? []).map((id) => byId.get(id)).filter((x): x is Task => !!x);
  const dependents = tasks.filter((x) => x.dependsOn?.includes(t.id));
  const reason = waitingReason(t, tasks);
  const unmet = unmetDeps(t, tasks);
  const runs = [...(t.runs ?? [])].reverse();
  const listName = props.lists.find((l) => l.id === t.listId)?.name;
  const taskLink = (x: Task) => (
    <li key={x.id}>
      <button type="button" className="task-title-btn" onClick={() => props.onSelect(x.id)} dir="auto">
        {x.title}
      </button>
      <span className={`badge tone-${taskTone(x)}`}>{taskStatusLabel(x)}</span>
    </li>
  );
  return (
    <aside className="task-details" aria-label={`تفاصيل ${t.title}`}>
      <header className="task-details-head">
        <h2 dir="auto">{t.title}</h2>
        <button type="button" className="icon-btn" aria-label="إغلاق التفاصيل" onClick={props.onClose}>
          <IconClose size={14} />
        </button>
      </header>
      <div className="task-details-meta">
        <span className={`badge tone-${taskTone(t)}`}>{taskStatusLabel(t)}</span>
        <span className="badge tone-neutral">{engineLabel(t.engine)}</span>
        <span className={`badge ${t.approvalMode === "protected" ? "tone-success" : "tone-neutral"}`}>{APPROVAL_MODE_LABEL[t.approvalMode]}</span>
        {listName && <span className="muted small-text">{listName}</span>}
      </div>
      <TaskButtons task={t} path={props.path} cmd={props.cmd} connected={props.connected} onEdit={props.onEdit} />
      {!taskActions(t).edit && (
        <p className="muted small-text">
          التعديل وتغيير المحرّك متاح وهي «{TASK_STATUS_LABEL.new}» أو «{TASK_STATUS_LABEL.failed}» أو «{TASK_STATUS_LABEL.stopped}» فقط.
        </p>
      )}

      {(t.status === "failed" || t.status === "stopped") && <FailureBox task={t} onRetry={props.connected ? () => props.cmd({ type: "task-retry", path: props.path, taskId: t.id }) : undefined} />}

      {reason && (
        <section className="task-section">
          <h3>العوائق</h3>
          <p className="task-blocked" dir="auto">
            {reason}
          </p>
        </section>
      )}

      <section className="task-section">
        <h3>الوصف</h3>
        {t.description.trim() ? (
          <p className="task-text" dir="auto">
            {t.description}
          </p>
        ) : (
          <p className="muted small-text">بدون وصف.</p>
        )}
      </section>
      {t.acceptance && (
        <section className="task-section">
          <h3>معايير القبول</h3>
          <p className="task-text" dir="auto">
            {t.acceptance}
          </p>
        </section>
      )}

      <section className="task-section">
        <h3>الاعتماديات</h3>
        {deps.length ? <ul className="task-dep-list">{deps.map(taskLink)}</ul> : <p className="muted small-text">ما تعتمد على شي.</p>}
        {deps.length > 0 && !unmet.length && <p className="muted small-text">كل اعتمادياتها مكتملة.</p>}
        {dependents.length > 0 && (
          <>
            <h4>تعتمد عليها</h4>
            <ul className="task-dep-list">{dependents.map(taskLink)}</ul>
          </>
        )}
      </section>

      <section className="task-section">
        <h3>سجل التشغيل</h3>
        {runs.length ? (
          <ol className="task-runs">
            {runs.map((r, i) => (
              <li key={`${r.sessionId}-${i}`}>
                <div className="task-run-head">
                  <span className={`badge tone-${runTone(r)}`}>{RUN_RESULT_LABEL[r.result ?? "running"]}</span>
                  <span className="muted small-text">{fullTime(r.startedAt)}</span>
                  <span className="badge tone-neutral">{engineLabel(r.engine)}</span>
                </div>
                {r.error && (
                  <p className="task-error small-text" dir="auto">
                    {r.error}
                  </p>
                )}
                <div className="task-actions">
                  {props.alive.has(r.sessionId) ? (
                    <>
                      <button type="button" className="btn small" onClick={() => props.onOpenSession(r.sessionId)}>
                        عرض التشغيل
                      </button>
                      <a className="btn small" href={hashFor({ page: "review", session: r.sessionId })}>
                        مراجعة التغييرات
                      </a>
                    </>
                  ) : (
                    <span className="muted small-text">الجلسة محذوفة</span>
                  )}
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted small-text">ما اشتغلت بعد.</p>
        )}
      </section>
    </aside>
  );
}

/** صف في القائمة: المهمة ومشروعها (العروض الذكية تجمع من كل المشاريع) */
interface TaskRow {
  task: Task;
  path: string;
  key: string;
  project: string;
}

const RAIL_KEY = "kecode.tasks.rail";
const DRAWER_KEY = "kecode.tasks.drawerW";
const DRAWER_MIN = 340;
const DRAWER_MAX = 720;
const clampDrawer = (w: number) => Math.round(Math.min(DRAWER_MAX, Math.max(DRAWER_MIN, w)));

/** صفحة المهام: شريط القوائم والعروض الذكية · قائمة المهام · لوحة التفاصيل (تنفتح بالاختيار) */
export function TasksPage(props: { initialDir?: string | null; initialStatus?: StatusFilter; openNew?: boolean; registered?: { dir: string; name: string }[]; sessions: SessionInfo[]; tasks: Record<string, TasksState>; schedules?: Record<string, ScheduleState>; plans?: Record<string, PlanEvent>; connected: boolean; send: Send; chatsDir?: string; onOpenSession: (id: string) => void }) {
  const chatsKey = props.chatsDir ? projectKey(props.chatsDir) : null;
  const projects = useMemo(() => {
    const fromSessions = groupProjects(props.sessions).filter((p) => p.key !== chatsKey);
    // مشاريع السجل بدون جلسات تظهر أيضاً (تُضاف لها مهام قبل أي جلسة)
    const known = new Set(fromSessions.map((p) => p.key));
    const extra = (props.registered ?? []).filter((r) => projectKey(r.dir) !== chatsKey && !known.has(projectKey(r.dir))).map((r) => ({ key: projectKey(r.dir), dir: r.dir, name: r.name, sessions: [], lastActivity: 0 }));
    return [...fromSessions, ...extra];
  }, [props.sessions, props.registered, chatsKey]);
  const [dir, setDir] = useState<string | null>(props.initialDir ?? null);
  const current = projects.find((p) => dir !== null && projectKey(p.dir) === projectKey(dir)) ?? projects[0];
  const curDir = current?.dir;
  const { send, connected } = props;
  const [filter, setFilter] = useState<TaskFilter>({ ...EMPTY_FILTER, status: props.initialStatus ?? "all" });
  const [sel, setSel] = useState<TasksSel>(() => (props.initialStatus === "failed" ? { kind: "smart", id: "failed" } : props.initialStatus === "running" ? { kind: "smart", id: "running" } : props.initialStatus === "review" ? { kind: "smart", id: "mine" } : { kind: "list", id: "all" }));
  const [dialog, setDialog] = useState<{ task: Task | null; listId: string; path: string } | null>(null);
  const [selected, setSelected] = useState<{ key: string; id: string } | null>(null);
  const [preview, setPreview] = useState<string[] | null>(null);
  const [schedule, setSchedule] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [railOpen, setRailOpen] = useState(() => lsGet(RAIL_KEY) !== "0");
  const [drawerW, setDrawerW] = useState(() => clampDrawer(Number(lsGet(DRAWER_KEY)) || 420));

  useEffect(() => {
    if (connected && curDir) {
      send({ type: "tasks-get", path: curDir });
      send({ type: "schedule-get", path: curDir });
    }
  }, [curDir, connected, send]);
  // العروض الذكية تجمع من كل المشاريع: نجيب مهام اللي ما وصلت
  useEffect(() => {
    if (!connected) return;
    for (const p of projects) if (!props.tasks[p.key]) send({ type: "tasks-get", path: p.dir });
  }, [connected, projects.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // «+ مهمة جديدة» من النظرة العامة: تفتح النافذة أول ما تجهز لوحة المشروع (مرة وحدة)
  const wantNew = useRef(!!props.openNew);
  // مشروع ثاني: القائمة المختارة ما تنطبق
  useEffect(() => {
    setSel((s) => (s.kind === "list" ? { kind: "list", id: "all" } : s));
  }, [curDir]);

  const state = curDir ? props.tasks[projectKey(curDir)] : undefined;
  const scheduleState = curDir ? props.schedules?.[projectKey(curDir)] : undefined;
  const sched = scheduleState?.schedule ?? null;
  const tasks = useMemo(() => state?.tasks ?? [], [state]);
  const alive = useMemo(() => new Set(props.sessions.map((s) => s.id)), [props.sessions]);
  const sessionStatus = useMemo(() => new Map(props.sessions.map((s) => [s.id, s.status as string])), [props.sessions]);
  const stOf = (t: Task) => (t.sessionId ? sessionStatus.get(t.sessionId) : undefined);
  const listCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of tasks) m.set(t.listId, (m.get(t.listId) ?? 0) + 1);
    return m;
  }, [tasks]);
  // كل المهام المحمّلة من كل المشاريع (للعروض الذكية)
  const allRows = useMemo(() => projects.flatMap((p) => (props.tasks[p.key]?.tasks ?? []).map((t): TaskRow => ({ task: t, path: p.dir, key: p.key, project: p.name }))), [projects, props.tasks]);
  const smartCounts = useMemo(() => Object.fromEntries(SMART_VIEWS.map((v) => [v, allRows.filter((r) => inSmartView(v, r.task, r.task.sessionId ? sessionStatus.get(r.task.sessionId) : undefined)).length])) as Record<SmartView, number>, [allRows, sessionStatus]);
  // القائمة المختارة انحذفت: الكل
  const listSel = sel.kind === "list" && sel.id !== "all" && !state?.lists.some((l) => l.id === sel.id) ? "all" : sel.kind === "list" ? sel.id : "all";
  const scopeRows: TaskRow[] = useMemo(() => {
    if (sel.kind === "smart") return allRows.filter((r) => inSmartView(sel.id, r.task, r.task.sessionId ? sessionStatus.get(r.task.sessionId) : undefined));
    if (!current) return [];
    return tasks.filter((t) => listSel === "all" || t.listId === listSel).map((t) => ({ task: t, path: current.dir, key: current.key, project: current.name }));
  }, [sel, allRows, tasks, listSel, current, sessionStatus]);
  const [vf, setVf] = useState<ViewFilter>(EMPTY_VIEW_FILTER);
  const shown = useMemo(
    () => scopeRows.filter((r) => matchesTask(r.task, { ...EMPTY_FILTER, query: filter.query }) && (vf.engine === "all" || r.task.engine === vf.engine) && (vf.status === "all" || r.task.status === vf.status) && (vf.mode === "all" || r.task.approvalMode === vf.mode)),
    [scopeRows, filter.query, vf],
  );
  const groups = useMemo(() => groupTasks(shown, (r) => taskGroup(r.task, r.task.sessionId ? sessionStatus.get(r.task.sessionId) : undefined)), [shown, sessionStatus]);
  /** المجموعات المطوية (المكتملة مطوية افتراضياً) */
  const [collapsed, setCollapsed] = useState<Set<TaskGroup>>(() => new Set(["done"]));
  const toggleGroup = (g: TaskGroup) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(g)) n.delete(g);
      else n.add(g);
      return n;
    });
  const [moveFor, setMoveFor] = useState<TaskRow | null>(null);
  const quickRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const selRow = selected ? allRows.find((r) => r.key === selected.key && r.task.id === selected.id) : undefined;
  useEffect(() => {
    if (!wantNew.current || !state) return;
    wantNew.current = false;
    setDialog({ task: null, listId: state.lists[0]?.id ?? "default", path: curDir! });
  }, [state]);
  // Esc يقفل لوحة التفاصيل (برا الحقول والنوافذ)
  useEffect(() => {
    if (!selRow) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.("input, textarea, select, [role='menu'], .modal-backdrop")) return;
      setSelected(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [!!selRow]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!current || !curDir) {
    return (
      <div className="page tasks-page">
        <PageHead title="المهام" />
        <div className="empty" role="status">
          <h2>ما فيه مشاريع بعد</h2>
          <p>ابدأ جلسة في مجلد مشروع (مستودع git)، وبعدها تقدر تضيف له مهام هنا وتشغّلها كل وحدة في نسخة مستقلة.</p>
        </div>
      </div>
    );
  }

  const path = curDir;
  const cmd: Cmd = (c) => void send(c);
  const curList = sel.kind === "list" ? state?.lists.find((l) => l.id === listSel) : undefined;
  const ready = sel.kind === "list" ? runnable(tasks, listSel) : [];
  const scope = curList ? `«${curList.name}»` : "كل القوائم";
  const removeList = (l: TaskList) => {
    const n = tasks.filter((t) => t.listId === l.id).length;
    if (!window.confirm(n ? `حذف «${l.name}» مع ${n} مهمة فيها؟` : `حذف «${l.name}»؟`)) return;
    cmd({ type: "task-list-delete", path, listId: l.id });
  };
  const toggleRail = () =>
    setRailOpen((v) => {
      lsSet(RAIL_KEY, v ? "0" : "1");
      return !v;
    });
  const select = (r: TaskRow) => setSelected({ key: r.key, id: r.task.id });
  /** محرّك المشروع الافتراضي: محرّك آخر جلسة فيه (لو يشغّل مهام)، وإلا Claude */
  const defaultEngine: TaskEngine = (() => {
    const e = current.sessions[0]?.engine;
    return e && (TASK_ENGINES as readonly string[]).includes(e) ? (e as TaskEngine) : "claude-code";
  })();
  const fields = (t: Task) => ({ listId: t.listId, title: t.title, description: t.description, ...(t.acceptance ? { acceptance: t.acceptance } : {}), engine: t.engine, approvalMode: t.approvalMode, dependsOn: t.dependsOn ?? [] });
  const quickAdd = (title: string) => {
    const listId = listSel === "all" ? (state?.lists[0]?.id ?? "default") : listSel;
    cmd({ type: "task-save", path, task: { listId, title, description: "", engine: defaultEngine, approvalMode: "protected", dependsOn: [] } });
  };
  const duplicate = (r: TaskRow) => {
    const title = `${r.task.title} (نسخة)`.slice(0, TASK_MAX_TITLE);
    cmd({ type: "task-save", path: r.path, task: { ...fields(r.task), title } });
  };
  const removeTask = (r: TaskRow) => {
    if (!window.confirm(`حذف «${r.task.title}»؟`)) return;
    cmd({ type: "task-delete", path: r.path, taskId: r.task.id });
    if (selected?.id === r.task.id) setSelected(null);
  };
  const doPrimary = (r: TaskRow) => {
    const pa = primaryAction(r.task);
    if (pa === "run") cmd({ type: "task-run", path: r.path, taskId: r.task.id });
    else if (pa === "retry" || pa === "resume") cmd({ type: "task-retry", path: r.path, taskId: r.task.id });
    else if (pa === "review" && r.task.sessionId) window.location.hash = hashFor({ page: "review", session: r.task.sessionId });
    else if (pa === "open" && r.task.sessionId) props.onOpenSession(r.task.sessionId);
  };
  /** ↑↓ Home End بين صفوف القائمة */
  const moveFocus = (d: 1 | -1 | "first" | "last", from: HTMLElement) => {
    const all = [...(listRef.current?.querySelectorAll<HTMLElement>(".tk-row-btn") ?? [])];
    if (!all.length) return;
    const i = all.indexOf(from);
    const next = d === "first" ? all[0] : d === "last" ? all[all.length - 1] : all[Math.max(0, Math.min(all.length - 1, i + d))];
    next?.focus();
  };
  /** سحب حافة اللوحة: العرض من نهاية الصفحة لمكان المؤشر */
  const startResize = (e: React.PointerEvent) => {
    const el = (e.currentTarget as HTMLElement).parentElement;
    if (!el) return;
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === "rtl";
    let last = drawerW;
    const move = (ev: PointerEvent) => {
      last = clampDrawer(rtl ? ev.clientX - rect.left : rect.right - ev.clientX);
      setDrawerW(last);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("ch-resizing");
      lsSet(DRAWER_KEY, String(last));
    };
    document.body.classList.add("ch-resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const resizeByKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const rtl = getComputedStyle(e.currentTarget as HTMLElement).direction === "rtl";
    const w = clampDrawer(drawerW + ((e.key === "ArrowRight") === rtl ? 16 : -16));
    setDrawerW(w);
    lsSet(DRAWER_KEY, String(w));
  };

  return (
    <div className={`tk-page ${railOpen ? "" : "rail-closed"} ${selRow ? "with-drawer" : ""}`} style={{ "--tk-drawer-w": `${drawerW}px` } as React.CSSProperties}>
      <TasksRail
        open={railOpen}
        onToggle={toggleRail}
        projects={projects}
        current={current.dir}
        onProject={setDir}
        smartCounts={smartCounts}
        lists={state?.lists ?? []}
        listCounts={listCounts}
        total={tasks.length}
        sel={sel}
        onSel={setSel}
        connected={connected}
        onNewList={(name) => cmd({ type: "task-list-save", path, list: { name } })}
        onRenameList={(l, name) => cmd({ type: "task-list-save", path, list: { id: l.id, name } })}
        onDeleteList={removeList}
      />

      <section className="tk-center" aria-label="المهام">
        <TasksHeader
          title={sel.kind === "smart" ? SMART_VIEW_LABEL[sel.id] : (curList?.name ?? "كل القوائم")}
          count={shown.length}
          query={filter.query}
          onQuery={(query) => setFilter({ ...filter, query })}
          filter={vf}
          onFilter={setVf}
          connected={connected}
          canProject={!!state}
          scheduleOn={!!sched?.enabled}
          scheduleTitle={sched ? `الجدولة · الموعد الجاي: ${nextRunText(sched)}` : "الجدولة: تشغيل قائمة تلقائياً كل يوم في وقت محدد"}
          runCount={ready.length}
          runTitle={sel.kind === "smart" ? "تشغيل القائمة من قوائم المشروع" : ready.length ? `تشغيل القائمة: معاينة ${ready.length} مهمة جديدة في ${scope} قبل التشغيل` : `ما فيه مهام جديدة في ${scope}`}
          onPlan={() => setPlanning(true)}
          onSchedule={() => setSchedule(true)}
          onRun={() => setPreview(ready.map((t) => t.id))}
          onNew={() => setDialog({ task: null, listId: curList?.id ?? state?.lists[0]?.id ?? "default", path })}
        />
        {state?.error && (
          <p className="notice-bar" role="alert">
            {state.error}
          </p>
        )}
        <div className="tk-scroll" ref={listRef}>
          {sel.kind === "list" && state && <QuickAdd inputRef={quickRef} disabled={!connected} listName={curList?.name} onAdd={quickAdd} />}
          {!state && sel.kind === "list" ? (
            <p className="muted tk-loading">جارٍ التحميل…</p>
          ) : (
            groups.map((g) => (
              <TaskGroupSection key={g.group} group={g.group} count={g.items.length} collapsed={collapsed.has(g.group)} onToggle={() => toggleGroup(g.group)}>
                {g.items.map((r) => {
                  const t = r.task;
                  const a = taskActions(t);
                  const pa = primaryAction(t);
                  const unmet = t.status === "blocked" ? unmetDeps(t, props.tasks[r.key]?.tasks ?? []) : [];
                  const quick = pa && pa !== "review" && pa !== "open" ? pa : null;
                  return (
                    <TaskRowItem
                      key={`${r.key}:${t.id}`}
                      task={t}
                      mine={g.group === "mine"}
                      blockedOn={unmet.length ? `بانتظار: «${unmet[0].title}»${unmet.length > 1 ? ` +${unmet.length - 1}` : ""}` : undefined}
                      project={sel.kind === "smart" ? r.project : undefined}
                      selected={selRow === r}
                      onFocusMove={moveFocus}
                      menu={{
                        onOpen: () => select(r),
                        primaryLabel: quick ? PRIMARY_LABEL[quick] : undefined,
                        onPrimary: connected && quick ? () => doPrimary(r) : undefined,
                        onDuplicate: connected ? () => duplicate(r) : undefined,
                        onMove: connected && a.edit ? () => setMoveFor(r) : undefined,
                        onDelete: connected && a.remove ? () => removeTask(r) : undefined,
                      }}
                    />
                  );
                })}
              </TaskGroupSection>
            ))
          )}
        </div>
      </section>

      {selRow && (
        <aside className="tk-drawer" aria-label={`تفاصيل ${selRow.task.title}`}>
          <div className="tk-resize" role="separator" aria-orientation="vertical" aria-label="عرض لوحة التفاصيل" aria-valuenow={drawerW} tabIndex={0} onPointerDown={startResize} onKeyDown={resizeByKey} />
          <TaskDetails
            task={selRow.task}
            tasks={props.tasks[selRow.key]?.tasks ?? []}
            lists={props.tasks[selRow.key]?.lists ?? []}
            path={selRow.path}
            cmd={cmd}
            connected={connected}
            alive={alive}
            onEdit={() => setDialog({ task: selRow.task, listId: selRow.task.listId, path: selRow.path })}
            onSelect={(id) => setSelected({ key: selRow.key, id })}
            onOpenSession={props.onOpenSession}
            onClose={() => setSelected(null)}
          />
        </aside>
      )}

      {dialog && props.tasks[projectKey(dialog.path)] && (
        <TaskDialog
          task={dialog.task}
          tasks={props.tasks[projectKey(dialog.path)].tasks}
          lists={props.tasks[projectKey(dialog.path)].lists}
          listId={dialog.listId}
          onClose={() => setDialog(null)}
          onSave={(task) => {
            cmd({ type: "task-save", path: dialog.path, task });
            setDialog(null);
          }}
          onDelete={
            dialog.task && taskActions(dialog.task).remove
              ? () => {
                  if (!window.confirm(`حذف «${dialog.task!.title}»؟`)) return;
                  cmd({ type: "task-delete", path: dialog.path, taskId: dialog.task!.id });
                  if (selected?.id === dialog.task!.id) setSelected(null);
                  setDialog(null);
                }
              : undefined
          }
        />
      )}
      {preview && state && (
        <RunPreviewDialog
          scope={scope}
          tasks={tasks}
          ids={preview}
          state={state}
          onClose={() => setPreview(null)}
          onConfirm={(ids) => {
            cmd({ type: "task-run-many", path, taskIds: ids });
            setPreview(null);
          }}
        />
      )}
      {moveFor && props.tasks[moveFor.key] && (
        <MoveDialog
          task={moveFor.task}
          lists={props.tasks[moveFor.key].lists}
          onClose={() => setMoveFor(null)}
          onMove={(listId) => {
            cmd({ type: "task-save", path: moveFor.path, task: { ...fields(moveFor.task), id: moveFor.task.id, listId } });
            setMoveFor(null);
          }}
        />
      )}
      {schedule && state && <ScheduleDialog path={path} lists={state.lists} state={scheduleState} connected={connected} cmd={cmd} onClose={() => setSchedule(false)} />}
      {planning && state && <PlanDialog path={path} lists={state.lists} listId={curList?.id ?? state.lists[0]?.id ?? "default"} plans={props.plans ?? {}} connected={connected} send={cmd} onClose={() => setPlanning(false)} />}
    </div>
  );
}
