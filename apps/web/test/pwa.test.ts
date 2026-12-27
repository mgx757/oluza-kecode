import { existsSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { registerServiceWorker, shouldRegisterSW, updateBarStep, updateBlockers } from "../src/pwa";
import { PwaUpdateBar } from "../src/PwaUpdateBar";
import { cacheName, routeRequest, staleCaches } from "../src/sw";
import { shellList } from "../pwa-plugin";

const ORIGIN = "http://127.0.0.1:4317";
const SHELL = new Set(["/index.html", "/assets/index-abc123.js", "/assets/index-abc123.css", "/manifest.webmanifest", "/seework-icon-192.png"]);
const route = (url: string, method = "GET", mode?: string) => routeRequest({ url, method, mode }, ORIGIN, SHELL);
const pub = (f: string) => new URL(`../public/${f}`, import.meta.url);

describe("تسجيل الـ service worker", () => {
  const prod = { prod: true, supported: true, protocol: "https:", electron: false, framed: false };
  it("الإنتاج بس، ومو داخل Electron ولا iframe، وhttp/https بس", () => {
    expect(shouldRegisterSW(prod)).toBe(true);
    expect(shouldRegisterSW({ ...prod, protocol: "http:" })).toBe(true);
    expect(shouldRegisterSW({ ...prod, prod: false })).toBe(false);
    expect(shouldRegisterSW({ ...prod, supported: false })).toBe(false);
    expect(shouldRegisterSW({ ...prod, electron: true })).toBe(false);
    expect(shouldRegisterSW({ ...prod, framed: true })).toBe(false);
    expect(shouldRegisterSW({ ...prod, protocol: "seework:" })).toBe(false);
    expect(shouldRegisterSW({ ...prod, protocol: "file:" })).toBe(false);
  });

  it("وضع التطوير: ما يلمس navigator.serviceWorker أصلاً", () => {
    expect(registerServiceWorker({ prod: false, supported: true, protocol: "http:", electron: false, framed: false })).toBe(false);
  });
});

describe("وش يكاش الـ service worker", () => {
  it("ما يكاش أي /api ولا /__seework ولا WebSocket", () => {
    for (const url of [`${ORIGIN}/api`, `${ORIGIN}/api/sessions`, `${ORIGIN}/api/sessions/s1/history`, `${ORIGIN}/__seework/token`, `${ORIGIN}/ws`, "ws://127.0.0.1:4317/", "wss://127.0.0.1:4317/", "ws://127.0.0.1:4317/assets/index-abc123.js"]) {
      expect(route(url), url).toBe("network");
      expect(route(url, "GET", "navigate"), url).toBe("network");
    }
  });

  it("حتى لو المسار في قائمة الملفات بالغلط، /api ما ينخدم من الكاش", () => {
    expect(routeRequest({ url: `${ORIGIN}/api/x`, method: "GET" }, ORIGIN, new Set(["/api/x"]))).toBe("network");
  });

  it("ما يكاش غير GET، ولا أصل ثاني، ولا طلب فيه query، ولا ملف مو من الواجهة", () => {
    expect(route(`${ORIGIN}/assets/index-abc123.js`, "POST")).toBe("network");
    expect(route("https://example.com/assets/index-abc123.js")).toBe("network");
    expect(route(`${ORIGIN}/assets/index-abc123.js?session=s1`)).toBe("network");
    expect(route(`${ORIGIN}/sessions.json`)).toBe("network");
    expect(route("not a url")).toBe("network");
  });

  it("ملفات الواجهة من الكاش، وفتح الصفحة من الشبكة (والكاش وقت الانقطاع)", () => {
    expect(route(`${ORIGIN}/assets/index-abc123.js`)).toBe("shell");
    expect(route(`${ORIGIN}/manifest.webmanifest`)).toBe("shell");
    expect(route(`${ORIGIN}/`, "GET", "navigate")).toBe("navigate");
  });

  it("الكاش بإصدار، والإصدارات القديمة تنحذف (وكاشات غيرنا ما نلمسها)", () => {
    expect(cacheName("0.2.0-abc")).toBe("seework-shell-0.2.0-abc");
    expect(staleCaches(["seework-shell-0.1.0-x", "seework-shell-0.2.0-abc", "other-app"], "0.2.0-abc")).toEqual(["seework-shell-0.1.0-x"]);
  });

  it("قائمة الـ shell: ملفات البناء وpublic، بدون source maps ولا sw.js نفسه", () => {
    expect(shellList(["index.html", "assets/a.js", "assets/a.js.map", "sw.js"], ["manifest.webmanifest", "favicon.svg"])).toEqual(["/assets/a.js", "/favicon.svg", "/index.html", "/manifest.webmanifest"]);
  });
});

describe("manifest", () => {
  const m = JSON.parse(readFileSync(pub("manifest.webmanifest"), "utf8"));
  it("SeeWork، عربي من اليمين، standalone، ولون الثيم", () => {
    expect(m).toMatchObject({ name: "SeeWork", short_name: "SeeWork", dir: "rtl", lang: "ar", display: "standalone", start_url: "/", scope: "/" });
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
  });
  it("الأيقونات موجودة في public، وفيها maskable", () => {
    for (const icon of m.icons) expect(existsSync(pub(icon.src.slice(1))), icon.src).toBe(true);
    expect(m.icons.some((i: { purpose: string; sizes: string }) => i.purpose === "maskable" && i.sizes === "512x512")).toBe(true);
    expect(m.icons.some((i: { sizes: string }) => i.sizes === "192x192")).toBe(true);
  });
  it("index.html يربط الـ manifest وviewport-fit=cover", () => {
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain("viewport-fit=cover");
  });
});

describe("شريط «تحديث متوفر»", () => {
  it("إعادة التحميل آمنة بس لو الصندوق فاضي وما فيه دور شغّال", () => {
    expect(updateBlockers({ outbox: 0, running: 0 }).safe).toBe(true);
    expect(updateBlockers({ outbox: 2, running: 0 }).safe).toBe(false);
    expect(updateBlockers({ outbox: 0, running: 1 }).safe).toBe(false);
  });
  it("فيه رسائل في الصندوق أو دور شغّال: «تحديث» يطلب تأكيد بدل ما يعيد التحميل", () => {
    expect(updateBarStep("idle", "update", false)).toEqual({ stage: "confirm", apply: false });
    expect(updateBarStep("idle", "update", true)).toEqual({ stage: "idle", apply: true });
    // تأكيد صريح «حدّث الحين» بس يعيد التحميل والصندوق فيه شي
    expect(updateBarStep("confirm", "force", false).apply).toBe(true);
    expect(updateBarStep("confirm", "cancel", false)).toEqual({ stage: "idle", apply: false });
  });
  it("«حدّث لما تخلص»: ينتظر لين يفضى الصندوق وتخلص الأدوار، ثم يحدّث", () => {
    const deferred = updateBarStep("confirm", "defer", false);
    expect(deferred).toEqual({ stage: "deferred", apply: false });
    expect(updateBarStep("deferred", "tick", false).apply).toBe(false);
    expect(updateBarStep("deferred", "tick", true).apply).toBe(true);
    // بدون تأجيل: تغيّر الحالة ما يحدّث لحاله
    expect(updateBarStep("idle", "tick", true).apply).toBe(false);
    expect(updateBarStep("confirm", "tick", true).apply).toBe(false);
  });
  it("ما يطلع لو ما فيه إصدار جديد", () => {
    expect(renderToStaticMarkup(createElement(PwaUpdateBar, { outbox: 0, running: 0, waiting: false }))).toBe("");
  });
  it("يطلع لما يكون فيه إصدار ينتظر", () => {
    const html = renderToStaticMarkup(createElement(PwaUpdateBar, { outbox: 3, running: 0, waiting: true, onApply() {} }));
    expect(html).toContain("تحديث متوفر");
    expect(html).toContain("تحديث</button>");
  });
});
