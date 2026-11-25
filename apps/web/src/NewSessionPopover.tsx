import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ProjectEntry, ProjectSource } from "@seework/shared";
import { IconBranch, IconFolder, IconFolderPlus, IconPlus, IconSearch } from "./icons";
import { norm } from "./searchModel";

const SOURCE_BADGE: Record<ProjectSource, string> = { github: "GitHub", git: "Git", local: "محلي" };

/** زر أيقونة يفتح قائمة مشاريع (بحث، اسم، مصدر، فرع) */
function ProjectPopover(props: { projects: ProjectEntry[]; label: string; dialogLabel: string; empty: string; icon: ReactNode; className: string; onPick: (p: ProjectEntry) => void; onOther?: () => void }) {
  const [show, setShow] = useState(false);
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useMemo(() => {
    const n = norm(q);
    return props.projects.filter((p) => p.exists && (!n || norm(p.name).includes(n) || norm(p.git?.branch ?? "").includes(n)));
  }, [props.projects, q]);
  const active = Math.min(index, Math.max(0, list.length - 1));
  const close = () => {
    setShow(false);
    setQ("");
    setIndex(0);
  };
  useEffect(() => {
    if (!show) return;
    requestAnimationFrame(() => input.current?.focus());
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && close();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [show]);
  const pick = (p: ProjectEntry) => {
    close();
    props.onPick(p);
  };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") (e.preventDefault(), setIndex((active + 1) % Math.max(1, list.length)));
    else if (e.key === "ArrowUp") (e.preventDefault(), setIndex((active - 1 + list.length) % Math.max(1, list.length)));
    else if (e.key === "Enter" && list[active] && !e.nativeEvent.isComposing) (e.preventDefault(), pick(list[active]));
  };
  return (
    <div className="pr-newwrap" ref={root}>
      <button type="button" className={props.className} aria-label={props.label} title={props.label} aria-haspopup="dialog" aria-expanded={show} onClick={() => setShow((v) => !v)}>
        {props.icon}
      </button>
      {show && (
        <div className="pr-newpop notif-pop" role="dialog" aria-label={props.dialogLabel}>
          <label className="pr-newpop-search">
            <IconSearch size={14} />
            <input ref={input} type="search" dir="auto" placeholder="ابحث في المشاريع…" aria-label="ابحث في المشاريع" value={q} onChange={(e) => (setQ(e.target.value), setIndex(0))} onKeyDown={key} />
          </label>
          <ul className="pr-newpop-list" role="listbox" aria-label="المشاريع">
            {list.length === 0 && <li className="pr-newpop-empty muted">{props.projects.length ? "ما فيه مشروع يطابق البحث." : props.empty}</li>}
            {list.map((p, i) => (
              <li key={p.key} role="option" aria-selected={i === active}>
                <button type="button" className={`pr-newpop-item${i === active ? " is-active" : ""}`} onMouseMove={() => setIndex(i)} onClick={() => pick(p)}>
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
          {props.onOther && (
            <button type="button" className="pr-newpop-other" onClick={() => (close(), props.onOther!())}>
              <IconFolderPlus size={15} />
              فتح مجلد آخر…
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** «جلسة جديدة»: الاختيار يفتح نافذة البدء (المحرّك والوضع) في المشروع */
export function NewSessionPopover(props: { projects: ProjectEntry[]; open: boolean; onPick: (dir: string) => void; onOther: () => void }) {
  return <ProjectPopover projects={props.projects} label="جلسة جديدة" dialogLabel="جلسة جديدة في مشروع" empty="ما فيه مشاريع مضافة بعد." icon={<IconPlus size={15} />} className={props.open ? "icon-btn pr-rail-btn" : "icon-btn small pr-rail-new-ico"} onPick={(p) => props.onPick(p.dir)} onOther={props.onOther} />;
}

/** «إضافة مشروع»: المشاريع اللي مو في شريط الجلسات؛ الاختيار يضيفه للشريط */
export function AddProjectPopover(props: { projects: ProjectEntry[]; onPick: (p: ProjectEntry) => void }) {
  return <ProjectPopover projects={props.projects} label="إضافة مشروع" dialogLabel="إضافة مشروع للقائمة" empty="ما فيه مشاريع ثانية تضيفها." icon={<IconFolderPlus size={15} />} className="icon-btn pr-rail-btn" onPick={props.onPick} />;
}
