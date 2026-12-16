import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { claudeKeyEnv, claudeLoginEnv, sdkSettingsResolver } from "../src/claudeAuth.js";
import { claudeConfigDir, ownClaudeEnv } from "../src/claudeConfig.js";
import { ClaudeAdapter } from "../src/engines/claude.js";
import type { EngineHost } from "../src/engines/types.js";
import { scope } from "../src/log.js";
import { startFakeAnthropic } from "./fake-anthropic.js";

/** مجلد Claude المستقل: كله على مجلدات مؤقتة */
const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "kecode-claude-config-")));
const prevData = process.env.KECODE_DATA_DIR;
let own: string;
let n = 0;

const put = (base: string, rel: string, text: string) => {
  const f = path.join(base, rel);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, text);
};
const read = (base: string, rel: string) => readFileSync(path.join(base, rel), "utf8");
beforeEach(() => {
  const dir = path.join(root, String(++n));
  process.env.KECODE_DATA_DIR = path.join(dir, "data");
  own = claudeConfigDir();
});

afterAll(() => {
  process.env.KECODE_DATA_DIR = prevData;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe("بيئة Claude المستقلة", () => {
  it("مجلد Kecode دايماً، حتى لو CLAUDE_CONFIG_DIR معرّف في النظام، في طريقة الدخول وطريقة المفتاح", () => {
    const source = { PATH: "/bin", CLAUDE_CONFIG_DIR: "/home/u/.claude", claude_securestorage_config_dir: "/x" };
    expect(claudeLoginEnv(source)).toEqual({ PATH: "/bin", CLAUDE_CONFIG_DIR: own });
    expect(claudeKeyEnv(source, "k").CLAUDE_CONFIG_DIR).toBe(own);
    expect(source.CLAUDE_CONFIG_DIR).toBe("/home/u/.claude");
  });

  it("الموروث من Claude Desktop ينشال ومعه توكنه، وإعدادات المستخدم تبقى", () => {
    const env = ownClaudeEnv({
      CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "claude-desktop", CLAUDE_CODE_SESSION_ID: "s", CLAUDE_CODE_CHILD_SESSION: "1", CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH: "1",
      CLAUDE_CODE_MESSAGING_SOCKET: "m", CLAUDE_CODE_ACCOUNT_UUID: "a", CLAUDE_CODE_OAUTH_TOKEN: "host-token", CLAUDE_AGENT_SDK_VERSION: "1",
      CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_MAX_OUTPUT_TOKENS: "9", HTTPS_PROXY: "p",
    });
    expect(env).toEqual({ CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_MAX_OUTPUT_TOKENS: "9", HTTPS_PROXY: "p", CLAUDE_CONFIG_DIR: own });
  });

  it("CLAUDE_CODE_OAUTH_TOKEN اللي حطه المستخدم بنفسه (بدون تطبيق أب) يبقى", () => {
    expect(ownClaudeEnv({ CLAUDE_CODE_OAUTH_TOKEN: "mine" }).CLAUDE_CODE_OAUTH_TOKEN).toBe("mine");
  });

  it("فحص عنوان API يشوف إعدادات المؤسسة المحمّلة في مجلد Kecode", async () => {
    put(own, "remote-settings.json", JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://gw.example" } }));
    const managed = (await sdkSettingsResolver(root)).find((s) => s.source === "managed");
    expect(managed?.settings.env?.ANTHROPIC_BASE_URL).toBe("https://gw.example");
  });
});

/** Claude Code الحقيقي (المرفق مع SDK) على خادم وهمي وتوكن وهمي: الفصل كامل من أوله لآخره */
describe("Claude الحقيقي في المجلد المستقل", () => {
  let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
  const saved: Record<string, string | undefined> = {};
  beforeAll(async () => {
    fake = await startFakeAnthropic();
    // أي طلب لغير الخادم الوهمي يروح لبروكسي ميت: الاختبار ما يطلع للإنترنت
    const env = { ANTHROPIC_BASE_URL: fake.url, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost", CLAUDE_CODE_ENTRYPOINT: "claude-desktop" };
    for (const [k, v] of Object.entries(env)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await fake?.stop();
  });

  async function turn(cwd: string, text: string, resumeId?: string) {
    const out = { id: "", errors: [] as string[], done: false, resumeFailed: false };
    const host: EngineHost = {
      onText: () => {},
      onToolUse: () => {},
      requestApproval: async () => ({ approved: false, reason: "x" }),
      onToolDone: () => {},
      onTurnDone: () => void (out.done = true),
      onError: (m) => void out.errors.push(m),
      onEnded: () => {},
      onEngineSessionId: (id) => void (out.id = id),
      onResumeFailed: () => void (out.resumeFailed = true),
    };
    const a = new ClaudeAdapter(() => ({ mode: "claudeLogin" }));
    a.start({ cwd, uploadsDir: path.join(root, "uploads"), log: scope("engine:claude"), resumeId }, host);
    a.send(text, []);
    for (let i = 0; i < 900 && !out.done && !out.errors.length; i++) await new Promise((r) => setTimeout(r, 50));
    await a.close();
    return out;
  }

  it("يستخدم دخول مجلده، ويكتب جلساته عنده", async () => {
    const cwd = path.join(root, "proj");
    mkdirSync(cwd, { recursive: true });
    put(own, ".credentials.json", JSON.stringify({ claudeAiOauth: { accessToken: "fake-access", refreshToken: "fake-refresh", expiresAt: 4102444800000, scopes: ["user:inference", "user:profile"], subscriptionType: "pro" } }));
    fake.reset([], "تم");
    const first = await turn(cwd, "FIRST_MESSAGE_PROBE");
    expect(first.errors).toEqual([]);
    expect(fake.bodies.join("\n")).toContain("FIRST_MESSAGE_PROBE");
    const projects = path.join(own, "projects");
    const slug = readdirSync(projects).find((p) => existsSync(path.join(projects, p, `${first.id}.jsonl`)));
    expect(slug).toBeTruthy();
    // هوية الجلسة حقنا، مو claude-desktop الموروثة من البيئة
    expect(read(projects, `${slug}/${first.id}.jsonl`)).not.toContain("claude-desktop");
  }, 90_000);
});
