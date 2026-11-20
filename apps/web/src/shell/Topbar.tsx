import { useEffect, useId, useRef, useState } from "react";
import type { NotifTab } from "../notificationsModel";
import { bellLabel, unreadCount } from "../notificationsModel";
import { NotificationList, type NotificationsProps } from "../Notifications";
import { KecodeMark } from "../icons";
import { NAV, hashFor, type PageId, type Route } from "../nav";
import { CommandBar, type CommandBarProps } from "./CommandBar";
import { useDismiss } from "./dismiss";
import { VxIcon } from "./shellIcons";
import { TopbarSlot } from "./TopbarTabs";

/** أقسام الشريط العلوي = مجموعة «العمل» */
export const TOP_ITEMS = NAV.find((g) => g.group === "العمل")!.items;

export { useDismiss };

export const routeFor = (id: PageId): Route => ({ page: id, ...(id === "workspace" ? { tab: "parallel" as const } : {}) });

function Bell(props: NotificationsProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<NotifTab>("action");
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const panelId = useId().replace(/:/g, "");
  const unread = unreadCount(props.items, props.read);
  const close = (back: boolean) => {
    setOpen(false);
    if (back) btn.current?.focus();
  };
  useDismiss(open, close, [btn, pop]);
  useEffect(() => {
    if (open) pop.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, [open]);
  return (
    <div className="vx-bell">
      <button ref={btn} type="button" className="vx-icon-button" aria-label={bellLabel(unread)} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <VxIcon name="bell" />
        {unread > 0 && <i className="vx-dot" aria-hidden="true" />}
      </button>
      {open && (
        <div ref={pop} className="notif-pop vx-notif-pop" role="dialog" aria-labelledby={`${panelId}-t`}>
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

export function Topbar(props: {
  route: Route;
  onNavigate: (r: Route) => void;
  waiting: number;
  notifs?: NotificationsProps;
  onSearch: () => void;
  onAbout: () => void;
  aboutOpen: boolean;
  commandBar: CommandBarProps;
  onSlot: (el: HTMLElement | null) => void;
}) {
  return (
    <header className="vx-topbar">
      <a className="vx-brand" href={hashFor({ page: "overview" })} aria-label="Kecode — نظرة عامة" onClick={(e) => (e.preventDefault(), props.onNavigate({ page: "overview" }))}>
        <span className="vx-brand-mark" aria-hidden="true">
          <KecodeMark size={28} />
        </span>
        <span className="vx-brand-name" dir="ltr">
          Kecode
        </span>
      </a>
      <i className="vx-spacer" aria-hidden="true" />
      <div className="vx-center">
      <nav className="vx-top-nav" aria-label="العمل">
        {TOP_ITEMS.map((i) => {
          const r = routeFor(i.id);
          const cur = props.route.page === i.id;
          const wait = i.id === "workspace" && props.waiting > 0;
          return (
            <a
              key={i.id}
              href={hashFor(r)}
              className={cur ? "active" : undefined}
              data-nav={i.id}
              {...(cur ? { "aria-current": "page" as const } : {})}
              aria-label={wait ? `${i.label}، ${props.waiting} تنتظر قرارك` : undefined}
              onClick={(e) => (e.preventDefault(), props.onNavigate(r))}
            >
              {i.label}
              {wait && <i className="vx-badge" aria-hidden="true" />}
            </a>
          );
        })}
      </nav>
      <TopbarSlot onNode={props.onSlot} />
      </div>
      <i className="vx-spacer" aria-hidden="true" />
      <div className="vx-top-actions">
        <div className="vx-action-group">
          <button type="button" className="vx-icon-button" aria-label="بحث سريع" aria-keyshortcuts="Control+K Meta+K" onClick={props.onSearch}>
            <VxIcon name="search" />
          </button>
          <Bell items={props.notifs?.items ?? []} read={props.notifs?.read ?? []} onMarkRead={props.notifs?.onMarkRead ?? (() => {})} onOpen={props.notifs?.onOpen ?? (() => {})} onHistory={props.notifs?.onHistory ?? (() => props.onNavigate({ page: "activity" }))} />
          <button type="button" className="vx-icon-button" data-about-trigger="" aria-label="حول Kecode" aria-haspopup="dialog" aria-expanded={props.aboutOpen} onClick={props.onAbout}>
            <VxIcon name="info" />
          </button>
        </div>
        <CommandBar {...props.commandBar} />
      </div>
    </header>
  );
}
