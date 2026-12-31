import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { composerText as tx, isEnglish } from "./composerLocale";
import { DIFF_STEP, diffRows, foldRows, gapLabel, splitItems, type DiffItem, type DiffRow, type DiffSide, type LineNote, type SplitItem } from "./diffModel";
import { Reveal } from "./hiddenChars";

export { addedText, diffCounts, diffText } from "./diffModel";

/** كم سطر نهايته تحت الجزء الظاهر من الصندوق (هامش بكسل للكسور) */
export function linesBelow(rowBottoms: readonly number[], visibleBottom: number): number {
  return rowBottoms.filter((bottom) => bottom > visibleBottom + 1).length;
}

/** يعدّ الأسطر المخفية تحت صندوق الـ diff، ويتحدّث مع التمرير وتغيّر المقاس (طي البطاقة، تدوير الجوال) */
function useLinesBelow(box: React.RefObject<HTMLDivElement | null>, active: boolean, rows: unknown): number {
  const [below, setBelow] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el || !active) return;
    const measure = () => {
      const visibleBottom = el.getBoundingClientRect().top + el.clientTop + el.clientHeight;
      setBelow(linesBelow(Array.from(el.querySelectorAll(".diff-row"), (row) => row.getBoundingClientRect().bottom), visibleBottom));
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    void document.fonts?.ready.then(measure);
    return () => {
      el.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [box, active, rows]);
  return active ? below : 0;
}

/** الملاحظات على أسطر الملف: وجودها يخلي رقم السطر زراً يفتح مربع كتابة تحته */
export interface DiffNotes {
  notes: readonly LineNote[];
  /** نص فاضي = حذف الملاحظة */
  onNote: (at: { side: DiffSide; line: number; code: string }, text: string) => void;
}

const sideOf = (r: DiffRow): DiffSide => (r.type === "del" ? "old" : "new");
const lineOf = (r: DiffRow): number => (r.type === "del" ? r.oldNo : r.newNo) ?? 0;

/**
 * الفرق كامل: رقم السطر الجديد للمضاف والسياق، والقديم للمحذوف.
 * - pending (بطاقة تنتظر قرار): كل الأسطر مرسومة، والطويلة تلتف، ولو الصندوق أطول من الظاهر يبان «N سطر إضافي تحت».
 * - غيرها: ينرسم على دفعات (DIFF_STEP) مع التمرير، والباقي مكتوب عدده.
 * - split: القديم والجديد جنب بعض.
 */
