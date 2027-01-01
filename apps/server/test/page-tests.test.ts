import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { remoteAllowed, type BrowserState, type PageTestDraft, type ServerEvent } from "@seework/shared";
import { findBrowser } from "../src/agentPreview.js";
import { deletePageTest, keepResult, readPageTests, runningPageTest, runPageTest, runPageTests, savePageTest } from "../src/pageTests.js";
import { pageTestTool } from "../src/pageTestTool.js";
import { BrowserManager } from "../src/sessionBrowser.js";

/** اختبارات المتصفح المحفوظة: الحفظ، ثم التسجيل والإعادة بمتصفح حقيقي */
const S = "proj-1";
const D = "C:/p";
let data = "";
const before = process.env.SEEWORK_DATA_DIR;
beforeEach(() => {
  data = mkdtempSync(path.join(os.tmpdir(), "seework-tests-"));
  process.env.SEEWORK_DATA_DIR = data;
  dirs.push(data);
});
afterEach(() => {
  process.env.SEEWORK_DATA_DIR = before;
});
// متصفح اللوحة يبقى مفتوحاً بين الاختبارات وملف تعريفه داخل المجلد: الحذف بعد إغلاقه
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));

describe("حفظ الاختبارات", () => {
  const draft = { url: "http://localhost:3000/", steps: [{ action: "click" as const, target: "Save" }] };
  it("الاسم مطلوب، والمحلي بس، والتعديل يغيّر الاسم والنصوص ويشيل نتيجة قديمة", () => {
    expect(() => savePageTest(S, D, { name: " ", expect: [] }, draft)).toThrow("اسماً");
    expect(() => savePageTest(S, D, { name: "a", expect: [] })).toThrow("خطوات مسجّلة");
    expect(() => savePageTest(S, D, { name: "a", expect: [] }, { ...draft, url: "https://example.com/" })).toThrow("جهازك");
    expect(() => savePageTest(S, D, { name: "a", expect: [] }, { ...draft, steps: [] })).toThrow("خطوة واحدة");
    const t = savePageTest(S, D, { name: " حفظ \n الملف ", expect: ["تم", "تم", 4] }, draft);
    expect(t).toMatchObject({ name: "حفظ الملف", expect: ["تم"] });
    expect(savePageTest(S, D, { id: t.id, name: "ثاني", expect: [] })).toMatchObject({ name: "ثاني", steps: draft.steps });
    expect(readPageTests("other")).toEqual([]);
    deletePageTest(S, D, t.id);
    expect(readPageTests(S)).toEqual([]);
    expect(() => deletePageTest(S, D, t.id)).toThrow("غير موجود");
    expect(remoteAllowed({ type: "page-test-run", sessionId: "s" })).toBe(false);
  });
});

// أماكن ثابتة: الضغط بالإحداثيات، والخطوط تختلف بين الأجهزة
const PAGE = `<!doctype html><title>Shop</title><style>button,input{position:absolute;left:10px;width:200px;height:40px}</style>
<button style="top:10px" onclick="document.querySelector('form').hidden=false">Start</button>
<form hidden onsubmit="event.preventDefault();document.querySelector('#out').textContent='Welcome '+document.querySelector('[name=n]').value">
<input style="top:100px" autocomplete="section-login One-Time-Code" placeholder="Secret"><label>Your name <input style="top:200px" name="n"></label><button style="top:300px">Send</button></form><p id="out" style="position:absolute;top:400px"></p>`;

it("نتيجة تشغيل ما تنحط على اختبار تغيّر وش يتأكد منه", () => {
  const t = savePageTest(S, D, { name: "a", expect: ["Before"] }, { url: "http://localhost:3000/", steps: [] });
  const result = { at: 1, ok: true, messages: [], ms: 1 };
  savePageTest(S, D, { id: t.id, name: "b", expect: ["Before"] });
  expect(keepResult(S, D, t, result)).toMatchObject({ name: "b", last: result });
  savePageTest(S, D, { id: t.id, name: "b", expect: ["After"] });
  expect(keepResult(S, D, t, result)).toBeNull();
  expect(readPageTests(S)[0]).not.toHaveProperty("last");
});

describe("أداة الوكيل", () => {
  const emitted: ServerEvent[] = [];
  const s = { id: "s", memory: { scope: S, dir: D }, emit: (e: ServerEvent) => void emitted.push(e) } as never;
  const run = (args: Record<string, unknown>, approved = true) => pageTestTool(s, args, new AbortController().signal, async () => ({ approved, ...(approved ? {} : { reason: "no" }) }));
  it("تحفظ بموافقة المستخدم على الخطوات بس، والمحلي بس، وبدون اسم مكرر", async () => {
    const save = { action: "save", name: "Login", url: "http://localhost:3000/", steps: [{ action: "click", target: "Go" }], expect: ["Hi"] };
    expect((await run({ action: "list" })).text).toContain("no saved");
    expect(await run(save, false)).toMatchObject({ isError: true, text: expect.stringContaining("did not approve") });
    expect(await run({ ...save, url: "https://example.com" })).toMatchObject({ isError: true });
    expect(await run({ ...save, steps: [{ action: "fly" }] })).toMatchObject({ isError: true });
    expect(readPageTests(S)).toEqual([]);
    expect(await run(save)).toMatchObject({ isError: false, text: expect.stringContaining('click "Go"') });
    expect(emitted).toMatchObject([{ type: "page-tests", tests: [{ name: "Login" }] }]);
    expect((await run({ ...save, name: "login" })).text).toContain("exists already");
    expect((await run({ action: "list" })).text).toContain('"Login" (http://localhost:3000/): 1 step(s), expects "Hi"');
    expect((await run({ action: "run", name: "nope" })).text).toContain('There are: "Login"');
  });
});

