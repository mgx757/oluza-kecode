import { useEffect, useMemo, useRef, useState } from "react";
import { diffLines } from "diff";
import { composerText as tx, isEnglish } from "./composerLocale";
import { Reveal } from "./hiddenChars";

interface Row {
  type: "add" | "del" | "ctx" | "gap";
  oldNo?: number;
  newNo?: number;
  text: string;
}

const CONTEXT = 3;

/** يحوّل الفرق إلى صفوف، ويطوي الأسطر غير المتغيرة البعيدة عن التعديل */
function buildRows(before: string, after: string): Row[] {
  const rows: Row[] = [];
  let o = 1;
  let n = 1;
  for (const part of diffLines(before, after)) {
    const lines = part.value.replace(/\n$/, "").split("\n");
    for (const text of lines) {
      if (part.added) rows.push({ type: "add", newNo: n++, text });
      else if (part.removed) rows.push({ type: "del", oldNo: o++, text });
      else rows.push({ type: "ctx", oldNo: o++, newNo: n++, text });
    }
  }

  const near = rows.map(() => false);
  rows.forEach((r, i) => {
    if (r.type === "ctx") return;
    for (let j = Math.max(0, i - CONTEXT); j <= Math.min(rows.length - 1, i + CONTEXT); j++) near[j] = true;
  });

  const out: Row[] = [];
  let hidden = 0;
  rows.forEach((r, i) => {
    if (near[i]) {
      if (hidden) out.push({ type: "gap", text: tx(`${hidden} سطر بدون تغيير`, `${hidden} unchanged ${hidden === 1 ? "line" : "lines"}`) });
      hidden = 0;
      out.push(r);
    } else hidden++;
  });
  if (hidden && out.length) out.push({ type: "gap", text: tx(`${hidden} سطر بدون تغيير`, `${hidden} unchanged ${hidden === 1 ? "line" : "lines"}`) });
  return out;
}

/** عدد الأسطر المضافة والمحذوفة */
export function diffCounts(before: string, after: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const part of diffLines(before, after)) {
    const n = part.value.replace(/\n$/, "").split("\n").length;
    if (part.added) added += n;
    else if (part.removed) removed += n;
  }
  return { added, removed };
}

/** الأسطر المضافة بس (لتنبيه الحروف المخفية: اللي يدخله التعديل، مو اللي كان في الملف) */
export function addedText(before: string, after: string): string {
  return diffLines(before, after).filter((p) => p.added).map((p) => p.value).join("");
}

/** الفرق كنص (+ و− في بداية الأسطر) للنسخ */
export function diffText(before: string, after: string): string {
  return buildRows(before, after)
    .map((r) => (r.type === "gap" ? `⋯ ${r.text}` : `${r.type === "add" ? "+" : r.type === "del" ? "-" : " "} ${r.text}`))
    .join("\n");
}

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

/**
 * رقم السطر: الجديد للمضاف والسياق، والقديم للمحذوف.
 * pending (بطاقة تنتظر قرار): الأسطر الطويلة تلتف بدل التمرير الأفقي، ولو الصندوق أطول من الظاهر يبان «N سطر إضافي تحت».
 */
export function DiffView({ before, after, pending = false }: { before: string; after: string; pending?: boolean }) {
  const rows = useMemo(() => buildRows(before, after), [before, after]);
  const box = useRef<HTMLDivElement>(null);
  const below = useLinesBelow(box, pending, rows);
  return (
    <>
    {/* الكود دائماً من اليسار لليمين حتى داخل واجهة عربية */}
    <div ref={box} className={pending ? "diff-body wrap" : "diff-body"} dir="ltr">
      {rows.map((r, i) =>
        r.type === "gap" ? (
          <div key={i} className="diff-gap" dir={isEnglish() ? "ltr" : "rtl"}>
            ⋯ {r.text}
          </div>
        ) : (
          <div key={i} className={`diff-row ${r.type}`}>
            <span className="ln">{r.type === "del" ? r.oldNo : r.newNo}</span>
            <span className="sign">{r.type === "add" ? "+" : r.type === "del" ? "−" : " "}</span>
            <code>{r.text ? <Reveal text={r.text} /> : " "}</code>
          </div>
        ),
      )}
    </div>
    {below > 0 && (
      <div className="diff-more" role="status" data-diff-more={below}>
        ↓ {tx(`${below} سطر إضافي تحت`, `${below} more ${below === 1 ? "line" : "lines"} below`)}
      </div>
    )}
    </>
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
