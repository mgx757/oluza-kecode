import { describe, expect, it, vi } from "vitest";
import { scope } from "../src/log.js";
import type { EngineHost } from "../src/engines/types.js";

// SDK وهمي: نسجّل خيارات كل استعلام، ورسالة init تبلّغ مصدر المصادقة اللي نحدده
const sdk = vi.hoisted(() => ({
  calls: [] as { options: Record<string, unknown> }[],
  source: "ANTHROPIC_API_KEY",
  closed: 0,
}));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) => {
    sdk.calls.push({ options });
    let closed = false;
    const gen = (async function* () {
      const it = prompt[Symbol.asyncIterator]();
      await it.next();
      yield { type: "system", subtype: "init", session_id: "s1", apiKeySource: sdk.source, tools: [] };
      if (closed) return;
      yield { type: "result", subtype: "success", is_error: false, session_id: "s1", modelUsage: {}, total_cost_usd: 0.01 };
      await new Promise(() => {});
    })();
    return Object.assign(gen, {
      close() {
        closed = true;
        sdk.closed++;
        void gen.return(undefined);
      },
      interrupt: async () => {},
    });
  },
}));

const { ClaudeAdapter, AUTH_MISMATCH_MESSAGE, LOGIN_MISMATCH_MESSAGE } = await import("../src/engines/claude.js");
const { NO_KEY_MESSAGE } = await import("../src/claudeAuth.js");

const KEY = "sk-ant-api03-ADAPTER" + "y".repeat(40);

function fakeHost() {
  const calls: string[] = [];
  const host: EngineHost = {
    onText: () => {},
    onToolUse: () => {},
    requestApproval: async () => ({ approved: false, reason: "x" }),
    onToolDone: () => {},
    onTurnDone: () => calls.push("turn"),
    onError: (m) => calls.push(`error:${m}`),
    onEnded: () => calls.push("ended"),
    onEngineSessionId: () => {},
    onResumeFailed: () => {},
  };
  return { host, calls };
}

async function waitFor(cond: () => boolean) {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(cond()).toBe(true);
}

const start = (a: InstanceType<typeof ClaudeAdapter>, host: EngineHost) => a.start({ cwd: process.cwd(), uploadsDir: `${process.env.SEEWORK_DATA_DIR}/uploads`, log: scope("engine:claude") }, host);