export function DiffView({ before, after, pending = false, split = false, notes }: { before: string; after: string; pending?: boolean; split?: boolean; notes?: DiffNotes }) {
  const rows = useMemo(() => diffRows(before, after), [before, after]);
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const [limit, setLimit] = useState(DIFF_STEP);
  const [writing, setWriting] = useState<string | null>(null);
  // محتوى جديد: أماكن المطويات القديمة ما عاد تنطبق (الملاحظات محفوظة عند الأب)
  useEffect(() => {
    setOpened(new Set());
    setLimit(DIFF_STEP);
  }, [before, after]);
  const items = useMemo<(DiffItem | SplitItem)[]>(() => {
    const folded = foldRows(rows, opened);
    return split ? splitItems(folded) : folded;
  }, [rows, opened, split]);
  const shown = pending || items.length <= limit ? items : items.slice(0, limit);
  const left = items.length - shown.length;
  const firstRow = shown.findIndex((r) => r.type !== "gap");
  const box = useRef<HTMLDivElement>(null);
  const below = useLinesBelow(box, pending, items);

  const marker = (r: DiffRow, i: number) => {
    const no = lineOf(r);
    if (!notes) return <span className="ln">{no}</span>;
    const key = `${sideOf(r)}:${no}`;
    return (
      <button
        type="button"
        className="ln ln-note"
        // تنقّل بالأسهم بين الأسطر: مفتاح Tab يمر على سطر واحد بس بدل المئات
        tabIndex={i === firstRow ? 0 : -1}
        aria-label={tx(`علّق على السطر ${no}`, `Comment on line ${no}`)}
        title={tx("علّق على السطر", "Comment on this line")}
        aria-expanded={writing === key}
        onClick={() => setWriting(writing === key ? null : key)}
      >
        {no}
      </button>
    );
  };
  const noteFor = (r: DiffRow | undefined) => {
    if (!r || !notes) return null;
    const side = sideOf(r);
    const line = lineOf(r);
    const key = `${side}:${line}`;
    const note = notes.notes.find((n) => n.side === side && n.line === line && n.code === r.text);
    if (writing === key) {
      return (
        <NoteEditor
          initial={note?.text ?? ""}
          onSave={(text) => {
            notes.onNote({ side, line, code: r.text }, text);
            setWriting(null);
          }}
          onCancel={() => setWriting(null)}
        />
      );
    }
    return note ? <NoteCard note={note} onEdit={() => setWriting(key)} onDelete={() => notes.onNote({ side, line, code: r.text }, "")} /> : null;
  };
  const code = (text: string) => <code>{text ? <Reveal text={text} /> : " "}</code>;
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if (!(e.target instanceof HTMLElement) || !e.target.classList.contains("ln-note")) return;
    const all = Array.from(box.current?.querySelectorAll<HTMLElement>(".ln-note") ?? []);
    const next = all[all.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  return (
    <>
    {/* الكود دائماً من اليسار لليمين حتى داخل واجهة عربية */}
    <div ref={box} className={`diff-body${pending ? " wrap" : ""}${split ? " split" : ""}${notes ? " noted" : ""}`} dir="ltr" {...(notes ? { onKeyDown } : {})}>
      {shown.map((r, i) => {
        if (r.type === "gap") {
          return (
            <button key={`gap-${r.at}`} type="button" className="diff-gap" dir={isEnglish() ? "ltr" : "rtl"} title={tx("اعرضها", "Show them")} onClick={() => setOpened((o) => new Set(o).add(r.at))}>
              ⋯ {gapLabel(r.count)}
            </button>
          );
        }
        if (r.type === "pair") {
          const same = r.left?.type === "ctx";
          return (
            <Fragment key={i}>
              <div className="diff-pair">
                {[r.left, r.right].map((side, k) => (
                  <div key={k} className={`diff-row ${side ? side.type : "none"}`}>
                    {side ? <>{same && k === 0 ? <span className="ln">{side.oldNo}</span> : marker(side, i)}{code(side.text)}</> : null}
                  </div>
                ))}
              </div>
              {same ? null : noteFor(r.left)}
              {noteFor(r.right)}
            </Fragment>
          );
        }
        return (
          <Fragment key={i}>
            <div className={`diff-row ${r.type}`}>
              {marker(r, i)}
              <span className="sign">{r.type === "add" ? "+" : r.type === "del" ? "−" : " "}</span>
              {code(r.text)}
            </div>
            {noteFor(r)}
          </Fragment>
        );
      })}
      {left > 0 && <MoreRows left={left} onMore={() => setLimit((n) => n + DIFF_STEP)} />}
    </div>
    {below > 0 && (
      <div className="diff-more" role="status" data-diff-more={below}>
        ↓ {tx(`${below} سطر إضافي أدناه`, `${below} more ${below === 1 ? "line" : "lines"} below`)}
      </div>
    )}
    </>
  );
}

/** الملف كما هو بأرقام أسطره، على نفس الدفعات */
export function CodeView({ text }: { text: string }) {
  const lines = useMemo(() => text.replace(/\n$/, "").split("\n"), [text]);
  const [limit, setLimit] = useState(DIFF_STEP);
  return (
    <div className="diff-body" dir="ltr">
      {lines.slice(0, limit).map((line, i) => (
        <div key={i} className="diff-row ctx">
          <span className="ln">{i + 1}</span>
          <span className="sign"> </span>
          <code>{line ? <Reveal text={line} /> : " "}</code>
        </div>
      ))}
      {lines.length > limit && <MoreRows left={lines.length - limit} onMore={() => setLimit((n) => n + DIFF_STEP)} />}
    </div>
  );
}

/** باقي الأسطر: تنرسم لحالها لما يوصلها التمرير، والزر لمن يبيها الحين */
function MoreRows({ left, onMore }: { left: number; onMore: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const more = useRef(onMore);
  more.current = onMore;
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && more.current(), { rootMargin: "200px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [left]);
  return (
    <button ref={ref} type="button" className="diff-rest" dir={isEnglish() ? "ltr" : "rtl"} data-diff-rest={left} onClick={onMore}>
      ↓ {tx(`بقي ${left} سطر`, `${left} more ${left === 1 ? "line" : "lines"}`)}
    </button>
  );
}

function NoteEditor({ initial, onSave, onCancel }: { initial: string; onSave: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(initial);
  return (
    <div className="diff-note writing" dir={isEnglish() ? "ltr" : "rtl"}>
      <textarea
        autoFocus
        className="textarea"
        dir="auto"
        rows={2}
        value={text}
        aria-label={tx("ملاحظتك على السطر", "Your comment on this line")}
        placeholder={tx("ماذا تريد أن يتغيّر هنا؟", "What should change here?")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            // يقفل المربع بس، مو نافذة المراجعة كلها
            e.stopPropagation();
            e.nativeEvent.stopImmediatePropagation();
            onCancel();
          } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && text.trim()) {
            e.preventDefault();
            onSave(text);
          }
        }}
      />
      <span className="diff-note-actions">
        <button type="button" className="btn small" onClick={onCancel}>{tx("إلغاء", "Cancel")}</button>
        <button type="button" className="btn small primary" disabled={!text.trim()} onClick={() => onSave(text)}>{tx("أضف الملاحظة", "Add comment")}</button>
      </span>
    </div>
  );
}

export function NoteCard({ note, onEdit, onDelete }: { note: LineNote; onEdit?: () => void; onDelete: () => void }) {
  return (
    <div className="diff-note" dir={isEnglish() ? "ltr" : "rtl"}>
      <p dir="auto">{note.text}</p>
      <span className="diff-note-actions">
        {onEdit && <button type="button" className="btn small" onClick={onEdit}>{tx("عدّل", "Edit")}</button>}
        <button type="button" className="btn small" onClick={onDelete}>{tx("احذف", "Delete")}</button>
      </span>
    </div>
  );
}

/** +N −M بأرقام غربية وباتجاه LTR */
export function DiffStats({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="diff-stats" dir="ltr">
      <span className="plus">+{added}</span> <span className="minus">−{removed}</span>
    </span>
  );
}
