import { useEffect, useMemo, useState } from "react";
import {
  APPROVAL_MODE_LABEL,
  TASK_CONCURRENCY,
  TASK_ENGINES,
  TASK_MAX_TEXT,
  TASK_MAX_TITLE,
  TASK_QUEUED_LABEL,
  TASK_STATUSES,
  TASK_STATUS_LABEL,
  type ApprovalMode,
  type ClientCommand,
  type SessionInfo,
  type Task,
  type TaskEngine,
  type TaskList,
} from "@kecode/shared";
import { IconPlus, IconTrash } from "./icons";
import { Modal } from "./Modal";
import { PageHead } from "./PageParts";
import { groupProjects, projectKey } from "./sidebarModel";
import { EMPTY_FILTER, engineLabel, filterTasks, runnable, statusCounts, taskActions, taskStatusLabel, taskTone, type StatusFilter, type TaskFilter } from "./tasksModel";
import type { TasksState } from "./useServer";

type Send = (c: ClientCommand) => boolean;

/** نافذة المهمة: إنشاء أو تعديل (والحذف من داخلها) */
function TaskDialog(props: { task: Task | null; lists: TaskList[]; listId: string; onSave: (t: Extract<ClientCommand, { type: "task-save" }>["task"]) => void; onDelete?: () => void; onClose: () => void }) {
  const t = props.task;
  const [title, setTitle] = useState(t?.title ?? "");
  const [description, setDescription] = useState(t?.description ?? "");
  const [acceptance, setAcceptance] = useState(t?.acceptance ?? "");
  const [engine, setEngine] = useState<TaskEngine>(t?.engine ?? "claude-code");
  const [mode, setMode] = useState<ApprovalMode>(t?.approvalMode ?? "protected");
  const [listId, setListId] = useState(t?.listId ?? props.listId);
  const problem = !title.trim() ? "العنوان مطلوب." : title.length > TASK_MAX_TITLE ? `العنوان أطول من ${TASK_MAX_TITLE} حرف.` : description.length > TASK_MAX_TEXT || acceptance.length > TASK_MAX_TEXT ? "النص أطول من الحد." : null;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (problem) return;
    props.onSave({ ...(t ? { id: t.id } : {}), listId, title: title.trim(), description, ...(acceptance.trim() ? { acceptance } : {}), engine, approvalMode: mode });
  };
  return (
    <Modal title={t ? "تعديل المهمة" : "مهمة جديدة"} onClose={props.onClose} className="task-dialog">
      <form className="task-form" onSubmit={submit}>
        <label className="field">
          <span>العنوان</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={TASK_MAX_TITLE} dir="auto" required />
        </label>
        <label className="field">
          <span>الوصف</span>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={5} dir="auto" placeholder="وش المطلوب بالضبط؟ الملفات، السياق، القيود…" />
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
            </select>
          </label>
        </div>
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

function TaskRow(props: { task: Task; send: (c: ClientCommand) => void; path: string; sessionAlive: boolean; onEdit: () => void; onOpenSession: (id: string) => void; connected: boolean }) {
  const { task: t, path } = props;
  const a = taskActions(t);
  const off = !props.connected;
  return (
    <li className={`task-row status-${t.status}`}>
      <button type="button" className="task-main" onClick={props.onEdit} disabled={!a.edit} title={a.edit ? "تعديل" : "ما تنعدّل وهي شغّالة أو في الانتظار"}>
        <span className="task-title" dir="auto">
          {t.title}
        </span>
        {t.description && (
          <span className="task-desc muted" dir="auto">
            {t.description}
          </span>
        )}
        {t.status === "failed" && t.error && (
          <span className="task-error" dir="auto">
            {t.error}
          </span>
        )}
      </button>
      <span className="task-meta">
        <span className={`badge tone-${taskTone(t)}`}>{taskStatusLabel(t)}</span>
        <span className="badge tone-neutral">{engineLabel(t.engine)}</span>
        <span className={`badge ${t.approvalMode === "protected" ? "tone-success" : "tone-neutral"}`}>{APPROVAL_MODE_LABEL[t.approvalMode]}</span>
      </span>
      <span className="task-actions">
        {a.session &&
          (props.sessionAlive ? (
            <button type="button" className="btn small" onClick={() => props.onOpenSession(t.sessionId!)}>
              الجلسة
            </button>
          ) : (
            <span className="muted small-text" title="الجلسة انحذفت">
              الجلسة محذوفة
            </span>
          ))}
        {a.run && (
          <button type="button" className="btn small primary" disabled={off} onClick={() => props.send({ type: "task-run", path, taskId: t.id })}>
            تشغيل
          </button>
        )}
        {a.dequeue && (
          <button type="button" className="btn small" disabled={off} onClick={() => props.send({ type: "task-dequeue", path, taskId: t.id })}>
            إلغاء الانتظار
          </button>
        )}
        {a.approve && (
          <button type="button" className="btn small primary" disabled={off} title="اعتماد بدون دمج (مثلاً بعد pull request)؛ «حفظ ودمج» في المراجعة يعتمدها كمان" onClick={() => props.send({ type: "task-approve", path, taskId: t.id })}>
            اعتماد
          </button>
        )}
        {a.reset && (
          <button type="button" className="btn small" disabled={off} onClick={() => props.send({ type: "task-reset", path, taskId: t.id })}>
            إرجاع لجديدة
          </button>
        )}
      </span>
    </li>
  );
}

/** صفحة المهام: مهام مشروع في قوائم، فلترة وبحث، وتشغيل كل مهمة في جلسة ونسخة مستقلة */
export function TasksPage(props: { initialDir?: string | null; registered?: { dir: string; name: string }[]; sessions: SessionInfo[]; tasks: Record<string, TasksState>; connected: boolean; send: Send; chatsDir?: string; onOpenSession: (id: string) => void }) {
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
  const [filter, setFilter] = useState<TaskFilter>(EMPTY_FILTER);
  const [dialog, setDialog] = useState<{ task: Task | null; listId: string } | null>(null);

  useEffect(() => {
    if (connected && curDir) send({ type: "tasks-get", path: curDir });
  }, [curDir, connected, send]);

  const state = curDir ? props.tasks[projectKey(curDir)] : undefined;
  const alive = useMemo(() => new Set(props.sessions.map((s) => s.id)), [props.sessions]);
  const counts = useMemo(() => statusCounts(state?.tasks ?? []), [state]);
  const shown = useMemo(() => filterTasks(state?.tasks ?? [], filter), [state, filter]);
  const running = counts.running;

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
  const cmd = (c: ClientCommand) => void send(c);
  const newList = () => {
    const name = window.prompt("اسم القائمة الجديدة")?.trim();
    if (name) cmd({ type: "task-list-save", path, list: { name } });
  };
  const renameList = (l: TaskList) => {
    const name = window.prompt("اسم القائمة", l.name)?.trim();
    if (name && name !== l.name) cmd({ type: "task-list-save", path, list: { id: l.id, name } });
  };
  const removeList = (l: TaskList, n: number) => {
    if (window.confirm(n ? `حذف «${l.name}» مع ${n} مهمة فيها؟` : `حذف «${l.name}»؟`)) cmd({ type: "task-list-delete", path, listId: l.id });
  };
  const filtered = filter.status !== "all" || filter.engine !== "all" || !!filter.query.trim();

  return (
    <div className="page tasks-page">
      <PageHead
        title="المهام"
        sub="كل مهمة تشتغل في جلسة ونسخة مستقلة (worktree) مع عقل المشروع، ووصفها ومعايير قبولها في أول رسالة."
        actions={
          <>
            <button type="button" className="btn small" disabled={!connected} onClick={newList}>
              <IconPlus size={14} />
              قائمة جديدة
            </button>
            <button type="button" className="btn small primary" disabled={!connected || !state} onClick={() => setDialog({ task: null, listId: state?.lists[0]?.id ?? "default" })}>
              <IconPlus size={14} />
              مهمة جديدة
            </button>
          </>
        }
      />

      <div className="tasks-toolbar">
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
          <span>الحالة</span>
          <select value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value as StatusFilter })}>
            <option value="all">الكل ({counts.all})</option>
            {TASK_STATUSES.map((s) => (
              <option key={s} value={s}>
                {TASK_STATUS_LABEL[s]} ({counts[s]})
              </option>
            ))}
            <option value="queued">
              {TASK_QUEUED_LABEL} ({counts.queued})
            </option>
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
        <label className="field compact push" title="أقصى عدد مهام تشتغل بنفس الوقت؛ الزائد ينتظر">
          <span>
            متزامنة ({running}/{state?.concurrency ?? TASK_CONCURRENCY.default})
          </span>
          <select value={state?.concurrency ?? TASK_CONCURRENCY.default} disabled={!connected || !state} onChange={(e) => cmd({ type: "tasks-set-concurrency", path, value: Number(e.target.value) })}>
            {Array.from({ length: TASK_CONCURRENCY.max - TASK_CONCURRENCY.min + 1 }, (_, i) => TASK_CONCURRENCY.min + i).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>

      {state?.error && (
        <p className="notice-bar" role="alert">
          {state.error}
        </p>
      )}

      {!state ? (
        <p className="muted">جارٍ التحميل…</p>
      ) : (
        state.lists.map((l) => {
          const all = state.tasks.filter((t) => t.listId === l.id);
          const rows = shown.filter((t) => t.listId === l.id);
          const ready = runnable(state.tasks, l.id).length;
          if (filtered && !rows.length) return null;
          return (
            <section key={l.id} className="task-list" aria-label={l.name}>
              <header className="task-list-head">
                <h2 dir="auto">{l.name}</h2>
                <span className="muted">{all.length} مهمة</span>
                <button type="button" className="btn small primary push" disabled={!connected || !ready} title={ready ? `يشغّل ${ready} مهمة جديدة؛ الزائد عن السقف ينتظر` : "ما فيه مهام جديدة"} onClick={() => cmd({ type: "task-run-list", path, listId: l.id })}>
                  تشغيل القائمة{ready ? ` (${ready})` : ""}
                </button>
                <button type="button" className="btn small" disabled={!connected} onClick={() => setDialog({ task: null, listId: l.id })}>
                  <IconPlus size={14} />
                  مهمة
                </button>
                <button type="button" className="btn small" disabled={!connected} onClick={() => renameList(l)}>
                  إعادة تسمية
                </button>
                <button type="button" className="icon-btn" aria-label={`حذف القائمة ${l.name}`} disabled={!connected} onClick={() => removeList(l, all.length)}>
                  <IconTrash size={14} />
                </button>
              </header>
              {rows.length ? (
                <ul className="task-rows">
                  {rows.map((t) => (
                    <TaskRow key={t.id} task={t} path={path} send={cmd} connected={connected} sessionAlive={!!t.sessionId && alive.has(t.sessionId)} onEdit={() => setDialog({ task: t, listId: t.listId })} onOpenSession={props.onOpenSession} />
                  ))}
                </ul>
              ) : (
                <p className="muted task-empty">{all.length ? "ما فيه مهام تطابق الفلتر." : "القائمة فاضية. أضف مهمة."}</p>
              )}
            </section>
          );
        })
      )}
      {filtered && state && !shown.length && <p className="muted">ما فيه مهام تطابق البحث أو الفلتر.</p>}

      {dialog && state && (
        <TaskDialog
          task={dialog.task}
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
                  setDialog(null);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
