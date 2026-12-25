import { describe, expect, it } from "vitest";
import type { BrowserState } from "@kecode/shared";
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
