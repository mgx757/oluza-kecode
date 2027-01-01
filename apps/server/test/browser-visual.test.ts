import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { checkBrowserCommand, cleanVisualEdit, fourSides, plainText, remoteAllowed, shortSides, targetsKey, toHex, visualValue, type BrowserElement, type BrowserState, type ServerEvent, type VisualEdit } from "@seework/shared";
import { findBrowser } from "../src/agentPreview.js";
import { cssRules, rollback, sameSelector, saveVisual, splitVisual, textSpot, undoVisual, visualTargets, type PageRule } from "../src/browserVisual.js";
import { BrowserManager } from "../src/sessionBrowser.js";

/** المحرر البصري: القيم المقبولة، ومكان الحفظ، والحفظ والتراجع، ثم الدورة كاملة بمتصفح حقيقي */

let root = "";
const put = (rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const el = (text?: string, over: Partial<BrowserElement> = {}): BrowserElement => ({ tag: "button", html: '<button class="btn">', text: text ?? "", selector: "button", components: [], source: "", styles: "", box: { x: 0, y: 0, width: 1, height: 1 }, visual: { styles: {} as never, ...(text ? { text } : {}) }, ...over });

beforeEach(() => void (root = mkdtempSync(path.join(os.tmpdir(), "seework-visual-"))));
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("القيم", () => {
  it("أشكال معروفة بس: ما يقدر شي يطلع من مكان القيمة", () => {
    expect(visualValue("color", "#FF0000")).toBe("#ff0000");
    expect(visualValue("padding", " 8px   16px ")).toBe("8px 16px");
    expect(visualValue("margin", "-4px 0")).toBe("-4px 0");
    for (const [p, v] of [["color", "red;}body{display:none"], ["color", "url(x)"], ["padding", "-1px"], ["padding", "1px 2px 3px 4px 5px"], ["font-size", "8px 9px"], ["font-size", "calc(1px)"], ["font-weight", "bold"], ["margin", ""], ["border-radius", 4]] as const) expect(visualValue(p, v), String(v)).toBeNull();
    expect(cleanVisualEdit({ styles: { color: "#fff", position: "fixed" } })).toBeNull();
    expect(cleanVisualEdit({ styles: {}, text: "x".repeat(201) })).toBeNull();
    expect(checkBrowserCommand({ type: "browser-act", sessionId: "s", act: { kind: "style", edit: { styles: { color: "}" } } } })).not.toBeNull();
    expect(checkBrowserCommand({ type: "browser-act", sessionId: "s", act: { kind: "style", edit: null } })).toBeNull();
    expect(checkBrowserCommand({ type: "browser-visual", sessionId: "s", edit: { styles: { color: "#fff" } } })).toBeNull();
    expect(remoteAllowed({ type: "browser-visual", sessionId: "s", undo: true })).toBe(false);
  });

  it("النص والمسافات والألوان", () => {
    for (const bad of ["<b>", "{x}", "a`b", 'say "hi"', "a\nb", " a", "", "$1"]) expect(plainText(bad), bad).toBe(false);
    expect(plainText("احفظ الآن!")).toBe(true);
    for (const v of ["1px", "1px 2px", "1px 2px 3px", "1px 2px 3px 4px"]) expect(shortSides(fourSides(v))).toBe(v);
    expect([toHex("rgb(255, 0, 10)"), toHex("rgba(0, 0, 0, 0)"), toHex("rgb(1 2 3 / 0.5)"), toHex("lab(1 2 3)")]).toEqual(["#ff000a", null, "#010203", null]);
  });
});

describe("مكان الحفظ", () => {
  const rule = (over: Partial<PageRule> = {}): PageRule => ({ prop: "color", selector: ".btn", count: 3, ...over });
  const where = async (css: string, styles: VisualEdit["styles"], rules: PageRule[] = [rule()]) => {
    put("src/a.css", css);
    return (await visualTargets(root, el(), { styles }, rules))[0]!;
  };

  it("قراءة القواعد: تعليقات ونصوص وتداخل و@media", () => {
    const css = '/* .x { } */ @import "a;b"; .a::before { content: "}"; } @media (min-width: 1px) { .b , .c > d { color: red } } .e { color: red; &:hover { color: blue } }';
    expect(cssRules(css).map((r) => [r.selector, r.nested])).toEqual([[".a::before", false], [".b , .c > d", false], [".e", false], ["&:hover", true]]);
    expect(sameSelector(".b , .c > d")).toBe(sameSelector(".b, .c > d"));
    expect(sameSelector("a:before")).toBe("a::before");
  });

  it("قاعدة وحدة وقيمة صريحة = مكان مؤكد، وغيرها للوكيل بسببه", async () => {
    expect(await where(".x{}\n.btn {\n  color: #111;\n}", { color: "#222222" })).toEqual({ what: "color", file: "src/a.css", line: 3, selector: ".btn", count: 3 });
    expect(await where(".btn { color: var(--ink) }", { color: "#222222" })).toMatchObject({ why: "complex" });
    expect(await where(".btn { color: #111 } @media print { .btn { color: #000 } }", { color: "#222222" })).toMatchObject({ why: "many" });
    expect(await where(".other { color: #111 }", { color: "#222222" })).toMatchObject({ why: "missing" });
    expect(await where(".btn { color: #111 }", { color: "#222222" }, [{ prop: "color", inline: true }])).toMatchObject({ why: "complex" });
    expect(await where(".btn { padding: 1px; padding-left: 9px }", { padding: "4px" }, [rule({ prop: "padding" })])).toMatchObject({ why: "complex" });
    expect(await where(".btn { background: #111 url(x.png) }", { "background-color": "#222222" }, [rule({ prop: "background-color" })])).toMatchObject({ why: "complex" });
    // ‎!important يغلب اللي بعده في نفس القاعدة
    expect(await where(".btn {\n  color: #111 !important;\n  color: #222;\n}", { color: "#333333" })).toMatchObject({ line: 2 });
    expect(await where(".btn { &:hover { color: #111 } }", { color: "#222222" })).toMatchObject({ why: "missing" });
  });

  it("النص: مرة وحدة، أو قرب العنصر، وما ينخلط بجزء من كلمة", () => {
    expect(textSpot("<a>Save</a> Saved", "Save", 1)).toEqual({ from: 3, to: 7 });
    expect(textSpot(`<a>Save</a>${"\n".repeat(20)}<b>Save</b>`, "Save", 21)).toMatchObject({ from: 34 });
    expect(textSpot("<a>Save</a><b>Save</b>", "Save", 1)).toBe("many");
    expect(textSpot("Saved", "Save", 1)).toBeNull();
    expect(textSpot('const label = "Save";', "Save", 1)).toEqual({ from: 15, to: 19 });
    // كود أو جزء من جملة: تبديله يفسد الملف
    expect(textSpot("<button>{42}</button>", "42", 1)).toBeNull();
    expect(textSpot("const f = () => 42 < n", "42", 1)).toBeNull();
    expect(textSpot('title = "Save the file"', "Save", 1)).toBeNull();
  });
});

describe("الحفظ والتراجع", () => {
  const css = ".btn {\r\n  color: #111; /* ink */\r\n  background: white;\r\n  padding: 4px 8px !important;\r\n}\r\n";
  const rules: PageRule[] = [{ prop: "color", selector: ".btn" }, { prop: "background-color", selector: ".btn" }, { prop: "padding", selector: ".btn" }, { prop: "margin" }];
  const edit: VisualEdit = { text: "احفظ الآن", styles: { color: "#222222", "background-color": "#eeeeee", padding: "10px 20px", margin: "3px" } };
  beforeEach(() => {
    put("src/a.css", css);
    put("src/App.tsx", 'export const App = () => <button className="btn">احفظ</button>;\n');
  });

  it("يبدّل القيم بس، ويبقي الباقي كما هو، والتراجع يرجّع الملفات بالحرف", async () => {
    const targets = await visualTargets(root, el("احفظ"), edit, rules);
    expect(targets.map((t) => [t.what, t.file ?? t.why])).toEqual([["text", "src/App.tsx"], ["color", "src/a.css"], ["background-color", "src/a.css"], ["padding", "src/a.css"], ["margin", "missing"]]);
    const { undo } = await saveVisual(root, el("احفظ"), edit, rules, targetsKey(targets));
    expect(read("src/a.css")).toBe(".btn {\r\n  color: #222222; /* ink */\r\n  background: #eeeeee;\r\n  padding: 10px 20px !important;\r\n}\r\n");
    expect(read("src/App.tsx")).toContain(">احفظ الآن</button>");
    expect(splitVisual(edit, targets)[1]).toEqual({ styles: { margin: "3px" } });
    await undoVisual(root, undo);
    expect(read("src/a.css")).toBe(css);
    expect(read("src/App.tsx")).toContain(">احفظ</button>");
  });

  it("الكود تغيّر بعد العرض: ما ينكتب شي، والتراجع ما يمسح تعديلاً بعده", async () => {
    const seen = targetsKey(await visualTargets(root, el("احفظ"), edit, rules));
    put("src/a.css", `\n${css}`);
    await expect(saveVisual(root, el("احفظ"), edit, rules, seen)).rejects.toThrow(/تغيّر الكود/);
    expect(read("src/App.tsx")).toContain(">احفظ</button>");
    const { undo } = await saveVisual(root, el("احفظ"), edit, rules, targetsKey(await visualTargets(root, el("احفظ"), edit, rules)));
    put("src/App.tsx", "agent edit");
    await expect(undoVisual(root, undo.filter((u) => u.file === "src/App.tsx"))).rejects.toThrow();
    expect(read("src/App.tsx")).toBe("agent edit");
  });

  it("تراجع وقف في النص يكمل بعد ما ينحل سببه", async () => {
    const { undo } = await saveVisual(root, el("احفظ"), edit, rules, targetsKey(await visualTargets(root, el("احفظ"), edit, rules)));
    const second = undo[1]!;
    const saved = readFileSync(path.join(root, second.file));
    put(second.file, "agent edit");
    await expect(undoVisual(root, undo)).rejects.toThrow();
    writeFileSync(path.join(root, second.file), saved);
    await undoVisual(root, undo);
    expect(read("src/a.css")).toBe(css);
    expect(read("src/App.tsx")).toContain(">احفظ</button>");
  });

  it("الرجوع بعد حفظ ناقص: يرجّع اللي يقدر عليه ويسمّي اللي تعدّل بعدنا", async () => {
    const { undo } = await saveVisual(root, el("احفظ"), edit, rules, targetsKey(await visualTargets(root, el("احفظ"), edit, rules)));
    put("src/App.tsx", "agent edit");
    expect(await rollback(root, undo)).toEqual(["src/App.tsx"]);
    expect(read("src/App.tsx")).toBe("agent edit");
    expect(read("src/a.css")).toBe(css);
  });

  it("نص فيه رموز كود، أو ما فيه شي ينحفظ: للوكيل", async () => {
    expect((await visualTargets(root, el("احفظ"), { text: "a{b}", styles: {} }, []))[0]).toEqual({ what: "text", why: "complex" });
    const only: VisualEdit = { styles: { margin: "3px" } };
    await expect(saveVisual(root, el(), only, rules, targetsKey(await visualTargets(root, el(), only, rules)))).rejects.toThrow(/الوكيل/);
  });
});

describe.skipIf(!findBrowser())("بمتصفح حقيقي", () => {
  const server = http.createServer((req, res) => {
    const file = path.join(root, req.url === "/" ? "index.html" : req.url!.slice(1).split("?")[0]!);
    if (!existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": file.endsWith(".css") ? "text/css" : "text/html; charset=utf-8", "cache-control": "no-store" }).end(readFileSync(file));
  });
  let state: BrowserState | null | undefined;
  let picked: BrowserElement | null = null;
  const b = new BrowserManager({ emit: (e: ServerEvent) => {
    if (e.type === "browser-state") state = e.state;
    if (e.type === "browser-element" && e.picked) picked = e.element;
  } });
  beforeAll(() => new Promise<void>((r) => server.listen(0, "127.0.0.1", r)));
  afterAll(async () => {
    await b.closeAll();
    server.closeAllConnections();
    server.close();
  });

  it("يختار ويعاين ويعرف القاعدة الحاكمة ويحفظ، والصفحة بعد التحديث بالشكل الجديد", async () => {
    put("style.css", "* { margin: 0 }\nbutton { color: #000000; padding: 1px }\n.btn { color: #111111; font-size: 20px }\n#go.btn { padding: 6px 12px }\n@media print { .btn { color: #999999 } }\n");
    put("index.html", '<!doctype html><title>P</title><link rel="stylesheet" href="/style.css"><button id="go" class="btn">Save</button><button class="btn">Other</button>');
    const url = `http://localhost:${(server.address() as AddressInfo).port}/`;
    const pick = async () => {
      await b.act("s", { kind: "inspect", x: 10, y: 10, pick: true });
      return picked!;
    };
    await b.open("s", { url, width: 800, height: 600, scale: 1, mobile: false });
    await vi.waitFor(() => expect(state).toMatchObject({ title: "P", loading: false }), { timeout: 20_000 });
    expect((await pick()).visual).toMatchObject({ text: "Save", styles: { color: "rgb(17, 17, 17)", "font-size": "20px", padding: "6px 12px" } });

    const edit: VisualEdit = { text: "Buy", styles: { color: "#ff0000", padding: "10px 30px" } };
    await b.act("s", { kind: "style", edit });
    // تحديد جديد يرجّع المعاينة اللي ما انحفظت
    expect((await pick()).visual).toMatchObject({ text: "Save", styles: { color: "rgb(17, 17, 17)" } });

    const rules = await b.rules("s", ["color", "padding", "border-radius"]);
    expect(rules).toEqual([{ prop: "color", selector: ".btn", count: 2 }, { prop: "padding", selector: "#go.btn", count: 1 }, { prop: "border-radius" }]);
    // القيمة مكتوبة في .btn مرتين (الثانية للطباعة): ما نخمّن
    const first = await visualTargets(root, picked!, edit, rules);
    expect(first.map((t) => t.why ?? `${t.file}:${t.line}`)).toEqual(["index.html:1", "many", "style.css:4"]);
    const { targets } = await saveVisual(root, picked!, edit, rules, targetsKey(first));
    await b.act("s", { kind: "style", edit: splitVisual(edit, targets)[0] });
    await b.settle("s", splitVisual(edit, targets)[0]);
    expect(b.picked("s")!.element.visual!.text).toBe("Buy");
    await b.act("s", { kind: "reload" });
    await vi.waitFor(async () => expect((await pick()).visual).toMatchObject({ text: "Buy", styles: { color: "rgb(17, 17, 17)", padding: "10px 30px" } }), { timeout: 10_000, interval: 200 });
  }, 60_000);

  it("القاعدة الحاكمة: الطبقات و!important و@supports، والحفظ الثاني، وتحديث الصفحة لعنصر ما عليه معاينة", async () => {
    put("style.css", "@layer low, high;\n@layer high { #go { padding: 1px } .in { margin: 2px !important } }\n@layer low { .btn.btn.btn { font-size: 9px } #go { padding: 3px } }\n.out { margin: 4px !important; font-size: 18px }\n.btn { color: #111111 }\n@supports (display: made-up) { .no { color: #222222 } }\n");
    put("print.css", "#go { color: #333333; padding: 9px; margin: 9px !important }");
    put("index.html", '<!doctype html><title>Q</title><link rel="stylesheet" href="/style.css"><link rel="stylesheet" media="print" href="/print.css"><style>@import "/print.css" print;</style><button id="go" class="btn in out no">Count 0</button>');
    await b.open("s2", { url: `http://localhost:${(server.address() as AddressInfo).port}/`, width: 800, height: 600, scale: 1, mobile: false });
    await vi.waitFor(() => expect(state).toMatchObject({ title: "Q", loading: false }), { timeout: 20_000 });
    const pick = async () => {
      await b.act("s2", { kind: "inspect", x: 20, y: 20, pick: true });
      return picked!;
    };
    expect((await pick()).visual!.text).toBe("Count 0");
    const rules = async () => Object.fromEntries((await b.rules("s2", ["color", "padding", "margin", "font-size"])).map((r) => [r.prop, r.inline ? "inline" : r.selector]));
    expect(await rules()).toEqual({ color: ".btn", padding: "#go", margin: ".in", "font-size": ".out" });
    const edit: VisualEdit = { styles: { color: "#ff0000" } };
    await b.act("s2", { kind: "style", edit });
    await b.settle("s2", edit);
    expect((await rules()).color).toBe(".btn");
  }, 60_000);
});
