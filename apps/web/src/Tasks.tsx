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
import {
  EMPTY_FILTER,
  RUN_RESULT_LABEL,
  ago,
  dependencyOptions,
  engineLabel,
  filterTasks,
  lastRun,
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

/** صفحة المهام: جدول مهام المشروع مع فلترة، ولوحة تفاصيل، وتشغيل بمعاينة */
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
  const [dialog, setDialog] = useState<{ task: Task | null; listId: string } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [preview, setPreview] = useState<string[] | null>(null);
  const [schedule, setSchedule] = useState(false);
  const [planning, setPlanning] = useState(false);

  useEffect(() => {
    if (connected && curDir) {
      send({ type: "tasks-get", path: curDir });
      send({ type: "schedule-get", path: curDir });
    }
  }, [curDir, connected, send]);
  // «+ مهمة جديدة» من النظرة العامة: تفتح النافذة أول ما تجهز لوحة المشروع (مرة وحدة)
  const wantNew = useRef(!!props.openNew);
  // مشروع ثاني: فلتر القائمة والاختيار ما ينطبقون
  useEffect(() => {
    setFilter((f) => ({ ...f, list: "all" }));
    setSelected(null);
  }, [curDir]);

  const state = curDir ? props.tasks[projectKey(curDir)] : undefined;
  const scheduleState = curDir ? props.schedules?.[projectKey(curDir)] : undefined;
  const sched = scheduleState?.schedule ?? null;
  const tasks = useMemo(() => state?.tasks ?? [], [state]);
  const alive = useMemo(() => new Set(props.sessions.map((s) => s.id)), [props.sessions]);
  const counts = useMemo(() => statusCounts(tasks), [tasks]);
  const listOf = useMemo(() => new Map((state?.lists ?? []).map((l) => [l.id, l.name])), [state]);
  // القائمة المختارة انحذفت: الكل
  const view = useMemo(() => (filter.list === "all" || listOf.has(filter.list) ? filter : { ...filter, list: "all" }), [filter, listOf]);
  const shown = useMemo(() => filterTasks(tasks, view), [tasks, view]);
  const selTask = selected ? tasks.find((t) => t.id === selected) : undefined;
  useEffect(() => {
    if (!wantNew.current || !state) return;
    wantNew.current = false;
    setDialog({ task: null, listId: state.lists[0]?.id ?? "default" });
  }, [state]);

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
  const curList = state?.lists.find((l) => l.id === view.list);
  const ready = runnable(tasks, view.list);
  const scope = curList ? `«${curList.name}»` : "كل القوائم";
  const newList = () => {
    const name = window.prompt("اسم القائمة الجديدة")?.trim();
    if (name) cmd({ type: "task-list-save", path, list: { name } });
  };
  const renameList = (l: TaskList) => {
    const name = window.prompt("اسم القائمة", l.name)?.trim();
    if (name && name !== l.name) cmd({ type: "task-list-save", path, list: { id: l.id, name } });
  };
  const removeList = (l: TaskList) => {
    const n = tasks.filter((t) => t.listId === l.id).length;
    if (!window.confirm(n ? `حذف «${l.name}» مع ${n} مهمة فيها؟` : `حذف «${l.name}»؟`)) return;
    cmd({ type: "task-list-delete", path, listId: l.id });
  };
  const toggle = (id: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const edit = (t: Task) => setDialog({ task: t, listId: t.listId });
  const filtered = view.list !== "all" || view.status !== "all" || view.engine !== "all" || !!view.query.trim();

  return (
    <div className="page tasks-page">
      <PageHead title="المهام" sub="كل مهمة تشتغل في جلسة ونسخة مستقلة (worktree) مع عقل المشروع؛ المعتمدة على غيرها تبدأ بعد ما تُعتمد اعتمادياتها في المراجعة." />

      <div className="tasks-toolbar" role="toolbar" aria-label="أدوات المهام">
        <label className="field compact">
          <span>المشروع</span>
          <select value={current.dir} onChange={(e) => setDir(e.target.value)}>
            {projects.map((p) => (
              <option key={p.key} value={p.dir}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <input className="tasks-search" type="search" placeholder="بحث في المهام…" aria-label="بحث في المهام" value={filter.query} onChange={(e) => setFilter({ ...filter, query: e.target.value })} dir="auto" />
        <label className="field compact">
          <span>القائمة</span>
          <select
            value={view.list}
            onChange={(e) => {
              if (e.target.value === NEW_LIST) return newList();
              setFilter({ ...filter, list: e.target.value });
            }}
          >
            <option value="all">كل القوائم ({tasks.length})</option>
            {(state?.lists ?? []).map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} ({tasks.filter((t) => t.listId === l.id).length})
              </option>
            ))}
            <option value={NEW_LIST} disabled={!connected}>
              ＋ قائمة جديدة…
            </option>
          </select>
        </label>
        {curList && (
          <span className="tasks-list-tools">
            <button type="button" className="btn small" disabled={!connected} onClick={() => renameList(curList)}>
              إعادة تسمية
            </button>
            <button type="button" className="icon-btn" aria-label={`حذف القائمة ${curList.name}`} title="حذف القائمة" disabled={!connected} onClick={() => removeList(curList)}>
              <IconTrash size={14} />
            </button>
          </span>
        )}
        <label className="field compact">
          <span>الحالة</span>
          <select value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value as StatusFilter })}>
            <option value="all">الكل ({counts.all})</option>
            <option value="open">المفتوحة ({counts.open})</option>
            {TASK_STATUSES.map((s) => (
              <option key={s} value={s}>
                {TASK_STATUS_LABEL[s]} ({counts[s]})
              </option>
            ))}
          </select>
        </label>
        <label className="field compact">
          <span>المحرّك</span>
          <select value={filter.engine} onChange={(e) => setFilter({ ...filter, engine: e.target.value as TaskFilter["engine"] })}>
            <option value="all">الكل</option>
            {TASK_ENGINES.map((e) => (
              <option key={e} value={e}>
                {engineLabel(e)}
              </option>
            ))}
          </select>
        </label>
        <span className="tasks-toolbar-actions">
          <button type="button" className="btn small" disabled={!connected || !state} onClick={() => setDialog({ task: null, listId: curList?.id ?? state?.lists[0]?.id ?? "default" })}>
            <IconPlus size={14} />
            مهمة جديدة
          </button>
          <button type="button" className="btn small" disabled={!connected || !state} title="المخطّط يقرأ المشروع ويقترح مهاماً بمسودة تعدّلها قبل الحفظ" onClick={() => setPlanning(true)}>
            إنشاء خطة
          </button>
          <button type="button" className="btn small primary" disabled={!connected || !ready.length} title={ready.length ? `معاينة ${ready.length} مهمة جديدة في ${scope} قبل التشغيل` : `ما فيه مهام جديدة في ${scope}`} onClick={() => setPreview(ready.map((t) => t.id))}>
            تشغيل القائمة{ready.length ? ` (${ready.length})` : ""}
          </button>
          <button type="button" className="btn small" disabled={!connected || !state} title={sched ? `الموعد الجاي: ${nextRunText(sched)}` : "تشغيل قائمة تلقائياً كل يوم في وقت محدد"} onClick={() => setSchedule(true)}>
            الجدولة{sched?.enabled ? " ●" : ""}
          </button>
          <label className="field compact" title="أقصى عدد مهام تشتغل بنفس الوقت (لكل الخادم)؛ الزائد ينتظر في الطابور">
            <span>
              متزامنة ({state?.active ?? counts.running}/{state?.concurrency ?? TASK_CONCURRENCY.default})
            </span>
            <select value={state?.concurrency ?? TASK_CONCURRENCY.default} disabled={!connected || !state} onChange={(e) => cmd({ type: "tasks-set-concurrency", path, value: Number(e.target.value) })}>
              {Array.from({ length: TASK_CONCURRENCY.max - TASK_CONCURRENCY.min + 1 }, (_, i) => TASK_CONCURRENCY.min + i).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </span>
      </div>

      {sched && (
        <p className="tasks-schedule-line muted small-text" role="status">
          الجدولة: {sched.enabled ? `الموعد الجاي ${nextRunText(sched)}` : "معطّلة"}
          {sched.lastRun && (
            <>
              {" · آخر تشغيل مجدول "}
              <span className={`badge tone-${lastRunTone(sched.lastRun.result)}`}>{SCHEDULE_RESULT_LABEL[sched.lastRun.result]}</span>
              {sched.lastRun.reason ? ` ${sched.lastRun.reason}` : ""}
            </>
          )}
        </p>
      )}

      {state?.error && (
        <p className="notice-bar" role="alert">
          {state.error}
        </p>
      )}

      {!state ? (
        <p className="muted">جارٍ التحميل…</p>
      ) : (
        <div className={`tasks-body${selTask ? " with-details" : ""}`}>
          <div className="tasks-table-wrap">
            {shown.length ? (
              <table className="tasks-table">
                <thead>
                  <tr>
                    <th aria-label="توسيع" />
                    <th>المهمة</th>
                    <th>القائمة</th>
                    <th>المحرّك</th>
                    <th>الحالة</th>
                    <th>آخر تشغيل</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((t) => {
                    const open = expanded.has(t.id);
                    const reason = waitingReason(t, tasks);
                    return (
                      <Fragment key={t.id}>
                        <tr className={`task-tr${selected === t.id ? " selected" : ""}`} onClick={() => setSelected(t.id)}>
                          <td className="task-td-expand">
                            <button
                              type="button"
                              className={`icon-btn task-expand${open ? " open" : ""}`}
                              aria-expanded={open}
                              aria-label={open ? `طي ${t.title}` : `توسيع ${t.title}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggle(t.id);
                              }}
                            >
                              <IconChevron size={14} />
                            </button>
                          </td>
                          <td className="task-td-title">
                            <button
                              type="button"
                              className="task-title-btn"
                              dir="auto"
                              aria-pressed={selected === t.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelected(t.id);
                              }}
                            >
                              {t.title}
                            </button>
                            {reason && (
                              <span className="task-blocked small-text" dir="auto">
                                {reason}
                              </span>
                            )}
                          </td>
                          <td className="muted small-text">{listOf.get(t.listId) ?? "—"}</td>
                          <td>
                            <span className="badge tone-neutral">{engineLabel(t.engine)}</span>
                          </td>
                          <td>
                            <span className={`badge tone-${taskTone(t)}`}>{taskStatusLabel(t)}</span>
                          </td>
                          <td>
                            <LastRunCell run={lastRun(t)} />
                          </td>
                        </tr>
                        {open && (
                          <tr className="task-tr-expanded">
                            <td />
                            <td colSpan={5}>
                              {t.description.trim() ? (
                                <p className="task-text clamp" dir="auto">
                                  {t.description}
                                </p>
                              ) : (
                                <p className="muted small-text">بدون وصف.</p>
                              )}
                              {(t.status === "failed" || t.status === "stopped") && t.error && (
                                <p className="task-error small-text" dir="auto">
                                  {t.error}
                                </p>
                              )}
                              <TaskButtons task={t} path={path} cmd={cmd} connected={connected} onEdit={() => edit(t)} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <p className="muted task-empty">{filtered ? "ما فيه مهام تطابق البحث أو الفلتر." : "ما فيه مهام بعد. أضف مهمة."}</p>
            )}
          </div>
          {selTask && (
            <TaskDetails
              task={selTask}
              tasks={tasks}
              lists={state.lists}
              path={path}
              cmd={cmd}
              connected={connected}
              alive={alive}
              onEdit={() => edit(selTask)}
              onSelect={setSelected}
              onOpenSession={props.onOpenSession}
              onClose={() => setSelected(null)}
            />
          )}
        </div>
      )}

      {dialog && state && (
        <TaskDialog
          task={dialog.task}
          tasks={tasks}
          lists={state.lists}
          listId={dialog.listId}
          onClose={() => setDialog(null)}
          onSave={(task) => {
            cmd({ type: "task-save", path, task });
            setDialog(null);
          }}
          onDelete={
            dialog.task && taskActions(dialog.task).remove
              ? () => {
                  if (!window.confirm(`حذف «${dialog.task!.title}»؟`)) return;
                  cmd({ type: "task-delete", path, taskId: dialog.task!.id });
                  if (selected === dialog.task!.id) setSelected(null);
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
      {schedule && state && <ScheduleDialog path={path} lists={state.lists} state={scheduleState} connected={connected} cmd={cmd} onClose={() => setSchedule(false)} />}
      {planning && state && <PlanDialog path={path} lists={state.lists} listId={curList?.id ?? state.lists[0]?.id ?? "default"} plans={props.plans ?? {}} connected={connected} send={cmd} onClose={() => setPlanning(false)} />}
    </div>
  );
}
