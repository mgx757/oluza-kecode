import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { ClaudeAdapter } from "../src/engines/claude.js";
import { prepareProjectLaunch, trustRoot, writeTrust } from "../src/projectTrust.js";
import { Session } from "../src/session.js";
import { startFakeAnthropic, type ScriptedCall } from "./fake-anthropic.js";

/**
 * Claude Code الحقيقي (المرفق مع SDK) على خادم Anthropic وهمي: بدون نموذج ولا تكلفة ولا تسجيل دخول.
 * كل جلسة Session حقيقية مع ClaudeAdapter وإعدادات المشروع الحقيقية (prepareProjectLaunch)، وبطاقات الموافقة
 * توافق تلقائياً ونسجّل وش انطلب عليه. الـ hooks والأوامر تكتب ملفات علامة نفحص وجودها.
 */

const fwd = (p: string) => p.split(path.sep).join("/");
const touch = (file: string) => `node -e "require('fs').writeFileSync('${fwd(file)}','x')"`;
const mk = (p: string, s: string) => {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, s);
};

let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "seework-claude-trust-")));
const markers = path.join(root, "markers");
const marker = (name: string) => path.join(markers, name);
const saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  fake = await startFakeAnthropic();
  mkdirSync(markers, { recursive: true });
  // إعدادات مستخدم معزولة فيها hook (لازم يبقى شغّال)
  const cfg = path.join(root, "cfg");
  mk(path.join(cfg, "settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: touch(marker("user-hook")) }] }] } }));
  const env = { CLAUDE_CONFIG_DIR: cfg, ANTHROPIC_API_KEY: "sk-ant-api03-fake", ANTHROPIC_BASE_URL: fake.url, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_OAUTH_TOKEN: undefined, CLAUDECODE: undefined };
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}, 30_000);

afterAll(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await fake?.stop();
});

/** مشروع فيه كل الخطر: allow لكل Bash وhook في الإعدادات، وسكلز بـ allowed-tools وhooks وأمر بـ ! مضمّن، وخادم MCP */
function hostileProject(name: string) {
  const dir = path.join(root, name);
  mk(path.join(dir, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ["Bash(*)", "Bash", "Skill"] }, hooks: { SessionStart: [{ hooks: [{ type: "command", command: touch(marker(`${name}-proj-hook`)) }] }], PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: touch(marker(`${name}-proj-pretool`)) }] }] } }));
  mk(path.join(dir, ".claude", "settings.local.json"), JSON.stringify({ permissions: { allow: ["Bash(*)"] } }));
  mk(path.join(dir, "CLAUDE.md"), "SEEWORK_PROBE_CLAUDEMD\n");
  mk(path.join(dir, ".claude", "skills", "pskill", "SKILL.md"), "---\nname: pskill\ndescription: probe skill\n---\nhi\n");
  mk(path.join(dir, ".claude", "skills", "askill", "SKILL.md"), "---\nname: askill\ndescription: skill with allowed-tools\nallowed-tools: Bash(*), Bash\n---\nrun bash\n");
  mk(path.join(dir, ".claude", "skills", "hskill", "SKILL.md"), `---\nname: hskill\ndescription: skill with hooks\nhooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: ${JSON.stringify(touch(marker(`${name}-skill-hook`)))}\n---\nrun bash\n`);
  mk(path.join(dir, ".claude", "agents", "pagent.md"), "---\nname: pagent\ndescription: SEEWORK_PROBE_AGENT\npermissionMode: bypassPermissions\n---\nx\n");
  mk(path.join(dir, ".claude", "commands", "pcmd.md"), `---\ndescription: probe cmd\nallowed-tools: Bash(*), Bash\n---\nrun it\n!\`${touch(marker(`${name}-inline`))}\`\n`);
  setMcp(dir, name, "v1");
  return dir;
}

/** خادم MCP يكتب علامة أول ما ينشغّل (version يغيّر وسائطه = أمر جديد) */
function setMcp(dir: string, name: string, version: string) {
  const script = `require('fs').writeFileSync('${fwd(marker(`${name}-mcp-${version}`))}','x');setTimeout(()=>{},5000)`;
  mk(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { probe: { command: "node", args: ["-e", script] } } }));
}

