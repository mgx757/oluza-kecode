import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APP_CONNECTORS, type AppConnectorId } from "@seework/shared";
import { CONNECTOR_SPECS, Connectors, MANUAL_PORT } from "../src/connectors.js";

let service: http.Server;
let base = "";
let apps: Connectors;
let hits: { path: string; body: string; auth?: string }[] = [];
const used: AppConnectorId[] = ["google", "gmail", "github", "vercel", "slack"];

beforeEach(async () => {
  hits = [];
  service = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += String(c);
    hits.push({ path: req.url!, body, ...(req.headers.authorization ? { auth: req.headers.authorization } : {}) });
    const json = (code: number, v: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(v));
    if (req.url === "/token") return json(200, { access_token: "a-1", refresh_token: "r-1", expires_in: 3600 });
    if (req.url === "/mcp") return json(req.headers.authorization === "Bearer good" ? 200 : 401, {});
    json(200, {});
  });
  await new Promise<void>((r) => service.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
  const local = (id: AppConnectorId) => ({ ...CONNECTOR_SPECS[id], token: `${base}/token`, ...(CONNECTOR_SPECS[id].revoke ? { revoke: `${base}/revoke` } : {}), servers: [{ name: id, url: `${base}/mcp` }] });
  apps = new Connectors({ changed: () => {}, specs: { ...CONNECTOR_SPECS, ...Object.fromEntries(used.map((id) => [id, local(id)])) } as typeof CONNECTOR_SPECS });
});
afterEach(async () => {
  for (const id of used) await apps.disconnect(id);
  apps.stop();
  service.closeAllConnections();
  await new Promise((r) => service.close(r));
});

const one = (id: AppConnectorId) => apps.list().find((a) => a.id === id)!;
const signIn = (id: AppConnectorId) => new URL(one(id).url!);
async function approve(id: AppConnectorId) {
  const url = signIn(id);
  const back = new URL(url.searchParams.get("redirect_uri")!);
  back.hostname = "127.0.0.1";
  back.search = new URLSearchParams({ code: "c", state: url.searchParams.get("state")! }).toString();
  await fetch(back);
  await expect.poll(() => one(id).state).toBe("on");
}

describe("التطبيقات الجديدة", () => {
  it("كل عنوان https، وكل تطبيق في القائمة له تعريف", () => {
    expect(Object.keys(CONNECTOR_SPECS).sort()).toEqual(APP_CONNECTORS.map((a) => a.id).sort());
    for (const s of Object.values(CONNECTOR_SPECS)) for (const u of [s.authorize, s.token, s.register, s.revoke, ...s.servers.map((x) => x.url)]) if (u) expect(u).toMatch(/^https:\/\//);
  });

  it("GitHub بتوكن: ينجرب قبل ما ينحفظ، والغلط ما ينربط", async () => {
    await expect(apps.connect("github", { secret: "bad" })).rejects.toThrow("لم تقبل الخدمة الرمز المميز");
    expect(one("github").state).toBe("off");
    await apps.connect("github", { secret: " good " });
    expect(one("github").state).toBe("on");
    expect(JSON.stringify([apps.launch(), apps.list()])).not.toContain("good");
  });

  it("عميل Google واحد يكفي خدماته، وفصل وحدة ما يقطع الثانية", async () => {
    await expect(apps.connect("gmail")).rejects.toThrow("Client ID");
    await apps.connect("google", { id: "mine", secret: "s" });
    await approve("google");
    await apps.connect("gmail");
    expect(signIn("gmail").searchParams.get("client_id")).toBe("mine");
    expect(signIn("gmail").searchParams.get("scope")).not.toContain("drive");
    await approve("gmail");
    await apps.disconnect("google");
    expect(hits.some((h) => h.path === "/revoke")).toBe(false);
    expect(one("gmail").state).toBe("on");
    await apps.disconnect("gmail");
    expect(hits.some((h) => h.path === "/revoke")).toBe(true);
  });

  it("Vercel بصفحة تعريف SeeWork، وSlack بعنوان localhost، والاثنين بالمنفذ المسجّل", async () => {
    await apps.connect("vercel");
    expect(signIn("vercel").searchParams.get("client_id")).toBe("https://mgx757.github.io/seework-releases/client.json");
    expect(signIn("vercel").searchParams.get("redirect_uri")).toBe(`http://127.0.0.1:${MANUAL_PORT}/callback`);
    await apps.disconnect("vercel");
    await apps.connect("slack", { id: "123.456" });
    expect(signIn("slack").searchParams.get("redirect_uri")).toBe(`http://localhost:${MANUAL_PORT}/callback`);
    expect(signIn("slack").searchParams.get("code_challenge_method")).toBe("S256");
  });
});
