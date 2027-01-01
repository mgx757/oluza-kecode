import { useState } from "react";
import { DEFAULT_MODEL, ENGINES, type Engine, type ModelChoice } from "@seework/shared";
import { composerText as tx } from "../composerLocale";
import { stateLabel } from "../EngineUi";
import { EngineIcon } from "../icons";
import { sourceModel, sourceOf, splitSources } from "../modelSources";
import { openAgents } from "../settingsNav";
import type { EnginesInfo } from "../useServer";

/** مكان الشعار في القوس بالنسبة لوسطه، لأي عدد: ثلاثة = ‎-1 و0 و1، واثنين = ‎-0.5 و0.5 */
export const arcSlot = (i: number, count: number) => i - (count - 1) / 2;

/**
 * المحادثة الفاضية: قوس الوكلاء الجاهزين فوق السؤال. كل وكيل ثابت في مكانه، والمختار يكبر، والضغط يبدّل وكيل المحادثة.
 * وكيل المحادثة نفسه يبقى ظاهر حتى لو مو جاهز، باهت، وضغطه يفتح إعداداته.
 */
export function ChatHero(props: { engine: Engine; engines: EnginesInfo | null; /** نموذج المحادثة، ونماذج كل محرّك: منها شعار OpenRouter والنماذج المحلية */ model?: string | undefined; modelsOf?: ((engine: Engine) => ModelChoice[]) | undefined; disabled?: boolean; onPick: (engine: Engine, model?: string) => void; onPickModel?: (model: string) => void }) {
  const [over, setOver] = useState<string | null>(null);
  const source = sourceOf(props.engine, props.model ?? "", props.modelsOf?.(props.engine) ?? []);
  const current: string = source?.id ?? props.engine;
  // وكيل مضاف بيد المستخدم وانحذف: يبقى اسمه المعرّف لين يختار غيره
  const known = ENGINES.some((e) => e.id === props.engine) ? ENGINES : [{ id: props.engine, label: props.engine, available: false }, ...ENGINES];
  const list = known.flatMap((e) => {
    const status = props.engines?.statuses.find((s) => s.engine === e.id);
    if (e.id !== props.engine && (!e.available || status?.state !== "ready")) return [];
    const row = { key: e.id as string, engine: e.id, name: e.label, pick: undefined as string | undefined, ready: status?.state === "ready", state: status ? (status.state === "ready" ? tx("جاهز", "Ready") : stateLabel(status.state)) : tx("جارٍ الفحص…", "Checking…"), known: !!status };
    const split = row.ready ? splitSources(e.id, props.modelsOf?.(e.id) ?? []) : { own: [], sources: [] };
    // كل نماذجه تحت شعارات مصادرها: شعاره بيختار «تلقائي» وهو ما عنده
    // (المختار من مصدر ما عاد في القائمة: يبقى شعار محرّكه)
    const shown = e.id === props.engine && (!source || !split.sources.some((s) => s.source.id === source.id));
    const alone = split.sources.length > 0 && !split.own.length && !shown;
    return [...(alone ? [] : [row]), ...split.sources.map((s) => ({ ...row, key: s.source.id, name: s.source.name(), pick: sourceModel(s.source.id, s.models), state: s.source.note() }))];
  });
  const named = list.find((e) => e.key === (over ?? current)) ?? list.find((e) => e.engine === props.engine);
  return (
    <div className="session-empty chat-hero" style={{ "--n": list.length } as React.CSSProperties}>
      <div className="hero-arc" role="group" aria-label={tx("وكيل المحادثة", "Chat agent")} onPointerLeave={() => setOver(null)}>
        {list.map((e, i) => {
          const on = e.key === current;
          return (
            <button
              key={e.key}
              type="button"
              aria-pressed={on}
              aria-label={`${e.name} · ${e.state}`}
              data-off={(e.known && !e.ready) || undefined}
              disabled={props.disabled && !on}
              className="hero-pick"
              style={{ "--at": arcSlot(i, list.length), "--in": `${Math.abs(arcSlot(i, list.length)) * 45}ms` } as React.CSSProperties}
              onPointerEnter={() => setOver(e.key)}
              onFocus={() => setOver(e.key)}
              onBlur={() => setOver(null)}
              onClick={() => {
                if (e.known && !e.ready) openAgents(e.engine);
                else if (on) return;
                // نفس المحرّك: يتبدّل النموذج بس، بدون تبديل وكيل
                else if (e.engine === props.engine && props.onPickModel) props.onPickModel(e.pick ?? DEFAULT_MODEL);
                else props.onPick(e.engine, e.pick);
              }}
            >
              <i><EngineIcon engine={e.key} size={24} /></i>
            </button>
          );
        })}
      </div>
      {named && <p className="hero-name" key={named.key}><b><bdi>{named.name}</bdi></b>{!named.ready && <> {named.state}</>}</p>}
      <strong>{tx("ما الذي تود إنجازه اليوم؟", "What would you like to get done today?")}</strong>
      <span>{tx("اكتب فكرتك، ولنبدأ العمل عليها معًا.", "Write your idea, and let's start working on it together.")}</span>
    </div>
  );
}
