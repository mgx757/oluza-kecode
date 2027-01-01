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
import { MODEL_SOURCES, rememberSourceModel, sourceOf, splitSources } from "./modelSources";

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

/** نماذج محرّك واحد بأسمائها بس: علامة على الحالي، ونموذج محفوظ برا القائمة يظهر أولها. current فاضي = محرّك ثاني، ما فيه مختار */
export function ModelColumn(props: { models: ModelChoice[]; current: string; onPick: (m: string) => void; disabled?: string | undefined; label?: string }) {
  const known = !props.current || props.models.some((m) => m.value === props.current);
  const list = (known ? props.models : [{ value: props.current, label: modelLabel(props.current, props.models) }, ...props.models]).map(localModel);
  // محرّك ثاني ما فيه مختار: أول نموذج هو اللي يوصله Tab
  const stop = list.find((m) => m.value === props.current)?.value ?? list[0]?.value;
  return (
    <div className="em-models" role="group" aria-label={props.label ?? tx("النموذج", "Model")}>
      {list.map((m) => (
        <button key={m.value} type="button" role="menuitemradio" data-nav aria-checked={m.value === props.current} tabIndex={m.value === stop ? 0 : -1} disabled={!!props.disabled} title={props.disabled ?? (m.paid ? tx("مدفوع وخارج اشتراكك، يحتاج إلى رصيد إضافي", "Paid, outside your plan. Needs extra credits") : undefined)} className="composer-menu-item" onClick={() => props.onPick(m.value)}>
          <span className="composer-menu-text">
            {m.label}
                      </span>
          {(m.local || m.free || m.light || m.vision) && <small className="muted em-tag" title={m.light ? tx("للمهام الخفيفة: لا يستخدم الأدوات أو سياقه قصير", "Light tasks only: no tool use, or a short context") : undefined}>{[m.local && tx("محلي", "Local"), m.free && tx("مجاني", "Free"), m.light && tx("خفيف", "Light"), m.vision && tx("يرى الصور", "Sees images")].filter(Boolean).join(" · ")}</small>}
          <span className="menu-check">{m.paid && <span className="engine-warn"><IconWarn size={16} /><span className="sr-only">{tx("مدفوع وخارج اشتراكك", "Paid, outside your plan")}</span></span>}{m.value === props.current && <IconCheck />}</span>
        </button>
      ))}
    </div>
  );
}

/** في الشريط بدون «(الافتراضي)» عشان يكفي سطر واحد؛ تبقى في القائمة والتلميح */
export const barModel = (title: string) => title.replace(/ \((?:الافتراضي|default)\)$/i, "");

