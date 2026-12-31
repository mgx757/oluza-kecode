import { LEGACY_NAME } from "@seework/shared";
import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { logsDir } from "./datadir.js";

/**
 * نظام السجلات: كل سطر JSON في ملف لكل يوم داخل مجلد البيانات، وسطر مختصر مقروء في الطرفية.
 *
 * قواعد الخصوصية (لا تتجاوزها):
 *  - لا نكتب رمز الاتصال ولا ترويسة Sec-WebSocket-Protocol ولا بيانات دخول ولا محتوى ملفات أو مرفقات.
 *  - نص المستخدم وردود المحرّك لا يُكتبان إلا في debug وبمقطع 200 حرف، عبر content() فقط.
 *  - كل نص يمر على redactSecrets قبل الكتابة، وأي مفتاح حقل حسّاس في data يُخفى بالكامل.
 *  - الكتابة لا ترمي أبداً: فشل السجل لا يطيّح الخادم.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogSource = "server" | "ws" | "session" | "store" | "check" | "project" | "trust" | "ui" | "terminal" | "clone" | "update" | "remote" | `engine:${string}`;

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
export const isLogLevel = (s: unknown): s is LogLevel => typeof s === "string" && s in LEVELS;

export type LogData = Record<string, string | number | boolean | null | undefined>;

export interface LogFields {
  sessionId?: string;
  engine?: string;
  /** أي قيمة مرمية (Error أو غيره)؛ نكتب الاسم والرسالة والـ stack */
  err?: unknown;
  /** حقول إضافية قصيرة (اسم أداة، ملف، سبب…). أي مفتاح يبدو حسّاساً تُخفى قيمته */
  data?: LogData;
}

export interface LogRecord {
  ts: string;
  level: LogLevel;
  source: string;
  msg: string;
  sessionId?: string;
  engine?: string;
  err?: { name: string; message: string; stack?: string };
  data?: Record<string, string | number | boolean | null>;
}

const REDACTED = "[مخفي]";
const MAX_MSG = 1000;
const MAX_STACK = 4000;
const MAX_VALUE = 500;
/** الحد الأقصى لمعاينة النص (رسالة المستخدم أو ردّ المحرّك) في debug */
export const CONTENT_PREVIEW_CHARS = 200;
const STDERR_LINE_CHARS = 300;
const STDERR_MAX_LINES = 10;

/** مفاتيح حقول data التي لا نكتب قيمتها أبداً (تنتهي بـ token لا tokens، فعدّاد inputTokens مسموح) */
const SENSITIVE_KEY = /(?:token|secret|passw(?:or)?d|credential|authorization|cookie|api[_-]?key|protocol|base64)$/i;
/** مفاتيح محتوى: القيم النصية تُخفى، والأعداد (الطول والعدد) مسموحة */
const CONTENT_KEY = /^(?:before|after|content|body|text|prompt|attachments?|data)$/i;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** أنماط مفاتيح معروفة الصيغة */
const KNOWN_KEYS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]+/g, // مفتاح Anthropic بأي طول (حتى المقطوع)
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, // sk-proj-…
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxai-[A-Za-z0-9_-]{16,}/g, // xAI
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google API
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, // JWT
];

/** قيم طويلة بدون فواصل مسار؛ نقرر لاحقاً هل تبدو عشوائية */
const LONG_RUN = /[A-Za-z0-9_=-]{32,}/g;

function looksRandom(run: string): boolean {
  if (UUID.test(run)) return false; // معرّفات الجلسات UUID وليست أسراراً
  if (/^[0-9a-f]{32,}$/i.test(run)) return true; // hex طويل (مثل رمز الاتصال)
  if (!(/\d/.test(run) && /[A-Za-z]/.test(run))) return false;
  // اسم مجلد/ملف طويل مكوّن من كلمات وأرقام مفصولة بشرطات ليس سراً
  const parts = run.split(/[-_]/);
  if (parts.length >= 3 && parts.every((p) => /^[A-Za-z]+$/.test(p) || /^\d+$/.test(p))) return false;
  return true;
}

