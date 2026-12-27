import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { Feed } from "../src/Chat";
import { buildBlocks, currentActivity, foldActivity, isFailedCommand, isFoldable, summarizeActivity, type Block } from "../src/chatModel";
import { SeeworkUi } from "../src/seework/ui";
import { emptyState, reducer, type Decision, type FeedItem } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const user = (key: string, steered?: true): FeedItem => ({ kind: "user", key, text: key, ...(steered ? { steered } : {}) });
const say = (key: string): FeedItem => ({ kind: "assistant", key, text: `رد ${key}` });
const tool = (key: string, name = "Read", summary = `${key}.ts`): FeedItem => ({ kind: "tool", key, tool: name, summary });
const think = (key: string): FeedItem => ({ kind: "thinking", key, text: "تفكير" });
const edit = (key: string, state: Decision = "approved", filePath = `/p/${key}.ts`): FeedItem => ({ kind: "edit", key, state, edit: { id: key, tool: "Edit", filePath, before: "a\n", after: `${key}-after\n` } });
const cmd = (key: string, state: Decision = "approved", extra: Partial<Extract<FeedItem, { kind: "request" }>> = {}, command = `npm run ${key}`): FeedItem => ({ kind: "request", key, state, request: { id: key, tool: "Bash", input: { command } }, ...extra });
const shell = (key: string, undo?: { ok: boolean }): FeedItem => ({ kind: "shell", key: `shell-${key}`, command: `npm run ${key}`, note: "changed", files: [], ...(undo ? { undo } : {}) });
const turn = (key: string): FeedItem => ({ kind: "turn", key });

const fold = (feed: FeedItem[]) => foldActivity(buildBlocks(feed));
const shape = (blocks: Block[]) => blocks.map((b) => (b.kind === "activity" ? b.items.map((i) => i.key) : b.kind === "tools" || b.kind === "reads" ? b.kind : b.item.key));
const render = (feed: FeedItem[], sw = true, running = false) =>
  renderToStaticMarkup(createElement(SeeworkUi.Provider, { value: sw }, createElement(Feed, { feed, sessionId: "s", cwd: "/p", engine: "claude-code", worktree: false, running, send: () => {} })));

/** دور فيه n لفة: تفكير وقراءة وتعديل وأمر ونتيجته */
const longTurn = (n: number): FeedItem[] => [
  user("u"),
  ...Array.from({ length: n }, (_, i) => [think(`th${i}`), tool(`t${i}`), edit(`e${i}`), tool(`b${i}`, "Bash", `npm run c${i}`), cmd(`c${i}`), shell(`c${i}`)]).flat(),
  say("a"),
  turn("end"),
];

