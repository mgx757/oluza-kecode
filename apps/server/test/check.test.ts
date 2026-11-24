import { describe, expect, it } from "vitest";
import { checkEngines, claudeAccount, codexLoginVia, realRunner, type RunResult, type Runner } from "../src/engines/check.js";
import { compareVersions, MIN_CODEX_VERSION } from "../src/engines/versions.js";

const done = (code: number, stdout = "", stderr = ""): RunResult => ({ kind: "done", code, stdout, stderr });

/** مشغّل وهمي من جدول "أمر وسائطه" → نتيجة؛ أي شي غير موجود = غير مثبّت */
const fake =
  (table: Record<string, RunResult>): Runner =>
  async (cmd, args) =>
    table[`${cmd} ${args.join(" ")}`] ?? { kind: "not-found" };

const find = (list: Awaited<ReturnType<typeof checkEngines>>, engine: string) => list.find((s) => s.engine === engine)!;

describe("checkEngines", () => {
  it("غير مثبّت: كل المحرّكات not-installed مع أوامر التثبيت", async () => {
    const r = await checkEngines(fake({}), "win32");
    expect(r.map((s) => s.state)).toEqual(["not-installed", "not-installed", "not-installed"]);
    expect(find(r, "claude-code").installCommand).toContain("install.ps1");
    expect(find(r, "cursor").installCommand).toContain("win32=true");
    const unix = await checkEngines(fake({}), "linux");
    expect(find(unix, "claude-code").installCommand).toContain("install.sh");
  });

  it("مثبّت ومسجّل دخول", async () => {
    const r = await checkEngines(
      fake({
        "claude --version": done(0, "2.1.300 (Claude Code)\n"),
        "claude auth status": done(0, '{"loggedIn":true,"email":"a@b.c"}'),
        "codex --version": done(0, "codex-cli 0.162.1\n"),
        "codex login status": done(0, "Logged in using ChatGPT"),
      }),
    );
    expect(find(r, "claude-code")).toMatchObject({ state: "ready", version: "2.1.300" });
    expect(find(r, "codex")).toMatchObject({ state: "ready", version: "0.162.1" });
    // من مخرجات الأوامر يطلع بريد الحساب وطريقة الدخول فقط، وبقيتها ما تتسرب للنتيجة
    expect(find(r, "claude-code").account).toBe("a@b.c");
    expect(find(r, "codex").loginVia).toBe("account");
    expect(JSON.stringify(r)).not.toContain("loggedIn");
    expect(JSON.stringify(r)).not.toContain("Logged in");
  });

  it("مثبّت وغير مسجّل: claude يحتاج دخول (كود 1 الموثّق)", async () => {
    const r = await checkEngines(fake({ "claude --version": done(0, "2.1.300"), "claude auth status": done(1, '{"loggedIn":false}') }));
    expect(find(r, "claude-code")).toMatchObject({ state: "needs-login", loginCommand: "claude auth login" });
  });

  it("codex بكود غير صفر: غير معروف وليس تخميناً", async () => {
    const r = await checkEngines(fake({ "codex --version": done(0, "codex-cli 0.162.1"), "codex login status": done(1) }));
    expect(find(r, "codex").state).toBe("unknown");
  });

  it("codex أقدم من أقل إصدار مدعوم: «إصدار غير مدعوم» مع أمر التحديث، وما يُفحص الدخول", async () => {
    let loginChecked = false;
    const r = await checkEngines(async (cmd, args) => {
      if (cmd === "codex" && args[0] === "--version") return done(0, "codex-cli 0.130.0\n");
      if (cmd === "codex") loginChecked = true;
      return { kind: "not-found" };
    });
    expect(find(r, "codex")).toMatchObject({ state: "unsupported", version: "0.130.0", installCommand: "npm install -g @openai/codex@latest" });
    expect(find(r, "codex").message).toContain(MIN_CODEX_VERSION);
    expect(loginChecked).toBe(false);
    // إصدار أحدث من الأقل مدعوم مقبول
    const newer = await checkEngines(fake({ "codex --version": done(0, "codex-cli 1.0.0"), "codex login status": done(0) }));
    expect(find(newer, "codex").state).toBe("ready");
    expect(compareVersions("0.162.10", "0.162.9")).toBeGreaterThan(0);
  });

  it("cursor: يجرّب agent ثم cursor-agent، والدخول غير معروف", async () => {
    const r = await checkEngines(fake({ "cursor-agent --version": done(0, "2025.10.1") }));
    expect(find(r, "cursor")).toMatchObject({ state: "unknown", version: "2025.10.1" });
  });

  it("انتهاء المهلة: error برسالة، وبقية المحرّكات ما تتأثر", async () => {
    const r = await checkEngines(async (cmd, args) => {
      if (cmd === "claude" && args[0] === "auth") return { kind: "timeout" };
      if (cmd === "claude") return done(0, "2.1.300");
      return { kind: "not-found" };
    });
    expect(find(r, "claude-code")).toMatchObject({ state: "error" });
    expect(find(r, "claude-code").message).toContain("مهلة");
    expect(find(r, "codex").state).toBe("not-installed");
  });

  it("مشغّل يرمي: يتحول لـ error ولا ينهار الفحص", async () => {
    const r = await checkEngines(async () => {
      throw new Error("boom");
    });
    expect(r.every((s) => s.state === "error")).toBe(true);
  });
});

describe("realRunner", () => {
  it("يرفض وسائط فيها رموز shell", async () => {
    expect(await realRunner("claude", ["--version", "&calc"])).toMatchObject({ kind: "failed" });
    expect(await realRunner("cla ude", [])).toMatchObject({ kind: "failed" });
  });

  it("أمر غير موجود = not-found", async () => {
    expect(await realRunner("seework-no-such-tool-xyz", ["--version"])).toEqual({ kind: "not-found" });
  });
});

describe("تفاصيل الحساب من أوامر الحالة", () => {
  it("بريد Claude من JSON فقط، وأي شي ثاني يُهمل", () => {
    expect(claudeAccount('{"loggedIn":true,"authMethod":"claude.ai","email":"me@example.com"}')).toBe("me@example.com");
    expect(claudeAccount("Logged in as me@example.com")).toBeUndefined();
    expect(claudeAccount('{"email":"not an email"}')).toBeUndefined();
    expect(claudeAccount("{broken")).toBeUndefined();
  });
  it("طريقة دخول Codex: ChatGPT أو مفتاح API، وبدونها ما نخمّن", () => {
    expect(codexLoginVia("Logged in using ChatGPT")).toBe("account");
    expect(codexLoginVia("Logged in using an API key - sk-proj-***ABCD")).toBe("apiKey");
    expect(codexLoginVia("ok")).toBeUndefined();
  });
});
