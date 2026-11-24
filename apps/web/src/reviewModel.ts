import { diffLines } from "diff";
import { CHECK_STATE_LABEL, sharedFiles, type ChangedFile, type CheckSummary, type Engine, type ReviewPeer } from "@seework/shared";

/** علامة نوع التغيير في قائمة الملفات */
export const CHANGE_MARK: Record<ChangedFile["status"], "A" | "M" | "D"> = { added: "A", modified: "M", deleted: "D" };
export const CHANGE_NAME: Record<ChangedFile["status"], string> = { added: "جديد", modified: "معدّل", deleted: "محذوف" };

/** صف في قائمة ملفات المراجعة: ملف من الجلسة المختارة أو من جلسة ثانية نشطة في نفس المشروع */
export interface FileEntry {
  path: string;
  status: ChangedFile["status"];
  sessionId: string;
  engine: Engine;
  /** من الجلسة المختارة (له محتوى diff هنا) */
  own: boolean;
  /** كل الجلسات النشطة اللي غيّرت نفس الملف (لو أكثر من وحدة) */
  sessions: { sessionId: string; engine: Engine; status: ChangedFile["status"] }[];
}

/** نطاق القائمة: الجلسة المختارة، أو كل الجلسات النشطة، أو جلسات محرّك واحد */
export type FileScope = "session" | "all" | `engine:${Engine}`;
export type ChangeFilter = "all" | ChangedFile["status"];

/** صفوف القائمة: ملفات الجلسة أولاً ثم ملفات الجلسات الثانية، والمشترك معلّم بكل جلساته */
export function fileEntries(own: { sessionId: string; engine: Engine; files: readonly { path: string; status: ChangedFile["status"] }[] }, peers: readonly ReviewPeer[]): FileEntry[] {
  const shared = sharedFiles([own, ...peers]);
  const row = (path: string, status: ChangedFile["status"], sessionId: string, engine: Engine, isOwn: boolean): FileEntry => ({ path, status, sessionId, engine, own: isOwn, sessions: shared[path] ?? [] });
  return [...own.files.map((f) => row(f.path, f.status, own.sessionId, own.engine, true)), ...peers.flatMap((p) => p.files.map((f) => row(f.path, f.status, p.sessionId, p.engine, false)))];
}

export function filterEntries(list: readonly FileEntry[], scope: FileScope, change: ChangeFilter): FileEntry[] {
  return list.filter((f) => {
    if (change !== "all" && f.status !== change) return false;
    if (scope === "session") return f.own;
    if (scope === "all") return true;
    return f.engine === scope.slice("engine:".length);
  });
}

/** عدد الأسطر المضافة والمحذوفة */
export function lineCounts(before: string, after: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const part of diffLines(before, after)) {
    const n = part.value.replace(/\n$/, "").split("\n").length;
    if (part.added) added += n;
    else if (part.removed) removed += n;
  }
  return { added, removed };
}

export interface SideCell {
  no: number;
  text: string;
  type: "del" | "add" | "ctx";
}
/** صف في العرض الجانبي: القديم يسار والجديد يمين (الكود LTR دائماً)، أو فجوة أسطر بدون تغيير */
export type SideRow = { kind: "line"; left?: SideCell; right?: SideCell } | { kind: "gap"; count: number; rows: { kind: "line"; left?: SideCell; right?: SideCell }[] };

const CONTEXT = 3;

/** صفوف العرض الجانبي: المحذوف يقابل المضاف سطراً بسطر، والسياق البعيد عن التغيير ينطوي */
export function sideBySide(before: string, after: string): SideRow[] {
  const rows: { left?: SideCell; right?: SideCell }[] = [];
  let o = 1;
  let n = 1;
  let dels: SideCell[] = [];
  const flush = (adds: SideCell[] = []) => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) rows.push({ ...(dels[i] ? { left: dels[i] } : {}), ...(adds[i] ? { right: adds[i] } : {}) });
    dels = [];
  };
  for (const part of diffLines(before, after)) {
    const lines = part.value.replace(/\n$/, "").split("\n");
    if (part.removed) {
      flush();
      dels = lines.map((text) => ({ no: o++, text, type: "del" as const }));
    } else if (part.added) flush(lines.map((text) => ({ no: n++, text, type: "add" as const })));
    else {
      flush();
      for (const text of lines) rows.push({ left: { no: o++, text, type: "ctx" }, right: { no: n++, text, type: "ctx" } });
    }
  }
  flush();
  const changed = (r: (typeof rows)[number]) => r.left?.type !== "ctx" || r.right?.type !== "ctx";
  const near = rows.map(() => false);
  rows.forEach((r, i) => {
    if (!changed(r)) return;
    for (let j = Math.max(0, i - CONTEXT); j <= Math.min(rows.length - 1, i + CONTEXT); j++) near[j] = true;
  });
  const out: SideRow[] = [];
  let hidden: { kind: "line"; left?: SideCell; right?: SideCell }[] = [];
  rows.forEach((r, i) => {
    if (!near[i]) return void hidden.push({ kind: "line", ...r });
    if (hidden.length) out.push({ kind: "gap", count: hidden.length, rows: hidden });
    hidden = [];
    out.push({ kind: "line", ...r });
  });
  if (hidden.length && out.length) out.push({ kind: "gap", count: hidden.length, rows: hidden });
  return out;
}

