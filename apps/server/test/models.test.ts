import { describe, expect, it, vi } from "vitest";
import type { ModelChoice, ReasoningEffort, ServerEvent } from "@seework/shared";
import path from "node:path";
import type { EngineHost, TurnResult } from "../src/engines/types.js";
import { scope } from "../src/log.js";
import { normalizeModel, Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

// SDK وهمي: كل رسالة توصل ترد بنتيجة من sdk.results (modelUsage تراكمي مثل SDK الحقيقي).
// trace يسجّل ترتيب setModel والرسائل، حتى نتأكد إن النموذج يتغيّر قبل الرسالة الجاية
const sdk = vi.hoisted(() => ({
  calls: [] as { options: Record<string, unknown> }[],
  trace: [] as string[],
  results: [] as Record<string, unknown>[],
  supported: 0,
  applyEffort: null as (() => Promise<void>) | null,
  refuse: null as string | null,
}));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ prompt, options }: { prompt: AsyncIterable<{ message: { content: string } }>; options: Record<string, unknown> }) => {
    sdk.calls.push({ options });
    const gen = (async function* () {
      yield { type: "system", subtype: "init", session_id: "s1", tools: [] };
      for await (const m of prompt) {
        sdk.trace.push(`prompt:${m.message.content}`);
        yield { type: "result", subtype: "success", is_error: false, session_id: "s1", total_cost_usd: 999, ...sdk.results.shift() };
      }
    })();
    return Object.assign(gen, {
      close() {},
      interrupt: async () => {},
      setModel: async (m?: string) => {
        await new Promise((r) => setTimeout(r, 5));
        if (sdk.refuse) throw new Error(sdk.refuse);
        sdk.trace.push(`setModel:${m ?? "default"}`);
      },
      applyFlagSettings: async () => sdk.applyEffort?.(),
      supportedModels: async () => {
        sdk.supported++;
        return [
          { value: "default", displayName: "Default (recommended)", description: "Sonnet 5" },
          { value: "opus", displayName: "Opus", description: "الأقوى", resolvedModel: "claude-opus-5-5" },
          { value: "fable", displayName: "Fable", description: "الأصعب · Requires usage credits", resolvedModel: "claude-fable-5-2" },
        ];
      },
    });
  },
}));

const { ClaudeAdapter } = await import("../src/engines/claude.js");

function host() {
  const turns: TurnResult[] = [];
  const models: ModelChoice[][] = [];
  const h: EngineHost = {
    onText: () => {},
    onToolUse: () => {},
    requestApproval: async () => ({ approved: false, reason: "x" }),
    onToolDone: () => {},
    onTurnDone: (r) => turns.push(r),
    onError: () => {},
    onEnded: () => {},
    onEngineSessionId: () => {},
    onResumeFailed: () => {},
    onModels: (m) => models.push(m),
  };
  return { h, turns, models };
}

const usage = (inputTokens: number, outputTokens: number, costUSD: number, canonicalModel: string) => ({ inputTokens, outputTokens, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD, contextWindow: 0, maxOutputTokens: 0, canonicalModel });

