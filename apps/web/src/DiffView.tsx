import { useMemo } from "react";
import { diffLines } from "diff";
import { composerText as tx } from "./composerLocale";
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

/** رقم السطر: الجديد للمضاف والسياق، والقديم للمحذوف */
export function DiffView({ before, after }: { before: string; after: string }) {
  const rows = useMemo(() => buildRows(before, after), [before, after]);
  return (
    // الكود دائماً من اليسار لليمين حتى داخل واجهة عربية
    <div className="diff-body" dir="ltr">
      {rows.map((r, i) =>
        r.type === "gap" ? (
          <div key={i} className="diff-gap" dir="rtl">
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
