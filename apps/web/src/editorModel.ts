import type { FsEntry, FsRoot, GitMark, SessionInfo } from "@seework/shared";
import { isBusy } from "./sessionUi";

/**
 * منطق المحرر بدون React (يُختبر لوحده): أحجام اللوحات، تغيير الحجم في RTL، شجرة المستكشف مع المحذوف،
 * لغة الملف، ونهايات الأسطر.
 */

// ---------------------------------------------------------------- اللوحات

export interface PanelSizes {
  /** عرض المستكشف (بداية السطر) */
  explorer: number;
  /** عرض لوحة الوكلاء (نهاية السطر) */
  agents: number;
  /** ارتفاع اللوحة السفلية */
  bottom: number;
  bottomOpen: boolean;
  /** المستكشف ولوحة الوكلاء: مفتوحة أو مطوية لشريط رفيع */
  explorerOpen: boolean;
  agentsOpen: boolean;
}

/** أقل عرض للمحرر نفسه: اللوحتان الجانبيتان تنكمشان قبله */
export const MIN_EDITOR_WIDTH = 420;

export const LAYOUT_KEY = "seework.editor.layout";
export const DEFAULT_SIZES: PanelSizes = { explorer: 240, agents: 360, bottom: 220, bottomOpen: false, explorerOpen: true, agentsOpen: true };
export const LIMITS = { explorer: { min: 160, max: 600 }, agents: { min: 200, max: 640 }, bottom: { min: 100, max: 700 } } as const;

const clamp = (n: number, r: { min: number; max: number }) => Math.round(Math.min(r.max, Math.max(r.min, n)));

/** أحجام محفوظة (JSON) أو الافتراضي؛ أي قيمة تالفة ترجع لافتراضيها */
export function loadSizes(raw: string | null): PanelSizes {
  let v: Partial<Record<keyof PanelSizes, unknown>> = {};
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") v = parsed;
  } catch {
    /* تالف: الافتراضي */
  }
  const num = (k: "explorer" | "agents" | "bottom") => (typeof v[k] === "number" && Number.isFinite(v[k]) ? clamp(v[k] as number, LIMITS[k]) : DEFAULT_SIZES[k]);
  return { explorer: num("explorer"), agents: num("agents"), bottom: num("bottom"), bottomOpen: v.bottomOpen === true, explorerOpen: v.explorerOpen !== false, agentsOpen: v.agentsOpen !== false };
}

/**
 * الحجم الجديد للوحة جانبية بعد سحب الفاصل dx بكسل (فيزيائي، يمين موجب).
 * لوحة بداية السطر تكبر لما يتحرك الفاصل باتجاه النهاية: يمين في LTR ويسار في RTL. لوحة النهاية بالعكس.
 */
export function resizeInline(start: number, dx: number, side: "start" | "end", rtl: boolean, limits: { min: number; max: number }): number {
  const towardEnd = rtl ? -dx : dx;
  return clamp(side === "start" ? start + towardEnd : start - towardEnd, limits);
}

/** اللوحة السفلية تكبر لما يطلع الفاصل لفوق (dy سالب) */
export const resizeBottom = (start: number, dy: number) => clamp(start - dy, LIMITS.bottom);

// ---------------------------------------------------------------- الجذر

export const rootKey = (r: FsRoot) => (r.kind === "project" ? `p:${r.path}` : r.kind === "merge" ? `m:${r.sessionId}` : `s:${r.sessionId}`);

export function parseRootKey(k: string | null): FsRoot | null {
  if (!k) return null;
  if (k.startsWith("p:") && k.length > 2) return { kind: "project", path: k.slice(2) };
  if (k.startsWith("s:") && k.length > 2) return { kind: "session", sessionId: k.slice(2) };
  if (k.startsWith("m:") && k.length > 2) return { kind: "merge", sessionId: k.slice(2) };
  return null;
}

/** نسخة الجلسة للقراءة فقط: أي جلسة على نفس النسخة وكيلها شغّال أو فيها دمج/حذف (الخادم يفرضه؛ هذا للعرض) */
export function rootReadOnly(root: FsRoot | null, sessions: SessionInfo[]): boolean {
  if (!root || root.kind !== "session") return false;
  const wt = sessions.find((s) => s.id === root.sessionId)?.workspace.worktreePath;
  if (!wt) return false;
  return sessions.some((s) => s.workspace.worktreePath === wt && (isBusy(s.status) || !!s.workspaceOp));
}

