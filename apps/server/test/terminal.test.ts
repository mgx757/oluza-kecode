import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { MAX_TERMINALS_PER_SESSION, WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { TERMINAL_BUFFER_BYTES, defaultShell, nodePtySpawn, releasePty, terminalEnv, type PtyProcess, type PtySpawnOptions, type SpawnPty } from "../src/terminal.js";
import { FakeAdapter } from "./fake-adapter.js";

// كل اختبار: مستودع git مؤقت ومجلد بيانات وسجل مؤقتين؛ ما نفتح أي طرفية على مجلد SeeWork نفسه
let dataDir: string;
let repo: string;
let plain: string;
let logDir: string;
const servers: ServerHandle[] = [];

function sh(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function makeRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "seework-term-repo-"));
  sh(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "SeeWork Test"], ["user.email", "test@seework.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh(dir, "config", k, v);
  writeFileSync(path.join(dir, "a.txt"), "hello\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "init");
  return dir;
}

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-term-data-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-term-log-"));
  plain = mkdtempSync(path.join(os.tmpdir(), "seework-term-plain-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
  repo = makeRepo();
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  setLogger(null);
  for (const d of [dataDir, repo, plain, logDir]) {
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(d, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }
});

async function waitFor(cond: () => boolean, what = "الشرط", tries = 400) {
  for (let i = 0; i < tries && !cond(); i++) await new Promise((r) => setTimeout(r, 25));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

const logText = () =>
  readdirSync(logDir)
    .map((n) => readFileSync(path.join(logDir, n), "utf8"))
    .join("");

/** pty وهمي: نتحكم في مخرجاته وخروجه، ونسجّل اللي انكتب له */
class FakePty implements PtyProcess {
  static seq = 900_000;
  readonly pid = FakePty.seq++;
  written: string[] = [];
  killed = false;
  private dataCb: ((d: string) => void) | null = null;
  private exitCb: ((e: { exitCode: number }) => void) | null = null;
  constructor(readonly opts: PtySpawnOptions) {}
  onData(cb: (d: string) => void) {
    this.dataCb = cb;
  }
  onExit(cb: (e: { exitCode: number }) => void) {
    this.exitCb = cb;
  }
  write(d: string) {
    this.written.push(d);
  }
  resize() {}
  kill() {
    this.killed = true;
    this.exit(1);
  }
  emit(d: string) {
    this.dataCb?.(d);
  }
  exit(code: number) {
    const cb = this.exitCb;
    this.exitCb = null;
    cb?.({ exitCode: code });
  }
}

async function boot(spawnPty?: SpawnPty) {
  const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], createAdapter: () => new FakeAdapter(), spawnPty });
  servers.push(h);
  return h;
}

async function connect(h: ServerHandle) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "sync"), "sync");
  const send = (cmd: ClientCommand | Record<string, unknown>) => ws.send(JSON.stringify(cmd));
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  return { ws, got, send, of };
}
type Conn = Awaited<ReturnType<typeof connect>>;

async function startIn(c: Conn, cwd: string, isolation: "worktree" | "direct") {
  const n = c.of("session").length;
  c.send({ type: "start-session", cwd, isolation });
  await waitFor(() => c.of("session").length > n || c.of("error").length > 0, "بدء الجلسة");
  if (c.of("error").length) throw new Error(c.of("error").at(-1)!.message);
  return c.of("session").at(-1)!.session;
}

async function openTerminal(c: Conn, sessionId: string, cols = 200) {
  const n = c.of("terminal-opened").length;
  c.send({ type: "terminal-open", sessionId, cols, rows: 30 });
  await waitFor(() => c.of("terminal-opened").length > n, "فتح الطرفية");
  return c.of("terminal-opened").at(-1)!.terminalId;
}

const outputOf = (c: Conn, id: string) =>
  c
    .of("terminal-output")
    .filter((e) => e.terminalId === id)
    .map((e) => e.data)
    .join("");

/** نحذف رموز التحكم من مخرجات الصدفة حتى نقارن النص */
const plainText = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\r/g, "").replace(/\n/g, "");

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const win = process.platform === "win32";
/** أمر يطبع المجلد الحالي بعلامة نعرفها */
const printCwd = win ? "Write-Output ('CWD=' + (Get-Location).Path + '=END')\r" : "echo \"CWD=$PWD=END\"\r";
const norm = (p: string) => realpathSync.native(p).toLowerCase();