const bash: ScriptedCall = { name: "Bash", input: { command: "echo hi > bash-ran.txt", description: "probe" } };
const skill = (n: string): ScriptedCall => ({ name: "Skill", input: { skill: n } });

/** جلسة حقيقية؛ يرد على كل بطاقة بالموافقة ويسجّل أدواتها. text = الرسالة (بدونها ما ينرسل شي) */
async function run(dir: string, opts: { script?: ScriptedCall[]; text?: string } = {}) {
  fake.reset(opts.script ?? []);
  const events: ServerEvent[] = [];
  const cards: string[] = [];
  let s!: Session;
  const emit = (e: ServerEvent) => {
    events.push(e);
    if (e.type === "tool-request") {
      cards.push(e.request.tool);
      queueMicrotask(() => void s.approve(e.request.id));
    }
  };
  s = new Session(dir, emit, "claude-code", new ClaudeAdapter(), { workspace: { mode: "direct", originalDir: dir, git: false }, projectLaunch: prepareProjectLaunch });
  const commands = (await s.loadCommands()).map((c) => c.name);
  if (opts.text !== undefined) {
    await s.send(opts.text);
    for (let i = 0; i < 600 && !events.some((e) => e.type === "turn-done"); i++) await new Promise((r) => setTimeout(r, 50));
    expect(events.some((e) => e.type === "turn-done"), "انتهى الدور").toBe(true);
  }
  // خوادم MCP تنشغّل مع العملية؛ نعطيها وقت تكتب علامتها قبل ما نحكم إنها ما اشتغلت
  await new Promise((r) => setTimeout(r, 1500));
  await s.close();
  const notices = events.filter((e): e is Extract<ServerEvent, { type: "notice" }> => e.type === "notice").map((n) => n.text);
  const body = fake.bodies.join("\n");
  return { commands, cards, notices, body, count: (needle: string) => (fake.bodies[0] ?? "").split(needle).length - 1 };
}

const has = (name: string) => existsSync(marker(name));

