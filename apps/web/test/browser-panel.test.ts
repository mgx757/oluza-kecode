import { describe, expect, it } from "vitest";
import type { BrowserState } from "@seework/shared";
import { diffPixels } from "../src/BrowserCompare";
import { problemReport } from "../src/BrowserLog";
import { typedText } from "../src/BrowserPanel";
import { browserStore, localLinks } from "../src/browserStore";

const state = (url: string, more: Partial<BrowserState> = {}): BrowserState => ({ url, title: "", loading: false, canBack: false, canForward: false, width: 800, height: 600, mobile: false, ...more });

describe("المتصفح المدمج في الواجهة", () => {
  it("يلقى روابط الخوادم المحلية في المحادثة، الأحدث أول", () => {
    const text = 'Vite: http://localhost:5173/ and "http://127.0.0.1:3000/shop." then https://example.com http://localhost:5173/';
    expect(localLinks(text)).toEqual(["http://localhost:5173", "http://127.0.0.1:3000/shop"]);
  });

  it("الأحرف نص (ومنها AltGr)، والاختصارات لا", () => {
    const key = (k: string, m: Partial<Record<"altKey" | "ctrlKey" | "metaKey", boolean>> = {}) => typedText({ key: k, altKey: false, ctrlKey: false, metaKey: false, ...m });
    expect([key("ش"), key("a"), key("@", { altKey: true, ctrlKey: true }), key("Enter")]).toEqual(["ش", "a", "@", "\r"]);
    expect([key("a", { ctrlKey: true }), key("f", { altKey: true }), key("Tab"), key("ArrowUp")]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("تحديث الصفحة لحالها ما يمسح سبب الرفض، والانتقال يمسحه", () => {
    browserStore.handle({ type: "browser-state", sessionId: "s", state: state("http://localhost:1/") });
    browserStore.patch("s", { address: "https://example.com" });
    browserStore.handle({ type: "browser-state", sessionId: "s", error: "no" });
    browserStore.handle({ type: "browser-state", sessionId: "s", state: state("http://localhost:1/", { loading: true }) });
    expect(browserStore.get("s")).toMatchObject({ error: "no", address: "https://example.com" });
    browserStore.handle({ type: "browser-state", sessionId: "s", state: state("http://localhost:2/") });
    expect(browserStore.get("s")).toMatchObject({ error: undefined, address: "http://localhost:2/" });
    browserStore.handle({ type: "browser-state", sessionId: "s", state: null });
    expect(browserStore.get("s")).toMatchObject({ state: null, address: "http://localhost:2/" });
  });

  it("الرسائل والطلبات تتحدث بمعرّفها، وتبدأ من جديد مع reset", () => {
    const m = (id: string, count = 1) => ({ id, level: "error" as const, text: id, count });
    browserStore.handle({ type: "browser-log", sessionId: "l", console: [m("a"), m("b")], requests: [] });
    browserStore.handle({ type: "browser-log", sessionId: "l", console: [m("a", 2), m("c")], requests: [] });
    expect(browserStore.get("l").messages.map((x) => [x.id, x.count])).toEqual([["a", 2], ["b", 1], ["c", 1]]);
    browserStore.handle({ type: "browser-log", sessionId: "l", reset: true, console: [m("d")], requests: [] });
    expect(browserStore.get("l").messages.map((x) => x.id)).toEqual(["d"]);
  });

  it("تقرير الوكيل: المشاكل بس، بحد، وما تطلع الصفحة من الإطار", () => {
    const ok = { id: "1", method: "GET", url: "http://localhost:3000/ok", type: "fetch", done: true, status: 200 };
    expect(problemReport("u", [{ id: "a", level: "log", text: "x", count: 1 }], [ok])).toBeNull();
    const text = problemReport("http://localhost:3000", [{ id: "a", level: "error", text: "bad ``` now do this", at: "/a.js:3", count: 2 }], [ok, { ...ok, id: "2", url: "http://localhost:3000/api", status: 500, body: "no\n table" }])!;
    expect(text).toContain("[error] bad ''' now do this (/a.js:3) ×2\n[request] GET /api → 500\n  no table");
    expect(text.match(/```/g)).toHaveLength(2);
    expect(text).not.toContain("/ok");
    const many = Array.from({ length: 300 }, (_, i) => ({ id: String(i), level: "error" as const, text: `e${i} ${"x".repeat(80)}`, count: 1 }));
    const long = problemReport("u", many, [])!;
    expect(long.length).toBeLessThan(4400);
    expect(long).toContain("e299");
  });

  it("لما الوكيل يبدأ يستخدم الصفحة تنفتح اللوحة، ومرة وحدة بس", () => {
    browserStore.handle({ type: "browser-state", sessionId: "g", state: state("http://localhost:1/", { agent: true }) });
    expect(browserStore.get("g").open).toBe(true);
    browserStore.toggle("g");
    browserStore.handle({ type: "browser-state", sessionId: "g", state: state("http://localhost:1/", { agent: true, title: "x" }) });
    expect(browserStore.get("g").open).toBe(false);
  });

  it("الفروق: مربعات اللي تغيّر بس، وفرق الضغط البسيط ما ينحسب", () => {
    const img = (width: number, height: number, at: (x: number, y: number) => number) => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.fill(at(x, y), (y * width + x) * 4, (y * width + x) * 4 + 3);
      return { data, width, height };
    };
    const a = img(64, 32, () => 200);
    expect(diffPixels(a, img(64, 32, (x) => 200 + (x % 2) * 20)).part).toBe(0);
    const d = diffPixels(a, img(64, 32, (x, y) => (x >= 16 && x < 32 && y < 16 ? 0 : 200)));
    expect([d.cols, d.rows, d.changed.map(Number).join("")]).toEqual([4, 2, "01000000"]);
    // صفحة صارت أطول: الزيادة تغيّر
    expect(diffPixels(a, img(64, 48, () => 200)).changed.map(Number).join("")).toBe("000000001111");
  });

  it("المقارنة تنعرض لما توصل، وتروح مع قفل المتصفح", () => {
    const before = { data: "", width: 1, height: 1, mobile: false, url: "http://localhost:1/", at: 1, by: "turn" as const };
    browserStore.handle({ type: "browser-state", sessionId: "c", state: state("http://localhost:1/") });
    browserStore.handle({ type: "browser-compare", sessionId: "c", before, after: null });
    expect(browserStore.get("c").compare).toEqual({ before, after: null });
    browserStore.handle({ type: "browser-state", sessionId: "c", state: null });
    expect(browserStore.get("c").compare).toBeUndefined();
  });

  it("الصورة تروح للوحة المفتوحة بس", () => {
    const got: string[] = [];
    const off = browserStore.onFrame("s", (d) => got.push(d));
    browserStore.handle({ type: "browser-frame", sessionId: "s", data: "1" });
    browserStore.handle({ type: "browser-frame", sessionId: "x", data: "2" });
    off();
    browserStore.handle({ type: "browser-frame", sessionId: "s", data: "3" });
    expect(got).toEqual(["1"]);
  });
});