describe("طي أنشطة الدور في سطر واحد", () => {
  it("الدور الطويل ما يكبر مع الأدوات: نفس عدد الكتل ونفس العناصر المرسومة لـ 3 لفات و60", () => {
    expect(fold(longTurn(60))).toHaveLength(fold(longTurn(3)).length);
    for (const sw of [true, false]) {
      // بدون ملخص الدور (له حد ثابت لحاله)
      const tags = (n: number) => render(longTurn(n).slice(0, -1), sw).match(/<\w+/g)!.length;
      expect(tags(60)).toBe(tags(3));
    }
  });

  it("ترتيب الدور: رسالتك، ثم وش سوى الوكيل، ثم رده؛ حتى لو كتب قبل أول أداة", () => {
    // وهو شغّال كلامه كله ظاهر
    expect(shape(fold([user("u"), say("a1"), tool("t1"), say("a2"), edit("e1"), say("a3")]))).toEqual(["u", ["t1", "e1"], "a1", "a2", "a3"]);
    // اللي ينتظر قرارك يبقى مكانه تحت الكلام اللي قبله
    expect(shape(fold([user("u"), say("a1"), tool("t1"), cmd("c", "pending")]))).toEqual(["u", ["t1"], "a1", "c"]);
    // رد الدور السابق ما يتأثر
    expect(shape(fold([user("u1"), say("a1"), turn("x1"), user("u2"), say("a2"), tool("t2"), turn("x2")]))).toEqual(["u1", "a1", "x1", "u2", ["t2"], "a2", "x2"]);
    const html = render([user("u"), say("a1"), tool("t1"), turn("x")]);
    expect(html.indexOf('class="tools activity"')).toBeLessThan(html.indexOf("رد a1"));
  });

  it("خلص الدور: كلامه بين الخطوات يدخل معها بترتيبه، ويبقى تحتها رده الأخير بس", () => {
    const feed = [user("u"), say("a1"), tool("t1"), say("a2"), edit("e1"), say("a3"), say("a4"), turn("x")];
    expect(shape(fold(feed))).toEqual(["u", ["a1", "t1", "a2", "e1"], "a3", "a4", "x"]);
    expect(fold(feed).at(-1)).toMatchObject({ kind: "turn", reply: "رد a3\n\nرد a4" });
    // مطوي: السطر الأخير بس ظاهر، والملخص ما يعدّ الكلام خطوة
    const html = render(feed);
    expect(html).not.toContain("رد a1");
    expect(html).toContain("رد a4");
    expect(summarizeActivity([say("a1"), tool("t1")])).toBe(summarizeActivity([tool("t1")]));
    // انقطع الدور بدون نهاية ثم كتبت رسالة جديدة: نفس الشي
    expect(shape(fold([user("u"), say("a1"), tool("t1"), say("a2"), user("u2")]))).toEqual(["u", ["a1", "t1"], "a2", "u2"]);
    // بدون خطوات: كل كلامه رد
    expect(shape(fold([user("u"), say("a1"), say("a2"), turn("x")]))).toEqual(["u", "a1", "a2", "x"]);
  });

  it("كتلة وحدة لكل دور مكان أول نشاط، ولو ما كتب بعد آخر خطوة يبقى آخر كلام له، والدور الثاني له كتلته", () => {
    const feed = [user("u1"), tool("t1"), say("a1"), edit("e1"), say("a2"), cmd("c1"), turn("x1"), user("u2"), tool("t2"), say("a3"), turn("x2")];
    expect(shape(fold(feed))).toEqual(["u1", ["t1", "a1", "e1", "c1"], "a2", "x1", "u2", ["t2"], "a3", "x2"]);
  });

  it("رسالة موجّهة أثناء الدور ما تفتح كتلة ثانية", () => {
    expect(shape(fold([user("u1"), tool("t1"), user("u2", true), tool("t2"), turn("x")]))).toEqual(["u1", ["t1", "t2"], "u2", "x"]);
  });

  it("مفتاح الكتلة ثابت حتى لو انضاف نشاط قبل أولها (موافقة انحسمت): المفتوحة تبقى مفتوحة", () => {
    const key = (feed: FeedItem[]) => fold(feed).find((b) => b.kind === "activity") as Extract<Block, { kind: "activity" }>;
    expect(key([user("u"), edit("e", "pending"), tool("t")]).key).toBe(key([user("u"), edit("e"), tool("t")]).key);
  });

  it("تفكير لحاله يبقى مثل ما هو، وبين الأنشطة يدخل معها", () => {
    expect(shape(fold([user("u"), think("th"), say("a")]))).toEqual(["u", "th", "a"]);
    expect(shape(fold([user("u"), think("th"), tool("t"), say("a")]))).toEqual(["u", ["th", "t"], "a"]);
  });

  it("استخدام الأداة وطلب الموافقة عليها نشاط واحد (حتى والطلب معلّق)، والمتكرر ينحسب بعدده", () => {
    const bash = (k: string) => tool(k, "Bash", "npm run c");
    expect(shape(fold([user("u"), bash("t"), cmd("c")]))).toEqual(["u", ["c"]]);
    expect(shape(fold([user("u"), bash("t"), cmd("c", "pending")]))).toEqual(["u", "c"]);
    expect(shape(fold([user("u"), bash("t1"), bash("t2"), cmd("c")]))).toEqual(["u", ["t2", "c"]]);
  });

  it("الملخص يعدّ اللي انقبل، والملف المكرر مرة، والمرفوض لحاله؛ بالعربي والإنجليزي", () => {
    const items = [...Array.from({ length: 12 }, (_, i) => tool(`t${i}`)), ...Array.from({ length: 5 }, (_, i) => cmd(`c${i}`)), shell("c0"), edit("e1"), edit("e2"), edit("e3"), edit("e4", "approved", "/p/e1.ts")];
    expect(summarizeActivity(items)).toBe("قرأ 12 ملفاً، شغّل 5 أوامر، عدّل 3 ملفات");
    expect(summarizeActivity([edit("a"), edit("b", "rejected"), cmd("c", "restart")])).toBe("عدّل ملفاً، رفضت طلباً، أُلغي طلب");
    const file = (key: string, patch: object): FeedItem => ({ kind: "edit", key, state: "approved", edit: { id: key, tool: "Write", filePath: `/p/${key}.ts`, before: "", after: "x\n", ...patch } }) as FeedItem;
    const changes = [file("n1", {}), file("n2", {}), edit("later", "approved", "/p/n1.ts"), edit("m"), file("d", { tool: "Delete", before: "x\n", after: "" })];
    expect(summarizeActivity(changes)).toBe("أضاف ملفين، عدّل ملفاً، حذف ملفاً");
    // ملفات غيّرها أمر، ونوع الطرفية ينذكر لو كل الأوامر فيها
    const ps: FeedItem = { kind: "request", key: "p", state: "approved", request: { id: "p", tool: "Shell", input: { command: "powershell.exe -Command ls" } } };
    expect(summarizeActivity([ps, { ...shell("p"), files: [{ path: "/p/a.ts", status: "deleted" }] } as FeedItem])).toBe("شغّل أمراً في PowerShell وحذف ملفاً");
    expect(summarizeActivity([ps, cmd("c")])).toBe("شغّل أمرين");
    stubLang("en");
    expect(summarizeActivity(changes)).toBe("Added 2 files, edited a file and deleted a file");
    expect(summarizeActivity([ps])).toBe("Ran a PowerShell command");
    expect(summarizeActivity(items)).toBe("Read 12 files, ran 5 commands and edited 3 files");
    expect(summarizeActivity([think("x"), think("y")])).toBe("Thinking");
  });
});

