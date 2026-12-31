import { describe, expect, it, vi } from "vitest";
import { classifyEngineError, type Engine, type EngineStatus, type ServerEvent } from "@seework/shared";
import { EngineWatch, verdictOf, type Verdict } from "../src/engineWatch.js";
import { EngineChecks } from "../src/serverEngineChecks.js";

const REVOKED = "Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.";

function setup(verdict: () => Verdict, mode: "claudeLogin" | "apiKey" = "claudeLogin") {
  const events: ServerEvent[] = [];
  const ready: EngineStatus[] = [{ engine: "codex", state: "ready" }, { engine: "claude-code", state: "ready" }, { engine: "opencode", state: "ready" }];
  const recheckEngine = vi.fn(async (engine: Engine): Promise<EngineStatus> => ({ engine, state: "needs-login" }));
  const verify = vi.fn(async () => verdict());
  const checks = new EngineChecks({
    checkEngines: async () => ready,
    checkGit: async () => ({ installed: true }),
    checkCustomEngine: async () => null,
    recheckEngine,
    verify,
    auth: { info: () => ({ mode, keySaved: true }) } as never,
    agents: { list: () => [] } as never,
    broadcast: (e) => events.push(e),
  });
  const state = (engine: Engine) => checks.enginesEvent?.statuses.find((s) => s.engine === engine);
  return { checks, events, state, verify, recheckEngine };
}

describe("تشخيص المحرّك", () => {
  it("رسالة Codex الحقيقية لما ينلغى الدخول تتصنّف مشكلة دخول", () => {
    for (const text of [`تعذّر تشغيل Codex: ${REVOKED}`, "401 Unauthorized: Encountered invalidated oauth token for user", "OAuth token has expired"]) expect(classifyEngineError(text)).toBe("invalid_credentials");
    expect(verdictOf(new Error(REVOKED))).toBe("signed-out");
    expect(verdictOf(new Error("لم يردّ المحرّك بحدود الخطة"))).toBe("unknown");
    // كلام عادي ما يتصنّف غلط
    expect(classifyEngineError("تعذّر تشغيل Codex: spawn failed")).toBe("startup_failed");
  });

  it("إعادة الفحص ما ترجّعه «متصل» وهو مو شغّال، ويرجع لما يتحقق", async () => {
    let verdict: Verdict = "signed-out";
    const { checks, state } = setup(() => verdict);
    await checks.initialCheck;
    checks.noteFailure("codex", classifyEngineError(REVOKED));
    expect(state("codex")).toMatchObject({ state: "needs-login", signedOut: true });
    await checks.runEngineCheck();
    await vi.waitFor(() => expect(state("codex")?.state).toBe("needs-login"));
    verdict = "ok";
    await checks.runEngineCheck();
    await vi.waitFor(() => expect(state("codex")).toEqual({ engine: "codex", state: "ready" }));
  });

  it("ما قدرنا نتحقق: إعادة الفحص تخلي المستخدم يجرّب، ما تقفله للأبد", async () => {
    const { checks, state } = setup(() => "unknown");
    await checks.initialCheck;
    checks.noteFailure("codex", "invalid_credentials");
    await checks.runEngineCheck();
    await vi.waitFor(() => expect(state("codex")?.state).toBe("ready"));
  });

  it("حد الاستهلاك ينحفظ كمشكلة والمحرّك يبقى جاهز، ويروح مع أول دور ناجح", async () => {
    const { checks, state, events } = setup(() => "ok");
    await checks.initialCheck;
    checks.noteFailure("codex", "quota_limit");
    expect(state("codex")).toMatchObject({ state: "ready", issue: { kind: "quota_limit" } });
    checks.noteSuccess("codex");
    expect(state("codex")?.issue).toBeUndefined();
    expect(events).toHaveLength(2);
    checks.noteSuccess("codex");
    expect(events).toHaveLength(2);
  });

  it("مفتاح نموذج واحد في OpenCode ومفتاح API في Claude ما يوقفون المحرّك كله", async () => {
    const { checks, state } = setup(() => "ok", "apiKey");
    await checks.initialCheck;
    checks.noteFailure("opencode", "invalid_credentials");
    checks.noteFailure("claude-code", "invalid_credentials");
    expect([state("opencode")?.state, state("claude-code")?.state]).toEqual(["ready", "ready"]);
  });

  it("انسجّل خروج من الجهاز: الفحص الجديد يعلّمه إنه كان يشتغل", async () => {
    const { checks, state } = setup(() => "ok");
    await checks.initialCheck;
    await checks.recheckOne("codex");
    expect(state("codex")).toMatchObject({ state: "needs-login", signedOut: true });
  });
});

describe("متابعة ملف الدخول", () => {
  it("أول قراءة ما تفحص، والتغيير يفحص ويتحقق، والتجديد من المحرّك نفسه ما يفحص", async () => {
    let stamp: string | undefined = "1:10";
    let proven = false;
    const changed = vi.fn(async () => {});
    const verify = vi.fn(async () => {});
    const watch = new EngineWatch({ engines: () => ["codex"], ready: () => true, provenRecently: () => proven, stamp: async () => stamp, changed, verify });
    await watch.poll();
    await watch.poll();
    expect(changed).not.toHaveBeenCalled();
    stamp = "none";
    await watch.poll();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(verify).not.toHaveBeenCalled();
    stamp = "2:10";
    await watch.poll();
    expect(verify).toHaveBeenCalledTimes(1);
    proven = true;
    stamp = "3:10";
    await watch.poll();
    expect(changed).toHaveBeenCalledTimes(2);
  });
});
