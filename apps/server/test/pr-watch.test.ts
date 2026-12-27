import { describe, expect, it } from "vitest";
import type { WorkspaceInfo } from "@seework/shared";
import type { GhResult } from "../src/pr.js";
import { parsePrStatus, PrWatcher } from "../src/prWatch.js";
import type { Session } from "../src/session.js";

const URL = "https://github.com/acme/app/pull/7";
const run = (name: string, conclusion: string | null, extra: object = {}) => ({ name, workflowName: "CI", status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion: conclusion ?? "", detailsUrl: "https://github.com/acme/app/actions/runs/1/job/2", ...extra });
const reply = (checks: object[], extra: object = {}) => JSON.stringify({ state: "OPEN", mergeable: "MERGEABLE", statusCheckRollup: checks, ...extra });

describe("قراءة رد gh", () => {
  it("يعدّ الناجح والفاشل والشغّال، والمتخطّى ناجح، والخدمات القديمة", () => {
    expect(parsePrStatus(reply([
      run("build", "SUCCESS"), run("docs", "SKIPPED"), run("lint", "FAILURE"), run("e2e", null), run("old", "CANCELLED", { detailsUrl: "javascript:alert(1)" }),
      { context: "ext", state: "ERROR", targetUrl: "https://ci.example/1" }, { context: "wait", state: "PENDING" },
    ]))).toEqual({ state: "open", passed: 2, failed: 3, pending: 2, failures: [
      { name: "lint", url: "https://github.com/acme/app/actions/runs/1/job/2" }, { name: "old" }, { name: "ext", url: "https://ci.example/1" },
    ] });
  });

  it("إعادة التشغيل تحل محل القديمة، ونفس الاسم في run ثاني فحص لحاله", () => {
    const other = { detailsUrl: "https://github.com/acme/app/actions/runs/9/job/1" };
    expect(parsePrStatus(reply([run("b", "SUCCESS", { startedAt: "2026-01-02" }), run("b", "FAILURE", { startedAt: "2026-01-01" }), run("b", "FAILURE", other)]))).toMatchObject({ passed: 1, failed: 1 });
  });

  it("التعارض للمفتوح بس، والرد الغريب يُرفض", () => {
    expect(parsePrStatus(reply([], { mergeable: "CONFLICTING" })).conflicts).toBe(true);
    expect(parsePrStatus(reply([], { state: "MERGED", mergeable: "CONFLICTING" }))).toEqual({ state: "merged", passed: 0, failed: 0, pending: 0, failures: [] });
    expect(() => parsePrStatus("{}")).toThrow();
  });
});

function setup(url = URL) {
  const t = { now: 1_000_000_000_000, calls: [] as string[][], emitted: 0, saved: 0, out: { code: 0, stdout: reply([run("b", null)]), stderr: "" } as GhResult };
  const workspace = { mode: "worktree", state: "active", originalDir: "D:/a", worktreePath: "D:/w", git: true, pr: { url } } as WorkspaceInfo;
  const s = { id: "a", closed: false, lastActivity: t.now, hasActiveWorktree: true, workspace, info: () => ({}), saveMeta: () => t.saved++, emitLive: () => t.emitted++ };
  const sessions = new Map([["a", s as unknown as Session]]);
  const w = new PrWatcher({ sessions, gh: async (args) => { t.calls.push([...args]); return t.out; } }, () => t.now);
  return { t, s, sessions, w, status: () => s.workspace.pr?.status };
}

