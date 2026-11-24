import { useEffect, useState } from "react";
import { APPROVAL_MODE_LABEL, TASK_ENGINES, TASK_MAX_DEPS, TASK_MAX_TEXT, TASK_MAX_TITLE, TASK_STATUS_LABEL, findDependencyCycle, type ApprovalMode, type ClientCommand, type Task, type TaskEngine, type TaskList } from "@seework/shared";
import { EngineLogo } from "./engineLogos";
import { IconClose, IconPlay, IconPlus, IconRetry } from "./icons";
import { Markdown } from "./markdown";
import { hashFor } from "./nav";
import { num } from "./sessionUi";
import { PRIMARY_LABEL, RUN_RESULT_LABEL, engineLabel, formatChecklist, parseChecklist, primaryAction, runTone, taskActions, taskStatusLabel, taskTone, waitingReason, type CheckItem } from "./tasksModel";

type Cmd = (c: ClientCommand) => void;
type SaveInput = Extract<ClientCommand, { type: "task-save" }>["task"];

const fullTime = (at: number) => new Date(at).toLocaleString("ar", { dateStyle: "medium", timeStyle: "short" });

/** الحقول الحالية للمهمة بصيغة الحفظ (التعديل يرسل المهمة كاملة) */
export const taskFields = (t: Task): SaveInput => ({ id: t.id, listId: t.listId, title: t.title, description: t.description, ...(t.acceptance ? { acceptance: t.acceptance } : {}), engine: t.engine, approvalMode: t.approvalMode, dependsOn: t.dependsOn ?? [] });

/**
 * لوحة تفاصيل المهمة: عنوان قابل للتحرير، الحالة، المحرّك والوضع، الوصف (markdown بتحرير ومعاينة)، معايير القبول كقائمة،
 * الاعتماديات كشرائح (إضافة وإزالة وفحص الحلقات)، العوائق، سجل التشغيل، سبب الفشل، والإجراء الأساسي حسب الحالة.
 * التحرير متاح وهي جديدة أو فشلت أو توقفت فقط (نفس القاعدة).
 */
