import { useMemo } from "react";
import type { SessionInfo } from "@seework/shared";
import { EngineLogo } from "./engineLogos";
import { IconCheck, IconMerge, IconPencil, IconSidebarCollapse, IconSidebarExpand } from "./icons";
import { RAIL_GROUPS, RAIL_GROUP_LABEL, railGroup, totals, type RailGroup } from "./reviewModel";
import { engineName, isBusy, num } from "./sessionUi";
import { folderName, projectDir } from "./sidebarModel";
import type { ReviewState } from "./useServer";

const GROUP_ICON: Record<RailGroup, React.ReactNode> = {
  pending: <span className="rv-rail-ico pending" aria-hidden="true" />,
  changes: <IconPencil size={13} />,
  approved: <IconCheck size={13} />,
  done: <IconMerge size={13} />,
};

interface Row {
  s: SessionInfo;
  group: RailGroup;
  title: string;
  project: string;
  added: number;
  removed: number;
  loaded: boolean;
}

/** شريط جلسات المراجعة (بداية السطر، ينطوي، وينطوي تلقائياً لأيقونات في الشاشات الضيقة) بأربع مجموعات */
export function ReviewRail(props: { open: boolean; onToggle: () => void; sessions: SessionInfo[]; reviews: Record<string, ReviewState>; titleOf: (s: SessionInfo) => string; current?: string; onPick: (id: string) => void }) {
  const rows = useMemo(() => {
    const out: Row[] = props.sessions.map((s) => {
      const rv = props.reviews[s.id];
      const t = rv ? totals(rv.files) : { added: 0, removed: 0 };
      return { s, group: railGroup(s, rv), title: props.titleOf(s), project: folderName(projectDir(s)), ...t, loaded: !!rv };
    });
    return out.sort((a, b) => b.s.lastActivity - a.s.lastActivity);
  }, [props.sessions, props.reviews, props.titleOf]);
  const groups = RAIL_GROUPS.map((g) => ({ g, items: rows.filter((r) => r.group === g) })).filter((x) => x.items.length);

  return (
    <nav className={`rv-rail ${props.open ? "" : "closed"}`} aria-label="جلسات المراجعة">
      <div className="rv-rail-head">
        {props.open && <h2 className="rv-rail-h">الجلسات</h2>}
        <button type="button" className="icon-btn small" aria-expanded={props.open} aria-label={props.open ? "طي شريط الجلسات" : "فتح شريط الجلسات"} title={props.open ? "طي الشريط" : "فتح الشريط"} onClick={props.onToggle}>
          {props.open ? <IconSidebarCollapse size={15} /> : <IconSidebarExpand size={15} />}
        </button>
      </div>
      {!groups.length && props.open && <p className="muted rv-rail-empty">ما فيه جلسات بنسخة مستقلة بعد.</p>}
      {groups.map(({ g, items }) => (
        <section key={g} className="rv-rail-sec" aria-labelledby={`rv-g-${g}`}>
          <h3 id={`rv-g-${g}`} className="rv-rail-title">
            <span className="rv-rail-label">{RAIL_GROUP_LABEL[g]}</span>
            <span className="tk-count">{num(items.length)}</span>
          </h3>
          <ul className="rv-rail-list" role="list">
            {items.map((r) => (
              <li key={r.s.id}>
                <button type="button" className={`rv-rail-item g-${g}`} data-sid={r.s.id} aria-current={props.current === r.s.id ? "true" : undefined} title={`${r.title} · ${RAIL_GROUP_LABEL[g]}`} aria-label={`${r.title} · ${engineName(r.s.engine)} · ${r.project} · ${RAIL_GROUP_LABEL[g]}`} onClick={() => props.onPick(r.s.id)}>
                  <span className={`rv-rail-status g-${g} ${isBusy(r.s.status) ? "busy" : ""}`} aria-hidden="true">
                    {GROUP_ICON[g]}
                  </span>
                  <span className="rv-rail-text">
                    <span className="rv-rail-name" dir="auto">
                      {r.title}
                    </span>
                    <span className="rv-rail-meta">
                      <span className="rv-rail-engine" title={engineName(r.s.engine)}>
                        <EngineLogo engine={r.s.engine} size={12} />
                      </span>
                      <bdi dir="ltr" className="ch-chip mono">
                        {r.project}
                      </bdi>
                      {r.loaded && (r.added > 0 || r.removed > 0) && (
                        <span className="diff-stats" dir="ltr">
                          <span className="plus">+{num(r.added)}</span> <span className="minus">−{num(r.removed)}</span>
                        </span>
                      )}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}
