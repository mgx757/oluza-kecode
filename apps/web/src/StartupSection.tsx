import { useEffect, useState } from "react";
import { composerText as tx } from "./composerLocale";

/** حالة برنامج سطح المكتب (background.cjs) */
export interface BackgroundState {
  keepRunning: boolean;
  openAtLogin: boolean;
  startAtLogin: "available" | "store" | "unavailable";
  /** مفعّل عندنا وويندوز موقفه */
  blocked: boolean;
}
export interface BackgroundBridge {
  state: () => Promise<BackgroundState | null>;
  set: (name: "keepRunning" | "openAtLogin", value: boolean) => Promise<BackgroundState | null>;
  openStartupSettings: () => Promise<boolean>;
  onChange: (listener: (state: BackgroundState) => void) => () => void;
}

/** «التشغيل» في الإعدادات: نفس خيارات قائمة الأيقونة جنب الساعة. في تطبيق ويندوز بس */
export function StartupSection() {
  const bridge = typeof window === "undefined" ? undefined : (window as { seework?: { background?: BackgroundBridge } }).seework?.background;
  const [state, setState] = useState<BackgroundState | null>(null);
  useEffect(() => {
    if (!bridge) return;
    const read = () => void bridge.state().then(setState, () => {});
    read();
    // رجع من إعدادات ويندوز: ممكن فعّله أو وقّفه هناك
    window.addEventListener("focus", read);
    const off = bridge.onChange(setState);
    return () => {
      window.removeEventListener("focus", read);
      off();
    };
  }, [bridge]);
  if (!bridge || !state) return null;
  return <StartupOptions state={state} onSet={(name, value) => void bridge.set(name, value).then((s) => s && setState(s), () => {})} onOpenWindows={() => void bridge.openStartupSettings().catch(() => {})} />;
}

export function StartupOptions({ state: s, onSet, onOpenWindows }: { state: BackgroundState; onSet: (name: "keepRunning" | "openAtLogin", value: boolean) => void; onOpenWindows: () => void }) {
  const windowsButton = <button type="button" className="btn small" style={{ flex: "none", whiteSpace: "nowrap" }} onClick={onOpenWindows}>{tx("افتح إعدادات ويندوز", "Open Windows Settings")}</button>;
  return (
    <section aria-labelledby="set-startup" className="field">
      <h3 id="set-startup">{tx("التشغيل", "Startup")}</h3>
      {s.startAtLogin === "store" ? (
        <div className="row"><span>{tx("يبدأ مع ويندوز: فعّله من إعدادات ويندوز، بدء التشغيل.", "Start with Windows: turn it on in Windows Settings, Startup.")}</span> {windowsButton}</div>
      ) : (
        <label className="check-row">
          <input type="checkbox" checked={s.openAtLogin} disabled={s.startAtLogin !== "available"} onChange={(e) => onSet("openAtLogin", e.target.checked)} />
          {tx("يبدأ مع ويندوز", "Start with Windows")}
        </label>
      )}
      {s.startAtLogin === "available" && <p className="muted small-text">{tx("يعمل بدون نافذة، وتفتحه من الأيقونة بجانب الساعة.", "It starts without a window. Open it from the icon by the clock.")}</p>}
      {s.startAtLogin === "unavailable" && <p className="muted small-text">{tx("متاح في النسخة المثبّتة فقط.", "Available only in the installed app.")}</p>}
      {s.blocked && <div className="row" role="status"><span>{tx("ويندوز أوقفه، فلن يبدأ تلقائياً. فعّله من إعدادات ويندوز.", "Windows has turned it off, so it won't start by itself. Turn it on in Windows Settings.")}</span> {windowsButton}</div>}
      <label className="check-row">
        <input type="checkbox" checked={s.keepRunning} onChange={(e) => onSet("keepRunning", e.target.checked)} />
        {tx("يبقى قيد التشغيل عند إغلاق النافذة", "Keep running when the window closes")}
      </label>
    </section>
  );
}