export function TaskDrawer(props: { task: Task; tasks: Task[]; lists: TaskList[]; path: string; project?: string; cmd: Cmd; connected: boolean; alive: Set<string>; onSelect: (id: string) => void; onOpenSession: (id: string) => void; onClose: () => void }) {
  const { task: t, tasks, cmd, path } = props;
  const a = taskActions(t);
  const editable = a.edit && props.connected;
  const save = (patch: Partial<SaveInput>) => cmd({ type: "task-save", path, task: { ...taskFields(t), ...patch } });
  const byId = new Map(tasks.map((x) => [x.id, x]));
  const deps = (t.dependsOn ?? []).map((id) => byId.get(id)).filter((x): x is Task => !!x);
  const dependents = tasks.filter((x) => x.dependsOn?.includes(t.id));
  const reason = waitingReason(t, tasks);
  const runs = [...(t.runs ?? [])].reverse();
  const listName = props.lists.find((l) => l.id === t.listId)?.name;
  const pa = primaryAction(t);
  const doPrimary = () => {
    if (pa === "run") cmd({ type: "task-run", path, taskId: t.id });
    else if (pa === "retry" || pa === "resume") cmd({ type: "task-retry", path, taskId: t.id });
    else if (pa === "review" && t.sessionId) window.location.hash = hashFor({ page: "review", session: t.sessionId });
    else if (pa === "open" && t.sessionId) props.onOpenSession(t.sessionId);
  };

  return (
    <div className="tk-dr">
      <header className="tk-dr-head">
        <TitleField key={t.id + t.title} value={t.title} editable={editable} onSave={(title) => save({ title })} />
        <button type="button" className="icon-btn small" aria-label="إغلاق التفاصيل (Esc)" title="إغلاق (Esc)" onClick={props.onClose}>
          <IconClose size={14} />
        </button>
      </header>

      <div className="tk-dr-meta">
        <span className={`badge tone-${taskTone(t)}`}>{taskStatusLabel(t)}</span>
        {editable ? (
          <>
            <label className="tk-dr-pick">
              <EngineLogo engine={t.engine} size={13} />
              <span className="sr-only">المحرّك</span>
              <select value={t.engine} aria-label="المحرّك" onChange={(e) => save({ engine: e.target.value as TaskEngine })}>
                {TASK_ENGINES.map((e) => (
                  <option key={e} value={e}>
                    {engineLabel(e)}
                  </option>
                ))}
              </select>
            </label>
            <label className="tk-dr-pick">
              <span className="sr-only">وضع الموافقة</span>
              <select value={t.approvalMode} aria-label="وضع الموافقة" onChange={(e) => save({ approvalMode: e.target.value as ApprovalMode })}>
                <option value="protected">{APPROVAL_MODE_LABEL.protected}</option>
                <option value="manual">{APPROVAL_MODE_LABEL.manual}</option>
              </select>
            </label>
          </>
        ) : (
          <>
            <span className="tk-dr-chip">
              <EngineLogo engine={t.engine} size={13} />
              {engineLabel(t.engine)}
            </span>
            <span className={`tk-row-mode ${t.approvalMode}`}>{APPROVAL_MODE_LABEL[t.approvalMode]}</span>
          </>
        )}
        {(listName || props.project) && (
          <span className="muted small-text" dir="auto">
            {[props.project, listName].filter(Boolean).join(" · ")}
          </span>
        )}
      </div>

      <div className="tk-dr-actions">
        {pa && (
          <button type="button" className="btn primary small" disabled={!props.connected} onClick={doPrimary}>
            {pa === "run" ? <IconPlay size={12} /> : pa === "retry" || pa === "resume" ? <IconRetry size={14} /> : null}
            {PRIMARY_LABEL[pa]}
          </button>
        )}
        {a.approve && (
          <button type="button" className="btn small" disabled={!props.connected} title="اعتماد المهمة بدون دمج؛ الدمج وPR من صفحة المراجعة فقط. الاعتماد يفك انتظار المهام المعتمدة عليها" onClick={() => cmd({ type: "task-approve", path, taskId: t.id })}>
            اعتماد
          </button>
        )}
        {a.dequeue && (
          <button type="button" className="btn small" disabled={!props.connected} onClick={() => cmd({ type: "task-dequeue", path, taskId: t.id })}>
            {t.status === "blocked" ? "إلغاء الانتظار" : "إخراج من الطابور"}
          </button>
        )}
        {a.reset && (
          <button type="button" className="btn small" disabled={!props.connected} onClick={() => cmd({ type: "task-reset", path, taskId: t.id })}>
            إرجاع لجديدة
          </button>
        )}
      </div>
      {!a.edit && (
        <p className="tk-dr-lock muted small-text">
          التعديل متاح وهي «{TASK_STATUS_LABEL.new}» أو «{TASK_STATUS_LABEL.failed}» أو «{TASK_STATUS_LABEL.stopped}» فقط.
        </p>
      )}

      {(t.status === "failed" || t.status === "stopped") && (
        <section className="tk-dr-sec tk-dr-fail" role="alert">
          <h3>{t.status === "stopped" ? "سبب التوقف" : "سبب الفشل"}</h3>
          <p dir="auto">{t.error ?? "—"}</p>
          {t.failedCommand && (
            <div className="task-failed-cmd">
              <span className="muted small-text">آخر أمر فشل{t.failedCommand.exitCode !== null ? ` (رمز الخروج ${t.failedCommand.exitCode})` : ""}:</span>
              <code dir="ltr">{t.failedCommand.command}</code>
              {t.failedCommand.output && <pre dir="ltr">{t.failedCommand.output}</pre>}
            </div>
          )}
        </section>
      )}

      {reason && (
        <section className="tk-dr-sec">
          <h3>العوائق</h3>
          <p className="task-blocked" dir="auto">
            {reason}
          </p>
        </section>
      )}

      <section className="tk-dr-sec">
        <h3>الوصف</h3>
        <DescriptionField key={t.id} value={t.description} editable={editable} onSave={(description) => save({ description })} />
      </section>

      <section className="tk-dr-sec">
        <h3>معايير القبول</h3>
        <Checklist key={t.id} value={t.acceptance} editable={editable} onSave={(acceptance) => save({ acceptance })} />
      </section>

      <section className="tk-dr-sec">
        <h3>الاعتماديات</h3>
        <Dependencies task={t} tasks={tasks} deps={deps} editable={editable} onSave={(dependsOn) => save({ dependsOn })} onSelect={props.onSelect} />
        {dependents.length > 0 && (
          <>
            <h4>تعتمد عليها</h4>
            <ul className="tk-chips" role="list">
              {dependents.map((x) => (
                <li key={x.id} className={`tk-chip tone-${taskTone(x)}`}>
                  <button type="button" className="tk-chip-name" dir="auto" onClick={() => props.onSelect(x.id)} title={taskStatusLabel(x)}>
                    {x.title}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="tk-dr-sec">
        <h3>سجل التشغيل</h3>
        {runs.length ? (
          <ol className="tk-timeline">
            {runs.map((r, i) => (
              <li key={`${r.sessionId}-${i}`} className={`tone-${runTone(r)}`}>
                <div className="tk-tl-head">
                  <span className={`badge tone-${runTone(r)}`}>{RUN_RESULT_LABEL[r.result ?? "running"]}</span>
                  <time className="muted small-text" dateTime={new Date(r.startedAt).toISOString()}>
                    {fullTime(r.startedAt)}
                  </time>
                  <span className="tk-tl-engine" title={engineLabel(r.engine)}>
                    <EngineLogo engine={r.engine} size={12} />
                  </span>
                </div>
                {r.error && (
                  <p className="task-error small-text" dir="auto">
                    {r.error}
                  </p>
                )}
                <div className="tk-tl-actions">
                  {props.alive.has(r.sessionId) ? (
                    <>
                      <button type="button" className="link-btn" onClick={() => props.onOpenSession(r.sessionId)}>
                        عرض التشغيل
                      </button>
                      <a className="link-btn" href={hashFor({ page: "review", session: r.sessionId })}>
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
    </div>
  );
}

/** العنوان: نص، ويتحرّر بالنقر (Enter يحفظ، Esc يلغي) */
function TitleField(props: { value: string; editable: boolean; onSave: (v: string) => void }) {
  const [v, setV] = useState(props.value);
  if (!props.editable)
    return (
      <h2 className="tk-dr-title" dir="auto">
        {props.value}
      </h2>
    );
  const commit = () => {
    const t = v.replace(/\s+/g, " ").trim();
    if (t && t !== props.value) props.onSave(t);
    else setV(props.value);
  };
  return (
    <input
      className="tk-dr-title tk-dr-title-input"
      value={v}
      maxLength={TASK_MAX_TITLE}
      aria-label="عنوان المهمة"
      dir="auto"
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setV(props.value);
          requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
        }
      }}
    />
  );
}

/** الوصف: معاينة markdown، و«تحرير» يفتح الحقل (يُحفظ عند الخروج منه) */
function DescriptionField(props: { value: string; editable: boolean; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(props.value);
  useEffect(() => {
    if (!editing) setV(props.value);
  }, [props.value, editing]);
  const tooLong = v.length > TASK_MAX_TEXT;
  if (editing && props.editable)
    return (
      <div className="tk-md-edit">
        <textarea
          autoFocus
          value={v}
          rows={8}
          dir="auto"
          aria-label="الوصف (markdown)"
          placeholder="وش المطلوب بالضبط؟ الملفات، السياق، القيود… (يدعم markdown)"
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setV(props.value);
              setEditing(false);
            }
          }}
        />
        <div className="tk-md-foot">
          {tooLong && <span className="brain-error">النص أطول من الحد.</span>}
          <span className="muted small-text push">markdown · Esc يلغي</span>
          <button type="button" className="btn small" onClick={() => (setV(props.value), setEditing(false))}>
            إلغاء
          </button>
          <button
            type="button"
            className="btn small primary"
            disabled={tooLong}
            onClick={() => {
              if (v !== props.value) props.onSave(v);
              setEditing(false);
            }}
          >
            حفظ
          </button>
        </div>
      </div>
    );
  return (
    <div className="tk-md-view">
      {props.value.trim() ? <Markdown source={props.value} /> : <p className="muted small-text">بدون وصف.</p>}
      {props.editable && (
        <button type="button" className="link-btn" onClick={() => setEditing(true)}>
          {props.value.trim() ? "تحرير" : "أضف وصفاً"}
        </button>
      )}
    </div>
  );
}

/** معايير القبول كقائمة بنود: علامة إنجاز، نص، وإزالة؛ وسطر إضافة (Enter) */
function Checklist(props: { value: string | undefined; editable: boolean; onSave: (v: string) => void }) {
  const items = parseChecklist(props.value);
  const [draft, setDraft] = useState("");
  const commit = (next: CheckItem[]) => {
    const text = formatChecklist(next);
    if (text.length <= TASK_MAX_TEXT && text !== (props.value ?? "")) props.onSave(text);
  };
  return (
    <div className="tk-check">
      {items.length ? (
        <ul className="tk-check-list" role="list">
          {items.map((it, i) => (
            <li key={i} className={it.done ? "done" : ""}>
              <input type="checkbox" checked={it.done} disabled={!props.editable} aria-label={`منجز: ${it.text}`} onChange={() => commit(items.map((x, j) => (j === i ? { ...x, done: !x.done } : x)))} />
              {props.editable ? (
                <ItemText value={it.text} onSave={(text) => commit(text ? items.map((x, j) => (j === i ? { ...x, text } : x)) : items.filter((_, j) => j !== i))} />
              ) : (
                <span dir="auto">{it.text}</span>
              )}
              {props.editable && (
                <button type="button" className="tk-x" aria-label={`إزالة «${it.text}»`} onClick={() => commit(items.filter((_, j) => j !== i))}>
                  <IconClose size={11} />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        !props.editable && <p className="muted small-text">بدون معايير.</p>
      )}
      {props.editable && (
        <label className="tk-check-add">
          <IconPlus size={13} />
          <input
            value={draft}
            dir="auto"
            placeholder="أضف معياراً…"
            aria-label="أضف معيار قبول"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                const text = draft.trim();
                if (!text) return;
                commit([...items, { text, done: false }]);
                setDraft("");
              } else if (e.key === "Escape" && draft) {
                e.preventDefault();
                e.stopPropagation();
                setDraft("");
              }
            }}
          />
        </label>
      )}
    </div>
  );
}

function ItemText(props: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(props.value);
  return (
    <input
      className="tk-check-text"
      value={v}
      dir="auto"
      aria-label="نص المعيار"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v.trim() !== props.value && props.onSave(v.trim())}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setV(props.value);
        }
      }}
    />
  );
}

/** الاعتماديات كشرائح: إزالة بـ ×، وإضافة من قائمة مهام المشروع مع رسالة لو تصنع حلقة */
function Dependencies(props: { task: Task; tasks: Task[]; deps: Task[]; editable: boolean; onSave: (ids: string[]) => void; onSelect: (id: string) => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const ids = props.task.dependsOn ?? [];
  const options = props.tasks.filter((x) => x.id !== props.task.id && !ids.includes(x.id));
  const title = (id: string) => props.tasks.find((x) => x.id === id)?.title ?? id;
  const add = (id: string) => {
    if (!id) return;
    if (ids.length >= TASK_MAX_DEPS) return setMsg(`الحد الأقصى ${num(TASK_MAX_DEPS)} اعتمادية.`);
    const cycle = findDependencyCycle(props.tasks, props.task.id, [...ids, id]);
    if (cycle) return setMsg(`ما يمدي: تصنع حلقة ${cycle.map((c) => `«${title(c)}»`).join(" ← ")}`);
    setMsg(null);
    props.onSave([...ids, id]);
  };
  return (
    <div className="tk-deps">
      {props.deps.length ? (
        <ul className="tk-chips" role="list">
          {props.deps.map((d) => (
            <li key={d.id} className={`tk-chip tone-${taskTone(d)}`}>
              <button type="button" className="tk-chip-name" dir="auto" title={taskStatusLabel(d)} onClick={() => props.onSelect(d.id)}>
                {d.title}
              </button>
              {props.editable && (
                <button type="button" className="tk-x" aria-label={`إزالة الاعتماد على «${d.title}»`} onClick={() => props.onSave(ids.filter((x) => x !== d.id))}>
                  <IconClose size={11} />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small-text">ما تعتمد على شي.</p>
      )}
      {props.editable && options.length > 0 && (
        <select className="tk-dep-add" value="" aria-label="أضف اعتمادية" onChange={(e) => add(e.target.value)}>
          <option value="">＋ أضف اعتمادية…</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.title} · {taskStatusLabel(o)}
            </option>
          ))}
        </select>
      )}
      {msg && (
        <p className="tk-dep-msg" role="alert">
          {msg}
        </p>
      )}
    </div>
  );
}
