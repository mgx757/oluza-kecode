import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MEDIA_CHUNK_BYTES, STORED_MEDIA, type ClientCommand, type ServerEvent } from "@seework/shared";
import { Feed, turnEngines } from "../src/Chat";
import { AUTO_VIDEO_BYTES, MediaStore, inlineImage, localMedia, mentionsOf, replyRevs, turnMedia } from "../src/media";
import { latestSummary } from "../src/TurnSummary";
import type { FeedItem } from "../src/useServer";

const cwd = "D:\\shop";
const user = (key: string, steered = false) => ({ kind: "user", key, text: "x", ...(steered ? { steered: true } : {}) }) as FeedItem;
const say = (key: string, text: string, sub?: string) => ({ kind: "assistant", key, text, ...(sub ? { sub } : {}) }) as Extract<FeedItem, { kind: "assistant" }>;
const turn = (key: string, more: object = {}) => ({ kind: "turn", key, ...more }) as FeedItem;
const shell = (key: string, ...files: [string, string?][]) => ({ kind: "shell", key, command: "run", note: "changed", files: files.map(([path, status = "added"]) => ({ path, status, before: "", after: "", binary: true })) }) as unknown as FeedItem;
const edit = (key: string) => ({ kind: "edit", key, state: "approved", edit: { id: key, tool: "Write", filePath: "D:\\shop\\a.ts", before: "", after: "x\n" } }) as unknown as FeedItem;
const paths = (list?: { path: string }[]) => (list ?? []).map((m) => m.path);

describe("أي روابط تنعرض كصورة", () => {
  it("ملفات الجهاز بس؛ الإنترنت ومسارات الشبكة تبقى روابط", () => {
    expect(localMedia("out/a.png")).toBe("out/a.png");
    expect(localMedia("D:/shop/my%20chart.PNG?v=2")).toBe("D:/shop/my chart.PNG");
    expect(localMedia("file:///D:/shop/a.mp4")).toBe("file:///D:/shop/a.mp4");
    for (const bad of ["https://evil.example/a.png?d=secret", "http://x/a.png", "//evil.example/a.png", "\\\\evil\\share\\a.png", "javascript:a.png", "data:image/png;base64,AA", "notes.md", "png"]) expect(localMedia(bad), bad).toBeNull();
    expect(inlineImage("data:image/png;base64,AAAA")).toBe(true);
    expect(inlineImage("data:image/svg+xml;base64,AAAA")).toBe(false);
  });

  it("المذكور في الرد: كود ورابط واسم في الجملة، بدون كتل الكود والروابط الخارجية", () => {
    const m = mentionsOf(say("a", "![مخطط](out/chart.png)\n\nالفيديو `out/clip.mp4` و[الغلاف](out/cover.webp)، والشعار assets/logo.svg.\n\n```\nold.png\n```\nhttps://x.com/web.png و`npm run a.png b`"));
    expect(m.embedded).toEqual(["out/chart.png"]);
    expect(m.named).toEqual(expect.arrayContaining(["out/clip.mp4", "out/cover.webp", "assets/logo.svg"]));
    expect(m.named.join()).not.toMatch(/old|web\.png/);
  });
});

