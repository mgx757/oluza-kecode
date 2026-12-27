import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ServerEvent } from "@seework/shared";
import { findBrowser } from "../src/agentPreview.js";
import { MAX_STEPS, parseSteps, stepText } from "../src/agentPreviewSteps.js";
import { callSeeWorkTool } from "../src/seeworkTools.js";
import { Logger, setLogger } from "../src/log.js";
import { startServer } from "../src/server.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

describe("خطوات المعاينة: التحقق", () => {
  it("يقبل الصحيح ويرفض الناقص مع رقم الخطوة", () => {
    expect(parseSteps([{ action: "click", target: " Save ", text: "x", accept_dialog: true }, { action: "type", target: "Name", text: "" }])).toEqual([
      { action: "click", target: "Save", acceptDialog: true },
      { action: "type", target: "Name", text: "" },
    ]);
    for (const [bad, why] of [
      [[], "non-empty"], ["x", "non-empty"], [[{ action: "hover", target: "x" }], "Step 1: action"], [[{ action: "click", target: "a" }, { action: "click" }], "Step 2: click needs a target"],
      [[{ action: "type", target: "a" }], "needs text"], [[{ action: "press", text: "F5" }], "press supports"], [[{ action: "wait_for", text: " " }], "needs text"],
      [[{ action: "click", target: "a".repeat(301) }], "too long"], [Array.from({ length: MAX_STEPS + 1 }, () => ({ action: "press", text: "Tab" })), "Up to"],
    ] as const) expect(parseSteps(bad), JSON.stringify(bad).slice(0, 80)).toContain(why);
    expect(stepText({ action: "type", target: "Name", text: "Sara" })).toBe('type "Sara" into "Name"');
  });
});

const PAGE = `<!doctype html><meta charset="utf-8"><title>shop</title>
<form id="f"><label>Name <input id="n" value="old"></label><label for="d">Date</label><input id="d" type="date">
<select aria-label="Size"><option value="s">Small</option><option value="l">Large</option></select>
<button>Send</button></form>
<button id="late" hidden>Late</button><button disabled>Off</button><div style="position:relative;width:90px"><button id="cov">Covered</button><div id="veil" style="position:absolute;inset:0"></div></div>
<button class="r">Row</button><button class="r">Row</button><button onclick="document.getElementById('out').textContent='confirm '+confirm('Sure?')">Delete</button>
<div id="card">Plain card</div><a href="/next">Next page</a><a href="OTHER">Other app</a><p id="out"></p>
<script>const out=document.getElementById("out");f.onsubmit=(e)=>{e.preventDefault();out.textContent="Hello "+n.value+" "+d.value+" "+document.querySelector("select").value};
document.getElementById("card").addEventListener("click",()=>{out.textContent="card clicked"});setTimeout(()=>{late.hidden=false},700);late.onclick=()=>{out.textContent="late ok"}</script>`;

