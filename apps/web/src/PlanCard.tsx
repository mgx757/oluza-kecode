import { useId, useState } from "react";
import { MAX_PLAN_CHARS, type ClientCommand, type PendingPlan } from "@kecode/shared";
import { RichText } from "./RichText";
import { composerText as tx } from "./composerLocale";

export function PlanCard({ plan, sessionId, disabled, send, onSplit }: {
  plan: PendingPlan;
  sessionId: string;
  disabled: boolean;
  send: (cmd: ClientCommand) => void;
  /** «قسّمها لمهام» في لوحة مهام المشروع (مو للمحادثات السريعة) */
  onSplit?: () => void;
}) {
  const title = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(plan.text);
  const target = { sessionId, planId: plan.id };
  return (
    <section className="plan-card" aria-labelledby={title}>
      <h3 id={title}>{tx("الخطة المقترحة", "Proposed plan")}</h3>
      {editing ? <textarea aria-label={tx("نص الخطة", "Plan text")} dir="auto" value={draft} maxLength={MAX_PLAN_CHARS} onChange={(e) => setDraft(e.target.value)} /> : <RichText text={plan.text} />}
      <div className="plan-actions">
        {editing ? <>
          <button type="button" className="btn primary small" disabled={disabled || !draft.trim()} onClick={() => send({ type: "edit-plan", ...target, text: draft })}>{tx("حفظ التعديل", "Save edit")}</button>
          <button type="button" className="btn small" onClick={() => { setDraft(plan.text); setEditing(false); }}>{tx("تجاهل التعديل", "Discard edit")}</button>
        </> : <>
          <button type="button" className="btn primary small" disabled={disabled} onClick={() => send({ type: "execute-plan", ...target })}>{tx("تنفيذ الخطة", "Run the plan")}</button>
          {onSplit && <button type="button" className="btn small" disabled={disabled} title={tx("كل خطوة مهمة في لوحة المشروع تبدأ جلستها الخاصة", "Each step becomes a task on the project board with its own session")} onClick={onSplit}>{tx("قسّمها لمهام", "Split into tasks")}</button>}
          <button type="button" className="btn small" disabled={disabled} onClick={() => setEditing(true)}>{tx("تعديل", "Edit")}</button>
          <button type="button" className="btn small" disabled={disabled} onClick={() => send({ type: "cancel-plan", ...target })}>{tx("إلغاء الخطة", "Cancel plan")}</button>
        </>}
      </div>
    </section>
  );
}
