import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { activityActor, activitySummary, activityTone, type ActivityRecord } from "@seework/shared";
import { activitySentence, groupByDay, hhmm, type ActivityRow } from "./activityModel";
import { EngineLogo } from "./engineLogos";

const DAY_H = 32;
const ROW_H = 40;
const OVERSCAN = 12;

type Item = { kind: "day"; key: string; label: string } | { kind: "row"; row: ActivityRow; index: number };

/** شارة الفاعل: 👤 أنت، ⚙ SeeWork، أو أيقونة محرّك الوكيل */
export function ActorBadge({ rec }: { rec: ActivityRecord }) {
  const a = activityActor(rec);
  if (a === "agent")
    return (
      <span className="act-actor agent" title="الوكيل">
        {typeof rec.engine === "string" ? <EngineLogo engine={rec.engine} size={13} /> : <span aria-hidden="true">✦</span>}
        <span className="sr-only">الوكيل</span>
      </span>
    );
  return (
    <span className={`act-actor ${a}`}>
      <span aria-hidden="true">{a === "user" ? "👤" : "⚙"}</span>
      {a === "user" ? "أنت" : "SeeWork"}
    </span>
  );
}

/**
 * الخط الزمني: صفوف 40px بعناوين أيام لاصقة، والقائمة افتراضية (تنرسم الصفوف الظاهرة بس) عشان الفترات الكبيرة.
 * الأحداث الحية تنضاف فوق: لو المستخدم نازل تحت ما تقفز الصفحة، ويظهر «N حدث جديد».
 */
