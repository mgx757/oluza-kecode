import { Fragment, useEffect, useState } from "react";
import { PLAN_MAX_GOAL, PLAN_MAX_TASKS, TASK_ENGINES, TASK_MAX_TEXT, TASK_MAX_TITLE, type ClientCommand, type TaskEngine, type TaskList } from "@seework/shared";
import { IconChevron, IconRetry, IconTrash } from "./icons";
import { Modal } from "./Modal";
import { criteriaFromText, criteriaToText, draftDepOptions, draftIndex, draftProblem, moveDraftTask, newPlanId, removeDraftTask, toggleDraftDep, updateDraftTask, type Draft } from "./planModel";
import { engineLabel } from "./tasksModel";
import type { PlanEvent } from "./useServer";

const NEW_LIST = "__new__";

type Form = { goal: string; plannerEngine: TaskEngine; defaultEngine: TaskEngine; listId: string; newList: string };

/** اعتماديات مهمة في المسودة: أرقام المهام المختارة، والقائمة تنفتح للاختيار (المهام اللي تصنع حلقة ما تنعرض) */
function DepsPicker(props: { draft: Draft; taskKey: string; onToggle: (dep: string) => void }) {
  const t = props.draft.find((x) => x.key === props.taskKey)!;
  const options = draftDepOptions(props.draft, props.taskKey);
  const label = t.dependsOn.length ? t.dependsOn.map((k) => `#${draftIndex(props.draft, k)}`).join("، ") : "—";
  return (
    <details className="plan-deps">
      <summary aria-label={`اعتماديات ${t.title}`}>{label}</summary>
      <div className="plan-deps-pop">
        {options.length ? (
          <ul>
            {options.map((o) => (
              <li key={o.key}>
                <label>
                  <input type="checkbox" checked={t.dependsOn.includes(o.key)} onChange={() => props.onToggle(o.key)} />
                  <span className="muted">#{draftIndex(props.draft, o.key)}</span>
                  <span dir="auto">{o.title}</span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small-text">ما فيه مهام يمدي تعتمد عليها بدون حلقة.</p>
        )}
      </div>
    </details>
  );
}

/** جدول المسودة: كل التعديلات محلية لحد «اعتماد الخطة» */
function DraftTable(props: { draft: Draft; onChange: (d: Draft) => void }) {
  const { draft, onChange } = props;
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (k: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  if (!draft.length) return <p className="muted task-empty">حذفت كل المهام؛ أعد إنشاء الخطة أو تجاهل المسودة.</p>;
  return (
    <div className="tasks-table-wrap plan-table-wrap">
      <table className="tasks-table plan-table">
        <thead>
          <tr>
            <th aria-label="توسيع" />
            <th>#</th>
            <th>المهمة</th>
            <th>المحرّك</th>
            <th>تعتمد على</th>
            <th aria-label="إجراءات" />
          </tr>
        </thead>
        <tbody>
          {draft.map((t, i) => (
            <Fragment key={t.key}>
              <tr>
                <td className="task-td-expand">
                  <button type="button" className={`icon-btn task-expand${open.has(t.key) ? " open" : ""}`} aria-expanded={open.has(t.key)} aria-label={`${open.has(t.key) ? "طي" : "توسيع"} ${t.title}`} onClick={() => toggle(t.key)}>
                    <IconChevron size={14} />
                  </button>
                </td>
                <td className="muted">{i + 1}</td>
                <td>
                  <input className="plan-title" aria-label={`عنوان المهمة ${i + 1}`} value={t.title} maxLength={TASK_MAX_TITLE} dir="auto" onChange={(e) => onChange(updateDraftTask(draft, t.key, { title: e.target.value }))} />
                </td>
                <td>
                  <select aria-label={`محرّك المهمة ${i + 1}`} value={t.engine} onChange={(e) => onChange(updateDraftTask(draft, t.key, { engine: e.target.value as TaskEngine }))}>
                    {TASK_ENGINES.map((e) => (
                      <option key={e} value={e}>
                        {engineLabel(e)}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <DepsPicker draft={draft} taskKey={t.key} onToggle={(dep) => onChange(toggleDraftDep(draft, t.key, dep))} />
                </td>
                <td className="plan-row-actions">
                  <button type="button" className="icon-btn" aria-label={`تحريك ${t.title} لفوق`} disabled={i === 0} onClick={() => onChange(moveDraftTask(draft, t.key, -1))}>
                    ↑
                  </button>
                  <button type="button" className="icon-btn" aria-label={`تحريك ${t.title} لتحت`} disabled={i === draft.length - 1} onClick={() => onChange(moveDraftTask(draft, t.key, 1))}>
                    ↓
                  </button>
                  <button type="button" className="icon-btn" aria-label={`حذف ${t.title}`} onClick={() => onChange(removeDraftTask(draft, t.key))}>
                    <IconTrash size={14} />
                  </button>
                </td>
              </tr>
              {open.has(t.key) && (
                <tr className="task-tr-expanded">
                  <td />
                  <td colSpan={5}>
                    <div className="plan-row-detail">
                      <label className="field">
                        <span>الوصف</span>
                        <textarea rows={3} dir="auto" maxLength={TASK_MAX_TEXT} value={t.description} onChange={(e) => onChange(updateDraftTask(draft, t.key, { description: e.target.value }))} />
                      </label>
                      <label className="field">
                        <span>
                          معايير القبول <small className="muted">(سطر لكل معيار)</small>
                        </span>
                        <textarea rows={3} dir="auto" defaultValue={criteriaToText(t.acceptanceCriteria)} onChange={(e) => onChange(updateDraftTask(draft, t.key, { acceptanceCriteria: criteriaFromText(e.target.value) }))} />
                      </label>
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * «إنشاء خطة»: الهدف والمخطّط والمحرّك الافتراضي والقائمة ← المخطّط (قراءة فقط) ← مسودة قابلة للتعديل ← «اعتماد الخطة».
 * الرد اللي ما ينفع ينعرض خاماً مع «إعادة المحاولة». ترك مسودة أو مخطّط شغّال يُسجّل في النشاط.
 */
export function PlanDialog(props: { path: string; lists: TaskList[]; listId: string; plans: Record<string, PlanEvent>; connected: boolean; send: (c: ClientCommand) => void; onClose: () => void }) {
  const { path, send } = props;
  const [form, setForm] = useState<Form>({ goal: "", plannerEngine: "claude-code", defaultEngine: "claude-code", listId: props.listId, newList: "" });
  const [planId, setPlanId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [approving, setApproving] = useState(false);
  const ev = planId ? props.plans[planId] : undefined;
  const state = planId ? (ev?.state ?? "running") : null;

  useEffect(() => {
    if (ev?.state === "ready" && ev.tasks && !draft) setDraft(ev.tasks);
    if (ev?.state === "approve-failed") setApproving(false);
    if (ev?.state === "approved") props.onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ev]);

  const start = () => {
    const id = newPlanId();
    setDraft(null);
    setApproving(false);
    setPlanId(id);
    send({ type: "plan-create", path, planId: id, goal: form.goal.trim(), plannerEngine: form.plannerEngine, defaultEngine: form.defaultEngine });
  };
  /** الإغلاق: مخطّط شغّال يتوقف، ومسودة تحتاج تأكيد؛ الاثنين يتسجّلون «تُركت» */
  const close = () => {
    if (state === "running" && planId) send({ type: "plan-discard", path, planId, tasks: 0 });
    else if (draft && planId && state !== "approved") {
      if (!window.confirm(`تجاهل المسودة (${draft.length} مهمة)؟ ما انحفظ منها شي.`)) return;
      send({ type: "plan-discard", path, planId, tasks: draft.length });
    }
    props.onClose();
  };
  const back = () => {
    setPlanId(null);
    setDraft(null);
  };

  const listOk = form.listId !== NEW_LIST || !!form.newList.trim();
  const formProblem = !form.goal.trim() ? "اكتب الهدف." : form.goal.length > PLAN_MAX_GOAL ? `الهدف أطول من ${PLAN_MAX_GOAL} حرف.` : !listOk ? "اكتب اسم القائمة الجديدة." : null;
  const problem = draft ? draftProblem(draft) : null;
  const approve = () => {
    if (!draft || !planId || problem) return;
    setApproving(true);
    send({ type: "plan-approve", path, planId, listId: form.listId === NEW_LIST ? "" : form.listId, ...(form.listId === NEW_LIST ? { newList: form.newList.trim() } : {}), tasks: draft });
  };

  const listSelect = (
    <label className="field compact">
      <span>القائمة</span>
      <select value={form.listId} onChange={(e) => setForm({ ...form, listId: e.target.value })}>
        {props.lists.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
        <option value={NEW_LIST}>＋ قائمة جديدة…</option>
      </select>
    </label>
  );
  const newListInput = form.listId === NEW_LIST && (
    <label className="field compact">
      <span>اسم القائمة الجديدة</span>
      <input value={form.newList} maxLength={TASK_MAX_TITLE} dir="auto" placeholder="مثلاً: خطة الدخول" onChange={(e) => setForm({ ...form, newList: e.target.value })} />
    </label>
  );

  return (
    <Modal title={draft ? `مسودة الخطة (${draft.length})` : "إنشاء خطة"} onClose={close} className={`task-dialog${draft ? " plan-dialog-wide" : ""}`}>
      {!planId ? (
        <form
          className="task-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!formProblem) start();
          }}
        >
          <label className="field">
            <span>الهدف</span>
            <textarea rows={5} dir="auto" maxLength={PLAN_MAX_GOAL} value={form.goal} onChange={(e) => setForm({ ...form, goal: e.target.value })} placeholder="وش تبي توصل له؟ مثلاً: تسجيل دخول بـ GitHub مع اختبارات وصفحة إعدادات للحساب" required />
          </label>
          <div className="task-form-row">
            <label className="field">
              <span>المخطّط</span>
              <select value={form.plannerEngine} onChange={(e) => setForm({ ...form, plannerEngine: e.target.value as TaskEngine })}>
                {TASK_ENGINES.map((e) => (
                  <option key={e} value={e}>
                    {engineLabel(e)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>محرّك التنفيذ الافتراضي</span>
              <select value={form.defaultEngine} onChange={(e) => setForm({ ...form, defaultEngine: e.target.value as TaskEngine })}>
                {TASK_ENGINES.map((e) => (
                  <option key={e} value={e}>
                    {engineLabel(e)}
                  </option>
                ))}
              </select>
            </label>
            {listSelect}
          </div>
          {newListInput}
          <p className="muted small-text">المخطّط يقرأ المشروع فقط (ما يعدّل ولا يشغّل أوامر) مع عقل المشروع، ويقترح حتى {PLAN_MAX_TASKS} مهمة. تراجعها وتعدّلها قبل ما ينحفظ شي.</p>
          <div className="modal-actions">
            {formProblem && form.goal && <span className="brain-error">{formProblem}</span>}
            <button type="button" className="btn small push" onClick={close}>
              إلغاء
            </button>
            <button type="submit" className="btn primary small" disabled={!!formProblem || !props.connected}>
              إنشاء الخطة
            </button>
          </div>
        </form>
      ) : draft ? (
        <div className="task-preview">
          <p className="muted small-text" dir="auto">
            الهدف: {form.goal}
          </p>
          <DraftTable draft={draft} onChange={setDraft} />
          <div className="task-form-row">
            {listSelect}
            {newListInput}
          </div>
          <div className="modal-actions">
            {(problem || (ev?.state === "approve-failed" && ev.error)) && (
              <span className="brain-error" role="alert">
                {problem ?? ev?.error}
              </span>
            )}
            <button type="button" className="btn small danger push" onClick={close}>
              تجاهل المسودة
            </button>
            <button type="button" className="btn primary small" disabled={!!problem || !listOk || approving || !props.connected} onClick={approve}>
              اعتماد الخطة ({draft.length})
            </button>
          </div>
        </div>
      ) : state === "running" ? (
        <div className="task-preview" role="status">
          <p>جارٍ إنشاء الخطة بـ {engineLabel(form.plannerEngine)} (قراءة فقط)… ممكن ياخذ دقائق.</p>
          <div className="modal-actions">
            <button type="button" className="btn small push" onClick={() => planId && send({ type: "plan-cancel", planId })}>
              إيقاف
            </button>
          </div>
        </div>
      ) : (
        <div className="task-preview">
          <p className="task-error" role="alert" dir="auto">
            {state === "cancelled" ? "أُلغي إنشاء الخطة." : state === "invalid" ? `رد المخطّط ما ينفع كخطة: ${ev?.error ?? ""}` : (ev?.error ?? "تعذّر إنشاء الخطة.")}
          </p>
          {state === "invalid" && ev?.raw && (
            <details open>
              <summary className="muted small-text">النص الخام</summary>
              <pre className="plan-raw" dir="auto">
                {ev.raw}
              </pre>
            </details>
          )}
          <div className="modal-actions">
            <button type="button" className="btn small push" onClick={back}>
              تعديل الهدف
            </button>
            <button type="button" className="btn primary small" disabled={!props.connected} onClick={start}>
              <IconRetry size={14} />
              إعادة المحاولة
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
