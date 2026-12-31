import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { HISTORY_EVENT_TYPES, isKnownEngine, emptyUsage, type ApprovalMode, type EditFile, type Engine, type HistoryEvent, type LastChecks, type PendingPlan, type QueuedPrompt, type ReasoningEffort, type SessionStatus, type TaskKind, type UsageTotals, type WorkspaceInfo } from "@seework/shared";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

/**
 * حفظ الجلسات على القرص، داخل مجلد البيانات (مو داخل مجلد المشروع):
 *
 *   sessions/<id>.json   البيانات الوصفية: ملف صغير يُعاد كتابته كاملاً (ملف مؤقت ثم fsync ثم rename)
 *   sessions/<id>.json.bak  نسخة من الحقول الثابتة (المجلد والمحرّك والنسخة…) تنكتب لما تتغير فقط؛
 *                        لو تلف الملف الوصفي نعيد بناء الجلسة من النسخة وسجل الأحداث بدل ما نخفيها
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

/** أنواع أحداث كانت تنكتب في سجل الجلسة بنسخ أقدم وانشالت (مو سطور تالفة): تنتجاهل بصمت */
const RETIRED_EVENT_TYPES = new Set<string>(["command-result"]);

/** حد حجم before+after المحفوظ لكل تعديل؛ فوقه نحفظ ملخصاً بدل المحتوى */
export const MAX_STORED_EDIT_BYTES = 256 * 1024;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const META_VERSION = 1;

/** جلسة بدأتها مهمة مجدولة. kept (ثبّتها المستخدم أو سمّاها) أو replied (كتب فيها) = ما يحذفها التنظيف */
export interface SessionSchedule {
  id: string;
  kept?: true;
  replied?: true;
}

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
  /** معرّف المحادثة الأصلية لو انستوردت من خارج SeeWork */
  importedFrom?: string;
  /** leftAt = عدد أحداث السجل لحظة ما ترك المحرّك المحادثة (نقل الفرق بس لو رجعنا له) */
  otherEngines?: Partial<Record<Engine, { engineSessionId?: string; model?: string; effort?: ReasoningEffort | null; leftAt?: number }>>;
  /** نقل سياق ينتظر أول رسالة للمحرّك بعد التبديل (Session.handoffPending) */
  handoffPending?: { from: Engine; to: Engine; until: number; since?: number; /** مستوردة: السياق ما له مكان ثاني، فينتقل حتى لو نقل السياق مطفّي */ required?: true };
  /** النموذج المختار (بدونه = الافتراضي) */
  model?: string;
  /** حجم السياق بعد آخر دور */
  context?: { used: number; window?: number };
  effort?: ReasoningEffort | null;
  /** آخر حالة معروفة؛ running أو awaiting-approval عند التحميل = الخادم توقف والدور شغّال */
  status: SessionStatus;
  /**
   * أين تشتغل الجلسة (النسخة: المسار والفرع ونقطة البداية والمجلد الأصلي). جلسات قديمة بدونه = مباشرة في cwd.
   * missing ما ينحفظ: يُحسب عند التحميل.
   */
  workspace?: WorkspaceInfo;
  /** الملف الوصفي كان تالفاً فأُعيد بناؤه من سجل الجلسة؛ الواجهة تعرض علامة «مستعادة» */
  restored?: boolean;
  /** وضع الموافقات (بدونه = ask) */
  approvalMode?: ApprovalMode;
  /** Automatic modes stored before the current policy require fresh selection. */
  approvalModeSelected?: true;
  planMode?: boolean;
  pendingPlan?: PendingPlan;
  /** رسائل تنتظر دورها (تبقى بعد إعادة تشغيل الخادم) */
  queue?: QueuedPrompt[];
  queuePaused?: boolean;
  /** آخر نتيجة فحوص (ملخص) */
  lastChecks?: LastChecks;
  /** بصمة الملفات اللي تحدد وش تشغّل الفحوص، كما اعتمدها المستخدم */
  checksSeen?: string;
  /** بدأتها مهمة مجدولة */
  schedule?: SessionSchedule;
  /** نوع شغل الجلسة (لنتائج المحرّكات) */
  workKind?: TaskKind;
  /** وقت الشغل الفعلي من بداية الجلسة */
  workMs?: number;
  turnFailed?: true;
  unmerged?: number;
  /** عدد أحداث السجل لحظة نقل المحادثة من مجلد ثاني: لقطات التراجع قبلها تخص المجلد القديم */
  movedAt?: number;
  /** آخر seq انكتب في سجل الجلسة (الإعادة بعد الانقطاع تبدأ منه)؛ عند التحميل نأخذ الأكبر بينه وبين آخر سطر في السجل */
  lastSeq?: number;
}

