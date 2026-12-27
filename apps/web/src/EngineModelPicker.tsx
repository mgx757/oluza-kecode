import { Ms } from "./seework/Ms";
import { useSeework } from "./seework/ui";
import { useRef, useState } from "react";
import { DEFAULT_MODEL, ENGINES, modelLabel, type Engine, type ModelChoice } from "@seework/shared";
import { engineAction, pickerEntries, stepIndex } from "./enginePicker";
import { ComposerPopover } from "./ComposerPopover";
import { stateLabel } from "./EngineUi";
import { openAgents } from "./settingsNav";
import { EngineIcon, IconAgent, IconCheck, IconChevron, IconChip, IconWarn } from "./icons";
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

/** قائمة النماذج المضغوطة: علامة على الحالي، ونموذج محفوظ برا القائمة يظهر أولها */
export function ModelColumn(props: { models: ModelChoice[]; current: string; onPick: (m: string) => void }) {
  const known = props.models.some((m) => m.value === props.current);
  const list = (known ? props.models : [{ value: props.current, label: modelLabel(props.current, props.models) }, ...props.models]).map(localModel);
  return (
    <div className="composer-menu-list" role="menu" aria-label={tx("النموذج", "Model")} onKeyDown={navKeys}>
      {list.map((m) => (
        <button key={m.value} type="button" role="menuitemradio" data-nav aria-checked={m.value === props.current} tabIndex={m.value === props.current ? 0 : -1} className="composer-menu-item" onClick={() => props.onPick(m.value)}>
          <span className="composer-menu-text">
            {m.label}
            {m.paid && <small className="model-paid">{tx("مدفوع وخارج اشتراكك، يحتاج رصيد إضافي", "Paid, outside your plan. Needs extra credits")}</small>}
            {m.description && <small className="muted model-desc"><bdi>{m.description}</bdi></small>}
          </span>
          <span className="menu-check">{m.paid && <span className="engine-warn"><IconWarn size={16} /></span>}{m.value === props.current && <IconCheck />}</span>
        </button>
      ))}
    </div>
  );
}

/** نقطة حالة المحرّك بدون كلمة: معناها في التلميح ولقارئ الشاشة */
const StateDot = ({ state, text }: { state: "on" | "checking"; text: string }) => <span className={`engine-dot ${state}`} role="img" aria-label={text} title={text} />;

/** في الشريط بدون «(الافتراضي)» عشان يكفي سطر واحد؛ تبقى في القائمة والتلميح */
export const barModel = (title: string) => title.replace(/ \((?:الافتراضي|default)\)$/i, "");

