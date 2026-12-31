import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalMode, Engine, HistoryEvent, ServerEvent } from "@seework/shared";
import type { EngineHost, EngineStartOptions, SavedAttachment } from "../src/engines/types.js";
import type { DelegationDeps } from "../src/delegation.js";
import { DelegationLock, folderKey } from "../src/delegationLock.js";
import { SUBAGENT_POLICY_DENIED } from "../src/engines/subagent-policy.js";
import { Logger, setLogger } from "../src/log.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-dlg-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-dlg-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-dlg-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(() => {
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 15));
  expect(cond()).toBe(true);
}

/** محرّك فرعي وهمي: يسجّل رسالته وخياراته، ويشغّل السيناريو اللي نعطيه لما توصله الرسالة */
class SubAdapter extends FakeAdapter {
  interrupted = 0;
  constructor(private readonly script: (host: EngineHost, self: SubAdapter) => Promise<void> | void = () => {}) {
    super(false);
  }
  override start(options: EngineStartOptions, host: EngineHost) {
    super.start(options, host);
  }
  override send(text: string, attachments: SavedAttachment[]) {
    super.send(text, attachments);
    void Promise.resolve().then(() => this.script(this.host, this));
  }
  override async interrupt() {
    this.interrupted++;
  }
}

const signal = () => new AbortController().signal;

type Ev<T extends HistoryEvent["type"]> = Extract<HistoryEvent, { type: T }>;

function setup(opts: { mode?: ApprovalMode; timeoutMin?: number; allow?: boolean; lock?: DelegationLock; sessions?: Session[]; next?: () => SubAdapter; cwd?: string } = {}) {
  const store = new SessionStore(path.join(dataDir, "sessions"));
  const events: ServerEvent[] = [];
  const adapter = new FakeAdapter();
  const sessions = opts.sessions ?? [];
  const deps: DelegationDeps = {
    lock: opts.lock ?? new DelegationLock(),
    prepare: async () => {
      if (!opts.next) throw new Error("Grok Build يحتاج إلى تسجيل دخول.");
      return opts.next();
    },
    prefs: () => ({ allow: opts.allow ?? true, timeoutMin: opts.timeoutMin ?? 30 }),
    busyElsewhere: (s) => sessions.find((o) => o !== s && !o.closed && folderKey(o.cwd) === folderKey(s.cwd) && (o.busy || !!o.delegationRun)),
    readyEngines: () => ["codex", "grok"],
  };
  const cwd = opts.cwd ?? projectDir;
  const s = new Session(cwd, (e) => events.push(e), "claude-code", adapter, {
    store, approvalMode: opts.mode ?? "partial", workspace: { mode: "direct", originalDir: cwd, git: false }, delegation: deps,
  });
  sessions.push(s);
  const history = () => s.history();
  const of = <T extends HistoryEvent["type"]>(type: T) => history().filter((e): e is Ev<T> => e.type === type);
  return { s, adapter, events, history, of, deps, sessions };
}

/** طلب كتابة ملف من مضيف (أصلي أو فرعي)، والموافقة عليه لو approve */
async function write(s: Session, host: EngineHost, file: string, content: string, decide: "approve" | "reject" | "none" = "approve", reason?: string) {
  const before = s.history().filter((e) => e.type === "edit-request").length;
  const p = host.requestApproval({ kind: "tool", tool: "Write", input: { file_path: file, content }, callId: `call-${file}`, signal: signal() });
  if (decide === "none") return p;
  await waitFor(() => s.history().filter((e) => e.type === "edit-request").length > before);
  const card = s.history().filter((e): e is Ev<"edit-request"> => e.type === "edit-request").at(-1)!;
  if (decide === "approve") await s.approve(card.edit.id);
  else s.reject(card.edit.id, reason);
  return p;
}