// ---------------------------------------------------------------- الشجرة

export interface TreeEntry {
  name: string;
  /** مسار نسبي للجذر بشرطة / */
  path: string;
  dir: boolean;
  mark?: GitMark;
  /** محذوف (موجود في git، مو على القرص): يُعرض مشطوباً وما ينفتح */
  deleted?: boolean;
}

export const joinPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/**
 * عناصر مجلد للعرض: اللي على القرص مع علاماتها، ومعها المحذوف من git في هذا المجلد
 * (ملف محذوف مباشرة فيه، أو مجلد كل اللي فيه محذوف فما عاد موجوداً).
 */
export function treeChildren(dir: string, entries: FsEntry[], marks: Record<string, GitMark>): TreeEntry[] {
  const out: TreeEntry[] = entries.map((e) => {
    const path = joinPath(dir, e.name);
    const mark = e.dir ? undefined : marks[path];
    return { name: e.name, path, dir: e.dir, ...(mark ? { mark } : {}) };
  });
  const have = new Set(entries.map((e) => e.name));
  const prefix = dir ? `${dir}/` : "";
  for (const [p, mark] of Object.entries(marks)) {
    if (mark !== "deleted" || !p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length);
    const slash = rest.indexOf("/");
    const name = slash < 0 ? rest : rest.slice(0, slash);
    if (!name || have.has(name)) continue;
    have.add(name);
    out.push(slash < 0 ? { name, path: p, dir: false, mark: "deleted", deleted: true } : { name, path: joinPath(dir, name), dir: true, deleted: true });
  }
  return out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
}

/** كل مجلد فيه تغيير بأي عمق (نقطة بجانبه في المستكشف) */
export function changedDirs(marks: Record<string, GitMark>): Set<string> {
  const dirs = new Set<string>();
  for (const p of Object.keys(marks)) {
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  return dirs;
}

export const MARK_LETTER: Record<GitMark, string> = { added: "A", modified: "M", deleted: "D", untracked: "U" };
export const MARK_LABEL: Record<GitMark, string> = { added: "مضاف", modified: "معدّل", deleted: "محذوف", untracked: "غير متتبَّع" };

// ---------------------------------------------------------------- الملفات

export type LangId = "javascript" | "jsx" | "typescript" | "tsx" | "json" | "css" | "html" | "markdown" | "python";

const EXT_LANG: Record<string, LangId> = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  json: "json",
  jsonc: "json",
  css: "css",
  scss: "css",
  html: "html",
  htm: "html",
  vue: "html",
  svg: "html",
  xml: "html",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  py: "python",
  pyw: "python",
};

/** لغة الملف من امتداده (null = نص عادي) */
export function languageFor(path: string): LangId | null {
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return EXT_LANG[name.slice(dot + 1).toLowerCase()] ?? null;
}

export type Eol = "\n" | "\r\n";

/** نهاية الأسطر الغالبة في الملف (المحرر يشتغل بـ \n داخلياً، ونرجّعها عند الحفظ) */
export function detectEol(text: string): Eol {
  const crlf = text.split("\r\n").length - 1;
  const lf = text.split("\n").length - 1 - crlf;
  return crlf > lf ? "\r\n" : "\n";
}

/** النص كما ينحفظ على القرص */
export const toDisk = (text: string, eol: Eol) => (eol === "\r\n" ? text.replace(/\r?\n/g, "\r\n") : text);

export const baseName = (p: string) => p.split("/").pop() ?? p;

/** عدد التبويبات اللي فيها تعديلات ما انحفظت */
export const unsavedCount = (tabs: readonly { dirty: boolean }[]) => tabs.filter((t) => t.dirty).length;

/**
 * تحذير قبل إغلاق النافذة أو التطبيق (beforeunload، وElectron يمرّره لنفس الحدث) لو في تبويب فيه تعديلات غير محفوظة.
 * يقرأ العدد لحظة الإغلاق (مو لحظة التركيب) فما يفوته تعديل جاء بعدها. يرجع دالة الإزالة.
 */
export function installCloseGuard(unsaved: () => number, target: Pick<Window, "addEventListener" | "removeEventListener">): () => void {
  const warn = (e: BeforeUnloadEvent) => {
    if (unsaved() <= 0) return;
    e.preventDefault();
    e.returnValue = ""; // المتصفحات القديمة وElectron يحتاجونها لعرض التأكيد
  };
  target.addEventListener("beforeunload", warn);
  return () => target.removeEventListener("beforeunload", warn);
}
