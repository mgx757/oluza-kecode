import { useRef } from "react";
import { DEFAULT_MODEL, ENGINES, modelLabel, type Engine, type ModelChoice } from "@kecode/shared";
import { engineAction, pickerEngines, stepIndex } from "./enginePicker";
import { EngineIcon, IconCheck, IconChevron } from "./icons";
import { useDismiss } from "./useDismiss";
import type { EnginesInfo } from "./useServer";

/** تنقّل بالأسهم داخل عمود (أزرار [data-nav]): فوق/تحت، Home/End. Tab يطلع من العمود لأن غير المختار tabIndex=-1 */
function navKeys(e: React.KeyboardEvent<HTMLElement>) {
  const dir = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
  const edge = e.key === "Home" ? 0 : e.key === "End" ? -1 : null;
  if (!dir && edge === null) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-nav]:not(:disabled)")];
  if (!items.length) return;
  e.preventDefault();
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = edge !== null ? (edge === 0 ? 0 : items.length - 1) : stepIndex(at < 0 ? 0 : at, items.length, dir as -1 | 1);
  items[next].focus();
}

/** قائمة النماذج المضغوطة: علامة على الحالي، ونموذج محفوظ برا القائمة يظهر أولها */
export function ModelColumn(props: { models: ModelChoice[]; current: string; onPick: (m: string) => void }) {
  const known = props.models.some((m) => m.value === props.current);
  const list = known ? props.models : [{ value: props.current, label: modelLabel(props.current, props.models) }, ...props.models];
  return (
    <div className="emp-models" role="menu" aria-label="النموذج" onKeyDown={navKeys}>
      {list.map((m) => (
        <button key={m.value} type="button" role="menuitemradio" data-nav aria-checked={m.value === props.current} tabIndex={m.value === props.current ? 0 : -1} className="emp-model" onClick={() => props.onPick(m.value)}>
          <span className="menu-check">{m.value === props.current && <IconCheck />}</span>
          <span className="emp-model-text">
            {m.label}
            {m.description && <small className="muted model-desc">{m.description}</small>}
          </span>
        </button>
      ))}
      <div className="emp-foot muted">يطبّق من الرسالة الجاية</div>
    </div>
  );
}

/** زر واحد: أيقونة المحرّك الحالي واسم النموذج. يفتح عمودين: المحرّكات الجاهزة (أيقونات) ونماذج المحرّك الحالي */
export function EngineModelPicker(props: {
  engine: Engine;
  engines: EnginesInfo | null;
  model: string;
  models: ModelChoice[];
  /** المحرّك الحالي يدعم اختيار النموذج */
  modelSupported: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPickEngine: (engine: Engine) => void;
  onPickModel: (model: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { open, onOpenChange } = props;
  useDismiss(ref, open, () => onOpenChange(false));
  const label = ENGINES.find((e) => e.id === props.engine)?.label ?? props.engine;
  const list = pickerEngines(props.engines, props.engine);
  return (
    <div className="engine-menu" ref={ref}>
      <button
        type="button"
        className="tool-btn emp-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
        title={props.modelSupported ? `${label} · النموذج (يطبّق من الرسالة الجاية) · أو اكتب /model` : `المحرّك: ${label}`}
      >
        <EngineIcon engine={props.engine} size={16} />
        <span>{props.modelSupported ? modelLabel(props.model || DEFAULT_MODEL, props.models) : label}</span>
        <IconChevron />
      </button>
      {open && (
        <div className="menu emp" role="dialog" aria-label="المحرّك والنموذج">
          <div className="emp-engines" role="radiogroup" aria-label="المحرّك" onKeyDown={navKeys}>
            {list.map((id) => {
              const name = ENGINES.find((e) => e.id === id)?.label ?? id;
              const on = id === props.engine;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  data-nav
                  aria-checked={on}
                  aria-label={name}
                  title={name}
                  tabIndex={on ? 0 : -1}
                  className={`emp-eng ${on ? "on" : ""}`}
                  onClick={() => {
                    onOpenChange(false);
                    const a = engineAction(props.engine, id);
                    if (a?.kind === "engine") props.onPickEngine(a.engine);
                  }}
                >
                  <EngineIcon engine={id} size={28} />
                </button>
              );
            })}
          </div>
          {props.modelSupported ? (
            <ModelColumn models={props.models} current={props.model || DEFAULT_MODEL} onPick={(m) => props.onPickModel(m)} />
          ) : (
            <div className="emp-models emp-none muted">اختيار النموذج غير متاح لـ {label} بعد.</div>
          )}
        </div>
      )}
    </div>
  );
}