describe("ClaudeAdapter: النموذج", () => {
  it("النموذج المرفوض: المحادثة ترجع للي يشتغل ويوصل السبب، مو بصمت", async () => {
    const { h, turns } = host();
    const replaced: string[][] = [];
    h.onModelReplaced = (m, t) => replaced.push([m, t]);
    const a = new ClaudeAdapter();
    a.start({ cwd: process.cwd(), uploadsDir: process.cwd(), log: scope("engine:claude"), model: "opus" }, h);
    a.send("أول", []);
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    try {
      sdk.refuse = "API error: 429 Usage credits are required for this model · model not changed";
      a.setModel("claude-fable-5-2");
      a.send("ثاني", []);
      await vi.waitFor(() => expect(turns).toHaveLength(2));
      expect(replaced).toHaveLength(1);
      expect(replaced[0]![0]).toBe("opus");
      expect(replaced[0]![1]).toMatch(/Fable 5\.2 مدفوع وخارج اشتراكك.*Opus/);
      sdk.refuse = "network down";
      a.setModel("haiku");
      a.send("ثالث", []);
      await vi.waitFor(() => expect(turns).toHaveLength(3));
      expect(replaced[1]![1]).not.toContain("مدفوع");
    } finally {
      sdk.refuse = null;
      a.close();
    }
  });

  it("النموذج المختار يروح في خيارات query، والتغيير يطبّق بـ setModel قبل الرسالة الجاية بدون إعادة تشغيل", async () => {
    sdk.calls.length = 0;
    sdk.trace.length = 0;
    const { h, turns, models } = host();
    const a = new ClaudeAdapter();
    a.start({ cwd: process.cwd(), uploadsDir: process.cwd(), log: scope("engine:claude"), model: "sonnet" }, h);

    sdk.results.push({ modelUsage: { sonnet: usage(100, 10, 0.02, "claude-sonnet-5") } });
    a.send("أول", []);
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(sdk.calls).toHaveLength(1);
    expect(sdk.calls[0].options.model).toBe("sonnet");
    expect(turns[0]).toMatchObject({ models: ["claude-sonnet-5"], usage: { costUsd: 0.02 } });

    // قائمة النماذج تنجاب مرة وحدة بعد أول تشغيل
    await vi.waitFor(() => expect(models).toHaveLength(1));
    expect(models[0]).toEqual([
      { value: "default", label: "Default (recommended)", description: "Sonnet 5" },
      { value: "opus", label: "Opus 5.5", description: "الأقوى", resolved: "claude-opus-5-5" },
      { value: "fable", label: "Fable 5.2", description: "الأصعب · Requires usage credits", paid: true, resolved: "claude-fable-5-2" },
    ]);

    // التغيير: setModel قبل الرسالة، ونفس العملية (ما في query ثاني)
    a.setModel("opus");
    sdk.results.push({ modelUsage: { sonnet: usage(100, 10, 0.02, "claude-sonnet-5"), opus: usage(50, 5, 0.1, "claude-opus-5-5") } });
    a.send("ثاني", []);
    a.send("ثالث", []);
    sdk.results.push({ modelUsage: { sonnet: usage(100, 10, 0.02, "claude-sonnet-5"), opus: usage(90, 9, 0.15, "claude-opus-5-5") } });
    await vi.waitFor(() => expect(turns).toHaveLength(3));
    expect(sdk.trace).toEqual(["prompt:أول", "setModel:opus", "prompt:ثاني", "prompt:ثالث"]);
    expect(sdk.calls).toHaveLength(1);
    // التكلفة من modelUsage (مجموع تكلفة كل نموذج بسعره)، مو total_cost_usd، والنموذج اللي اشتغل فعلاً في كل رد
    expect(turns[1].models).toEqual(["claude-opus-5-5"]);
    expect(turns[1].usage?.costUsd).toBeCloseTo(0.12);
    expect(turns[2].models).toEqual(["claude-opus-5-5"]);
    expect(turns[2].usage?.costUsd).toBeCloseTo(0.17);

    // الرجوع للافتراضي
    a.setModel(undefined);
    sdk.results.push({ modelUsage: {} });
    a.send("رابع", []);
    await vi.waitFor(() => expect(turns).toHaveLength(4));
    expect(sdk.trace.slice(-2)).toEqual(["setModel:default", "prompt:رابع"]);
    // نتيجة بدون تفصيل: نرجع للمجموع العام
    expect(turns[3].usage?.costUsd).toBe(999);
    a.close();
    // مرة لهذا الاختبار ومرة للي قبله
    expect(sdk.supported).toBe(2);
  });

  it("تغيير النموذج والعملية مو شغّالة: ما في setModel، والتشغيل الجاي يبدأ بالنموذج الجديد", async () => {
    sdk.calls.length = 0;
    sdk.trace.length = 0;
    const { h, turns } = host();
    const a = new ClaudeAdapter();
    a.start({ cwd: process.cwd(), uploadsDir: process.cwd(), log: scope("engine:claude") }, h);
    a.setModel("haiku");
    sdk.results.push({ modelUsage: {} });
    a.send("مرحبا", []);
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(sdk.calls[0].options.model).toBe("haiku");
    expect(sdk.trace).toEqual(["prompt:مرحبا"]);
    a.close();
  });

  it("can stop a prompt queued behind a runtime effort update", async () => {
    sdk.trace.length = 0;
    const { h, turns } = host();
    const a = new ClaudeAdapter();
    a.start({ cwd: process.cwd(), uploadsDir: process.cwd(), log: scope("engine:claude") }, h);
    let release!: () => void;
    sdk.applyEffort = () => new Promise<void>((resolve) => { release = resolve; });
    try {
      a.setEffort(null);
      a.send("cancelled", []);
      await vi.waitFor(() => expect(release).toBeTypeOf("function"));
      await a.interrupt();
      release();
      expect(turns).toHaveLength(1);
      a.send("next", []);
      await vi.waitFor(() => expect(sdk.trace).toEqual(["prompt:next"]));
    } finally {
      sdk.applyEffort = null;
      a.close();
    }
  });
});

