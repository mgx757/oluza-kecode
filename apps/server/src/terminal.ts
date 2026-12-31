import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { MAX_TERMINALS_PER_SESSION, type Engine, type EngineSetupAction, type ServerEvent } from "@seework/shared";
import { resolveCommand } from "./engines/check.js";
import { scope } from "./log.js";
import { withVars } from "./projectSecrets.js";
import { killProcessTree, trackProcess } from "./procs.js";

/**
 * طرفيات الجلسات (pty). القواعد:
 * - الطرفية تنفتح في مجلد عمل الجلسة فقط، والمسار يجي من الجلسة في الخادم، ما يجي من الواجهة.
 * - المدخلات والمخرجات ما تنكتب في السجل أبداً (ولا حتى في debug): نسجّل الفتح والإغلاق وكود الخروج فقط.
 * - الإغلاق يقتل الصدفة وكل عملياتها الفرعية بالـ PID (taskkill /T على ويندوز، والمجموعة على غيره).
 */

const log = scope("terminal");

/** كل كم ملي ثانية نرسل المخرجات المجمّعة */
export const TERMINAL_FLUSH_MS = 16;
/** آخر كم بايت نحتفظ فيها من مخرجات كل طرفية، وتنعاد للواجهة لما تعيد الاتصال */
export const TERMINAL_BUFFER_BYTES = 200 * 1024;
/** أقصى انتظار لخروج الصدفة بعد قتلها */
const EXIT_WAIT_MS = 3000;

