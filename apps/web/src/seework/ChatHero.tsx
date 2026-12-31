import { useState } from "react";
import { ENGINES, type Engine } from "@seework/shared";
import { composerText as tx } from "../composerLocale";
import { stateLabel } from "../EngineUi";
import { EngineIcon } from "../icons";
import { openAgents } from "../settingsNav";
import type { EnginesInfo } from "../useServer";

/** مكان الشعار في القوس بالنسبة لوسطه، لأي عدد: ثلاثة = ‎-1 و0 و1، واثنين = ‎-0.5 و0.5 */
export const arcSlot = (i: number, count: number) => i - (count - 1) / 2;

/**
 * المحادثة الفاضية: قوس الوكلاء الجاهزين فوق السؤال. كل وكيل ثابت في مكانه، والمختار يكبر، والضغط يبدّل وكيل المحادثة.
 * وكيل المحادثة نفسه يبقى ظاهر حتى لو مو جاهز، باهت، وضغطه يفتح إعداداته.
 */
export function ChatHero(props: { engine: Engine; engines: EnginesInfo | null; disabled?: boolean; onPick: (engine: Engine) => void }) {
  const [over, setOver] = useState<Engine | null>(null);
  // وكيل مضاف بيد المستخدم وانحذف: يبقى اسمه المعرّف لين يختار غيره
  const known = ENGINES.some((e) => e.id === props.engine) ? ENGINES : [{ id: props.engine, label: props.engine, available: false }, ...ENGINES];
  const list = known.flatMap((e) => {
    const status = props.engines?.statuses.find((s) => s.engine === e.id);
    if (e.id !== props.engine && (!e.available || status?.state !== "ready")) return [];
    return { id: e.id, name: e.label, ready: status?.state === "ready", state: status ? (status.state === "ready" ? tx("جاهز", "Ready") : stateLabel(status.state)) : tx("جارٍ الفحص…", "Checking…"), known: !!status };
  });
  const named = list.find((e) => e.id === (over ?? props.engine));
  return (
    <div className="session-empty chat-hero" style={{ "--n": list.length } as React.CSSProperties}>
      <div className="hero-arc" role="group" aria-label={tx("وكيل المحادثة", "Chat agent")} onPointerLeave={() => setOver(null)}>
        {list.map((e, i) => {
          const on = e.id === props.engine;
          return (
            <button
              key={e.id}
              type="button"
              aria-pressed={on}
              aria-label={`${e.name} · ${e.state}`}
              data-off={(e.known && !e.ready) || undefined}
              disabled={props.disabled && !on}
              className="hero-pick"
              style={{ "--at": arcSlot(i, list.length), "--in": `${Math.abs(arcSlot(i, list.length)) * 45}ms` } as React.CSSProperties}
              onPointerEnter={() => setOver(e.id)}
              onFocus={() => setOver(e.id)}
              onBlur={() => setOver(null)}
              onClick={() => {
                if (e.known && !e.ready) openAgents(e.id);
                else if (!on) props.onPick(e.id);
              }}
            >
              <i><EngineIcon engine={e.id} size={24} /></i>
            </button>
          );
        })}
      </div>
      {named && <p className="hero-name" key={named.id}><b><bdi>{named.name}</bdi></b>{!named.ready && <> {named.state}</>}</p>}
      <strong>{tx("ما الذي تود إنجازه اليوم؟", "What would you like to get done today?")}</strong>
      <span>{tx("اكتب فكرتك، ولنبدأ العمل عليها معًا.", "Write your idea, and let's start working on it together.")}</span>
    </div>
  );
}
