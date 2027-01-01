import { afterEach, describe, expect, it, vi } from "vitest";
import { botMood, botRows, mayPrank, nextPrank, stepText } from "../src/assistant/model";
import type { FeedItem } from "../src/feedState";

const tool = (key: string, name: string, summary = ""): FeedItem => ({ kind: "tool", key, tool: name, summary });
const request = (key: string, state: "pending" | "approved" | "rejected", extra: object = {}): FeedItem => ({ kind: "request", key, state, request: { id: key, tool: "seework_app", input: { action: "delete_task", name: "x" } }, ...extra }) as unknown as FeedItem;

describe("محادثة المساعد", () => {
  it("كلام وخطوات وقرارات، والمكرر سطر، ووكيل فرعي وتفكير ما ينعرضون", () => {
    const feed: FeedItem[] = [
      { kind: "user", key: "1", text: "احذفها" },
      { kind: "thinking", key: "2", text: "…" },
      tool("3", "mcp__seework__seework_app"), tool("4", "seework_seework_app"), tool("5", "Read", "a.txt"),
      { ...tool("6", "Bash"), sub: "d1" },
      request("7", "pending"),
      { kind: "assistant", key: "8", text: " " },
      { kind: "assistant", key: "9", text: "تم" },
    ];
    expect(botRows(feed, false).map((r) => (r.who === "steps" ? [r.who, r.items.length, r.done] : [r.who]))).toEqual([["me"], ["steps", 2, true], ["ask"], ["bot"]]);
    expect(botRows(feed.slice(0, 5), true).at(-1)).toMatchObject({ who: "steps", done: false });
  });

  it("الموافَق عليه تلقائياً خطوة، والتعديل والسؤال يفتحون المحادثة الكاملة", () => {
    expect(botRows([request("1", "approved", { auto: true })], false)[0]!.who).toBe("steps");
    const edit = { kind: "edit", key: "2", state: "pending", edit: { filePath: "a.ts" } } as unknown as FeedItem;
    const question = { kind: "question", key: "3", state: "pending", questions: [] } as FeedItem;
    const delegation = { kind: "delegation-request", key: "4", state: "pending", from: "codex", engine: "opencode", mode: "read", task: "x" } as unknown as FeedItem;
    expect(botRows([edit, question, delegation], true).map((r) => (r.who === "full" ? r.what : r.who))).toEqual(["edit", "question", "delegation"]);
  });

  it("اسم أداة التطبيق بأي شكل يوصل", () => {
    for (const name of ["add_tasks", "mcp__seework__add_tasks", "seework_add_tasks", "seework.add_tasks"]) expect(stepText(name, "x"), name).not.toContain("add_tasks");
    expect(stepText("MCP", "seework/add_tasks")).not.toContain("add_tasks");
    expect(stepText("Bash", "ls")).toBe("Bash: ls");
  });

  it("ملامحه: القرار أول، ثم الشغل والتفكير، والخطأ يبان بعد ما يوقف", () => {
    const s = (status: "running" | "idle", turnFailed?: true) => ({ status, ...(turnFailed ? { turnFailed } : {}) }) as never;
    expect(botMood(undefined, [])).toBeNull();
    expect(botMood(s("running"), [{ kind: "user", key: "1", text: "x" }])).toBe("think");
    expect(botMood(s("running"), [tool("1", "add_tasks")])).toBe("work");
    expect(botMood(s("running"), [request("1", "pending"), tool("2", "add_tasks")])).toBe("alert");
    expect(botMood(s("running"), [request("1", "pending", { submitted: true })])).toBe("work");
    expect(botMood(s("idle"), [{ kind: "assistant", key: "1", text: "x" }])).toBeNull();
    expect(botMood(s("idle"), [{ kind: "error", key: "1", text: "x" }])).toBe("error");
    expect(botMood(s("idle", true), [])).toBe("error");
  });

  it("ما يمزح والمستخدم يكتب أو فيه نافذة أو الصفحة مخفية", () => {
    const doc = (over: object = {}) => ({ visibilityState: "visible", activeElement: null, querySelector: () => null, ...over }) as never;
    expect(mayPrank(doc())).toBe(true);
    expect(mayPrank(doc({ visibilityState: "hidden" }))).toBe(false);
    expect(mayPrank(doc({ querySelector: () => ({}) }))).toBe(false);
    expect(mayPrank(doc({ activeElement: { matches: () => true } }))).toBe(false);
    expect(mayPrank(doc({ activeElement: { matches: () => false, isContentEditable: true } }))).toBe(false);
    expect([nextPrank(0), nextPrank(1)]).toEqual([120_000, 300_000]);
  });
});

describe("اختيارات المساعد", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("ظاهر ويمزح من البداية، والتغيير ينحفظ", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    vi.resetModules();
    const { botPrefs, setBotPref } = await import("../src/assistant/prefs");
    expect(botPrefs()).toEqual({ visible: true, jokes: true });
    setBotPref("jokes", false);
    expect(botPrefs()).toEqual({ visible: true, jokes: false });
    expect([...store.values()]).toEqual(["0"]);
  });
});
