import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ENGINE_SETUP_SCOPE, WS_PROTOCOL, WS_TOKEN_PREFIX, acpConfirmText, setCustomEngines, type EngineStatus, type ServerEvent } from "@kecode/shared";
import { setCustomAcpSpecs } from "../src/engines/acp-agents.js";
import { CustomAcpAgents } from "../src/engines/acp-custom.js";
import { checkEngines, setupCommand, type Runner } from "../src/engines/check.js";
import { Logger, setLogger } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import type { PtyProcess, PtySpawnOptions, SpawnPty } from "../src/terminal.js";

let dir: string;
let logDir: string;
const servers: ServerHandle[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "kecode-setup-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "kecode-setup-log-"));
  process.env.KECODE_DATA_DIR = dir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  setCustomAcpSpecs([]);
  setCustomEngines([]);
  setLogger(null);
  for (const d of [dir, logDir]) rmSync(d, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, what = "الشرط", ms = 10_000) {
  const until = Date.now() + ms;
  while (!cond() && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

const logText = () =>
  readdirSync(logDir)
    .map((n) => readFileSync(path.join(logDir, n), "utf8"))
    .join("");

class FakePty implements PtyProcess {
  static seq = 950_000;
  readonly pid = FakePty.seq++;
  killed = false;
  private dataCb: ((d: string) => void) | null = null;
  private exitCb: ((e: { exitCode: number }) => void) | null = null;
  constructor(
    readonly file: string,
    readonly args: string[],
    readonly opts: PtySpawnOptions,
  ) {}
  onData(cb: (d: string) => void) {
    this.dataCb = cb;
  }
  onExit(cb: (e: { exitCode: number }) => void) {
    this.exitCb = cb;
  }
  write() {}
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

async function boot(statuses: () => EngineStatus[], extra: Record<string, unknown> = {}) {
  const ptys: FakePty[] = [];
  let checks = 0;
  const spawnPty: SpawnPty = (file, args, opts) => {
    const p = new FakePty(file, args, opts);
    ptys.push(p);
    return p;
  };
  const h = await startServer({
    port: 0,
    host: "127.0.0.1",
    checkEngines: async () => (checks++, statuses()),
    checkGit: async () => ({ installed: true, version: "2.45.0" }),
    spawnPty,
    ...extra,
  });
  servers.push(h);
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "engines-status"), "حالة المحرّكات عند الاتصال");
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const send = (cmd: Record<string, unknown>) => ws.send(JSON.stringify(cmd));
  return { h, ws, got, of, send, ptys, checks: () => checks, token: h.token };
}

describe("إعداد المحرّك من الواجهة: الرفض", () => {
  it("يرفض إجراءً مجهولاً، ومحرّكاً مجهولاً، وأي حقل زيادة (مثل نص أمر)، وما يفتح أي طرفية", async () => {
    const c = await boot(() => [{ engine: "grok", state: "not-installed" }]);
    const bad = [
      { type: "engine-setup", engine: "grok", action: "uninstall" },
      { type: "engine-setup", engine: "grok", action: "run" },
      { type: "engine-setup", engine: "grok" },
      { type: "engine-setup", engine: "no-such-engine", action: "install" },
      { type: "engine-setup", engine: "", action: "install" },
      { type: "engine-setup", engine: 5, action: "install" },
      { type: "engine-setup", engine: "grok", action: "install", command: "calc.exe" },
      { type: "engine-setup", engine: "grok", action: "install", cwd: "C:\\" },
      // OpenCode ما له أمر دخول، وClaude ما له أمر تحديث
      { type: "engine-setup", engine: "opencode", action: "login" },
      { type: "engine-setup", engine: "claude-code", action: "update" },
    ];
    for (const cmd of bad) c.send(cmd);
    await waitFor(() => c.of("engine-setup-error").length === bad.length, "رفض الكل");
    const messages = c.of("engine-setup-error").map((e) => e.message);
    expect(messages[0]).toBe("إجراء إعداد غير معروف.");
    expect(messages[3]).toBe("محرّك غير معروف.");
    expect(messages[6]).toMatch(/حقول غير مقبولة/);
    expect(messages[8]).toBe("ما فيه أمر تسجيل دخول لهذا المحرّك.");
    expect(messages[9]).toBe("ما فيه أمر تحديث لهذا المحرّك.");
    expect(c.ptys).toHaveLength(0);
    expect(c.of("terminal-opened")).toHaveLength(0);
    c.ws.close();
  });

  it("يرفض وكيلاً مضافاً من الإعدادات", async () => {
    const agents = new CustomAcpAgents(path.join(dir, "acp-agents.json")).load();
    const command = process.execPath;
    const args = ["agent.js"];
    const saved = agents.save({ label: "Mine", command, args, env: {}, confirm: acpConfirmText({ command, args, envKeys: [] }) }).agent;
    const c = await boot(() => [], { customAgents: agents, checkCustomEngine: async (engine: string) => ({ engine, state: "not-installed" }) });
    for (const action of ["install", "login", "update"]) c.send({ type: "engine-setup", engine: saved.id, action });
    await waitFor(() => c.of("engine-setup-error").length === 3, "رفض الوكيل المضاف");
    for (const e of c.of("engine-setup-error")) expect(e.message).toBe("الوكلاء المضافين من الإعدادات ما لهم تثبيت ولا تسجيل دخول من Kecode.");
    expect(c.ptys).toHaveLength(0);
    c.ws.close();
  });
});

describe("إعداد المحرّك من الواجهة: التشغيل", () => {
  it("الأمر اللي يشتغل من مواصفات المحرّك بالحرف، في طرفية مستقلة ببيئة منظّفة", async () => {
    process.env.KECODE_SETUP_TEST_SECRET = "x";
    try {
      const c = await boot(() => [{ engine: "grok", state: "not-installed" }]);
      c.send({ type: "engine-setup", engine: "grok", action: "install" });
      await waitFor(() => c.of("terminal-opened").length === 1, "فتح الطرفية");
      const expected = process.platform === "win32" ? "irm https://x.ai/cli/install.ps1 | iex" : "curl -fsSL https://x.ai/cli/install.sh | bash";
      expect(setupCommand("grok", "install")).toBe(expected);
      const [pty] = c.ptys;
      expect(pty.args.at(-1)).toBe(expected);
      if (process.platform === "win32") {
        expect(path.basename(pty.file).toLowerCase()).toMatch(/^(pwsh|powershell)(\.exe)?$/);
        expect(pty.args).toEqual(["-NoLogo", "-NoProfile", "-Command", expected]);
      } else expect(pty.args).toEqual(["-c", expected]);
      expect(pty.opts.cwd).toBe(os.homedir());
      // نفس تنظيف terminal.ts: بدون KECODE_ وبدون رمز الاتصال
      expect(Object.keys(pty.opts.env).filter((k) => /KECODE_/i.test(k))).toEqual([]);
      expect(Object.values(pty.opts.env).some((v) => v.includes(c.token))).toBe(false);
      // الطرفية مو مربوطة بجلسة، والحدث فيه الأمر اللي اشتغل
      const opened = c.of("terminal-opened")[0];
      expect(opened.sessionId).toBe(ENGINE_SETUP_SCOPE);
      expect(opened.setup).toEqual({ engine: "grok", action: "install", command: expected });

      // نفس المحرّك مرتين وهو شغّال: يرفض الثاني
      c.send({ type: "engine-setup", engine: "grok", action: "install" });
      await waitFor(() => c.of("engine-setup-error").length === 1, "رفض التشغيل المكرر");
      expect(c.ptys).toHaveLength(1);
      c.ws.close();
    } finally {
      delete process.env.KECODE_SETUP_TEST_SECRET;
    }
  });

  it("الدخول والتحديث يشغّلون أوامر المواصفات", async () => {
    const c = await boot(() => []);
    c.send({ type: "engine-setup", engine: "codex", action: "update" });
    c.send({ type: "engine-setup", engine: "antigravity", action: "login" });
    await waitFor(() => c.ptys.length === 2 && c.of("terminal-opened").length === 2, "طرفيتين");
    expect(c.ptys[0].args.at(-1)).toBe("npm install -g @openai/codex@latest");
    expect(c.ptys[1].args.at(-1)).toBe("agy acp --login");
    c.ws.close();
  });

  it("بعد خروج الطرفية: إعادة فحص، ونتيجة بالحالة الجديدة، وسطر سجل بدون المخرجات", async () => {
    let installed = false;
    const c = await boot(() => [installed ? { engine: "gemini", state: "ready", version: "1.0.0" } : { engine: "gemini", state: "not-installed", installCommand: "npm install -g @google/gemini-cli" }]);
    const before = c.checks();
    c.send({ type: "engine-setup", engine: "gemini", action: "install" });
    await waitFor(() => c.of("terminal-opened").length === 1, "فتح الطرفية");
    const terminalId = c.of("terminal-opened")[0].terminalId;
    c.ptys[0].emit("SECRET-ACCOUNT-OUTPUT user@example.com\r\n");
    await waitFor(() => c.of("terminal-output").length > 0, "المخرجات");
    // ما ينعاد الفحص قبل الخروج
    expect(c.checks()).toBe(before);
    installed = true;
    c.ptys[0].exit(0);
    await waitFor(() => c.of("engine-setup-done").length === 1, "النتيجة");
    expect(c.checks()).toBe(before + 1);
    expect(c.of("engine-setup-done")[0]).toEqual({ type: "engine-setup-done", engine: "gemini", action: "install", terminalId, code: 0, state: "ready" });
    expect(c.of("engines-status").at(-1)!.statuses).toEqual([{ engine: "gemini", state: "ready", version: "1.0.0" }]);
    // ما يشتغل شي ثاني تلقائياً بعد إعادة الفحص
    await new Promise((r) => setTimeout(r, 200));
    expect(c.ptys).toHaveLength(1);

    await waitFor(() => logText().includes("انتهى أمر إعداد المحرّك"), "سطر السجل");
    const lines = logText().split("\n").filter((l) => l.includes("انتهى أمر إعداد المحرّك"));
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]) as { engine?: string; data?: { action?: string; startedAt?: string; code?: number } };
    expect(entry.engine).toBe("gemini");
    expect(entry.data).toMatchObject({ action: "install", code: 0 });
    expect(Number.isNaN(Date.parse(entry.data!.startedAt!))).toBe(false);
    expect(logText()).not.toContain("SECRET-ACCOUNT-OUTPUT");
    expect(logText()).not.toContain("user@example.com");
    c.ws.close();
  });
});

describe("أوامر الإعداد = أوامر حالة الفحص", () => {
  it("التثبيت والدخول اللي تعرضهم الواجهة هم نفس اللي يشغّلهم الخادم", async () => {
    const notFound: Runner = async () => ({ kind: "not-found" });
    const statuses = await checkEngines(notFound, process.platform, async () => ({ state: "ready" }));
    for (const s of statuses) {
      expect(setupCommand(s.engine, "install")).toBe(s.installCommand);
      expect(setupCommand(s.engine, "login")).toBe(s.loginCommand || null);
    }
    // إصدار Codex قديم: أمر التحديث المعروض = أمر update
    const oldCodex: Runner = async (command) => (command === "codex" ? { kind: "done", code: 0, stdout: "codex-cli 0.0.1", stderr: "" } : { kind: "not-found" });
    const codex = (await checkEngines(oldCodex, process.platform, async () => ({ state: "ready" }))).find((s) => s.engine === "codex")!;
    expect(codex.state).toBe("unsupported");
    expect(setupCommand("codex", "update")).toBe(codex.installCommand);
  });
});