/** ما نحتاجه من node-pty (يُستبدل في الاختبارات) */
export interface PtyProcess {
  readonly pid: number;
  onData(cb: (data: string) => void): unknown;
  onExit(cb: (e: { exitCode: number; signal?: number }) => void): unknown;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

export interface PtySpawnOptions {
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
}

export type SpawnPty = (file: string, args: string[], opts: PtySpawnOptions) => PtyProcess;

/** node-pty الحقيقي؛ يتحمّل أول مرة نحتاجه حتى ما يتأثر تشغيل الخادم لو ملفاته الجاهزة ناقصة */
export const nodePtySpawn: SpawnPty = (file, args, opts) => {
  const pty = createRequire(import.meta.url)("node-pty") as typeof import("node-pty");
  return pty.spawn(file, args, { name: "xterm-256color", cwd: opts.cwd, env: opts.env, cols: opts.cols, rows: opts.rows });
};

/** الصدفة: pwsh لو موجود وإلا powershell.exe على ويندوز، و$SHELL وإلا /bin/bash على غيره */
export function defaultShell(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, resolve = resolveCommand): { file: string; args: string[] } {
  if (platform === "win32") {
    // بمساره الكامل: الاسم المجرّد يبحث في مجلد المشروع قبل PATH
    return { file: resolve("pwsh", platform) ?? resolve("powershell", platform) ?? "powershell.exe", args: ["-NoLogo"] };
  }
  return { file: env.SHELL?.trim() || "/bin/bash", args: [] };
}

/**
 * صدفة تشغّل أمر إعداد محرّك واحد (تثبيت/دخول/تحديث) وتخرج بكوده. الأمر نفسه من مواصفات المحرّك (check.ts)
 * وصيغته صيغة صدفة النظام (irm … | iex على ويندوز، curl … | bash على غيره)، فيمر كوسيط واحد بدون أي تركيب.
 * -NoProfile: ملف profile المستخدم ما يدخل في تشغيل ما وافق عليه.
 */
export function setupShell(command: string, platform: NodeJS.Platform = process.platform, resolve = resolveCommand): { file: string; args: string[] } {
  if (platform === "win32") return { file: resolve("pwsh", platform) ?? resolve("powershell", platform) ?? "powershell.exe", args: ["-NoLogo", "-NoProfile", "-Command", command] };
  return { file: "/bin/sh", args: ["-c", command] };
}

/**
 * بيئة الصدفة: نفس بيئة الخادم، بدون متغيرات SeeWork (SEEWORK_ وVITE_SEEWORK_)، وبدون أي متغيّر قيمته رمز الاتصال،
 * وبدون متغيرات npm/pnpm الموروثة لو الخادم شغّال من pnpm (تخرّب أوامر pnpm داخل الطرفية).
 */
export function terminalEnv(source: NodeJS.ProcessEnv, secrets: readonly string[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) {
    if (v === undefined) continue;
    if (/^(VITE_)?SEEWORK_/i.test(k)) continue;
    // مكان الأدوات العامة يبقى: المستخدم مختاره، أو حطيناه احنا في نسخة المتجر (storeTools.ts). بدونه يتثبّت الوكيل في مكان ثاني
    if (/^(npm_|pnpm_|INIT_CWD$)/i.test(k) && !/^npm_config_prefix$/i.test(k)) continue;
    if (secrets.some((s) => s && v.includes(s))) continue;
    env[k] = v;
  }
  return { ...env, TERM: "xterm-256color", COLORTERM: "truecolor" };
}

/**
 * يحرر مقابض pty بعد ما الصدفة ماتت (خرجت لحالها أو قتلنا شجرتها). node-pty 1.1 على ويندوز (conpty): kill()
 * يشغّل عملية مساعدة تسأل عن عمليات الـ console بـ AttachConsole على رقم الصدفة، ولأنها ميتة تفشل
 * («AttachConsole failed») وما ترد، وبعد 5 ثواني يرجع لـ process.kill(رقم الصدفة القديم). ويندوز يعيد الأرقام
 * بسرعة، فكان ينقتل برنامج غريب أخذ الرقم. الشجرة انقتلت خلاص، فنلغي هالخطوة ونحرر المقابض بس
 */
export function releasePty(pty: PtyProcess): void {
  const agent = (pty as unknown as { _agent?: { _getConsoleProcessList?: () => Promise<number[]> } })._agent;
  if (agent && typeof agent._getConsoleProcessList === "function") agent._getConsoleProcessList = () => Promise.resolve([]);
  try {
    pty.kill();
  } catch {
    // انتهت
  }
}

interface Terminal {
  id: string;
  sessionId: string;
  shell: string;
  pty: PtyProcess;
  /** المخرجات المرسلة (آخر TERMINAL_BUFFER_BYTES) */
  buffer: string[];
  bufferBytes: number;
  /** مخرجات تنتظر الإرسال التالي */
  pending: string;
  timer: NodeJS.Timeout | null;
  exited: Promise<number | null>;
  /** يحسم exited (الخروج الحقيقي، أو مهلة القتل) */
  resolveExit: (code: number | null) => void;
  closing: boolean;
  /** حدث الخروج انبث (مرة وحدة) */
  ended: boolean;
  setup?: TerminalSetup;
}

/** طرفية إعداد محرّك: ما ينفتح فيها صدفة تفاعلية، بل أمر واحد معروف */
export interface TerminalSetup {
  engine: Engine;
  action: EngineSetupAction;
  /** الأمر كما في مواصفات المحرّك (يوصل للواجهة كما هو) */
  command: string;
}

export interface TerminalOpenExtra {
  /** بدل الصدفة الافتراضية */
  shell?: { file: string; args: string[] };
  setup?: TerminalSetup;
  /** بيئة الخادم بعد تعديلها (دخول Claude في مجلد SeeWork)؛ نفس تنظيف بيئة الطرفيات ينطبق عليها. الافتراضي process.env */
  env?: NodeJS.ProcessEnv;
  /** متغيّرات تنضاف بعد التنظيف (أسرار المشروع) */
  vars?: Record<string, string>;
  /** بعد خروج الصدفة (لحالها أو بالقتل)، مرة وحدة */
  onExit?: (code: number | null) => void;
}

export interface TerminalManagerOptions {
  /** يبث حدثاً لكل الواجهات المتصلة */
  emit: (e: ServerEvent) => void;
  spawn?: SpawnPty;
  /** قيم سرية (رمز الاتصال) ما تنتقل لبيئة الصدفة */
  secrets?: readonly string[];
  shell?: () => { file: string; args: string[] };
}

export class TerminalManager {
  private terminals = new Map<string, Terminal>();
  private readonly spawn: SpawnPty;

