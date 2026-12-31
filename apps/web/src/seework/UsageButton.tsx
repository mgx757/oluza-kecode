import { useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ENGINES, type EnginePlan } from "@seework/shared";
import { composerText as tx, serverText } from "../composerLocale";
import { EngineIcon } from "../icons";
import { limitLevel, limitPercents, resetTitle, worstLimit, type LimitLevel } from "../usageModel";
import { Ms } from "./Ms";
import { L } from "./strings";

/** الوكلاء اللي بلّغوا عن حدودهم، الأقرب للحد أول */
export function planPeaks(plans: readonly EnginePlan[] | undefined) {
  return (plans ?? [])
    .map((p) => ({ engine: p.engine, limits: p.limits.filter((l) => l.utilization !== null), worst: worstLimit(p.limits)?.utilization ?? null }))
    .filter((p): p is typeof p & { worst: number } => p.worst !== null)
    .sort((a, b) => b.worst - a.worst);
}

/** حلقة تمتلي حسب أعلى استهلاك، وتحمر لما يقرب أي وكيل من حده */
function Ring({ used, level }: { used: number; level: LimitLevel }) {
  return (
    <svg className="usage-ring" data-level={level} width={20} height={20} viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="8" pathLength={100} />
      <circle cx="10" cy="10" r="8" pathLength={100} strokeDasharray={`${Math.max(used, 2)} 100`} transform="rotate(-90 10 10)" />
      <circle cx="10" cy="10" r="2.4" />
    </svg>
  );
}
const label = (engine: string) => ENGINES.find((e) => e.id === engine)?.label ?? engine;
const summary = (peaks: ReturnType<typeof planPeaks>) => peaks.map((p) => `${label(p.engine)} ${limitPercents(p.worst)!.used}%`).join(tx("، ", ", "));

/** زر الاستهلاك في الشريط الجانبي: الحلقة في الأيقونة نفسها، والتفاصيل بطاقة بالتمرير */
export function UsageButton(props: { plans?: EnginePlan[]; current: boolean; className: string; onClick: () => void }) {
  const peaks = planPeaks(props.plans);
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ style: CSSProperties; host: Element } | null>(null);
  const top = peaks[0];
  const show = () => {
    const b = button.current;
    if (!b || !top) return;
    const r = b.getBoundingClientRect();
    const right = r.left + r.width / 2 > window.innerWidth / 2;
    setAt({ host: b.closest(".sw-root") ?? document.body, style: { insetBlockEnd: Math.max(8, window.innerHeight - r.bottom - 60), ...(right ? { right: window.innerWidth - r.left + 8 } : { left: r.right + 8 }) } });
  };
  const hide = () => setAt(null);
  return (
    <>
      <button ref={button} type="button" {...(top ? { "data-rail-card": "" } : { title: L.envUsage })} aria-label={top ? `${L.envUsage}: ${summary(peaks)}` : L.envUsage} aria-current={props.current ? "page" : undefined} className={props.className} onMouseEnter={show} onMouseLeave={hide} onFocus={(e) => e.currentTarget.matches(":focus-visible") && show()} onBlur={hide} onClick={() => { hide(); props.onClick(); }}>
        {top ? <Ring used={limitPercents(top.worst)!.used} level={limitLevel(top.worst)} /> : <Ms n="data_usage" className="text-icon-lg" />}
      </button>
      {at && top && createPortal(
        <div className="usage-card" style={at.style} aria-hidden="true">
          <strong>{L.envUsage}</strong>
          {peaks.map((p) => (
            <section key={p.engine}>
              <header><EngineIcon engine={p.engine} size={16} /><span dir="ltr">{label(p.engine)}</span></header>
              {p.limits.map((l) => (
                <div key={l.label} data-level={limitLevel(l.utilization)} title={resetTitle(l.resetsAt)}>
                  <span>{serverText(l.label)}</span>
                  <b dir="ltr">{limitPercents(l.utilization)!.used}%</b>
                  <i><i style={{ inlineSize: `${limitPercents(l.utilization)!.used}%` }} /></i>
                </div>
              ))}
            </section>
          ))}
        </div>, at.host)}
    </>
  );
}

/** نفس الحلقة جنب «الاستهلاك» في قائمة ARTK1 */
export function UsageMini({ plans }: { plans?: EnginePlan[] }) {
  const top = planPeaks(plans)[0];
  if (!top) return null;
  return <span className="inline-flex items-center gap-1 font-label text-label-sm"><bdi dir="ltr">{limitPercents(top.worst)!.used}%</bdi><Ring used={limitPercents(top.worst)!.used} level={limitLevel(top.worst)} /></span>;
}
