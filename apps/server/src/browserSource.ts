import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isSensitivePath, MAX_SOURCE_CHARS, type BrowserElement, type SourceMatch } from "@seework/shared";
import { git } from "./git.js";

/**
 * «افتح الكود» في بطاقة العنصر: وين مكتوب العنصر في مشروع المحادثة، وقراءة ملفه وحفظ تعديل المستخدم.
 * وصف العنصر من الصفحة، فهو دليل للبحث بس: ما ينفتح ولا ينكتب إلا ملف داخل مجلد المحادثة، ومن النتائج اللي طلعناها.
 */

const CODE = /\.(?:html?|jsx?|tsx?|mjs|cjs|vue|svelte|astro|php|erb|ejs|hbs|twig|liquid|njk|pug|mdx?|json)$/i;
const STYLES = /\.(?:css|html?)$/i;
const SKIP_DIR = /^(?:node_modules|dist|build|out|coverage|vendor|target|\..*)$/i;
const SKIP_FILE = /(?:\.min\.|(?:^|\/)(?:package-lock|composer|tsconfig[^/]*)\.json$|\.(?:test|spec|stories|d)\.)/i;
const MAX_FILES = 6000;
const MAX_BYTES = MAX_SOURCE_CHARS;
const MAX_MATCHES = 5;
const GIT_MS = 10_000;

const slashes = (p: string) => p.replaceAll("\\", "/");

/** ملفات المشروع: من git (بدون المتجاهَل)، أو من المجلد نفسه */
async function projectFiles(root: string, kind = CODE): Promise<string[]> {
  return (await listFiles(root)).filter((f) => kind.test(f) && !SKIP_FILE.test(f) && !isSensitivePath(f) && !f.split("/").some((part) => SKIP_DIR.test(part))).slice(0, MAX_FILES);
}

async function listFiles(root: string): Promise<string[]> {
  const r = await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, timeoutMs: GIT_MS, allowFail: true }).catch(() => null);
  const listed = r && r.code === 0 ? r.stdout.toString("utf8").split("\0").filter(Boolean) : [];
  return listed.length ? listed : walk(root);
}

async function walk(root: string): Promise<string[]> {
  const out: string[] = [];
  const queue = [""];
  while (queue.length && out.length < MAX_FILES) {
    const dir = queue.shift()!;
    const items = await readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []);
    for (const i of items) {
      const rel = dir ? `${dir}/${i.name}` : i.name;
      // الروابط ما نتبعها
      if (i.isDirectory() && !SKIP_DIR.test(i.name) && rel.split("/").length < 10) queue.push(rel);
      else if (i.isFile()) out.push(rel);
    }
  }
  return out;
}