  constructor(private readonly opts: TerminalManagerOptions) {
    this.spawn = opts.spawn ?? nodePtySpawn;
  }

  count(sessionId: string): number {
    let n = 0;
    for (const t of this.terminals.values()) if (t.sessionId === sessionId && !t.closing) n++;
    return n;
  }

  /** فيه طرفية إعداد شغّالة لهذا المحرّك؟ */
  setupRunning(engine: Engine): boolean {
    for (const t of this.terminals.values()) if (t.setup?.engine === engine && !t.ended) return true;
    return false;
  }

  ids(): string[] {
    return [...this.terminals.keys()];
  }

  /** يفتح طرفية في cwd (مجلد عمل الجلسة، يحدده المستدعي من الجلسة) */
  open(sessionId: string, cwd: string, cols: number, rows: number, extra: TerminalOpenExtra = {}): { terminalId: string; shell: string } {
    if (this.count(sessionId) >= MAX_TERMINALS_PER_SESSION) throw new Error(`وصلت إلى الحد الأقصى: ${MAX_TERMINALS_PER_SESSION} طرفيات لكل جلسة. أغلق واحدة قبل أن تفتح أخرى.`);
    const shell = extra.shell ?? (this.opts.shell ?? defaultShell)();
    const id = randomUUID();
    let pty: PtyProcess;
    try {
      pty = this.spawn(shell.file, shell.args, { cwd, env: withVars(terminalEnv(extra.env ?? process.env, this.opts.secrets ?? []), extra.vars ?? {}), cols, rows });
    } catch (err) {
      log.warn("تعذّر فتح الطرفية", { sessionId, err, data: { shell: path.basename(shell.file) } });
      throw new Error(`تعذّر تشغيل الصدفة ${path.basename(shell.file)}: ${(err as Error).message}`);
    }
    const name = path.basename(shell.file).replace(/\.exe$/i, "");
    let resolveExit!: (code: number | null) => void;
    const exited = new Promise<number | null>((r) => (resolveExit = r));
    const t: Terminal = { id, sessionId, shell: name, pty, buffer: [], bufferBytes: 0, pending: "", timer: null, exited, resolveExit, closing: false, ended: false, ...(extra.setup ? { setup: extra.setup } : {}) };
    this.terminals.set(id, t);
    // سجل العمليات: لو الخادم طاح، التشغيل التالي يقتل الصدفة وأبناءها
    trackProcess({ pid: pty.pid, once: (_e, cb) => t.exited.then(cb) }, shell.file);

    // المحتوى ما يمر على أي سجل: يتجمع ويُرسل فقط
    pty.onData((data) => {
      t.pending += data;
      t.timer ??= setTimeout(() => this.flush(t), TERMINAL_FLUSH_MS);
    });
    if (extra.onExit) void t.exited.then(extra.onExit);
    pty.onExit(({ exitCode }) => {
      const code = Number.isInteger(exitCode) ? exitCode : null;
      resolveExit(code);
      if (t.ended) return;
      t.ended = true;
      // خرجت لحالها (exit): نحرر مقابض pty حتى ما تتجمع في الخادم مع كل طرفية
      if (!t.closing) releasePty(pty);
      this.flush(t);
      this.terminals.delete(id);
      log.info("انتهت الطرفية", { sessionId, data: { terminalId: id, code, killed: t.closing } });
      this.opts.emit({ type: "terminal-exit", terminalId: id, code });
    });
    log.info("فُتحت طرفية", { sessionId, data: { terminalId: id, shell: name, pid: pty.pid, cols, rows } });
    this.opts.emit({ type: "terminal-opened", terminalId: id, sessionId, shell: name, ...(t.setup ? { setup: t.setup } : {}) });
    return { terminalId: id, shell: name };
  }

