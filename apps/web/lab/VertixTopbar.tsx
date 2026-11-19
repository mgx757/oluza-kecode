import { useEffect, useId, useRef, useState, type RefObject } from "react";
import type { NotifTab } from "../src/notificationsModel";
import { bellLabel, unreadCount } from "../src/notificationsModel";
import { NotificationList, type NotificationsProps } from "../src/Notifications";
import { KecodeMark } from "../src/icons";
import { Modal } from "../src/Modal";
import { NAV, hashFor, type PageId, type Route } from "../src/nav";
import type { LabShellProps } from "../src/App";
import { VxIcon } from "./vertix-icons";

/** أقسام الشريط العلوي = مجموعة «العمل» */
export const TOP_ITEMS = NAV.find((g) => g.group === "العمل")!.items;

export const routeFor = (id: PageId): Route => ({ page: id, ...(id === "workspace" ? { tab: "parallel" as const } : {}) });

/** يغلق نافذة منبثقة عند النقر خارجها أو Escape (ويرجع التركيز للزر) */
export function useDismiss(open: boolean, close: (focusBack: boolean) => void, refs: RefObject<HTMLElement>[], ignore?: string) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element;
      if (ignore && t.closest?.(ignore)) return;
      if (!refs.some((r) => r.current?.contains(t))) close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(true);
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** اسم الحساب ووصفه من حالة Claude (لا يوجد اسم أو بريد في الحالة؛ نعرض طريقة الدخول) */
export function accountOf(auth: LabShellProps["claudeAuth"]): { name: string; sub: string; signedIn: boolean } {
  const info = auth?.info;
  if (!info || (info.mode === "apiKey" && !info.keySaved)) return { name: "غير مسجّل", sub: "Claude", signedIn: false };
  if (info.mode === "apiKey") return { name: "Claude", sub: `مفتاح API ••••${info.keyHint ?? ""}`, signedIn: true };
  return { name: "Claude", sub: "تسجيل دخول Claude Code", signedIn: true };
}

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

function UserMenu(props: { auth: LabShellProps["claudeAuth"]; connected: boolean; send: LabShellProps["send"]; onNavigate: (r: Route) => void }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const acc = accountOf(props.auth);
  const apiKey = props.auth?.info.mode === "apiKey";
  // تسجيل الخروج الموجود في التطبيق = حذف مفتاح API المحفوظ؛ دخول Claude Code يُدار من الطرفية (claude /logout)
  const canLogout = props.connected && apiKey && !!props.auth?.info.keySaved;
  const close = (back: boolean) => {
    setOpen(false);
    if (back) btn.current?.focus();
  };
  useDismiss(open, close, [btn, menu]);
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [open]);
  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const els = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    els[(i + (e.key === "ArrowDown" ? 1 : -1) + els.length) % els.length]?.focus();
  };
  const go = (r: Route) => {
    close(false);
    props.onNavigate(r);
  };
  return (
    <div className="vx-user">
      <button ref={btn} type="button" className="vx-user-pill" aria-haspopup="menu" aria-expanded={open} aria-label={`الحساب: ${acc.name}، ${acc.sub}`} onClick={() => setOpen((v) => !v)}>
        <span className="vx-avatar" aria-hidden="true">
          {acc.signedIn ? acc.name.charAt(0) : <VxIcon name="user" />}
        </span>
        <span className="vx-user-text">
          <strong>{acc.name}</strong>
          <small dir="auto">{acc.sub}</small>
        </span>
        <VxIcon name="chevron" className="vx-chevron" />
      </button>
      {open && (
        <div ref={menu} className="vx-popover vx-user-menu" role="menu" aria-label="الحساب" onKeyDown={onMenuKey}>
          <button type="button" role="menuitem" onClick={() => go({ page: "settings" })}>
            <VxIcon name="user" />
            الحساب
          </button>
          <button type="button" role="menuitem" onClick={() => go({ page: "settings" })}>
            <VxIcon name="settings" />
            الإعدادات
          </button>
          <div className="vx-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="vx-danger"
            disabled={!canLogout}
            title={apiKey ? undefined : "دخول Claude Code يُدار من الطرفية: claude /logout"}
            onClick={() => {
              close(false);
              setConfirm(true);
            }}
          >
            <VxIcon name="logout" />
            تسجيل الخروج من Claude
          </button>
        </div>
      )}
      {confirm && (
        <Modal title="تسجيل الخروج من Claude" onClose={() => setConfirm(false)}>
          <div className="modal-body">
            <p>سيُحذف مفتاح API المحفوظ من مخزن كلمات المرور، ولن تبدأ جلسات Claude جديدة حتى تضيف مفتاحاً.</p>
          </div>
          <div className="modal-foot">
            <button type="button" className="btn small" onClick={() => setConfirm(false)}>
              إلغاء
            </button>
            <button
              type="button"
              className="btn small danger"
              onClick={() => {
                props.send({ type: "delete-claude-key" });
                setConfirm(false);
              }}
            >
              تسجيل الخروج
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function VertixTopbar(props: {
  route: Route;
  onNavigate: (r: Route) => void;
  waiting: number;
  notifs?: NotificationsProps;
  onSearch: () => void;
  onAbout: () => void;
  aboutOpen: boolean;
  auth: LabShellProps["claudeAuth"];
  connected: boolean;
  send: LabShellProps["send"];
}) {
  return (
    <header className="vx-topbar">
      <a className="vx-brand" href={hashFor({ page: "overview" })} aria-label="Kecode — نظرة عامة" onClick={(e) => (e.preventDefault(), props.onNavigate({ page: "overview" }))}>
        <span className="vx-brand-mark" aria-hidden="true">
          <KecodeMark size={25} />
        </span>
        <span className="vx-brand-name" dir="ltr">
          Kecode
        </span>
      </a>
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
        <UserMenu auth={props.auth} connected={props.connected} send={props.send} onNavigate={props.onNavigate} />
      </div>
    </header>
  );
}
