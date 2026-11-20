import { IconDrive } from "./icons";
import { num } from "./sessionUi";

/** النطاق المفتوح في «عقل المشروع»: القواعد العامة أو مشروع */
export type BrainSel = { kind: "global" } | { kind: "project"; dir: string };

/** شريط النطاق (240px): «القواعد العامة» ثم «المشاريع» بعدد وثائقها، والمشروع النشط مميّز */
export function BrainRail(props: {
  sel: BrainSel;
  onSel: (s: BrainSel) => void;
  globalCount: number | null;
  projects: { key: string; dir: string; name: string }[];
  counts: Record<string, number> | undefined;
  activeKey: string | null;
}) {
  const isGlobal = props.sel.kind === "global";
  return (
    <nav className="br-rail" aria-label="نطاق الوثائق">
      <ul className="br-rail-list" role="list">
        <li>
          <button type="button" className="br-rail-item" aria-current={isGlobal ? "true" : undefined} onClick={() => props.onSel({ kind: "global" })}>
            <span className="br-rail-ico" aria-hidden="true">
              🌐
            </span>
            <span className="br-rail-name">القواعد العامة</span>
            {props.globalCount !== null && <span className="tk-count">{num(props.globalCount)}</span>}
          </button>
        </li>
      </ul>
      <section className="br-rail-sec" aria-labelledby="br-projects-h">
        <h3 id="br-projects-h" className="br-rail-title">
          المشاريع
        </h3>
        {props.projects.length ? (
          <ul className="br-rail-list" role="list">
            {props.projects.map((p) => {
              const on = props.sel.kind === "project" && props.sel.dir === p.dir;
              const n = props.counts?.[p.dir];
              return (
                <li key={p.key}>
                  <button type="button" className={`br-rail-item ${props.activeKey === p.key ? "active-project" : ""}`} aria-current={on ? "true" : undefined} title={p.dir} onClick={() => props.onSel({ kind: "project", dir: p.dir })}>
                    <span className="br-rail-ico" aria-hidden="true">
                      <IconDrive size={14} />
                    </span>
                    <bdi dir="ltr" className="br-rail-name">
                      {p.name}
                    </bdi>
                    {props.activeKey === p.key && (
                      <span className="br-active-dot" role="img" aria-label="المشروع النشط" title="المشروع النشط" />
                    )}
                    {n !== undefined && <span className="tk-count">{num(n)}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="muted br-rail-empty">ابدأ جلسة في مجلد، وبعدها تضيف وثائق لعقله هنا.</p>
        )}
      </section>
    </nav>
  );
}
