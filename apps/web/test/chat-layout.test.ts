import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { ENGINE_SWITCH_PREFIX } from "@kecode/shared";
import { failedPrompts, isEngineSwitch } from "../src/chatLayout";
import { EngineSwitches, Feed } from "../src/Chat";
import { currentMessage, MessageRail } from "../src/MessageRail";
import { edges } from "../src/seework/ScrollStrip";
import { SeeworkUi } from "../src/seework/ui";
import type { FeedItem } from "../src/useServer";

const user = (key: string, text = key, extra: object = {}) => ({ kind: "user", key, text, ...extra }) as FeedItem;
const notice = (key: string, text: string) => ({ kind: "notice", key, text }) as FeedItem;
const error = (key: string) => ({ kind: "error", key, text: "model not available", engineFailure: true, errorCode: "model_unavailable" }) as FeedItem;
const turn = (key: string) => ({ kind: "turn", key }) as FeedItem;
const reply = (key: string) => ({ kind: "assistant", key, text: "رد" }) as FeedItem;
const switched = notice("s", `${ENGINE_SWITCH_PREFIX}Codex. ينتقل له سياق المحادثة مع أول رسالة.`);

const chat = (feed: FeedItem[], sw = true) => renderToStaticMarkup(createElement(SeeworkUi.Provider, { value: sw }, createElement(Feed, {
  feed, sessionId: "a", cwd: "D:/shop", engine: "codex", worktree: false, running: false, send: () => true,
} as unknown as Parameters<typeof Feed>[0])));

describe("فشل المحرّك قبل أي رد", () => {
  it("يرتبط برسالته، والفشل بعد شغل يبقى مكانه", () => {
    const f = failedPrompts([user("u1"), notice("n", "x"), error("e1"), turn("t1"), user("u2"), reply("r"), error("e2")]);
    expect([...f.byUser].map(([k, v]) => [k, v.key])).toEqual([["u1", "e1"]]);
    expect([...f.hidden]).toEqual(["e1"]);
  });
  it("علامة جنب الرسالة بدل بطاقة الخطأ", () => {
    const html = chat([user("u1", "سؤال"), error("e1")]);
    expect(html).toContain("msg-failed");
    expect(html).not.toContain("engine-error-message");
    expect(chat([user("u1", "سؤال"), reply("r"), error("e1")])).toContain("engine-error-message");
    expect(chat([user("u1", "سؤال"), error("e1")], false)).toContain("engine-error-message");
  });
});

describe("تبديل المحرّك", () => {
  it("في لوحة البيئة، مو وسط الرسائل", () => {
    expect([switched, notice("n", "الجلسة استُؤنفت"), user("u")].map(isEngineSwitch)).toEqual([true, false, false]);
    expect(chat([switched, user("u", "سؤال")])).not.toContain("ينتقل له سياق");
    expect(renderToStaticMarkup(createElement(EngineSwitches, { feed: [switched, user("u")] }))).toContain("ينتقل له سياق");
    // بعد ما ينتقل السياق يبقى السطر المختصر بس
    const moved = { kind: "handoff", key: "h", from: "codex", to: "claude-code", messages: 1, chars: 1, text: "" } as FeedItem;
    const after = renderToStaticMarkup(createElement(EngineSwitches, { feed: [switched, user("u"), moved] }));
    expect(after).not.toContain("ينتقل له سياق");
    expect(after).toContain("<details");
    expect(renderToStaticMarkup(createElement(EngineSwitches, { feed: [user("u")] }))).toBe("");
  });
});

describe("فهرس الرسائل", () => {
  it("الحالية: آخر رسالة عدّت أعلى الشاشة، والأخيرة في آخر المحادثة", () => {
    const tops = [{ key: "a", top: -500 }, { key: "b", top: 16 }, { key: "c", top: 400 }];
    expect(currentMessage(tops, false)).toBe("b");
    expect(currentMessage(tops, true)).toBe("c");
    expect(currentMessage([{ key: "a", top: 300 }], false)).toBe("a");
    expect(currentMessage([], false)).toBeNull();
  });
  it("شرطة لكل رسالة، وما يطلع لرسالة وحدة", () => {
    const rail = (n: number) => renderToStaticMarkup(createElement(MessageRail, { items: Array.from({ length: n }, (_, i) => ({ key: `k${i}`, text: `رسالة ${i}` })), view: { current: null }, onJump: () => {} }));
    expect(rail(1)).toBe("");
    expect(rail(12).match(/<button[^>]*aria-label="رسالة/g)).toHaveLength(12);
  });
});

it("شريط المحادثات: الأسهم حسب الموضع، وscrollLeft السالب في العربي", () => {
  const box = { scrollWidth: 1000, clientWidth: 400 };
  expect(edges({ ...box, scrollLeft: 0 })).toEqual({ over: true, start: true, end: false });
  expect(edges({ ...box, scrollLeft: -300 })).toEqual({ over: true, start: false, end: false });
  expect(edges({ ...box, scrollLeft: -600 })).toEqual({ over: true, start: false, end: true });
  expect(edges({ scrollWidth: 400, clientWidth: 400, scrollLeft: 0 }).over).toBe(false);
});

describe("إملاء ويندوز", () => {
  const { openVoiceTyping } = createRequire(import.meta.url)("../../desktop/voice.cjs") as { openVoiceTyping: (o: object) => Promise<boolean> };
  it("يشغّل PowerShell النظام على ويندوز بس، والفشل يرجع false", async () => {
    const calls: string[] = [];
    const run = (fail: boolean) => (file: string, _args: string[], _o: object, done: (e: Error | null) => void) => { calls.push(file); done(fail ? new Error("x") : null); };
    expect(await openVoiceTyping({ platform: "win32", root: "C:\\Windows", run: run(false) })).toBe(true);
    expect(await openVoiceTyping({ platform: "win32", root: "C:\\Windows", run: run(true) })).toBe(false);
    expect(await openVoiceTyping({ platform: "darwin", run: run(false) })).toBe(false);
    expect(calls).toEqual(Array(2).fill("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"));
  });
});
