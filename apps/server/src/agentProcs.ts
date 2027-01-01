import { spawn, type ChildProcess } from "node:child_process";
import { cleanOutput } from "./install.js";
import { getLogger } from "./log.js";
import { killProcessTree, trackProcess } from "./procs.js";
import { withVars } from "./projectSecrets.js";
import { setupShell, terminalEnv } from "./terminal.js";

/**
 * عمليات الوكيل في الخلفية (أدوات proc_start وproc_logs وproc_stop وproc_list): خادم تطوير أو watch أو أي أمر يطول،
 * يشتغل بدون ما يعلّق دور الوكيل. الوكيل يقرأ آخر المخرجات ويوقفها بنفسه.
 * - الأمر يمر على بطاقة الموافقة قبل ما يوصل هنا (seeworkTools.ts)؛ هنا التشغيل بس.
 * - صدفة النظام بدون profile (pwsh/powershell -NoProfile على ويندوز، sh -c على غيره)، stdin مغلق، وبيئة الخادم بدون متغيرات SeeWork.
 * - الإيقاف يقتل العملية وكل أبنائها، وإغلاق الجلسة يوقف كل عملياتها، وتنسجل في سجل العمليات (لو الخادم مات، التشغيل الجاي ينظّفها).
 */

export const MAX_AGENT_PROCS = 4;
export const MAX_PROC_COMMAND = 2000;
/** أقصى انتظار في proc_start (ثواني) */
export const MAX_PROC_WAIT_SEC = 60;
/** المخرجات المحفوظة لكل عملية (آخر جزء) */
const KEEP_CHARS = 256 * 1024;
/** أقصى أسطر يرجعها proc_logs */
export const MAX_LOG_LINES = 400;
/** أقصى نص يرجع للوكيل من أي أداة عمليات */
const MAX_REPLY_CHARS = 12_000;

export interface ProcExit {
  code: number | null;
  /** أوقفناها (proc_stop أو إغلاق الجلسة) */
  stopped: boolean;
}

interface AgentProc {
  id: string;
  command: string;
  child: ChildProcess;
  startedAt: number;
  out: string;
  exit: ProcExit | null;
  /** أوقفناها بأنفسنا (عشان الخروج ينحسب stopped) */
  stopping: boolean;
  exited: Promise<ProcExit>;
  /** proc_start رجع والعملية شغّالة: فشلها بعده ما يدري عنه أحد */
  left?: true;
  /** ينادى مع كل مخرجات جديدة وعند الخروج (انتظار wait_for) */
  listeners: Set<() => void>;
}

export interface ProcStartResult {
  id: string;
  status: "running" | "exited";
  exit: ProcExit | null;
  /** wait_for ظهر في المخرجات */
  matched: boolean;
  waitedMs: number;
  tail: string;
}

/** آخر n سطر (بعد تنظيف رموز الطرفية)، مع filter اختياري بدون حساسية للحروف */
export function tailLines(raw: string, n: number, filter?: string): { text: string; total: number; shown: number } {
  let lines = cleanOutput(raw).split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (filter) {
    const f = filter.toLowerCase();
    lines = lines.filter((l) => l.toLowerCase().includes(f));
  }
  const shown = lines.slice(-Math.max(1, n));
  let text = shown.join("\n");
  if (text.length > MAX_REPLY_CHARS) text = `…\n${text.slice(text.length - MAX_REPLY_CHARS)}`;
  return { text, total: lines.length, shown: shown.length };
}

export class AgentProcs {
  /** مخرجات كل عملية أول بأول، ونهايتها لو وقفت لحالها بفشل بعد ما رجع proc_start (اللي قبله يوصل للوكيل من الأداة نفسها) */
  watch?: { output(id: string, command: string, text: string): void; failed(id: string, command: string, code: number | null, tail: string): void };
  private procs = new Map<string, AgentProc>();
  private seq = 0;

  constructor(private readonly opts: { cwd: () => string; vars?: () => Record<string, string>; closed?: () => boolean; log?: { info(msg: string, ctx?: object): void; warn(msg: string, ctx?: object): void } }) {}

  /** العمليات اللي لسا شغّالة */
  running(): number {
    return [...this.procs.values()].filter((p) => !p.exit).length;
  }

  get(id: string) {
    return this.procs.get(id) ?? null;
  }

