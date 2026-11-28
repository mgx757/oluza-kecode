import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { COMMAND_BAR_DEFAULT_MODEL } from "@seework/shared";
import type { Theme } from "../theme";
import type { Route } from "../nav";
import type { NotificationsProps } from "../Notifications";
import type { useServer } from "../useServer";
import type { PlanLimit } from "@seework/shared";
import { inTerminal } from "../keys";
import { AboutCard } from "../Settings";
import { Sidebar } from "./Sidebar";
import { AccountButton } from "./Account";
import { Topbar, useDismiss } from "./Topbar";
import { FOCUS_EVENT, type CommandBarProps } from "./CommandBar";
import { SEARCH_EVENT } from "./InlineSearch";
import type { SearchItem } from "../searchModel";
import { VxIcon } from "./shellIcons";
import { TopbarSlotContext } from "./TopbarTabs";

type Server = ReturnType<typeof useServer>;

export interface ShellProps {
  route: Route;
  onNavigate: (r: Route) => void;
  crumbs: string[];
  connected: boolean;
  /** «إعادة الاتصال» في شريط الانقطاع */
  onReconnect?: () => void;
  notifs?: NotificationsProps;
  /** عدد الجلسات التي تنتظر قرارك */
  waiting: number;
  /** غير المقروء في الفريق (رسائل وطلبات) */
  teamUnread?: number;
  searchItems: SearchItem[];
  onPickSearch: (item: SearchItem) => void;
  banner?: ReactNode;
  children: ReactNode;
  theme: Theme;
  onTheme: (t: Theme) => void;
  claudeAuth: Server["claudeAuth"];
  /** حدود خطة الاشتراك (خط الاستهلاك في الشريط العلوي) */
  planUsage?: { subscription: string | null; limits: PlanLimit[] } | null;
  send: Server["send"];
  /** شريط الأوامر (✦): النتائج والنموذج وجلب وثائق العقل */
  commandBar?: Pick<CommandBarProps, "results" | "model" | "fetchBrain">;
}

const modKey = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl";

/** هيكل Vertix التجريبي (lab/vertix.html): شريط علوي بأقراص، وشريط جانبي 106px. كل الأنماط تحت .vx-shell */
export function AppShell(props: ShellProps) {
  const [about, setAbout] = useState<null | "about" | "help">(null);
  /** حركة تبديل أيقونة المظهر تبدأ بعد أول نقرة فقط (لا حركة عند التحميل) */
  const [themeSwapped, setThemeSwapped] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const aboutRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);

  // Ctrl/⌘ + K: البحث السريع، وCtrl/⌘ + J: شريط الأوامر (داخل الطرفية الاختصاران للصدفة)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || inTerminal(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "k") {
        e.preventDefault();
        window.dispatchEvent(new Event(SEARCH_EVENT));
      } else if (k === "j") {
        e.preventDefault();
        window.dispatchEvent(new Event(FOCUS_EVENT));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // تغيّر الصفحة: التركيز للمحتوى والتمرير لفوق
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    mainRef.current?.focus({ preventScroll: true });
    mainRef.current?.scrollTo?.({ top: 0 });
  }, [props.route.page]);

  // زرّا الفتح (الشريط العلوي والجانبي) يعالجان النقر بنفسيهما
  const triggers = useRef<HTMLElement | null>(null);
  const closeAbout = (back: boolean) => {
    setAbout(null);
    if (back) triggers.current?.focus();
  };
  useDismiss(!!about, closeAbout, [aboutRef], "[data-about-trigger]");
  const toggle = (kind: "about" | "help") => {
    triggers.current = document.activeElement as HTMLElement | null;
    setAbout((v) => (v === kind ? null : kind));
  };
  useEffect(() => {
    if (about) aboutRef.current?.focus();
  }, [about]);

  return (
    <TopbarSlotContext.Provider value={slot}>
    <div className="vx-shell">
      <a
        className="skip-link"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
      >
        تخطَّ إلى المحتوى
      </a>
      <div className="vx-top-wrap">
        <Topbar
          account={<AccountButton auth={props.claudeAuth ?? null} connected={props.connected ?? false} send={props.send ?? (() => false)} onNavigate={props.onNavigate} />}
          planUsage={props.planUsage ?? null}
          theme={props.theme}
          themeAnimate={themeSwapped}
          onTheme={(t) => {
            setThemeSwapped(true);
            props.onTheme(t);
          }}
          route={props.route}
          onNavigate={props.onNavigate}
          waiting={props.waiting}
          teamUnread={props.teamUnread}
          notifs={props.notifs}
          searchItems={props.searchItems}
          onPickSearch={props.onPickSearch}
          onSlot={setSlot}
          commandBar={{
            connected: props.connected,
            page: props.route.page,
            results: props.commandBar?.results ?? {},
            model: props.commandBar?.model ?? COMMAND_BAR_DEFAULT_MODEL,
            send: props.send,
            fetchBrain: props.commandBar?.fetchBrain ?? (() => Promise.reject(new Error("غير متصل بالخادم."))),
            onNavigate: props.onNavigate,
          }}
        />
        {!props.connected && (
          <div className="conn-banner" role="status">
            <span>انقطع الاتصال بالخادم — جارٍ إعادة المحاولة…</span>
            <button type="button" className="conn-retry" onClick={props.onReconnect}>
              إعادة الاتصال
            </button>
          </div>
        )}
      </div>
      <div className="vx-layout">
        <Sidebar
          waiting={props.waiting}
          teamUnread={props.teamUnread}
          route={props.route}
          onNavigate={props.onNavigate}
          theme={props.theme}
          animate={themeSwapped}
          onTheme={(t) => {
            setThemeSwapped(true);
            props.onTheme(t);
          }}
          onHelp={() => toggle("help")}
          helpOpen={about === "help"}
          auth={props.claudeAuth}
          connected={props.connected}
          send={props.send}
        />
        <div className="vx-content">
          {props.banner}
          <main className="vx-main" id="main" tabIndex={-1} ref={mainRef} aria-label={props.crumbs[1] ?? undefined}>
            <div className="vx-main-inner">{props.children}</div>
          </main>
        </div>
      </div>
      {about && (
        <div
          ref={aboutRef}
          className="vx-popover vx-about"
          data-kind={about}
          role="dialog"
          aria-labelledby="vx-about-t"
          tabIndex={-1}
        >
          <div className="vx-popover-head">
            <h3 className="vx-popover-title" id="vx-about-t">
              {about === "help" ? "المساعدة وحول SeeWork" : "حول SeeWork"}
            </h3>
            <button type="button" className="vx-icon-button vx-small" aria-label="إغلاق" onClick={() => closeAbout(true)}>
              <VxIcon name="close" />
            </button>
          </div>
          {about === "help" && (
            <p>
              ابحث في الجلسات والصفحات بـ{" "}
              <kbd dir="ltr">{modKey} K</kbd>، واطلب من SeeWork بـ <kbd dir="ltr">{modKey} J</kbd>، وبدّل المظهر من أعلى الشريط الجانبي، وتابع ما ينتظر قرارك من الجرس.
            </p>
          )}
          <AboutCard />
        </div>
      )}
    </div>
    </TopbarSlotContext.Provider>
  );
}
