import { useEffect, useState } from "react";
import { dropStep, ENGINES, MAX_TEAM_GOAL, MIN_TEAM_STEPS, type ClientCommand, type Engine, type TaskTeam, type TeamPlan, type TeamRole, type TeamStep } from "@seework/shared";
import { composerText as tx, isEnglish, serverText } from "../composerLocale";
import { EngineIcon } from "../icons";
import { Modal } from "../Modal";

export interface TeamPlanState {
  running: boolean;
  plan?: TeamPlan;
  /** معرّف الفريق اللي بدأ الحين */
  started?: string;
  error?: string;
  at: number;
}

const ROLES: Record<TeamRole, () => string> = {
  build: () => tx("بناء", "Build"),
  ui: () => tx("واجهة", "Interface"),
  test: () => tx("اختبار", "Tests"),
  security: () => tx("أمان", "Security"),
  docs: () => tx("توثيق", "Docs"),
  review: () => tx("مراجعة", "Review"),
};
export const roleLabel = (r: TeamRole) => (ROLES[r] ?? ROLES.build)();
const engineLabel = (engine: string) => ENGINES.find((e) => e.id === engine)?.label ?? engine;

/** «تبدأ الآن»، أو الخطوات اللي تنتظرها ومعها سبب الانتظار لو كان ملفاً مشتركاً */
export function stepWait(s: TeamStep): string {
  if (!s.after.length) return tx("تبدأ الآن", "Starts now");
  const steps = s.after.map((n) => n + 1).join(tx("، ", ", "));
  const wait = s.after.length === 1 ? tx(`بعد دمج الخطوة ${steps}`, `After step ${steps} is merged`) : tx(`بعد دمج الخطوات ${steps}`, `After steps ${steps} are merged`);
  const same = s.shared?.filter((x) => s.after.includes(x.step)) ?? [];
  if (!same.length) return wait;
  return same.some((x) => !x.file) ? tx(`${wait}، لأن ملفاتها غير محددة`, `${wait}, because its files aren't known`) : tx(`${wait}، لأنهما تعدّلان ${same[0]!.file}`, `${wait}, because both edit ${same[0]!.file}`);
}

/**
 * «فريق وكلاء»: هدف واحد، والمشرف يقترح خطواته، والمستخدم يراجعها ويختار وكيل كل خطوة ثم يبدأ.
 * ما يبدأ وكيل ولا تنضاف مهمة قبل «ابدأ الفريق».
 */
