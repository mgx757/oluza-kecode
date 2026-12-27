import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEV_TOKEN_PATH } from "@seework/shared";
import { tokenHandler } from "../dev-token";

let dir: string;
let file: string;
let http: Server;
let port: number;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-web-test-"));
  file = path.join(dir, "dev-token");
  const handler = tokenHandler(file);
  http = createServer((req, res) =>
    handler(req, res, () => {
      res.statusCode = 404;
      res.end("next");
    }),
  );
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  port = (http.address() as AddressInfo).port;
});
afterAll(() => {
  http.close();
  rmSync(dir, { recursive: true, force: true });
});

// fetch في Node يمنع تغيير Host، فنستعمل http.request الخام
const call = (headers: Record<string, string>, method = "GET", urlPath = DEV_TOKEN_PATH) =>
  new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: urlPath, method, headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });

const good = () => ({ host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" });

describe("middleware رمز التطوير", () => {
  it("الطلب السليم يرجّع الرمز بدون CORS وبدون كاش", async () => {
    writeFileSync(file, "tok-1\n");
    const r = await call(good());
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ token: "tok-1" });
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(Object.keys(r.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
  });

  it("يقرأ الملف من جديد كل طلب (الرمز تغيّر بعد إعادة تشغيل الخادم)", async () => {
    writeFileSync(file, "tok-2");
    expect(JSON.parse((await call(good())).body).token).toBe("tok-2");
    writeFileSync(file, "tok-3");
    expect(JSON.parse((await call(good())).body).token).toBe("tok-3");
  });

  it("Host غريب يُرفض (DNS rebinding)", async () => {
    writeFileSync(file, "tok-secret");
    for (const host of ["evil.example", "evil.example:5317", "127.0.0.1.evil.example", "localhost.evil.com"]) {
      const r = await call({ ...good(), host });
      expect(r.status, host).toBe(403);
      expect(r.body).not.toContain("tok-");
    }
    expect((await call({ ...good(), host: `localhost:${port}` })).status).toBe(200);
  });

  it("Sec-Fetch-Site غير same-origin يُرفض (أو غائب)", async () => {
    writeFileSync(file, "tok-secret");
    for (const site of ["cross-site", "same-site", "none"]) {
      const r = await call({ ...good(), "sec-fetch-site": site });
      expect(r.status, site).toBe(403);
      expect(r.body).not.toContain("tok-");
    }
    expect((await call({ host: good().host })).status).toBe(403);
  });

  it("طرق غير GET تُرفض، والملف الفارغ 503، والمسارات الثانية تمر", async () => {
    expect((await call(good(), "POST")).status).toBe(405);
    writeFileSync(file, "");
    expect((await call(good())).status).toBe(503);
    expect((await call(good(), "GET", "/other")).body).toBe("next");
  });
});