/**
 * تنقية: تمسح من النص أي شيء يشبه رمزاً أو مفتاحاً (sk-…، Bearer، ترويسة البروتوكول، توكن JWT،
 * قيم طويلة عشوائية) وأي قيمة من `secrets` حرفياً.
 */
export function redactSecrets(text: string, secrets: Iterable<string> = []): string {
  let out = text;
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join(REDACTED);
  out = out.replace(/sec-websocket-protocol["']?\s*[:=]\s*["']?[^\r\n"']*/gi, `Sec-WebSocket-Protocol: ${REDACTED}`);
  out = out.replace(/seework\.token\.\S+/gi, `seework.token.${REDACTED}`);
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`);
  out = out.replace(
    /\b((?:access_?|auth_?|api_?|refresh_?|client_?)?(?:token|secret|passw(?:or)?d|pwd|api[_-]?key|authorization|credentials?))(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi,
    (_m, k: string, sep: string) => `${k}${sep}${REDACTED}`,
  );
  for (const re of KNOWN_KEYS) out = out.replace(re, REDACTED);
  out = out.replace(LONG_RUN, (run) => (looksRandom(run) ? REDACTED : run));
  return out;
}

/** يقص النص إلى max حرفاً (شامل علامة القص) */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

function errorDetails(err: unknown): { name: string; message: string; stack?: string } {
  if (err && typeof err === "object") {
    const e = err as { name?: unknown; message?: unknown; stack?: unknown };
    return {
      name: typeof e.name === "string" ? e.name : "Error",
      message: typeof e.message === "string" ? e.message : String(err),
      stack: typeof e.stack === "string" ? e.stack : undefined,
    };
  }
  return { name: "Error", message: String(err) };
}

// ---------------------------------------------------------------- ملفات اليوم

const pad = (n: number) => String(n).padStart(2, "0");
/** تاريخ اليوم المحلي بصيغة YYYY-MM-DD (اسم ملف السجل) */
export const dayString = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** seework-2026-05-01.log ثم seework-2026-05-01.1.log بعد تجاوز الحجم… */
export const logFileName = (day: string, index = 0) => (index === 0 ? `seework-${day}.log` : `seework-${day}.${index}.log`);
const FILE_RE = new RegExp(`^(?:seework|${LEGACY_NAME})-(\\d{4}-\\d{2}-\\d{2})(?:\\.(\\d+))?\\.log$`);

/** ملفات سجل يوم معيّن مرتبة من الأقدم للأحدث */
export function logFilesForDay(dir: string, day: string): { file: string; index: number }[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: { file: string; index: number }[] = [];
  for (const n of names) {
    const m = FILE_RE.exec(n);
    if (m && m[1] === day) out.push({ file: path.join(dir, n), index: Number(m[2] ?? 0) });
  }
  return out.sort((a, b) => a.index - b.index);
}

/** يحذف ملفات السجل الأقدم من `days` يوماً (بحسب التاريخ في اسم الملف)؛ يرجع ما حُذف ولا يرمي أبداً */
export function pruneOldLogs(dir: string, days: number, now: Date = new Date()): string[] {
  const cutoff = dayString(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
  const removed: string[] = [];
  try {
    for (const n of readdirSync(dir)) {
      const m = FILE_RE.exec(n);
      if (!m || m[1] >= cutoff) continue;
      try {
        rmSync(path.join(dir, n), { force: true });
        removed.push(n);
      } catch {
        // ملف مقفول أو بلا صلاحية؛ نتركه ونحاول في التشغيل القادم
      }
    }
  } catch {
    // المجلد غير موجود بعد: لا شي نحذفه
  }
  return removed;
}

// ---------------------------------------------------------------- الصيغة المقروءة

const LEVEL_LABEL: Record<LogLevel, string> = { debug: "DEBUG", info: "INFO ", warn: "WARN ", error: "ERROR" };

/** سطر مقروء مختصر لسجل (للطرفية وأمر pnpm logs) */
export function formatLine(r: LogRecord): string {
  const time = r.ts.length >= 19 ? new Date(r.ts).toTimeString().slice(0, 8) : r.ts;
  let line = `${time} ${LEVEL_LABEL[r.level] ?? r.level} [${r.source}] ${r.msg}`;
  if (r.sessionId) line += ` · جلسة ${r.sessionId.slice(0, 8)}`;
  if (r.engine && !r.source.startsWith("engine:")) line += ` · ${r.engine}`;
  if (r.data) {
    const kv = Object.entries(r.data).map(([k, v]) => `${k}=${typeof v === "string" && /\s/.test(v) ? JSON.stringify(v) : v}`);
    if (kv.length) line += ` · ${kv.join(" ")}`;
  }
  // رسائل الواجهة تتكرر في msg وerr.message؛ نطبعها مرة واحدة
  if (r.err && r.err.message !== r.msg) line +=`\n    ↳ ${r.err.name}: ${r.err.message}`;
  return line;
}

// ---------------------------------------------------------------- Logger

export interface LoggerOptions {
  /** مجلد السجلات؛ null = بدون ملف (طرفية فقط) */
  dir: string | null;
  level?: LogLevel;
  /** كتابة سطر مقروء في الطرفية للمستوى info وفوق */
  console?: boolean;
  /** بعد هذا الحجم يبدأ ملف جديد لنفس اليوم */
  maxFileBytes?: number;
  retentionDays?: number;
  now?: () => Date;
}

export const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_RETENTION_DAYS = 14;

export class Logger {
  readonly dir: string | null;
  readonly level: LogLevel;
  private readonly toConsole: boolean;
  private readonly maxFileBytes: number;
  private readonly now: () => Date;
  private readonly secrets = new Set<string>();
  private cur: { day: string; index: number; size: number } | null = null;
  private fileFailing = false;

  constructor(opts: LoggerOptions) {
    this.dir = opts.dir;
    this.level = opts.level ?? "info";
    this.toConsole = opts.console ?? true;
    this.maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.now = opts.now ?? (() => new Date());
    if (this.dir) pruneOldLogs(this.dir, opts.retentionDays ?? DEFAULT_RETENTION_DAYS, this.now());
  }

  /** من البيئة: SEEWORK_LOG_LEVEL وSEEWORK_LOG_CONSOLE=0 وSEEWORK_DATA_DIR */
  static fromEnv(): Logger {
    const raw = process.env.SEEWORK_LOG_LEVEL?.trim().toLowerCase();
    const level = isLogLevel(raw) ? raw : "info";
    const logger = new Logger({ dir: logsDir(), level, console: process.env.SEEWORK_LOG_CONSOLE !== "0" });
    if (raw && !isLogLevel(raw)) logger.write("warn", "server", `قيمة SEEWORK_LOG_LEVEL غير صالحة (${clip(raw, 20)})؛ يُستخدم info`);
    return logger;
  }

  /** نسجّل قيمة سرية معروفة (مثل رمز الاتصال) فتُمسح حرفياً من أي نص يُكتب بعدها */
  addSecret(value: string) {
    if (value.length >= 8) this.secrets.add(value);
  }

  /** القيم السرية المسجّلة (رمز الاتصال ورموز الجلسات): تنشال من بيئة العمليات اللي يشغّلها الوكيل */
  secretValues(): string[] {
    return [...this.secrets];
  }

  /** مسار ملف السجل الذي سيُكتب فيه الآن (يفيد لطباعته للمستخدم) */
  currentFile(): string | null {
    if (!this.dir) return null;
    const day = dayString(this.now());
    const last = logFilesForDay(this.dir, day).at(-1);
    const idx = this.cur?.day === day ? this.cur.index : (last?.index ?? 0);
    return path.join(this.dir, logFileName(day, idx));
  }

  /** تنقية نص بنفس قواعد الكتابة (تشمل الأسرار المسجّلة) */
  redact(text: string): string {
    return redactSecrets(text, this.secrets);
  }

  enabled(level: LogLevel): boolean {
    return LEVELS[level] >= LEVELS[this.level];
  }

  /** يبني السجل بعد التنقية. لا يرمي */
  buildRecord(level: LogLevel, source: string, msg: string, fields: LogFields = {}): LogRecord {
    const clean = (s: string, max: number) => clip(redactSecrets(s, this.secrets), max);
    const rec: LogRecord = { ts: this.now().toISOString(), level, source, msg: clean(msg, MAX_MSG) };
    if (fields.sessionId) rec.sessionId = clean(fields.sessionId, 64);
    if (fields.engine) rec.engine = clean(fields.engine, 32);
    if (fields.err !== undefined) {
      const d = errorDetails(fields.err);
      rec.err = { name: clean(d.name, 100), message: clean(d.message, MAX_MSG) };
      if (d.stack) rec.err.stack = clean(d.stack, MAX_STACK);
    }
    if (fields.data) {
      const data: NonNullable<LogRecord["data"]> = {};
      for (const [k, v] of Object.entries(fields.data)) {
        if (v === undefined) continue;
        if (SENSITIVE_KEY.test(k) || (CONTENT_KEY.test(k) && typeof v === "string")) data[k] = REDACTED;
        else data[k] = typeof v === "string" ? clean(v, MAX_VALUE) : v;
      }
      if (Object.keys(data).length) rec.data = data;
    }
    return rec;
  }

  /** نقطة الكتابة الوحيدة. تتجاهل المستويات الأدنى، ولا ترمي مهما حصل */
  write(level: LogLevel, source: string, msg: string, fields?: LogFields): void {
    try {
      const fileOn = this.dir !== null && this.enabled(level);
      const consoleOn = this.toConsole && LEVELS[level] >= LEVELS.info && this.enabled(level);
      if (!fileOn && !consoleOn) return;
      const rec = this.buildRecord(level, source, msg, fields);
      if (fileOn) this.appendToFile(JSON.stringify(rec) + "\n");
      if (consoleOn) this.printConsole(rec);
    } catch {
      // السجل لا يحق له إسقاط الخادم؛ لا شي نسوّيه هنا لأن التقارير نفسها هي اللي فشلت
    }
  }

  private printConsole(rec: LogRecord) {
    try {
      const line = formatLine(rec);
      if (rec.level === "error") console.error(line);
      else if (rec.level === "warn") console.warn(line);
      else console.log(line);
    } catch {
      // الطرفية مقفولة (EPIPE مثلاً)
    }
  }

  private locate(day: string) {
    const last = logFilesForDay(this.dir!, day).at(-1);
    let size = 0;
    if (last) {
      try {
        size = statSync(last.file).size;
      } catch {
        size = 0;
      }
    }
    return { day, index: last?.index ?? 0, size };
  }

  private appendToFile(line: string) {
    const dir = this.dir!;
    try {
      const day = dayString(this.now());
      if (!this.cur || this.cur.day !== day) this.cur = this.locate(day);
      const bytes = Buffer.byteLength(line);
      // الملف الحالي وصل الحد: نبدأ ملفاً ثانياً لنفس اليوم
      if (this.cur.size > 0 && this.cur.size + bytes > this.maxFileBytes) this.cur = { day, index: this.cur.index + 1, size: 0 };
      mkdirSync(dir, { recursive: true });
      appendFileSync(path.join(dir, logFileName(day, this.cur.index)), line);
      this.cur.size += bytes;
      this.fileFailing = false;
    } catch (err) {
      this.cur = null; // نعيد تحديد الملف في المحاولة القادمة
      // ننبّه مرة واحدة فقط لكل سلسلة فشل حتى ما نغرق الطرفية
      if (!this.fileFailing) {
        this.fileFailing = true;
        try {
          console.error(`SeeWork: تعذّرت الكتابة في ملف السجل (${(err as Error).message})؛ سنكمل بدون ملف.`);
        } catch {
          // لا شي
        }
      }
    }
  }
}

// ---------------------------------------------------------------- المسجّل العام

let current: Logger | null = null;

/** المسجّل الحالي؛ يُنشأ من البيئة عند أول استخدام */
export const getLogger = (): Logger => (current ??= Logger.fromEnv());

/** يستبدل المسجّل العام (الاختبارات، أو تضمين الخادم في تطبيق) */
export function setLogger(l: Logger | null) {
  current = l;
}

/** مسجّل مربوط بمصدر وحقول ثابتة (sessionId وengine)؛ يقرأ المسجّل العام عند كل استدعاء */
export class ScopedLogger {
  constructor(
    readonly source: LogSource,
    private readonly base: Pick<LogFields, "sessionId" | "engine"> = {},
  ) {}

  private put(level: LogLevel, msg: string, fields?: LogFields) {
    getLogger().write(level, this.source, msg, { ...this.base, ...fields });
  }

  debug = (msg: string, fields?: LogFields) => this.put("debug", msg, fields);
  info = (msg: string, fields?: LogFields) => this.put("info", msg, fields);
  warn = (msg: string, fields?: LogFields) => this.put("warn", msg, fields);
  error = (msg: string, fields?: LogFields) => this.put("error", msg, fields);

  /**
   * نص المستخدم أو ردّ المحرّك: debug فقط وبمعاينة 200 حرف كحد أقصى.
   * في info وما فوق لا يكتب شيئاً؛ سجّل الطول بـ info من المستدعي إن لزم.
   */
  content(msg: string, text: string, fields?: LogFields) {
    const lg = getLogger();
    if (!lg.enabled("debug")) return;
    const preview = clip(lg.redact(text), CONTENT_PREVIEW_CHARS);
    this.put("debug", msg, { ...fields, data: { ...fields?.data, chars: text.length, preview } });
  }

  /**
   * مخرجات stderr من عملية جانبية: أسطر قليلة مقطوعة، بمستوى warn افتراضياً.
   * level ممكن تكون دالة تقرر لكل سطر (مثلاً debug للعادي وwarn لما يبان إنه خطأ).
   */
  stderr(chunk: string, fields?: LogFields, level: LogLevel | ((line: string) => LogLevel) = "warn") {
    const levelOf = typeof level === "function" ? level : () => level;
    const lines = chunk.split(/\r?\n/).filter((l) => l.trim());
    for (const l of lines.slice(0, STDERR_MAX_LINES)) this.put(levelOf(l), "stderr من العملية الجانبية", { ...fields, data: { ...fields?.data, line: clip(l, STDERR_LINE_CHARS) } });
    if (lines.length > STDERR_MAX_LINES) {
      // سطر الملخص بأعلى مستوى بين الأسطر اللي ما انكتبت
      const top = lines.slice(STDERR_MAX_LINES).map(levelOf).reduce((a, b) => (LEVELS[b] > LEVELS[a] ? b : a), "debug" as LogLevel);
      this.put(top, `(+${lines.length - STDERR_MAX_LINES} أسطر stderr أخرى لم تُكتب)`, fields);
    }
  }

  child(source: LogSource, base: Pick<LogFields, "sessionId" | "engine"> = {}) {
    return new ScopedLogger(source, { ...this.base, ...base });
  }
}

export const scope = (source: LogSource, base?: Pick<LogFields, "sessionId" | "engine">) => new ScopedLogger(source, base);

/**
 * مستوى سطر stderr من عملية محرّك جانبية: debug افتراضياً لأنه ممكن يحوي جزءاً من المحادثة،
 * وwarn فقط لما يبان إنه خطأ. رموز ألوان الطرفية (ANSI) ما تأثر على القرار.
 */
export const stderrLevel = (line: string): LogLevel => (/\b(error|fatal|panic|exception|failed)\b/i.test(stripAnsi(line)) ? "warn" : "debug");

/** يشيل رموز ألوان الطرفية (Codex يلوّن مستوى السجل في stderr) */
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

/** مصدر السجل لكل محرّك: engine:claude وengine:codex… */
export const engineSource = (engine: string): LogSource => `engine:${engine.replace(/-code$/, "")}`;
