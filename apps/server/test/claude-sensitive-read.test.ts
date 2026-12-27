import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ApprovalMode, ServerEvent } from "@seework/shared";
import { ClaudeAdapter } from "../src/engines/claude.js";
import { Session } from "../src/session.js";
import { startFakeAnthropic, type ScriptedCall } from "./fake-anthropic.js";

/**
 * Claude Code الحقيقي (المرفق مع SDK) على خادم Anthropic وهمي: قراءاته داخل المجلد ما تمر على canUseTool،
 * فنتأكد إن الملف الحساس يطلع له طلب (PreToolUse → ask) والعادي يبقى بدون طلب.
 */
let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "seework-claude-sensitive-")));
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

/** دور واحد يستدعي فيه Claude الأدوات بالترتيب؛ كل طلب يوصلنا نرفضه */
async function run(approvalMode: ApprovalMode, calls: (dir: string) => ScriptedCall[]) {
  const dir = path.join(root, `p-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, ".env"), "FAKE_VALUE=seework-probe\n");
  writeFileSync(path.join(dir, "server.pem"), "FAKE-KEY-seework-probe\n");
  writeFileSync(path.join(dir, "notes.txt"), "hello\n");
  writeFileSync(path.join(dir, "big.txt"), "line of text\n".repeat(5000));
  fake.reset(calls(dir), "انتهى");
  const events: ServerEvent[] = [];
  let s!: Session;
  const emit = (e: ServerEvent) => {
    events.push(e);
    if (e.type === "tool-request") queueMicrotask(() => void s.reject(e.request.id, "لا"));
  };
  s = new Session(dir, emit, "claude-code", new ClaudeAdapter(), { workspace: { mode: "direct", originalDir: dir, git: false }, approvalMode });
  s.largeReadsFn = () => true;
  await s.send("read the files");
  for (let i = 0; i < 900 && !events.some((e) => e.type === "turn-done" || e.type === "error"); i++) await new Promise((r) => setTimeout(r, 50));
  await s.close();
  expect(events.find((e) => e.type === "error")).toBeUndefined();
  const asked = events.flatMap((e) => (e.type === "tool-request" ? [`${e.request.tool} ${path.basename(String(e.request.input.file_path ?? e.request.input.command))}`] : []));
  const notices = events.flatMap((e) => (e.type === "notice" ? [e.text] : []));
  return { asked, notices, bodies: fake.bodies.join("\n") };
}

const read = (dir: string, name: string): ScriptedCall => ({ name: "Read", input: { file_path: path.join(dir, name) } });
const bash = (command: string): ScriptedCall => ({ name: "Bash", input: { command } });

describe("Claude الحقيقي: قراءة الملفات الحساسة", () => {
  it.each(["ask", "partial"] as const)("وضع %s: Read وcat لملف حساس يطلع لهم طلب، والمحتوى ما يوصل للنموذج بعد الرفض", async (mode) => {
    const r = await run(mode, (dir) => [read(dir, "server.pem"), bash("cat .env"), read(dir, "notes.txt")]);
    expect(r.asked).toEqual(["Read server.pem", "Bash cat .env"]);
    expect(r.bodies).not.toContain("FAKE-KEY-seework-probe");
    expect(r.bodies).not.toContain("FAKE_VALUE=seework-probe");
  }, 90_000);

  it("ملف كبير: القراءة الكاملة تنبه، وقراءة جزء منه ما تنبه", async () => {
    const big = (dir: string, extra = {}): ScriptedCall => ({ name: "Read", input: { file_path: path.join(dir, "big.txt"), ...extra } });
    expect((await run("full", (dir) => [big(dir, { offset: 100, limit: 50 }), read(dir, "notes.txt")])).notices.filter((n) => n.includes("big.txt"))).toEqual([]);
    const whole = await run("full", (dir) => [big(dir, { limit: 2000 }), read(dir, "notes.txt")]);
    expect(whole.notices.filter((n) => n.includes("big.txt"))).toEqual([expect.stringContaining("(63 KB)")]);
  }, 90_000);

  it("الوصول الكامل ما تغيّر: بدون أي طلب", async () => {
    const r = await run("full", (dir) => [read(dir, "server.pem"), bash("cat .env")]);
    expect(r.asked).toEqual([]);
    expect(r.bodies).toContain("FAKE-KEY-seework-probe");
  }, 90_000);
});
