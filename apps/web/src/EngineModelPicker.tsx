import { Ms } from "./seework/Ms";
import { useSeework } from "./seework/ui";
import { useRef, useState } from "react";
import { DEFAULT_MODEL, ENGINES, modelLabel, type Engine, type ModelChoice } from "@seework/shared";
import { pickerEntries, stepIndex } from "./enginePicker";
import { ComposerPopover } from "./ComposerPopover";
import { stateLabel } from "./EngineUi";
import { openAgents } from "./settingsNav";
import { EngineIcon, IconCheck, IconChevron, IconWarn } from "./icons";
import { useDismiss } from "./useDismiss";
import type { EnginesInfo } from "./useServer";
import { composerText as tx } from "./composerLocale";
import { localModel, localModelLabel } from "./models";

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

/** نماذج محرّك واحد: علامة على الحالي، ونموذج محفوظ برا القائمة يظهر أولها. current فاضي = محرّك ثاني، ما فيه مختار */
export function ModelColumn(props: { models: ModelChoice[]; current: string; onPick: (m: string) => void; disabled?: string | undefined; label?: string }) {
  const known = !props.current || props.models.some((m) => m.value === props.current);
  const list = (known ? props.models : [{ value: props.current, label: modelLabel(props.current, props.models) }, ...props.models]).map(localModel);
  return (
    <div className="em-models" role="group" aria-label={props.label ?? tx("النموذج", "Model")}>
      {list.map((m) => (
        <button key={m.value} type="button" role="menuitemradio" data-nav aria-checked={m.value === props.current} tabIndex={m.value === props.current ? 0 : -1} disabled={!!props.disabled} title={props.disabled} className="composer-menu-item" onClick={() => props.onPick(m.value)}>
          <span className="composer-menu-text">
            {m.label}
            {m.paid && <small className="model-paid">{tx("مدفوع وخارج اشتراكك، يحتاج إلى رصيد إضافي", "Paid, outside your plan. Needs extra credits")}</small>}
            {m.description && <small className="muted model-desc"><bdi>{m.description}</bdi></small>}
          </span>
          <span className="menu-check">{m.paid && <span className="engine-warn"><IconWarn size={16} /></span>}{m.value === props.current && <IconCheck />}</span>
        </button>
      ))}
    </div>
  );
}

/** في الشريط بدون «(الافتراضي)» عشان يكفي سطر واحد؛ تبقى في القائمة والتلميح */
export const barModel = (title: string) => title.replace(/ \((?:الافتراضي|default)\)$/i, "");

/** نماذج أكثر من كذا لمحرّك واحد تنطوي، والبحث يلقاها كلها */
const MODELS_SHOWN = 6;