describe("الطرفية المدمجة", () => {
  it("Plan Mode closes existing terminals and rejects stale input and new terminals over WebSocket", async () => {
    const ptys: FakePty[] = [];
    const h = await boot((_file, _args, options) => {
      const pty = new FakePty(options);
      ptys.push(pty);
      return pty;
    });
    const c = await connect(h);
    const { id: sessionId } = await startIn(c, plain, "direct");
    const terminalId = await openTerminal(c, sessionId);
    c.send({ type: "set-plan-mode", sessionId, enabled: true });
    c.send({ type: "terminal-input", terminalId, data: "echo test\r" });
    c.send({ type: "terminal-open", sessionId, cols: 80, rows: 24 });
    await waitFor(() => c.of("terminal-error").length === 2 && !!c.of("session").at(-1)?.session.planMode);
    expect(ptys).toHaveLength(1);
    expect(ptys[0].killed).toBe(true);
    expect(ptys[0].written).toEqual([]);
    const other = await connect(h);
    expect(other.of("session").find((e) => e.session.id === sessionId)?.session.planMode).toBe(true);
    other.send({ type: "execute-plan", sessionId, planId: "unknown" });
    await waitFor(() => other.of("error").some((e) => e.sessionId === sessionId));
  });
  it("تنفتح في مجلد النسخة (worktree) للجلسة", async () => {
    const h = await boot();
    const c = await connect(h);
    const s = await startIn(c, repo, "worktree");
    expect(s.workspace.mode).toBe("worktree");
    const id = await openTerminal(c, s.id);
    c.send({ type: "terminal-input", terminalId: id, data: printCwd });
    await waitFor(() => /CWD=(.+?)=END/.test(plainText(outputOf(c, id)).replace(/CWD='/g, "")), "طباعة المجلد", 600);
    const shown = plainText(outputOf(c, id)).match(/CWD=([^=']+)=END/)![1];
    expect(norm(shown)).toBe(norm(s.cwd));
    expect(norm(shown)).not.toBe(norm(repo));
  });

  it("تنفتح مباشرة في مجلد المشروع للجلسة المباشرة", async () => {
    const h = await boot();
    const c = await connect(h);
    const s = await startIn(c, plain, "direct");
    const id = await openTerminal(c, s.id);
    c.send({ type: "terminal-input", terminalId: id, data: printCwd });
    await waitFor(() => /CWD=([^=']+)=END/.test(plainText(outputOf(c, id))), "طباعة المجلد", 600);
    const shown = plainText(outputOf(c, id)).match(/CWD=([^=']+)=END/)![1];
    expect(norm(shown)).toBe(norm(plain));
  });

  it("الواجهة ما تقدر تحدد المسار: أي مسار في الطلب يُرفض وما تنفتح طرفية", async () => {
    const spawned: PtySpawnOptions[] = [];
    const h = await boot((_f, _a, o) => {
      spawned.push(o);
      return new FakePty(o);
    });
    const c = await connect(h);
    const s = await startIn(c, plain, "direct");
    c.send({ type: "terminal-open", sessionId: s.id, cols: 80, rows: 24, cwd: os.homedir() } as Record<string, unknown>);
    c.send({ type: "terminal-open", sessionId: s.id, cols: 80, rows: 24, path: os.homedir() } as Record<string, unknown>);
    await waitFor(() => c.of("terminal-error").length === 2, "رفض المسار");
    expect(c.of("terminal-error")[0].message).toMatch(/لا يُقبل مسار/);
    expect(spawned).toHaveLength(0);
    // الطلب السليم ينفتح في مجلد الجلسة، مو في أي مكان ثاني
    await openTerminal(c, s.id);
    expect(spawned).toHaveLength(1);
    expect(path.resolve(spawned[0].cwd)).toBe(path.resolve(s.cwd));
  });

  it(`حد ${MAX_TERMINALS_PER_SESSION} طرفيات لكل جلسة، والإغلاق يفسح مكان`, async () => {
    const ptys: FakePty[] = [];
    const h = await boot((_f, _a, o) => {
      const p = new FakePty(o);
      ptys.push(p);
      return p;
    });
    const c = await connect(h);
    const s = await startIn(c, plain, "direct");
    const ids: string[] = [];
    for (let i = 0; i < MAX_TERMINALS_PER_SESSION; i++) ids.push(await openTerminal(c, s.id));
    c.send({ type: "terminal-open", sessionId: s.id, cols: 80, rows: 24 });
    await waitFor(() => c.of("terminal-error").length === 1, "رفض الخامسة");
    expect(c.of("terminal-error")[0].message).toMatch(/إلى الحد الأقصى/);
    expect(ptys).toHaveLength(MAX_TERMINALS_PER_SESSION);

    c.send({ type: "terminal-close", terminalId: ids[0] });
    await waitFor(() => c.of("terminal-exit").some((e) => e.terminalId === ids[0]), "إغلاق");
    expect(ptys[0].killed).toBe(true);
    await openTerminal(c, s.id);
    expect(ptys).toHaveLength(MAX_TERMINALS_PER_SESSION + 1);
  });

  it("حذف الجلسة يقتل الصدفة وكل عملياتها الفرعية، وما تبقى عملية", async () => {
    const pids: number[] = [];
    const h = await boot((f, a, o) => {
      const p = nodePtySpawn(f, a, o);
      pids.push(p.pid);
      return p;
    });
    const c = await connect(h);
    const s = await startIn(c, repo, "worktree");
    const id = await openTerminal(c, s.id);
    // عملية فرعية طويلة داخل الصدفة تطبع رقمها
    // على ويندوز `$PID بعلامة ` حتى ما توسّعها الصدفة الخارجية برقمها هي
    const child = win ? "powershell.exe -NoProfile -Command \"Write-Output ('CHILD=' + `$PID + '=END'); Start-Sleep 600\"\r" : "sh -c 'echo CHILD=$$=END; sleep 600'\r";
    c.send({ type: "terminal-input", terminalId: id, data: child });
    await waitFor(() => /CHILD=(\d+)=END/.test(plainText(outputOf(c, id))), "تشغيل العملية الفرعية", 800);
    const childPid = Number(plainText(outputOf(c, id)).match(/CHILD=(\d+)=END/)![1]);
    // عملية فرعية فعلاً، مو الصدفة نفسها
    expect(childPid).not.toBe(pids[0]);
    expect(alive(pids[0])).toBe(true);
    expect(alive(childPid)).toBe(true);

    c.send({ type: "delete-session", sessionId: s.id });
    await waitFor(() => c.of("session-deleted").length === 1 || c.of("workspace-confirm").length === 1, "الحذف");
    expect(c.of("session-deleted")).toHaveLength(1);
    expect(c.of("terminal-exit").some((e) => e.terminalId === id)).toBe(true);
    await waitFor(() => !alive(pids[0]) && !alive(childPid), "موت العمليات", 200);
  });

  it("المخرجات تتجمع وتنعاد بعد إعادة الاتصال، وsync فيه الطرفيات الحيّة", async () => {
    const ptys: FakePty[] = [];
    const h = await boot((_f, _a, o) => {
      const p = new FakePty(o);
      ptys.push(p);
      return p;
    });
    const c = await connect(h);
    const s = await startIn(c, plain, "direct");
    const id = await openTerminal(c, s.id);
    for (let i = 0; i < 50; i++) ptys[0].emit(`سطر ${i}\r\n`);
    await waitFor(() => outputOf(c, id).includes("سطر 49"), "المخرجات");
    // الدفعات مجمّعة: أقل بكثير من 50 رسالة
    expect(c.of("terminal-output").length).toBeLessThan(10);
    c.ws.close();

    // مخرجات وصلت والواجهة مو متصلة ما تضيع
    ptys[0].emit("بعد الانقطاع\r\n");
    await new Promise((r) => setTimeout(r, 60));
    const c2 = await connect(h);
    expect(c2.of("terminal-opened").map((e) => e.terminalId)).toEqual([id]);
    const replay = outputOf(c2, id);
    expect(replay).toContain("سطر 0");
    expect(replay).toContain("بعد الانقطاع");
    expect(c2.of("sync").at(-1)!.terminalIds).toEqual([id]);

    // الحفظ محدود بآخر 200KB
    ptys[0].emit("x".repeat(TERMINAL_BUFFER_BYTES + 5000));
    await waitFor(() => outputOf(c2, id).length > TERMINAL_BUFFER_BYTES, "مخرجات كبيرة");
    const c3 = await connect(h);
    expect(Buffer.byteLength(outputOf(c3, id))).toBeLessThanOrEqual(TERMINAL_BUFFER_BYTES);
  });

  it("ما يُكتب أي محتوى من الطرفية في السجل (ولا في debug)، والبيئة بدون رمز الاتصال ومتغيرات SeeWork", async () => {
    const ptys: FakePty[] = [];
    const h = await boot((_f, _a, o) => {
      const p = new FakePty(o);
      ptys.push(p);
      return p;
    });
    const c = await connect(h);
    const s = await startIn(c, plain, "direct");
    const id = await openTerminal(c, s.id);
    c.send({ type: "terminal-input", terminalId: id, data: "echo SECRET-INPUT-7781\r" });
    await waitFor(() => ptys[0].written.length === 1, "الإدخال");
    ptys[0].emit("SECRET-OUTPUT-4419\r\n");
    await waitFor(() => outputOf(c, id).includes("SECRET-OUTPUT-4419"), "المخرجات");
    // إدخال أكبر من الحد يُرفض بدون ما يُكتب في السجل
    c.send({ type: "terminal-input", terminalId: id, data: "SECRET-BIG-" + "y".repeat(70 * 1024) });
    await waitFor(() => c.of("terminal-error").length === 1, "رفض الإدخال الكبير");
    ptys[0].exit(3);
    await waitFor(() => c.of("terminal-exit").some((e) => e.terminalId === id && e.code === 3), "الخروج");

    const text = logText();
    expect(text).not.toContain("SECRET-INPUT");
    expect(text).not.toContain("SECRET-OUTPUT");
    expect(text).not.toContain("SECRET-BIG");
    // الفتح والخروج بكوده مسجّلين
    expect(text).toContain("فُتحت طرفية");
    expect(text).toMatch(/انتهت الطرفية.*"code":3/);

    const env = ptys[0].opts.env;
    expect(Object.keys(env).some((k) => /^(VITE_)?SEEWORK_/i.test(k))).toBe(false);
    expect(Object.values(env).some((v) => v.includes(h.token))).toBe(false);
  });

  it("حفظ ودمج: الطرفيات تنقفل قبل الـ commit (ما يعدّل أمر فيها ملفات النسخة وسط الدمج)", async () => {
    const ptys: FakePty[] = [];
    /** عدد commits النسخة لحظة قتل كل طرفية */
    const commitsAtKill: number[] = [];
    let wt = "";
    const h = await boot((_f, _a, o) => {
      const p = new FakePty(o);
      const kill = p.kill.bind(p);
      p.kill = () => {
        commitsAtKill.push(Number(sh(wt, "rev-list", "--count", "HEAD")));
        kill();
      };
      ptys.push(p);
      return p;
    });
    const c = await connect(h);
    const s = await startIn(c, repo, "worktree");
    wt = s.cwd;
    writeFileSync(path.join(s.cwd, "a.txt"), "hello\nchanged\n");
    const id = await openTerminal(c, s.id);
    c.send({ type: "merge-workspace", sessionId: s.id, message: "دمج" });
    await waitFor(() => c.of("workspace-result").length > 0, "نتيجة الدمج");
    expect(c.of("workspace-result")[0].ok).toBe(true);
    expect(c.of("terminal-exit").some((e) => e.terminalId === id)).toBe(true);
    // انقتلت والنسخة لسا على commit البداية (قبل commit الدمج)
    expect(commitsAtKill).toEqual([1]);
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toContain("changed");
  }, 20_000);

  it("الجلسة المحذوفة ما تنفتح لها طرفية", async () => {
    const h = await boot(() => {
      throw new Error("ما لازم تنفتح");
    });
    const c = await connect(h);
    c.send({ type: "terminal-open", sessionId: "not-a-session", cols: 80, rows: 24 });
    await waitFor(() => c.of("terminal-error").length === 1, "الرفض");
    expect(c.of("terminal-error")[0].message).toBe("الجلسة غير موجودة");
  });
});

describe("إعداد الطرفية", () => {
  it("الصدفة: pwsh لو موجود وإلا powershell.exe، و$SHELL وإلا /bin/bash", () => {
    expect(defaultShell("win32", {}, () => "C:\\pwsh\\pwsh.exe").file).toBe("C:\\pwsh\\pwsh.exe");
    expect(defaultShell("win32", {}, () => null).file).toBe("powershell.exe");
    expect(defaultShell("linux", { SHELL: "/bin/zsh" }).file).toBe("/bin/zsh");
    expect(defaultShell("darwin", {}).file).toBe("/bin/bash");
  });

  it("البيئة: تحذف SEEWORK_ وأي قيمة فيها الرمز، وتبقي الباقي", () => {
    const env = terminalEnv({ PATH: "/usr/bin", SEEWORK_PORT: "1", VITE_SEEWORK_WS: "ws://x", OTHER: "abc-TOKEN123-def", npm_config_x: "1", HOME: "/h" }, ["TOKEN123"]);
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/h");
    for (const k of ["SEEWORK_PORT", "VITE_SEEWORK_WS", "OTHER", "npm_config_x"]) expect(env[k]).toBeUndefined();
  });
});

describe("releasePty", () => {
  it("يحرر المقابض بدون ما node-pty يقتل رقم الصدفة القديم (ممكن صار لبرنامج ثاني)", async () => {
    const killed: number[] = [];
    let ptyKills = 0;
    // نفس شكل WindowsTerminal: kill() يقتل كل رقم ترجعه _getConsoleProcessList (احتياطها: رقم الصدفة)
    const agent = { _getConsoleProcessList: async () => [4242], kill() { void agent._getConsoleProcessList().then((l) => killed.push(...l)); ptyKills++; } };
    const pty = { _agent: agent, kill: () => agent.kill() } as unknown as PtyProcess;
    releasePty(pty);
    await new Promise((r) => setTimeout(r, 10));
    expect(ptyKills).toBe(1);
    expect(killed).toEqual([]);
    // بدون _agent (لينكس وماك) أو kill يرمي: ما يطيح
    expect(() => releasePty({ kill: () => { throw new Error("gone"); } } as unknown as PtyProcess)).not.toThrow();
  });
});
