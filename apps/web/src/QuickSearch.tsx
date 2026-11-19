import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Modal } from "./Modal";
import { NavIcon, IconFolder } from "./icons";
import { filterSearch, type SearchItem } from "./searchModel";

const KIND_LABEL: Record<SearchItem["kind"], string> = { page: "قسم", project: "مشروع", session: "جلسة" };

/** بحث سريع (Ctrl K): ينقل لقسم أو مشروع أو جلسة. الأسهم تتنقل، وEnter يفتح، وEscape يقفل */
export function QuickSearch(props: { items: SearchItem[]; onPick: (item: SearchItem) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listId = useId();
  const results = useMemo(() => filterSearch(props.items, query), [props.items, query]);
  const active = Math.min(index, Math.max(0, results.length - 1));
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);

  const key = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((active + 1) % Math.max(1, results.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((active - 1 + results.length) % Math.max(1, results.length));
    } else if (e.key === "Enter" && results[active]) {
      e.preventDefault();
      props.onPick(results[active]);
    }
  };

  return (
    <Modal title="بحث سريع" onClose={props.onClose} className="quick-search">
      <div className="qs-body">
        <label className="input-wrap">
          <NavIcon name="search" />
          <span className="sr-only">ابحث في الأقسام والمشاريع والجلسات</span>
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={results[active] ? `${listId}-${active}` : undefined}
            placeholder="ابحث في الأقسام والمشاريع والجلسات"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={key}
          />
        </label>
        <ul id={listId} role="listbox" aria-label="النتائج" className="qs-list">
          {results.length === 0 && <li className="qs-empty muted">ما لقينا شي يطابق «{query.trim()}».</li>}
          {results.map((r, i) => (
            <li key={r.key} id={`${listId}-${i}`} role="option" aria-selected={i === active}>
              <button type="button" tabIndex={-1} className={`qs-item ${i === active ? "is-active" : ""}`} onMouseMove={() => setIndex(i)} onClick={() => props.onPick(r)}>
                {r.kind === "page" ? <NavIcon name={r.route.page === "welcome" ? "overview" : r.route.page} /> : r.kind === "project" ? <IconFolder size={16} /> : <NavIcon name="chats" />}
                <span className="qs-label">{r.label}</span>
                {r.hint && (
                  <bdi dir={r.kind === "page" ? undefined : "ltr"} className={`qs-hint ${r.kind === "page" ? "" : "mono"}`}>
                    {r.hint}
                  </bdi>
                )}
                <span className="badge">{KIND_LABEL[r.kind]}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
