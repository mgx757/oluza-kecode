import { useEffect, useId, useRef, useState } from "react";
import type { NotifTab } from "../notificationsModel";
import { badgeText, bellLabel, unreadCount } from "../notificationsModel";
import { NotificationList, type NotificationsProps } from "../Notifications";
import { SeeWorkMark } from "../icons";
import { NAV, hashFor, type PageId, type Route } from "../nav";
import { CommandBar, type CommandBarProps } from "./CommandBar";
import { useDismiss } from "./dismiss";
import { InlineSearch } from "./InlineSearch";
import type { SearchItem } from "../searchModel";
import { VxIcon } from "./shellIcons";
import { TopbarSlot } from "./TopbarTabs";
import type { Theme } from "../theme";
import { themeToggle } from "./Sidebar";
import { PlanMeter } from "./PlanMeter";
import type { PlanLimit } from "@seework/shared";

/** أقسام الشريط العلوي = مجموعة «العمل» */
export const TOP_ITEMS = NAV.find((g) => g.group === "العمل")!.items;

export { useDismiss };

export const routeFor = (id: PageId): Route => ({ page: id, ...(id === "workspace" ? { tab: "sessions" as const } : {}) });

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
  /** زر الحساب قبل زر المظهر */
  account?: React.ReactNode;
  /** حدود خطة الاشتراك؛ يظهر خط الاستهلاك قبل زر المظهر */
  planUsage?: { subscription: string | null; limits: PlanLimit[] } | null;
  /** زر المظهر (فاتح/داكن) جنب البحث والجرس */
  theme?: Theme;
  onTheme?: (t: Theme) => void;
  themeAnimate?: boolean;
  route: Route;
  onNavigate: (r: Route) => void;
  waiting: number;
  /** غير المقروء في الفريق (رسائل وطلبات) */
  teamUnread?: number;
  notifs?: NotificationsProps;
  searchItems: SearchItem[];
  onPickSearch: (item: SearchItem) => void;
  commandBar: CommandBarProps;
  onSlot: (el: HTMLElement | null) => void;
}) {
  return (
    <header className="vx-topbar">
      <a className="vx-brand" href={hashFor({ page: "overview" })} aria-label="SeeWork — نظرة عامة" onClick={(e) => (e.preventDefault(), props.onNavigate({ page: "overview" }))}>
        <span className="vx-brand-mark" aria-hidden="true">
          <SeeWorkMark size={28} />
        </span>
        <span className="vx-brand-name" dir="ltr">
          SeeWork
        </span>
      </a>
      <i className="vx-spacer" aria-hidden="true" />
      <div className="vx-center">
      <nav className="vx-top-nav" aria-label="العمل">
        {TOP_ITEMS.map((i) => {
          const r = routeFor(i.id);
          const cur = props.route.page === i.id;
          const wait = i.id === "workspace" && props.waiting > 0;
          const unread = i.id === "team" ? (props.teamUnread ?? 0) : 0;
          return (
            <a
              key={i.id}
              href={hashFor(r)}
              className={cur ? "active" : undefined}
              data-nav={i.id}
              {...(cur ? { "aria-current": "page" as const } : {})}
              aria-label={wait ? `${i.label}، ${props.waiting} تنتظر قرارك` : unread ? `${i.label}، ${unread} غير مقروءة` : undefined}
              onClick={(e) => (e.preventDefault(), props.onNavigate(r))}
            >
              {i.label}
              {wait && <i className="vx-badge" aria-hidden="true" />}
              {unread > 0 && (
                <span className="vx-count" aria-hidden="true">
                  {badgeText(unread)}
                </span>
              )}
            </a>
          );
        })}
      </nav>
      <TopbarSlot onNode={props.onSlot} />
      </div>
      <i className="vx-spacer" aria-hidden="true" />
      <div className="vx-top-actions">
        <div className="vx-action-group">
          <InlineSearch items={props.searchItems} onPick={props.onPickSearch} />
          <Bell items={props.notifs?.items ?? []} read={props.notifs?.read ?? []} onMarkRead={props.notifs?.onMarkRead ?? (() => {})} onOpen={props.notifs?.onOpen ?? (() => {})} onHistory={props.notifs?.onHistory ?? (() => props.onNavigate({ page: "activity" }))} />
          {props.planUsage && props.planUsage.limits.length > 0 && <PlanMeter plan={props.planUsage} />}
          {props.theme && props.onTheme && (() => {
            const t = themeToggle(props.theme);
            return (
              <button type="button" className="vx-icon-button vx-theme-toggle" data-anim={props.themeAnimate ? "true" : "false"} aria-label={t.label} title={t.label} aria-pressed={props.theme === "dark"} onClick={() => props.onTheme!(t.next)}>
                <VxIcon name="sun" className={`vx-theme-icon${props.theme === "light" ? " on" : ""}`} />
                <VxIcon name="moon" className={`vx-theme-icon${props.theme === "dark" ? " on" : ""}`} />
              </button>
            );
          })()}
        </div>
        {/* الملف الشخصي لحاله، على يسار المجموعة */}
        {props.account && <div className="vx-account-solo">{props.account}</div>}
        <CommandBar {...props.commandBar} />
      </div>
    </header>
  );
}
