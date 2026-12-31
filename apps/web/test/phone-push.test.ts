import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithEsbuild } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { PhonePushSection } from "../src/PhonePush";
import { pushStore, type PushSupport } from "../src/pushClient";
import { pushNotification, routeRequest, sessionUrl } from "../src/sw";

describe("إشعار الجوال في الـ service worker", () => {
  const base = { title: "Codex · shop", body: "Needs your approval\nRun: ls", tag: "seework-s1", sessionId: "s1" };

  it("بدون رمز: إشعار بدون أزرار", () => {
    const n = pushNotification(base)!;
    expect(n.title).toBe("Codex · shop");
    expect(n.options).toMatchObject({ body: base.body, tag: "seework-s1", data: { sessionId: "s1" } });
    expect(n.options.actions).toBeUndefined();
  });
  it("زر الموافقة يطلع لو الخادم أرسله بس", () => {
    const action = { token: "t", reject: "Reject", failed: "Failed" };
    expect(pushNotification({ ...base, action: { ...action, approve: "Approve" } })!.options.actions).toEqual([{ action: "approve", title: "Approve" }, { action: "reject", title: "Reject" }]);
    expect(pushNotification({ ...base, action })!.options.actions).toEqual([{ action: "reject", title: "Reject" }]);
  });
  it("محتوى غير مفهوم = null", () => {
    for (const bad of [null, undefined, "x", {}, { title: "x" }]) expect(pushNotification(bad)).toBeNull();
  });
  it("رابط الجلسة، وطلب الزر ما يمر على الكاش", () => {
    expect(sessionUrl("a b")).toBe("/?session=a%20b");
    expect(sessionUrl(undefined)).toBe("/");
    expect(routeRequest({ method: "POST", url: "https://pc.ts.net/api/push-action" }, "https://pc.ts.net", new Set())).toBe("network");
  });
});

/** يشغّل sw.ts المبني مثل ما يبنيه pwaPlugin، داخل نطاق وهمي */
async function runWorker(opts: { windows?: { visibilityState: string }[]; actionOk?: boolean } = {}) {
  const out = await transformWithEsbuild(readFileSync(path.resolve(__dirname, "../src/sw.ts"), "utf8"), "sw.ts", { loader: "ts", format: "iife", target: "es2020", define: { __SW_VERSION__: '"t"', __SW_SHELL__: "[]" } });
  const handlers: Record<string, (e: unknown) => void> = {};
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const messages: unknown[] = [];
  const requests: { url: string; body: unknown }[] = [];
  const windows = (opts.windows ?? []).map((w) => ({ ...w, focus: async () => {}, postMessage: (m: unknown) => messages.push(m) }));
  vm.runInNewContext(out.code, {
    ServiceWorkerGlobalScope: class {},
    location: { origin: "https://pc.ts.net" },
    URL,
    addEventListener: (type: string, fn: (e: unknown) => void) => (handlers[type] = fn),
    clients: { matchAll: async () => windows, openWindow: async (u: string) => opened.push(u) },
    registration: { showNotification: async (title: string, options: Record<string, unknown>) => void shown.push({ title, options }) },
    fetch: async (url: string, init: { body: string }) => (requests.push({ url, body: JSON.parse(init.body) }), { ok: opts.actionOk ?? true }),
  });
  const fire = async (type: string, e: Record<string, unknown>) => {
    let done: unknown;
    handlers[type]!({ ...e, waitUntil: (p: unknown) => (done = p) });
    await done;
  };
  const click = (action: string, data: unknown) => fire("notificationclick", { action, notification: { data, close: () => {} } });
  return { fire, click, shown, opened, messages, requests };
}

describe("معالجات الـ service worker", () => {
  const data = { sessionId: "s1", token: "t", failed: "Failed", title: "Codex" };

  it("كل رسالة تعرض إشعار، حتى لو محتواها غير مفهوم", async () => {
    const w = await runWorker();
    await w.fire("push", { data: { json: () => ({ title: "Codex", body: "x", tag: "k" }) } });
    await w.fire("push", { data: { json: () => { throw new Error("bad"); } } });
    expect(w.shown.map((s) => s.title)).toEqual(["Codex", "SeeWork"]);
  });
  it("الزر يرسل القرار بدون فتح التطبيق، وفشله يبيّن للمستخدم", async () => {
    const ok = await runWorker();
    await ok.click("approve", data);
    await ok.click("reject", data);
    expect(ok.requests).toEqual([{ url: "/api/push-action", body: { token: "t", approve: true } }, { url: "/api/push-action", body: { token: "t", approve: false } }]);
    expect(ok.opened).toEqual([]);
    expect(ok.shown).toEqual([]);
    const bad = await runWorker({ actionOk: false });
    await bad.click("approve", data);
    expect(bad.shown[0]).toMatchObject({ title: "Codex", options: { body: "Failed" } });
  });
  it("الضغط على الإشعار نفسه يفتح المحادثة وما يوافق على شي", async () => {
    const closed = await runWorker();
    await closed.click("", data);
    expect(closed.opened).toEqual(["/?session=s1"]);
    const open = await runWorker({ windows: [{ visibilityState: "hidden" }] });
    await open.click("", data);
    expect(open.messages).toEqual([{ type: "OPEN_SESSION", sessionId: "s1" }]);
    expect([...closed.requests, ...open.requests]).toEqual([]);
  });
});

describe("إعداد إشعارات الجوال", () => {
  afterEach(() => void (pushStore.info = null));
  const html = (support: PushSupport) => renderToStaticMarkup(createElement(PhonePushSection, { connected: true, send: () => true, support }));

  it("مطفّي ومقفول لين يرد الخادم", () => {
    expect(html("ok")).toMatch(/<input type="checkbox" disabled=""\/>/);
    pushStore.handle({ type: "push-info", publicKey: "k", subscribed: false, actions: false });
    expect(html("ok")).toMatch(/<input type="checkbox"\/>/);
  });
  it("iPhone من المتصفح: يشرح الإضافة للشاشة الرئيسية بدل المفتاح", () => {
    expect(html("ios-install")).toContain("إلى الشاشة الرئيسية");
    expect(html("ios-install")).not.toContain("checkbox");
    expect(html("unsupported")).not.toContain("checkbox");
  });
});
