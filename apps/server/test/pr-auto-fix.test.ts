import { describe, expect, it } from "vitest";
import { COMMAND_ACCESS, MAX_PR_FIX_ROUNDS, toEnglish, type PrStatus, type ServerEvent } from "@seework/shared";
import type { GhResult } from "../src/pr.js";
import { prAutoStep, setPrAutoFix } from "../src/prAutoFix.js";
import type { Session } from "../src/session.js";

const URL = "https://github.com/acme/app/pull/7";
const sha = (n: number) => String(n).repeat(40);
const failed = (head: number): PrStatus => ({ state: "open", passed: 1, failed: 1, pending: 0, head: sha(head), failures: [{ name: "t", url: `https://github.com/acme/app/actions/runs/1/job/${head}` }] });

/** جلسة وهمية فيها اللي يقراه الإصلاح بس */
function setup() {
  const t = { log: "boom", view: { state: "OPEN", headRefOid: sha(1) }, changed: true, notices: [] as string[], sent: [] as string[], pushes: 0 };
  const gh = async (args: readonly string[]): Promise<GhResult> => ({ code: 0, stderr: "", stdout: args[0] === "api" ? `##[error]${t.log}` : JSON.stringify(t.view) });
  const s = {
    id: "a", closed: false, planning: false, changingMode: false, busy: false, inFlight: 0, queue: [] as unknown[], fix: null, prFix: null as Session["prFix"], unusable: null, workspaceOpBlock: null,
    hasActiveWorktree: true, checksRun: null, installProc: null, networkWait: null, work: null as unknown, stopRequested: false, lastChecks: undefined as unknown,
    workspace: { worktreePath: "D:/w", pr: { url: URL, status: failed(1) } as NonNullable<Session["workspace"]["pr"]> },
    log: { info() {}, warn() {} }, info: () => ({}), saveMeta() {}, emitLive() {},
    publish: (e: ServerEvent) => void (e.type === "notice" && t.notices.push(e.text)),
    send: async (text: string) => void t.sent.push(text),
    preparePr: async () => ({ draftId: "d", body: "b" }),
    createPr: async () => { t.pushes++; },
  };
  const session = s as unknown as Session;
  const step = () => prAutoStep(session, gh, async () => t.changed);
  /** الوكيل خلص دوره بنجاح */
  const agentDone = () => { s.prFix!.done = true; };
  /** GitHub خلّص الفحوص على commit جديد */
  const checks = (status: PrStatus) => { s.workspace.pr.status = status; t.view.headRefOid = status.head!; };
  return { t, s, session, step, agentDone, checks, auto: () => s.workspace.pr.auto };
}

describe("الإصلاح التلقائي لفحوص طلب الدمج", () => {
  it("مطفّي: ما يسوي شي. والتفعيل من الكمبيوتر بس، والإطفاء من أي جهاز", async () => {
    const x = setup();
    await x.step();
    expect(x.t.sent).toEqual([]);
    const access = COMMAND_ACCESS["set-pr-autofix"] as { conditional: (c: unknown) => boolean };
    expect([access.conditional({ on: true }), access.conditional({ on: false }), access.conditional({})]).toEqual([false, true, false]);
  });

  it("يرسل السبب، ويرفع بعد ما يخلص، ويقول لما تنجح", async () => {
    const x = setup();
    setPrAutoFix(x.session, true);
    await x.step();
    expect(x.t.sent).toHaveLength(1);
    expect(x.t.sent[0]).toContain("boom");
    x.s.busy = true;
    await x.step();
    expect(x.t.pushes).toBe(0);
    x.s.busy = false;
    x.agentDone();
    await x.step();
    expect(x.t.pushes).toBe(1);
    // GitHub لسه يرجع الـ commit القديم: ما نبدأ من جديد
    await x.step();
    expect(x.t.sent).toHaveLength(1);
    x.checks({ ...failed(2), failed: 0, failures: [] });
    await x.step();
    expect(x.auto()).toEqual({ round: 0 });
    expect(x.t.notices.at(-1)).toContain("نجحت");
    for (const n of x.t.notices) expect(toEnglish(n)).not.toMatch(/[\u0600-\u06ff]/);
  });

  it("ينتظر كل الفحوص، والجلسة لين تفضى", async () => {
    const x = setup();
    setPrAutoFix(x.session, true);
    x.checks({ ...failed(1), pending: 1 });
    await x.step();
    x.checks(failed(1));
    x.s.queue.push("رسالة");
    await x.step();
    expect(x.t.sent).toEqual([]);
  });

  it("يوقف بعد آخر محاولة، ولو تكرر نفس الخطأ", async () => {
    const x = setup();
    setPrAutoFix(x.session, true);
    for (let i = 1; i <= MAX_PR_FIX_ROUNDS; i++) {
      x.t.log = "boom" + "x".repeat(i);
      x.checks(failed(i));
      await x.step();
      x.agentDone();
      await x.step();
    }
    expect([x.t.sent.length, x.t.pushes]).toEqual([MAX_PR_FIX_ROUNDS, MAX_PR_FIX_ROUNDS]);
    x.checks(failed(9));
    await x.step();
    expect(x.auto()).toBeUndefined();
    expect(x.t.sent).toHaveLength(MAX_PR_FIX_ROUNDS);

    const y = setup();
    setPrAutoFix(y.session, true);
    await y.step();
    y.agentDone();
    await y.step();
    y.checks(failed(2));
    await y.step();
    expect(y.auto()).toBeUndefined();
    expect(y.t.notices.at(-1)).toContain("الخطأ نفسه");
    expect(toEnglish(y.t.notices.at(-1)!)).not.toMatch(/[\u0600-\u06ff]/);
  });

  it.each([
    ["الدور فشل أو وقف", (x: ReturnType<typeof setup>) => void (x.s.prFix!.done = false)],
    ["المستخدم أوقفه", (x: ReturnType<typeof setup>) => void (x.s.stopRequested = true)],
    ["وصل الحد", (x: ReturnType<typeof setup>) => void (x.s.work = { hit: "cost" })],
    ["الفحوص المحلية فشلت", (x: ReturnType<typeof setup>) => void (x.s.lastChecks = { ok: false, at: Date.now() + 1000 })],
    ["ما تغيّر شي", (x: ReturnType<typeof setup>) => void (x.t.changed = false)],
    ["الطلب تقفّل", (x: ReturnType<typeof setup>) => void (x.t.view.state = "CLOSED")],
    ["فيه commit من شخص ثاني", (x: ReturnType<typeof setup>) => void (x.t.view.headRefOid = sha(5))],
  ])("ما يرفع وينطفي: %s", async (_name, change) => {
    const x = setup();
    setPrAutoFix(x.session, true);
    await x.step();
    x.agentDone();
    change(x);
    await x.step();
    expect(x.t.pushes).toBe(0);
    expect(x.auto()).toBeUndefined();
    expect(toEnglish(x.t.notices.at(-1)!)).not.toMatch(/[\u0600-\u06ff]/);
  });

  it("رسالة من المستخدم وسط الإصلاح: ما يرفع، والإطفاء يلغي المحاولة", async () => {
    const x = setup();
    setPrAutoFix(x.session, true);
    await x.step();
    x.s.prFix = null; // sessionTurns يلغيها مع رسالة المستخدم
    await x.step();
    expect([x.t.pushes, x.t.sent.length, x.auto()?.round]).toEqual([0, 1, 1]);
    setPrAutoFix(x.session, false);
    expect(x.auto()).toBeUndefined();
  });
});
