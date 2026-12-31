import { useState } from "react";
import { isMerged, type ClientCommand, type ProjectTask, type SessionInfo } from "@seework/shared";
import { IconClose, IconPlus, IconTrash } from "./icons";
import { composerText as tx, isEnglish, serverText } from "./composerLocale";
import type { TasksInfo } from "./useServer";

/** حالة المهمة تنحسب من الجلسة المربوطة بها: ما بدأت، شغّالة، تنتظرك (موافقة أو سؤال أو خلص دورها)، تمت */
export type TaskStatus = "todo" | "running" | "waiting" | "done";

/** جلسات المهمة الموجودة: المحاولات المتوازية، أو الجلسة المربوطة للمهام القديمة */
export function taskSessions(task: ProjectTask, sessions: Record<string, SessionInfo>): SessionInfo[] {
  const ids = task.attempts?.length ? task.attempts : task.sessionId ? [task.sessionId] : [];
  return ids.map((id) => sessions[id]).filter((s): s is SessionInfo => !!s);
}

export function taskStatus(task: ProjectTask, sessions: Record<string, SessionInfo>): TaskStatus {
  if (task.doneAt) return "done";
  const list = taskSessions(task, sessions);
  // الجلسات انحذفت: المهمة ترجع «ما بدأت» وتقدر تبدأ من جديد
  if (!list.length) return "todo";
  // محاولة اندمجت = المهمة تمت
  if (list.some((s) => isMerged(s.workspace))) return "done";
  if (list.some((s) => s.status === "running")) return "running";
  return "waiting";
}

/** المهام اللي تقدر هذي تنتظرها: ما خلصت، وما تنتظر هذي (مباشرة أو بالسلسلة) */
export function linkTargets(task: ProjectTask, tasks: ProjectTask[], sessions: Record<string, SessionInfo>): ProjectTask[] {
  const waitsForThis = (t: ProjectTask) => {
    let x: ProjectTask | undefined = t;
    for (let n = 0; x && n <= tasks.length; n++) {
      if (x.id === task.id) return true;
      const next: string | undefined = x.after?.task;
      x = next ? tasks.find((y) => y.id === next) : undefined;
    }
    return false;
  };
  return tasks.filter((t) => !waitsForThis(t) && taskStatus(t, sessions) !== "done");
}

const STATUS_LABEL: Record<TaskStatus, [string, string]> = {
  todo: ["لم تبدأ", "To do"],
  running: ["قيد التشغيل", "Running"],
  waiting: ["تنتظرك", "Needs you"],
  done: ["تمت", "Done"],
};
export const statusLabel = (s: TaskStatus) => tx(...STATUS_LABEL[s]);

/** أمر بدء جلسة لمهمة (المحرّك والنموذج يحددهم الأب) */
export const taskStart = (task: ProjectTask, attempt = false) => ({ id: task.id, lang: isEnglish() ? ("en" as const) : ("ar" as const), ...(attempt ? { attempt: true as const } : {}) });

/** لوحة مهام المشروع جنب المحادثة: كل مهمة بحالتها وجلستها، وإضافة مهمة يدوياً */
export function TasksPanel(props: {
  sessionId: string;
  tasks?: TasksInfo;
  sessions: Record<string, SessionInfo>;
  /** سبب تعطيل الأوامر (بدون اتصال، الجلسة منقطعة…)؛ null = متاحة */
  disabled: string | null;
  send: (cmd: ClientCommand) => boolean | void;
  onStart: (task: ProjectTask) => void;
  onOpenSession: (id: string) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const list = props.tasks?.tasks ?? [];
  const done = list.filter((t) => taskStatus(t, props.sessions) === "done").length;
  const off = !!props.disabled;
  const add = () => {
    const t = title.trim();
    if (!t || off) return;
    if (props.send({ type: "add-tasks", sessionId: props.sessionId, tasks: [{ title: t }] }) !== false) setTitle("");
  };
  return (
    <aside aria-label={tx("مهام المشروع", "Project tasks")} className="panel tasks-panel">
      <div className="panel-head">
        <h2 className="panel-title">
          {tx("المهام", "Tasks")}
          {list.length ? ` · ${done}/${list.length}` : ""}
        </h2>
        <button type="button" className="icon-btn small" aria-label={tx("إخفاء لوحة المهام", "Hide tasks panel")} onClick={props.onClose}>
          <IconClose size={16} />
        </button>
      </div>
      <p className="muted small-text">{tx("لكل مشروع، وكل مهمة تبدأ جلستها الخاصة. قسّم خطة إلى مهام من زر «قسّمها لمهام» في بطاقة الخطة.", "Per project; each task starts its own session. Split a plan into tasks with “Split into tasks” on the plan card.")}</p>
      {props.disabled && <p className="muted small-text">{props.disabled}</p>}
      {props.tasks?.error && <p className="form-error">{serverText(props.tasks.error)}</p>}
      {!props.tasks && <p className="muted">{tx("جارٍ التحميل…", "Loading…")}</p>}
      {props.tasks && !list.length && <p className="muted">{tx("لا توجد مهام بعد.", "No tasks yet.")}</p>}
      {list.length > 0 && (
        <ol className="task-list">
          {list.map((t) => {
            const status = taskStatus(t, props.sessions);
            const linked = t.sessionId && props.sessions[t.sessionId] ? t.sessionId : null;
            return (
              <li key={t.id} className={`task task-${status}`}>
                <div className="task-row">
                  <input
                    type="checkbox"
                    aria-label={tx(`تمت: ${t.title}`, `Done: ${t.title}`)}
                    checked={!!t.doneAt}
                    disabled={off}
                    onChange={(e) => props.send({ type: "update-task", sessionId: props.sessionId, id: t.id, done: e.target.checked })}
                  />
                  <span className="task-title" dir="auto">{t.title}</span>
                  <span className={`task-status ${status}`}>{statusLabel(status)}</span>
                </div>
                {t.detail && (
                  <details className="task-detail">
                    <summary>{tx("التفاصيل", "Details")}</summary>
                    <p dir="auto">{t.detail}</p>
                  </details>
                )}
                <div className="task-actions">
                  {linked ? (
                    <button type="button" className="btn small" onClick={() => props.onOpenSession(linked)}>{tx("افتح الجلسة", "Open session")}</button>
                  ) : status !== "done" ? (
                    <button type="button" className="btn primary small" disabled={off} title={props.disabled ?? undefined} onClick={() => props.onStart(t)}>{tx("ابدأ جلستها", "Start session")}</button>
                  ) : null}
                  <button type="button" className="icon-btn small" aria-label={tx(`حذف المهمة: ${t.title}`, `Delete task: ${t.title}`)} disabled={off} onClick={() => props.send({ type: "delete-task", sessionId: props.sessionId, id: t.id })}>
                    <IconTrash size={16} />
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <form
        className="task-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input type="text" dir="auto" aria-label={tx("مهمة جديدة", "New task")} placeholder={tx("مهمة جديدة…", "New task…")} maxLength={160} value={title} disabled={off} onChange={(e) => setTitle(e.target.value)} />
        <button type="submit" className="icon-btn small" aria-label={tx("أضف المهمة", "Add task")} disabled={off || !title.trim()}>
          <IconPlus size={16} />
        </button>
      </form>
    </aside>
  );
}
