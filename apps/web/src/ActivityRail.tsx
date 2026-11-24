import { ACTIVITY_CATEGORIES, type ActivityCounts } from "@seework/shared";
import { num } from "./sessionUi";

/** أيقونة كل فئة في الشريط */
export const CATEGORY_ICON: Record<string, string> = {
  "approvals-manual": "👤",
  "approvals-auto": "⚙",
  "approvals-rejected": "✗",
  tasks: "☑",
  review: "◉",
  merge: "⑂",
  brain: "✦",
  manual: "✎",
  schedule: "⏱",
  terminal: "›_",
  command: "⌘",
};

/**
 * شريط الفئات (240px): «الكل» ثم الفئات بعدّادات الفترة (الموافقات مقسومة يدوية/تلقائية/رفض)، ثم «المشاريع».
 * الاختيار متعدد: الفئات المختارة مع بعض، والمشاريع المختارة مع بعض، والاثنين يتجمّعون.
 */
export function ActivityRail(props: {
  counts?: ActivityCounts;
  groups: string[];
  projects: string[];
  projectNames: Record<string, { name: string; dir: string }>;
  onGroups: (g: string[]) => void;
  onProjects: (p: string[]) => void;
}) {
  const c = props.counts;
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const approvals = ACTIVITY_CATEGORIES.filter((x) => x.parent === "approvals");
  const others = ACTIVITY_CATEGORIES.filter((x) => !x.parent);
  const approvalsTotal = approvals.reduce((n, x) => n + (c?.categories[x.id] ?? 0), 0);
  const allApprovals = approvals.every((x) => props.groups.includes(x.id));
  const item = (id: string, label: string, n: number | undefined, nested = false) => (
    <li key={id}>
      <button type="button" className={`act-rail-item ${nested ? "nested" : ""}`} aria-pressed={props.groups.includes(id)} onClick={() => props.onGroups(toggle(props.groups, id))}>
        <span className="act-rail-ico" aria-hidden="true">
          {CATEGORY_ICON[id]}
        </span>
        <span className="act-rail-name">{label}</span>
        {n !== undefined && <span className="tk-count">{num(n)}</span>}
      </button>
    </li>
  );
  // المشاريع: اللي لها أحداث في الفترة أولاً، ثم الباقي من السجل
  const projectKeys = [...new Set([...Object.keys(c?.projects ?? {}), ...props.projects])].sort((a, b) => (c?.projects[b] ?? 0) - (c?.projects[a] ?? 0));
  return (
    <nav className="act-rail" aria-label="فئات النشاط">
      <ul className="act-rail-list" role="list">
        <li>
          <button type="button" className="act-rail-item" aria-pressed={!props.groups.length && !props.projects.length} onClick={() => (props.onGroups([]), props.onProjects([]))}>
            <span className="act-rail-ico" aria-hidden="true">
              ≡
            </span>
            <span className="act-rail-name">الكل</span>
            {c && <span className="tk-count">{num(c.total)}</span>}
          </button>
        </li>
      </ul>
      <section className="act-rail-sec" aria-labelledby="act-cat-h">
        <h3 id="act-cat-h" className="act-rail-title">
          الفئات
        </h3>
        <ul className="act-rail-list" role="list">
          <li>
            <button
              type="button"
              className="act-rail-item"
              aria-pressed={allApprovals}
              onClick={() => props.onGroups(allApprovals ? props.groups.filter((g) => !approvals.some((a) => a.id === g)) : [...new Set([...props.groups, ...approvals.map((a) => a.id)])])}
            >
              <span className="act-rail-ico" aria-hidden="true">
                ✓
              </span>
              <span className="act-rail-name">الموافقات</span>
              {c && <span className="tk-count">{num(approvalsTotal)}</span>}
            </button>
          </li>
          {approvals.map((a) => item(a.id, a.label, c ? (c.categories[a.id] ?? 0) : undefined, true))}
          {others.map((o) => item(o.id, o.label, c ? (c.categories[o.id] ?? 0) : undefined))}
        </ul>
      </section>
      {projectKeys.length > 0 && (
        <section className="act-rail-sec" aria-labelledby="act-proj-h">
          <h3 id="act-proj-h" className="act-rail-title">
            المشاريع
          </h3>
          <ul className="act-rail-list" role="list">
            {projectKeys.map((k) => (
              <li key={k}>
                <button type="button" className="act-rail-item" aria-pressed={props.projects.includes(k)} title={props.projectNames[k]?.dir ?? k} onClick={() => props.onProjects(toggle(props.projects, k))}>
                  <span className="act-rail-ico" aria-hidden="true">
                    ▪
                  </span>
                  <bdi dir="ltr" className="act-rail-name">
                    {props.projectNames[k]?.name ?? k.slice(0, 10)}
                  </bdi>
                  {c && <span className="tk-count">{num(c.projects[k] ?? 0)}</span>}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </nav>
  );
}
