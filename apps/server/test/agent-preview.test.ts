import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findBrowser, previewUrlProblem } from "../src/agentPreview.js";
import { callSeeWorkTool, seeworkToolsFor } from "../src/seeworkTools.js";
import { Logger, setLogger } from "../src/log.js";
import { Session } from "../src/session.js";
import { FakeAdapter } from "./fake-adapter.js";

const browser = findBrowser();
let server: Server;
let base = "";
let dataDir: string;
let logDir: string;

const PAGE = `<!doctype html><html><head><title>Demo page</title><meta name="viewport" content="width=device-width"></head>
<body style="margin:0"><h1>Hello preview</h1><div style="width:600px;height:20px;background:red"></div>
<script>console.error("boom from page"); setTimeout(() => { document.body.insertAdjacentHTML("beforeend", "<p>Loaded later</p>"); }, 300);</script></body></html>`;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-preview-data-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-preview-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
  server = createServer((req, res) => {
    res.writeHead(req.url === "/missing" ? 404 : 200, { "content-type": "text/html" });
    res.end(PAGE);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  setLogger(null);
  // أبناء Chrome ممكن يمسكون ملف التعريف لحظات بعد القتل (ويندوز تحت الضغط): التنظيف ما يفشّل الاختبار
  for (const d of [dataDir, logDir]) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } catch {
      /* مجلد مؤقت؛ النظام ينظّفه */
    }
  }
});

describe("preview_screenshot", () => {
  it("العناوين المحلية بس", () => {
    expect(previewUrlProblem("http://localhost:5173/a")).toBeNull();
    expect(previewUrlProblem("https://app.localhost/")).toBeNull();
    expect(previewUrlProblem("http://127.0.0.1:3000")).toBeNull();
    expect(previewUrlProblem("http://[::1]:3000")).toBeNull();
    for (const bad of ["https://example.com", "file:///C:/x.html", "http://user:pw@localhost/", "http://192.168.1.2/", "http://localhost.evil.com/", "not a url"]) {
      expect(previewUrlProblem(bad)).not.toBeNull();
    }
  });

  it.skipIf(!browser)("متصفح حقيقي: لقطة JPEG، وخطأ الـ console، والتمرير الأفقي على الجوال، وانتظار نص", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-preview-proj-"));
    const s = new Session(dir, () => {}, "claude-code", new FakeAdapter(), { workspace: { mode: "direct", originalDir: dir, git: false } });
    try {
      expect(seeworkToolsFor(s)!.tools.map((t) => t.name)).toContain("preview_screenshot");
      const call = (args: unknown) => callSeeWorkTool(s, "preview_screenshot", args, new AbortController().signal);
      const mobile = await call({ url: `${base}/`, device: "mobile", wait_for: "loaded later" });
      expect(mobile.isError).toBe(false);
      expect(mobile.text).toContain(`Screenshot of ${base}/ ("Demo page") at 390x844 (mobile).`);
      expect(mobile.text).toContain("Horizontal overflow: the page is 600px wide, wider than the 390px screen.");
      expect(mobile.text).toContain("console.error: boom from page");
      expect(mobile.text).not.toContain("Did not see");
      expect(mobile.images).toHaveLength(1);
      expect(mobile.images![0]!.mimeType).toBe("image/jpeg");
      expect(Buffer.from(mobile.images![0]!.data, "base64").subarray(0, 3).toString("hex")).toBe("ffd8ff");
      const desktop = await call({ url: `${base}/`, full_page: true });
      expect(desktop.text).toContain("at 1280x800, full page");
      expect(desktop.text).toContain("Horizontal overflow: none.");
      expect(await call({ url: "https://example.com" })).toMatchObject({ isError: true, text: expect.stringContaining("Only local addresses") });
    } finally {
      await s.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  }, 120_000);

  it.skipIf(!browser)("خادم مو شغّال: رسالة واضحة للوكيل", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-preview-proj-"));
    const s = new Session(dir, () => {}, "claude-code", new FakeAdapter(), { workspace: { mode: "direct", originalDir: dir, git: false } });
    try {
      // منفذ فاضي: نفتحه ونقفله
      const tmp = createServer();
      await new Promise<void>((r) => tmp.listen(0, "127.0.0.1", r));
      const port = (tmp.address() as { port: number }).port;
      await new Promise((r) => tmp.close(r));
      const r = await callSeeWorkTool(s, "preview_screenshot", { url: `http://127.0.0.1:${port}/` }, new AbortController().signal);
      expect(r).toMatchObject({ isError: true, text: `Could not open http://127.0.0.1:${port}/: net::ERR_CONNECTION_REFUSED. Is the server running?` });
    } finally {
      await s.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  }, 60_000);
});
