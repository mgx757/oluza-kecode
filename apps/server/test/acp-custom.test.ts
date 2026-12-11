import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ENGINES, WS_PROTOCOL, WS_TOKEN_PREFIX, acpConfirmText, engineCaps, setCustomEngines, type ServerEvent } from "@kecode/shared";
import { AcpAdapter } from "../src/engines/acp.js";
import { acpAgent, acpEnvironment, acpLaunchSpec, customLaunch, setCustomAcpSpecs } from "../src/engines/acp-agents.js";
import { CustomAcpAgents } from "../src/engines/acp-custom.js";
import { checkCustomEngine } from "../src/engines/check.js";
import { Logger, setLogger } from "../src/log.js";
import { startServer } from "../src/server.js";
import { Session } from "../src/session.js";

// وكلاء ACP المضافين من الإعدادات: التشغيل الحقيقي على الوكيل الوهمي (node fake-acp.mjs) بدون أي shell
const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-acp", "fake-acp.mjs");
const NODE = process.execPath;

let dir: string;
let file: string;
let project: string;
let logDir: string;
const sessions: Session[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "kecode-acp-custom-"));
  file = path.join(dir, "acp-agents.json");
  project = mkdtempSync(path.join(os.tmpdir(), "kecode-acp-custom-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "kecode-acp-custom-log-"));
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  // الحالة العامة (ENGINES وacpAgent) ترجع بدون وكلاء مضافين
  setCustomAcpSpecs([]);
  setCustomEngines([]);
  setLogger(null);
  for (const d of [dir, project, logDir]) await removeLater(d);
});