describe("صور كل دور", () => {
  it("المولّد والمذكور مرة وحدة، والمعروض داخل الرد ما يتكرر، والمحذوف ما ينحسب", () => {
    const stored = `${STORED_MEDIA}media-1.png`;
    const feed = [
      user("u1"), shell("s1", ["out/chart.png"], ["out/clip.mp4"], ["gone.png", "deleted"], ["src/a.ts"]), { kind: "media", key: "m1", path: stored } as FeedItem,
      say("a1", "![x](D:/shop/out/chart.png) و`out\\clip.mp4` و`cover.webp`"), say("a2", "sub.png", "d1"), turn("t1"),
      user("u2"), say("a3", "بدون صور"), turn("t2"),
      user("u3"), shell("s2", ["out/clip.mp4"]),
    ];
    const { turns, open } = turnMedia(feed, cwd);
    expect(paths(turns.get("t1"))).toEqual(["out/clip.mp4", stored, "cover.webp"]);
    expect(turns.get("t1")!.map((m) => !!m.quiet)).toEqual([true, false, true]);
    expect(turns.has("t2")).toBe(false);
    // نفس المسار تولّد من جديد: إصدار جديد فينقرأ من جديد
    expect(open).toMatchObject([{ path: "out/clip.mp4", kind: "video", rev: "s2" }]);
    expect(turns.get("t1")![0]!.rev).toBe("s1");
  });

  it("صورة في كلام انطوى مع الخطوات تطلع تحت الرد، وفي الدور الشغّال تبقى مكانها", () => {
    const feed = [user("u"), say("a1", "![x](out/chart.png)"), shell("s1", ["src/a.ts"]), say("a2", "خلصت")];
    expect(turnMedia(feed, cwd).open).toEqual([]);
    expect(paths(turnMedia([...feed, turn("t")], cwd).turns.get("t"))).toEqual(["out/chart.png"]);
  });

  it("إصدار صورة الرد = آخر خطوة قبله، والرد الشغّال نفسه لما يكتمل", () => {
    const before = [user("u"), shell("s1", ["a.png"])];
    const { live } = replyRevs(before);
    expect(replyRevs([...before, say("a", "![](a.png)")]).of.get("a")).toBe(live);
    expect(replyRevs([...before, say("a", "x"), shell("s2", ["a.png"])]).live).not.toBe(live);
  });
});

describe("التحميل بأجزاء", () => {
  let sent: Extract<ClientCommand, { type: "read-media" }>[];
  let store: MediaStore;
  const send = (c: ClientCommand) => { sent.push(c as never); return true; };
  const chunk = (path: string, offset: number, bytes: number, size: number, rev = "1", mime = "image/png") =>
    store.handle({ type: "media-chunk", sessionId: "s", path, chunk: { offset, size, mime, rev, data: btoa("a".repeat(bytes)) } } as ServerEvent);
  const key = (p: string, rev = "r") => MediaStore.key("s", p, rev);
  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    store = new MediaStore();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => `blob:${Math.random()}`), revokeObjectURL: vi.fn() }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("يطلب كل جزء بعد اللي قبله، وثلاثة ملفات مع بعض بس", () => {
    for (const p of ["a", "b", "c", "d"]) store.use(send, "s", `${p}.png`, "r");
    expect(sent.map((c) => c.path)).toEqual(["a.png", "b.png", "c.png"]);
    chunk("a.png", 0, 10, 15);
    expect(store.get(key("a.png"))).toEqual({ state: "loading", percent: 66 });
    expect(sent.at(-1)).toMatchObject({ path: "a.png", offset: 10 });
    // جزء مكرر أو قديم ما يخرّب الملف
    chunk("a.png", 0, 10, 15);
    chunk("a.png", 10, 5, 15);
    expect(store.get(key("a.png"))).toMatchObject({ state: "ready", size: 15 });
    expect(sent.at(-1)!.path).toBe("d.png");
  });

  it("الملف تغيّر وهو ينقرأ: يبدأ من جديد. وما رد الخادم: زر إعادة", () => {
    store.use(send, "s", "a.png", "r");
    chunk("a.png", 0, 10, 20, "1");
    chunk("a.png", 10, 10, 30, "2");
    expect(sent.at(-1)!.offset).toBe(0);
    vi.advanceTimersByTime(21_000);
    expect(store.get(key("a.png"))).toEqual({ state: "failed" });
    store.want(key("a.png"));
    chunk("a.png", 0, 5, 5, "2");
    expect(store.get(key("a.png"))).toMatchObject({ state: "ready" });
  });

  it("فيديو كبير ينتظر ضغطة ويكمّل من مكانه", () => {
    store.use(send, "s", "v.mp4", "r");
    const size = AUTO_VIDEO_BYTES + 1;
    chunk("v.mp4", 0, 100, size, "1", "video/mp4");
    expect(store.get(key("v.mp4"))).toEqual({ state: "held", size });
    expect(sent).toHaveLength(1);
    store.want(key("v.mp4"));
    expect(sent.at(-1)).toMatchObject({ path: "v.mp4", offset: 100 });
    expect(MEDIA_CHUNK_BYTES).toBeLessThan(AUTO_VIDEO_BYTES);
  });

  it("غير موجود، والمحادثة انقفلت: الذاكرة تتحرّر", () => {
    const leave = store.use(send, "s", "x.png", "r");
    store.handle({ type: "media-chunk", sessionId: "s", path: "x.png", chunk: { error: "missing" } });
    expect(store.get(key("x.png"))).toEqual({ state: "missing" });
    leave();
    expect(store.get(key("x.png"))).toBeUndefined();
    // اللي راح من الشاشة يبقى جاهزاً لحد معيّن، والأقدم يروح أول
    store = new MediaStore(25);
    for (const p of ["1.png", "2.png", "3.png"]) {
      const done = store.use(send, "s", p, "r");
      chunk(p, 0, 10, 10);
      done();
    }
    expect(["1.png", "2.png", "3.png"].map((p) => store.get(key(p))?.state)).toEqual([undefined, "ready", "ready"]);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });
});