export const RESTORED_NOTICE =
  "استُعيدت هذه الجلسة من سجلها بعد تلف ملف بياناتها الوصفية. المجلد والمحرّك والنسخة كما كانت، والتكلفة محسوبة من آخر دور مسجّل في السجل.";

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
    isKnownEngine(m.engine) &&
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

  /**
   * البيانات الوصفية لكل الجلسات المحفوظة. الملف الوصفي التالف أو المفقود (وسجل الجلسة موجود) ما يخفي الجلسة:
   * نعيد بناءها من النسخة الاحتياطية للحقول الثابتة وسجل الأحداث ونعلّمها restored. وما نحذف أي ملف.
   * لو ما لقينا مجلد الجلسة ولا محرّكها في أي مكان ما نقدر نبنيها، فتُتجاهل مع warn.
   */
  listMeta(): SessionMeta[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.error("تعذّرت قراءة مجلد الجلسات", { err, data: { dir: this.dir } });
      return [];
    }
    const ids = new Set<string>();
    for (const n of names) {
      const m = n.match(/^(.+)\.(json|jsonl)$/);
      if (m && SESSION_ID.test(m[1])) ids.add(m[1]);
      else if (n.endsWith(".json")) log.warn("ملف جلسة تالف؛ تم تجاهله", { data: { file: n, reason: "اسم الملف ليس معرّف جلسة" } });
    }
    const out: SessionMeta[] = [];
    for (const id of ids) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(this.file(id, "json"), "utf8"));
        if (!isMeta(parsed) || parsed.id !== id) throw new Error("بيانات وصفية ناقصة أو غير متطابقة");
        out.push(parsed);
      } catch (err) {
        const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
        const meta = this.recover(id, parsed, missing ? "الملف الوصفي مفقود" : "الملف الوصفي تالف", err);
        if (meta) out.push(meta);
      }
    }
    return out;
  }

  private readValidMeta(file: string, id: string): SessionMeta | null {
    try {
      const x = JSON.parse(readFileSync(file, "utf8")) as unknown;
      return isMeta(x) && x.id === id ? x : null;
    } catch {
      return null;
    }
  }

  /** يعيد بناء الملف الوصفي من النسخة الاحتياطية (أو ما تبقى من الملف التالف) وسجل الأحداث؛ null لو ما نقدر */
  private recover(id: string, parsed: unknown, why: string, err: unknown): SessionMeta | null {
    const logFile = this.file(id, "jsonl");
    const metaFile = this.file(id, "json");
    // الحقول الثابتة: من النسخة الاحتياطية، وإلا مما يمكن إنقاذه من الملف التالف نفسه
    const backup = this.readValidMeta(`${metaFile}.bak`, id);
    let base: Partial<SessionMeta> | null = backup;
    if (!base) {
      const p = parsed as Partial<SessionMeta> | null;
      if (p && typeof p === "object" && typeof p.cwd === "string" && isKnownEngine(p.engine)) base = p;
    }
    if (!base || !base.cwd || !base.engine) {
      log.warn("ملف جلسة تالف؛ تم تجاهله", { sessionId: id, err, data: { file: `${id}.json`, why, recoverable: false } });
      return null;
    }

    const stored = this.readStored(id);
    let mtime = 0;
    try {
      mtime = statSync(logFile).mtimeMs;
    } catch {
      /* ما فيه سجل: الجلسة تنبني بدون أحداث */
    }
    const lastTurn = [...stored].reverse().find((l) => l.event.type === "turn-done")?.event;
    const lastSeq = stored.at(-1)?.event.seq ?? 0;
    const last = stored.at(-1)?.event;
    const createdAt = typeof base.createdAt === "number" ? base.createdAt : stored[0]?.ts || mtime || Date.now();
    const meta: SessionMeta = {
      v: META_VERSION,
      id,
      engine: base.engine,
      cwd: base.cwd,
      createdAt,
      lastActivity: stored.at(-1)?.ts || (typeof base.lastActivity === "number" ? base.lastActivity : createdAt),
      // التكلفة التراكمية من آخر دور مسجّل؛ أي دور بعده ما انكتبت نهايته (ضاعت تكلفته)
      usage: lastTurn?.type === "turn-done" ? lastTurn.usage : base.usage && typeof base.usage === "object" ? base.usage : emptyUsage(),
      ...(base.engineSessionId ? { engineSessionId: base.engineSessionId } : {}),
      ...(base.otherEngines ? { otherEngines: base.otherEngines } : {}),
      ...(base.model ? { model: base.model } : {}),
      ...(base.effort !== undefined ? { effort: base.effort } : {}),
      ...(backup?.approvalModeSelected === true ? { approvalMode: backup.approvalMode, approvalModeSelected: true as const } : {}),
      ...(base.planMode ? { planMode: true, pendingPlan: base.pendingPlan } : {}),
      // آخر حدث مو نهاية دور = الخادم توقف في نصه (Session يكتب إنه انقطع)
      status: last && last.type !== "turn-done" && last.type !== "error" && last.type !== "notice" ? "running" : "idle",
      ...(base.workspace ? { workspace: base.workspace } : {}),
      restored: true,
      lastSeq: lastSeq + 1,
    };

    // الأصل التالف يبقى بجانبه للفحص بدل ما نكتب فوقه
    try {
      renameSync(metaFile, `${metaFile}.corrupt`);
    } catch {
      /* مفقود أصلاً */
    }
    try {
      const w = this.writer(id);
      w.append({ type: "notice", sessionId: id, text: RESTORED_NOTICE, seq: lastSeq + 1 });
      w.writeMeta(meta);
    } catch (e) {
      log.error("أُعيد بناء الجلسة لكن تعذّر حفظها على القرص", { sessionId: id, err: e });
    }
    log.warn("أُعيد بناء جلسة من سجلها", { sessionId: id, err, data: { why, events: stored.length, fromBackup: !!backup } });
    return meta;
  }

  /**
   * أحداث الجلسة بالترتيب. السطر التالف (مثلاً الخادم طاح وهو يكتب آخر سطر) يُتجاهل مع warn ونكمل الباقي.
   * ملف غير موجود = جلسة ما فيها أحداث بعد.
   */
  readEvents(id: string): HistoryEvent[] {
    return this.readStored(id).map((l) => l.event);
  }

  private readStored(id: string): { event: HistoryEvent; ts: number }[] {
    let text: string;
    try {
      text = readFileSync(this.file(id, "jsonl"), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const lines = text.split("\n");
    const out: { event: HistoryEvent; ts: number }[] = [];
    let retired = 0;
    // سطور قبل ميزة seq: رقمها = اللي قبلها + 1 بترتيب القراءة (نفس القاعدة في كل قارئ، فالرقم ثابت)
    let prevSeq = 0;
    lines.forEach((raw, i) => {
      if (!raw.trim()) return;
      try {
        const { ts, ...rest } = JSON.parse(raw) as StoredLine;
        // أنواع أحداث كتبتها نسخ أقدم من SeeWork وانشالت: سطر سليم، بس ما له عرض الحين
        if (RETIRED_EVENT_TYPES.has(rest.type)) {
          retired++;
          return;
        }
        if (!HISTORY_EVENT_TYPES.includes(rest.type)) throw new Error(`نوع حدث غير معروف`);
        const seq = typeof rest.seq === "number" && Number.isSafeInteger(rest.seq) && rest.seq > 0 ? rest.seq : prevSeq + 1;
        prevSeq = seq;
        out.push({ event: { ...rest, seq, sessionId: id } as HistoryEvent, ts: typeof ts === "number" ? ts : 0 });
      } catch {
        const last = lines.slice(i + 1).every((l) => !l.trim());
        log.warn(last ? "سطر أخير تالف في سجل الجلسة؛ تم تجاهله" : "سطر تالف في سجل الجلسة؛ تم تجاهله", { sessionId: id, data: { line: i + 1, bytes: raw.length } });
      }
    });
    if (retired) log.debug("أحداث من نسخة أقدم ليس لها عرض؛ تم تجاهلها", { sessionId: id, data: { count: retired } });
    return out;
  }

  /** أحداث الجلسة بعد seq معيّن (الإعادة بعد الانقطاع لما ما تكفي الذاكرة) */
  eventsAfter(id: string, seq: number): HistoryEvent[] {
    return this.readStored(id).flatMap((l) => ((l.event.seq ?? 0) > seq ? [l.event] : []));
  }

  /**
   * آخر seq في سجل الجلسة. نقرأ ذيل الملف بس؛ لو ذيله ما فيه seq (سجل كامل من قبل الميزة) نقرأ الملف كله.
   * الخادم ممكن ينطفي بعد كتابة السطر وقبل حفظ الملف الوصفي، فالتحميل يأخذ الأكبر بين هذا وlastSeq في الملف الوصفي
   */
  lastSeqOnDisk(id: string): number {
    let fd: number;
    try {
      fd = openSync(this.file(id, "jsonl"), "r");
    } catch {
      return 0;
    }
    let tail: string;
    try {
      const size = fstatSync(fd).size;
      const len = Math.min(size, TAIL_BYTES);
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      tail = buf.toString("utf8");
    } finally {
      closeSync(fd);
    }
    const lines = tail.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const seq = (JSON.parse(lines[i]!) as { seq?: unknown }).seq;
        if (typeof seq === "number" && Number.isSafeInteger(seq) && seq > 0) return seq;
        break;
      } catch {
        // سطر تالف أو أول سطر مقطوع في الذيل: اللي قبله
      }
    }
    return this.readStored(id).at(-1)?.event.seq ?? 0;
  }

  /** كاتب لجلسة واحدة؛ كل دواله ترمي عند الفشل، والمستدعي (Session) يقرر كيف يتعامل */
  writer(id: string): SessionWriter {
    return new SessionWriter(this.dir, this.file(id, "json"), this.file(id, "jsonl"));
  }

  /** أدوار كل جلسة انقرأت، ووين وصلنا في سجلها */
  private turns = new Map<string, TurnCache>();

  /**
   * أدوار الجلسة المنتهية (وقتها وتكلفتها واستخدامها التراكمي) لحساب الاستهلاك اليوم والأسبوع.
   * السجل إضافة فقط، فنقرأ المرة الجاية اللي زاد بس، وبدون ما نوقف الخادم. since: سجل ما انكتب فيه شي من بعده يرجع فاضي بدون قراءة.
   */
  async turnLog(id: string, since = 0): Promise<TurnRecord[]> {
    let file: Awaited<ReturnType<typeof open>>;
    try {
      file = await open(this.file(id, "jsonl"), "r");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    try {
      // bigint: رقم الملف على ويندوز أكبر من دقة number، فملفين مختلفين يطلعون أحياناً بنفس الرقم
      const info = await file.stat({ bigint: true });
      const { ino, mtimeNs } = info;
      const size = Number(info.size);
      let known = this.turns.get(id);
      if (known && known.size === size && known.mtimeNs === mtimeNs && known.ino === ino) return known.all;
      if (Number(info.mtimeMs) < since) return [];
      // انحط مكانه ملف ثاني، أو انقص، أو تعدّل بدون ما يزيد: من أوله
      if (known && (known.ino !== ino || size <= known.size)) known = undefined;
      const done = known ? [...known.done] : [];
      let at = known?.read ?? 0;
      let rest: Buffer = Buffer.alloc(0);
      while (at < size) {
        const chunk = Buffer.allocUnsafe(Math.min(size - at, LOG_CHUNK_BYTES));
        const { bytesRead } = await file.read(chunk, 0, chunk.length, at);
        if (!bytesRead) break;
        at += bytesRead;
        const data = Buffer.concat([rest, chunk.subarray(0, bytesRead)]);
        const whole = data.lastIndexOf(0x0a) + 1;
        done.push(...turnsIn(data.subarray(0, whole)));
        rest = data.subarray(whole);
      }
      // آخر سطر لو ما اكتمل نرجع له المرة الجاية، ولو كان سليماً ينحسب من الحين
      const last = turnsIn(rest);
      const all = last.length ? [...done, ...last] : done;
      this.turns.set(id, { size: at, mtimeNs, ino, read: at - rest.length, done, all });
      return all;
    } finally {
      await file.close();
    }
  }

  /** يحذف ملفات الجلسة من القرص */
  remove(id: string) {
    this.turns.delete(id);
    rmSync(this.file(id, "jsonl"), { force: true });
    rmSync(this.file(id, "json"), { force: true });
    rmSync(`${this.file(id, "json")}.bak`, { force: true });
    rmSync(`${this.file(id, "json")}.corrupt`, { force: true });
  }
}

