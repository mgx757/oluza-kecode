import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ENGINES, HISTORY_EVENT_TYPES, type EditFile, type Engine, type HistoryEvent, type SessionStatus, type UsageTotals, type WorkspaceInfo } from "@kecode/shared";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

/**
 * حفظ الجلسات على القرص، داخل مجلد البيانات (مو داخل مجلد المشروع):
 *
 *   sessions/<id>.json   البيانات الوصفية: ملف صغير يُعاد كتابته كاملاً (كتابة لملف مؤقت ثم rename)
 *   sessions/<id>.jsonl  سجل الأحداث: سطر JSON لكل حدث، إضافة فقط بدون إعادة كتابة
 *
 * ليش ملفين بدل أول سطر في السجل؟ آخر نشاط والتكلفة ومعرّف جلسة المحرّك تتغير مع كل دور،
 * وتعديل أول سطر يعني إعادة كتابة السجل كله. وبملف منفصل نقدر نحمّل القائمة عند التشغيل
 * من الملفات الصغيرة فقط، ونقرأ السجل لما تنفتح الجلسة.
 *
 * ما ينحفظ أبداً: رمز الاتصال أو أي بيانات دخول، ولا محتوى المرفقات (اسمها ومسارها فقط).
 */

const log = scope("store");

export const sessionsDir = () => path.join(userDataDir(), "sessions");

/** حد حجم before+after المحفوظ لكل تعديل؛ فوقه نحفظ ملخصاً بدل المحتوى */
export const MAX_STORED_EDIT_BYTES = 256 * 1024;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const META_VERSION = 1;

export interface SessionMeta {
  v: number;
  id: string;
  engine: Engine;
  cwd: string;
  createdAt: number;
  lastActivity: number;
  /** التكلفة والتوكنات التراكمية للجلسة كلها (عبر كل مرات تشغيل الخادم) */
  usage: UsageTotals;
  /** معرّف جلسة المحرّك للاستئناف بعد إعادة التشغيل */
  engineSessionId?: string;
  /** النموذج المختار (بدونه = الافتراضي) */
  model?: string;
  /** آخر حالة معروفة؛ running أو awaiting-approval عند التحميل = الخادم توقف والدور شغّال */
  status: SessionStatus;
  /**
   * أين تشتغل الجلسة (النسخة: المسار والفرع ونقطة البداية والمجلد الأصلي). جلسات قديمة بدونه = مباشرة في cwd.
   * missing ما ينحفظ: يُحسب عند التحميل.
   */
  workspace?: WorkspaceInfo;
}

/** سطر في ملف السجل: الحدث بدون sessionId (موجود في اسم الملف) مع وقت الكتابة */
type StoredLine = Omit<HistoryEvent, "sessionId"> & { ts: number };

/** يحوّل التعديل الكبير إلى ملخص: اسم الملف وعدد الأسطر المضافة والمحذوفة، مع علامة إنه مقطوع */
export function compactForStorage(event: HistoryEvent): HistoryEvent {
  if (event.type === "shell-changes") {
    const bytes = event.files.reduce((n, f) => n + Buffer.byteLength(f.before) + Buffer.byteLength(f.after), 0);
    if (bytes <= MAX_STORED_EDIT_BYTES) return event;
    // التراجع ما يعتمد على المحتوى المحفوظ (يقرأ من git)، فنحفظ الأسماء والحالات بس
    return { ...event, files: event.files.map((f) => ({ ...f, before: "", after: "", truncated: true })) };
  }
  if (event.type !== "edit-request") return event;
  // الحد على الطلب كله (كل ملفاته)، والتغيير الخام يُحسب مع المحتوى
  const files = [event.edit, ...(event.edit.more ?? [])];
  const bytes = files.reduce((n, f) => n + Buffer.byteLength(f.before) + Buffer.byteLength(f.after) + Buffer.byteLength(f.raw ?? ""), 0);
  if (bytes <= MAX_STORED_EDIT_BYTES) return event;
  const { more, ...first } = event.edit;
  return { ...event, edit: { ...first, ...compactFile(first), ...(more ? { more: more.map((f) => ({ ...f, ...compactFile(f) })) } : {}) } };
}

/** ملف واحد مقطوع: بدون المحتوى، مع عدد الأسطر (للتغيير الخام: أسطر + و− فيه) */
function compactFile(f: EditFile): Pick<EditFile, "before" | "after" | "raw" | "truncated"> {
  const delta = f.raw !== undefined ? rawDelta(f.raw) : lineDelta(f.before, f.after);
  return { before: "", after: "", ...(f.raw !== undefined ? { raw: "" } : {}), truncated: { ...delta, newFile: f.raw === undefined && f.before === "" && f.tool !== "Delete" } };
}

/** عدد الأسطر المضافة والمحذوفة في unified diff (بدون ترويسات الملفات) */
function rawDelta(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of diff.split(/\r?\n/)) {
    if (l.startsWith("+++") || l.startsWith("---")) continue;
    if (l.startsWith("+")) added++;
    else if (l.startsWith("-")) removed++;
  }
  return { added, removed };
}

/**
 * عدد الأسطر المضافة والمحذوفة بمقارنة الأسطر كمجموعات (بدون ترتيب).
 * تقريبي: سطر انتقل مكانه ما يُحسب، لكنه خطي في الحجم ويكفي لملخص تعديل ضخم.
 */
