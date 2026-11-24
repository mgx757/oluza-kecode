import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { MergeTarget } from "@seework/shared";
import { IconBranch, IconCheck, IconChevron, IconSearch } from "./icons";
import { norm } from "./searchModel";
import { num } from "./sessionUi";

/** شارات التقدّم: ↑ commits الجلسة اللي بتندمج، ↓ commits الهدف اللي مو عند الجلسة */
function Counts({ t }: { t: MergeTarget }) {
  if (t.ahead === undefined && t.behind === undefined) return null;
  return (
    <span className="tp-counts" dir="ltr">
      <span className="tp-count ahead" title={`${num(t.ahead ?? 0)} commit من الجلسة ليست في هذا الفرع`}>
        ↑{num(t.ahead ?? 0)}
      </span>
      <span className={`tp-count behind${t.behind ? " warn" : ""}`} title={`${num(t.behind ?? 0)} commit في هذا الفرع ليست في الجلسة`}>
        ↓{num(t.behind ?? 0)}
      </span>
    </span>
  );
}

/** «الفرع الهدف»: زر بأيقونة الفرع واسمه (LTR) وشارات التقدّم، وقائمة قابلة للبحث */
export function TargetPicker(props: { id: string; targets: MergeTarget[]; value: string | undefined; loading: boolean; onPick: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId().replace(/:/g, "");
  const cur = props.targets.find((t) => t.name === props.value);
  const list = useMemo(() => props.targets.filter((t) => !norm(q) || norm(t.name).includes(norm(q))), [props.targets, q]);
  const active = Math.min(index, Math.max(0, list.length - 1));
  const close = () => {
    setOpen(false);
    setQ("");
    setIndex(0);
  };
  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => input.current?.focus());
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && close();
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  const pick = (t: MergeTarget) => {
    close();
    props.onPick(t.name);
  };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((active + 1) % Math.max(1, list.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((active - 1 + list.length) % Math.max(1, list.length));
    } else if (e.key === "Enter" && list[active] && !e.nativeEvent.isComposing) {
      e.preventDefault();
      pick(list[active]);
    }
  };
  return (
    <div className="tp" ref={root}>
      <button type="button" id={props.id} className="tp-btn" aria-haspopup="listbox" aria-expanded={open} disabled={!props.targets.length} onClick={() => setOpen((v) => !v)}>
        <IconBranch size={14} />
        <bdi dir="ltr" className="tp-name mono">
          {cur?.name ?? (props.loading ? "جاري التحميل…" : "اختر الفرع")}
        </bdi>
        {cur && <Counts t={cur} />}
        <span className="tp-chev" aria-hidden="true">
          <IconChevron size={13} />
        </span>
      </button>
      {open && (
        <div className="tp-pop notif-pop">
          <label className="tp-search">
            <IconSearch size={14} />
            <input ref={input} type="search" dir="auto" placeholder="ابحث في الفروع…" aria-label="ابحث في الفروع" role="combobox" aria-expanded="true" aria-controls={listId} value={q} onChange={(e) => (setQ(e.target.value), setIndex(0))} onKeyDown={key} />
          </label>
          <ul id={listId} className="tp-list" role="listbox" aria-label="الفروع">
            {list.length === 0 && <li className="tp-empty muted">ما فيه فرع يطابق «{q.trim()}».</li>}
            {list.map((t, i) => (
              <li key={t.name} role="option" aria-selected={t.name === props.value}>
                <button type="button" className={`tp-item${i === active ? " is-active" : ""}`} onMouseMove={() => setIndex(i)} onClick={() => pick(t)}>
                  <span className="tp-tick">{t.name === props.value && <IconCheck size={13} />}</span>
                  <bdi dir="ltr" className="tp-name mono">
                    {t.name}
                  </bdi>
                  {t.inProject && <span className="tp-tag">مفتوح في المشروع</span>}
                  {t.elsewhere && <span className="tp-tag warn">مجلد ثاني</span>}
                  <Counts t={t} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