describe.skipIf(!findBrowser())("خطوات المعاينة بمتصفح حقيقي", () => {
  let web: Server;
  let other: Server;
  let base: string;
  let dirs: string[];
  let open: Session[];
  const listen = (html: (url: string) => string) => new Promise<Server>((r) => {
    const s = createServer((req, res) => res.writeHead(200, { "content-type": "text/html" }).end(html(req.url ?? "/")));
    s.listen(0, "127.0.0.1", () => r(s));
  });
  const at = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  beforeAll(async () => {
    other = await listen(() => "<title>other</title><button>Danger</button>");
    web = await listen((u) => (u === "/next" ? "<title>next</title><input aria-label='City' onkeydown=\"if(event.key==='Enter')document.title='city '+this.value\">" : PAGE.replace("OTHER", at(other))));
    base = at(web);
  });
  afterAll(() => {
    web.close();
    other.close();
  });
  beforeEach(() => {
    dirs = ["data", "proj", "log"].map((n) => mkdtempSync(path.join(os.tmpdir(), `seework-steps-${n}-`)));
    process.env.SEEWORK_DATA_DIR = dirs[0];
    setLogger(new Logger({ dir: dirs[2]!, level: "debug", console: false }));
    open = [];
  });
  afterEach(async () => {
    for (const s of open) await s.close();
    setLogger(null);
    // أبناء المتصفح يمسكون ملف التعريف لحظات بعد القتل (ويندوز)، وrmSync ما يعيد مع EPERM
    const end = Date.now() + 8_000;
    for (const d of dirs) {
      for (;;) {
        try {
          rmSync(d, { recursive: true, force: true });
          break;
        } catch (err) {
          if (Date.now() > end) throw err;
          await new Promise((r) => setTimeout(r, 200));
        }
      }
    }
  });
  function setup(approvalMode: "ask" | "partial" | "full" = "full") {
    const events: ServerEvent[] = [];
    const s = new Session(dirs[1]!, (e) => events.push(e), "claude-code", new FakeAdapter(), {
      store: new SessionStore(path.join(dirs[0]!, "sessions")), approvalMode, workspace: { mode: "direct", originalDir: dirs[1]!, git: false },
    });
    open.push(s);
    const cards = () => events.filter((e): e is Extract<ServerEvent, { type: "tool-request" }> => e.type === "tool-request");
    const shot = (steps: unknown, url = base, extra = {}) => callSeeWorkTool(s, "preview_screenshot", { url, steps, ...extra }, new AbortController().signal);
    return { s, cards, shot };
  }
  async function until(cond: () => boolean) {
    const end = Date.now() + 10_000;
    while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(cond()).toBe(true);
  }

  it("يعبّي نموذجاً ويرسله، وينتقل لصفحة ويضغط Enter", async () => {
    const { shot } = setup();
    const form = await shot([
      { action: "type", target: "Name", text: "سارة" },
      { action: "type", target: "Date", text: "2026-12-23" },
      { action: "select", target: "Size", text: "Large" },
      { action: "click", target: "Send" },
      { action: "wait_for", text: "Hello سارة 2026-12-23 l" },
      { action: "click", target: "Late" },
      { action: "wait_for", text: "late ok" },
      { action: "click", target: "Plain card" },
      { action: "wait_for", text: "card clicked" },
    ]);
    expect(form.text).toMatch(/^All 9 step\(s\) done\.\nScreenshot of http/);
    expect(form.images).toHaveLength(1);
    expect(form.text).toMatch(/Text on the page now:\n[\s\S]*card clicked$/);
    const next = await shot([{ action: "click", target: "Next page" }, { action: "type", target: "css=input", text: "Riyadh" }, { action: "press", text: "Enter" }], base, { device: "mobile" });
    expect(next.text).toContain('/next ("city Riyadh")');
  }, 60_000);

  it("الفشل يوقف ويوضح السبب مع لقطة: معطّل ومغطى وغامض ومو موجود", async () => {
    const { shot } = setup();
    const results = [];
    for (const target of ["Off", "Covered", "Row", "Nope"]) results.push(await shot([{ action: "click", target }, { action: "click", target: "Send" }]));
    const [off, covered, row, nope] = results;
    expect(off!.text).toMatch(/^Step 1 of 2 \(click "Off"\) failed: it is disabled\./);
    expect(covered!.text).toContain('it is covered by <div id="veil">');
    expect(row!.text).toContain("2 elements are named like this");
    expect(nope!.text).toMatch(/nothing visible on the page matches it\. Visible controls: .*"send"/);
    for (const r of results) expect(r.images).toHaveLength(1);
  }, 90_000);

  it("confirm ينرفض إلا لو طلبت الخطوة قبوله، والخطوات ما تكمل في عنوان ثاني", async () => {
    const { shot } = setup();
    const no = await shot([{ action: "click", target: "Delete" }, { action: "wait_for", text: "confirm false" }]);
    expect(no.text).toMatch(/^All 2/);
    expect(no.text).toContain("confirm dialog dismissed: Sure?");
    expect((await shot([{ action: "click", target: "Delete", accept_dialog: true }, { action: "wait_for", text: "confirm true" }])).text).toMatch(/^All 2/);
    const left = await shot([{ action: "click", target: "Other app" }, { action: "click", target: "Danger" }]);
    expect(left.text).toContain(`Step 2 of 2 (click "Danger") failed: the page left ${base} and is now at ${at(other)}`);
  }, 60_000);

  it("متصفح المعاينة ما يتصل بخادم SeeWork حتى بالرمز الصحيح: الوكيل ما يوافق على طلباته بنفسه", async () => {
    const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [] });
    const page = await listen(() => `<button onclick="const w=new WebSocket('ws://127.0.0.1:${h.port}',['${WS_PROTOCOL}','${WS_TOKEN_PREFIX}${h.token}']);w.onopen=()=>{out.textContent='ws open'};w.onerror=()=>{out.textContent='ws refused'}">Connect</button><p id="out"></p>`);
    try {
      const r = await setup().shot([{ action: "click", target: "Connect" }, { action: "wait_for", text: "ws " }], at(page));
      expect(r.text).toContain("ws refused");
      expect(r.text).not.toContain(h.token);
    } finally {
      page.close();
      await h.stop();
    }
  }, 60_000);

  it("الموافقة: «يسأل دائماً» كل مرة، و«وصول جزئي» مرة لكل عنوان، والرفض ما يفتح المتصفح", async () => {
    const steps = [{ action: "press", text: "Tab" }];
    const ask = setup("ask");
    for (let i = 1; i <= 2; i++) {
      const r = ask.shot(steps);
      await until(() => ask.cards().length === i);
      expect(ask.cards()[i - 1]!.request).toMatchObject({ tool: "PreviewSteps", input: { url: base, steps: ["1. press Tab"] } });
      expect(JSON.stringify(ask.cards()[i - 1]!.request)).not.toContain("also covers");
      ask.s.reject(ask.cards()[i - 1]!.request.id);
      expect(await r).toMatchObject({ isError: true, text: expect.stringContaining("did not approve") });
    }
    const part = setup("partial");
    const first = part.shot(steps);
    await until(() => part.cards().length === 1);
    expect(JSON.stringify(part.cards()[0]!.request)).toContain("also covers later steps on this address");
    part.s.approve(part.cards()[0]!.request.id);
    expect((await first).text).toMatch(/^All 1/);
    expect((await part.shot(steps)).text).toMatch(/^All 1/);
    expect(part.cards()).toHaveLength(1);
    const second = part.shot(steps, at(other));
    await until(() => part.cards().length === 2);
    part.s.reject(part.cards()[1]!.request.id);
    expect((await second).isError).toBe(true);
  }, 60_000);
});
