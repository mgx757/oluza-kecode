import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SessionInfo } from "@seework/shared";
import { EngineLogo } from "./engineLogos";
import { IconChevron, IconExternal, IconPlus } from "./icons";
import { CARD_STATUS_LABEL, CARD_STATUS_TONE, cardStatus, pendingItems, type CardStatus } from "./parallelModel";
import { num } from "./sessionUi";
import { folderName, projectDir } from "./sidebarModel";
import type { FeedItem } from "./useServer";

type GroupId = "wait" | "run" | "done";
const GROUPS: { id: GroupId; label: string }[] = [
  { id: "wait", label: "تنتظرك" },
  { id: "run", label: "تعمل" },
  { id: "done", label: "منتهية" },
];
const groupOf = (s: CardStatus): GroupId => (s === "wait" ? "wait" : s === "run" ? "run" : "done");

interface Item {
  session: SessionInfo;
  status: CardStatus;
  pending: number;
  title: string;
}

function Dot({ status }: { status: CardStatus }) {
  return <span className={`sp-dot tone-${CARD_STATUS_TONE[status]} ${status === "run" ? "run" : ""}`} role="img" aria-label={CARD_STATUS_LABEL[status]} />;
}

/**
 * منتقي الجلسة في رأس «مهام الوكلاء»: زر بسطرين (الحالة والمحرّك والعنوان، ثم المشروع · الفرع)،
 * وقائمة منبثقة فيها بحث ومجموعات (تنتظرك / تعمل / منتهية) و«+ جلسة جديدة» مثبّتة بالأسفل.
 */
export function SessionPicker(props: {
  sessions: SessionInfo[];
  feeds: Record<string, FeedItem[]>;
  lost?: Record<string, true>;
  titleOf: (s: SessionInfo) => string;
  selectedId: string | undefined;
  onPick: (id: string) => void;
  onNew: () => void;
  onOpenSession: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);

  const items: Item[] = useMemo(
    () => props.sessions.map((s) => ({ session: s, status: cardStatus(s, props.feeds[s.id], !!props.lost?.[s.id]), pending: pendingItems(props.feeds[s.id]).length, title: props.titleOf(s) })),
    [props.sessions, props.feeds, props.lost, props.titleOf],
  );
  const sel = items.find((i) => i.session.id === props.selectedId);
  const q = query.trim().toLowerCase();
  const filtered = items.filter((i) => !q || i.title.toLowerCase().includes(q) || folderName(projectDir(i.session)).toLowerCase().includes(q) || (i.session.workspace.branch ?? "").toLowerCase().includes(q));
  const grouped = GROUPS.map((g) => ({ ...g, rows: filtered.filter((i) => groupOf(i.status) === g.id) })).filter((g) => g.rows.length);
  const flat = grouped.flatMap((g) => g.rows);
  const total = flat.length + 1; // + «جلسة جديدة»

  const close = (restore = true) => {
    setOpen(false);
    setQuery("");
    if (restore) trigger.current?.focus();
  };
  const choose = (idx: number) => {
    if (idx >= flat.length) {
      close(false);
      props.onNew();
      return;
    }
    close();
    props.onPick(flat[idx]!.session.id);
  };

  // الموضع: بعرض الزر (على الأقل 320)، ويبقى داخل النافذة
  useLayoutEffect(() => {
    if (!open) return setPos(null);
    const r = trigger.current!.getBoundingClientRect();
    const width = Math.max(320, r.width);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    setPos({ left, top: r.bottom + 6, width });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    setActive(Math.max(0, flat.findIndex((i) => i.session.id === props.selectedId)));
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !trigger.current?.contains(t)) close(false);
    };
    const dismiss = () => close(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setActive(0), [query]);
  // الصف النشط يبقى ظاهراً
  useEffect(() => {
    pop.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (a + 1) % total);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (a - 1 + total) % total);
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(active);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") close(false);
  };

  const waiting = sel?.status === "wait";
  let idx = -1;
  return (
    <div className="sp-wrap">
      <button
        ref={trigger}
        type="button"
        className={`sp-trigger ${waiting ? "waiting" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={sel?.title}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="sp-row1">
          {sel ? (
            <>
              <Dot status={sel.status} />
              <EngineLogo engine={sel.session.engine} size={15} />
              <span className="sp-title">{sel.title}</span>
              {sel.pending > 0 && <span className="badge tone-warning sp-badge">{num(sel.pending)}</span>}
            </>
          ) : (
            <span className="sp-title muted">{props.sessions.length ? "اختر جلسة…" : "لا توجد جلسات لهذا المشروع"}</span>
          )}
          <IconChevron size={14} />
        </span>
        <span className="sp-row2">
          {sel ? (
            <>
              {folderName(projectDir(sel.session))}
              {sel.session.workspace.branch && (
                <>
                  {" · "}
                  <bdi dir="ltr" className="mono">
                    {sel.session.workspace.branch}
                  </bdi>
                </>
              )}
            </>
          ) : (
            " "
          )}
        </span>
      </button>
      {sel && (
        <button type="button" className="sp-link icon-btn small" aria-label="فتح في الجلسات" title="فتح في الجلسات" onClick={() => props.onOpenSession(sel.session.id)}>
          <IconExternal size={13} />
        </button>
      )}
      {open &&
        pos &&
        createPortal(
          <div ref={pop} className="sp-pop glass-strong" style={{ left: pos.left, top: pos.top, width: pos.width }} onKeyDown={onKey}>
            <input className="sp-search" autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ابحث في الجلسات…" aria-label="بحث في الجلسات" role="combobox" aria-expanded="true" aria-controls="sp-list" />
            <div className="sp-list" id="sp-list" role="listbox" aria-label="الجلسات">
              {!flat.length && <p className="sp-empty muted">{items.length ? "ما فيه نتائج." : "لا توجد جلسات لهذا المشروع"}</p>}
              {grouped.map((g) => (
                <div key={g.id} role="group" aria-label={g.label}>
                  <div className="sp-group">{g.label}</div>
                  {g.rows.map((r) => {
                    idx++;
                    const i = idx;
                    return (
                      <div key={r.session.id} role="option" aria-selected={r.session.id === props.selectedId} data-active={i === active} className={`sp-item ${r.session.id === props.selectedId ? "current" : ""} ${i === active ? "active" : ""}`} onMouseEnter={() => setActive(i)} onClick={() => choose(i)}>
                        <Dot status={r.status} />
                        <EngineLogo engine={r.session.engine} size={14} />
                        <span className="sp-item-title" title={r.title}>
                          {r.title}
                        </span>
                        {r.pending > 0 && <span className="badge tone-warning">{num(r.pending)}</span>}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
            <hr className="sp-sep" />
            <div role="option" aria-selected="false" data-active={active === flat.length} className={`sp-item sp-new ${active === flat.length ? "active" : ""}`} onMouseEnter={() => setActive(flat.length)} onClick={() => choose(flat.length)}>
              <IconPlus size={14} />
              جلسة جديدة
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