/** المحرّك ونموذجه في زر واحد: كل محرّك بشعاره وجنبه نماذجه، والضغط على نموذج يختار الاثنين */
export function EngineModelPicker(props: {
  engine: Engine;
  engines: EnginesInfo | null;
  model: string;
  /** نماذج المحرّك الحالي */
  models: ModelChoice[];
  /** نماذج غيره */
  modelsOf?: ((engine: Engine) => ModelChoice[]) | undefined;
  /** المحرّك الحالي يدعم اختيار النموذج */
  modelSupported: boolean;
  /** ما يتبدّل المحرّك الحين (دور شغّال مثلاً)؛ نماذج الحالي تبقى */
  engineDisabled?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** بدون model: آخر نموذج له */
  onPickEngine: (engine: Engine, model?: string) => void;
  onPickModel: (model: string) => void;
  effortControl?: React.ReactNode;
  /** اشتراك المحرّك يحتاج مفتاحاً ما انحفظ: صف تحت النماذج يفتح مكانه */
  needsKey?: boolean;
}) {
  const sw = useSeework();
  const wrap = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [whole, setWhole] = useState<Engine | null>(null);
  const { open, onOpenChange } = props;
  const close = () => {
    onOpenChange(false);
    setQuery("");
    setWhole(null);
  };
  useDismiss(wrap, open, close);
  const label = ENGINES.find((e) => e.id === props.engine)?.label ?? props.engine;
  const model = props.model || DEFAULT_MODEL;
  const selected = localModelLabel(model, modelLabel(model, props.models));
  const title = props.modelSupported ? tx(`المحرّك: ${label}، النموذج: ${selected}`, `Engine: ${label}, model: ${selected}`) : tx(`المحرّك: ${label}`, `Engine: ${label}`);
  const list = pickerEntries(props.engines, props.engine);
  const readyCount = list.filter((e) => e.ready).length;
  const q = query.trim().toLowerCase();
  const settings = (engine?: Engine) => {
    close();
    openAgents(engine);
  };
  const rows = list.flatMap(({ id, status, ready, selectable }) => {
    const name = ENGINES.find((e) => e.id === id)?.label ?? id;
    const named = !q || name.toLowerCase().includes(q);
    const on = id === props.engine;
    const state = !status ? tx("جارٍ الفحص…", "Checking…") : ready ? tx("يعمل", "Ready") : stateLabel(status.state);
    const supported = on ? props.modelSupported : !!ENGINES.find((e) => e.id === id)?.models;
    const known = supported ? (on ? props.models : props.modelsOf?.(id) ?? []) : [];
    // نموذج محفوظ برا القائمة ينلقى بالبحث مثل غيره
    const all = known.length ? (on && !known.some((m) => m.value === model) ? [{ value: model, label: selected }, ...known] : known) : [{ value: DEFAULT_MODEL, label: modelLabel(DEFAULT_MODEL, []) }];
    const found = named ? all : all.filter((m) => `${m.label} ${m.value}`.toLowerCase().includes(q));
    if (!found.length || (!selectable && !named)) return [];
    // الحالي يبقى ظاهر حتى لو ترتيبه بعد الحد
    const short = q || whole === id || found.length <= MODELS_SHOWN + 1 ? found : found.filter((m, i) => i < MODELS_SHOWN || (on && m.value === model));
    return [{ id, name, status, ready, selectable, on, state, models: short, rest: found.length - short.length }];
  });
  return (
    <div className="composer-anchor composer-engine" ref={wrap}>
      <button type="button" className="composer-selector" disabled={props.engineDisabled && !props.modelSupported} aria-haspopup="menu" aria-expanded={open} aria-label={title} title={title} onClick={() => (open ? close() : onOpenChange(true))}>
        <EngineIcon engine={props.engine} size={sw ? 14 : 16} />
        <bdi className="composer-selector-label em-engine">{label}</bdi>
        {props.modelSupported && <><span className="em-sep" aria-hidden="true" /><bdi className="composer-selector-label em-model">{barModel(selected)}</bdi></>}
        {!sw && <IconChevron size={14} />}
      </button>
      {open && (
        <ComposerPopover className="composer-popover-end em-popover">
          <div className="em-head">
            <span className="em-title">{tx("المحرّك", "Engine")} <small className="muted" title={tx("المحرّكات الجاهزة", "Engines ready")}>{tx(`${readyCount} من ${list.length}`, `${readyCount} of ${list.length}`)}</small></span>
            <input type="search" className="em-search" autoFocus value={query} placeholder={tx("ابحث عن نموذج", "Search models")} aria-label={tx("ابحث عن محرّك أو نموذج", "Search engines and models")} dir={query ? "auto" : undefined} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
              const items = wrap.current?.querySelectorAll<HTMLButtonElement>(".em-list button[data-nav]:not(:disabled)");
              if (e.key === "ArrowDown") {
                e.preventDefault();
                items?.[0]?.focus();
              } else if (e.key === "Enter" && q) {
                e.preventDefault();
                items?.[0]?.click();
              }
            }} />
            <button type="button" className="engine-settings" title={tx("إعدادات المحرّكات", "Engine settings")} aria-label={tx("إعدادات المحرّكات", "Engine settings")} onClick={() => settings()}><Ms n="settings" className="text-icon-md" /></button>
          </div>
          <div className="em-list" role="menu" aria-label={tx("المحرّك والنموذج", "Engine and model")} onKeyDown={navKeys}>
            {rows.map((r) => (
              <div key={r.id} className={`em-row${r.on ? " on" : ""}${r.selectable ? "" : " off"}`}>
                <span className="em-logo" role="img" aria-label={`${r.name} · ${r.state}`} title={`${r.name} · ${r.state}`}>
                  <EngineIcon engine={r.id} size={20} />
                  {r.ready || !r.status ? <i className={`engine-dot ${r.ready ? "on" : "checking"}`} /> : null}
                </span>
                {r.selectable ? (
                  <div className="em-side">
                    <ModelColumn label={r.name} models={r.models} current={r.on && r.models.some((m) => m.value === model) ? model : ""} disabled={!r.on && props.engineDisabled ? tx("انتظر حتى ينتهي الوكيل، ثم بدّل المحرّك.", "Wait for the agent to finish, then switch engines.") : undefined} onPick={(m) => {
                      close();
                      if (r.on) props.onPickModel(m);
                      else props.onPickEngine(r.id, m);
                    }} />
                    {r.rest > 0 && <button type="button" data-nav tabIndex={-1} className="em-more" onClick={() => setWhole(r.id)}>{tx(`${r.rest} نموذج آخر`, `${r.rest} more`)}</button>}
                    {r.on && props.needsKey && (
                      <button type="button" className="composer-key-row" onClick={() => settings("opencode")}>
                        <strong>{tx(`هل لديك اشتراك ${label}؟`, `Have an ${label} subscription?`)}</strong>
                        <span>{tx("أضف مفتاحه مرة واحدة وستظهر نماذجه هنا", "Add its key once and its models appear here")}</span>
                      </button>
                    )}
                  </div>
                ) : (
                  // طافي: التعليمات والأوامر في إعدادات الوكيل، مو في المحادثة
                  <button type="button" data-nav tabIndex={-1} className="em-off" disabled={!r.status} aria-label={`${r.state} · ${tx(`إعداد ${r.name}`, `Set up ${r.name}`)}`} onClick={() => settings(r.id)}>
                    <span><bdi>{r.name}</bdi> <small className="muted">{r.state}</small></span>
                    {r.status && <span className="em-setup">{tx("إعداد", "Set up")}</span>}
                  </button>
                )}
              </div>
            ))}
            {rows.length === 0 && <p className="muted em-none">{tx("لم نعثر على نموذج بهذا الاسم.", "No model matches that name.")}</p>}
          </div>
          {props.effortControl}
        </ComposerPopover>
      )}
    </div>
  );
}
