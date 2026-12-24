/**
 * نموذج الفرق: مشترك بين كل مكان يعرض تعديل ملف (بطاقات المحادثة، ونافذة المراجعة، وصفحة Git، ومقارنة المحاولات).
 * المبدأ: ما ينقطع سطر بدون ما ينقال كم سطر باقي.
 */
import { diffLines } from "diff";
import { composerText as tx } from "./composerLocale";

export interface DiffRow {
  type: "add" | "del" | "ctx";
  oldNo?: number;
  newNo?: number;
  text: string;
}

/** سطر، أو أسطر بدون تغيير مطوية (at = مكان أول سطر مخفي، وهو مفتاح فتحها) */
export type DiffItem = DiffRow | { type: "gap"; at: number; count: number };

/** صف في العرض جنب بعض: القديم والجديد (فاضي لو السطر في جهة وحدة) */
export type SplitItem = { type: "pair"; left?: DiffRow; right?: DiffRow } | { type: "gap"; at: number; count: number };

export type DiffSide = "old" | "new";

/** ملاحظة على سطر: تنجمع وتروح للوكيل في رسالة وحدة */
export interface LineNote {
  path: string;
  side: DiffSide;
  line: number;
  /** نص السطر وقت كتابة الملاحظة: يعرّف الوكيل بالمكان حتى لو تحرّكت الأرقام */
  code: string;
  text: string;
}

const CONTEXT = 3;
/** كم سطر ينرسم أول مرة، وكم يزيد كل مرة: ملف بألفين سطر ما يثقّل الصفحة */
export const DIFF_STEP = 400;

const linesOf = (value: string) => value.replace(/\n$/, "").split("\n");

/** كل أسطر الفرق بدون طي */
export function diffRows(before: string, after: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let o = 1;
  let n = 1;
  for (const part of diffLines(before, after)) {
    for (const text of linesOf(part.value)) {
      if (part.added) rows.push({ type: "add", newNo: n++, text });
      else if (part.removed) rows.push({ type: "del", oldNo: o++, text });
      else rows.push({ type: "ctx", oldNo: o++, newNo: n++, text });
    }
  }
  return rows;
}

/** يطوي الأسطر غير المتغيرة البعيدة عن التعديل، إلا المطويات اللي فتحها المستخدم */
export function foldRows(rows: readonly DiffRow[], opened: ReadonlySet<number> = new Set()): DiffItem[] {
  const near = new Array<boolean>(rows.length).fill(false);
  let changed = false;
  rows.forEach((r, i) => {
    if (r.type === "ctx") return;
    changed = true;
    for (let j = Math.max(0, i - CONTEXT); j <= Math.min(rows.length - 1, i + CONTEXT); j++) near[j] = true;
  });
  if (!changed) return [];
  const out: DiffItem[] = [];
  for (let i = 0; i < rows.length; ) {
    if (near[i]) {
      out.push(rows[i++]!);
      continue;
    }
    let end = i;
    while (end < rows.length && !near[end]) end++;
    if (opened.has(i)) out.push(...rows.slice(i, end));
    else out.push({ type: "gap", at: i, count: end - i });
    i = end;
  }
  return out;
}

/** جنب بعض: المحذوف يقابل المضاف اللي بعده، والزايد من أي جهة يقابله فراغ */
export function splitItems(items: readonly DiffItem[]): SplitItem[] {
  const out: SplitItem[] = [];
  let left: DiffRow[] = [];
  let right: DiffRow[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(left.length, right.length); i++) out.push({ type: "pair", ...(left[i] ? { left: left[i]! } : {}), ...(right[i] ? { right: right[i]! } : {}) });
    left = [];
    right = [];
  };
  for (const item of items) {
    if (item.type === "del") {
      if (right.length) flush();
      left.push(item);
    } else if (item.type === "add") right.push(item);
    else {
      flush();
      out.push(item.type === "gap" ? item : { type: "pair", left: item, right: item });
    }
  }
  flush();
  return out;
}

export const gapLabel = (count: number) => tx(`${count} سطر بدون تغيير`, `${count} unchanged ${count === 1 ? "line" : "lines"}`);

/** عدد الأسطر المضافة والمحذوفة */
export function diffCounts(before: string, after: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const part of diffLines(before, after)) {
    const n = linesOf(part.value).length;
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
  return foldRows(diffRows(before, after))
    .map((r) => (r.type === "gap" ? `⋯ ${gapLabel(r.count)}` : `${r.type === "add" ? "+" : r.type === "del" ? "-" : " "} ${r.text}`))
    .join("\n");
}

export const sameSpot = (a: Pick<LineNote, "path" | "side" | "line">, b: Pick<LineNote, "path" | "side" | "line">) => a.path === b.path && a.side === b.side && a.line === b.line;

/** يضيف الملاحظة أو يعدّلها، والنص الفاضي يحذفها */
export function putNote(notes: readonly LineNote[], note: LineNote): LineNote[] {
  const rest = notes.filter((n) => !sameSpot(n, note));
  return note.text.trim() ? [...rest, { ...note, text: note.text.trim() }] : rest;
}

/** سور أطول من أي سلسلة ` في السطر، عشان الكود ما يكسر الرسالة */
const fenced = (code: string) => {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${code}\n${fence}`;
};

/** رسالة وحدة للوكيل فيها كل الملاحظات، مرتبة بالملف ثم السطر */
export function notesMessage(notes: readonly LineNote[]): string {
  const sorted = [...notes].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  const head = tx("راجعت تعديلاتك، وهذي ملاحظاتي على الأسطر. عالجها كلها:", "I reviewed your changes. These are my line comments; please address all of them:");
  const items = sorted.map((n, i) => {
    const where = n.side === "old" ? tx(`السطر المحذوف ${n.line}`, `removed line ${n.line}`) : tx(`سطر ${n.line}`, `line ${n.line}`);
    return `${i + 1}. ${n.path} (${where})\n${fenced(n.code)}\n${n.text}`;
  });
  return [head, ...items].join("\n\n");
}
