import { useId, useState } from "react";
import { MAX_PLAN_CHARS, type ClientCommand, type PendingPlan } from "@kecode/shared";
import { RichText } from "./RichText";

export function PlanCard({ plan, sessionId, disabled, send }: {
  plan: PendingPlan;
  sessionId: string;
  disabled: boolean;
  send: (cmd: ClientCommand) => void;
}) {
  const title = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(plan.text);
  const target = { sessionId, planId: plan.id };
  return (
    <section className="plan-card" aria-labelledby={title}>
      <h3 id={title}>الخطة المقترحة</h3>
      {editing ? <textarea aria-label="نص الخطة" dir="auto" value={draft} maxLength={MAX_PLAN_CHARS} onChange={(e) => setDraft(e.target.value)} /> : <RichText text={plan.text} />}
      <div className="plan-actions">
        {editing ? <>
          <button type="button" className="btn primary small" disabled={disabled || !draft.trim()} onClick={() => send({ type: "edit-plan", ...target, text: draft })}>حفظ التعديل</button>
          <button type="button" className="btn small" onClick={() => { setDraft(plan.text); setEditing(false); }}>تجاهل التعديل</button>
        </> : <>
          <button type="button" className="btn primary small" disabled={disabled} onClick={() => send({ type: "execute-plan", ...target })}>تنفيذ الخطة</button>
          <button type="button" className="btn small" disabled={disabled} onClick={() => setEditing(true)}>تعديل</button>
          <button type="button" className="btn small" disabled={disabled} onClick={() => send({ type: "cancel-plan", ...target })}>إلغاء الخطة</button>
        </>}
      </div>
    </section>
  );
}
