import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ENGINES, SESSION_TITLE_MAX, type SessionInfo } from "@seework/shared";
import { COST_SUBSCRIPTION, usd } from "./cost";
import { IconMore } from "./icons";
import { Modal } from "./Modal";
import { changedCount, duration } from "./parallelModel";
import { num } from "./sessionUi";
import type { FeedItem } from "./useServer";

/** قائمة خيارات الجلسة (مشتركة بين بطاقة الشبكة والشريط المصغّر): زر ⋮، وزر الفأرة الأيمن، وShift+F10 */
export interface MenuAction {
  id: string;
  label: string;
  icon: ReactNode;
  danger?: boolean;
  /** فاصل قبل العنصر */
  divider?: boolean;
  /** معطّل مع السبب (يظهر تلميحاً)؛ يبقى قابلاً للتركيز */
  disabled?: string;
  onSelect: () => void;
}

interface Anchor {
  x: number;
  y: number;
}

export function useItemMenu() {
  const [at, setAt] = useState<Anchor | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const kebab = useRef<HTMLButtonElement>(null);
  const openAtKebab = () => {
    const r = kebab.current?.getBoundingClientRect();
    trigger.current = kebab.current;
    setAt(r ? { x: r.left, y: r.bottom + 4 } : { x: 8, y: 8 });
  };
  const handlers = {
    onContextMenu: (e: React.MouseEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea")) return;
      e.preventDefault();
      trigger.current = document.activeElement as HTMLElement | null;
      setAt({ x: e.clientX, y: e.clientY });
    },
    /** true = فتحت القائمة (المستدعي يتوقف) */
    onKeyDown: (e: React.KeyboardEvent): boolean => {
      if ((e.target as HTMLElement).closest("input, textarea")) return false;
      if (!((e.shiftKey && e.key === "F10") || e.key === "ContextMenu")) return false;
      e.preventDefault();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      trigger.current = e.target as HTMLElement;
      setAt({ x: r.left + 12, y: r.top + Math.min(r.height, 40) });
      return true;
    },
  };
  const close = (restore: boolean) => {
    setAt(null);
    if (restore) queueMicrotask(() => trigger.current?.focus?.());
  };
  return { open: !!at, at, kebab, openAtKebab, close, handlers };
}

export type ItemMenuState = ReturnType<typeof useItemMenu>;

export function KebabButton(props: { menu: ItemMenuState; label?: string }) {
  const { menu } = props;
  return (
    <button
      ref={menu.kebab}
      type="button"
      className="sm-kebab"
      aria-label={props.label ?? "خيارات الجلسة"}
      aria-haspopup="menu"
      aria-expanded={menu.open}
      onClick={(e) => {
        e.stopPropagation();
        if (menu.open) menu.close(true);
        else menu.openAtKebab();
      }}
    >
      <IconMore size={16} />
    </button>
  );
}

export function ItemMenu(props: { menu: ItemMenuState; actions: MenuAction[]; label?: string }) {
  const { menu } = props;
  const { at } = menu;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<Anchor | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!at || !el) return setPos(null);
    setPos({ x: Math.max(8, Math.min(at.x, window.innerWidth - el.offsetWidth - 8)), y: Math.max(8, Math.min(at.y, window.innerHeight - el.offsetHeight - 8)) });
    el.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [at]);
  useEffect(() => {
    if (!at) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) menu.close(false);
    };
    const dismiss = () => menu.close(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!at) return null;
  const onKey = (e: React.KeyboardEvent) => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      e.preventDefault();
      items[(n + items.length) % items.length]?.focus();
    };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
    else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      menu.close(true);
    } else if (e.key === "Tab") menu.close(true);
  };
  return createPortal(
    <div ref={ref} className="sm-pop glass-strong" role="menu" aria-label={props.label ?? "خيارات الجلسة"} style={{ left: pos?.x ?? at.x, top: pos?.y ?? at.y, visibility: pos ? "visible" : "hidden" }} onKeyDown={onKey} onClick={(e) => e.stopPropagation()}>
      {props.actions.map((a) => (
        <div key={a.id} role="none">
          {a.divider && <hr className="sm-sep" />}
          <button
            type="button"
            role="menuitem"
            className={`sm-item ${a.danger ? "danger" : ""}`}
            aria-disabled={a.disabled ? true : undefined}
            title={a.disabled}
            onClick={() => {
              if (a.disabled) return;
              menu.close(false);
              a.onSelect();
            }}
          >
            {a.icon}
            {a.label}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}

/** تحرير العنوان في مكانه: Enter يحفظ، Esc أو فقدان التركيز بدون تغيير يلغي، والعنوان 1–80 حرفاً */
export function InlineRename(props: { value: string; onSave: (title: string) => void; onCancel: () => void; label?: string; max?: number }) {
  const [v, setV] = useState(props.value);
  const [bad, setBad] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const t = v.replace(/[\r\n]+/g, " ").trim();
  const max = props.max ?? SESSION_TITLE_MAX;
  const valid = [...t].length >= 1 && [...t].length <= max;
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit && valid && t !== props.value) props.onSave(t);
    else props.onCancel();
  };
  return (
    <input
      ref={ref}
      className="sm-rename"
      value={v}
      maxLength={max}
      dir="auto"
      aria-label={props.label ?? "اسم الجلسة"}
      aria-invalid={bad || undefined}
      onChange={(e) => {
        setV(e.target.value);
        setBad(false);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          if (valid) finish(true);
          else setBad(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      }}
      onBlur={() => finish(true)}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

const DASH = "—";

/** الاستهلاك من بيانات الجلسة الموجودة؛ «—» لكل ما هو غير متوفر */
export function SessionUsageDialog(props: { session: SessionInfo; title: string; feed: FeedItem[] | undefined; changedFiles?: number; onClose: () => void }) {
  const s = props.session;
  const subscription = ENGINES.find((e) => e.id === s.engine)?.reportsCost === false;
  const u = s.usage;
  const feed = props.feed;
  const turns = feed ? feed.filter((f) => f.kind === "user").length : undefined;
  const tools = feed ? feed.filter((f) => f.kind === "tool" || f.kind === "command").length : undefined;
  const files = props.changedFiles !== undefined || feed ? changedCount(feed, props.changedFiles) : undefined;
  const busy = s.status !== "idle" && s.status !== "error";
  const rows: [string, string][] = [
    ["التكلفة", subscription ? COST_SUBSCRIPTION : u.costUsd === undefined ? DASH : usd(u.costUsd)],
    ["توكنات الإدخال", num(u.inputTokens)],
    ["توكنات الإخراج", num(u.outputTokens)],
    ["قراءة الكاش", num(u.cacheReadTokens)],
    ["كتابة الكاش", num(u.cacheCreationTokens)],
    ["المدة", duration((busy ? Date.now() : s.lastActivity) - s.createdAt)],
    ["الأدوار", turns === undefined ? DASH : num(turns)],
    ["استدعاءات الأدوات", tools === undefined ? DASH : num(tools)],
    ["الملفات المتغيّرة", files === undefined ? DASH : num(files)],
  ];
  return (
    <Modal title={`الاستهلاك: ${props.title}`} onClose={props.onClose} className="usage-dialog">
      <div className="modal-body">
        <table className="usage-table">
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k}>
                <th scope="row">{k}</th>
                <td className="mono" dir="ltr">
                  {v}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          إغلاق
        </button>
      </footer>
    </Modal>
  );
}