export function TeamDialog(props: {
  projects: Array<{ key: string; name: string; sessionId: string; plan?: TeamPlanState }>;
  engines: Engine[];
  modelFor?: ((engine: Engine) => string | undefined) | undefined;
  connected: boolean;
  send: (cmd: ClientCommand) => boolean | void;
  onClose: () => void;
}) {
  const [key, setKey] = useState((props.projects.find((p) => p.plan?.plan || p.plan?.running) ?? props.projects[0])?.key ?? "");
  const target = props.projects.find((p) => p.key === key);
  const state = target?.plan;
  const [goal, setGoal] = useState(state?.plan?.goal ?? "");
  /** اختيار المستخدم؛ المحرّكات ممكن تجهز بعد ما تنفتح النافذة، أو يقف المختار */
  const [chosen, setEngine] = useState<Engine | "">("");
  const ready = (e: Engine | "" | undefined) => (e && props.engines.includes(e) ? e : undefined);
  const engine: Engine | "" = ready(chosen) ?? props.engines[0] ?? "";
  const [steps, setSteps] = useState<TeamStep[]>(state?.plan?.steps ?? []);
  /** رقم ثابت لكل خطوة: العنوان ممكن يتكرر، والترتيب يتغيّر مع الحذف */
  const [ids, setIds] = useState<number[]>(steps.map((_, i) => i));
  /** وكيل كل خطوة برقمها؛ غير الموجودة تاخذ وكيل المشرف */
  const [agents, setAgents] = useState<Record<number, Engine>>({});
  /** أرسلنا «ابدأ» وننتظر الرد: ضغطة ثانية تبدأ فريقاً ثانياً */
  const [starting, setStarting] = useState(false);
  /** وقت آخر أمر أرسلناه: رد أقدم منه ما يخصه */
  const [asked, setAsked] = useState<number | null>(null);
  const fresh = !!state && asked !== null && state.at >= asked;

  // الخادم يعيد إرسال الخطة نفسها مع كل تحديث للمهام: ما تنمسح تعديلات المستخدم إلا لو تغيّرت فعلاً
  useEffect(() => {
    setSteps(state?.plan?.steps ?? []);
    setIds((state?.plan?.steps ?? []).map((_, i) => i));
    setAgents({});
    if (state?.plan) setGoal(state.plan.goal);
  }, [key, state?.plan ? JSON.stringify(state.plan) : ""]); // eslint-disable-line react-hooks/exhaustive-deps
  // رد على طلب البدء، أو انقطع الاتصال فما ندري: الزر يرجع
  useEffect(() => {
    if (!props.connected || (fresh && (state?.error || state?.started))) setStarting(false);
  }, [state, props.connected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (fresh && state?.started) props.onClose();
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!target) return null;
  const lang = isEnglish() ? ("en" as const) : ("ar" as const);
  const run = (cmd: ClientCommand) => {
    if (props.send(cmd) === false) return;
    setAsked(Date.now());
    if (cmd.type === "team-start") setStarting(true);
  };
  const model = (e: Engine) => {
    const m = props.modelFor?.(e);
    return m ? { model: m } : {};
  };
  const agentOf = (i: number): Engine | "" => ready(agents[ids[i]!]) ?? engine;
  const off = !props.connected;
  const planned = !!state?.plan && steps.length > 0;
  const error = state?.error && fresh ? serverText(state.error) : null;

  return (
    <Modal title={tx("فريق وكلاء", "Agent team")} className="form-modal team-modal" onClose={props.onClose}>
      <div className="modal-body team-body">
        {!planned && (
          <form className="team-form" onSubmit={(e) => { e.preventDefault(); if (engine && goal.trim()) run({ type: "team-plan", sessionId: target.sessionId, goal: goal.trim(), engine, ...model(engine), lang }); }}>
            {props.projects.length > 1 && (
              <label className="stack">
                <span>{tx("المشروع", "Project")}</span>
                <select className="input" value={key} disabled={state?.running} onChange={(e) => setKey(e.target.value)}>
                  {props.projects.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
                </select>
              </label>
            )}
            <label className="stack">
              <span>{tx("ماذا تريد من الفريق؟", "What should the team do?")}</span>
              <textarea className="input" data-autofocus="" rows={4} maxLength={MAX_TEAM_GOAL} dir={goal ? "auto" : undefined} disabled={state?.running} value={goal} onChange={(e) => setGoal(e.target.value)} />
            </label>
            <label className="stack">
              <span>{tx("المشرف", "Supervisor")}</span>
              <select className="input" value={engine} disabled={state?.running} onChange={(e) => setEngine(e.target.value as Engine)}>
                {props.engines.map((e) => <option key={e} value={e}>{engineLabel(e)}</option>)}
              </select>
            </label>
            <p className="muted small-text">{props.engines.length ? tx("يقرأ المشرف المشروع ويقترح خطوات. لا يبدأ أي وكيل قبل موافقتك.", "The supervisor reads the project and suggests steps. No agent starts until you approve.") : tx("لا يوجد محرّك جاهز. جهّز واحداً من الإعدادات.", "No engine is ready. Set one up in Settings.")}</p>
            {error && <p className="form-error" role="alert">{error}</p>}
            {state?.running && <p role="status">{tx("المشرف يقرأ المشروع ويقسّم العمل…", "The supervisor is reading the project and splitting the work…")}</p>}
            <div className="modal-actions">
              {state?.running
                ? <button type="button" className="btn" disabled={off} onClick={() => run({ type: "team-plan-cancel", sessionId: target.sessionId })}>{tx("إيقاف", "Stop")}</button>
                : <button type="submit" className="btn primary" disabled={off || !engine || !goal.trim()}>{tx("اقترح الخطوات", "Suggest steps")}</button>}
            </div>
          </form>
        )}
        {planned && (
          <>
            <p className="team-goal" dir="auto">{state.plan!.goal}</p>
            {state.plan!.note && <p className="muted small-text" dir="auto">{state.plan!.note}</p>}
            <ol className="team-steps">
              {steps.map((s, i) => (
                <li key={ids[i]} className="box">
                  <div className="row">
                    <strong className="grow" dir="auto">{i + 1}. {s.title}</strong>
                    {s.project && <span className="team-role small-text" title={tx("في مشروع مربوط", "In a linked project")}><bdi>{s.project}</bdi></span>}
                    <span className="team-role small-text">{roleLabel(s.role)}</span>
                  </div>
                  <p className="muted small-text">{stepWait(s)}</p>
                  {(s.detail || s.files.length > 0 || s.criteria?.length) && (
                    <details>
                      <summary>{tx("التفاصيل", "Details")}</summary>
                      {s.detail && <p dir="auto" className="team-detail">{s.detail}</p>}
                      {s.files.length > 0 && <p className="mono small-text" dir="ltr">{s.files.join("  ")}</p>}
                      {s.criteria?.length ? <ul>{s.criteria.map((c) => <li key={c} dir="auto">{c}</li>)}</ul> : null}
                    </details>
                  )}
                  <div className="row">
                    {agentOf(i) && <EngineIcon engine={agentOf(i) as Engine} size={14} />}
                    <select className="input" aria-label={tx(`وكيل الخطوة ${i + 1}`, `Agent for step ${i + 1}`)} value={agentOf(i)} onChange={(e) => setAgents({ ...agents, [ids[i]!]: e.target.value as Engine })}>
                      {props.engines.map((e) => <option key={e} value={e}>{engineLabel(e)}</option>)}
                    </select>
                    <button type="button" className="btn small push" disabled={steps.length <= MIN_TEAM_STEPS} onClick={() => { setSteps(dropStep(steps, i)); setIds(ids.filter((_, k) => k !== i)); }}>{tx("حذف", "Remove")}</button>
                  </div>
                </li>
              ))}
            </ol>
            <p className="muted small-text">{tx("كل وكيل يعمل في نسخته من المشروع، وأنت من يدمج.", "Each agent works in its own copy of the project, and you do the merging.")}</p>
            {error && <p className="form-error" role="alert">{error}</p>}
            <div className="modal-actions">
              <button type="button" className="btn primary" disabled={off || starting || (fresh && !!state.started) || steps.some((_, i) => !agentOf(i))} onClick={() => run({
                type: "team-start", sessionId: target.sessionId, goal: state.plan!.goal, lang,
                steps: steps.map(({ shared: _, asked: __, ...s }, i) => ({ ...s, engine: agentOf(i) as Engine, ...model(agentOf(i) as Engine) })),
              })}>{tx("ابدأ الفريق", "Start the team")}</button>
              <button type="button" className="btn" disabled={off} onClick={() => run({ type: "team-plan-cancel", sessionId: target.sessionId })}>{tx("خطة أخرى", "Another plan")}</button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

export interface TeamProgress {
  id: string;
  goal: string;
  total: number;
  done: number;
  running: number;
  /** خطوات واقفة على المستخدم: موافقة أو سؤال أو دمج */
  waiting: number;
}

/** الفرق اللي ما خلصت، من مهام اللوحة نفسها */
export function teamProgress(rows: ReadonlyArray<{ task: { team?: TaskTeam }; column: "todo" | "progress" | "done"; running: boolean }>): TeamProgress[] {
  const out = new Map<string, TeamProgress>();
  for (const { task: { team }, column, running } of rows) {
    if (!team) continue;
    const t = out.get(team.id) ?? { id: team.id, goal: team.goal, total: 0, done: 0, running: 0, waiting: 0 };
    t.total++;
    if (column === "done") t.done++;
    else if (running) t.running++;
    else if (column === "progress") t.waiting++;
    out.set(team.id, t);
  }
  return [...out.values()].filter((t) => t.done < t.total);
}

export function TeamStrip(props: { teams: TeamProgress[] }) {
  if (!props.teams.length) return null;
  return (
    <ul className="team-strip" aria-label={tx("الفرق", "Teams")}>
      {props.teams.map((t) => (
        <li key={t.id}>
          <span className="grow" dir="auto">{t.goal}</span>
          <span className="muted small-text">{[
            tx(`اكتمل ${t.done} من ${t.total}`, `${t.done} of ${t.total} done`),
            t.running ? tx(`يعمل ${t.running}`, `${t.running} running`) : "",
            t.waiting ? tx(`ينتظرك ${t.waiting}`, `${t.waiting} waiting for you`) : "",
          ].filter(Boolean).join(" · ")}</span>
        </li>
      ))}
    </ul>
  );
}