describe("متابعة طلب الدمج", () => {
  it("شغّالة كل 30 ثانية، وخلصت كل 5 دقايق، ونفس الحالة ما تنبث مرتين", async () => {
    const { t, w, status } = setup();
    await w.tick();
    expect(t.calls).toEqual([["pr", "view", URL, "--json", "state,mergeable,statusCheckRollup,headRefOid"]]);
    expect(status()).toMatchObject({ pending: 1 });
    await w.tick();
    expect(t.calls).toHaveLength(1);
    t.now += 30_000;
    await w.tick();
    expect([t.calls.length, t.emitted, t.saved]).toEqual([2, 1, 1]);
    t.out = { code: 0, stdout: reply([run("b", "SUCCESS")]), stderr: "" };
    t.now += 30_000;
    await w.tick();
    expect(status()).toMatchObject({ passed: 1, pending: 0 });
    t.now += 60_000;
    await w.tick();
    expect(t.calls).toHaveLength(3);
    t.now += 240_000;
    await w.tick();
    expect(t.calls).toHaveLength(4);
  });

  it("بدون فحوص: سريع أول 10 دقايق، ثم بطيء", async () => {
    const { t, w } = setup();
    t.out = { code: 0, stdout: reply([]), stderr: "" };
    await w.tick();
    t.now += 30_000;
    await w.tick();
    expect(t.calls).toHaveLength(2);
    t.now += 600_000;
    await w.tick();
    t.now += 30_000;
    await w.tick();
    expect(t.calls).toHaveLength(3);
  });

  it("المدموج والمحادثة القديمة والرابط الغريب ما ينجلبون", async () => {
    const merged = setup();
    merged.t.out = { code: 0, stdout: reply([], { state: "MERGED" }), stderr: "" };
    await merged.w.tick();
    merged.t.now += 3_600_000;
    await merged.w.tick();
    expect(merged.t.calls).toHaveLength(1);
    const old = setup();
    old.s.lastActivity -= 15 * 24 * 3_600_000;
    await old.w.tick();
    const odd = setup("https://evil.example/pull/7");
    await odd.w.tick();
    expect([old.t.calls.length, odd.t.calls.length]).toEqual([0, 0]);
  });

  it("فشل الجلب يبقي آخر حالة ويعلّم عليها، والتحديث اليدوي يرجّعها وما يتكرر بسرعة", async () => {
    const { t, s, w, status } = setup();
    await w.tick();
    const good = t.out;
    t.out = { code: 1, stdout: "", stderr: "network" };
    t.now += 30_000;
    await w.tick();
    expect(status()).toMatchObject({ pending: 1, stale: true });
    t.out = good;
    await w.refresh(s as unknown as Session);
    expect(t.calls).toHaveLength(2);
    t.now += 5_000;
    await w.refresh(s as unknown as Session);
    expect(status()).toMatchObject({ pending: 1 });
    expect(status()).not.toHaveProperty("stale");
  });

  it("التنبيه: أول فشل مرة وحدة، ثم النجاح بعد إعادة التشغيل، وفشل الجلب ما ينبّه", async () => {
    const { t, sessions } = setup();
    const got: string[] = [];
    const w = new PrWatcher({ sessions, gh: async () => t.out, onOutcome: (_s, o) => got.push(o) }, () => t.now);
    const next = async (...checks: object[]) => {
      t.out = checks.length ? { code: 0, stdout: reply(checks), stderr: "" } : { code: 1, stdout: "", stderr: "x" };
      t.now += 300_000;
      await w.tick();
    };
    await next(run("a", null), run("b", "SUCCESS"));
    expect(got).toEqual([]);
    await next(run("a", null), run("b", "FAILURE"));
    await next(run("a", "FAILURE"), run("b", "FAILURE"));
    await next();
    await next(run("a", "FAILURE"), run("b", "FAILURE"));
    expect(got).toEqual(["failed"]);
    await next(run("a", null), run("b", "SUCCESS"));
    await next(run("a", "SUCCESS"), run("b", "SUCCESS"));
    expect(got).toEqual(["failed", "passed"]);
  });

  it("انفتح طلب جديد أثناء الجلب: الرد القديم ما ينكتب عليه، وينجلب على طول", async () => {
    const { t, s, sessions, status } = setup();
    let swap = true;
    const w = new PrWatcher({ sessions, gh: async () => {
      if (swap) s.workspace.pr = { url: URL };
      swap = false;
      return t.out;
    } }, () => t.now);
    await w.tick();
    expect(status()).toBeUndefined();
    await w.tick();
    expect(status()).toMatchObject({ pending: 1 });
  });
});
