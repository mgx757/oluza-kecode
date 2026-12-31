import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { checkBrowserCommand, type BrowserShot, type BrowserState, type ServerEvent } from "@seework/shared";
import { findBrowser } from "../src/agentPreview.js";
import { BrowserManager } from "../src/sessionBrowser.js";

/** صور قبل وبعد بمتصفح حقيقي */

/** أبعاد JPEG من مقطع SOF */
function size(shot: BrowserShot) {
  const j = Buffer.from(shot.data, "base64");
  let i = 2;
  while (j[i + 1]! < 0xc0 || j[i + 1]! > 0xc3) i += 2 + j.readUInt16BE(i + 2);
  return [j.readUInt16BE(i + 7), j.readUInt16BE(i + 5)];
}

describe.skipIf(!findBrowser())("قبل وبعد", () => {
  let color = "red";
  let hits = 0;
  const server = http.createServer((_req, res) => {
    hits++;
    res.writeHead(200, { "content-type": "text/html" }).end(`<style>*{margin:0}body{height:1500px;background:${color}}</style><title>${color}</title><button onclick="alert('hey')" style="width:200px;height:40px">b</button><script>let n=0;addEventListener('resize',()=>document.title='resized '+ ++n)</script>`);
  });
  let base = "";
  let state: BrowserState | null | undefined;
  let got: { before: BrowserShot; after: BrowserShot | null }[] = [];
  const b = new BrowserManager({
    emit: (e: ServerEvent) => {
      if (e.type === "browser-state") state = e.state;
      if (e.type === "browser-compare") got.push({ before: e.before, after: e.after });
    },
  });
  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  beforeEach(async () => {
    await b.closeAll();
    color = "red";
    got = [];
    await b.open("s", { url: base, width: 600, height: 400, scale: 2, mobile: false });
    await vi.waitFor(() => expect(state).toMatchObject({ title: "red", loading: false }), { timeout: 10_000 });
  });
  afterAll(async () => {
    await b.closeAll();
    server.closeAllConnections();
    server.close();
  });

  it("أول ضغطة تثبّت «قبل»، والثانية تقارن بعد التحديث وبنفس العرض", async () => {
    await b.act("s", { kind: "compare", reload: false });
    expect(got[0]).toMatchObject({ before: { by: "user", width: 600, height: 1500 }, after: null });
    expect(size(got[0]!.before)).toEqual([600, 1500]);
    // التصوير ما يغيّر مقاس الصفحة قدام المستخدم
    expect(state!.title).toBe("red");
    color = "blue";
    await b.act("s", { kind: "resize", width: 400, height: 500, scale: 2, mobile: false });
    const before = hits;
    await b.act("s", { kind: "compare", reload: true });
    expect(hits).toBeGreaterThan(before);
    expect(got[1]!.before).toBe(got[0]!.before);
    expect(size(got[1]!.after!)).toEqual([600, 1500]);
    expect(got[1]!.after!.data).not.toBe(got[1]!.before.data);
    // رجعت لمقاس المستخدم
    expect(state).toMatchObject({ width: 400, height: 500 });
    await b.act("s", { kind: "before" });
    expect(got[2]).toMatchObject({ before: { width: 400 }, after: null });
  }, 60_000);

  it("بداية الدور تصوّر، وما تمسح اللي ثبّته المستخدم", async () => {
    b.turnStart("s");
    color = "blue";
    await b.act("s", { kind: "compare", reload: true });
    expect(got[0]).toMatchObject({ before: { by: "turn" }, after: { by: "user" } });
    await b.act("s", { kind: "before" });
    b.turnStart("s");
    await b.act("s", { kind: "compare", reload: false });
    expect(got[2]!.before).toBe(got[1]!.before);
    b.turnStart("none");
  }, 60_000);

  it("الوكيل يحفظ «قبل» قبل خطواته، وصورة المستخدم تبقى", async () => {
    const signal = new AbortController().signal;
    expect((await b.agent("s", { saveBefore: true, signal })).before).toBe("saved");
    await b.act("s", { kind: "compare", reload: false });
    expect(got[0]!.before.by).toBe("agent");
    await b.act("s", { kind: "before" });
    expect((await b.agent("s", { saveBefore: true, signal })).before).toBe("kept");
  }, 60_000);

  it("رسالة الصفحة لازم ينرد عليها أول", async () => {
    for (const event of ["down", "up"] as const) void b.act("s", { kind: "mouse", event, x: 20, y: 10, button: "left", clicks: 1, mods: 0, held: event === "down" ? 1 : 0 } as never).catch(() => {});
    await vi.waitFor(() => expect(state!.dialog).toBeTruthy(), { timeout: 5000 });
    await expect(b.act("s", { kind: "compare", reload: false })).rejects.toThrow("ردّ عليها");
    await b.act("s", { kind: "dialog", accept: true });
    await b.act("s", { kind: "compare", reload: false });
    expect(got).toHaveLength(1);
  }, 60_000);

  it("الأمر ينفحص", () => {
    const ok = (act: unknown) => checkBrowserCommand({ type: "browser-act", sessionId: "s", act } as never);
    expect(ok({ kind: "compare", reload: true })).toEqual(ok({ kind: "before" }));
    expect(ok({ kind: "compare" })).not.toEqual(ok({ kind: "before" }));
  });
});
