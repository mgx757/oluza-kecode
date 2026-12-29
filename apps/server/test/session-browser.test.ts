import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkBrowserCommand, type BrowserAct, type BrowserConsoleEntry, type BrowserRequest, type BrowserState, type ServerEvent } from "@seework/shared";
import { findBrowser } from "../src/agentPreview.js";
import { settleReaps } from "../src/procs.js";
import { BrowserManager, looksLikeAddress, normalizeAddress, searchUrl, siteOf } from "../src/sessionBrowser.js";

/** المتصفح المدمج بـ Chrome أو Edge الحقيقي على خادم محلي */

const PAGES: Record<string, string> = {
  "/": `<title>Home</title><style>*{margin:0}body{height:3000px}a,button,input{position:absolute;left:0;width:200px;height:40px}</style>
    <input id=i style="top:0"><button style="top:50px" onclick="document.title='clicked '+i.value">b</button>
    <a style="top:100px" href="/two">two</a><a style="top:150px" href="https://outside.invalid/x">out</a><a style="top:200px" target=_blank href="/two">new</a>
    <button style="top:250px" onclick="document.title=confirm('Sure?')?'yes':'no'">c</button><a style="top:300px" href="/go">redirect</a>
    <script>addEventListener('scroll',()=>document.title=scrollY?'scrolled':'top');i.onkeydown=e=>{if(e.key==='Enter')document.title='enter '+i.value}</script>`,
  "/two": "<title>Two</title>two",
  "/pick": `<title>Pick</title><style>*{margin:0}main>*{position:absolute;left:0;width:200px;height:40px}</style><main>
    <button class="save big" style="top:0" onclick="document.title='clicked'">Save  it</button><button data-testid=cancel style="top:50px">No</button>
    <input type=password value="hunter2" style="top:100px"><div id=host style="top:150px"></div></main>
    <script>host.attachShadow({mode:'open'}).innerHTML='<b style="display:block;height:40px">in</b>';
    document.querySelector('.save')['__reactFiber$x']={type:'button',return:{type:function SaveButton(){},_debugSource:{fileName:'src/Form.tsx',lineNumber:42},return:{type:function Form(){},return:null}}}</script>`,
  "/bad": "<title>Bad</title><script>console.log('hi',{a:1});fetch('/fail');null.x</script>",
};