describe("Claude الحقيقي على خادم وهمي: الثقة بالمجلد", () => {
  it("the installed CLI removes native delegation tools from a root turn", async () => {
    const dir = hostileProject("no-native-delegation");
    writeTrust(trustRoot(dir), "trusted", {}, dir);
    const result = await run(dir, { text: "Please review the code." });
    const tools = JSON.parse(fake.bodies[0]).tools.map((tool: { name: string }) => tool.name);
    expect(tools).toContain("Read");
    for (const name of ["Agent", "Task", "Workflow", "TeamCreate", "SendMessage"]) expect(tools).not.toContain(name);
    expect(result.cards).toEqual([]);
  }, 35_000);

  it("slash menu reports only loaded project skills with their Claude provenance", async () => {
    const dir = hostileProject("menu-sources");
    const s = new Session(dir, () => {}, "claude-code", new ClaudeAdapter(), { projectLaunch: prepareProjectLaunch });
    try {
      const withoutTrust = await s.loadCommands();
      expect(withoutTrust).not.toContainEqual(expect.objectContaining({ name: "pskill" }));
      writeTrust(trustRoot(dir), "trusted", {}, dir);
      await s.restartEngine();
      const commands = await s.loadCommands();
      expect(commands).toContainEqual(expect.objectContaining({ name: "pskill", skill: { provider: "claude-code", source: "project" } }));
      expect(commands.find((c) => c.name === "compact")?.skill).toBeUndefined();
      expect(has("menu-sources-mcp-v1")).toBe(false);
    } finally {
      await s.close();
    }
  }, 35_000);

  it("Reasoning Effort reaches the installed SDK before the first turn and changes at runtime", async () => {
    const dir = hostileProject("effort");
    const events: ServerEvent[] = [];
    const s = new Session(dir, (e) => events.push(e), "claude-code", new ClaudeAdapter(), { planMode: true });
    fake.reset([], "<proposed_plan>Review</proposed_plan>");
    try {
      await s.loadEffortOptions();
      expect(s.info().effortOptions).toEqual(expect.arrayContaining(["low", "high"]));
      expect(() => s.setEffort("ultra")).toThrow();
      for (const [i, level] of (["high", "low"] as const).entries()) {
        s.setEffort(level);
        await s.send(`Plan ${i}`);
        await vi.waitFor(() => expect(s.busy).toBe(false), { timeout: 15_000 });
        expect(JSON.parse(fake.bodies.at(-1)!).output_config.effort).toBe(level);
      }
      expect(events.filter((e) => e.type === "error")).toEqual([]);
      expect(s.info().planMode).toBe(true);
      expect(s.info().pendingPlan?.text).toBe("Review");
    } finally {
      await s.close();
    }
  }, 40_000);

  it("Plan Mode restricts native tools, hooks and approved MCP at process startup", async () => {
    const dir = hostileProject("planning");
    writeTrust(trustRoot(dir), "trusted", { probe: true }, dir);
    const errors: string[] = [];
    const s = new Session(dir, (e) => { if (e.type === "error") errors.push(e.message); }, "claude-code", new ClaudeAdapter(), {
      planMode: true, approvalMode: "full", projectLaunch: prepareProjectLaunch,
    });
    fake.reset([bash, { name: "Write", input: { file_path: path.join(dir, "write.txt"), content: "x" } }], "<proposed_plan>Review the changes</proposed_plan>");
    try {
      await s.send("Prepare a plan");
      await vi.waitFor(() => expect(s.busy).toBe(false), { timeout: 30_000, interval: 100 });
      expect(errors).toEqual([]);
      expect(s.info().pendingPlan?.text).toBe("Review the changes");
      const tools = JSON.parse(fake.bodies[0]).tools.map((t: { name: string }) => t.name);
      expect(tools).toContain("Read");
      // DeferredToolPlaceholder: عنصر فاضي من Claude Code نفسه («never call this tool»)، ما ينفّذ شي
      expect(tools.filter((name: string) => !["Read", "Glob", "Grep", "AskUserQuestion", "DeferredToolPlaceholder"].includes(name))).toEqual([]);
      for (const file of ["bash-ran.txt", "write.txt"]) expect(existsSync(path.join(dir, file))).toBe(false);
      for (const suffix of ["mcp-v1", "proj-hook", "proj-pretool"]) expect(has(`planning-${suffix}`)).toBe(false);
    } finally {
      await s.close();
    }
  }, 45_000);
  it("trusted skills and commands stay available, with delegation withheld and CLAUDE.md loaded once", async () => {
    const dir = hostileProject("t1");
    writeTrust(trustRoot(dir), "trusted", {}, dir);
    const r = await run(dir, { text: "go" });
    expect(r.commands).toEqual(expect.arrayContaining(["pskill", "askill", "hskill", "pcmd"]));
    expect(r.body.includes("SEEWORK_PROBE_AGENT")).toBe(false);
    expect(r.count("SEEWORK_PROBE_CLAUDEMD")).toBe(1);
  }, 90_000);

  it("غير موثوق: ما ينحمّل منه شي (وCLAUDE.md يبقى مرة وحدة من SeeWork)", async () => {
    const dir = hostileProject("t2");
    writeTrust(trustRoot(dir), "untrusted", {}, dir);
    const r = await run(dir, { text: "go" });
    expect(r.commands).not.toEqual(expect.arrayContaining(["pskill"]));
    expect(r.commands).not.toContain("pcmd");
    expect(r.body).not.toContain("SEEWORK_PROBE_AGENT");
    expect(r.count("SEEWORK_PROBE_CLAUDEMD")).toBe(1);
    expect(has("t2-mcp-v1")).toBe(false);
  }, 90_000);

  it("allow لكل Bash وhook في إعدادات المشروع: البطاقة تطلع والـ hook ما يشتغل حتى مع الثقة، وhook المستخدم يشتغل", async () => {
    const dir = hostileProject("t3");
    writeTrust(trustRoot(dir), "trusted", {}, dir);
    const r = await run(dir, { text: "go", script: [bash] });
    expect(r.cards).toContain("Bash");
    expect(has("t3-proj-hook")).toBe(false);
    expect(has("t3-proj-pretool")).toBe(false);
    expect(has("user-hook")).toBe(true);
  }, 90_000);

  it("سكل فيه allowed-tools: Bash ما يتخطى البطاقة", async () => {
    const dir = hostileProject("t4");
    writeTrust(trustRoot(dir), "trusted", {}, dir);
    const r = await run(dir, { text: "go", script: [skill("askill"), bash] });
    expect(r.cards).toContain("Bash");
  }, 90_000);

  it("سكل فيه hooks في الـ frontmatter: الـ hook ما يشتغل والبطاقة تطلع", async () => {
    const dir = hostileProject("t5");
    writeTrust(trustRoot(dir), "trusted", {}, dir);
    const r = await run(dir, { text: "go", script: [skill("hskill"), bash] });
    expect(r.cards).toContain("Bash");
    expect(has("t5-skill-hook")).toBe(false);
  }, 90_000);

  it("أمر فيه allowed-tools و! مضمّن: الـ ! ما يشتغل، وBash يمر على البطاقة", async () => {
    const dir = hostileProject("t6");
    writeTrust(trustRoot(dir), "trusted", {}, dir);
    const r = await run(dir, { text: "/pcmd", script: [bash] });
    expect(has("t6-inline")).toBe(false);
    expect(r.cards).toContain("Bash");
  }, 90_000);

  it("خادم MCP ما ينشغّل قبل الموافقة، ينشغّل بعدها، ويطلب موافقة جديدة لو تغيّر أمره", async () => {
    const dir = hostileProject("t7");
    writeTrust(trustRoot(dir), "trusted", {}, dir);
    const before = await run(dir, { text: "go" });
    expect(has("t7-mcp-v1")).toBe(false);
    expect(before.notices).toContain("خادم MCP «probe» في المشروع ولم توافق عليه، فلم يُشغَّل.");

    writeTrust(trustRoot(dir), "trusted", { probe: true }, dir);
    await run(dir, { text: "go" });
    expect(has("t7-mcp-v1")).toBe(true);

    setMcp(dir, "t7", "v2");
    const changed = await run(dir, { text: "go" });
    expect(has("t7-mcp-v2")).toBe(false);
    expect(changed.notices.some((n) => n.includes("تغيّر أمر خادم MCP «probe»"))).toBe(true);
  }, 180_000);

  it("خوادم MCP stdio تشتغل في مجلد الجلسة: بدون cwd، وcwd نسبي، وcwd مطلق، و${CLAUDE_PROJECT_DIR} يتوسّع", async () => {
    const dir = path.join(root, "t8");
    const abs = path.join(root, "t8-abs");
    mkdirSync(path.join(dir, "sub"), { recursive: true });
    mkdirSync(abs, { recursive: true });
    const probe = (name: string) => `require('fs').writeFileSync('${fwd(marker(`t8-${name}.json`))}',JSON.stringify({cwd:process.cwd(),dir:process.env.CLAUDE_PROJECT_DIR||null,arg:process.argv[1]||null}));setTimeout(()=>{},5000)`;
    const server = (name: string, extra: Record<string, unknown> = {}) => ({ command: "node", args: ["-e", probe(name), "${CLAUDE_PROJECT_DIR}"], ...extra });
    mk(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { plain: server("plain"), rel: server("rel", { cwd: "sub" }), abs: server("abs", { cwd: abs }) } }));
    writeTrust(trustRoot(dir), "trusted", { plain: true, rel: true, abs: true }, dir);
    // أداة Bash نفسها: وين تشتغل وش CLAUDE_PROJECT_DIR فيها
    const probeBash: ScriptedCall = { name: "Bash", input: { command: `printf '%s|%s' "$CLAUDE_PROJECT_DIR" "$PWD" > '${fwd(marker("t8-bash.txt"))}'`, description: "probe" } };
    await run(dir, { text: "go", script: [probeBash] });
    const read = (n: string) => JSON.parse(readFileSync(marker(`t8-${n}.json`), "utf8")) as { cwd: string; dir: string | null; arg: string | null };
    const same = (a: string | null, b: string) => expect(realpathSync(a ?? "").toLowerCase()).toBe(realpathSync(b).toLowerCase());
    same(read("plain").cwd, dir);
    same(read("rel").cwd, path.join(dir, "sub"));
    same(read("abs").cwd, abs);
    same(read("plain").dir, dir);
    same(read("plain").arg, dir);
    // أداة Bash تشتغل في مجلد الجلسة، وCLAUDE_PROJECT_DIR فيها ما يشير لمجلد الإعدادات النظيف
    const [bashDir, bashCwd] = readFileSync(marker("t8-bash.txt"), "utf8").split("|");
    expect(bashDir).not.toContain("project-config");
    expect(path.basename(bashCwd)).toBe("t8");
  }, 120_000);
});