describe.skipIf(!findBrowser())("بمتصفح حقيقي", () => {
  let broken = false;
  const server = http.createServer((_q, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(broken ? PAGE.replace("Welcome ", "Oops ") : PAGE));
  let state: BrowserState | null | undefined;
  let draft: PageTestDraft | null = null;
  const b = new BrowserManager({ emit: (e: ServerEvent) => {
    if (e.type === "browser-state") state = e.state;
    if (e.type === "page-test-draft") draft = e.draft;
  } });
  const url = () => `http://localhost:${(server.address() as AddressInfo).port}/`;
  beforeAll(() => new Promise<void>((r) => server.listen(0, "127.0.0.1", r)));
  afterAll(async () => {
    await b.closeAll();
    server.closeAllConnections();
    server.close();
  });

  it("يسجّل ضغط المستخدم وكتابته بأسماء العناصر، وكلمة المرور ما تنحفظ، والإعادة تنجح وتفشل بسببها", async () => {
    await b.open("s", { url: url(), width: 800, height: 600, scale: 1, mobile: false });
    await vi.waitFor(() => expect(state).toMatchObject({ title: "Shop", loading: false }), { timeout: 20_000 });
    b.recordStart("s");
    expect(b.recording("s")).toMatchObject({ on: true, steps: [] });
    // بدون انتظار بين الأحداث، مثل الواجهة: الترتيب يبقى
    const all: Promise<void>[] = [];
    const click = (x: number, y: number) => {
      for (const event of ["down", "up"] as const) all.push(b.act("s", { kind: "mouse", event, x, y, button: "left", clicks: 1, mods: 0, held: event === "down" }));
    };
    const key = (k: string, text?: string) => {
      for (const event of ["down", "up"] as const) all.push(b.act("s", { kind: "key", event, key: k, code: k, keyCode: k === "Enter" ? 13 : 0, mods: 0, ...(text && event === "down" ? { text } : {}) }));
    };
    click(50, 30);
    await Promise.all(all);
    click(60, 120);
    key("x", "x");
    click(60, 220);
    all.push(b.act("s", { kind: "text", text: "Sara" }));
    click(60, 320);
    await Promise.all(all);
    key("Tab");
    await Promise.all(all);
    // ضغطتان على «إنهاء»: نفس النتيجة
    const [done, again] = (await Promise.all([b.recordStop("s"), b.recordStop("s")])) as [PageTestDraft, PageTestDraft];
    expect(again).toEqual(done);
    expect(done.steps).toEqual([{ action: "click", target: "Start" }, { action: "click", target: "Secret" }, { action: "type", target: "Your name", text: "Sara" }, { action: "click", target: "Send" }, { action: "press", text: "Tab" }]);
    expect(done).toMatchObject({ on: false, skipped: ["password"] });
    expect(b.recording("s")).toBeNull();
    expect(draft!.steps).toHaveLength(5);
    expect(JSON.stringify(done)).not.toContain('"x"');

    const t = savePageTest(S, D, { name: "ترحيب", expect: ["Welcome Sara"] }, done);
    const seen: (string | undefined)[] = [];
    const images: number[] = [];
    await runPageTests(S, D, undefined, (d) => {
      seen.push(runningPageTest(S));
      if (d) images.push(d.image?.length ?? 0);
    });
    expect(seen).toEqual([t.id, t.id, undefined]);
    expect(images[0]).toBeGreaterThan(1000);
    expect(readPageTests(S)[0]!.last).toMatchObject({ ok: true });
    broken = true;
    await runPageTests(S, D, [t.id], () => {});
    expect(readPageTests(S)[0]!.last).toMatchObject({ ok: false, step: 5, error: expect.stringContaining("Welcome Sara") });
    broken = false;
    await expect(runPageTests(S, D, ["nope"], () => {})).rejects.toThrow("لا توجد اختبارات");
  }, 90_000);

  it("خادم مقفول: يفشل بسبب واضح", async () => {
    const r = await runPageTest({ url: "http://127.0.0.1:1/", steps: [], expect: ["x"] });
    expect(r).toMatchObject({ result: { ok: false, error: expect.stringContaining("Could not open") } });
  }, 60_000);
});
