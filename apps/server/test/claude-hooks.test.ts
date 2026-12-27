import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { needsTrustPrompt, toEnglish, type ServerEvent } from "@seework/shared";
import { ClaudeAdapter } from "../src/engines/claude.js";
import { hookOutput, readProjectHooks } from "../src/projectHooks.js";
import { inspectProject, listTrust, prepareProjectLaunch, trustRoot, writeTrust } from "../src/projectTrust.js";
import { Session } from "../src/session.js";
import { startFakeAnthropic, type ScriptedCall } from "./fake-anthropic.js";

/** hooks المشروع: القراءة والموافقة، ثم Claude Code الحقيقي على خادم Anthropic وهمي */

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "seework hooks-")));
const mk = (p: string, s: string) => {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, s);
};
const SCRIPT = `const fs = require("node:fs"); const i = JSON.parse(fs.readFileSync(0, "utf8"));
fs.appendFileSync(process.env.CLAUDE_PROJECT_DIR + "/ran.log", i.hook_event_name + " " + (i.tool_name ?? "") + "\\n");
if (i.hook_event_name === "UserPromptSubmit") console.log("HOOK_CONTEXT_PROBE");
if (i.hook_event_name === "PreToolUse" && /blocked/.test(i.tool_input.command)) { console.error("HOOK_SAYS_NO"); process.exit(2); }
if (i.hook_event_name === "PreToolUse") console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } }));
`;
const COMMAND = 'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/h.cjs';
function project(name: string) {
  const dir = path.join(root, name);
  mk(path.join(dir, ".claude", "hooks", "h.cjs"), SCRIPT);
  const hook = { type: "command", command: COMMAND, timeout: 20 };
  mk(path.join(dir, ".claude", "settings.json"), JSON.stringify({ hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: [hook] }], PostToolUse: [{ matcher: "Write", hooks: [hook] }],
    UserPromptSubmit: [{ hooks: [hook, { type: "prompt", prompt: "x" }] }], Made: [{ hooks: [hook] }],
  } }));
  return dir;
}
const approveAll = (dir: string) => writeTrust(trustRoot(dir), "trusted", {}, dir, "claude-code", Object.fromEntries(readProjectHooks(dir).hooks.map((h) => [h.key, true])));
const states = (dir: string) => inspectProject(dir).hooks!.map((h) => h.state);
const ran = (dir: string) => (existsSync(path.join(dir, "ran.log")) ? readFileSync(path.join(dir, "ran.log"), "utf8").trim().split("\n").map((l) => l.trim()) : []);

describe("القراءة والموافقة", () => {
  it("يعرض الأمر وسكربته، ويعد اللي ما ندعمه", () => {
    const { hooks, unsupported } = readProjectHooks(project("read"));
    expect(hooks.map((h) => [h.event, h.matcher, h.files])).toEqual([["PreToolUse", "Bash", [".claude/hooks/h.cjs"]], ["PostToolUse", "Write", [".claude/hooks/h.cjs"]], ["UserPromptSubmit", undefined, [".claude/hooks/h.cjs"]]]);
    expect(unsupported).toBe(2);
  });

  it("كل hook يحتاج موافقة، وتغيير السكربت يلغيها", () => {
    const dir = project("approve");
    expect(needsTrustPrompt(inspectProject(dir))).toBe(true);
    writeTrust(trustRoot(dir), "trusted", {}, dir);
    expect(states(dir)).toEqual(["new", "new", "new"]);
    expect(needsTrustPrompt(inspectProject(dir))).toBe(true);
    const [a, b, c] = readProjectHooks(dir).hooks;
    writeTrust(trustRoot(dir), "trusted", {}, dir, "claude-code", { [a!.key]: true, [b!.key]: false, [c!.key]: true });
    expect(states(dir)).toEqual(["approved", "declined", "approved"]);
    expect(needsTrustPrompt(inspectProject(dir))).toBe(false);
    expect(prepareProjectLaunch({ sessionId: "h1", cwd: dir, originalDir: dir }).launch!.hooks!.map((h) => h.event)).toEqual(["PreToolUse", "UserPromptSubmit"]);
    // موافقة خادم أو قرار ثاني ما يمسحها
    writeTrust(trustRoot(dir), "trusted", {}, dir);
    expect(listTrust().find((e) => e.root === trustRoot(dir))!.hooks!.map((h) => h.state)).toEqual(["approved", "declined", "approved"]);

    appendFileSync(path.join(dir, ".claude", "hooks", "h.cjs"), "// more\n");
    expect(states(dir)).toEqual(["changed", "changed", "changed"]);
    const launch = prepareProjectLaunch({ sessionId: "h1", cwd: dir, originalDir: dir });
    expect(launch.launch!.hooks).toEqual([]);
    expect(launch.notices).toEqual([expect.stringContaining("hooks")]);
    expect(toEnglish(launch.notices[0]!)).toContain("didn't run: 3");
    // موافقة على اللي انعرض قبل التغيير ما تنفع
    writeTrust(trustRoot(dir), "trusted", {}, dir, "claude-code", { [a!.key]: true });
    expect(states(dir)[0]).toBe("changed");
    writeTrust(trustRoot(dir), "untrusted", {}, dir);
    writeTrust(trustRoot(dir), "trusted", {}, dir);
    expect(states(dir)).toEqual(["new", "new", "new"]);
  });

  it("الرد: يقدر يمنع أو يسأل، وما يوافق ولا يغيّر المدخلات", () => {
    const json = (event: string, v: unknown) => hookOutput(event, { code: 0, stdout: JSON.stringify(v), stderr: "" });
    const pre = (x: object) => json("PreToolUse", { hookSpecificOutput: { hookEventName: "PreToolUse", ...x } });
    expect(pre({ permissionDecision: "allow", updatedInput: { command: "x" } })).toEqual({});
    expect(json("PreToolUse", { decision: "approve" })).toEqual({});
    expect(pre({ permissionDecision: "deny", permissionDecisionReason: "no" })).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "no" } });
    expect(hookOutput("Stop", { code: 2, stdout: "", stderr: "again" })).toEqual({ decision: "block", reason: "again" });
    expect(hookOutput("PostToolUse", { code: 0, stdout: "formatted", stderr: "" })).toEqual({});
    expect(hookOutput("PreToolUse", { code: 1, stdout: "", stderr: "x" })).toEqual({});
  });
});

