import { useEffect, useId, useMemo, useRef, useState } from "react";
import { IconFolder, NavIcon } from "../icons";
import { filterSearch, type SearchItem } from "../searchModel";
import { VxIcon } from "./shellIcons";

/** حدث Ctrl+K من AppShell */
export const SEARCH_EVENT = "kecode:quick-search";

const KIND_LABEL: Record<SearchItem["kind"], string> = { page: "قسم", project: "مشروع", session: "جلسة" };

/** البحث السريع: الأيقونة تتمدد لحقل في مكانها (0→280px)، والنتائج في قائمة تحته. Esc أو فقدان التركيز بحقل فاضي يطويه */
export function InlineSearch(props: { items: SearchItem[]; onPick: (item: SearchItem) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  /** عرض الحقل: min(280، فراغ الفاصل − 16)؛ الحقل مطلق فما يغيّر أعمدة الشبكة */
  const [width, setWidth] = useState(280);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId().replace(/:/g, "");
  const results = useMemo(() => filterSearch(props.items, query), [props.items, query]);
  const active = Math.min(index, Math.max(0, results.length - 1));

  const collapse = (back = false) => {
    setOpen(false);
    setQuery("");
    setIndex(0);
    if (back) (root.current?.querySelector(".vx-search-trigger") as HTMLElement | null)?.focus();
  };
  /** الفراغ بين زر البحث وعنقود التبويبات (الفاصل)، حسب اتجاه الصفحة */
  const measure = () => {
    const trigger = root.current?.querySelector(".vx-search-trigger")?.getBoundingClientRect();
    const center = document.querySelector(".vx-center")?.getBoundingClientRect();
    if (!trigger || !center) return setWidth(280);
    const rtl = getComputedStyle(root.current!).direction === "rtl";
    const free = rtl ? center.left - trigger.right : trigger.left - center.right;
    setWidth(Math.max(0, Math.min(280, Math.floor(free) - 16)));
  };
  const expand = () => {
    measure();
    setOpen(true);
    requestAnimationFrame(() => input.current?.focus());
  };

  useEffect(() => {
    window.addEventListener(SEARCH_EVENT, expand);
    return () => window.removeEventListener(SEARCH_EVENT, expand);
  }, []);

  // نقرة خارج البحث تطويه، وتغيّر حجم النافذة يعيد قياس الفراغ
  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", measure);
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) collapse();
    };
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", measure);
    };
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
      <div className="vx-search-field" style={{ "--vx-sw": `${width}px` } as React.CSSProperties}>
        <input
          ref={input}
          className="vx-search-input"
          type="search"
          role="combobox"
          dir="auto"
          aria-label="ابحث في الأقسام والمشاريع والجلسات"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && results[active] ? `${listId}-${active}` : undefined}
          placeholder="ابحث…"
          tabIndex={open ? 0 : -1}
          value={query}
          onChange={(e) => (setQuery(e.target.value), setIndex(0))}
          onKeyDown={key}
          onBlur={(e) => {
            if (!query.trim() && !root.current?.contains(e.relatedTarget as Node)) collapse();
          }}
        />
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