describe("ترتيب الدور", () => {
  const html = (feed: FeedItem[], more: object = {}) => renderToStaticMarkup(createElement(Feed, { feed, sessionId: "s", cwd, engine: "claude-code", worktree: false, running: false, send: () => {}, ...more }));

  it("رسالتك، ثم وش سوى، ثم الرد وصوره، ثم الوكيل ونموذجه ومدته", () => {
    const out = html([user("u"), { kind: "tool", key: "k", tool: "PowerShell", summary: "dir" } as FeedItem, shell("s1", ["out/a.png"]), { kind: "media", key: "m", path: `${STORED_MEDIA}m.png` } as FeedItem, say("a", "الرد هنا"), turn("t", { models: ["claude-opus-5-6"], durationMs: 65_000 })]);
    const at = ["tools activity", "الرد هنا", "media-grid", "turn-agent", "Claude", "Opus 5.6", "1:05"].map((x) => out.indexOf(x));
    expect(at.every((x) => x > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("الملخص في لوحة «البيئة» ما يتكرر في المحادثة", () => {
    const feed = [user("u"), edit("e"), say("a", "تم"), turn("t")];
    expect(html(feed)).toContain("turn-summary");
    expect(html(feed, { summaryInPanel: true })).not.toContain("turn-summary");
    expect(latestSummary(feed)).toMatchObject({ earlier: false, summary: { files: [{ status: "added" }], headline: "تم" } });
    // سؤال بعده ما غيّر شي: يبقى ملخص آخر دور غيّر، ومكتوب إنه سابق
    expect(latestSummary([...feed, user("u2")])).toMatchObject({ earlier: true });
    expect(latestSummary([...feed, user("u2"), say("b", "جواب"), turn("t2")])).toMatchObject({ earlier: true, summary: { headline: "تم" } });
    expect(latestSummary([...feed, user("u2", true)])).toMatchObject({ earlier: false });
    expect(latestSummary([user("u"), say("a", "جواب"), turn("t")])).toBeNull();
  });

  it("بعد تبديل المحرّك، الأدوار القديمة تبقى باسم اللي اشتغل فيها", () => {
    const handoff = { kind: "handoff", key: "h", from: "codex", to: "claude-code", messages: 1, chars: 1, text: "" } as FeedItem;
    expect([...turnEngines([user("u"), turn("t1"), user("u2"), handoff, turn("t2")], "claude-code")]).toEqual([["t2", "claude-code"], ["t1", "codex"]]);
  });
});