describe("التفويض: خطة بمحرّك، تنفيذ بثاني، مراجعة بثالث", () => {
  it("Claude يخطط ثم Grok ينفّذ ثم Codex يراجع: المراجعة تشوف تعديلات الفرعي (sub) في الـ diff، والنتيجة سياق للرسالة الجاية", async () => {
    const { s, adapter, events, of } = setup();
    await s.setPlanMode(true);
    await s.send("أضف إعداد التسجيل");
    adapter.host.onTurnDone({ isError: false, plan: "1. أنشئ logger.json فيه level=info" });
    const plan = s.info().pendingPlan!;

    // Grok ينفّذ الخطة (من بطاقة الخطة)
    const grok = new SubAdapter(async (host) => {
      host.onToolUse("Read", "README.md");
      const d = await write(s, host, "logger.json", '{"level":"info"}\n');
      expect(d.approved).toBe(true);
      host.onText("أنشأت logger.json.");
      host.onTurnDone({ isError: false });
    });
    await s.delegate("grok", grok, { mode: "execute", planId: plan.id, lang: "ar" });
    expect(s.planning).toBe(false);
    expect(s.info().pendingPlan).toBeUndefined();
    expect(grok.options.planMode).toBe(false);
    expect(grok.sent[0]).toContain("## Approved plan (carry it out)");
    expect(grok.sent[0]).toContain("أنشئ logger.json");
    expect(grok.sent[0]).toContain("<seework_handoff");
    // الفرعي ما ياخذ أداة التفويض (عمق واحد)
    expect((grok.options as { delegate?: unknown }).delegate).toBeUndefined();
    expect(grok.closed).toBe(true);
    const start = of("delegation-start")[0]!;
    expect(start).toMatchObject({ engine: "grok", mode: "execute", source: "ui", by: "claude-code" });
    const card = of("edit-request").at(-1)!;
    expect(card).toMatchObject({ sub: start.id, subEngine: "grok" });
    expect(of("approval-resolved").at(-1)).toMatchObject({ sub: start.id, approved: true });
    expect(of("tool-use").at(-1)).toMatchObject({ sub: start.id, tool: "Read" });
    const grokResult = of("delegation-result")[0]!;
    expect(grokResult).toMatchObject({ id: start.id, ok: true, text: "أنشأت logger.json." });
    expect(grokResult.files.join("\n")).toContain("logger.json (create): approved");

    // Codex يراجع: diff آخر دور = تعديلات Grok
    let reviewPrompt = "";
    const codex = new SubAdapter((host, self) => {
      reviewPrompt = self.sent[0]!;
      host.onText("logger.json سليم.");
      host.onTurnDone({ isError: false });
    });
    await s.review("codex", codex, "turn", "ar");
    expect(codex.options.planMode).toBe(true);
    expect(reviewPrompt).toContain("+++ b/logger.json");
    expect(reviewPrompt).toContain('+{"level":"info"}');
    expect(of("delegation-result")[1]).toMatchObject({ engine: "codex", mode: "review", ok: true, text: "logger.json سليم." });

    // الرسالة الجاية للمحرّك الأصلي تاخذ النتيجتين مرة وحدة
    await s.send("كمّل");
    const prompt = adapter.prompts.at(-1)!;
    expect(prompt).toContain('<seework_delegation engine="grok" mode="execute" status="completed">');
    expect(prompt).toContain('<seework_delegation engine="codex" mode="review" status="completed">');
    expect(prompt.endsWith("كمّل")).toBe(true);
    adapter.host.onTurnDone({ isError: false });
    await s.send("ثاني");
    expect(adapter.prompts.at(-1)).toBe("ثاني");
    expect(events.some((e) => e.type === "session" && e.session.delegation?.engine === "grok")).toBe(true);
    await s.close();
  });

  it("المراجعة للقراءة فقط دائماً: planMode حتى لو الجلسة مو بوضع التخطيط، والكتابة تنرفض بدون بطاقة", async () => {
    const { s, adapter, of } = setup({ mode: "full" });
    await s.send("x");
    await write(s, adapter.host, "a.txt", "a");
    adapter.host.onTurnDone({ isError: false });
    let denied: unknown;
    const codex = new SubAdapter(async (host) => {
      denied = await host.requestApproval({ kind: "tool", tool: "Write", input: { file_path: "b.txt", content: "b" }, signal: signal() });
      host.onText("ملاحظة");
      host.onTurnDone({ isError: false });
    });
    expect(s.planning).toBe(false);
    await s.delegate("codex", codex, { mode: "review" });
    expect(codex.options.planMode).toBe(true);
    expect(denied).toMatchObject({ approved: false });
    expect(of("edit-request")).toHaveLength(1);
    await s.close();
  });

  it("مراجعة طلب دمج برابطه: تغييرات الطلب مو الجلسة، ومحرّك الجلسة نفسه ينفع، والرابط ينحفظ", async () => {
    const { s, adapter, of } = setup({ mode: "full" });
    await s.send("x");
    adapter.host.onTurnDone({ isError: false });
    const same = new SubAdapter((host) => {
      host.onText("ملاحظة");
      host.onTurnDone({ isError: false });
    });
    const url = "https://github.com/acme/app/pull/7";
    const gh = async (args: readonly string[]) => ({ code: 0, stderr: "", stdout: args[1] === "view" ? JSON.stringify({ title: "T", state: "OPEN" }) : "diff --git a/z.ts b/z.ts\n+++ b/z.ts\n+1\n" });
    await s.delegate(s.engine, same, { mode: "review", pr: { url, gh } });
    expect(same.sent[0]).toContain("z.ts");
    expect(same.options.planMode).toBe(true);
    expect(of("delegation-start")[0]).toMatchObject({ pr: url, mode: "review" });
    expect(of("delegation-result")[0]).toMatchObject({ ok: true, text: "ملاحظة" });
    await s.close();
  });

  it("تفويض ثاني: السياق بدون أحداث الفرعي الخام، ومعه ملخص التفويض السابق", async () => {
    const { s, adapter } = setup({ mode: "full" });
    await s.send("ابدأ المهمة");
    adapter.host.onText("تمام");
    adapter.host.onTurnDone({ isError: false });
    const grok = new SubAdapter(async (host) => {
      await write(s, host, "secret-sub.txt", "x", "none");
      host.onText("ردّ داخلي من Grok ما ينتقل خام");
      host.onText("انتهيت من grok");
      host.onTurnDone({ isError: false });
    });
    await s.delegate("grok", grok, { mode: "execute", task: "أنشئ secret-sub.txt" });
    const codex = new SubAdapter((host) => {
      host.onText("تم");
      host.onTurnDone({ isError: false });
    });
    await s.delegate("codex", codex, { mode: "execute", task: "المهمة الثانية" });
    const handoff = codex.sent[0]!;
    expect(handoff).toContain("## Delegated to other agents (summaries)");
    expect(handoff).toContain("Grok Build (sub-agent task): completed");
    expect(handoff).toContain("secret-sub.txt");
    // الأحداث الخام للفرعي (نصّه كرد للوكيل، وملفاته كتعديلات الجلسة) ما تنتقل
    expect(handoff).not.toContain("Agent (final reply): ردّ داخلي");
    expect(handoff).not.toMatch(/## File changes[\s\S]*secret-sub\.txt/);
    expect(handoff).toContain("## Your task\nالمهمة الثانية");
    await s.close();
  });
});

describe("التفويض: الموافقات", () => {
  it("الفرعي يرث وضع موافقات الأصلي لحظة الطلب، والرفض يرجع للفرعي بسببه", async () => {
    const { s, of } = setup({ mode: "full" });
    const decisions: unknown[] = [];
    let host!: EngineHost;
    const grok = new SubAdapter(async (h) => {
      host = h;
      // الكامل ينقبل تلقائياً، والجزئي يسأل لأن الجلسة تشتغل في مجلد المشروع نفسه
      decisions.push(await write(s, h, "auto.txt", "a", "none"));
      await s.setApprovalMode("partial");
      decisions.push(await write(s, h, "manual.txt", "b", "reject", "لا تلمس هذا الملف"));
      h.onTurnDone({ isError: false });
    });
    await s.delegate("grok", grok, { mode: "execute", task: "عدّل" });
    expect(host).toBeDefined();
    expect(decisions[0]).toMatchObject({ approved: true });
    expect(decisions[1]).toEqual({ approved: false, reason: "لا تلمس هذا الملف" });
    const resolved = of("approval-resolved");
    expect(resolved[0]).toMatchObject({ auto: true, approved: true });
    expect(resolved[1]).toMatchObject({ approved: false, reason: "لا تلمس هذا الملف" });
    expect(of("delegation-result")[0]!.files.join("\n")).toContain("manual.txt (create): rejected — reason: لا تلمس هذا الملف");
    await s.close();
  });

  it("عمق واحد: طلب من وكيل أصلي داخل الفرعي ينرفض، وأدوات تفويض Claude الأصلية تنرفض لو الفرعي Claude", async () => {
    const { s } = setup({ mode: "full" });
    const out: unknown[] = [];
    const sub = new SubAdapter(async (h) => {
      out.push(await h.requestApproval({ kind: "tool", tool: "Read", input: { file_path: "a" }, signal: signal(), origin: { subagentId: "x" } }));
      h.onTurnDone({ isError: false });
    });
    // الجلسة نفسها Codex هنا عشان نفوّض لـ Claude
    s.currentEngine = "codex";
    const claude = new SubAdapter(async (h) => {
      out.push(await h.requestApproval({ kind: "tool", tool: "Agent", input: {}, signal: signal() }));
      h.onTurnDone({ isError: false });
    });
    await s.delegate("grok", sub, { mode: "execute", task: "x" });
    await s.delegate("claude-code", claude, { mode: "execute", task: "y" });
    expect(out).toEqual([{ approved: false, reason: SUBAGENT_POLICY_DENIED }, { approved: false, reason: SUBAGENT_POLICY_DENIED }]);
    await s.close();
  });

  it("الأصلي بوضع التخطيط وفوّض بدون خطة: الفرعي planMode والكتابة تنرفض", async () => {
    const { s } = setup({ mode: "full" });
    await s.setPlanMode(true);
    let d: unknown;
    const grok = new SubAdapter(async (h) => {
      d = await h.requestApproval({ kind: "tool", tool: "Write", input: { file_path: "a", content: "" }, signal: signal() });
      h.onTurnDone({ isError: false });
    });
    await s.delegate("grok", grok, { mode: "execute", task: "اقرأ وقل لي" });
    expect(grok.options.planMode).toBe(true);
    expect(d).toMatchObject({ approved: false });
    await s.close();
  });
});

describe("التفويض: الأداة seework_delegate", () => {
  it("كل استدعاء ببطاقة delegation-request ما تنقبل تلقائياً حتى في full؛ الرفض والقبول يرجعون نصاً للوكيل", async () => {
    const subs: SubAdapter[] = [];
    const { s, adapter, of } = setup({
      mode: "full",
      next: () => {
        const a = new SubAdapter((h) => {
          h.onText("خلصت");
          h.onTurnDone({ isError: false });
        });
        subs.push(a);
        return a;
      },
    });
    await s.send("فوّض المهمة لـ Grok");
    const first = s.delegateTool({ engine: "grok", task: "اكتب الاختبارات" }, signal());
    await waitFor(() => of("delegation-request").length === 1);
    expect(of("delegation-request")[0]).toMatchObject({ from: "claude-code", engine: "grok", mode: "execute", task: "اكتب الاختبارات" });
    expect(s.status).toBe("awaiting-approval");
    s.reject(of("delegation-request")[0]!.id, "مو الحين");
    expect(await first).toEqual({ text: "The user did not approve the delegation: مو الحين", isError: true });
    expect(subs[0]!.closed).toBe(true);

    const second = s.delegateTool({ engine: "grok", task: "اكتب الاختبارات", mode: "execute" }, signal());
    await waitFor(() => of("delegation-request").length === 2);
    await s.approve(of("delegation-request")[1]!.id);
    const r = await second;
    expect(r.isError).toBe(false);
    expect(r.text).toContain('<seework_delegation engine="grok" mode="execute" status="completed">');
    expect(r.text).toContain("خلصت");
    expect(of("delegation-start")[0]).toMatchObject({ source: "tool" });
    // النتيجة رجعت كنتيجة الأداة، فما تنضاف للرسالة الجاية
    adapter.host.onTurnDone({ isError: false });
    await s.send("بعده");
    expect(adapter.prompts.at(-1)).toBe("بعده");
    await s.close();
  });

  it("أخطاء واضحة للوكيل: محرّك غير معروف، نفس المحرّك، يحتاج دخول، والإعداد مطفّي", async () => {
    const { s } = setup();
    expect((await s.delegateTool({ engine: "nope", task: "x" }, signal())).text).toContain("Unknown engine");
    expect((await s.delegateTool({ engine: "claude-code", task: "x" }, signal())).text).toContain("يكون التفويض لمحرّك غير محرّك الجلسة");
    expect((await s.delegateTool({ engine: "grok", task: "x" }, signal())).text).toContain("يحتاج إلى تسجيل دخول");
    expect((await s.delegateTool({ engine: "grok" }, signal())).text).toContain("task is required");
    await s.close();
    const off = setup({ allow: false });
    expect((await off.s.delegateTool({ engine: "grok", task: "x" }, signal())).text).toContain("turned off");
    await off.s.close();
  });

  it("الوكيل ترك الانتظار (مهلة أداته): الفرعي يكمّل ونتيجته تنضاف للرسالة الجاية", async () => {
    let finish!: () => void;
    const { s, adapter, of } = setup({
      next: () => new SubAdapter(async (h) => {
        await new Promise<void>((r) => (finish = r));
        h.onText("انتهى متأخر");
        h.onTurnDone({ isError: false });
      }),
    });
    await s.send("فوّض");
    const ac = new AbortController();
    const call = s.delegateTool({ engine: "codex", task: "مهمة طويلة" }, ac.signal);
    await waitFor(() => of("delegation-request").length === 1);
    await s.approve(of("delegation-request")[0]!.id);
    await waitFor(() => !!s.delegationRun);
    ac.abort();
    adapter.host.onTurnDone({ isError: false });
    expect(s.status).toBe("running");
    await waitFor(() => typeof finish === "function");
    finish();
    await call;
    expect(s.status).toBe("idle");
    await s.send("وش صار؟");
    expect(adapter.prompts.at(-1)).toContain("انتهى متأخر");
    await s.close();
  });
});

describe("التفويض: التتابع والقفل", () => {
  it("استدعاءان متوازيان للأداة من نفس الجلسة: الثاني ينتظر القفل ويشتغل بعد الأول", async () => {
    const order: string[] = [];
    const gates: (() => void)[] = [];
    const { s, of } = setup({
      mode: "full",
      next: () => new SubAdapter(async (h) => {
        order.push("start");
        await new Promise<void>((r) => gates.push(r));
        order.push("end");
        h.onTurnDone({ isError: false });
      }),
    });
    await s.send("فوّض مرتين");
    const a = s.delegateTool({ engine: "codex", task: "أ" }, signal());
    const b = s.delegateTool({ engine: "grok", task: "ب" }, signal());
    await waitFor(() => of("delegation-request").length === 2);
    for (const r of of("delegation-request")) await s.approve(r.id);
    await waitFor(() => gates.length === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(order).toEqual(["start"]);
    gates[0]!();
    await waitFor(() => gates.length === 2);
    gates[1]!();
    await Promise.all([a, b]);
    expect(order).toEqual(["start", "end", "start", "end"]);
    await s.close();
  });

  it("تعديل من الأصلي أثناء الفرعي ينحجز: بطاقته ما تطلع لين يخلص الفرعي", async () => {
    let release!: () => void;
    const { s, adapter, of } = setup({
      next: () => new SubAdapter(async (h) => {
        await new Promise<void>((r) => (release = r));
        h.onTurnDone({ isError: false });
      }),
    });
    await s.send("فوّض وعدّل");
    const call = s.delegateTool({ engine: "codex", task: "x" }, signal());
    await waitFor(() => of("delegation-request").length === 1);
    await s.approve(of("delegation-request")[0]!.id);
    await waitFor(() => typeof release === "function");
    const parentEdit = adapter.host.requestApproval({ kind: "tool", tool: "Write", input: { file_path: "p.txt", content: "p" }, signal: signal() });
    await new Promise((r) => setTimeout(r, 80));
    expect(of("edit-request")).toHaveLength(0);
    release();
    await call;
    await waitFor(() => of("edit-request").length === 1);
    expect((of("edit-request")[0] as { sub?: string }).sub).toBeUndefined();
    s.reject(of("edit-request")[0]!.edit.id);
    await parentEdit;
    await s.close();
  });

  it("جلستان بنفس المجلد: التفويض ينرفض باسم الجلسة الثانية الشغّالة، والإرسال من الثانية ينرفض باسم المفوِّضة", async () => {
    const lock = new DelegationLock();
    const sessions: Session[] = [];
    let release!: () => void;
    const one = setup({ lock, sessions, next: () => new SubAdapter() });
    const two = setup({ lock, sessions });
    await two.s.send("شغل الجلسة الثانية");
    await expect(one.s.delegate("grok", new SubAdapter(), { mode: "execute", task: "x" })).rejects.toThrow("«شغل الجلسة الثانية · Claude»");
    two.adapter.host.onTurnDone({ isError: false });

    await one.s.send("الجلسة الأولى");
    one.adapter.host.onTurnDone({ isError: false });
    const running = one.s.delegate("grok", new SubAdapter(async (h) => {
      await new Promise<void>((r) => (release = r));
      h.onTurnDone({ isError: false });
    }), { mode: "execute", task: "x" });
    await waitFor(() => typeof release === "function");
    await expect(two.s.send("ممكن؟")).rejects.toThrow("«الجلسة الأولى · Claude»");
    await expect(two.s.delegate("codex", new SubAdapter(), { mode: "execute", task: "y" })).rejects.toThrow("«الجلسة الأولى · Claude»");
    release();
    await running;
    await one.s.close();
    await two.s.close();
  });

  it("من الواجهة: التفويض ينرفض والأصلي شغّال، والرسالة أثناء التفويض تنتظر وتنرسل بعده ومعها النتيجة", async () => {
    let release!: () => void;
    const { s, adapter } = setup();
    await s.send("دور شغّال");
    await expect(s.delegate("grok", new SubAdapter(), { mode: "execute", task: "x" })).rejects.toThrow("الجلسة تعمل الآن");
    adapter.host.onTurnDone({ isError: false });
    const running = s.delegate("grok", new SubAdapter(async (h) => {
      await new Promise<void>((r) => (release = r));
      h.onText("انتهى");
      h.onTurnDone({ isError: false });
    }), { mode: "execute", task: "x" });
    await waitFor(() => typeof release === "function");
    expect(s.status).toBe("running");
    await s.send("بعد التفويض");
    expect(s.info().queue?.map((q) => q.text)).toEqual(["بعد التفويض"]);
    expect(adapter.sent).toEqual(["دور شغّال"]);
    release();
    await running;
    await waitFor(() => adapter.sent.length === 2);
    expect(adapter.prompts.at(-1)).toContain("انتهى");
    expect(adapter.prompts.at(-1)!.endsWith("بعد التفويض")).toBe(true);
    await s.close();
  });
});

describe("التفويض: الإيقاف والمهلة والحفظ", () => {
  it("الإيقاف يلغي الفرعي أولاً، وcancel-delegation يلغيه بس، والنتيجة «أُلغي» والمحوّل ينقفل", async () => {
    const { s, of } = setup();
    const a = new SubAdapter(async (h) => {
      void write(s, h, "pending.txt", "x", "none");
    });
    const p = s.delegate("grok", a, { mode: "execute", task: "x" });
    await waitFor(() => of("edit-request").length === 1);
    s.cancelDelegation();
    await p;
    expect(a.closed).toBe(true);
    expect(a.interrupted).toBe(1);
    expect(of("delegation-result")[0]).toMatchObject({ ok: false, cancelled: true });
    expect(of("approval-resolved")[0]).toMatchObject({ cancelled: true, sub: of("delegation-start")[0]!.id });
    expect(s.status).toBe("idle");

    const b = new SubAdapter(() => {});
    const q = s.delegate("codex", b, { mode: "execute", task: "y" });
    await waitFor(() => !!s.delegationRun);
    await s.interrupt();
    await q;
    expect(b.closed).toBe(true);
    expect(of("delegation-result")[1]).toMatchObject({ cancelled: true });
    await s.close();
  });

  it("المهلة توقف الفرعي ونتيجتها timedOut", async () => {
    const { s, of } = setup({ timeoutMin: 0.002 });
    const a = new SubAdapter(() => {});
    await s.delegate("grok", a, { mode: "execute", task: "x" });
    expect(a.closed).toBe(true);
    expect(of("delegation-result")[0]).toMatchObject({ ok: false, timedOut: true });
    expect(of("delegation-result")[0]!.error).toContain("المهلة");
    await s.close();
  });

  it("إعادة التحميل: الأحداث الموسومة ترجع بترتيبها، والتفويض بدون نتيجة يبان «انقطع»", async () => {
    const { s, of } = setup({ mode: "full" });
    const a = new SubAdapter(async (h) => {
      h.onText("أول");
      await write(s, h, "x.txt", "x", "none");
      h.onText("ثاني");
    });
    void s.delegate("grok", a, { mode: "execute", task: "x" });
    await waitFor(() => of("assistant-text").length === 2);
    const id = of("delegation-start")[0]!.id;
    // الخادم يتوقف والتفويض شغّال: نقرأ السجل من القرص بجلسة جديدة
    const store = new SessionStore(path.join(dataDir, "sessions"));
    const meta = store.listMeta().find((m) => m.id === s.id)!;
    s.writer = null;
    const restored = new Session(projectDir, () => {}, "claude-code", new FakeAdapter(), { store, restore: meta });
    const h = restored.history();
    const tagged = h.filter((e) => (e as { sub?: string }).sub === id).map((e) => e.type);
    expect(tagged).toEqual(["assistant-text", "edit-request", "approval-resolved", "assistant-text"]);
    expect(h.at(-1)).toMatchObject({ type: "delegation-result", id, interrupted: true, ok: false });
    await restored.close();
    await s.close();
  });
});
