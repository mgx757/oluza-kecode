import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Ms } from "./seework/Ms";

/** أي خطأ في المحادثة: علامة «!» بس، والسبب وأزراره تحتها بالضغط */
export function AlertMark({ label, open: startOpen = false, children }: { label: string; open?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  const id = useId();
  const why = useRef<HTMLDivElement>(null);
  // آخر المحادثة: السبب ينفتح تحت حد الشاشة، فننزل له
  useEffect(() => {
    if (open && !startOpen) why.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [open, startOpen]);
  return (
    <div className="alert-mark">
      <button type="button" className="msg-failed" aria-expanded={open} aria-controls={open ? id : undefined} title={label} aria-label={label} onClick={() => setOpen((v) => !v)}>
        <Ms n="error" className="text-icon-xl" />
      </button>
      <span className="sr-only" role="alert">{label}</span>
      {open && <div ref={why} id={id} className="msg-failed-why" role="status">{children}</div>}
    </div>
  );
}
