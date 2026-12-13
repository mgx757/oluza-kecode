import { useId, useState } from "react";
import { ENGINES, MAX_PLAN_CHARS, type ClientCommand, type Engine, type PendingPlan } from "@kecode/shared";
import { RichText } from "./RichText";
import { EngineIcon } from "./icons";
import { composerText as tx, isEnglish } from "./composerLocale";
import { guardDecision, useArmed } from "./armDelay";

export function PlanCard({ plan, sessionId, disabled, send, onSplit, delegateEngines }: {
  plan: PendingPlan;
  sessionId: string;
  disabled: boolean;
  send: (cmd: ClientCommand) => void;
  /** «قسّمها لمهام» في لوحة مهام المشروع (مو للمحادثات السريعة) */
  onSplit?: () => void;
  /** «نفّذها بـ…»: محرّكات ثانية جاهزة تنفّذ الخطة كوكيل فرعي في نفس الجلسة */
  delegateEngines?: Engine[];
}) {
  const [picking, setPicking] = useState(false);
  const title = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(plan.text);
  const target = { sessionId, planId: plan.id };
  // «تنفيذ الخطة» يتعطل أول 500ms بعد ظهور البطاقة (نفس أزرار الموافقة)
  const armed = useArmed(true, plan.id);
  const arming = !disabled && !armed ? { "aria-disabled": true, "data-arming": "" } : {};
  return (
    <section className="plan-card" aria-labelledby={title}>
      <h3 id={title}>{tx("الخطة المقترحة", "Proposed plan")}</h3>
      {editing ? <textarea aria-label={tx("نص الخطة", "Plan text")} dir="auto" value={draft} maxLength={MAX_PLAN_CHARS} onChange={(e) => setDraft(e.target.value)} /> : <RichText text={plan.text} />}
      <div className="plan-actions">
        {editing ? <>
          <button type="button" className="btn primary small" disabled={disabled || !draft.trim()} onClick={() => send({ type: "edit-plan", ...target, text: draft })}>{tx("حفظ التعديل", "Save edit")}</button>
          <button type="button" className="btn small" onClick={() => { setDraft(plan.text); setEditing(false); }}>{tx("تجاهل التعديل", "Discard edit")}</button>
        </> : <>
          <button type="button" className="btn primary small" disabled={disabled} {...arming} onClick={() => guardDecision(armed, () => send({ type: "execute-plan", ...target }))}>{tx("تنفيذ الخطة", "Run the plan")}</button>
          {delegateEngines?.length ? (
            <button type="button" className="btn small" disabled={disabled} aria-expanded={picking} title={tx("محرّك ثاني ينفّذ الخطة في نفس المجلد، وطلباته تطلع لك بنفس الموافقات", "Another engine carries out the plan in the same folder; its requests come to you with the same approvals")} onClick={() => setPicking(!picking)}>{tx("نفّذها بـ…", "Run it with…")}</button>
          ) : null}
          {onSplit && <button type="button" className="btn small" disabled={disabled} title={tx("كل خطوة مهمة في لوحة المشروع تبدأ جلستها الخاصة", "Each step becomes a task on the project board with its own session")} onClick={onSplit}>{tx("قسّمها لمهام", "Split into tasks")}</button>}
          <button type="button" className="btn small" disabled={disabled} onClick={() => setEditing(true)}>{tx("تعديل", "Edit")}</button>
          <button type="button" className="btn small" disabled={disabled} onClick={() => send({ type: "cancel-plan", ...target })}>{tx("إلغاء الخطة", "Cancel plan")}</button>
        </>}
      </div>
      {picking && !editing && delegateEngines?.length ? (
        <div className="plan-actions plan-delegate" role="group" aria-label={tx("نفّذها بـ…", "Run it with…")}>
          {delegateEngines.map((id) => (
            <button key={id} type="button" className="btn small" disabled={disabled} {...arming} onClick={() => guardDecision(armed, () => { setPicking(false); send({ type: "delegate", ...target, engine: id, mode: "execute", lang: isEnglish() ? "en" : "ar" }); })}>
              <EngineIcon engine={id} size={14} /> {ENGINES.find((e) => e.id === id)?.label ?? id}
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
