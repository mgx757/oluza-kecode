import { createServer } from "node:http";
import { findBrowser } from "../src/agentPreview.js";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ServerEvent } from "@seework/shared";
import type { DelegationDeps } from "../src/delegation.js";
import { DelegationLock } from "../src/delegationLock.js";
import { ClaudeAdapter } from "../src/engines/claude.js";
import type { EngineHost } from "../src/engines/types.js";
import { Session } from "../src/session.js";
import { FakeAdapter } from "./fake-adapter.js";
import { startFakeAnthropic, type ScriptedCall } from "./fake-anthropic.js";

/** Claude Code الحقيقي (المرفق مع SDK) على خادم Anthropic وهمي: يستدعي mcp__seework__delegate من خادم SDK داخل العملية */
let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "seework-claude-delegate-")));
const saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  fake = await startFakeAnthropic();
  const cfg = path.join(root, "cfg");
  mkdirSync(cfg, { recursive: true });
  const env = { CLAUDE_CONFIG_DIR: cfg, ANTHROPIC_API_KEY: "sk-ant-api03-fake", ANTHROPIC_BASE_URL: fake.url, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_OAUTH_TOKEN: undefined, CLAUDECODE: undefined, ENABLE_TOOL_SEARCH: "false" };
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

/** محرّك فرعي وهمي يرد بنص وينهي دوره */
class SubAdapter extends FakeAdapter {
  override start(options: Parameters<FakeAdapter["start"]>[0], host: EngineHost) {
    super.start(options, host);
  }
  override send(text: string, attachments: Parameters<FakeAdapter["send"]>[1]) {
    super.send(text, attachments);
    void Promise.resolve().then(() => {
      this.host.onText("Codex خلّص المهمة.");
      this.host.onTurnDone({ isError: false });
    });
  }
}

const call: ScriptedCall = { name: "mcp__seework__delegate", input: { engine: "codex", task: "write the tests", mode: "execute" } };

async function run(opts: { allow?: boolean; planMode?: boolean; decide?: "approve" | "reject"; call?: ScriptedCall } = {}) {
  const dir = path.join(root, `p-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  fake.reset(opts.planMode ? [] : [opts.call ?? call], "انتهى");
  const events: ServerEvent[] = [];
  const subs: SubAdapter[] = [];
  let s!: Session;
  const deps: DelegationDeps = {
    lock: new DelegationLock(),
    prepare: async () => {
      const a = new SubAdapter();
      subs.push(a);
      return a;
    },
    prefs: () => ({ allow: opts.allow ?? true, timeoutMin: 5 }),
    busyElsewhere: () => undefined,
    readyEngines: () => ["codex"],
  };
  const emit = (e: ServerEvent) => {
    events.push(e);
    if (e.type === "delegation-request") queueMicrotask(() => void (opts.decide === "reject" ? s.reject(e.id, "لا") : s.approve(e.id)));
  };
  s = new Session(dir, emit, "claude-code", new ClaudeAdapter(), { workspace: { mode: "direct", originalDir: dir, git: false }, delegation: deps, planMode: opts.planMode, approvalMode: "full" });
  await s.send("delegate the tests to codex");
  for (let i = 0; i < 900 && !events.some((e) => e.type === "turn-done" || e.type === "error"); i++) await new Promise((r) => setTimeout(r, 50));
  await s.close();
  const tools = fake.bodies.length ? (JSON.parse(fake.bodies[0]!).tools as { name: string }[]).map((t) => t.name) : [];
  return { events, subs, tools, bodies: [...fake.bodies] };
}

describe("Claude الحقيقي: أداة seework_delegate", () => {
  it("الأداة تنعرض، والاستدعاء يطلع بطاقة delegation-request (حتى في full)، والنتيجة ترجع لـ Claude كنتيجة الأداة", async () => {
    const r = await run();
    expect(r.tools).toContain("mcp__seework__delegate");
    expect(r.events.find((e) => e.type === "error")).toBeUndefined();
    const card = r.events.find((e): e is Extract<ServerEvent, { type: "delegation-request" }> => e.type === "delegation-request");
    expect(card).toMatchObject({ from: "claude-code", engine: "codex", mode: "execute", task: "write the tests" });
    expect(r.events.find((e) => e.type === "approval-resolved" && e.id === card!.id)).not.toHaveProperty("auto");
    expect(r.subs).toHaveLength(1);
    expect(r.events.find((e) => e.type === "delegation-result")).toMatchObject({ engine: "codex", ok: true });
    // رسالة النموذج الثانية فيها نتيجة الأداة
    expect(r.bodies.join("\n")).toContain("seework_delegation engine=\\\"codex\\\"");
    expect(r.bodies.join("\n")).toContain("Codex خلّص المهمة.");
  }, 60_000);

  it("الرفض يرجع لـ Claude نصاً، وما يشتغل أي فرعي", async () => {
    const r = await run({ decide: "reject" });
    expect(r.events.some((e) => e.type === "delegation-start")).toBe(false);
    expect(r.bodies.join("\n")).toContain("The user did not approve the delegation");
  }, 60_000);

  it("الإعداد مطفّي ووضع التخطيط: الأداة ما تنعرض أصلاً (وباقي أدوات SeeWork تبقى بدون التفويض، وتختفي كلها في التخطيط)", async () => {
    const off = await run({ allow: false });
    expect(off.tools).not.toContain("mcp__seework__delegate");
    expect(off.tools).toEqual(expect.arrayContaining(["mcp__seework__run_checks", "mcp__seework__update_plan", "mcp__seework__proc_start", "mcp__seework__proc_logs", "mcp__seework__proc_stop", "mcp__seework__proc_list"]));
    const plan = await run({ planMode: true });
    expect(plan.tools.length).toBeGreaterThan(0);
    expect(plan.tools.filter((t) => t.startsWith("mcp__seework__"))).toEqual([]);
  }, 90_000);

  it.skipIf(!findBrowser())("preview_screenshot من Claude الحقيقي: الصورة توصل للنموذج كمحتوى image", async () => {
    const page = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<title>Shot</title><h1>hi</h1>");
    });
    await new Promise<void>((r) => page.listen(0, "127.0.0.1", r));
    try {
      const url = `http://127.0.0.1:${(page.address() as { port: number }).port}/`;
      const r = await run({ call: { name: "mcp__seework__preview_screenshot", input: { url } } });
      expect(r.events.find((e) => e.type === "error")).toBeUndefined();
      const second = r.bodies.at(-1)!;
      expect(second).toContain(`Screenshot of ${url} (\\"Shot\\")`);
      expect(second).toMatch(/"type":"image","source":\{"data":"\/9j\/|"type":"image","source":\{"type":"base64","media_type":"image\/jpeg","data":"\/9j\//);
    } finally {
      await new Promise((r) => page.close(r));
    }
  }, 90_000);

  it("update_plan من Claude الحقيقي: سماح تلقائي، خطة في المحادثة، ونتيجة الأداة ترجع له", async () => {
    const r = await run({ call: { name: "mcp__seework__update_plan", input: { steps: [{ step: "Write tests", status: "in_progress" }, { step: "Run them", status: "pending" }] } } });
    expect(r.events.find((e) => e.type === "error")).toBeUndefined();
    expect(r.events.some((e) => e.type === "tool-request")).toBe(false);
    expect(r.events.find((e) => e.type === "agent-plan")).toMatchObject({ steps: [{ step: "Write tests", status: "in_progress" }, { step: "Run them", status: "pending" }] });
    expect(r.bodies.join("\n")).toContain("Plan updated (0/2 done).");
  }, 60_000);
});