describe("Session: النموذج", () => {
  function setup(adapter = new FakeAdapter(), model?: string) {
    const events: ServerEvent[] = [];
    const s = new Session(process.cwd(), (e) => events.push(e), "claude-code", adapter, { model });
    return { s, adapter, events };
  }

  it("النموذج يوصل للمحوّل عند البدء، ويتغيّر بـ setModel، وdefault = بدون نموذج", () => {
    const { s, adapter, events } = setup(new FakeAdapter(), "sonnet");
    expect(adapter.options.model).toBe("sonnet");
    expect(s.info().model).toBe("sonnet");
    s.setModel("opus");
    expect(adapter.models).toEqual(["opus"]);
    expect(s.info().model).toBe("opus");
    expect(events.filter((e) => e.type === "session").at(-1)).toMatchObject({ session: { model: "opus" } });
    s.setModel("opus");
    expect(adapter.models).toEqual(["opus"]);
    s.setModel("default");
    expect(adapter.models).toEqual(["opus", undefined]);
    expect(s.info().model).toBeUndefined();
  });

  it("اسم غلط يُرفض، ومحرّك بدون setModel يرد برسالة واضحة", () => {
    const { s } = setup();
    expect(() => s.setModel("opus; rm -rf /")).toThrow("اسم النموذج غير صالح");
    expect(() => s.setModel(42)).toThrow();
    const noModels = Object.assign(new FakeAdapter(), { setModel: undefined });
    const { s: s2 } = setup(noModels);
    expect(() => s2.setModel("opus")).toThrow("غير مدعوم");
  });

  it("الدور ينشر النماذج اللي اشتغلت مع turn-done، وقائمة النماذج تنبث", () => {
    const { adapter, events } = setup();
    adapter.host.onTurnDone({ usage: { costUsd: 0.05 }, isError: false, models: ["claude-opus-5-5"] });
    expect(events.find((e) => e.type === "turn-done")).toMatchObject({ models: ["claude-opus-5-5"], turnCostUsd: 0.05 });
    adapter.host.onModels?.([{ value: "opus", label: "Opus" }]);
    expect(events.find((e) => e.type === "models")).toEqual({ type: "models", engine: "claude-code", models: [{ value: "opus", label: "Opus" }] });
  });

  it("normalizeModel", () => {
    expect(normalizeModel(undefined)).toBeUndefined();
    expect(normalizeModel("default")).toBeUndefined();
    expect(normalizeModel("claude-opus-4-7")).toBe("claude-opus-4-7");
    expect(normalizeModel("sonnet[1m]")).toBe("sonnet[1m]");
    expect(() => normalizeModel("../x")).toThrow();
  });

  it("switches adapters in place, ignores late events, and resumes the original engine", async () => {
    const { s, adapter, events } = setup(new FakeAdapter(), "sonnet");
    const { id, cwd } = s.info();
    const codex = new FakeAdapter(false);
    await s.send("first");
    adapter.host.onEngineSessionId("claude-thread");
    adapter.host.onTurnDone({ isError: false, usage: { inputTokens: 4 } });
    await s.switchEngine("codex", codex, "other-model", {});
    expect(adapter.closed).toBe(true);
    expect(s.info()).toMatchObject({ id, cwd, engine: "codex", model: "other-model", usage: { inputTokens: 4 } });
    expect(codex.options.resumeId).toBeUndefined();
    adapter.host.onText("late");
    expect(events.some((event) => event.type === "assistant-text")).toBe(false);
    await s.send("second");
    codex.host.onTurnDone({ isError: false, usage: { inputTokens: 3 } });
    const resumed = new FakeAdapter();
    await s.switchEngine("claude-code", resumed, undefined, {});
    expect(resumed.options).toMatchObject({ resumeId: "claude-thread", model: "sonnet" });
    expect(s.info()).toMatchObject({ id, cwd, usage: { inputTokens: 7 } });
    await s.close();
  });
});

