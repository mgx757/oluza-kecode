import { useId, useState } from "react";
import { DEFAULT_MODEL, MAX_PLAN_CHARS, type ClientCommand, type Engine, type ModelChoice, type PendingPlan } from "@seework/shared";
import { RichText } from "./RichText";
import { HiddenCharsWarning } from "./hiddenChars";
import { EngineIcon } from "./icons";
import { PlanRunnerPicker } from "./PlanRunnerPicker";
import { planRunners, runnerLabel, runPlanCommand, savedRunner, saveRunner, type PlanRunner } from "./planRunner";
import { composerText as tx, isEnglish } from "./composerLocale";
import { guardDecision, useArmed } from "./armDelay";
import { useSeework } from "./seework/ui";
import { Ms } from "./seework/Ms";
import { SW_BADGE, SW_BTN, SW_BTN_PRIMARY, SW_CARD, SW_INPUT, SW_LABEL, SW_TITLE } from "./seework/cardUi";

const NO_MODELS = (): ModelChoice[] => [];

export function PlanCard({ plan, sessionId, disabled, send, onSplit, delegateEngines, engine, model, modelsOf = NO_MODELS }: {
  plan: PendingPlan;
  sessionId: string;
  disabled: boolean;
  send: (cmd: ClientCommand) => void;
  /** «قسّمها لمهام» في لوحة مهام المشروع (مو للمحادثات السريعة) */
  onSplit?: () => void;
  /** «نفّذها بـ…»: محرّكات ثانية جاهزة تنفّذ الخطة كوكيل فرعي في نفس الجلسة */
  delegateEngines?: Engine[];
  /** محرّك الجلسة ونموذجها: تنفيذ الخطة بنموذج ثاني من نفس المحرّك، وحفظ آخر اختيار */
  engine?: Engine;
  model?: string;
  modelsOf?: (e: Engine) => ModelChoice[];
}) {
  const [picking, setPicking] = useState(false);
  const title = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(plan.text);
  const target = { sessionId, planId: plan.id };
  // «تنفيذ الخطة» يتعطل أول 500ms بعد ظهور البطاقة (نفس أزرار الموافقة)
  const armed = useArmed(true, plan.id);
  const arming = !disabled && !armed ? { "aria-disabled": true, "data-arming": "" } : {};
  const sw = useSeework();
  const runners = planRunners(engine, delegateEngines ?? [], modelsOf);
  const saved = savedRunner(engine, runners);
  const run = (r: PlanRunner) => guardDecision(armed, () => {
    saveRunner(engine, r);
    setPicking(false);
    send(runPlanCommand(engine, r, target, isEnglish() ? "en" : "ar"));
  });
  const runWith = tx("نفّذها بـ…", "Run it with…");
  const runWithHint = engine && runners.includes(engine)
    ? tx("خطّط بنموذج قوي ونفّذ بنموذج أرخص، أو خلّ محرّك ثاني ينفّذها في نفس المجلد بنفس الموافقات", "Plan with a strong model and run it with a cheaper one, or let another engine run it in the same folder with the same approvals")
    : tx("محرّك ثاني ينفّذ الخطة في نفس المجلد، وطلباته تطلع لك بنفس الموافقات", "Another engine carries out the plan in the same folder; its requests come to you with the same approvals");
  const first = runners[0];
  const picker = picking && !editing && first ? (
    <PlanRunnerPicker planner={engine} runners={runners} modelsOf={modelsOf} disabled={disabled} arming={arming} seework={sw} onRun={run}
      initial={saved ?? { engine: first, model: first === engine ? model ?? DEFAULT_MODEL : DEFAULT_MODEL }} />
  ) : null;
  if (sw) {
    // SeeWork: نفس الأزرار والأوامر بشكل بطاقة الموافقة. «إلغاء الخطة» في بداية الصف و«تنفيذ الخطة» في نهايته
    // (بينهم الأزرار الثانوية والمسافة كاملة)، و«تنفيذ» و«نفّذها بـ…» متسلّحة بعد 500ms مثل أزرار الموافقة
    return (
      <section className={`${SW_CARD} sw-bidi`} aria-labelledby={title} data-plan-card="">
        <header className="flex items-center justify-between gap-gutter-sm">
          <div className="flex items-center gap-gutter-sm min-w-0">
            <Ms n="checklist" className="text-[15px] text-warning" />
            <h3 id={title} className={`${SW_TITLE} truncate`}>{tx("الخطة المقترحة", "Proposed plan")}</h3>
          </div>
          <span className={editing ? SW_BADGE.neutral : SW_BADGE.pending} role="status">{editing ? tx("تعديل", "Editing") : tx("تنتظر قرارك", "Awaiting your decision")}</span>
        </header>
        {editing ? (
          <textarea aria-label={tx("نص الخطة", "Plan text")} dir="auto" rows={10} className={`${SW_INPUT} py-gutter-sm font-mono text-mono-sm`} value={draft} maxLength={MAX_PLAN_CHARS} onChange={(e) => setDraft(e.target.value)} />
        ) : (
          <div className="sw-prose min-w-0 [overflow-wrap:anywhere]">
            <HiddenCharsWarning texts={[plan.text]} />
            <RichText text={plan.text} lines reveal />
          </div>
        )}
        {editing ? (
          <footer className="flex items-center justify-between gap-gutter-sm pt-gutter-xs" data-decision-row="apart">
            <button type="button" className={SW_BTN} onClick={() => { setDraft(plan.text); setEditing(false); }}>{tx("تجاهل التعديل", "Discard edit")}</button>
            <button type="button" className={SW_BTN_PRIMARY} disabled={disabled || !draft.trim()} onClick={() => send({ type: "edit-plan", ...target, text: draft })}>{tx("حفظ التعديل", "Save edit")}</button>
          </footer>
        ) : (
          <footer className="flex flex-wrap items-center justify-between gap-gutter-sm pt-gutter-xs" data-decision-row="apart">
            <button type="button" className={SW_BTN} disabled={disabled} data-plan-action="cancel" onClick={() => send({ type: "cancel-plan", ...target })}>{tx("إلغاء الخطة", "Cancel plan")}</button>
            <div className="flex flex-wrap items-center gap-gutter-sm">
              <button type="button" className={SW_BTN} disabled={disabled} onClick={() => setEditing(true)}>
                <Ms n="edit" className="text-[14px]" />
                <span>{tx("تعديل", "Edit")}</span>
              </button>
              {onSplit && (
                <button type="button" className={SW_BTN} disabled={disabled} title={tx("كل خطوة مهمة في لوحة المشروع تبدأ جلستها الخاصة", "Each step becomes a task on the project board with its own session")} onClick={onSplit}>
                  <Ms n="format_list_bulleted" className="text-[14px]" />
                  <span>{tx("قسّمها لمهام", "Split into tasks")}</span>
                </button>
              )}
              {saved && (
                <button type="button" className={SW_BTN} disabled={disabled} {...arming} data-plan-action="run-saved" onClick={() => run(saved)}>
                  <EngineIcon engine={saved.engine} size={14} />
                  <span>{tx("نفّذها بـ ", "Run with ")}<bdi>{runnerLabel(saved, modelsOf)}</bdi></span>
                </button>
              )}
              {first && (
                <button type="button" className={SW_BTN} disabled={disabled} aria-expanded={picking} title={runWithHint} onClick={() => setPicking(!picking)}>
                  <Ms n="call_split" className="text-[14px]" />
                  <span>{saved ? tx("غيّر المنفّذ", "Change runner") : runWith}</span>
                </button>
              )}
              <button type="button" className={SW_BTN_PRIMARY} disabled={disabled} {...arming} data-plan-action="run" onClick={() => guardDecision(armed, () => send({ type: "execute-plan", ...target }))}>
                <Ms n="play_arrow" className="text-[14px]" />
                <span>{tx("تنفيذ الخطة", "Run the plan")}</span>
              </button>
            </div>
          </footer>
        )}
        {picker}
      </section>
    );
  }
  return (
    <section className="plan-card" aria-labelledby={title}>
      <h3 id={title}>{tx("الخطة المقترحة", "Proposed plan")}</h3>
      {editing ? <textarea aria-label={tx("نص الخطة", "Plan text")} dir="auto" value={draft} maxLength={MAX_PLAN_CHARS} onChange={(e) => setDraft(e.target.value)} /> : <><HiddenCharsWarning texts={[plan.text]} /><RichText text={plan.text} reveal /></>}
      <div className="plan-actions">
        {editing ? <>
          <button type="button" className="btn primary small" disabled={disabled || !draft.trim()} onClick={() => send({ type: "edit-plan", ...target, text: draft })}>{tx("حفظ التعديل", "Save edit")}</button>
          <button type="button" className="btn small" onClick={() => { setDraft(plan.text); setEditing(false); }}>{tx("تجاهل التعديل", "Discard edit")}</button>
        </> : <>
          <button type="button" className="btn primary small" disabled={disabled} {...arming} onClick={() => guardDecision(armed, () => send({ type: "execute-plan", ...target }))}>{tx("تنفيذ الخطة", "Run the plan")}</button>
          {saved && <button type="button" className="btn small" disabled={disabled} {...arming} onClick={() => run(saved)}>{tx("نفّذها بـ ", "Run with ")}<bdi>{runnerLabel(saved, modelsOf)}</bdi></button>}
          {first && <button type="button" className="btn small" disabled={disabled} aria-expanded={picking} title={runWithHint} onClick={() => setPicking(!picking)}>{saved ? tx("غيّر المنفّذ", "Change runner") : runWith}</button>}
          {onSplit && <button type="button" className="btn small" disabled={disabled} title={tx("كل خطوة مهمة في لوحة المشروع تبدأ جلستها الخاصة", "Each step becomes a task on the project board with its own session")} onClick={onSplit}>{tx("قسّمها لمهام", "Split into tasks")}</button>}
          <button type="button" className="btn small" disabled={disabled} onClick={() => setEditing(true)}>{tx("تعديل", "Edit")}</button>
          <button type="button" className="btn small" disabled={disabled} onClick={() => send({ type: "cancel-plan", ...target })}>{tx("إلغاء الخطة", "Cancel plan")}</button>
        </>}
      </div>
      {picker}
    </section>
  );
}