/** دور منتهي كما انحفظ في سجل الجلسة */
export interface TurnRecord {
  ts: number;
  /** تكلفة هذا الدور (غير معرّف = المحرّك ما يبلّغ عن التكلفة) */
  costUsd?: number;
  /** المجاميع التراكمية للجلسة بعد هذا الدور */
  usage: UsageTotals;
  /** مدة الدور (أدوار قبل هذي الميزة ما فيها) */
  durationMs?: number;
}

interface TurnCache {
  /** حجم الملف ووقته وهويته وقت القراءة */
  size: number;
  mtimeNs: bigint;
  ino: bigint;
  /** نهاية آخر سطر مكتمل */
  read: number;
  /** أدوار الأسطر المكتملة، ومعها all دور آخر سطر لو سليم وما بعده سطر جديد */
  done: TurnRecord[];
  all: TurnRecord[];
}

/** نقرأ السجل على أجزاء، وبين كل جزء والثاني الخادم يكمل شغله */
const LOG_CHUNK_BYTES = 4 * 1024 * 1024;

/** الأسطر تنكتب بـ JSON.stringify: بدون مسافات، والنص نفسه داخل رسالة تكون علامات تنصيصه مسبوقة بشرطة */
const TURN_DONE = Buffer.from('"type":"turn-done"');