describe.skipIf(!findBrowser())("المتصفح المدمج", () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/go") return res.writeHead(302, { location: "https://outside.invalid/away" }).end();
    if (req.url === "/fail") return res.writeHead(500, { "content-type": "application/json" }).end('{"error":"no table"}');
    res.writeHead(200, { "content-type": "text/html" }).end(PAGES[req.url!] ?? "<title>404</title>");
  });
  let base = "";
  let state: BrowserState | null | undefined;
  let frames = 0;
  let frame = "";
  const picked: Extract<ServerEvent, { type: "browser-element" }>[] = [];
  let log = { console: [] as BrowserConsoleEntry[], requests: [] as BrowserRequest[] };
  const b = new BrowserManager({
    emit: (e: ServerEvent) => {
      if (e.type === "browser-state") state = e.state;
      if (e.type === "browser-element") picked.push(e);
      if (e.type === "browser-log") {
        const next = e.reset ? { console: [], requests: [] } : log;
        const put = <T extends { id: string }>(a: T[], b: T[]) => [...a.filter((x) => !b.some((y) => y.id === x.id)), ...b];
        log = { console: put<BrowserConsoleEntry>(next.console, e.console), requests: put<BrowserRequest>(next.requests, e.requests) };
      }
      if (e.type === "browser-frame") {
        frames++;
        frame = e.data;
      }
    },
  });
  const size = { width: 800, height: 600, scale: 2, mobile: false };
  const act = (a: BrowserAct) => b.act("s", a);
  const click = async (y: number) => {
    for (const event of ["down", "up"] as const) await act({ kind: "mouse", event, x: 20, y: y + 10, button: "left", clicks: 1, mods: 0, held: event === "down" });
  };
  const until = (s: Partial<BrowserState>) => vi.waitFor(() => expect(state).toMatchObject(s), { timeout: 10_000 });

  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
    await b.open("s", { url: base, ...size });
    await until({ title: "Home", loading: false });
  }, 40_000);
  afterAll(async () => {
    await b.closeAll();
    server.closeAllConnections();
    server.close();
  });

  it("يبث صورة بكثافة الشاشة", async () => {
    await vi.waitFor(() => expect(frames).toBeGreaterThan(0), { timeout: 5000 });
    const jpeg = Buffer.from(frame, "base64");
    // أبعاد الصورة من مقطع SOF
    let i = 2;
    while (jpeg[i + 1]! < 0xc0 || jpeg[i + 1]! > 0xc3) i += 2 + jpeg.readUInt16BE(i + 2);
    expect([jpeg.readUInt16BE(i + 7), jpeg.readUInt16BE(i + 5)]).toEqual([1600, 1200]);
  });

  it("كتابة وضغط وتمرير", async () => {
    await click(0);
    await act({ kind: "text", text: "مرحبا" });
    await click(50);
    await until({ title: "clicked مرحبا" });
    await click(0);
    await act({ kind: "key", event: "down", key: "Enter", code: "Enter", keyCode: 13, mods: 0, text: "\r" });
    await until({ title: "enter مرحبا" });
    await act({ kind: "wheel", x: 400, y: 300, dx: 0, dy: 200, mods: 0 });
    await until({ title: "scrolled" });
    // نرجع فوق قبل التحديث: المتصفح يرجّع مكان التمرير بعده
    await act({ kind: "wheel", x: 400, y: 300, dx: 0, dy: -2000, mods: 0 });
    await until({ title: "top" });
    await act({ kind: "reload" });
    await until({ title: "Home", loading: false });
  });

  it("تحديد عنصر: يوصف العنصر والمكوّن وملفه، وما تنضغط الصفحة ولا تنقرأ قيمة الخانة", async () => {
    await b.open("s", { url: `${base}/pick`, ...size });
    await until({ title: "Pick", loading: false });
    const at = async (y: number, pick = true) => {
      await act({ kind: "inspect", x: 20, y, pick });
      return picked.at(-1)!;
    };
    expect(await at(10)).toMatchObject({
      picked: true,
      element: { tag: "button", text: "Save it", selector: "html > body > main > button:nth-of-type(1)", components: ["SaveButton", "Form"], source: "src/Form.tsx:42", box: { x: 0, y: 0, width: 200, height: 40 } },
    });
    expect(picked.at(-1)!.element!.html).toContain('class="save big"');
    expect(picked.at(-1)!.element!.code).toContain(">Save it</button>");
    expect(b.picked("s")).toMatchObject({ url: `${base}/pick`, element: { tag: "button" } });
    expect((await at(60, false))).toMatchObject({ picked: false, element: { selector: 'button[data-testid="cancel"]' } });
    const field = (await at(110)).element!;
    expect(field.tag).toBe("input");
    expect(JSON.stringify(field)).not.toContain("hunter2");
    // العنصر الأب: كوده فيه اللي داخله مرتب، بدون قيمة الخانة ولا السكربت
    await act({ kind: "inspect", x: 700, y: 500, pick: true });
    const whole = picked.at(-1)!.element!.code!;
    expect(whole).toContain('    <button data-testid="cancel" style="top:50px">No</button>\n');
    expect(whole).toContain('<input type="password" style="top:100px">');
    expect(whole).not.toMatch(/hunter2|SaveButton/);
    expect((await at(160)).element).toMatchObject({ tag: "b", text: "in" });
    expect((await at(5000)).element).toBeNull();
    expect(state!.title).toBe("Pick");
    await b.open("s", { url: base, ...size });
    await until({ title: "Home", loading: false });
  });

  it("رسالة الصفحة تنتظر الرد", async () => {
    // التمرير للأعلى ياخذ لحظات: نضغط لين تطلع الرسالة
    await vi.waitFor(
      async () => {
        if (!state!.dialog) void click(250).catch(() => {});
        await new Promise((r) => setTimeout(r, 200));
        expect(state!.dialog).toEqual({ kind: "confirm", message: "Sure?" });
      },
      { timeout: 10_000 },
    );
    await act({ kind: "dialog", accept: true });
    await until({ title: "yes" });
    expect(state!.dialog).toBeUndefined();
  });

  it("التنقل والرجوع، والنافذة الجديدة تنفتح في نفس الصفحة", async () => {
    await click(100);
    await until({ title: "Two", canBack: true, canForward: false });
    // المتصفح يرجّع الصفحة بحالتها، فعنوانها ممكن يكون اللي تغيّر قبل
    await act({ kind: "back" });
    await until({ url: `${base}/`, canForward: true, loading: false });
    await click(200);
    await until({ title: "Two", url: `${base}/two` });
    await act({ kind: "back" });
    await until({ url: `${base}/`, loading: false });
  });

  it("المستخدم يفتح أي موقع، من رابط أو تحويلة أو العنوان؛ وغير http ما ينفتح", async () => {
    await click(150);
    await until({ url: "https://outside.invalid/x", loading: false, error: "net::ERR_FAILED" });
    expect(state!.blocked).toBeUndefined();
    await b.open("s", { url: base, ...size });
    await until({ title: "Home", loading: false });
    await click(300);
    await until({ url: "https://outside.invalid/away" });
    await expect(b.open("s", { url: "file:///C:/x", ...size })).rejects.toThrow("العنوان غير صحيح");
    await expect(b.open("s", { url: "https://me:pass@outside.invalid", ...size })).rejects.toThrow("العنوان غير صحيح");
  });

  it("خادم مقفول يعرض السبب، والجوال يغيّر المقاس", async () => {
    await b.open("s", { url: "localhost:9", ...size, width: 390, height: 700, mobile: true });
    await until({ mobile: true, width: 390, loading: false });
    expect(state!.error).toMatch(/^net::ERR_/);
    await b.open("s", { url: base, ...size });
    await until({ title: "Home", error: undefined, mobile: false });
  });

  it("رسائل الصفحة وطلباتها توصل، وترجع كاملة لنافذة انفتحت من جديد", async () => {
    await b.open("s", { url: `${base}/bad`, ...size });
    const check = () => {
      expect(log.console.map((m) => [m.level, m.text])).toEqual([["log", "hi {a: 1}"], ["error", expect.stringContaining("TypeError: Cannot read properties of null")]]);
      expect(log.console[1]!.at).toBe("/bad:1");
      expect(log.requests.find((r) => r.url.endsWith("/fail"))).toMatchObject({ method: "GET", type: "fetch", status: 500, done: true, body: '{"error":"no table"}' });
    };
    await vi.waitFor(check, { timeout: 5000 });
    log = { console: [], requests: [] };
    await b.view("s", true);
    check();
    await b.open("s", { url: base, ...size });
    await until({ title: "Home", loading: false });
    await vi.waitFor(() => expect(log.console).toEqual([]));
  });

  it("بدون عرض ما يبث، والإقفال ينهيه", async () => {
    await b.view("s", false);
    await new Promise((r) => setTimeout(r, 200));
    const before = frames;
    await act({ kind: "wheel", x: 400, y: 300, dx: 0, dy: 300, mods: 0 });
    await until({ title: "scrolled" });
    expect(frames).toBe(before);
    await b.view("s", true);
    await vi.waitFor(() => expect(frames).toBeGreaterThan(before), { timeout: 5000 });
    await b.close("s");
    expect(state).toBeNull();
    await expect(act({ kind: "reload" })).rejects.toThrow("مقفول");
  });
});

