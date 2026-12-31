import { useRef, useState, type ReactNode } from "react";
import { BROWSER_DEVICES, DEFAULT_SEARCH, SEARCH_ENGINES, type BrowserDevice, type BrowserState, type SearchEngine } from "@seework/shared";
import { composerText as tx } from "./composerLocale";
import { IconCheck, IconDesktop, IconFit, IconPhone, IconTablet } from "./icons";
import { lsGet, lsSet } from "./sessionUi";
import { useDismiss } from "./useDismiss";

/** قائمة المتصفح المدمج: مقاس الشاشة، ومحرّك البحث في خانة العنوان */

const SEARCH_KEY = "seework.browserSearch";

export function savedSearch(): SearchEngine {
  const v = lsGet(SEARCH_KEY);
  return v && Object.hasOwn(SEARCH_ENGINES, v) ? (v as SearchEngine) : DEFAULT_SEARCH;
}

/** مقاس الصفحة المفتوحة؛ null = تملا اللوحة */
export function deviceOf(state: Pick<BrowserState, "width" | "height" | "mobile"> | null | undefined): BrowserDevice | null {
  const found = state && Object.entries(BROWSER_DEVICES).find(([, d]) => d.width === state.width && d.height === state.height && d.mobile === state.mobile);
  return found ? (found[0] as BrowserDevice) : null;
}

const devices = (): { id: BrowserDevice | null; label: string; icon: ReactNode }[] => [
  { id: null, label: tx("ملء اللوحة", "Fill the panel"), icon: <IconFit size={16} /> },
  { id: "phone", label: tx("جوال", "Phone"), icon: <IconPhone size={16} /> },
  { id: "tablet", label: tx("آيباد", "Tablet"), icon: <IconTablet size={16} /> },
  { id: "desktop", label: tx("كمبيوتر", "Computer"), icon: <IconDesktop size={16} /> },
];

export function BrowserMenu(props: { device: BrowserDevice | null; onDevice: (d: BrowserDevice | null) => void; search: SearchEngine; onSearch: (s: SearchEngine) => void; /** النافذة الحقيقية مقاسها بيد المستخدم */ sizes: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const all = devices();
  const now = all.find((d) => d.id === props.device)!;
  const row = (key: string, label: ReactNode, on: boolean, pick: () => void, icon?: ReactNode) => (
    <button key={key} type="button" role="menuitemradio" aria-checked={on} onClick={() => {
      pick();
      setOpen(false);
      button.current?.focus();
    }}>
      {icon}
      <span>{label}</span>
      {on && <IconCheck size={14} />}
    </button>
  );
  const name = tx("المقاس والبحث", "Size and search");
  return (
    <div className="browser-menu" ref={ref}>
      <button ref={button} type="button" className={`icon-btn small ${props.device ? "on" : ""}`} aria-haspopup="menu" aria-expanded={open} aria-label={`${name}: ${now.label}`} title={name} onClick={() => setOpen(!open)}>
        {now.icon}
      </button>
      {open && (
        <div className="browser-menu-list" role="menu" aria-label={name} dir={document.documentElement.dir || undefined}>
          {props.sizes && (
            <>
              <small>{tx("مقاس الشاشة", "Screen size")}</small>
              {all.map((d) => row(d.id ?? "fit", <>{d.label}{d.id && <small dir="ltr">{BROWSER_DEVICES[d.id].width}×{BROWSER_DEVICES[d.id].height}</small>}</>, d.id === props.device, () => props.onDevice(d.id), d.icon))}
            </>
          )}
          <small>{tx("البحث في خانة العنوان", "Address bar search")}</small>
          {(Object.keys(SEARCH_ENGINES) as SearchEngine[]).map((s) => row(s, <>{SEARCH_ENGINES[s].label}{SEARCH_ENGINES[s].checks && <small>{tx("قد يطلب منك التحقق", "May ask you to verify")}</small>}</>, s === props.search, () => {
            lsSet(SEARCH_KEY, s);
            props.onSearch(s);
          }))}
        </div>
      )}
    </div>
  );
}
