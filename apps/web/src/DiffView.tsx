import { useMemo, useState } from "react";
import { diffLines } from "diff";

interface Row {
  type: "add" | "del" | "ctx" | "gap";
  oldNo?: number;
  newNo?: number;
  text: string;
  /** صفوف الفجوة المطوية (تنفتح بـ«عرض N سطر») */
  hidden?: Row[];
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
  let hidden: Row[] = [];
  const gap = () => out.push({ type: "gap", text: `${hidden.length} سطر بدون تغيير`, hidden });
  rows.forEach((r, i) => {
    if (near[i]) {
      if (hidden.length) gap();
      hidden = [];
      out.push(r);
    } else hidden.push(r);
  });
  if (hidden.length && out.length) gap();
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

/** الفرق كنص (+ و− في بداية الأسطر) للنسخ */
export function diffText(before: string, after: string): string {
  return buildRows(before, after)
    .map((r) => (r.type === "gap" ? `⋯ ${r.text}` : `${r.type === "add" ? "+" : r.type === "del" ? "-" : " "} ${r.text}`))
    .join("\n");
}

const DiffLine = ({ r }: { r: Row }) => (
  <div className={`diff-row ${r.type}`}>
    <span className="ln">{r.type === "del" ? r.oldNo : r.newNo}</span>
    <span className="sign">{r.type === "add" ? "+" : r.type === "del" ? "−" : " "}</span>
    <code>{r.text || " "}</code>
  </div>
);

/** رقم السطر: الجديد للمضاف والسياق، والقديم للمحذوف. expandable = الفجوات المطوية تنفتح بزر «عرض N سطر» */
export function DiffView({ before, after, expandable, className }: { before: string; after: string; expandable?: boolean; className?: string }) {
  const rows = useMemo(() => buildRows(before, after), [before, after]);
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  return (
    // الكود دائماً من اليسار لليمين حتى داخل واجهة عربية
    <div className={`diff-body ${className ?? ""}`} dir="ltr">
      {rows.map((r, i) =>
        r.type !== "gap" ? (
          <DiffLine key={i} r={r} />
        ) : expandable && open.has(i) ? (
          r.hidden?.map((h, j) => <DiffLine key={`${i}.${j}`} r={h} />)
        ) : expandable && r.hidden?.length ? (
          <button key={i} type="button" className="diff-gap diff-gap-btn" dir="rtl" onClick={() => setOpen((o) => new Set(o).add(i))}>
            ⋯ عرض {r.hidden.length.toLocaleString("en-US")} سطر
          </button>
        ) : (
          <div key={i} className="diff-gap" dir="rtl">
            ⋯ {r.text}
          </div>
        ),
      )}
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