/** سطر الفحوص في الشريط العلوي */
export function checksLine(s: CheckSummary): string {
  if (s.overall === "none") return "ما فيه فحوص للمشروع";
  const req = s.required.passed + s.required.failed + s.required.pending;
  const opt = s.optional.passed + s.optional.failed + s.optional.pending;
  const parts: string[] = [];
  if (req) parts.push(`الإلزامية ${s.required.passed}/${req} نجحت${s.required.failed ? ` · فشل ${s.required.failed}` : ""}${s.required.pending ? ` · ${CHECK_STATE_LABEL["never-run"]} ${s.required.pending}` : ""}`);
  if (opt) parts.push(`الاختيارية ${s.optional.passed}/${opt}${s.optional.failed ? ` · فشل ${s.optional.failed}` : ""}`);
  return parts.join(" — ");
}

export const OVERALL_TONE: Record<CheckSummary["overall"], string> = { passed: "tone-success", failed: "tone-danger", "needs-run": "tone-warning", none: "tone-neutral" };
export const OVERALL_LABEL: Record<CheckSummary["overall"], string> = { passed: "الفحوص الإلزامية نجحت", failed: "فحص إلزامي فشل", "needs-run": "يحتاج تشغيل", none: "بدون فحوص" };

/** مدة مقروءة: 850ms، 4.2s، 3m 05s */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  return `${m}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`;
}

/** يحفظ نصاً كملف عند المستخدم (تنزيل patch) */
export function downloadText(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/x-diff;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** مجموعات شريط المراجعة بالترتيب */
export type RailGroup = "pending" | "changes" | "approved" | "done";
export const RAIL_GROUPS: readonly RailGroup[] = ["pending", "changes", "approved", "done"];
export const RAIL_GROUP_LABEL: Record<RailGroup, string> = { pending: "تنتظر المراجعة", changes: "تحتاج تعديل", approved: "معتمدة", done: "مدموجة أو PR" };

/** مجموعة الجلسة في الشريط: المدموجة (أو اللي انفتح لها PR) أولاً، ثم حالة القرار على الـ diff الحالي */
export function railGroup(s: { workspace?: { state?: string } }, rv?: { status: string; merged?: unknown; pr?: unknown }): RailGroup {
  if (s.workspace?.state === "merged" || s.workspace?.state === "cleaned" || rv?.merged || rv?.pr) return "done";
  if (rv?.status === "approved") return "approved";
  if (rv?.status === "changes-requested" || rv?.status === "rejected") return "changes";
  return "pending";
}

/** مجموع +/− لملفات الجلسة (الثنائي والكبير ما ينحسب) */
export function totals(files: readonly { before: string; after: string; binary?: boolean; truncated?: boolean }[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const f of files) {
    if (f.binary || f.truncated) continue;
    const c = lineCounts(f.before, f.after);
    added += c.added;
    removed += c.removed;
  }
  return { added, removed };
}

/** بصمة قصيرة لـ diff ملف (نوع التغيير والمحتوى قبل وبعد): «شوهد» يرجع لما تتغيّر */
export function fileHash(f: { status: string; before: string; after: string; binary?: boolean }): string {
  let h = 5381;
  const feed = (t: string) => {
    for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
    h = ((h << 5) + h + 0x1f) | 0;
  };
  feed(f.status);
  feed(f.binary ? "bin" : "");
  feed(f.before);
  feed(f.after);
  return `${(h >>> 0).toString(36)}.${f.before.length}.${f.after.length}`;
}

/** «شوهد» المحفوظ لجلسة: المسار ← بصمة الـ diff وقت التعليم */
export type ViewedMap = Record<string, string>;
export const viewedKey = (sessionId: string) => `seework.review.viewed.${sessionId}`;
export function parseViewed(raw: string | null): ViewedMap {
  try {
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return {};
  }
}

/** اسم الملف ومجلده (المسار بفواصل /) */
export function splitPath(path: string): { base: string; dir: string } {
  const i = path.lastIndexOf("/");
  return i < 0 ? { base: path, dir: "" } : { base: path.slice(i + 1), dir: path.slice(0, i) };
}