/** أدوار جزء من السجل. نحلل أسطر نهاية الدور بس: باقي الأسطر (محتوى ملفات وردود) هي أغلب الحجم */
function turnsIn(data: Buffer): TurnRecord[] {
  const out: TurnRecord[] = [];
  for (let at = data.indexOf(TURN_DONE); at >= 0; ) {
    const start = data.lastIndexOf(0x0a, at) + 1;
    const next = data.indexOf(0x0a, at);
    const end = next < 0 ? data.length : next;
    try {
      const e = JSON.parse(data.toString("utf8", start, end)) as { ts?: unknown } & Extract<HistoryEvent, { type: "turn-done" }>;
      if (e.type === "turn-done" && typeof e.ts === "number" && e.ts > 0 && e.usage) {
        out.push({ ts: e.ts, costUsd: e.turnCostUsd, usage: e.usage, ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}) });
      }
    } catch {
      // سطر تالف: ينسجّل تحذيره لما تنفتح الجلسة (readStored)
    }
    at = data.indexOf(TURN_DONE, end);
  }
  return out;
}

/** كم نقرأ من آخر سجل الجلسة لنلقى آخر seq */
const TAIL_BYTES = 256 * 1024;

export class SessionWriter {
  /** null = ما تحققنا بعد هل الملف ينتهي بسطر كامل */
  private needsNewline: boolean | null = null;