export function lineDelta(before: string, after: string): { added: number; removed: number } {
  // السطر الجديد في آخر الملف ينهي آخر سطر، ما يبدأ سطراً فارغاً
  const lines = (s: string) => (s === "" ? [] : s.replace(/\r?\n$/, "").split(/\r?\n/));
  const left = new Map<string, number>();
  for (const l of lines(before)) left.set(l, (left.get(l) ?? 0) + 1);
  let added = 0;
  for (const l of lines(after)) {
    const n = left.get(l);
    if (n) left.set(l, n - 1);
    else added++;
  }
  let removed = 0;
  for (const n of left.values()) removed += n;
  return { added, removed };
}

function isMeta(x: unknown): x is SessionMeta {
  const m = x as SessionMeta;
  return (
    !!m &&
    typeof m === "object" &&
    typeof m.id === "string" &&
    SESSION_ID.test(m.id) &&
    typeof m.cwd === "string" &&
    ENGINES.some((e) => e.id === m.engine) &&
    typeof m.createdAt === "number" &&
    typeof m.lastActivity === "number" &&
    !!m.usage &&
    typeof m.usage === "object"
  );
}

export class SessionStore {
  constructor(readonly dir: string = sessionsDir()) {}

  private file(id: string, ext: "json" | "jsonl") {
    // المعرّف يدخل في مسار ملف؛ نقبل UUID فقط حتى ما يقدر أحد يكتب أو يحذف خارج المجلد
    if (!SESSION_ID.test(id)) throw new Error("معرّف جلسة غير صالح");
    return path.join(this.dir, `${id}.${ext}`);
  }

  /** البيانات الوصفية لكل الجلسات المحفوظة. الملف التالف أو الناقص يُتجاهل مع warn، ولا يُحذف */
  listMeta(): SessionMeta[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.error("تعذّر قراءة مجلد الجلسات", { err, data: { dir: this.dir } });
      return [];
    }
    const out: SessionMeta[] = [];
    for (const n of names) {
      if (!n.endsWith(".json")) continue;
      try {
        const meta = JSON.parse(readFileSync(path.join(this.dir, n), "utf8")) as unknown;
        if (!isMeta(meta) || `${meta.id}.json` !== n) throw new Error("بيانات وصفية ناقصة أو غير متطابقة");
        out.push(meta);
      } catch (err) {
        log.warn("ملف جلسة تالف؛ تجاهلته", { err, data: { file: n } });
      }
    }
    return out;
  }

  /**
   * أحداث الجلسة بالترتيب. السطر التالف (مثلاً الخادم طاح وهو يكتب آخر سطر) يُتجاهل مع warn ونكمل الباقي.
   * ملف غير موجود = جلسة ما فيها أحداث بعد.
   */
  readEvents(id: string): HistoryEvent[] {
    let text: string;
    try {
      text = readFileSync(this.file(id, "jsonl"), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const lines = text.split("\n");
    const out: HistoryEvent[] = [];
    lines.forEach((raw, i) => {
      if (!raw.trim()) return;
      try {
        const { ts: _ts, ...rest } = JSON.parse(raw) as StoredLine;
        if (!HISTORY_EVENT_TYPES.includes(rest.type)) throw new Error(`نوع حدث غير معروف`);
        out.push({ ...rest, sessionId: id } as HistoryEvent);
      } catch {
        const last = lines.slice(i + 1).every((l) => !l.trim());
        log.warn(last ? "سطر أخير تالف في سجل الجلسة؛ تجاهلته" : "سطر تالف في سجل الجلسة؛ تجاهلته", { sessionId: id, data: { line: i + 1, bytes: raw.length } });
      }
    });
    return out;
  }

  /** كاتب لجلسة واحدة؛ كل دواله ترمي عند الفشل، والمستدعي (Session) يقرر كيف يتعامل */
  writer(id: string): SessionWriter {
    return new SessionWriter(this.dir, this.file(id, "json"), this.file(id, "jsonl"));
  }

  /** يحذف ملفات الجلسة من القرص */
  remove(id: string) {
    rmSync(this.file(id, "jsonl"), { force: true });
    rmSync(this.file(id, "json"), { force: true });
  }
}

export class SessionWriter {
  /** null = ما تحققنا بعد هل الملف ينتهي بسطر كامل */
  private needsNewline: boolean | null = null;

  constructor(
    private readonly dir: string,
    private readonly metaFile: string,
    private readonly eventsFile: string,
  ) {}

  append(event: HistoryEvent) {
    const { sessionId: _id, ...rest } = compactForStorage(event);
    const line = JSON.stringify({ ts: Date.now(), ...rest } satisfies StoredLine) + "\n";
    mkdirSync(this.dir, { recursive: true });
    // لو آخر كتابة انقطعت في نص سطر نبدأ بسطر جديد، وإلا يلتصق الحدث الجديد بالسطر التالف ويضيع معه
    if (this.needsNewline === null) this.needsNewline = endsMidLine(this.eventsFile);
    appendFileSync(this.eventsFile, (this.needsNewline ? "\n" : "") + line);
    this.needsNewline = false;
  }

  writeMeta(meta: SessionMeta) {
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.metaFile}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...meta, v: META_VERSION }));
    // rename يستبدل الملف دفعة وحدة: لو طاح الخادم هنا يبقى القديم سليماً
    renameSync(tmp, this.metaFile);
  }
}

/** هل الملف موجود وآخر بايت فيه ليس سطراً جديداً */
function endsMidLine(file: string): boolean {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return false;
  }
  try {
    const size = fstatSync(fd).size;
    if (size === 0) return false;
    const b = Buffer.alloc(1);
    readSync(fd, b, 0, 1, size - 1);
    return b[0] !== 0x0a;
  } finally {
    closeSync(fd);
  }
}
