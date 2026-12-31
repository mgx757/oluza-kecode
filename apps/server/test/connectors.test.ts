import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConnectorId } from "@seework/shared";
import { CONNECTOR_SPECS, Connectors } from "../src/connectors.js";
import { userDataDir } from "../src/datadir.js";

/** خدمة وهمية: تسجيل، ورمز، وتجديد، وخادم MCP */
const issued = { access: 0, refresh: "r-0", expires: 3600 };
const seen: { path: string; body: string; auth?: string; headers: http.IncomingHttpHeaders }[] = [];
let refuse: string | null = null;
let base = "";
let service: http.Server;
let apps: Connectors;
const changed = vi.fn();

beforeEach(async () => {
  Object.assign(issued, { access: 0, refresh: "r-0", expires: 3600 });
  seen.length = 0;
  refuse = null;
  service = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += String(c);
    seen.push({ path: req.url!, body, auth: req.headers.authorization, headers: req.headers });
    const json = (code: number, v: unknown) => res.writeHead(code, { "content-type": "application/json", "mcp-session-id": "s1" }).end(JSON.stringify(v));
    if (req.url === "/register") return refuse === "register" ? json(403, { error: "access_denied" }) : json(201, { client_id: "client-1" });
    if (req.url === "/token") {
      if (refuse === "token") return json(400, { error: "invalid_grant" });
      issued.access++;
      issued.refresh = `r-${issued.access}`;
      // رمز طويل: ينقسم في مخزن كلمات المرور
      return json(200, { access_token: `a-${issued.access}-${"x".repeat(3000)}`, refresh_token: issued.refresh, expires_in: issued.expires });
    }
    if (req.url === "/mcp") return req.headers.authorization?.startsWith(`Bearer a-${issued.access}-`) ? json(200, { ok: true }) : json(401, {});
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => service.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
  const spec = (name: string, register = true) => ({ authorize: "https://auth.example/authorize", token: `${base}/token`, ...(register ? { register: `${base}/register` } : {}), servers: [{ name, url: `${base}/mcp` }] });
  apps = new Connectors({ changed, specs: { ...CONNECTOR_SPECS, canva: spec("canva"), google: spec("google-docs", false) } as typeof CONNECTOR_SPECS });
});
afterEach(async () => {
  for (const id of ["canva", "google"] as AppConnectorId[]) await apps.disconnect(id);
  apps.stop();
  service.closeAllConnections();
  await new Promise((r) => service.close(r));
});

const one = (id: AppConnectorId) => apps.list().find((a) => a.id === id)!;
async function approve(id: AppConnectorId, change: Record<string, string> = {}) {
  const url = new URL(one(id).url!);
  const back = new URL(url.searchParams.get("redirect_uri")!);
  for (const [k, v] of Object.entries({ code: "c1", state: url.searchParams.get("state")!, ...change })) back.searchParams.set(k, v);
  return fetch(back);
}
const call = () => {
  const l = apps.launch()[0] as { url: string; headers: Record<string, string> };
  return fetch(l.url, { method: "POST", headers: { ...l.headers, "content-type": "application/json", "x-extra": "1" }, body: '{"id":1}' });
};

describe("ربط التطبيقات", () => {
  it("يسجّل ويدخل، والمحرّك ياخذ عنواناً محلياً بدون رمز الدخول، والملف ما فيه أسرار", async () => {
    await apps.connect("canva");
    const url = new URL(one("canva").url!);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect((await approve("canva")).status).toBe(200);
    expect(one("canva").state).toBe("on");
    const [launch] = apps.launch();
    expect(launch).toMatchObject({ name: "canva", url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/canva\/canva$/) });
    expect(JSON.stringify(launch)).not.toContain("a-1-");
    expect(readFileSync(path.join(userDataDir(), "apps.json"), "utf8")).not.toMatch(/a-1|r-1|client-1/);
    const res = await call();
    expect([res.status, await res.json(), res.headers.get("mcp-session-id")]).toEqual([200, { ok: true }, "s1"]);
    const sent = seen.at(-1)!;
    expect(sent.body).toBe('{"id":1}');
    expect(sent.headers["x-extra"]).toBeUndefined();
  });

  it("رمز حالة غلط ما يكمّل الدخول ولا يلغيه", async () => {
    await apps.connect("canva");
    expect((await approve("canva", { state: "x".repeat(32) })).status).toBe(404);
    expect(one("canva").state).toBe("waiting");
    expect(seen.some((s) => s.path === "/token")).toBe(false);
  });

  it("الوسيط يرفض اللي ما معه السر، وصفحات المتصفح", async () => {
    await apps.connect("canva");
    await approve("canva");
    const l = apps.launch()[0] as { url: string; headers: Record<string, string> };
    expect((await fetch(l.url, { method: "POST" })).status).toBe(403);
    expect((await fetch(l.url, { method: "POST", headers: { ...l.headers, origin: "https://evil.example" } })).status).toBe(403);
    expect((await fetch(l.url.replace("/canva/canva", "/canva/other"), { method: "POST", headers: l.headers })).status).toBe(404);
    expect(seen.some((s) => s.path === "/mcp")).toBe(false);
  });

  it("يجدّد مرة وحدة لو انتهى الرمز، حتى مع طلبات متزامنة", async () => {
    issued.expires = 1;
    await apps.connect("canva");
    await approve("canva");
    issued.expires = 3600;
    const all = await Promise.all([call(), call(), call()]);
    expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(seen.filter((s) => s.path === "/token" && s.body.includes("refresh_token=r-1"))).toHaveLength(1);
  });

  it("انتهى الدخول نهائياً: يطلع للمستخدم «يحتاج ربط» وما ينرسل للمحادثات الجديدة", async () => {
    issued.expires = 1;
    await apps.connect("canva");
    await approve("canva");
    refuse = "token";
    expect((await call()).status).toBe(403);
    expect(one("canva").state).toBe("expired");
    expect(apps.launch()).toEqual([]);
  });

  it("Google يحتاج عميل المستخدم أول مرة، والمرة الثانية يكفي المحفوظ", async () => {
    await expect(apps.connect("google")).rejects.toThrow("Client ID");
    await apps.connect("google", { id: "mine", secret: "s3" });
    await approve("google");
    expect(seen.find((s) => s.path === "/token")!.body).toContain("client_secret=s3");
    await apps.connect("google");
    expect(new URL(one("google").url!).searchParams.get("client_id")).toBe("mine");
  });

  it("الخدمة رفضت التسجيل أو المستخدم ما وافق: السبب واضح", async () => {
    refuse = "register";
    await expect(apps.connect("canva")).rejects.toThrow("أنشئ عميلاً");
    refuse = null;
    await apps.connect("canva");
    await approve("canva", { code: "", error: "access_denied" });
    expect(one("canva")).toMatchObject({ state: "off", error: "لم توافق على الربط في صفحة الخدمة." });
  });

  it("كل العناوين الحقيقية https", () => {
    for (const s of Object.values(CONNECTOR_SPECS)) for (const u of [s.authorize, s.token, s.register, s.revoke, ...s.servers.map((x) => x.url)]) if (u) expect(new URL(u).protocol).toBe("https:");
  });
});