/** «src/Form.tsx:42» أو «C:\x\Form.tsx:42:7» أو رابط من خادم التطوير ← مسار وسطر */
export function parseSource(source: string): { file: string; line?: number } | null {
  const m = /^(.+?)(?::(\d+))?(?::\d+)?$/.exec(source.trim());
  if (!m) return null;
  let file = slashes(m[1]!).replace(/^(?:webpack:\/\/[^/]*\/|file:\/\/\/?|https?:\/\/[^/]+\/)/i, "").replace(/[?#].*$/, "").replace(/^(?:\.\/)+/, "");
  if (file.startsWith("@fs/")) file = file.slice(4);
  return file ? { file, ...(m[2] ? { line: Number(m[2]) } : {}) } : null;
}

/** ملفات من نوع محدد، بدون الاختبارات والمولّدة؛ all = حتى ملفات الإعداد اللي ينتخطاها البحث */
export async function codeFiles(root: string, kind: RegExp, all = false): Promise<string[]> {
  return all ? (await listFiles(root)).filter((f) => kind.test(f) && !f.split("/").some((part) => SKIP_DIR.test(part))) : projectFiles(root, kind);
}

/** نص ملف داخل المجلد؛ null = برّاه أو حساس أو كبير أو مو نص */
export async function readInside(root: string, rel: string): Promise<string | null> {
  const full = inside(root, rel);
  if (!full) return null;
  try {
    if (statSync(full).size > MAX_BYTES) return null;
    const text = await readFile(full, "utf8");
    return text.includes("\0") ? null : text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  } catch {
    return null;
  }
}

/** المسار المذكور ← ملف من القائمة: نفسه، أو نسبي لمجلد المشروع أو أصله (النسخة تاخذ مكان الأصل)، أو ينتهي به */
function known(files: readonly string[], file: string, roots: readonly string[]): string[] {
  const low = file.toLowerCase();
  for (const root of roots) {
    const base = `${slashes(root).replace(/\/+$/, "").toLowerCase()}/`;
    if (low.startsWith(base)) return files.filter((f) => f.toLowerCase() === low.slice(base.length));
  }
  // مسار على القرص برّا المشروع. اللي يبدأ بـ / ممكن يكون من جذر الخادم (/src/App.tsx)
  if (/^[a-z]:/i.test(file)) return [];
  const rel = low.replace(/^\/+/, "");
  const same = files.filter((f) => f.toLowerCase() === rel);
  return same.length ? same : files.filter((f) => f.toLowerCase().endsWith(`/${rel}`));
}

interface Clue {
  text: string;
  weight: number;
}

/** أشياء في وسم العنصر غالباً مكتوبة في الكود كما هي */
function clues(el: BrowserElement): Clue[] {
  const attr = (name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(el.html)?.[1]?.trim() ?? "";
  const out: Clue[] = [];
  const add = (text: string, weight: number) => text.length > 1 && !out.some((c) => c.text === text) && out.push({ text, weight });
  for (const name of ["id", "data-testid"]) {
    const v = attr(name);
    if (v && !/["'<>]/.test(v)) add(v, v.length > 3 ? 6 : 4);
  }
  for (const name of ["placeholder", "aria-label", "title", "alt", "href", "src", "name"]) add(attr(name), 4);
  const cls = attr("class");
  if (cls.includes(" ")) add(cls, 6);
  for (const c of cls.split(/\s+/)) if (c.length > 3) add(c, 2);
  // النص المقصوص ما نلقاه كامل
  if (el.text && el.text.length <= 80) add(el.text, 5);
  return out;
}

/** أحسن سطر في الملف: مجموع الأدلة فيه وفي سطرين بعده (الوسم ممكن يتوزع على أسطر) */
export function bestLine(text: string, wanted: readonly Clue[], tag: string): { line: number; score: number } {
  const here = wanted.filter((c) => text.includes(c.text));
  let best = { line: 0, score: 0 };
  if (!here.length) return best;
  const rows = text.split("\n");
  const open = new RegExp(`<${tag.replace(/[^\w-]/g, "")}\\b`, "i");
  for (let i = 0; i < rows.length; i++) {
    if (!here.some((c) => rows[i]!.includes(c.text)) && !open.test(rows[i]!)) continue;
    const block = rows.slice(i, i + 3).join("\n");
    let score = here.reduce((n, c) => n + (block.includes(c.text) ? c.weight : 0), 0);
    if (score && open.test(rows[i]!)) score += 2;
    if (score > best.score) best = { line: i + 1, score };
  }
  return best;
}

const MIN_SCORE = 4;

/** أماكن العنصر في المشروع، الأرجح أول. original = مجلد المشروع لو المحادثة في نسخة منه */
export async function findSource(root: string, el: BrowserElement, original?: string): Promise<SourceMatch[]> {
  const files = await projectFiles(root);
  const wanted = clues(el);
  const load = async (f: string) => {
    const full = inside(root, f);
    if (!full || statSync(full).size > MAX_BYTES) return "";
    return readFile(full, "utf8").catch(() => "");
  };
  const src = el.source ? parseSource(el.source) : null;
  const direct = src ? known(files, src.file, [root, ...(original ? [original] : [])]) : [];
  if (direct.length) {
    const out: SourceMatch[] = [];
    for (const file of direct.slice(0, MAX_MATCHES)) out.push({ file, line: src!.line ?? (bestLine(await load(file), wanted, el.tag).line || 1) });
    return out;
  }
  if (!wanted.length) return [];
  const names = new Set(el.components.map((c) => c.toLowerCase()));
  const scored: (SourceMatch & { score: number })[] = [];
  for (let i = 0; i < files.length; i += 40) {
    const batch = files.slice(i, i + 40);
    const texts = await Promise.all(batch.map(load));
    batch.forEach((file, k) => {
      const { line, score } = bestLine(texts[k]!, wanted, el.tag);
      if (score < MIN_SCORE) return;
      const base = path.posix.basename(file).replace(/\.[^.]+$/, "").toLowerCase();
      scored.push({ file, line, score: score + (names.has(base) ? 4 : 0) - (file.endsWith(".json") ? 1 : 0) });
    });
  }
  scored.sort((a, b) => b.score - a.score || a.file.length - b.file.length);
  // بعيد عن الأرجح = تشابه، مو احتمال
  return scored.filter((s) => s.score >= scored[0]!.score / 2).slice(0, MAX_MATCHES).map(({ file, line }) => ({ file, line }));
}

/** المسار الحقيقي لملف داخل المجلد؛ null = برّاه أو مو ملف أو حساس */
function inside(root: string, rel: string): string | null {
  try {
    if (path.isAbsolute(rel) || isSensitivePath(rel)) return null;
    const base = realpathSync.native(root);
    const full = realpathSync.native(path.join(base, rel));
    const back = path.relative(base, full);
    if (!back || back.startsWith("..") || path.isAbsolute(back) || /(^|[\\/])\.git([\\/]|$)/i.test(back) || isSensitivePath(back)) return null;
    return statSync(full).isFile() ? full : null;
  } catch {
    return null;
  }
}

const hashOf = (b: Buffer) => createHash("sha256").update(b).digest("hex");

interface Loaded {
  full: string;
  /** بدون BOM، ونهايات الأسطر \n */
  text: string;
  hash: string;
  bom: boolean;
  crlf: boolean;
}

async function load(root: string, rel: string): Promise<Loaded> {
  const full = inside(root, rel);
  if (!full) throw new Error("لا يمكن فتح هذا الملف.");
  // الحد بالأحرف تحت؛ هنا ما نقرأ ملفاً ضخماً كله عشان نرفضه
  if (statSync(full).size > MAX_SOURCE_CHARS * 4) throw new Error("الملف أكبر من أن يفتحه هذا المحرر. افتحه في محررك.");
  const bytes = await readFile(full);
  const raw = bytes.toString("utf8");
  if (raw.length > MAX_SOURCE_CHARS) throw new Error("الملف أكبر من أن يفتحه هذا المحرر. افتحه في محررك.");
  const crlf = raw.includes("\r\n");
  // ترميز ثاني أو نهايات أسطر مخلوطة: الحفظ بيغيّر أسطر ما لمسها المستخدم
  if (!Buffer.from(raw, "utf8").equals(bytes) || raw.includes("\0") || /\r(?!\n)/.test(raw) || (crlf && /(^|[^\r])\n/.test(raw))) throw new Error("لا يمكن تعديل ترميز هذا الملف من هنا. افتحه في محررك.");
  const bom = raw.startsWith("\uFEFF");
  return { full, text: (bom ? raw.slice(1) : raw).replaceAll("\r\n", "\n"), hash: hashOf(bytes), bom, crlf };
}

export const loadSource = (root: string, rel: string): Promise<{ text: string; hash: string }> => load(root, rel);

/** ملفات CSS وصفحات HTML في المشروع بنصوصها، للبحث عن قاعدة. اللي ما ينقرأ أو كبير ينتخطى */
export async function projectStyles(root: string): Promise<{ file: string; text: string }[]> {
  const files = await projectFiles(root, STYLES);
  const out: { file: string; text: string }[] = [];
  for (let i = 0; i < files.length; i += 40)
    out.push(...(await Promise.all(files.slice(i, i + 40).map(async (file) => ({ file, text: (await load(root, file).catch(() => null))?.text ?? "" })))).filter((f) => f.text));
  return out;
}

export async function openSource(root: string, rel: string): Promise<{ text: string; hash: string }> {
  const { text, hash } = await load(root, rel);
  return { text, hash };
}

/** حفظ واحد لكل ملف في نفس الوقت: اثنين مع بعض يقرون نفس البصمة، فواحد يكتب فوق الثاني */
const writing = new Map<string, Promise<unknown>>();

/** يحفظ ويرجّع البصمة الجديدة. الملف تغيّر من وقت ما انفتح (الوكيل عدّله مثلاً): ما نكتب فوقه */
export async function saveSource(root: string, rel: string, hash: string, text: string): Promise<string> {
  const key = inside(root, rel) ?? rel;
  const run = (writing.get(key) ?? Promise.resolve()).then(() => write(root, rel, hash, text));
  const last = run.catch(() => {});
  writing.set(key, last);
  try {
    return await run;
  } finally {
    if (writing.get(key) === last) writing.delete(key);
  }
}

async function write(root: string, rel: string, hash: string, text: string): Promise<string> {
  const now = await load(root, rel);
  if (now.hash !== hash) throw new Error("تغيّر الملف بعد أن فتحته. انسخ تعديلك وافتحه من جديد.");
  const lf = text.replaceAll("\r\n", "\n");
  const body = (now.bom ? "\uFEFF" : "") + (now.crlf ? lf.replaceAll("\n", "\r\n") : lf);
  // نفس حد الفتح، وإلا ينحفظ وما ينفتح مرة ثانية
  if (body.length > MAX_SOURCE_CHARS) throw new Error("الملف أكبر من أن يفتحه هذا المحرر. افتحه في محررك.");
  const bytes = Buffer.from(body, "utf8");
  await writeFile(now.full, bytes);
  return hashOf(bytes);
}
