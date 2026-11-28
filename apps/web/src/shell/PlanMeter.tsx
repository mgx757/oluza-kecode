import { useRef, useState } from "react";
import type { PlanLimit } from "@seework/shared";
import { useDismiss } from "./dismiss";

/** نسبة الاستخدام → لون الخط */
const level = (u: number) => (u >= 90 ? "danger" : u >= 75 ? "warning" : "ok");

/** «بعد 2س 10د» حتى تصفير النافذة */
function resetIn(at: string | null): string | null {
  if (!at) return null;
  const ms = Date.parse(at) - Date.now();
  if (!Number.isFinite(ms)) return null;
  if (ms <= 0) return "يتصفّر الحين";
  const m = Math.round(ms / 60_000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  return `يتصفّر بعد ${d ? `${d}ي ` : ""}${h ? `${h}س ` : ""}${!d ? `${mm}د` : ""}`.trim();
}

const SUB_LABEL: Record<string, string> = { pro: "Pro", max: "Max", team: "Team", enterprise: "Enterprise" };

/** خط استهلاك خطة الاشتراك في الشريط العلوي: النافذة الأقرب للحد، وبالضغط كل النوافذ */
export function PlanMeter({ plan }: { plan: { subscription: string | null; limits: PlanLimit[] } }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  useDismiss(open, (back) => {
    setOpen(false);
    if (back) btn.current?.focus();
  }, [btn, pop]);
  const known = plan.limits.filter((l) => typeof l.utilization === "number");
  const main = known.find((l) => l.label === "كل 5 ساعات") ?? known.reduce<PlanLimit | undefined>((a, b) => (!a || (b.utilization ?? 0) > (a.utilization ?? 0) ? b : a), undefined);
  if (!main) return null;
  const u = Math.max(0, Math.min(100, Math.round(main.utilization ?? 0)));
  const sub = plan.subscription ? SUB_LABEL[plan.subscription] ?? plan.subscription : null;
  const label = `استهلاك الاشتراك${sub ? ` (${sub})` : ""}: ${u}% ${main.label}`;
  return (
    <div className="vx-plan">
      <button ref={btn} type="button" className={`vx-plan-btn lv-${level(u)}`} aria-label={label} title={label} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="vx-plan-track" aria-hidden="true">
          <i style={{ inlineSize: `${u}%` }} />
        </span>
        <span className="vx-plan-num">{u}%</span>
      </button>
      {open && (
        <div ref={pop} className="vx-plan-pop" role="dialog" aria-label="استهلاك الاشتراك">
          <header>
            استهلاك الاشتراك
            {sub && <span className="vx-plan-sub">{sub}</span>}
          </header>
          <ul>
            {plan.limits.map((l) => {
              const v = Math.max(0, Math.min(100, Math.round(l.utilization ?? 0)));
              const r = resetIn(l.resetsAt);
              return (
                <li key={l.label} className={`lv-${level(v)}`}>
                  <div className="vx-plan-row">
                    <span>{l.label}</span>
                    <b>{l.utilization === null ? "—" : `${v}%`}</b>
                  </div>
                  <span className="vx-plan-track wide" aria-hidden="true">
                    <i style={{ inlineSize: `${v}%` }} />
                  </span>
                  {r && <small>{r}</small>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
