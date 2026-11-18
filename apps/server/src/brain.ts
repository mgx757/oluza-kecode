import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { BRAIN_INJECT_MAX_BYTES, BRAIN_MAX_BYTES, BRAIN_MAX_DOCS, BRAIN_MAX_TITLE, type BrainApplied, type BrainBudget, type BrainDoc, type BrainScope } from "@kecode/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { scope as logScope } from "./log.js";

/**
 * عقل المشروع: وثائق markdown (عنوان + محتوى) تنضاف لتعليمات كل جلسة جديدة.
 *   <مجلد البيانات>/brain/global.json            القواعد العامة (كل المشاريع)
 *   <مجلد البيانات>/brain/projects/<بصمة>.json   وثائق مشروع واحد (بصمة مسار المجلد)
 *   <مجلد البيانات>/brain/activity.jsonl         أحداث التغيير (تخزين فقط؛ صفحة النشاط في مرحلة لاحقة)
 * خارج المستودع عمداً: الحفظ داخله يوسّخ شجرة العمل.
 * الحدود (50 وثيقة، 100 كيلوبايت) لكل مخزن على حدة.
 */

const log = logScope("project");

export class BrainError extends Error {}

export const brainDir = () => path.join(userDataDir(), "brain");

const sha32 = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);

/** بصمة المسار (ويندوز غير حساس لحالة الحروف): مفتاح المجلدات غير git، ومفتاح المخازن القديمة قبل الهجرة */
export function pathKey(dir: string): string {
  const norm = path.resolve(dir);
  return sha32(process.platform === "win32" ? norm.toLowerCase() : norm);
}

