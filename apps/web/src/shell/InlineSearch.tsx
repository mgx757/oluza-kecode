import { useEffect, useId, useMemo, useRef, useState } from "react";
import { IconFolder, NavIcon } from "../icons";
import { filterSearch, type SearchItem } from "../searchModel";
import { FOCUS_EVENT } from "./CommandBar";
import { VxIcon } from "./shellIcons";

/** حدث Ctrl+K من AppShell */
export const SEARCH_EVENT = "seework:quick-search";

const KIND_LABEL: Record<SearchItem["kind"], string> = { page: "قسم", project: "مشروع", session: "جلسة" };

/** البحث السريع: الحقل يبدأ من زر البحث ويتمدد باتجاه بداية السطر (يمين في RTL) فوق المسافة الفاضية، بدون ما يغطي شريط الأوامر أو يحرّك التنقّل. Esc أو فقدان التركيز بحقل فاضي يطويه */
export function InlineSearch(props: { items: SearchItem[]; onPick: (item: SearchItem) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId().replace(/:/g, "");
  const results = useMemo(() => filterSearch(props.items, query), [props.items, query]);
  const active = Math.min(index, Math.max(0, results.length - 1));

  // عرض الحقل = المسافة الفاضية بين زر البحث والتنقّل (بحد أقصى 260px)، فالتنقّل ما يتغطى ولا يتحرك
  const fitWidth = () => {
    const el = root.current;
    // المرجع: التنقّل لو ظاهر، وإلا اسم SeeWork (التنقّل انتقل للشريط الجانبي)
    const navEl = document.querySelector<HTMLElement>(".vx-topbar .vx-top-nav");
    const ref = navEl && navEl.offsetParent ? navEl : document.querySelector<HTMLElement>(".vx-topbar .vx-brand");
    if (!el || !ref) return;
    const me = el.getBoundingClientRect();
    const n = ref.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === "rtl";
    const room = (rtl ? n.left - me.left : me.right - n.right) - 16;
    el.style.setProperty("--vx-search-w", `${Math.round(Math.max(220, Math.min(420, room)))}px`);
  };
  const collapse = (back = false) => {
    setOpen(false);
    setQuery("");
    setIndex(0);
    if (back) (root.current?.querySelector(".vx-search-trigger") as HTMLElement | null)?.focus();
  };
  const expand = () => {
    fitWidth();
    setOpen(true);
    requestAnimationFrame(() => input.current?.focus());
  };

  useEffect(() => {
    // Ctrl+K يفتح البحث (شريط الأوامر ينسحب)؛ Ctrl+J يقفل البحث أولاً ثم يركّز شريط الأوامر
    const onCmd = () => collapse();
    window.addEventListener(SEARCH_EVENT, expand);
    window.addEventListener(FOCUS_EVENT, onCmd);
    return () => {
      window.removeEventListener(SEARCH_EVENT, expand);
      window.removeEventListener(FOCUS_EVENT, onCmd);
    };
  }, []);

  // نقرة خارج البحث تطويه
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) collapse();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      collapse(true);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((active + 1) % Math.max(1, results.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((active - 1 + results.length) % Math.max(1, results.length));
    } else if (e.key === "Enter" && results[active] && !e.nativeEvent.isComposing) {
      e.preventDefault();
      pick(results[active]);
    }
  };
  const pick = (item: SearchItem) => {
    collapse();
    props.onPick(item);
  };

  return (
    <div ref={root} className="vx-search" data-open={open ? "true" : "false"}>
      <button type="button" className="vx-icon-button vx-search-trigger" aria-label="بحث سريع" aria-keyshortcuts="Control+K Meta+K" aria-expanded={open} tabIndex={open ? -1 : 0} onClick={() => (open ? input.current?.focus() : expand())}>
        <VxIcon name="search" />
      </button>
      <div className="vx-search-field">
        <VxIcon name="search" className="vx-search-ico" />
        <input
          ref={input}
          className="vx-search-input"
          type="search"
          role="combobox"
          // فاضي: يرث اتجاه الصفحة فتطلع «ابحث…» في البداية (يمين في RTL) مو فوق الأيقونة؛ مع الكتابة يتبع النص
          dir={query ? "auto" : undefined}
          aria-label="ابحث في الأقسام والمشاريع والجلسات"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && results[active] ? `${listId}-${active}` : undefined}
          placeholder="ابحث في الأقسام والمشاريع والجلسات…"
          tabIndex={open ? 0 : -1}
          value={query}
          onChange={(e) => (setQuery(e.target.value), setIndex(0))}
          onKeyDown={key}
          onBlur={(e) => {
            if (!query.trim() && !root.current?.contains(e.relatedTarget as Node)) collapse();
          }}
        />
        <kbd className="vx-search-esc" aria-hidden="true">Esc</kbd>
        {open && (
          <div className="notif-pop vx-search-pop">
            <ul id={listId} role="listbox" aria-label="النتائج" className="vx-search-list">
              {results.length === 0 && <li className="vx-search-empty">ما لقينا شي يطابق «{query.trim()}».</li>}
              {results.map((r, i) => (
                <li key={r.key} id={`${listId}-${i}`} role="option" aria-selected={i === active}>
                  <button type="button" tabIndex={-1} className={`vx-search-item${i === active ? " is-active" : ""}`} onMouseMove={() => setIndex(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(r)}>
                    {r.kind === "page" ? <NavIcon name={r.route.page === "welcome" ? "overview" : r.route.page} /> : r.kind === "project" ? <IconFolder size={16} /> : <NavIcon name="chats" />}
                    <span className="vx-search-label">{r.label}</span>
                    {r.hint && r.kind !== "page" && (
                      <bdi dir="ltr" className="vx-search-hint">
                        {r.hint}
                      </bdi>
                    )}
                    {r.kind !== "page" && <span className="vx-search-kind">{KIND_LABEL[r.kind]}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
