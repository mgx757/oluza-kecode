import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { checkEngines as checkEnginesWith, realRunner, runWithTimeout, type RunResult, type Runner } from "../src/engines/check.js";
import { acpProbe, type AcpProbe } from "../src/engines/acp-probe.js";
import { PROVIDERS } from "../src/engines/providers.js";
import { compareVersions, MIN_CODEX_VERSION, MIN_OPENCODE_VERSION } from "../src/engines/versions.js";

// فحص دخول وكلاء ACP الافتراضي يشغّل الوكيل الحقيقي المثبّت على الجهاز؛ هنا دايماً «مسجّل» إلا لو الاختبار مرّر فحصاً ثانياً.
// يمرَّر صراحةً بدل vi.mock: test/setup.ts يحمّل check.js (عبر engineLogin.js) قبل ملف الاختبار، فالـ mock ما كان يوصله
const readyProbe: AcpProbe = async () => ({ state: "ready" });
const checkEngines = (run: Runner, platform?: NodeJS.Platform, probe: AcpProbe = readyProbe) => checkEnginesWith(run, platform, probe);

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
    expect(r.map((s) => s.state)).toEqual(PROVIDERS.map(() => "not-installed"));
    expect(find(r, "claude-code").installCommand).toContain("install.ps1");
    expect(find(r, "cursor").installCommand).toContain("win32=true");
    expect(find(r, "opencode").installCommand).toBe(`npm install -g @opencode/cli@${MIN_OPENCODE_VERSION}`);
    expect(find(r, "opencode").loginCommand).toBe("");
    const unix = await checkEngines(fake({}), "linux");
    expect(find(unix, "claude-code").installCommand).toContain("install.sh");
    expect(find(unix, "opencode").installCommand).toBe(find(r, "opencode").installCommand);
  });

  it.each([["2.4.4", "ready"], ["2.4.3", "unsupported"], ["2.4.5", "unsupported"]])("checks only the pinned OpenCode CLI (%s)", async (version, state) => {
    const requested: string[][] = [];
    const checked = await checkEngines(async (cmd, args) => {
      if (cmd !== "opencode") return { kind: "not-found" };
      requested.push([...args]);
      return done(0, `opencode v${version}`);
    });
    expect(find(checked, "opencode")).toMatchObject({ state, version });
    expect(requested).toEqual([["--version"]]);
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
    // مخرجات الأوامر (قد تحوي بريداً) لا تتسرب للنتيجة
    expect(JSON.stringify(r)).not.toContain("a@b.c");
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

  it("cursor: يجرّب cursor-agent قبل agent (agent ممكن يكون Grok)، والمثبّت جاهز", async () => {
    const r = await checkEngines(fake({ "cursor-agent --version": done(0, "2025.10.1"), "agent --version": done(0, "grok 9.9.9") }));
    expect(find(r, "cursor")).toMatchObject({ state: "ready", version: "2025.10.1", loginCommand: "cursor-agent login" });
  });

  it("وكلاء ACP: الدخول يتأكد بجلسة ACP قبل أول رسالة (يحتاج دخول، أو غير مدعوم، أو جاهز)", async () => {
    const r = await checkEngines(
      fake({ "grok --version": done(0, "1.0.106"), "gemini --version": done(0, "0.66.0"), "agy --version": done(0, "1.5.29") }),
      "win32",
      async (engine) => (engine === "grok" ? { state: "needs-login" } : engine === "gemini" ? { state: "unsupported", message: "old" } : { state: "ready" }),
    );
    expect(find(r, "grok")).toMatchObject({ state: "needs-login", version: "1.0.106", loginCommand: "grok login" });
    expect(find(r, "gemini")).toMatchObject({ state: "unsupported", message: "old" });
    expect(find(r, "antigravity")).toMatchObject({ state: "ready" });
  });

  it("فحص ACP الحقيقي على وكيل وهمي: مسجّل = جاهز، auth_required = يحتاج دخول، والوكيل اللي يطلع فوراً = غير مدعوم", async () => {
    const fakeAgent = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-acp", "fake-acp.mjs");
    const log = path.join(mkdtempSync(path.join(os.tmpdir(), "seework-probe-test-")), "fake.jsonl");
    const probe = (...flags: string[]) => acpProbe({ launch: () => ({ file: process.execPath, args: [fakeAgent, log, ...flags] }), timeoutMs: 10_000 });
    expect(await probe()("grok")).toEqual({ state: "ready" });
    expect(await probe("auth")("grok")).toEqual({ state: "needs-login" });
    const exits = acpProbe({ launch: () => ({ file: process.execPath, args: ["-e", "process.exit(2)"] }), timeoutMs: 10_000 });
    expect(await exits("gemini")).toMatchObject({ state: "unsupported" });
    // ما ينرسل أي prompt للنموذج أثناء الفحص
    const lines = readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(lines.some((l) => l.req === "session/prompt")).toBe(false);
  });

  it("antigravity: agy مثبّت = جاهز، ودخوله agy acp --login", async () => {
    const r = await checkEngines(fake({ "agy --version": done(0, "agy 1.5.1") }), "win32");
    expect(find(r, "antigravity")).toMatchObject({ state: "ready", version: "1.5.1", loginCommand: "agy acp --login", installCommand: "irm https://antigravity.google/cli/install.ps1 | iex" });
  });

  it("grok: المثبّت جاهز، وأمر التثبيت الرسمي حسب النظام", async () => {
    const r = await checkEngines(fake({ "grok --version": done(0, "grok 0.1.7567") }), "win32");
    expect(find(r, "grok")).toMatchObject({ state: "ready", version: "0.1.7567", installCommand: "irm https://x.ai/cli/install.ps1 | iex" });
  });

  it("gemini: المثبّت جاهز، وغير المثبّت معه أمر التثبيت", async () => {
    const r = await checkEngines(fake({ "gemini --version": done(0, "0.66.0\n") }));
    expect(find(r, "gemini")).toMatchObject({ state: "ready", version: "0.66.0" });
    const none = await checkEngines(fake({}));
    expect(find(none, "gemini")).toMatchObject({ state: "not-installed", installCommand: "npm install -g @google/gemini-cli" });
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

describe("مهلة فحص OpenCode", () => {
  it("opencode --version المعلّق: الفحص يرجع error بسبب واضح، وبقية المحرّكات ما تتأثر", async () => {
    const r = await checkEngines(async (cmd) => (cmd === "opencode" ? { kind: "timeout" } : { kind: "not-found" }));
    expect(find(r, "opencode")).toMatchObject({ state: "error" });
    expect(find(r, "opencode").message).toBe("انتهت مهلة تشغيل opencode (10 ثواني).");
    expect(find(r, "claude-code").state).toBe("not-installed");
  });

  it("المشغّل الحقيقي: أمر معلّق ينقتل بشجرته بعد المهلة ويرجع timeout", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-hang-"));
    const pidFile = path.join(dir, "pid.txt");
    const js = path.join(dir, "hang.cjs");
    // ابن node يمسك المخرجات ويعلّق: لو قتلنا العملية المباشرة بس، الأمر ما يخلص أبداً
    writeFileSync(js, `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
    const name = "seework-hang-tool";
    if (process.platform === "win32") writeFileSync(path.join(dir, name + ".cmd"), `@"${process.execPath}" "${js}" %*
`);
    else writeFileSync(path.join(dir, name), `#!/bin/sh
exec "${process.execPath}" "${js}" "$@"
`, { mode: 0o755 });
    const oldPath = process.env.PATH;
    process.env.PATH = dir + path.delimiter + (oldPath ?? "");
    try {
      const t0 = Date.now();
      expect(await runWithTimeout(name, ["--version"], 1500)).toEqual({ kind: "timeout" });
      expect(Date.now() - t0).toBeLessThan(8000);
      const alive = (pid: number) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      expect(existsSync(pidFile)).toBe(true);
      const pid = Number(readFileSync(pidFile, "utf8"));
      for (let i = 0; i < 300 && alive(pid); i++) await new Promise((r) => setTimeout(r, 25));
      expect(alive(pid)).toBe(false);
    } finally {
      process.env.PATH = oldPath;
      for (let i = 0; i < 30; i++) {
        try {
          rmSync(dir, { recursive: true, force: true });
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    }
  }, 30_000);
});
