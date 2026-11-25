import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { ProjectEntry, ProjectSource } from "@seework/shared";
import { IconBranch, IconFolder, IconFolderPlus, IconSearch } from "./icons";
import { norm } from "./searchModel";

const SOURCE_BADGE: Record<ProjectSource, string> = { github: "GitHub", git: "Git", local: "محلي" };

/** نافذة قائمة المشاريع (بحث، اسم، مصدر، فرع)؛ الضغط خارج root أو Esc يقفلها */
function ProjectPopoverPanel(props: { projects: ProjectEntry[]; dialogLabel: string; empty: string; root: RefObject<HTMLDivElement>; panelRef?: RefObject<HTMLDivElement>; className?: string; style?: CSSProperties; onPick: (p: ProjectEntry) => void; onClose: (byEscape: boolean) => void }) {
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useMemo(() => {
    const n = norm(q);
    return props.projects.filter((p) => p.exists && (!n || norm(p.name).includes(n) || norm(p.git?.branch ?? "").includes(n)));
  }, [props.projects, q]);
  const active = Math.min(index, Math.max(0, list.length - 1));
  const onClose = useRef(props.onClose);
  onClose.current = props.onClose;
  useEffect(() => {
    requestAnimationFrame(() => input.current?.focus());
    const onDown = (e: MouseEvent) => !props.root.current?.contains(e.target as Node) && onClose.current(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose.current(true);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") (e.preventDefault(), setIndex((active + 1) % Math.max(1, list.length)));
    else if (e.key === "ArrowUp") (e.preventDefault(), setIndex((active - 1 + list.length) % Math.max(1, list.length)));
    else if (e.key === "Enter" && list[active] && !e.nativeEvent.isComposing) (e.preventDefault(), props.onPick(list[active]));
  };
  return (
    <div ref={props.panelRef} className={`pr-newpop notif-pop ${props.className ?? ""}`} style={props.style} role="dialog" aria-label={props.dialogLabel}>
      <label className="pr-newpop-search">
        <IconSearch size={14} />
        <input ref={input} type="search" dir="auto" placeholder="ابحث في المشاريع…" aria-label="ابحث في المشاريع" value={q} onChange={(e) => (setQ(e.target.value), setIndex(0))} onKeyDown={key} />
      </label>
      <ul className="pr-newpop-list" role="listbox" aria-label="المشاريع">
        {list.length === 0 && <li className="pr-newpop-empty muted">{props.projects.length ? "ما فيه مشروع يطابق البحث." : props.empty}</li>}
        {list.map((p, i) => (
          <li key={p.key} role="option" aria-selected={i === active}>
            <button type="button" className={`pr-newpop-item${i === active ? " is-active" : ""}`} onMouseMove={() => setIndex(i)} onClick={() => props.onPick(p)}>
              <IconFolder size={15} />
              <span className="pr-newpop-name" dir="auto">
                {p.name}
              </span>
              <span className="badge">{SOURCE_BADGE[p.source]}</span>
              {p.git?.branch && (
                <bdi dir="ltr" className="pr-newpop-branch">
                  <IconBranch size={12} />
                  {p.git.branch}
                </bdi>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** زر أيقونة يفتح قائمة مشاريع */
function ProjectPopover(props: { projects: ProjectEntry[]; label: string; dialogLabel: string; empty: string; icon: ReactNode; className: string; onPick: (p: ProjectEntry) => void }) {
  const [show, setShow] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const pick = (p: ProjectEntry) => {
    setShow(false);
    props.onPick(p);
  };
  return (
    <div className="pr-newwrap" ref={root}>
      <button type="button" className={props.className} aria-label={props.label} title={props.label} aria-haspopup="dialog" aria-expanded={show} onClick={() => setShow((v) => !v)}>
        {props.icon}
      </button>
      {show && <ProjectPopoverPanel projects={props.projects} dialogLabel={props.dialogLabel} empty={props.empty} root={root} onPick={pick} onClose={() => setShow(false)} />}
    </div>
  );
}

/** «نقل إلى مشروع»: نفس القائمة تحت صف الدردشة (برا الشريط لأن قائمته تقص ما يطلع منها) */
export function MoveToProjectPopover(props: { projects: ProjectEntry[]; anchor: HTMLElement; onPick: (p: ProjectEntry) => void; onClose: (byEscape: boolean) => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const r = props.anchor.getBoundingClientRect();
    const left = getComputedStyle(props.anchor).direction === "rtl" ? r.right - el.offsetWidth : r.left;
    setPos({ left: Math.max(8, Math.min(left, window.innerWidth - el.offsetWidth - 8)), top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - el.offsetHeight - 8)) });
  }, [props.anchor]);
  return createPortal(
    <ProjectPopoverPanel projects={props.projects} dialogLabel="نقل الدردشة إلى مشروع" empty="ما فيه مشاريع مضافة بعد." root={panel} panelRef={panel} className="pr-movepop" style={pos ?? { left: 0, top: 0, opacity: 0 }} onPick={props.onPick} onClose={props.onClose} />,
    document.body,
  );
}

/** «إضافة مشروع»: المشاريع اللي مو في شريط الجلسات؛ الاختيار يضيفه للشريط */
export function AddProjectPopover(props: { projects: ProjectEntry[]; onPick: (p: ProjectEntry) => void }) {
  return <ProjectPopover projects={props.projects} label="إضافة مشروع" dialogLabel="إضافة مشروع للقائمة" empty="ما فيه مشاريع ثانية تضيفها." icon={<IconFolderPlus size={15} />} className="icon-btn pr-rail-btn" onPick={props.onPick} />;
}