describe("ClaudeAdapter: طريقة الاتصال", () => {
  it("مفتاح API: ينمرّر لعملية Claude وحدها عبر env، وprocess.env حق الخادم ما يتغيّر", async () => {
    sdk.calls.length = 0;
    sdk.source = "ANTHROPIC_API_KEY";
    const { host, calls } = fakeHost();
    const a = new ClaudeAdapter(() => ({ mode: "apiKey", key: KEY }));
    start(a, host);
    expect(a.blocked()).toBeNull();
    a.send("مرحبا", []);
    await waitFor(() => calls.includes("turn"));
    const env = sdk.calls[0].options.env as Record<string, string>;
    expect(env.ANTHROPIC_API_KEY).toBe(KEY);
    expect(env.PATH ?? env.Path).toBeTruthy();
    // الأوامر اللي يشغّلها Claude (Bash والـ hooks وMCP) ما ترث المفتاح: في البيئة وفي طبقة --settings
    expect(env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB).toBe("1");
    expect((sdk.calls[0].options.settings as { env: Record<string, string> }).env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB).toBe("1");
    expect(Object.values(process.env).some((v) => v?.includes(KEY))).toBe(false);
    a.close();
  });

  it("مفتاح API والمصدر طلع غيره (تسجيل دخول مثلاً): الجلسة تتوقف بخطأ واضح", async () => {
    sdk.calls.length = 0;
    sdk.source = "none";
    const closedBefore = sdk.closed;
    const { host, calls } = fakeHost();
    const a = new ClaudeAdapter(() => ({ mode: "apiKey", key: KEY }));
    start(a, host);
    a.send("مرحبا", []);
    await waitFor(() => calls.includes(`error:${AUTH_MISMATCH_MESSAGE}`));
    expect(sdk.closed).toBeGreaterThan(closedBefore);
    expect(calls).not.toContain("turn");
    a.close();
  });

  it("مفتاح API: العنوان مثبّت على api.anthropic.com في طبقة --settings (تغلب إعدادات المستخدم)", async () => {
    sdk.calls.length = 0;
    sdk.source = "ANTHROPIC_API_KEY";
    const { host, calls } = fakeHost();
    const a = new ClaudeAdapter(() => ({ mode: "apiKey", key: KEY }), async () => null);
    start(a, host);
    expect(await a.preflight()).toBeNull();
    a.send("مرحبا", []);
    await waitFor(() => calls.includes("turn"));
    expect((sdk.calls[0].options.settings as { env: Record<string, string> }).env.ANTHROPIC_BASE_URL).toBe("https://api.anthropic.com");
    a.close();
  });

  it("مفتاح API والإعدادات المُدارة فيها عنوان ثاني: preflight يرجع السبب، والأوامر ما تشغّل عملية", async () => {
    sdk.calls.length = 0;
    const { host } = fakeHost();
    const seen: string[] = [];
    const a = new ClaudeAdapter(
      () => ({ mode: "apiKey", key: KEY }),
      async (cwd) => (seen.push(cwd), "عنوان غير Anthropic"),
    );
    start(a, host);
    expect(await a.preflight()).toBe("عنوان غير Anthropic");
    expect(seen).toEqual([process.cwd()]);
    await expect(a.commands()).rejects.toThrow("عنوان غير Anthropic");
    expect(await a.planUsage()).toBeNull();
    expect(sdk.calls).toHaveLength(0);
  });

  it("تسجيل الدخول: فحص العنوان ما يشتغل (المفتاح ما ينمرّر أصلاً)", async () => {
    const a = new ClaudeAdapter(() => ({ mode: "claudeLogin" }), async () => "ما لازم ينادى");
    start(a, fakeHost().host);
    expect(await a.preflight()).toBeNull();
  });

  it("مفتاح API بدون مفتاح محفوظ: blocked يرجع السبب وما تشتغل أي عملية", () => {
    sdk.calls.length = 0;
    const { host } = fakeHost();
    const a = new ClaudeAdapter(() => ({ mode: "apiKey", key: null }));
    start(a, host);
    expect(a.blocked()).toBe(NO_KEY_MESSAGE);
    expect(sdk.calls).toHaveLength(0);
  });

  it("تسجيل الدخول: المفاتيح المعرّفة في النظام تنشال من بيئة Claude، والمصدر none مقبول", async () => {
    sdk.calls.length = 0;
    sdk.source = "none";
    // مفاتيح معرّفة في بيئة الخادم (نرجّع القيم القديمة بعد الاختبار)
    const saved = { key: process.env.ANTHROPIC_API_KEY, token: process.env.ANTHROPIC_AUTH_TOKEN };
    process.env.ANTHROPIC_API_KEY = KEY;
    process.env.ANTHROPIC_AUTH_TOKEN = "token-from-system";
    try {
      const { host, calls } = fakeHost();
      const a = new ClaudeAdapter(() => ({ mode: "claudeLogin" }));
      start(a, host);
      a.send("مرحبا", []);
      await waitFor(() => calls.includes("turn"));
      const env = sdk.calls[0].options.env as Record<string, string | undefined>;
      expect(env).toBeTruthy();
      expect("ANTHROPIC_API_KEY" in env).toBe(false);
      expect("ANTHROPIC_AUTH_TOKEN" in env).toBe(false);
      expect(env.PATH ?? env.Path).toBeTruthy();
      // طريقة الدخول ما تغيّر بيئة أوامر الوكيل (الإخفاء لطريقة المفتاح بس)
      expect("CLAUDE_CODE_SUBPROCESS_ENV_SCRUB" in env).toBe(false);
      expect("settings" in sdk.calls[0].options).toBe(false);
      expect(calls.some((c) => c.startsWith("error:"))).toBe(false);
      a.close();
    } finally {
      if (saved.key === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = saved.key;
      if (saved.token === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN;
      else process.env.ANTHROPIC_AUTH_TOKEN = saved.token;
    }
  });

  it("تسجيل الدخول والمصدر طلع غير none (apiKeyHelper مثلاً): الجلسة تتوقف بخطأ واضح", async () => {
    sdk.calls.length = 0;
    sdk.source = "apiKeyHelper";
    const closedBefore = sdk.closed;
    const { host, calls } = fakeHost();
    const a = new ClaudeAdapter(() => ({ mode: "claudeLogin" }));
    start(a, host);
    a.send("مرحبا", []);
    await waitFor(() => calls.includes(`error:${LOGIN_MISMATCH_MESSAGE}`));
    expect(sdk.closed).toBeGreaterThan(closedBefore);
    expect(calls).not.toContain("turn");
    a.close();
  });
});