/** المحرّكات الجاهزة ونماذج المحرّك الحالي في قائمتين مستقلتين */
export function EngineModelPicker(props: {
  engine: Engine;
  engines: EnginesInfo | null;
  model: string;
  models: ModelChoice[];
  /** المحرّك الحالي يدعم اختيار النموذج */
  modelSupported: boolean;
  engineDisabled?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPickEngine: (engine: Engine) => void;
  onPickModel: (model: string) => void;
  effortControl?: React.ReactNode;
  /** اشتراك المحرّك يحتاج مفتاحاً ما انحفظ: صف تحت النماذج يفتح مكانه */
  needsKey?: boolean;
}) {
  const sw = useSeework();
  const agentRef = useRef<HTMLDivElement>(null);
  const modelRef = useRef<HTMLDivElement>(null);
  const [agentOpen, setAgentOpen] = useState(false);
  const { open, onOpenChange } = props;
  useDismiss(agentRef, agentOpen, () => setAgentOpen(false));
  useDismiss(modelRef, open, () => onOpenChange(false));
  const label = ENGINES.find((e) => e.id === props.engine)?.label ?? props.engine;
  const selectedModel = localModelLabel(props.model, modelLabel(props.model, props.models));
  const modelTitle = props.modelSupported ? tx(`النموذج: ${selectedModel}`, `Model: ${selectedModel}`)
    : tx("اختيار النموذج غير متاح لهذا المحرّك", "Model selection is unavailable for this engine");
  const list = pickerEntries(props.engines, props.engine);
  const readyCount = list.filter((e) => e.ready).length;
  return (
    <>
      <div className="composer-anchor composer-engine" ref={agentRef}>
        <button type="button" className="composer-selector" disabled={props.engineDisabled} aria-haspopup="menu" aria-expanded={agentOpen && !props.engineDisabled} aria-label={tx(`المحرّك: ${label}`, `Engine: ${label}`)} title={tx(`المحرّك: ${label}`, `Engine: ${label}`)} onClick={() => {
          onOpenChange(false);
          setAgentOpen(!agentOpen);
        }}>
          {sw ? <EngineIcon engine={props.engine} size={14} /> : <IconAgent size={16} />}
          <bdi className="composer-selector-label">{label}</bdi>
          {!sw && <IconChevron size={14} />}
        </button>
        {agentOpen && !props.engineDisabled && <ComposerPopover className="composer-popover-end" role="menu" aria-label={tx("المحرّك", "Agent runtime")} onKeyDown={navKeys}>
          <div className="composer-menu-title engine-menu-head">
            <span>{tx("المحرّك", "Agent runtime")}
            <small className="muted engine-count" title={tx("المحرّكات الجاهزة", "Engines ready")}>{tx(`${readyCount} من ${list.length}`, `${readyCount} of ${list.length}`)}</small></span>
            <button type="button" className="engine-settings" data-nav tabIndex={-1} title={tx("إعدادات المحرّكات", "Engine settings")} aria-label={tx("إعدادات المحرّكات", "Engine settings")} onClick={() => {
              setAgentOpen(false);
              openAgents();
            }}><Ms n="settings" className="text-[16px]" /></button>
          </div>
          <div className="composer-menu-list engine-menu-list">
            {list.map(({ id, status, ready, selectable }) => {
              const name = ENGINES.find((e) => e.id === id)?.label ?? id;
              const on = id === props.engine;
              const stateText = !status ? tx("جاري الفحص…", "Checking…") : ready ? tx("شغّال", "Ready") : stateLabel(status.state);
              if (!selectable) {
                // طافي: اسمه وعلامة تنبيه تفتح إدارة المحرّكات (التعليمات والأوامر هناك، مو في المحادثة)
                return (
                  <div key={id} role="menuitem" aria-disabled="true" className="composer-menu-item engine-off" title={`${name} · ${stateText}`}>
                    <span className="composer-menu-label">
                      <EngineIcon engine={id} size={16} />
                      <bdi>{name}</bdi>
                    </span>
                    <span className="engine-on-detail">
                      {status ? (
                        <button type="button" className="engine-fix" data-nav tabIndex={-1} title={`${stateText} · ${tx("إعداد", "Set up")}`} aria-label={`${stateText} · ${tx(`إعداد ${name}`, `Set up ${name}`)}`} onClick={() => {
                          setAgentOpen(false);
                          openAgents();
                        }}>
                          <IconWarn size={16} />
                        </button>
                      ) : <StateDot state="checking" text={stateText} />}
                    </span>
                  </div>
                );
              }
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitemradio"
                  data-nav
                  aria-checked={on}
                  aria-label={ready ? name : `${name} · ${stateText}`}
                  title={`${name} · ${stateText}`}
                  tabIndex={on ? 0 : -1}
                  className="composer-menu-item"
                  onClick={() => {
                    setAgentOpen(false);
                    const a = engineAction(props.engine, id);
                    if (a?.kind === "engine") props.onPickEngine(a.engine);
                  }}
                >
                  <span className="composer-menu-label"><EngineIcon engine={id} size={16} /><bdi>{name}</bdi></span>
                  <span className="engine-on-detail">
                    {on && <IconCheck size={14} />}
                    {ready || !status ? <StateDot state={ready ? "on" : "checking"} text={stateText} /> : <span className="engine-warn" role="img" aria-label={stateText}><IconWarn size={16} /></span>}
                  </span>
                </button>
              );
            })}
          </div>
        </ComposerPopover>}
      </div>
      <div className="composer-anchor composer-model" ref={modelRef}>
        <button type="button" className="composer-selector" disabled={!props.modelSupported} aria-haspopup="menu" aria-expanded={props.modelSupported && open} aria-label={modelTitle} title={modelTitle} onClick={() => {
          setAgentOpen(false);
          onOpenChange(!open);
        }}>
          {!sw && <IconChip size={16} />}
          <bdi className="composer-selector-label">{props.modelSupported ? (sw ? barModel(props.model === DEFAULT_MODEL ? modelTitle : selectedModel) : selectedModel) : tx("النموذج", "Model")}</bdi>
          {!sw && <IconChevron size={14} />}
        </button>
        {props.modelSupported && open && <ComposerPopover className="composer-popover-end">
          <div className="composer-menu-title">{tx("النموذج", "Models")}</div>
          <ModelColumn models={props.models} current={props.model || DEFAULT_MODEL} onPick={props.onPickModel} />
          {props.needsKey && (
            <button type="button" className="composer-key-row" onClick={() => {
              onOpenChange(false);
              openAgents("opencode");
            }}>
              <strong>{tx(`عندك اشتراك ${label}؟`, `Have an ${label} subscription?`)}</strong>
              <span>{tx("أضف مفتاحه مرة وحدة وتطلع نماذجه هنا", "Add its key once and its models appear here")}</span>
            </button>
          )}
          {props.effortControl}
        </ComposerPopover>}
      </div>
    </>
  );
}