describe("ما لا ينطوي", () => {
  const kept: [string, FeedItem][] = [
    ["تعديل ينتظر موافقتك", edit("k", "pending")],
    ["أمر ينتظر موافقتك", cmd("k", "pending")],
    ["سؤال من الوكيل", { kind: "question", key: "k", state: "pending", questions: [{ question: "أي قاعدة؟", header: "", multiSelect: false, options: [] }] } as unknown as FeedItem],
    ["سؤال انجاب عليه", { kind: "question", key: "k", state: "approved", questions: [{ question: "أي قاعدة؟", header: "", multiSelect: false, options: [] }] } as unknown as FeedItem],
    ["طلب تفويض معلّق", { kind: "delegation-request", key: "k", from: "claude-code", engine: "codex", mode: "review", task: "x", state: "pending" }],
    ["خطأ", { kind: "error", key: "k", text: "انقطع المحرّك" }],
    ["تنبيه", { kind: "notice", key: "k", text: "x" }],
    ["تراجع فشل", shell("k", { ok: false })],
    ["فحوص فشلت", { kind: "checks", key: "k", ok: false, results: [], durationMs: 1 }],
    ["تثبيت فشل", { kind: "install", key: "k", command: "pnpm i", ok: false, output: "" }],
    ["رد الوكيل", say("k")],
  ];
  it.each(kept)("%s", (_, item) => {
    expect(isFoldable(item)).toBe(false);
    const blocks = fold([user("u"), tool("t1"), item, tool("t2"), edit("e")]);
    expect(blocks.filter((b) => b.kind === "item" && b.item === item)).toHaveLength(1);
    expect(blocks.filter((b) => b.kind === "activity")).toHaveLength(1);
  });

  it("الموافقة المعلّقة وسط دور طويل تنعرض كاملة بأزرارها، بالواجهتين", () => {
    const feed = [...longTurn(20).slice(0, -2), cmd("wait", "pending", {}, "git push origin main")];
    for (const sw of [true, false]) {
      const html = render(feed, sw);
      expect(html).toContain('id="card-wait"');
      expect(html).toContain("git push origin main");
      expect(html).not.toContain('id="card-e0"');
    }
  });

  it("مجموعة قراءات فيها طلب معلّق تبقى بطاقة كاملة، وتنطوي لما تنحسم كلها", () => {
    const read = (key: string, state: Decision): FeedItem => ({ kind: "request", key, state, request: { id: key, tool: "Read", input: { file_path: `/p/${key}.ts` } } });
    expect(shape(fold([user("u"), read("r1", "approved"), read("r2", "pending")]))).toEqual(["u", "reads"]);
    expect(shape(fold([user("u"), read("r1", "approved"), read("r2", "approved")]))).toEqual(["u", ["r1", "r2"]]);
  });

  it("الأمر الفاشل سطره ظاهر والملخص مطوي، والناجح لا؛ وأمر قراءة برمز 1 مو فشل", () => {
    stubLang("en");
    const bad = cmd("bad", "approved", { exit: { code: 2 } });
    const html = render([user("u"), cmd("good", "approved", { exit: { code: 0 } }), bad, tool("t"), say("a")]);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("npm run bad");
    expect(html).toContain("Failed (exit 2)");
    expect(html).not.toContain("npm run good");
    expect(isFailedCommand(cmd("k", "approved", { exit: { failed: true } }))).toBe(true);
    expect(isFailedCommand(cmd("k", "approved", { exit: { code: 1 } }, "grep -n foo src/a.ts"))).toBe(false);
  });

  it("أمر خطر انوافق عليه تلقائياً: الملخص المطوي عليه شارة", () => {
    stubLang("en");
    expect(render([user("u"), cmd("k", "approved", { auto: true }, "rm -rf /")])).toContain("1 risky, auto-approved");
    expect(render([user("u"), cmd("k", "approved", { auto: true })])).not.toContain("risky");
  });
});

