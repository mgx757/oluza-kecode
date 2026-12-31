import { useId, useState } from "react";
import { DEFAULT_MODEL, ENGINES, type Engine, type ModelChoice } from "@seework/shared";
import { composerText as tx, serverText } from "./composerLocale";
import type { PlanRunner } from "./planRunner";
import { SW_BTN_PRIMARY, SW_INPUT, SW_LABEL } from "./seework/cardUi";

/** «نفّذها بـ…»: محرّك ونموذج، ثم تنفيذ. الأزرار تتسلّح مثل باقي بطاقة الخطة (arming من البطاقة) */
export function PlanRunnerPicker({ planner, runners, initial, modelsOf, disabled, arming, seework, onRun }: {
  planner?: Engine;
  runners: Engine[];
  initial: PlanRunner;
  modelsOf: (e: Engine) => ModelChoice[];
  disabled: boolean;
  arming: object;
  seework: boolean;
  onRun: (r: PlanRunner) => void;
}) {
  const id = useId();
  const [pick, setPick] = useState(initial);
  const info = (e: Engine) => ENGINES.find((x) => x.id === e);
  const models = info(pick.engine)?.models ? modelsOf(pick.engine) : [];
  const listed = models.some((m) => m.value === pick.model);
  const label = seework ? SW_LABEL : "muted";
  const input = seework ? SW_INPUT : "input";
  return (
    <div className={seework ? "flex flex-wrap items-end justify-end gap-gutter-sm" : "plan-actions plan-delegate"} role="group" aria-label={tx("نفّذها بـ…", "Run it with…")}>
      <div className="grid gap-1 min-w-0">
        <label htmlFor={`${id}e`} className={label}>{tx("المحرّك", "Engine")}</label>
        <select id={`${id}e`} className={input} disabled={disabled} value={pick.engine} onChange={(e) => setPick({ engine: e.target.value as Engine, model: DEFAULT_MODEL })}>
          {runners.map((r) => (
            <option key={r} value={r}>{info(r)?.label ?? r}{r === planner ? tx(" (المحادثة نفسها)", " (this chat)") : ""}</option>
          ))}
        </select>
      </div>
      {models.length > 1 && (
        <div className="grid gap-1 min-w-0">
          <label htmlFor={`${id}m`} className={label}>{tx("النموذج", "Model")}</label>
          <select id={`${id}m`} className={input} disabled={disabled} value={pick.model} onChange={(e) => setPick({ ...pick, model: e.target.value })}>
            {!listed && <option value={pick.model}>{pick.model === DEFAULT_MODEL ? tx("الافتراضي", "Default") : pick.model}</option>}
            {models.map((m) => <option key={m.value} value={m.value}>{serverText(m.label)}</option>)}
          </select>
        </div>
      )}
      <button type="button" className={seework ? SW_BTN_PRIMARY : "btn primary small"} disabled={disabled} {...arming} data-plan-action="run-with" onClick={() => onRun(pick)}>
        {tx("نفّذ", "Run")}
      </button>
    </div>
  );
}
