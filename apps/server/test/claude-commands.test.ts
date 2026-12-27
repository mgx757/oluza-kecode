import { describe, expect, it, vi } from "vitest";
import { terminalOnlyMessage } from "@seework/shared";
import { scope } from "../src/log.js";
import type { EngineHost } from "../src/engines/types.js";
import { claudeSkillSources, planLimits, toEngineCommands, type RawCommand } from "../src/engines/claude-commands.js";
import { aggregateTurns } from "../src/usage.js";
import type { TurnRecord } from "../src/store.js";

// SDK وهمي: supportedCommands تردّ قبل أي رسالة (مثل الحقيقي: جرّبناه، 72 أمر خلال ثانية)، والرسائل نحرّكها يدوياً
const sdk = vi.hoisted(() => ({
  queries: 0,
  list: [] as unknown[],
  push: null as null | ((m: unknown) => void),
  usage: null as null | (() => Promise<unknown>),
}));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    sdk.queries++;
    const queue: unknown[] = [];
    let wake: (() => void) | null = null;
    sdk.push = (m) => {
      queue.push(m);
      wake?.();
    };
    const gen = (async function* () {
      while (true) {
        if (queue.length) yield queue.shift();
        else await new Promise<void>((r) => (wake = r));
      }
    })();
    return Object.assign(gen, {
      close() {},
      interrupt: async () => {},
      supportedCommands: async () => sdk.list,
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => (sdk.usage ? sdk.usage() : { subscription_type: null, rate_limits_available: false, rate_limits: null }),
    });
  },
}));

const { ClaudeAdapter } = await import("../src/engines/claude.js");
const { Session } = await import("../src/session.js");

const raw = (name: string, extra: Partial<RawCommand> = {}): RawCommand => ({ name, description: `وصف ${name}`, argumentHint: "", ...extra });

describe("toEngineCommands", () => {
  it("يخفي الداخلية (__…) وأوامر الطرفية (config وdoctor…) وأوامر SeeWork (clear وmodel وusage وsettings وhelp)", () => {
    const list = toEngineCommands([
      raw("compact", { argumentHint: "<optional custom summarization instructions>" }),
      raw("project-map"),
      raw("__remote-workflow"),
      raw("config", { aliases: ["settings"] }),
      raw("doctor", { aliases: ["checkup"] }),
      raw("clear", { aliases: ["reset", "new"] }),
      raw("model", { argumentHint: "<model>" }),
      raw("usage", { aliases: ["cost", "stats"] }),
      raw("help"),
    ]);
    expect(list.map((c) => c.name)).toEqual(["compact", "project-map"]);
  });

  it("الاسم والوصف وargument-hint، وبدون hint فاضي", () => {
    const [compact, remap] = toEngineCommands([raw("compact", { argumentHint: " <x> " }), raw("project-map", { description: "خريطة" })]);
    expect(compact).toEqual({ name: "compact", description: "وصف compact", argumentHint: "<x>" });
    expect(remap).toEqual({ name: "project-map", description: "خريطة" });
    expect(remap).not.toHaveProperty("argumentHint");
  });

  it("المرادفات اللي تتعارض مع أوامر SeeWork تنشال، وغيرها تبقى", () => {
    const [review] = toEngineCommands([raw("code-review", { aliases: ["review", "new"] })]);
    expect(review.aliases).toEqual(["review"]);
  });

  it("أوامر الطرفية اللي بلّغ عنها init تنخفي كمان، والمكرر ينشال", () => {
    const list = toEngineCommands([raw("statusline"), raw("rename"), raw("rename"), raw("fast")], ["rename"]);
    expect(list.map((c) => c.name)).toEqual(["fast"]);
  });

  it("keeps the native collision winner and treats skill metadata as display data", () => {
    const sources = claudeSkillSources([
      { name: "compact", source: "userSettings" },
      { name: "scoped", source: "projectSettings" },
      { name: "unknown", source: "constructor" },
      { name: "conflict", source: "projectSettings" },
      { name: "conflict", source: "plugin" },
      { name: "../../file", source: "userSettings" },
    ]);
    const list = toEngineCommands([
      raw("compact", { description: "Shadow" }),
      raw("compact", { description: "Native", builtin: true }),
      raw("scoped", { description: "Review\u202e\n changes", aliases: ["./x/y", "RENAME", "model", "approved-alias"] }),
      raw("unknown", { description: "x".repeat(600) }),
      raw("conflict"),
      raw("../../file"),
      raw("rename"),
    ], ["/Rename"], sources);
    expect(list.map((c) => c.name)).toEqual(["compact", "scoped", "unknown", "conflict"]);
    expect(list[0]).toEqual({ name: "compact", description: "Native" });
    expect(list[1]).toEqual({
      name: "scoped", description: "Review changes", aliases: ["approved-alias"],
      skill: { provider: "claude-code", source: "project" },
    });
    expect(list[2].description).toHaveLength(300);
    expect(list.slice(2).map((c) => c.skill?.source)).toEqual(["unknown", "unknown"]);
  });
});

