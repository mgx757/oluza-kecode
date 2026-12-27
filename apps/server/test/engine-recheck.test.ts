import { describe, expect, it } from "vitest";
import type { Engine, EngineStatus, ServerEvent } from "@seework/shared";
import { checkEngines, checkGit, recheckEngine, type RunResult } from "../src/engines/check.js";
import { MIN_CODEX_VERSION } from "../src/engines/versions.js";
import { EngineChecks, type EngineChecksDeps } from "../src/serverEngineChecks.js";

const ready: EngineStatus = { engine: "codex", state: "ready", version: "9.9.9" };
const slow: EngineStatus = { engine: "codex", state: "error", slow: true, message: "انتهت المهلة" };
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

/** فحوصات بنتائج مرتّبة: كل فحص كامل ياخذ النتيجة اللي بعدها */
function setup(results: EngineStatus[][], recheck?: (engine: Engine) => Promise<EngineStatus | null>) {
  const events: ServerEvent[] = [];
  const calls: Engine[] = [];
  let i = 0;
  const checks = new EngineChecks({
    checkEngines: async () => results[Math.min(i++, results.length - 1)]!,
    checkGit: async () => ({ installed: true, version: "2.50.0" }),
    checkCustomEngine: async () => null,
    ...(recheck ? { recheckEngine: (e: Engine) => (calls.push(e), recheck(e)) } : {}),
    auth: { info: () => ({ mode: "claudeLogin", keySaved: false }) } as unknown as EngineChecksDeps["auth"],
    agents: { list: () => [] } as unknown as EngineChecksDeps["agents"],
    broadcast: (e) => events.push(e),
  });
  const state = (engine: Engine = "codex") => checks.enginesEvent?.statuses.find((s) => s.engine === engine);
  return { checks, events, calls, state };
}

describe("محرّك ما رد على الفحص في وقته", () => {
  it("أول فحص: بدء الجلسة ينتظر الإعادة وينجح، وإعادة وحدة تكفي للطلبات المتزامنة", async () => {
    const d = deferred<EngineStatus>();
    const { checks, calls, events, state } = setup([[slow]], () => d.promise);
    await checks.initialCheck;
    let started = false;
    const starts = Promise.all([checks.checkEngineReady("codex"), checks.checkEngineReady("codex")]).then(() => (started = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(started).toBe(false);
    d.resolve(ready);
    await starts;
    expect(calls).toEqual(["codex"]);
    expect(state()).toEqual(ready);
    expect(events).toHaveLength(1);
  });

  it("كان جاهز: يبقى جاهز أثناء الإعادة والجلسة تبدأ على طول", async () => {
    const d = deferred<EngineStatus>();
    const { checks, state } = setup([[ready], [slow]], () => d.promise);
    await checks.initialCheck;
    await checks.runEngineCheck();
    expect(state()).toEqual({ ...ready, slow: true });
    await checks.checkEngineReady("codex");
    d.resolve({ engine: "codex", state: "needs-login" });
    await checks.recheckSlow("codex");
    expect(state()?.state).toBe("needs-login");
  });

  it("ما رد حتى بعد الإعادة: ترفض الجلسة بالسبب، وما نعتمد جاهزيته القديمة", async () => {
    const { checks, state } = setup([[ready], [slow]], async () => ({ ...slow, message: "حتى بعد إعادة المحاولة" }));
    await checks.initialCheck;
    await checks.runEngineCheck();
    await checks.recheckSlow("codex");
    expect(state()?.state).toBe("error");
    await expect(checks.checkEngineReady("codex")).rejects.toThrow("حتى بعد إعادة المحاولة");
  });

  it("نتيجة إعادة قديمة ما تغطي على فحص كامل أحدث", async () => {
    const d = deferred<EngineStatus>();
    const { checks, events, state } = setup([[slow], [{ engine: "codex", state: "needs-login" }]], () => d.promise);
    await checks.initialCheck;
    await checks.runEngineCheck();
    const pending = checks.recheckSlow("codex");
    d.resolve(ready);
    await pending;
    expect(state()?.state).toBe("needs-login");
    expect(events).toEqual([]);
  });

  it("رفض التشغيل بسبب الدخول: جاهزيته القديمة ما ترجع مع فحص متأخر", async () => {
    const { checks, state } = setup([[ready], [slow]], () => new Promise(() => {}));
    await checks.initialCheck;
    checks.markNeedsLogin("codex", "سجّل دخول");
    await checks.runEngineCheck();
    expect(state()?.state).toBe("error");
  });

  it("خطأ حقيقي (مو تأخير) ما ينعاد، وتأخر محرّك ما يأخر محرّك ثاني", async () => {
    const broken = setup([[{ engine: "codex", state: "error", message: "خربان" }]], async () => ready);
    await expect(broken.checks.checkEngineReady("codex")).rejects.toThrow("خربان");
    expect(broken.calls).toEqual([]);
    const other = setup([[slow, { engine: "opencode", state: "ready" }]], () => new Promise(() => {}));
    await other.checks.checkEngineReady("opencode");
  });
});

describe("إعادة الفحص بمهلة أطول", () => {
  const done = (stdout: string): RunResult => ({ kind: "done", code: 0, stdout, stderr: "" });

  it("التأخير يتعلّم slow، والإعادة تفحص المحرّك وحده", async () => {
    const first = await checkEngines(async () => ({ kind: "timeout" }), "win32", async () => ({ state: "ready" }));
    expect(first.every((s) => s.slow && s.state === "error")).toBe(true);
    const seen: string[] = [];
    const again = await recheckEngine("codex", async (cmd) => (seen.push(cmd), done(MIN_CODEX_VERSION)), "win32");
    expect(again).toMatchObject({ engine: "codex", state: "ready" });
    expect(again?.slow).toBeUndefined();
    expect(new Set(seen)).toEqual(new Set(["codex"]));
    expect((await recheckEngine("codex", async () => ({ kind: "timeout" }), "win32"))?.message).toContain("بعد إعادة المحاولة");
  });

  it("git: تأخير واحد ما يعطّل نسخ الجلسات", async () => {
    expect(await checkGit(async () => ({ kind: "timeout" }), async () => done("git version 2.50.0"))).toEqual({ installed: true, version: "2.50.0" });
    expect((await checkGit(async () => ({ kind: "timeout" }))).installed).toBe(false);
  });
});