  /**
   * يشغّل الأمر وينتظر لين يطلع waitFor في المخرجات (بدون حساسية للحروف)، أو تنتهي العملية، أو تخلص المهلة؛
   * العملية تكمّل في الخلفية بعدها. يرمي برسالة للوكيل لو ما ينفع التشغيل
   */
  async start(command: string, opts: { waitFor?: string; timeoutSec?: number; signal?: AbortSignal } = {}): Promise<ProcStartResult> {
    if (this.opts.closed?.()) throw new Error("The session is closed.");
    const cmd = command.trim();
    if (!cmd) throw new Error("command is required.");
    if (cmd.length > MAX_PROC_COMMAND) throw new Error(`command is longer than ${MAX_PROC_COMMAND} characters.`);
    if (this.running() >= MAX_AGENT_PROCS) throw new Error(`Up to ${MAX_AGENT_PROCS} background processes can run at once. Stop one with proc_stop first.`);
    const wait = Math.min(MAX_PROC_WAIT_SEC, Math.max(0, opts.timeoutSec ?? (opts.waitFor ? 30 : 5))) * 1000;

    // ويندوز: -Command يرجع 1 لأي فشل، فنمرّر كود آخر أمر خارجي (والفشل بدونه = 1)
    const shell = setupShell(process.platform === "win32" ? `${cmd}\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }` : cmd);
    const child = spawn(shell.file, shell.args, {
      cwd: this.opts.cwd(),
      env: { ...withVars(terminalEnv(process.env, getLogger().secretValues()), this.opts.vars?.() ?? {}), NO_COLOR: "1", FORCE_COLOR: "0" },
      shell: false,
      windowsHide: true,
      // مجموعة عمليات خاصة على غير ويندوز: الإيقاف يقتل الشجرة كاملة
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    trackProcess(child, shell.file);
    const id = `p${++this.seq}`;
    let resolveExit!: (e: ProcExit) => void;
    const p: AgentProc = {
      id, command: cmd, child, startedAt: Date.now(), out: "", exit: null, stopping: false, listeners: new Set(),
      exited: new Promise<ProcExit>((r) => (resolveExit = r)),
    };
    const notify = () => p.listeners.forEach((l) => l());
    const append = (d: Buffer) => {
      const text = d.toString("utf8");
      p.out += text;
      this.watch?.output(id, cmd, text);
      if (p.out.length > KEEP_CHARS * 2) p.out = p.out.slice(p.out.length - KEEP_CHARS);
      notify();
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    const finish = (code: number | null) => {
      if (p.exit) return;
      p.exit = { code, stopped: p.stopping };
      resolveExit(p.exit);
      notify();
      if (code !== 0 && !p.stopping && p.left) this.watch?.failed(id, cmd, code, tailLines(p.out, 30).text);
      this.opts.log?.info("انتهت عملية الوكيل في الخلفية", { data: { id, code, stopped: p.stopping, ms: Date.now() - p.startedAt } });
    };
    child.on("error", (err) => {
      p.out += `\n${err.message}\n`;
      finish(null);
    });
    child.on("close", (code) => finish(code));
    this.procs.set(id, p);
    this.opts.log?.info("بدأت عملية الوكيل في الخلفية", { data: { id, pid: child.pid, chars: cmd.length } });

    const t0 = Date.now();
    const needle = opts.waitFor?.toLowerCase();
    const seen = () => !!needle && cleanOutput(p.out).toLowerCase().includes(needle);
    await new Promise<void>((resolve) => {
      const check = () => {
        if (seen() || p.exit || opts.signal?.aborted) done();
      };
      const done = () => {
        clearTimeout(timer);
        p.listeners.delete(check);
        opts.signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, wait);
      p.listeners.add(check);
      opts.signal?.addEventListener("abort", done, { once: true });
      check();
    });
    if (!p.exit) p.left = true;
    return { id, status: p.exit ? "exited" : "running", exit: p.exit, matched: seen(), waitedMs: Date.now() - t0, tail: tailLines(p.out, 40).text };
  }

  /** آخر المخرجات؛ null = ما فيه عملية بهذا المعرّف */
  logs(id: string, lines = 60, filter?: string) {
    const p = this.procs.get(id);
    if (!p) return null;
    return { ...tailLines(p.out, Math.min(MAX_LOG_LINES, Math.max(1, lines)), filter), status: p.exit ? ("exited" as const) : ("running" as const), exit: p.exit, command: p.command };
  }

  /** يوقف العملية وكل أبنائها وينتظر نهايتها؛ null = ما فيه عملية بهذا المعرّف */
  async stop(id: string): Promise<{ exit: ProcExit; wasRunning: boolean; tail: string } | null> {
    const p = this.procs.get(id);
    if (!p) return null;
    if (p.exit) return { exit: p.exit, wasRunning: false, tail: tailLines(p.out, 20).text };
    p.stopping = true;
    if (p.child.pid) await killProcessTree(p.child.pid).catch(() => {});
    // close ممكن يتأخر لين تنقفل الأنابيب؛ مهلة قصيرة بعدها نعتبرها انتهت
    const exit = await Promise.race([p.exited, new Promise<ProcExit>((r) => setTimeout(() => r({ code: null, stopped: true }), 5000))]);
    return { exit, wasRunning: true, tail: tailLines(p.out, 20).text };
  }

  list() {
    return [...this.procs.values()].map((p) => ({ id: p.id, command: p.command, status: p.exit ? ("exited" as const) : ("running" as const), exit: p.exit, startedAt: p.startedAt }));
  }

  /** يوقف كل العمليات الشغّالة (إغلاق الجلسة، أو قبل دمج نسختها أو حذفها، أو دخول وضع التخطيط) */
  async stopAll(): Promise<void> {
    await Promise.all([...this.procs.values()].filter((p) => !p.exit).map((p) => this.stop(p.id)));
  }
}
