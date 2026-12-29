import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserState, ServerEvent } from "@seework/shared";
import { findBrowser } from "../src/agentPreview.js";
import { callSeeWorkTool, seeworkToolsFor } from "../src/seeworkTools.js";
import { Session } from "../src/session.js";
import { BrowserManager } from "../src/sessionBrowser.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

/** أداة browser_page: الوكيل يستخدم الصفحة اللي قدام المستخدم */

const PAGE = `<!doctype html><title>shop</title><label>Name <input id=n></label><button onclick="out.textContent='Hi '+n.value">Send</button>
<button onclick="out.textContent=confirm('Sure?')?'deleted':'kept'">Delete</button><a href="https://example.com/x">Docs</a><button onclick="for(;;);">Hang</button><p id=out></p>
<script>console.error('no price');fetch('/fail')</script>`;

const MOUSE_PAGE = `<!doctype html><title>mouse</title><style>body{margin:0;height:3000px}</style><p id=out>-</p><div id=card draggable=true style="width:80px">Task</div><div id=done style="width:200px;height:60px;background:#eee">Done</div>
<script>document.onclick=(e)=>{out.textContent+=" | point "+e.pageX+","+e.pageY};card.ondragstart=(e)=>e.dataTransfer.setData("text/plain","one");done.ondragover=(e)=>e.preventDefault();done.ondrop=(e)=>{e.preventDefault();out.textContent+=" | dropped "+e.dataTransfer.getData("text/plain")};onscroll=()=>{document.title="y "+Math.round(scrollY)}</script>`;

/** أبعاد JPEG من مقطع SOF */
function size(data: string) {
  const j = Buffer.from(data, "base64");
  let i = 2;
  while (j[i + 1]! < 0xc0 || j[i + 1]! > 0xc3) i += 2 + j.readUInt16BE(i + 2);
  return [j.readUInt16BE(i + 7), j.readUInt16BE(i + 5)];
}