export function ActivityTimeline(props: {
  rows: ActivityRow[];
  projects: Record<string, { name: string; dir: string }>;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onOpen: (id: string) => void;
  hasMore: boolean;
  loading: boolean;
  onMore: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, h: 600 });
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [unseen, setUnseen] = useState(0);
  const [focusId, setFocusId] = useState<string | null>(null);

  const { items, offsets, total, rowIndex } = useMemo(() => {
    const items: Item[] = [];
    let i = 0;
    for (const g of groupByDay(props.rows)) {
      items.push({ kind: "day", key: g.key, label: g.label });
      for (const row of g.rows) items.push({ kind: "row", row, index: i++ });
    }
    const offsets: number[] = [];
    let y = 0;
    for (const it of items) {
      offsets.push(y);
      y += it.kind === "day" ? DAY_H : ROW_H;
    }
    const rowIndex = new Map(items.flatMap((it, k) => (it.kind === "row" ? [[it.row.id, k] as const] : [])));
    return { items, offsets, total: y, rowIndex };
  }, [props.rows]);

  // أحداث جديدة فوق: نثبّت مكان القارئ لو هو نازل، ونعدّها
  const prevFirst = useRef<{ id: string; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    const prev = prevFirst.current;
    const first = props.rows[0];
    if (el && prev && first && first.id !== prev.id) {
      const k = rowIndex.get(prev.id);
      if (k !== undefined) {
        const added = props.rows.findIndex((r) => r.id === prev.id);
        const shift = offsets[k]! - prev.top;
        const ids = props.rows.slice(0, Math.max(0, added)).map((r) => r.id);
        setFresh(new Set(ids));
        window.setTimeout(() => setFresh(new Set()), 1600);
        if (el.scrollTop > 4 && shift > 0) {
          el.scrollTop += shift;
          setUnseen((n) => n + Math.max(0, added));
        }
      }
    }
    if (first) prevFirst.current = { id: first.id, top: offsets[rowIndex.get(first.id) ?? 0] ?? 0 };
    else prevFirst.current = null;
  }, [props.rows]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScroll((s) => ({ ...s, h: el.clientHeight })));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const onScroll = () => {
    const el = box.current!;
    setScroll({ top: el.scrollTop, h: el.clientHeight });
    if (el.scrollTop < 8 && unseen) setUnseen(0);
    if (props.hasMore && !props.loading && el.scrollTop + el.clientHeight > total - 300) props.onMore();
  };

  // النافذة الظاهرة
  let start = 0;
  while (start < items.length - 1 && offsets[start + 1]! <= scroll.top) start++;
  let end = start;
  while (end < items.length && offsets[end]! < scroll.top + scroll.h) end++;
  const from = Math.max(0, start - OVERSCAN);
  const to = Math.min(items.length, end + OVERSCAN);
  // عنوان اليوم اللاصق: آخر عنوان قبل أول عنصر ظاهر
  let stickyDay: string | null = null;
  for (let k = start; k >= 0; k--) {
    const it = items[k]!;
    if (it.kind === "day") {
      stickyDay = it.label;
      break;
    }
  }

  // لوحة المفاتيح: ↑↓ بين الأحداث، Enter يفتح التفاصيل، Esc يلغي الاختيار
  const rowsOnly = props.rows;
  const focusRow = (id: string) => {
    setFocusId(id);
    const k = rowIndex.get(id);
    const el = box.current;
    if (k !== undefined && el) {
      const y = offsets[k]!;
      if (y < el.scrollTop + DAY_H) el.scrollTop = Math.max(0, y - DAY_H);
      else if (y + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW_H - el.clientHeight;
    }
    requestAnimationFrame(() => el?.querySelector<HTMLElement>(`.act-row2[data-id="${CSS.escape(id)}"]`)?.focus());
  };
  const onKey = (e: React.KeyboardEvent, r: ActivityRow) => {
    const i = rowsOnly.findIndex((x) => x.id === r.id);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const t = rowsOnly[Math.max(0, Math.min(rowsOnly.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
      if (!t) return;
      focusRow(t.id);
      if (props.selected) props.onSelect(t.id);
      if (e.key === "ArrowDown" && i >= rowsOnly.length - 3 && props.hasMore && !props.loading) props.onMore();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const t = e.key === "Home" ? rowsOnly[0] : rowsOnly[rowsOnly.length - 1];
      if (t) focusRow(t.id);
    } else if (e.key === "Enter") {
      e.preventDefault();
      props.onOpen(r.id);
    } else if (e.key === "Escape" && props.selected) {
      e.preventDefault();
      props.onSelect(null);
    }
  };
  const tabId = focusId && rowIndex.has(focusId) ? focusId : (props.selected ?? rowsOnly[0]?.id);

  return (
    <div className="act-tl-wrap">
      {unseen > 0 && (
        <button
          type="button"
          className="act-new-pill"
          onClick={() => {
            box.current?.scrollTo({ top: 0, behavior: "smooth" });
            setUnseen(0);
          }}
        >
          ↑ {unseen} حدث جديد
        </button>
      )}
      <div className="act-tl" ref={box} onScroll={onScroll} role="list" aria-label="الأحداث" aria-describedby="act-keys">
        {stickyDay && (
          <div className="act-sticky-day" aria-hidden="true">
            {stickyDay}
          </div>
        )}
        <div className="act-tl-inner" style={{ height: total }}>
          {items.slice(from, to).map((it, k) => {
            const y = offsets[from + k]!;
            if (it.kind === "day")
              return (
                <h3 key={`d-${it.key}`} className="act-day2" style={{ transform: `translateY(${y}px)` }}>
                  {it.label}
                </h3>
              );
            const r = it.row;
            const rec = r.rec;
            const tone = activityTone(rec);
            const project = typeof rec.project === "string" ? (props.projects[rec.project]?.name ?? rec.project.slice(0, 8)) : "";
            const sid = typeof rec.sessionId === "string" ? rec.sessionId : "";
            return (
              <div key={r.id} role="listitem" className="act-item2" style={{ transform: `translateY(${y}px)` }}>
                <button
                  type="button"
                  className={`act-row2 tone-${tone} ${props.selected === r.id ? "on" : ""} ${fresh.has(r.id) ? "fresh" : ""}`}
                  data-id={r.id}
                  aria-pressed={props.selected === r.id}
                  tabIndex={tabId === r.id ? 0 : -1}
                  onClick={() => props.onOpen(r.id)}
                  onFocus={() => setFocusId(r.id)}
                  onKeyDown={(e) => onKey(e, r)}
                >
                  <time className="act-hhmm" dir="ltr" dateTime={new Date(rec.at).toISOString()}>
                    {hhmm(rec.at)}
                  </time>
                  <ActorBadge rec={rec} />
                  <span className="act-sentence" dir="auto">
                    {activitySentence(rec, activitySummary)}
                  </span>
                  {project && (
                    <bdi dir="ltr" className="ch-chip mono act-chip">
                      {project}
                    </bdi>
                  )}
                  {sid && (
                    <bdi dir="ltr" className="ch-chip mono act-chip" title={`الجلسة ${sid}`}>
                      {sid.slice(0, 6)}
                    </bdi>
                  )}
                </button>
              </div>
            );
          })}
        </div>
        {props.hasMore && (
          <div className="act-more">
            <button type="button" className="btn small" disabled={props.loading} onClick={props.onMore}>
              {props.loading ? "جارٍ التحميل…" : "تحميل الأقدم"}
            </button>
          </div>
        )}
        <p id="act-keys" className="sr-only">
          ↑↓ بين الأحداث، Enter يفتح التفاصيل، Esc يقفلها.
        </p>
      </div>
    </div>
  );
}