describe("planLimits", () => {
  it("النوافذ الموجودة فقط، مع الأسماء بالعربي", () => {
    const limits = planLimits({
      five_hour: { utilization: 12.5, resets_at: "2026-10-17T15:00:00Z" },
      seven_day: { utilization: null, resets_at: null },
      seven_day_opus: null,
      model_scoped: [{ display_name: "Fable", utilization: 40, resets_at: "2026-10-20T00:00:00Z" }],
    });
    expect(limits).toEqual([
      { label: "كل 5 ساعات", utilization: 12.5, resetsAt: "2026-10-17T15:00:00Z", windowMins: 300 },
      { label: "كل 7 أيام", utilization: null, resetsAt: null, windowMins: 10080 },
      { label: "كل 7 أيام (Fable)", utilization: 40, resetsAt: "2026-10-20T00:00:00Z", windowMins: 10080 },
    ]);
    expect(planLimits(null)).toEqual([]);
  });
});

describe("aggregateTurns", () => {
  const usage = (n: number) => ({ inputTokens: n, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 });
  const now = new Date(2026, 9, 17, 15, 0, 0);
  const at = (daysAgo: number, hour = 12) => new Date(2026, 9, 17 - daysAgo, hour).getTime();

  it("اليوم من منتصف الليل، والأسبوع آخر 7 أيام، والاستهلاك فرق المجاميع التراكمية", () => {
    const a: TurnRecord[] = [
      { ts: at(10), costUsd: 9, usage: usage(1000) },
      { ts: at(3), costUsd: 1, usage: usage(1500) },
      { ts: at(0, 9), costUsd: 2, usage: usage(2500) },
    ];
    const b: TurnRecord[] = [{ ts: at(0, 10), costUsd: 0.5, usage: usage(100) }];
    const { today, week } = aggregateTurns([a, b], now);
    expect(today).toEqual({ turns: 2, tokens: 1000 + 100, cacheReadTokens: 0, costUsd: 2.5 });
    expect(week).toEqual({ turns: 3, tokens: 500 + 1000 + 100, cacheReadTokens: 0, costUsd: 3.5 });
  });

  it("قراءات الكاش منفصلة عن التوكنات، وكتابة الكاش داخلها", () => {
    const u = (input: number, output: number, read: number, write: number) => ({ inputTokens: input, outputTokens: output, cacheReadTokens: read, cacheCreationTokens: write });
    const turns: TurnRecord[] = [
      { ts: at(0, 9), usage: u(10, 50, 0, 25_000) },
      { ts: at(0, 10), usage: u(15, 120, 25_000, 25_400) },
      { ts: at(0, 11), usage: u(20, 200, 50_400, 25_900) },
    ];
    const { today } = aggregateTurns([turns], now);
    expect(today).toEqual({ turns: 3, tokens: 20 + 200 + 25_900, cacheReadTokens: 50_400 });
  });

  it("محرّك بدون تكلفة (Codex): التكلفة غير معرّفة مو صفر", () => {
    const { today } = aggregateTurns([[{ ts: at(0, 8), usage: usage(300) }]], now);
    expect(today).toEqual({ turns: 1, tokens: 300, cacheReadTokens: 0 });
    expect(today).not.toHaveProperty("costUsd");
  });

  it("بدون جلسات: أصفار", () => {
    expect(aggregateTurns([], now)).toEqual({ today: { turns: 0, tokens: 0, cacheReadTokens: 0 }, week: { turns: 0, tokens: 0, cacheReadTokens: 0 } });
  });
});