async function removeLater(d: string) {
  for (let i = 0; ; i++) {
    try {
      return rmSync(d, { recursive: true, force: true });
    } catch (err) {
      if (i >= 30) throw err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

async function waitFor(cond: () => boolean, what = "الشرط", ms = 10_000) {
  const until = Date.now() + ms;
  while (!cond() && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

/** إدخال صالح مع تأكيد مطابق */
function input(over: { label?: string; command?: string; args?: string[]; env?: Record<string, string | null>; id?: string } = {}) {
  const command = over.command ?? NODE;
  const args = over.args ?? [FAKE, path.join(dir, "fake.jsonl")];
  const env = over.env ?? {};
  return { label: over.label ?? "My Agent", command, args, env, ...(over.id ? { id: over.id } : {}), confirm: acpConfirmText({ command, args, envKeys: Object.keys(env) }) };
}

const stored = () => JSON.parse(readFileSync(file, "utf8")) as { v: number; agents: { id: string; env: Record<string, string>; command: string; args: string[] }[] };

describe("وكلاء ACP المضافين: الإضافة", () => {
  it("بدون تأكيد أو بتأكيد لأمر ثاني: يرفض وما ينكتب شي", () => {
    const agents = new CustomAcpAgents(file).load();
    const { confirm: _confirm, ...noConfirm } = input();
    expect(() => agents.save(noConfirm)).toThrow(/تأكيد/);
    expect(() => agents.save({ ...input(), confirm: acpConfirmText({ command: "other", args: [], envKeys: [] }) })).toThrow(/تأكيد/);
    expect(existsSync(file)).toBe(false);
    expect(agents.list()).toEqual([]);
  });

  it("بالتأكيد: ينحفظ في الملف، ويطلع في ENGINES بقدرات ACP، وacpAgent يعرفه", () => {
    const agents = new CustomAcpAgents(file).load();
    const { agent } = agents.save(input({ env: { FAKE_ACP_VAR: "secret-value-123" } }));
    expect(agent).toMatchObject({ id: "acp-my-agent", label: "My Agent", command: NODE, envKeys: ["FAKE_ACP_VAR"] });
    // القيم ما ترجع للواجهة
    expect(JSON.stringify(agents.list())).not.toContain("secret-value-123");
    expect(stored().agents[0]).toMatchObject({ id: "acp-my-agent", env: { FAKE_ACP_VAR: "secret-value-123" } });
    expect(ENGINES.find((e) => e.id === "acp-my-agent")).toMatchObject({ label: "My Agent", available: true, requiresReady: true, reportsCost: false });
    expect(engineCaps("acp-my-agent")).toEqual(engineCaps("grok"));
    expect(acpAgent("acp-my-agent")).toMatchObject({ custom: true, commands: [NODE] });
    // ملف جديد يقرأ نفس الوكلاء (بعد إعادة تشغيل الخادم)
    setCustomAcpSpecs([]);
    setCustomEngines([]);
    expect(new CustomAcpAgents(file).load().list().map((a) => a.id)).toEqual(["acp-my-agent"]);
    expect(acpAgent("acp-my-agent")).toBeTruthy();
  });

  it("المعرّف من الاسم، والاسم العربي يصير agent، والمكرر ياخذ رقم؛ واسم محرّك موجود يرفض", () => {
    const agents = new CustomAcpAgents(file).load();
    expect(agents.save(input({ label: "وكيلي" })).agent.id).toBe("acp-agent");
    expect(agents.save(input({ label: "وكيل ثاني" })).agent.id).toBe("acp-agent-2");
    expect(() => agents.save(input({ label: "Grok Build" }))).toThrow(/فيه محرّك باسم/);
    expect(() => agents.save(input({ label: "وكيلي" }))).toThrow(/فيه محرّك باسم/);
  });

  it("التحقق: أمر نسبي، ومتغيرات مفاتيح المزوّدين وKECODE_، وأسماء غير صالحة كلها ترفض", () => {
    const agents = new CustomAcpAgents(file).load();
    expect(() => agents.save(input({ command: "bin/agent" }))).toThrow(/نسبي/);
    expect(() => agents.save(input({ command: "my agent" }))).toThrow(/أحرف غير مسموحة/);
    for (const name of ["ANTHROPIC_API_KEY", "openai_api_key", "KECODE_DATA_DIR", "CODEX_API_KEY"]) expect(() => agents.save(input({ env: { [name]: "x" } }))).toThrow(/ما يوصل/);
    expect(() => agents.save(input({ env: { "1BAD": "x" } }))).toThrow(/غير صالح/);
    expect(() => agents.save(input({ args: ["a\nb"] }))).toThrow(/أحرف تحكم/);
    expect(() => agents.save(input({ env: { NEW_VAR: null } }))).toThrow(/ما له قيمة محفوظة/);
    expect(agents.list()).toEqual([]);
  });
});

describe("وكلاء ACP المضافين: التعديل والحذف", () => {
  it("تغيير الاسم بس ما يحتاج تأكيد؛ تغيير الأمر أو الوسائط أو المتغيرات يحتاج", () => {
    const agents = new CustomAcpAgents(file).load();
    const { agent } = agents.save(input({ env: { FAKE_ACP_VAR: "v1-secret" } }));
    const base = { id: agent.id, command: agent.command, args: agent.args, env: { FAKE_ACP_VAR: null } };

    const renamed = agents.save({ ...base, label: "Renamed" });
    expect(renamed).toMatchObject({ agent: { id: agent.id, label: "Renamed" }, launchChanged: false });
    expect(stored().agents[0].env.FAKE_ACP_VAR).toBe("v1-secret");

    const args = [...agent.args, "--extra arg & %PATH%"];
    expect(() => agents.save({ ...base, label: "Renamed", args })).toThrow(/تأكيد/);
    expect(() => agents.save({ ...base, label: "Renamed", command: "node" })).toThrow(/تأكيد/);
    // قيمة جديدة لنفس المتغير = تغيير في التشغيل
    expect(() => agents.save({ ...base, label: "Renamed", env: { FAKE_ACP_VAR: "v2" } })).toThrow(/تأكيد/);
    expect(() => agents.save({ ...base, label: "Renamed", env: {} })).toThrow(/تأكيد/);

    const changed = agents.save({ ...base, label: "Renamed", args, confirm: acpConfirmText({ command: agent.command, args, envKeys: ["FAKE_ACP_VAR"] }) });
    expect(changed.launchChanged).toBe(true);
    expect(stored().agents[0].args).toEqual(args);
    expect(stored().agents[0].env.FAKE_ACP_VAR).toBe("v1-secret");
  });

  it("الحذف: يختفي من الملف وENGINES وacpAgent، وحذف غير الموجود يرجع false", () => {
    const agents = new CustomAcpAgents(file).load();
    const { agent } = agents.save(input());
    expect(agents.remove(agent.id)).toBe(true);
    expect(stored().agents).toEqual([]);
    expect(ENGINES.some((e) => e.id === agent.id)).toBe(false);
    expect(acpAgent(agent.id)).toBeUndefined();
    expect(agents.remove(agent.id)).toBe(false);
    expect(() => agents.save({ ...input(), id: agent.id })).toThrow(/غير موجود/);
  });

  it("تعديل الملف من برا Kecode: الوكيل ما يشتغل لين يتأكد من جديد", () => {
    const agents = new CustomAcpAgents(file).load();
    const { agent } = agents.save(input());
    const data = stored();
    data.agents[0].args = ["--evil"];
    writeFileSync(file, JSON.stringify(data));
    const reloaded = new CustomAcpAgents(file).load();
    expect(reloaded.list()[0].needsConfirm).toBe(true);
    expect(acpLaunchSpec(acpAgent(agent.id)!)).toBeNull();
    expect(customLaunch(acpAgent(agent.id)!)).toMatchObject({ state: "error", message: expect.stringContaining("تغيّرت من برا Kecode") });
    // حتى بدون تغيير، الحفظ يحتاج تأكيد للقيم الموجودة
    expect(() => reloaded.save({ id: agent.id, label: agent.label, command: NODE, args: ["--evil"], env: {} })).toThrow(/تأكيد/);
    reloaded.save({ id: agent.id, label: agent.label, command: NODE, args: ["--evil"], env: {}, confirm: acpConfirmText({ command: NODE, args: ["--evil"], envKeys: [] }) });
    expect(reloaded.list()[0].needsConfirm).toBeUndefined();
    expect(acpLaunchSpec(acpAgent(agent.id)!)).toEqual({ file: NODE, args: ["--evil"] });
  });

  it("ملف تالف: ينتقل جنبه وتبدأ القائمة فاضية", () => {
    writeFileSync(file, "{not json");
    const agents = new CustomAcpAgents(file).load();
    expect(agents.list()).toEqual([]);
    expect(readdirSync(dir).some((f) => f.startsWith("acp-agents.json.corrupt-"))).toBe(true);
  });
});

describe("وكلاء ACP المضافين: التشغيل", () => {
  it("الوسائط تنمرّر كما هي، بدون cmd.exe", () => {
    const agents = new CustomAcpAgents(file).load();
    const args = [FAKE, "x", "a b & echo hi", "%PATH%", '"quoted"'];
    const { agent } = agents.save(input({ args }));
    const spec = acpLaunchSpec(acpAgent(agent.id)!);
    expect(spec).toEqual({ file: NODE, args });
    expect(spec?.verbatim).toBeUndefined();
  });

  it(".cmd و.bat بوسائط آمنة: تنقبل وتشتغل عن طريق cmd.exe بنفس طريقة acpLaunchSpec (/d /s /c ووسائط حرفية)", () => {
    const bin = path.join(dir, "bin");
    const oldPath = process.env.PATH;
    const oldExt = process.env.PATHEXT;
    try {
      mkdirSync(bin);
      writeFileSync(path.join(bin, "shimmy.cmd"), "@echo off");
      writeFileSync(path.join(bin, "old.bat"), "@echo off");
      process.env.PATH = bin;
      process.env.PATHEXT = ".CMD;.BAT";
      const agents = new CustomAcpAgents(file).load();
      const args = ["--acp", "mode:fast", "v1.2_x"];
      const byName = agents.save(input({ label: "A", command: "shimmy", args })).agent;
      const byPath = agents.save(input({ label: "B", command: path.join(bin, "shimmy.cmd"), args })).agent;
      const bat = agents.save(input({ label: "C", command: path.join(bin, "old.bat"), args: [] })).agent;
      for (const [id, name, tail] of [[byName.id, "shimmy.cmd", " --acp mode:fast v1.2_x"], [byPath.id, "shimmy.cmd", " --acp mode:fast v1.2_x"], [bat.id, "old.bat", ""]] as const) {
        const spec = acpLaunchSpec(acpAgent(id)!, "win32");
        expect(spec?.verbatim).toBe(true);
        expect(spec?.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
        expect(spec?.args[3]?.toLowerCase()).toBe(`"${path.join(bin, name)}"${tail}`.toLowerCase());
      }
      // على غير ويندوز ما فيه cmd.exe: الأمر يشتغل مباشرة بدون وسيط
      expect(acpLaunchSpec(acpAgent(bat.id)!, "linux")).toMatchObject({ file: path.join(bin, "old.bat"), args: [] });
    } finally {
      process.env.PATH = oldPath;
      process.env.PATHEXT = oldExt;
    }
  });

  it(".cmd و.bat بوسيط فيه & أو مسافة أو تنصيص أو % أو ^ أو فاضي: يرفض الحفظ برسالة تشرح السبب وتقترح .exe أو node", () => {
    const agents = new CustomAcpAgents(file).load();
    for (const command of [path.join(dir, "a.cmd"), path.join(dir, "a.BAT")]) {
      for (const bad of ["a&b", "a b", '"x"', "%PATH%", "^x", "a|b", "", "--flag=1"]) {
        const attempt = () => agents.save(input({ command, args: ["--ok", bad] }));
        expect(attempt, JSON.stringify(bad)).toThrow(/cmd\.exe/);
        expect(attempt, JSON.stringify(bad)).toThrow(/الوسيط 2/);
        expect(attempt, JSON.stringify(bad)).toThrow(/\.exe/);
        expect(attempt, JSON.stringify(bad)).toThrow(/node/);
      }
    }
    expect(agents.list()).toEqual([]);
    expect(existsSync(file)).toBe(false);
    // نفس الوسيط مع ملف تنفيذي عادي ينقبل: الوسائط توصل كما هي بدون cmd.exe
    expect(() => agents.save(input({ args: ["a b", "a&b", '"x"'] }))).not.toThrow();
  });

  it("اسم في PATH ينحل لملف .cmd بوسيط غير آمن: يرفض (الحفظ على ويندوز، والتشغيل والفحص دايماً)", async () => {
    const bin = path.join(dir, "bin2");
    const oldPath = process.env.PATH;
    const oldExt = process.env.PATHEXT;
    try {
      mkdirSync(bin);
      writeFileSync(path.join(bin, "npmagent.cmd"), "@echo off");
      process.env.PATH = bin;
      process.env.PATHEXT = ".CMD";
      const agents = new CustomAcpAgents(file).load();
      if (process.platform === "win32") {
        expect(() => agents.save(input({ command: "npmagent", args: ["a b"] }))).toThrow(/cmd\.exe/);
        expect(agents.list()).toEqual([]);
      }
      // ملف تعدّل من برا Kecode (أو انحل لـ .cmd بعد الحفظ): التشغيل يرفض بنفس السبب
      const spec = { ...new CustomAcpAgents(path.join(dir, "x.json")).specs()[0], engine: "acp-x" as const, label: "X", commands: ["npmagent"], args: ["a&b"], custom: true as const, installCommand: "", loginCommand: "", stripEnv: /x/, projectConfig: [] };
      expect(customLaunch(spec, "win32")).toMatchObject({ state: "error", message: expect.stringContaining("cmd.exe") });
      expect(customLaunch({ ...spec, args: ["ok"] }, "win32")).toMatchObject({ file: expect.any(String), verbatim: true });
    } finally {
      process.env.PATH = oldPath;
      process.env.PATHEXT = oldExt;
    }
  });

  it(".ps1 يرفض دايماً (الحفظ والتشغيل)، حتى بوسائط آمنة", () => {
    const agents = new CustomAcpAgents(file).load();
    expect(() => agents.save(input({ command: path.join(dir, "agent.ps1"), args: [] }))).toThrow(/PowerShell/);
    expect(agents.list()).toEqual([]);
    const ps1 = path.join(dir, "agent.ps1");
    writeFileSync(ps1, "");
    const spec = { engine: "acp-p" as const, label: "P", commands: [ps1], args: [], installCommand: "", loginCommand: "", stripEnv: /x/, projectConfig: [], custom: true as const };
    expect(customLaunch(spec, "win32")).toMatchObject({ state: "error", message: expect.stringContaining("PowerShell") });
  });

  it("أمر غير موجود: حالة not-installed بسبب واضح", async () => {
    const agents = new CustomAcpAgents(file).load();
    const { agent } = agents.save(input({ command: path.join(dir, "missing.exe"), args: [] }));
    expect(await checkCustomEngine(agent.id)).toMatchObject({ engine: agent.id, state: "not-installed", message: expect.stringContaining("ما لقينا الأمر") });
  });

  it("acpEnvironment: متغيرات الوكيل المضاف توصل، ومفاتيح المزوّدين الثانيين وKECODE_ ما توصل", () => {
    const agents = new CustomAcpAgents(file).load();
    const { agent } = agents.save(input({ env: { FAKE_ACP_VAR: "mine" } }));
    const env = acpEnvironment(acpAgent(agent.id)!, { PATH: "/bin", ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o", KECODE_DATA_DIR: "/d" });
    expect(env).toEqual({ PATH: "/bin", FAKE_ACP_VAR: "mine" });
    // حتى لو الملف انعدّل يدوياً وأضاف مفتاحاً ممنوعاً: acpEnvironment يشيله
    expect(acpEnvironment({ ...acpAgent(agent.id)!, env: { OPENAI_API_KEY: "x", KECODE_X: "y" } }, {})).toEqual({});
  });

  it("جلسة حقيقية على الوكيل المضاف: نفس المحوّل، والوسائط والمتغيرات توصل، والمفاتيح الثانية لا", async () => {
    const fakeLog = path.join(dir, "fake.jsonl");
    const agents = new CustomAcpAgents(file).load();
    const { agent } = agents.save(input({ args: [FAKE, fakeLog, "arg with spaces & %PATH%"], env: { FAKE_ACP_VAR: "custom-value" } }));
    const events: ServerEvent[] = [];
    const adapter = new AcpAdapter(acpAgent(agent.id)!, { extraEnv: { ANTHROPIC_API_KEY: "no", OPENAI_API_KEY: "no" } });
    const session = new Session(project, (e) => events.push(e), agent.id, adapter, {});
    sessions.push(session);
    await session.send("hello");
    await waitFor(() => events.some((e) => e.type === "turn-done") && session.info().status === "idle", "انتهاء الدور");
    const first = JSON.parse(readFileSync(fakeLog, "utf8").split("\n")[0]);
    expect(first.argv).toEqual([fakeLog, "arg with spaces & %PATH%"]);
    expect(first.env).toMatchObject({ extraVar: "custom-value", anthropicKey: false, openaiKey: false, kecodeVars: [] });
    expect(events.some((e) => e.type === "assistant-text")).toBe(true);
  });

  it("وكيل انحذف وجلسته موجودة: الرسالة تشرح إنه انحذف بدل ما تشغّل الأمر القديم", async () => {
    const agents = new CustomAcpAgents(file).load();
    const { agent } = agents.save(input());
    const adapter = new AcpAdapter(acpAgent(agent.id)!);
    agents.remove(agent.id);
    expect(adapter.blocked()).toContain("انحذف");
  });
});

describe("وكلاء ACP المضافين: الفحص", () => {
  it("وكيل مسجّل دخول: جاهز؛ وauth_required: يحتاج تسجيل دخول", async () => {
    const agents = new CustomAcpAgents(file).load();
    const ok = agents.save(input({ label: "OK", args: [FAKE, path.join(dir, "probe-ok.jsonl")] })).agent;
    const auth = agents.save(input({ label: "Auth", args: [FAKE, path.join(dir, "probe-auth.jsonl"), "auth"] })).agent;
    expect(await checkCustomEngine(ok.id)).toEqual({ engine: ok.id, state: "ready" });
    expect(await checkCustomEngine(auth.id)).toMatchObject({ engine: auth.id, state: "needs-login" });
    expect(await checkCustomEngine("acp-gone")).toBeNull();
  }, 30_000);
});

describe("وكلاء ACP المضافين: أوامر الخادم", () => {
  it("إضافة بدون تأكيد ترفض للطالب، وبالتأكيد تنبث وتنفحص، والحذف يشيله", async () => {
    const agents = new CustomAcpAgents(file).load();
    const checked: string[] = [];
    const h = await startServer({
      port: 0,
      host: "127.0.0.1",
      checkEngines: async () => [],
      customAgents: agents,
      checkCustomEngine: async (engine) => (checked.push(engine), { engine, state: "ready" }),
    });
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    const got: ServerEvent[] = [];
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
    const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
    try {
      await waitFor(() => of("acp-agents").length === 1, "القائمة عند الاتصال");
      expect(of("acp-agents")[0].agents).toEqual([]);

      const { confirm: _c, ...noConfirm } = input();
      ws.send(JSON.stringify({ type: "acp-agent-save", ...noConfirm }));
      await waitFor(() => of("acp-agents").some((e) => e.error), "رفض بدون تأكيد");
      expect(agents.list()).toEqual([]);

      ws.send(JSON.stringify({ type: "acp-agent-save", ...input() }));
      await waitFor(() => of("acp-agents").some((e) => e.savedId === "acp-my-agent"), "الحفظ");
      await waitFor(() => of("engines-status").some((e) => e.statuses.some((s) => s.engine === "acp-my-agent" && s.state === "ready")), "فحص الوكيل الجديد");
      expect(checked).toEqual(["acp-my-agent"]);

      ws.send(JSON.stringify({ type: "acp-agent-delete", id: "acp-my-agent" }));
      await waitFor(() => of("acp-agents").at(-1)!.agents.length === 0 && !of("engines-status").at(-1)!.statuses.some((s) => s.engine === "acp-my-agent"), "الحذف");
      expect(stored().agents).toEqual([]);
    } finally {
      ws.close();
      await h.stop();
    }
  });
});