  private flush(t: Terminal) {
    if (t.timer) clearTimeout(t.timer);
    t.timer = null;
    if (!t.pending) return;
    const data = t.pending;
    t.pending = "";
    t.buffer.push(data);
    t.bufferBytes += Buffer.byteLength(data);
    while (t.bufferBytes > TERMINAL_BUFFER_BYTES && t.buffer.length > 1) t.bufferBytes -= Buffer.byteLength(t.buffer.shift()!);
    if (t.bufferBytes > TERMINAL_BUFFER_BYTES) {
      // قطعة وحدة أكبر من الحد: نبقي آخرها
      const last = t.buffer[0].slice(-TERMINAL_BUFFER_BYTES);
      t.buffer = [last];
      t.bufferBytes = Buffer.byteLength(last);
    }
    this.opts.emit({ type: "terminal-output", terminalId: t.id, data });
  }

  /**
   * لواجهة اتصلت للتو: كل طرفية حيّة مع مخرجاتها المرسلة. المخرجات اللي تنتظر الإرسال ما تنعاد هنا،
   * لأنها بتوصل لهذي الواجهة نفسها مع الإرسال الجاي، فما يتكرر شي وما يضيع شي.
   */
  replay(send: (e: ServerEvent) => void) {
    for (const t of this.terminals.values()) {
      if (t.closing) continue;
      send({ type: "terminal-opened", terminalId: t.id, sessionId: t.sessionId, shell: t.shell, ...(t.setup ? { setup: t.setup } : {}) });
      if (t.buffer.length) send({ type: "terminal-output", terminalId: t.id, data: t.buffer.join("") });
    }
  }

  private get(id: string): Terminal {
    const t = this.terminals.get(id);
    if (!t || t.closing) throw new Error("الطرفية غير موجودة أو انتهت.");
    return t;
  }

  input(id: string, data: string) {
    this.get(id).pty.write(data);
  }

  /** تغيير الحجم لطرفية انتهت للتو (أو قبل إعادة الاتصال) يُتجاهل بصمت: ما فيه شي يحتاج المستخدم يعرفه */
  resize(id: string, cols: number, rows: number) {
    const t = this.terminals.get(id);
    if (!t || t.closing) return;
    try {
      t.pty.resize(cols, rows);
    } catch {
      // الصدفة انتهت للتو: حدث الخروج بيوصل
    }
  }

  /** يقتل الصدفة وكل عملياتها الفرعية وينتظر خروجها */
  async close(id: string): Promise<void> {
    const t = this.terminals.get(id);
    if (!t) return;
    if (!t.closing) {
      t.closing = true;
      // الشجرة كاملة بالـ PID أولاً (تشمل العمليات اللي طلعت من الـ console)، بعدها نحرر مقابض conpty
      // (بدونه تبقى عملية الخادم ماسكة مقابض)
      await killProcessTree(t.pty.pid);
      releasePty(t.pty);
    }
    const timeout = new Promise<"timeout">((r) => setTimeout(() => r("timeout"), EXIT_WAIT_MS).unref());
    if ((await Promise.race([t.exited, timeout])) === "timeout") {
      // ما وصلنا حدث الخروج: نعتبرها منتهية حتى ما تبقى الواجهة معلّقة
      if (t.ended) return;
      t.ended = true;
      this.terminals.delete(id);
      t.resolveExit(null);
      log.warn("لم تُبلغ الطرفية عن خروجها بعد إنهائها", { sessionId: t.sessionId, data: { terminalId: id, pid: t.pty.pid } });
      this.opts.emit({ type: "terminal-exit", terminalId: id, code: null });
    }
  }

  /** حذف الجلسة أو قفلها: كل طرفياتها */
  async closeSession(sessionId: string): Promise<void> {
    await Promise.all([...this.terminals.values()].filter((t) => t.sessionId === sessionId).map((t) => this.close(t.id)));
  }

  /** إيقاف الخادم */
  async closeAll(): Promise<void> {
    await Promise.all([...this.terminals.keys()].map((id) => this.close(id)));
  }
}