const host = (extra: Partial<EngineHost> = {}): EngineHost => ({
  onText: () => {},
  onToolUse: () => {},
  requestApproval: async () => ({ approved: false, reason: "x" }),
  onToolDone: () => {},
  onTurnDone: () => {},
  onError: () => {},
  onEnded: () => {},
  onEngineSessionId: () => {},
  onResumeFailed: () => {},
  ...extra,
});

function adapter(h: EngineHost) {
  const a = new ClaudeAdapter();
  a.start({ cwd: process.cwd(), uploadsDir: `${process.env.SEEWORK_DATA_DIR}/uploads`, log: scope("engine:claude") }, h);
  return a;
}

describe("ClaudeAdapter: الأوامر", () => {
  it("commands() تشغّل العملية الخاملة وترجع القائمة المفلترة بدون ما ترسل رسالة", async () => {
    sdk.list = [raw("compact"), raw("config"), raw("clear"), raw("project-map")];
    sdk.queries = 0;
    const a = adapter(host());
    const list = await a.commands();
    expect(list.map((c) => c.name)).toEqual(["compact", "project-map"]);
    expect(sdk.queries).toBe(1);
    // استدعاء ثاني ما يشغّل عملية ثانية
    await a.commands();
    expect(sdk.queries).toBe(1);
    await a.close();
  });

  it("init يبلّغ بأوامر الطرفية فتنخفي، وcommands_changed يبدّل القائمة كلها", async () => {
    sdk.list = [raw("compact"), raw("rename"), raw("project-map")];
    const pushed: string[][] = [];
    const a = adapter(host({ onCommands: (c) => pushed.push(c.map((x) => x.name)) }));
    await a.commands();

    sdk.push!({ type: "system", subtype: "init", session_id: "s1", terminal_slash_commands: ["rename"], tools: [] });
    await vi.waitFor(() => expect(pushed).toEqual([["compact", "project-map"]]));

    sdk.push!({ type: "system", subtype: "commands_changed", session_id: "s1", commands: [raw("compact"), raw("new-skill"), raw("rename")] });
    await vi.waitFor(() => expect(pushed.at(-1)).toEqual(["compact", "new-skill"]));
    await a.close();
  });

  it("الخادم يمنع أوامر الطرفية (/login و/logout و/config…) حتى لو وصلت من غير الواجهة، ونفس رسالة الواجهة", async () => {
    sdk.queries = 0;
    const events: { type: string }[] = [];
    const a = adapter(host());
    const s = new Session(process.cwd(), (e) => events.push(e), "claude-code", a);
    for (const cmd of ["/logout", "/LOGIN", "  /config theme", "/doctor"]) {
      await expect(s.send(cmd)).rejects.toThrow(terminalOnlyMessage("Claude Code"));
    }
    // ما انكتبت الرسالة ولا اشتغلت عملية Claude
    expect(events.some((e) => e.type === "user-text")).toBe(false);
    expect(sdk.queries).toBe(0);
    // غير أوامر الطرفية تمر: أوامر عادية، ومسارات مثل /usr/bin، ونص فيه / بالنص
    for (const ok of ["/compact", "/usr/bin/ls", "شوف /logout في الكود"]) expect(a.rejectInput(ok)).toBeNull();
    s.close();
  });

  it("أوامر الطرفية اللي بلّغ عنها init تنمنع بعد في الخادم", async () => {
    sdk.list = [raw("compact"), raw("rename")];
    const a = adapter(host());
    await a.commands();
    expect(a.rejectInput("/rename x")).toBeNull();
    sdk.push!({ type: "system", subtype: "init", session_id: "s1", terminal_slash_commands: ["rename"], tools: [] });
    await vi.waitFor(() => expect(a.rejectInput("/rename x")).toBe(terminalOnlyMessage("Claude Code")));
    await a.close();
  });

  it("planUsage: خطة اشتراك ترجع الحدود، ومفتاح API يرجع null", async () => {
    const a = adapter(host());
    expect(await a.planUsage()).toBeNull();
    sdk.usage = async () => ({ subscription_type: "max", rate_limits_available: true, rate_limits: { five_hour: { utilization: 30, resets_at: "2026-10-17T20:00:00Z" } } });
    expect(await a.planUsage()).toEqual({ subscription: "max", limits: [{ label: "كل 5 ساعات", utilization: 30, resetsAt: "2026-10-17T20:00:00Z", windowMins: 300 }] });
    sdk.usage = null;
    await a.close();
  });
});