/** المحرّك ونموذجه في زر واحد: عمود شعارات ثابت، وجنبه نماذج الشعار المضغوط بس. الضغط على نموذج يختار الاثنين */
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
  /** الشعار المضغوط؛ null = محرّك المحادثة، أو مصدر نموذجها */
  const [seen, setSeen] = useState<string | null>(null);
  const { open, onOpenChange } = props;
  const close = () => {
    onOpenChange(false);
    setQuery("");
    setSeen(null);
  };
  useDismiss(wrap, open, close);
  const model = props.model || DEFAULT_MODEL;
  const source = sourceOf(props.engine, model, props.models);
  const engineLabel = ENGINES.find((e) => e.id === props.engine)?.label ?? props.engine;
  const label = source?.name() ?? engineLabel;
  const full = localModelLabel(model, modelLabel(model, props.models));
  // «OpenRouter / Kimi» تحت شعار OpenRouter يكفيه «Kimi»
  const selected = source && full.startsWith(`${label} / `) ? full.slice(label.length + 3) : full;
  const title = props.modelSupported ? tx(`المحرّك: ${label}، النموذج: ${selected}`, `Engine: ${label}, model: ${selected}`) : tx(`المحرّك: ${label}`, `Engine: ${label}`);
  const list = pickerEntries(props.engines, props.engine);
  const readyCount = list.filter((e) => e.ready).length;
  const q = query.trim().toLowerCase();
  const settings = (engine?: Engine) => {
    close();
    openAgents(engine);
  };
  // المتصلين بس، ومعهم محرّك المحادثة لو تعطّل. الباقي يتركّب ويتسجّل من الإعدادات (زر الترس)
  const rows = list.filter((e) => e.selectable).flatMap(({ id, status, ready }) => {
    const engineName = ENGINES.find((e) => e.id === id)?.label ?? id;
    const on = id === props.engine;
    const state = !status ? tx("جارٍ الفحص…", "Checking…") : ready ? tx("يعمل", "Ready") : stateLabel(status.state);
    const supported = on ? props.modelSupported : !!ENGINES.find((e) => e.id === id)?.models;
    const known = supported ? (on ? props.models : props.modelsOf?.(id) ?? []) : [];
    // نموذج محفوظ برا القائمة يظهر وينلقى بالبحث مثل غيره
    const models = known.length ? (on && !known.some((m) => m.value === model) ? [{ value: model, label: full }, ...known] : known) : [{ value: DEFAULT_MODEL, label: modelLabel(DEFAULT_MODEL, []) }];
    // OpenRouter والنماذج المحلية لها شعارها، ويشغّلها محرّك HUOM
    const { own, sources } = splitSources(id, models);
    const row = (key: string, name: string, note: string | null, list: ModelChoice[]) =>
      // اسم النموذج بس: «OpenCode / Big Pickle» تحت OpenCode يكفيه «Big Pickle»
      ({ key, id, name, note, status, ready, state, sameEngine: on, on: on && key === (source?.id ?? props.engine), models: list.map((m) => (m.label.startsWith(`${name} / `) ? { ...m, label: m.label.slice(name.length + 3) } : m)) });
    return [
      // كل نماذجه تحت شعارات مصادرها، وما عنده «تلقائي»: صفه بيكون اختياراً ما يشتغل
      ...(own.length || !sources.length ? [row(id, engineName, null, own.length ? own : [{ value: DEFAULT_MODEL, label: modelLabel(DEFAULT_MODEL, []) }])] : []),
      ...sources.map((s) => row(s.source.id, s.source.name(), s.source.note(), s.models)),
    ];
  });
  const shown = rows.find((r) => r.key === (seen ?? source?.id ?? props.engine)) ?? rows[0];
  // البحث في كل المحرّكات: نماذج كل محرّك تحت اسمه، والشعارات مكانها
  const found = q ? rows.map((r) => ({ ...r, models: r.name.toLowerCase().includes(q) ? r.models : r.models.filter((m) => `${m.label} ${m.value}`.toLowerCase().includes(q)) })).filter((r) => r.models.length) : [];
  const models = (r: (typeof rows)[number]) => (
    <ModelColumn label={r.name} models={r.models} current={r.on && r.models.some((m) => m.value === model) ? model : ""} disabled={!r.sameEngine && props.engineDisabled ? tx("انتظر حتى ينتهي الوكيل، ثم بدّل المحرّك.", "Wait for the agent to finish, then switch engines.") : undefined} onPick={(m) => {
      close();
      const from = MODEL_SOURCES.find((s) => s.id === r.key);
      if (from) rememberSourceModel(from.id, m);
      if (r.sameEngine) props.onPickModel(m);
      else props.onPickEngine(r.id, m);
    }} />
  );
  return (
    <div className="composer-anchor composer-engine" ref={wrap}>
      <button type="button" className="composer-selector" disabled={props.engineDisabled && !props.modelSupported} aria-haspopup="menu" aria-expanded={open} aria-label={title} title={title} onClick={() => (open ? close() : onOpenChange(true))}>
        <EngineIcon engine={source?.id ?? props.engine} size={sw ? 14 : 16} />
        <bdi className="composer-selector-label em-engine">{label}</bdi>
        {props.modelSupported && <><span className="em-sep" aria-hidden="true" /><bdi className="composer-selector-label em-model">{barModel(selected)}</bdi></>}
        {!sw && <IconChevron size={14} />}
      </button>
      {open && (
        <ComposerPopover className="composer-popover-end em-popover">
          <div className="em-head">
            <span className="em-title">{tx("المحرّك", "Engine")} <small className="muted" title={tx("المحرّكات الجاهزة", "Engines ready")}>{tx(`${readyCount} من ${list.length}`, `${readyCount} of ${list.length}`)}</small></span>
            <input type="search" className="em-search" autoFocus value={query} placeholder={tx("ابحث عن نموذج", "Search models")} aria-label={tx("ابحث عن محرّك أو نموذج", "Search engines and models")} dir={query ? "auto" : undefined} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
              const items = wrap.current?.querySelectorAll<HTMLButtonElement>(".em-side button[data-nav]:not(:disabled)");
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
          <div className="em-body">
            {/* مو role="tab": قواعد التبويبات في ملفات التصاميم تغيّر شكلها */}
            <div className="em-engines" role="group" aria-label={tx("المحرّكات", "Engines")} onKeyDown={navKeys}>
              {rows.map((r) => {
                const active = !q && r === shown;
                return (
                  <button key={r.key} type="button" data-nav aria-pressed={active} aria-controls="em-models" tabIndex={r === shown ? 0 : -1} className={`em-logo${r.ready || !r.status ? "" : " off"}`} aria-label={`${r.name} · ${r.note ?? r.state}`} title={`${r.name} · ${r.note ?? r.state}`} onClick={() => {
                    setSeen(r.key);
                    setQuery("");
                  }}>
                    <EngineIcon engine={r.key} size={20} />
                    {r.ready || !r.status ? <i className={`engine-dot ${r.ready ? "on" : "checking"}`} /> : null}
                  </button>
                );
              })}
            </div>
            <div className="em-side" id="em-models" role="menu" aria-label={tx("النماذج", "Models")} onKeyDown={navKeys}>
              {q ? found.map((r) => (
                <div key={r.key}>
                  <p className="em-name muted"><bdi>{r.name}</bdi></p>
                  {models(r)}
                </div>
              )) : shown && (
                <>
                  <p className="em-name muted"><bdi>{shown.name}</bdi>{shown.note && <small> · {shown.note}</small>}</p>
                  {models(shown)}
                  {shown.key === props.engine && props.needsKey && (
                    <button type="button" className="composer-key-row" onClick={() => settings("opencode")}>
                      <strong>{tx(`هل لديك اشتراك ${shown.name}؟`, `Have an ${shown.name} subscription?`)}</strong>
                      <span>{tx("أضف مفتاحه مرة واحدة وستظهر نماذجه هنا", "Add its key once and its models appear here")}</span>
                    </button>
                  )}
                  {/* محرّك المحادثة تعطّل: سببه وطريق حلّه */}
                  {shown.status && !shown.ready && (
                    <div className="em-off">
                      <span className="muted">{shown.state}</span>
                      <button type="button" data-nav className="btn small" aria-label={tx(`إعداد ${shown.name}`, `Set up ${shown.name}`)} onClick={() => settings(shown.id)}>{tx("إعداد", "Set up")}</button>
                    </div>
                  )}
                </>
              )}
              {q && found.length === 0 && <p className="muted em-none">{tx("لم نعثر على نموذج بهذا الاسم.", "No model matches that name.")}</p>}
            </div>
          </div>
          {props.effortControl}
        </ComposerPopover>
      )}
    </div>
  );
}
