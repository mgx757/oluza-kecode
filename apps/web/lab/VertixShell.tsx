import { useEffect, useRef, useState } from "react";
import type { LabShellProps } from "../src/App";
import { inTerminal } from "../src/keys";
import { AboutCard } from "../src/Settings";
import { VertixSidebar } from "./VertixSidebar";
import { VertixTopbar, useDismiss } from "./VertixTopbar";
import { VxIcon } from "./vertix-icons";

const modKey = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl";

/** هيكل Vertix التجريبي (lab/vertix.html): شريط علوي بأقراص، وشريط جانبي 106px. كل الأنماط تحت .vx-shell */
export function VertixShell(props: LabShellProps) {
  const [about, setAbout] = useState<null | "about" | "help">(null);
  /** حركة تبديل أيقونة المظهر تبدأ بعد أول نقرة فقط (لا حركة عند التحميل) */
  const [themeSwapped, setThemeSwapped] = useState(false);
  const aboutRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const { onSearch } = props;

  // Ctrl/⌘ + K: البحث السريع (داخل الطرفية الاختصار للصدفة)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !inTerminal(e.target) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSearch]);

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
        <VertixTopbar
          route={props.route}
          onNavigate={props.onNavigate}
          waiting={props.waiting}
          notifs={props.notifs}
          onSearch={props.onSearch}
          onAbout={() => toggle("about")}
          aboutOpen={about === "about"}
          auth={props.claudeAuth}
          connected={props.connected}
          send={props.send}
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
        <VertixSidebar
          route={props.route}
          onNavigate={props.onNavigate}
          theme={props.theme}
          animate={themeSwapped}
          onTheme={(t) => {
            setThemeSwapped(true);
            props.onTheme(t);
          }}
          onHelp={() => toggle("help")} helpOpen={about === "help"} />
        <div className="vx-content">
          {props.banner}
          <main className="vx-main" id="main" tabIndex={-1} ref={mainRef} aria-label={props.crumbs[1] ?? undefined}>
            {props.children}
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
              {about === "help" ? "المساعدة وحول Kecode" : "حول Kecode"}
            </h3>
            <button type="button" className="vx-icon-button vx-small" aria-label="إغلاق" onClick={() => closeAbout(true)}>
              <VxIcon name="close" />
            </button>
          </div>
          {about === "help" && (
            <p>
              ابحث في الجلسات والصفحات بـ{" "}
              <kbd dir="ltr">{modKey} K</kbd>، وبدّل المظهر من أعلى الشريط الجانبي، وتابع ما ينتظر قرارك من الجرس.
            </p>
          )}
          <AboutCard />
        </div>
      )}
    </div>
  );
}