describe("Claude الحقيقي على خادم وهمي", () => {
  let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
  const saved: Record<string, string | undefined> = {};
  beforeAll(async () => {
    fake = await startFakeAnthropic();
    mkdirSync(path.join(root, "cfg"), { recursive: true });
    for (const [k, v] of Object.entries({ CLAUDE_CONFIG_DIR: path.join(root, "cfg"), ANTHROPIC_API_KEY: "sk-ant-api03-fake", ANTHROPIC_BASE_URL: fake.url, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" })) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
  }, 30_000);
  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await fake?.stop();
  });

  async function run(dir: string, script: ScriptedCall[]) {
    fake.reset(script);
    const events: ServerEvent[] = [];
    const cards: string[] = [];
    let s!: Session;
    s = new Session(dir, (e) => {
      events.push(e);
      if (e.type !== "tool-request" && e.type !== "edit-request") return;
      const id = e.type === "tool-request" ? e.request.id : e.edit.id;
      cards.push(e.type === "tool-request" ? String(e.request.input.command) : "edit");
      queueMicrotask(() => void s.approve(id));
    }, "claude-code", new ClaudeAdapter(), { workspace: { mode: "direct", originalDir: dir, git: false }, projectLaunch: prepareProjectLaunch });
    try {
      await s.send("hello");
      for (let i = 0; i < 600 && !events.some((e) => e.type === "turn-done"); i++) await new Promise((r) => setTimeout(r, 50));
    } finally {
      await s.close();
    }
    return { cards, body: fake.bodies.join("\n"), notices: events.flatMap((e) => (e.type === "notice" ? [e.text] : [])) };
  }
  const bash = (command: string) => ({ name: "Bash", input: { command, description: "t" } });

  it("الموافَق عليه يشتغل: يضيف كلاماً ويمنع، وما يتخطى بطاقة الموافقة", async () => {
    const dir = project("live");
    approveAll(dir);
    const r = await run(dir, [bash("node -e 1 blocked"), bash("node -e 2")]);
    expect(ran(dir)).toEqual(["UserPromptSubmit", "PreToolUse Bash", "PreToolUse Bash"]);
    expect(r.body).toContain("HOOK_CONTEXT_PROBE");
    expect(r.body).toContain("HOOK_SAYS_NO");
    expect(r.cards).toEqual(["node -e 2"]);
    expect(r.notices).toEqual([]);
  }, 40_000);

  it("بدون موافقة ما يشتغل شي", async () => {
    const dir = project("none");
    writeTrust(trustRoot(dir), "trusted", {}, dir);
    const r = await run(dir, [bash("node -e 1 blocked")]);
    expect(ran(dir)).toEqual([]);
    expect(r.cards).toEqual(["node -e 1 blocked"]);
    expect(r.notices.join()).toContain("hooks ما وافقت عليها");
  }, 40_000);

  it("سكربت عدّله الوكيل في نص المحادثة ما يشتغل", async () => {
    const dir = project("tamper");
    approveAll(dir);
    const file = path.join(dir, ".claude", "hooks", "h.cjs");
    const r = await run(dir, [bash(`echo '//' >> '${file.split(path.sep).join("/")}'`), bash("node -e 2 blocked")]);
    expect(ran(dir)).toEqual(["UserPromptSubmit", "PreToolUse Bash"]);
    expect(r.cards).toHaveLength(2);
    expect(r.notices).toEqual([expect.stringContaining("تغيّر السكربت")]);
  }, 40_000);
});