type GitRunner = (dir: string) => string;
const defaultGit: GitRunner = (dir) => execFileSync("git", ["-C", dir, "rev-list", "--max-parents=0", "HEAD"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
let runGit: GitRunner = defaultGit;
/** للاختبارات فقط: يستبدل تشغيل git (بدون وسيط = الأصلي) ويفرّغ الذاكرة */
export function setGitRunnerForTests(fn?: GitRunner) {
  runGit = fn ?? defaultGit;
  keyCache.clear();
}

/** مفاتيح المشاريع (مسار مُحلَّل → مفتاح) طوال عمر الخادم: النجاح و«مو مستودع git» (نهائي)؛ المهلة وغيرها ما تنخزّن */
const keyCache = new Map<string, string>();

/** «مو مستودع git» نتيجة نهائية (بخلاف المهلة أو مستودع بدون commit) */
const notARepo = (err: unknown) => {
  const e = err as { stderr?: unknown; message?: unknown } | null;
  return /not a git repository/i.test(`${e?.stderr ?? ""} ${e?.message ?? ""}`);
};

/** نتيجة git: أول commit، أو null؛ definitive = النتيجة نهائية وتنخزّن */
function probeRoot(dir: string): { root: string | null; definitive: boolean } {
  try {
    const out = runGit(path.resolve(dir));
    const first = out.split(/\r?\n/)[0]?.trim().toLowerCase() ?? "";
    return /^[0-9a-f]{40,64}$/.test(first) ? { root: first, definitive: true } : { root: null, definitive: false };
  } catch (err) {
    return { root: null, definitive: notARepo(err) };
  }
}

/** أول سطر من git rev-list --max-parents=0 HEAD (أول commit في المستودع)، أو null لو المجلد مو مستودع أو بدون commit */
export function gitRootCommit(dir: string): string | null {
  return probeRoot(dir).root;
}

/**
 * هوية المشروع: أول commit في المستودع (نفس المفتاح لنسخ الجلسات worktree ولنقل المجلد أو إعادة تسميته)،
 * وإلا بصمة مسار المجلد. يُخزَّن لكل مسار طوال عمر الخادم: النجاح، و«مو مستودع git» (نهائي).
 * المهلة أو مستودع بدون commit ما نخزّنه: مفتاح المسار لهذي المرة فقط (ممكن ينجح في المرة الجاية).
 */
export function projectKey(dir: string): string {
  const resolved = path.resolve(dir);
  const cacheKey = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  const hit = keyCache.get(cacheKey);
  if (hit) return hit;
  const { root, definitive } = probeRoot(resolved);
  const key = root ? sha32("git:" + root) : pathKey(resolved);
  if (definitive) keyCache.set(cacheKey, key);
  return key;
}

function storeFile(scope: BrainScope, dir?: string): string {
  if (scope === "global") return path.join(brainDir(), "global.json");
  if (!dir) throw new BrainError("مسار المشروع مطلوب.");
  return projectFile(dir);
}

/** ملف المشروع. أول تحميل بعد الترقية: مخزن قديم بمفتاح المسار ينتقل لمفتاح المستودع (لو الجديد ما وُجد) */
function projectFile(dir: string): string {
  const key = projectKey(dir);
  const file = path.join(brainDir(), "projects", `${key}.json`);
  const legacyKey = pathKey(dir);
  if (key !== legacyKey && !existsSync(file)) {
    const legacy = path.join(brainDir(), "projects", `${legacyKey}.json`);
    if (existsSync(legacy)) {
      try {
        mkdirSync(path.dirname(file), { recursive: true });
        renameSync(legacy, file);
        log.info("نُقل عقل المشروع من مفتاح المسار إلى مفتاح المستودع");
      } catch (err) {
        log.warn("تعذّر نقل عقل المشروع للمفتاح الجديد", { data: { reason: (err as Error).message } });
      }
    }
  }
  return file;
}

const bytesOf = (docs: BrainDoc[]) => docs.reduce((n, d) => n + Buffer.byteLength(d.title) + Buffer.byteLength(d.content), 0);

/** يتحقق من القائمة ويرجّعها منظّفة؛ يرمي BrainError عربي لو تعدّت الحدود أو الشكل غلط */
export function validateDocs(input: unknown): BrainDoc[] {
  if (!Array.isArray(input)) throw new BrainError("صيغة الوثائق غير صالحة.");
  if (input.length > BRAIN_MAX_DOCS) throw new BrainError(`الحد الأقصى ${BRAIN_MAX_DOCS} وثيقة.`);
  const ids = new Set<string>();
  const docs = input.map((d): BrainDoc => {
    if (!d || typeof d !== "object" || typeof d.title !== "string" || typeof d.content !== "string") throw new BrainError("صيغة الوثائق غير صالحة.");
    const title = d.title.trim();
    if (!title) throw new BrainError("عنوان الوثيقة مطلوب.");
    if (title.length > BRAIN_MAX_TITLE) throw new BrainError(`عنوان الوثيقة أطول من ${BRAIN_MAX_TITLE} حرف.`);
    let id = typeof d.id === "string" && /^[\w-]{1,64}$/.test(d.id) ? d.id : randomUUID();
    if (ids.has(id)) id = randomUUID();
    ids.add(id);
    return { id, title, content: d.content, updatedAt: typeof d.updatedAt === "number" ? d.updatedAt : Date.now() };
  });
  if (bytesOf(docs) > BRAIN_MAX_BYTES) throw new BrainError(`حجم الوثائق يتعدى ${BRAIN_MAX_BYTES / 1024} كيلوبايت.`);
  return docs;
}

/** ملف مفقود أو تالف = قائمة فاضية (ما نمنع الجلسات بسبب عقل تالف) */
export function readDocs(scope: BrainScope, dir?: string): BrainDoc[] {
  const file = storeFile(scope, dir);
  try {
    return validateDocs(JSON.parse(readFileSync(file, "utf8"))?.docs);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- حدث التغيير (للنشاط)

export interface BrainChange {
  at: number;
  scope: BrainScope;
  /** بصمة المشروع (للعامة: بدونها) */
  project?: string;
  added: string[];
  removed: string[];
  changed: string[];
}

type Listener = (c: BrainChange) => void;
const listeners = new Set<Listener>();
/** اشتراك في أحداث تغيّر الوثائق؛ يرجّع دالة إلغاء */
export function onBrainChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

function diffDocs(before: BrainDoc[], after: BrainDoc[]) {
  const old = new Map(before.map((d) => [d.id, d]));
  const added: string[] = [];
  const changed: string[] = [];
  for (const d of after) {
    const o = old.get(d.id);
    if (!o) added.push(d.title);
    else if (o.title !== d.title || o.content !== d.content) changed.push(d.title);
    old.delete(d.id);
  }
  return { added, changed, removed: [...old.values()].map((d) => d.title) };
}

/** يحفظ القائمة كاملة (تستبدل القديمة) ويرجّع المحفوظ. يبث BrainChange لو تغيّر شي (عناوين فقط، بدون المحتوى) */
export function saveDocs(scope: BrainScope, input: unknown, dir?: string): BrainDoc[] {
  const docs = validateDocs(input);
  const file = storeFile(scope, dir);
  const before = readDocs(scope, dir);
  const old = new Map(before.map((d) => [d.id, d]));
  // updatedAt يتحدّث للوثائق اللي تغيّرت فقط
  const saved = docs.map((d) => {
    const o = old.get(d.id);
    return { ...d, updatedAt: o && o.title === d.title && o.content === d.content ? o.updatedAt : Date.now() };
  });
  mkdirSync(path.dirname(file), { recursive: true });
  atomicWriteFileSync(file, JSON.stringify({ v: 1, docs: saved }, null, 2));
  const d = diffDocs(before, saved);
  if (d.added.length || d.removed.length || d.changed.length) {
    const change: BrainChange = { at: Date.now(), scope, ...(dir ? { project: projectKey(dir) } : {}), ...d };
    try {
      appendFileSync(path.join(brainDir(), "activity.jsonl"), JSON.stringify({ type: "brain-changed", ...change }) + "\n");
    } catch (err) {
      log.warn("تعذّر تسجيل حدث تغيّر العقل", { data: { reason: (err as Error).message } });
    }
    log.info("تغيّرت وثائق العقل", { data: { scope, added: d.added.length, removed: d.removed.length, changed: d.changed.length } });
    for (const fn of listeners) fn(change);
  }
  return saved;
}

// ---------------------------------------------------------------- الحقن والمعاينة

const byteLen = (s: string) => Buffer.byteLength(s);

/** الوثائق بترتيب الحقن: العامة أولاً ثم المشروع، بدون الفاضية */
function orderedDocs(projectDir: string): { doc: BrainDoc; source: BrainScope }[] {
  return [
    ...readDocs("global").map((doc) => ({ doc, source: "global" as const })),
    ...readDocs("project", projectDir).map((doc) => ({ doc, source: "project" as const })),
  ].filter(({ doc }) => doc.content.trim());
}

const docText = (doc: BrainDoc, source: BrainScope) => `## [${source === "global" ? "Global rule" : "Project doc"}] ${doc.title}\n\n${doc.content.trim()}`;

/**
 * الميزانية: سقف مشترك (عامة + مشروع) للمحقون. نمشي بالترتيب ونحقن الوثيقة كاملة طالما تدخل تحت السقف؛
 * أول وثيقة ما تدخل توقف الحقن، وهي وكل ما بعدها «مُسقَط» (ما نقفز لوثيقة أصغر: أولوية العامة ثم الترتيب).
 * الجلسة تبدأ دائماً؛ المسقَط يظهر في المعاينة بس.
 */
function selectInjected(projectDir: string) {
  const all = orderedDocs(projectDir);
  const included: typeof all = [];
  let used = 0;
  let cut = false;
  const dropped: typeof all = [];
  for (const item of all) {
    const size = byteLen(docText(item.doc, item.source));
    if (!cut && used + size <= BRAIN_INJECT_MAX_BYTES) {
      included.push(item);
      used += size;
    } else {
      cut = true;
      dropped.push(item);
    }
  }
  return { all, included, dropped };
}

const wrap = (body: string) => `# Kecode project brain\n\nThe user keeps these rules and notes for you. Global rules come first, then project docs. Follow them.\n\n${body}`;

/** النص المضاف لتعليمات النظام: كل وثيقة موسومة بمصدرها (لحد السقف)؛ null لو ما فيه شي */
export function buildBrainPrompt(projectDir: string): string | null {
  const { included } = selectInjected(projectDir);
  if (!included.length) return null;
  return wrap(included.map(({ doc, source }) => docText(doc, source)).join("\n\n"));
}

/** «القواعد المطبّقة» قبل بدء الجلسة: كل وثيقة ومصدرها وهل انحقنت، مع ميزانية الحقن */
export function brainPreview(projectDir: string): { applied: BrainApplied[]; budget: BrainBudget } {
  const { all, included, dropped } = selectInjected(projectDir);
  const gone = new Set(dropped.map((d) => `${d.source}:${d.doc.id}`));
  const injected = included.length ? wrap(included.map(({ doc, source }) => docText(doc, source)).join("\n\n")) : "";
  return {
    applied: all.map(({ doc, source }) => ({ id: doc.id, title: doc.title, source, ...(gone.has(`${source}:${doc.id}`) ? { dropped: true } : {}) })),
    budget: {
      capBytes: BRAIN_INJECT_MAX_BYTES,
      injectedBytes: byteLen(injected),
      totalBytes: all.reduce((n, { doc, source }) => n + byteLen(docText(doc, source)), 0),
      tokens: Math.ceil(injected.length / 4),
      over: dropped.length > 0,
      dropped: dropped.map(({ doc, source }) => ({ id: doc.id, title: doc.title, source })),
    },
  };
}

/** قائمة «القواعد المطبّقة» (نفس ترتيب الحقن، مع علامة المسقَط) */
export const previewApplied = (projectDir: string): BrainApplied[] => brainPreview(projectDir).applied;