describe.skipIf(!findBrowser())("نافذة حقيقية", () => {
  // نفس مسار النافذة، بدون ما تطلع على شاشة اللي يشغّل الاختبار
  it("دخولها يبقى، والرجوع للوحة يقفل تبويبها، وإقفال التبويب ينهيها", async () => {
    const data = mkdtempSync(path.join(os.tmpdir(), "seework-window-"));
    const old = process.env.SEEWORK_DATA_DIR;
    process.env.SEEWORK_DATA_DIR = data;
    const server = http.createServer((req, res) => {
      const seen = /in=1/.test(req.headers.cookie ?? "");
      res.writeHead(200, { "content-type": "text/html", "set-cookie": "in=1; Max-Age=9999" }).end(`<title>${seen ? "back" : "new"}</title><p>hello</p>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://localhost:${(server.address() as AddressInfo).port}/`;
    const states = new Map<string, BrowserState | null | undefined>();
    let frames = 0;
    const make = () => new BrowserManager({ emit: (e) => { if (e.type === "browser-state") states.set(e.sessionId, e.state); if (e.type === "browser-frame") frames++; }, windowBrowser: async () => ({ kind: "Chrome", file: findBrowser()! }), windowFlags: ["--headless=new"] });
    const size = { width: 800, height: 600, scale: 1, mobile: false };
    const until = (id: string, s: Partial<BrowserState>) => vi.waitFor(() => expect(states.get(id)).toMatchObject(s), { timeout: 10_000 });
    let b = make();
    try {
      await Promise.all([b.open("a", { url, ...size, window: true }), b.open("b", { url: `${url}b`, ...size, window: true })]);
      await until("a", { window: "Chrome", loading: false, url });
      await until("b", { window: "Chrome", loading: false, url: `${url}b` });
      expect(frames).toBe(0);
      const page = await b.agent("a", { signal: new AbortController().signal });
      expect(page.text).toBe("hello");
      expect(page.width).toBeGreaterThan(100);
      // بدون window: يبقى في النافذة. false يرجّعه للوحة، والتبويب الثاني ما يتأثر
      await b.open("a", { url, ...size });
      expect(states.get("a")?.window).toBe("Chrome");
      await b.open("a", { url, ...size, window: false });
      await until("a", { loading: false, title: "new" });
      expect(states.get("a")?.window).toBeUndefined();
      expect(states.get("b")?.window).toBe("Chrome");
      await b.closeAll();
      expect(states.get("b")).toBeNull();
      // تشغيل ثاني لـ SeeWork: نفس الملف، فالدخول موجود
      b = make();
      await b.open("a", { url, ...size, window: true });
      await until("a", { title: "back" });
    } finally {
      await b.closeAll();
      server.closeAllConnections();
      server.close();
      if (old === undefined) delete process.env.SEEWORK_DATA_DIR;
      else process.env.SEEWORK_DATA_DIR = old;
      // أبناء المتصفح يمسكون ملف التعريف لحظات بعد ما يطلع، والجهاز المضغوط يطوّلها: بقايا مجلد مؤقت ما تفشّل الاختبار
      await settleReaps();
      try {
        rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {
        /* مؤقت */
      }
    }
  }, 50_000);
});

it("العنوان ينفتح والكلام ينبحث عنه", () => {
  for (const t of ["localhost", "localhost:3000/a", "3000", "google.com", "sub.site.co.uk/x?y=1", "127.0.0.1:80", "192.168.1.5", "[::1]:3000", "myserver:8080", "app.localhost:3000", "https://x", "file:///C:/x"]) expect(looksLikeAddress(t), t).toBe(true);
  for (const t of ["react", "react hooks", "وش أفضل مكتبة", "node.js", "index.html", "what is 1.5?", "me@site.com", "1.5", "c++", "css/js", "12:30"]) expect(looksLikeAddress(t), t).toBe(false);
  expect(searchUrl(" a&b ؟")).toBe("https://www.bing.com/search?q=a%26b%20%D8%9F");
  expect(searchUrl("x", "google")).toBe("https://www.google.com/search?q=x");
  expect(checkBrowserCommand({ type: "browser-open", sessionId: "s", url: "x", width: 1, height: 1, scale: 1, mobile: false, search: "toString" })).not.toBeNull();
});

it("العنوان المختصر والأوامر الغلط", () => {
  expect(normalizeAddress(" 3000/a ")).toBe("http://localhost:3000/a");
  expect(normalizeAddress("localhost:5173")).toBe("http://localhost:5173");
  expect(normalizeAddress("google.com")).toBe("https://google.com");
  expect(normalizeAddress("www.site.co.uk/a?b=1")).toBe("https://www.site.co.uk/a?b=1");
  expect(normalizeAddress("192.168.1.5:3000")).toBe("http://192.168.1.5:3000");
  expect(normalizeAddress("app.localhost:3000")).toBe("http://app.localhost:3000");
  expect(siteOf("https://www.Google.com/a")).toBe("google.com");
  expect(checkBrowserCommand({ type: "browser-act", sessionId: "s", act: { kind: "back" } })).toBeNull();
  for (const act of [null, { kind: "x" }, { kind: "wheel", x: 1, y: Number.NaN, dx: 0, dy: 0, mods: 0 }, { kind: "text", text: 5 }, { kind: "resize", width: 1, height: 1, scale: 1 }])
    expect(checkBrowserCommand({ type: "browser-act", sessionId: "s", act })).not.toBeNull();
});