describe("الوصول والنشاط الجاري", () => {
  it("الملخص زر حقيقي بـ aria-expanded، وقائمة الأوامر الفاشلة مسمّاة ومربوطة به", () => {
    stubLang("en");
    const html = render([user("u"), cmd("bad", "approved", { exit: { failed: true } })]);
    const id = /<button type="button" class="tools-toggle" aria-expanded="false" aria-controls="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`<ol id="${id}" class="tools-list" aria-label="Failed commands">`);
    expect(html).toMatch(/<button type="button" class="activity-row-head" aria-expanded="false"/);
  });

  it("آخر أداة تبان وهو شغّال، وتختفي لما يخلص الأمر أو يكتب الوكيل أو ينتهي الدور", () => {
    const feed = [user("u"), tool("t1"), tool("t2", "Read", "src/now.ts")];
    expect(render(feed, true, true)).toMatch(/class="working-now" aria-live="off".*src\/now\.ts/);
    expect(render(feed, true, false)).not.toContain("src/now.ts");
    expect(currentActivity([cmd("c")])?.key).toBe("c");
    expect(currentActivity([cmd("c", "approved", { exit: { code: 0 } })])).toBeNull();
    expect(currentActivity([cmd("c", "pending")])).toBeNull();
    expect(currentActivity([...feed, say("a")])).toBeNull();
  });

  it("command-exit ينكتب على طلب الأمر، مباشرةً ومن السجل المحفوظ", () => {
    const events = [
      { type: "tool-request", sessionId: "s", request: { id: "c", tool: "Bash", input: { command: "npm test" } } },
      { type: "approval-resolved", sessionId: "s", id: "c", approved: true },
      { type: "command-exit", sessionId: "s", id: "c", exitCode: 1, failed: true },
      { type: "command-exit", sessionId: "s", id: "unknown", exitCode: 1 },
    ] as ServerEvent[];
    const live = events.reduce((s, event) => reducer(s, { type: "event", event }), emptyState());
    const saved = reducer(emptyState(), { type: "event", event: { type: "history", sessionId: "s", events } as ServerEvent });
    for (const s of [live, saved]) expect(s.feeds.s).toMatchObject([{ kind: "request", state: "approved", exit: { code: 1, failed: true } }]);
    expect(live.feeds.s).toHaveLength(1);
  });
});