describe("Session Reasoning Effort", () => {
  function adapter(levels: ReasoningEffort[] | undefined) {
    return Object.assign(new FakeAdapter(), {
      setEffort: vi.fn(),
      effortOptions: () => levels,
    });
  }

  it("مستوى إعدادات الوكيل: يبدأ به ويروح مع تبديل المحرّك، وقيمة غلط تُتجاهل", async () => {
    const a = adapter(["low", "high"]);
    const session = new Session(process.cwd(), () => {}, "claude-code", a, { effort: "high" });
    expect(a.options.effort).toBe("high");
    const b = adapter(["low", "high"]);
    await session.switchEngine("codex", b, undefined, {}, "low");
    expect(b.options.effort).toBe("low");
    await session.close();
    const c = adapter(undefined);
    const wrong = new Session(process.cwd(), () => {}, "claude-code", c, { effort: "huge" as ReasoningEffort });
    expect(c.options.effort).toBeUndefined();
    await wrong.close();
  });

  it("validates all changes against the current model and persists the chosen effort", async () => {
    const store = new SessionStore(path.join(process.env.SEEWORK_DATA_DIR!, "effort-test"));
    const a = adapter(["low", "high"]);
    const session = new Session(process.cwd(), () => {}, "claude-code", a, { store, planMode: true, approvalMode: "partial" });
    for (const value of [undefined, "HIGH", "medium", [], 1, {}, "constructor"]) expect(() => session.setEffort(value)).toThrow();
    expect(a.setEffort).not.toHaveBeenCalled();
    session.setEffort("high");
    await session.send("Plan");
    expect(() => session.setEffort("low")).toThrow();
    await session.close();

    const restoredAdapter = adapter(["low", "high"]);
    const restored = new Session(process.cwd(), () => {}, "claude-code", restoredAdapter, { store, restore: store.listMeta()[0] });
    expect(restoredAdapter.options.effort).toBe("high");
    expect(restored.info()).toMatchObject({ effort: "high", planMode: true });
    expect(restored.info().approvalMode).toBe("partial");
    restored.setEffort(null);
    expect(store.listMeta()[0].effort).toBeNull();
    await restored.close();
  });

  it("clears an effort after changing to a model that lacks it", () => {
    const a = adapter(undefined);
    a.effortOptions = () => a.models.at(-1) === "other" ? ["low"] : ["low", "high"];
    const session = new Session(process.cwd(), () => {}, "claude-code", a, { model: "opus" });
    session.setEffort("high");
    session.setModel("other");
    expect(session.info()).toMatchObject({ model: "other", effort: null, effortOptions: ["low"] });
    expect(a.setEffort.mock.calls).toEqual([["high"], [null]]);
  });
});