  constructor(
    private readonly dir: string,
    private readonly metaFile: string,
    private readonly eventsFile: string,
  ) {}

  append(event: HistoryEvent, ts = Date.now()) {
    const { sessionId: _id, ...rest } = compactForStorage(event);
    const line = JSON.stringify({ ts, ...rest } satisfies StoredLine) + "\n";
    mkdirSync(this.dir, { recursive: true });
    // لو آخر كتابة انقطعت في نص سطر نبدأ بسطر جديد، وإلا يلتصق الحدث الجديد بالسطر التالف ويضيع معه
    if (this.needsNewline === null) this.needsNewline = endsMidLine(this.eventsFile);
    appendFileSync(this.eventsFile, (this.needsNewline ? "\n" : "") + line);
    this.needsNewline = false;
  }

  /** آخر حقول ثابتة كتبناها في النسخة الاحتياطية (null = ما كتبنا في هذا التشغيل) */
  private staticSig: string | null = null;

  writeMeta(meta: SessionMeta) {
    mkdirSync(this.dir, { recursive: true });
    const json = JSON.stringify({ ...meta, v: META_VERSION });
    // مؤقت ثم fsync ثم rename (مع إعادة المحاولة على ويندوز): لو طاح الخادم أو انقطعت الكهرباء يبقى ملف سليم، قديم أو جديد
    atomicWriteFileSync(this.metaFile, json);
    // الحقول اللي ما تتغير مع كل دور (المجلد والمحرّك والنسخة…): نسخة احتياطية تكفي لإعادة بناء الجلسة من سجلها
    const sig = JSON.stringify([meta.engine, meta.cwd, meta.createdAt, meta.engineSessionId, meta.otherEngines, meta.model, meta.effort === undefined ? "unset" : meta.effort, meta.workspace, meta.approvalMode, meta.approvalModeSelected, meta.planMode, meta.pendingPlan?.id]);
    if (sig === this.staticSig) return;
    try {
      atomicWriteFileSync(`${this.metaFile}.bak`, json);
      this.staticSig = sig;
    } catch (err) {
      // النسخة الاحتياطية مساعدة؛ فشلها ما يعني إن حفظ الجلسة فشل، ونعيد المحاولة مع الكتابة الجاية
      log.warn("تعذّر حفظ النسخة الاحتياطية للبيانات الوصفية", { err, data: { file: path.basename(this.metaFile) } });
    }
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