describe.skipIf(!findBrowser())("browser_page", () => {
  let web: Server;
  let base = "";
  let dir = "";
  let s: Session;
  let b: BrowserManager;
  let events: ServerEvent[];
  beforeAll(async () => {
    web = createServer((req, res) => (req.url === "/fail" ? res.writeHead(500).end("no table") : res.writeHead(200, { "content-type": "text/html" }).end(req.url === "/mouse" ? MOUSE_PAGE : PAGE)));
    await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    web.closeAllConnections();
    web.close();
  });
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "seework-ab-"));
    events = [];
  });
  afterEach(async () => {
    await b.closeAll();
    await s.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  function setup(approvalMode: "ask" | "partial" | "full" = "full") {
    s = new Session(dir, (e) => events.push(e), "claude-code", new FakeAdapter(), { store: new SessionStore(path.join(dir, "sessions")), approvalMode, workspace: { mode: "direct", originalDir: dir, git: false } });
    b = new BrowserManager({ emit: (e) => events.push(e) });
    s.browser = b;
  }
  const call = (args: unknown) => callSeeWorkTool(s, "browser_page", args, new AbortController().signal);
  const states = () => events.flatMap((e) => (e.type === "browser-state" && e.state ? [e.state] : []));
  const cards = () => events.filter((e): e is Extract<ServerEvent, { type: "tool-request" }> => e.type === "tool-request");

  it("تنعرض بس لما الخادم يعطي المتصفح", () => {
    setup();
    expect(seeworkToolsFor(s)!.tools.map((t) => t.name)).toContain("browser_page");
    s.browser = null;
    expect(seeworkToolsFor(s)!.tools.map((t) => t.name)).not.toContain("browser_page");
  });

  it("يفتح ويضغط ويكتب، والصفحة تبقى بين الطلبات ويشوفها المستخدم", async () => {
    setup();
    expect((await call({})).text).toContain("Pass url");
    expect((await call({ url: "file:///C:/x" })).text).toContain("Only http and https");
    const first = await call({ url: base });
    expect(first.isError, first.text).toBe(false);
    expect(first.images![0]!.mimeType).toBe("image/jpeg");
    expect(first.text).toContain("error: no price");
    expect(first.text).toMatch(/request GET .*\/fail: 500 no table/);
    expect(states()[0]).toMatchObject({ agent: true });
    expect(states().at(-1)!.agent).toBeUndefined();
    expect(size(first.images![0]!.data)).toEqual([1280, 800]);
    // المستخدم فتح اللوحة وكتب، والوكيل يكمّل على نفس الصفحة
    await b.view(s.id, true);
    await b.act(s.id, { kind: "resize", width: 500, height: 700, scale: 1, mobile: false });
    const typed = await call({ steps: [{ action: "type", target: "Name", text: "Sara" }] });
    expect(typed.text).toContain("All 1 step(s) done.");
    expect(typed.text).toContain("at 500x700");
    const sent = await call({ steps: [{ action: "click", target: "Send" }, { action: "wait_for", text: "Hi Sara" }] });
    expect(sent.text).toContain("All 2 step(s) done.");
    expect(sent.text).toContain("Hi Sara");
    const failed = await call({ steps: [{ action: "click", target: "Docs" }] });
    expect(failed.text).toContain("tried to open https://example.com/x");
    // الصورة بكثافة 1 مهما كانت كثافة المتصفح
    expect(size(sent.images![0]!.data)).toEqual([500, 700]);
  }, 60_000);

  it("ماوس الوكيل في اللوحة: النقطة على بكسلات الصورة حتى لو كثافة شاشة المستخدم أعلى، والسحب والتمرير", async () => {
    setup();
    await b.open(s.id, { url: `${base}/mouse`, width: 600, height: 500, scale: 2, mobile: false });
    const r = await call({ steps: [{ action: "click", x: 440, y: 30 }, { action: "drag", target: "Task", to: "css=#done" }, { action: "scroll", direction: "down", amount: 200 }] });
    expect(r.text).toContain("All 3 step(s) done.");
    expect(size(r.images![0]!.data)).toEqual([600, 500]);
    expect(r.text).toContain("point 440,30");
    expect(r.text).toContain("dropped one");
    expect(r.text).toContain('("y 200")');
    // المستخدم يقدر يضغط بعدها: ما بقى زر مضغوط ولا سحب معترض
    for (const event of ["down", "up"] as const) await b.act(s.id, { kind: "mouse", event, x: 100, y: 300, button: "left", clicks: 1, mods: 0, held: event === "down" });
    expect((await call({})).text).toContain("point 100,500");
  }, 60_000);

  it("رسالة الصفحة: للوكيل وهو يشتغل، وللمستخدم بعدها", async () => {
    setup();
    await call({ url: base });
    expect((await call({ steps: [{ action: "click", target: "Delete" }] })).text).toMatch(/confirm dialog dismissed: Sure\?[\s\S]*kept/);
    expect((await call({ steps: [{ action: "click", target: "Delete", accept_dialog: true }] })).text).toContain("deleted");
    expect(states().some((x: BrowserState) => x.dialog)).toBe(false);
    void b.act(s.id, { kind: "key", event: "down", key: "Enter", code: "Enter", keyCode: 13, mods: 0, text: "\r" }).catch(() => {});
    await vi.waitFor(() => expect(states().at(-1)!.dialog).toMatchObject({ message: "Sure?" }), { timeout: 5000 });
    expect((await call({})).text).toContain("the user has to answer");
    await b.act(s.id, { kind: "dialog", accept: false });
  }, 60_000);

  it("الموافقة: كل مرة مع «يسأل دائماً»، ومرة لكل عنوان مع الجزئي، والقراءة بدون سؤال", async () => {
    setup("partial");
    await call({ url: base });
    expect(cards()).toHaveLength(0);
    const steps = [{ action: "type", target: "Name", text: "x" }];
    const first = call({ steps });
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]!.request).toMatchObject({ tool: "PreviewSteps", input: { steps: ['1. type "x" into "Name"'] } });
    expect(String(cards()[0]!.request.input.description)).toContain("browser panel of this chat");
    s.approve(cards()[0]!.request.id);
    expect((await first).text).toContain("All 1 step(s) done.");
    expect((await call({ steps })).isError).toBe(false);
    expect(cards()).toHaveLength(1);
    // متصفح اللقطات موافقته لحالها
    expect(s.previewOrigins.size).toBe(0);
    s.approvalMode = "ask";
    const again = call({ steps });
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    s.reject(cards()[1]!.request.id);
    expect((await again).text).toContain("did not approve");
  }, 60_000);

  it("الموقع الخارجي: ما ينفتح للوكيل ولا يقراه إلا بموافقة، ومرة لكل موقع مع الجزئي", async () => {
    setup("partial");
    const no = call({ url: "https://outside.invalid/a" });
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]!.request).toMatchObject({ tool: "BrowserSite", input: { url: "https://outside.invalid/a" } });
    s.reject(cards()[0]!.request.id);
    expect((await no).text).toContain("did not approve opening outside.invalid");
    expect(b.address(s.id)).toBeNull();
    // المستخدم فتحه بنفسه: القراءة لها بطاقتها
    await b.open(s.id, { url: "https://outside.invalid/a", width: 800, height: 600, scale: 1, mobile: false });
    const read = call({});
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    s.approve(cards()[1]!.request.id);
    expect((await read).text).toContain("Could not open https://outside.invalid/a");
    await call({ url: "https://www.outside.invalid/b" });
    expect(cards()).toHaveLength(2);
    // موافقة موقع ما تفتح غيره
    const other = call({ url: "https://other.invalid" });
    await vi.waitFor(() => expect(cards()).toHaveLength(3));
    s.reject(cards()[2]!.request.id);
    await other;
  }, 60_000);

  it("الإلغاء يطلع من صفحة معلّقة، والمتصفح يقدر ينقفل", async () => {
    setup();
    await call({ url: base });
    const ac = new AbortController();
    const hung = callSeeWorkTool(s, "browser_page", { steps: [{ action: "click", target: "Hang" }] }, ac.signal);
    setTimeout(() => ac.abort(), 1500);
    expect(await hung).toMatchObject({ isError: true });
    await b.close(s.id);
    expect(b.address(s.id)).toBeNull();
  }, 60_000);
});
