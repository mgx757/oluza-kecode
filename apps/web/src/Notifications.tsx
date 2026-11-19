import { useEffect, useId, useRef, useState } from "react";
import { NavIcon } from "./icons";
import { badgeText, bellLabel, tabItems, unreadCount, type Notif, type NotifTab } from "./notificationsModel";
import { agoLabel } from "./projectsModel";

export interface NotificationsProps {
  items: Notif[];
  /** معرّفات المقروء */
  read: string[];
  onMarkRead: (ids: string[]) => void;
  /** الضغط على إشعار: ينتقل للصفحة الهدف (والتعليم كمقروء يتم هنا) */
  onOpen: (n: Notif) => void;
  /** «عرض السجل» → #/activity */
  onHistory: () => void;
}

const TABS: { id: NotifTab; label: string }[] = [
  { id: "action", label: "تحتاج إجراء" },
  { id: "all", label: "الكل" },
];
const EMPTY: Record<NotifTab, { title: string; text: string }> = {
  action: { title: "ما فيه شي ينتظرك", text: "طلبات الموافقة والأذونات وأسئلة الوكيل تظهر هنا وتبقى حتى تحسمها." },
  all: { title: "لا توجد تنبيهات", text: "نتائج المهام والدمج والتشغيل المجدول تظهر هنا." },
};

/** محتوى النافذة (منفصل ليُختبر بدون حالة الفتح) */
export function NotificationList(props: NotificationsProps & { tab: NotifTab; onTab: (t: NotifTab) => void; panelId: string; now?: number }) {
  const rows = tabItems(props.items, props.tab);
  const read = new Set(props.read);
  const actionCount = tabItems(props.items, "action").length;
  const hasUnread = unreadCount(props.items, props.read) > 0;
  return (
    <>
      <div className="notif-head">
        <h2 className="notif-title" id={`${props.panelId}-t`}>
          التنبيهات
        </h2>
        <button type="button" className="notif-link" disabled={!hasUnread} onClick={() => props.onMarkRead(props.items.map((n) => n.id))}>
          تعليم الكل كمقروء
        </button>
      </div>
      <div className="notif-tabs" role="tablist" aria-label="نوع التنبيهات">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" id={`${props.panelId}-tab-${t.id}`} className="notif-tab" aria-selected={props.tab === t.id} aria-controls={`${props.panelId}-list`} tabIndex={props.tab === t.id ? 0 : -1} onClick={() => props.onTab(t.id)}>
            {t.label}
            {t.id === "action" && actionCount > 0 && <span className="notif-count">{actionCount}</span>}
          </button>
        ))}
      </div>
      <div className="notif-list" id={`${props.panelId}-list`} role="tabpanel" aria-labelledby={`${props.panelId}-tab-${props.tab}`}>
        {rows.length === 0 ? (
          <div className="notif-empty" role="status">
            <strong>{EMPTY[props.tab].title}</strong>
            <p>{EMPTY[props.tab].text}</p>
          </div>
        ) : (
          <ul>
            {rows.map((n) => {
              const unread = !read.has(n.id);
              return (
                <li key={n.id}>
                  <button type="button" className="notif-item" data-tone={n.tone} data-unread={unread ? "true" : "false"} data-type={n.type} onClick={() => props.onOpen(n)}>
                    <span className="notif-ico" aria-hidden="true">
                      <NavIcon name={n.icon} size={16} stroke={1.75} />
                    </span>
                    <span className="notif-body">
                      <span className="notif-line" title={n.title}>
                        {n.title}
                      </span>
                      <span className="notif-meta">
                        {n.project && (
                          <bdi dir="ltr" className="notif-chip mono">
                            {n.project}
                          </bdi>
                        )}
                        {n.session && <span className="notif-chip">{n.session}</span>}
                        {n.at > 0 && <time className="notif-time">{agoLabel(n.at, props.now)}</time>}
                      </span>
                    </span>
                    {unread && <span className="notif-dot" role="img" aria-label="غير مقروء" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="notif-foot">
        <a className="notif-link" href="#/activity" onClick={(e) => (e.preventDefault(), props.onHistory())}>
          عرض السجل
        </a>
      </div>
    </>
  );
}

const FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/** زر الجرس + النافذة المنبثقة. Esc أو النقر خارجها يغلق، والتركيز محبوس داخلها ويرجع للزر */
export function NotificationBell(props: NotificationsProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<NotifTab>("action");
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const panelId = useId().replace(/:/g, "");
  const unread = unreadCount(props.items, props.read);

  const close = (focusBack = true) => {
    setOpen(false);
    if (focusBack) btnRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    popRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!popRef.current?.contains(t) && !btnRef.current?.contains(t)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") {
      const els = [...(popRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      if (!els.length) return;
      const first = els[0];
      const last = els[els.length - 1];
      if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
      else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
    } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && (e.target as HTMLElement).getAttribute("role") === "tab") {
      e.preventDefault();
      const next = tab === "action" ? "all" : "action";
      setTab(next);
      requestAnimationFrame(() => popRef.current?.querySelector<HTMLElement>(`#${panelId}-tab-${next}`)?.focus());
    }
  };

  return (
    <div className="notif-wrap">
      <button ref={btnRef} type="button" className="icon-btn notif-btn" aria-label={bellLabel(unread)} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? `${panelId}-pop` : undefined} title="التنبيهات" onClick={() => setOpen((v) => !v)}>
        <NavIcon name="bell" size={18} />
        {unread > 0 && (
          <span className="notif-badge" aria-hidden="true">
            {badgeText(unread)}
          </span>
        )}
      </button>
      {open && (
        <div ref={popRef} id={`${panelId}-pop`} className="notif-pop" role="dialog" aria-labelledby={`${panelId}-t`} onKeyDown={onKeyDown}>
          <NotificationList
            {...props}
            tab={tab}
            onTab={setTab}
            panelId={panelId}
            onOpen={(n) => {
              props.onMarkRead([n.id]);
              close(false);
              props.onOpen(n);
            }}
            onHistory={() => {
              close(false);
              props.onHistory();
            }}
          />
        </div>
      )}
    </div>
  );
}
