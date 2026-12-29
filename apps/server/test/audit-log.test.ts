import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type AuditEntry, type ServerEvent } from "@seework/shared";
import { auditLog, describeUse, pruneAudit } from "../src/auditLog.js";
import { writeChecks } from "../src/checks.js";
import { callSeeWorkTool } from "../src/seeworkTools.js";
import { Logger, setLogger } from "../src/log.js";
import { memoryScope } from "../src/projectMemory.js";
import { startServer } from "../src/server.js";
import { acceptCheckFiles } from "../src/checkGuard.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;
const sessions: Session[] = [];
const file = () => path.join(dataDir, "audit.jsonl");
const DAY = 86_400_000;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-audit-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-audit-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-audit-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function setup(approvalMode: "partial" | "full", dir = path.join(dataDir, "sessions")) {
  const events: ServerEvent[] = [];
  const adapter = new FakeAdapter();
  const s = new Session(projectDir, (e) => events.push(e), "claude-code", adapter, {
    store: new SessionStore(dir),
    approvalMode,
    workspace: { mode: "direct", originalDir: projectDir, git: false },
  });
  sessions.push(s);
  await s.send("ابدأ");
  const ask = (tool: string, input: Record<string, unknown>) =>
    adapter.host.requestApproval({ kind: "tool", tool, input, signal: new AbortController().signal });
  const requests = () => events.flatMap((e) => (e.type === "tool-request" ? [e.request.id] : e.type === "edit-request" ? [e.edit.id] : []));
  return { s, ask, requests };
}
const waitFor = async (cond: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
};
const entries = () => auditLog("", 100).entries;

describe("وش ينكتب في سجل السماح التلقائي", () => {
  it("الوصول الكامل: الأمر والملف والوضع والمشروع، وبدون أسرار", async () => {
    const { s, ask } = await setup("full");
    expect(await ask("Bash", { command: "curl -H 'Authorization: Bearer abcdefghijklmnop1234567890' localhost" })).toMatchObject({ approved: true });
    expect(await ask("Write", { file_path: path.join(projectDir, "a.txt"), content: "private body" })).toMatchObject({ approved: true });
    const [edit, shell] = entries();
    expect(shell).toMatchObject({ engine: "claude-code", tool: "Bash", why: "full", sessionId: s.id });
    expect(shell!.what).toContain("curl");
    expect(shell!.dir).toBeTruthy();
    expect(edit).toMatchObject({ tool: "Write", why: "full" });
    expect(edit!.what).toContain("a.txt");
    const raw = readFileSync(file(), "utf8");
    expect(raw).not.toContain("abcdefghijklmnop1234567890");
    expect(raw).not.toContain("private body");
  });

  it("الوصول الجزئي ينكتب بوضعه، واللي وافق عليه المستخدم أو رفضه ما ينكتب", async () => {
    const { s, ask, requests } = await setup("partial");
    s.folderEdits = true;
    expect(await ask("Write", { file_path: path.join(projectDir, "b.txt"), content: "x" })).toMatchObject({ approved: true });
    expect(entries()).toEqual([expect.objectContaining({ tool: "Write", why: "partial" })]);
    for (const ok of [true, false]) {
      const n = requests().length;
      const pending = ask("Bash", { command: "npm publish" });
      await waitFor(() => requests().length === n + 1);
      if (ok) await s.approve(requests().at(-1)!);
      else s.reject(requests().at(-1)!);
      expect(await pending).toMatchObject({ approved: ok });
    }
    expect(entries()).toHaveLength(1);
  });

  it("فحوص المشروع المضبوطة تنكتب، والمقترحة اللي طلعت لها بطاقة لا", async () => {
    const { s, requests } = await setup("partial");
    writeFileSync(path.join(projectDir, "package.json"), JSON.stringify({ scripts: { test: "node -e 0" } }));
    const run = () => callSeeWorkTool(s, "run_checks", {}, new AbortController().signal);
    const pending = run();
    await waitFor(() => requests().length === 1);
    s.reject(requests()[0]!);
    expect(await pending).toMatchObject({ isError: true });
    // إعداد محفوظ بس فاضي: المقترحة تطلع ببطاقة، فالموافقة من المستخدم مو تلقائية
    writeChecks(memoryScope(projectDir), projectDir, [], false);
    const approved = run();
    await waitFor(() => requests().length === 2);
    await s.approve(requests()[1]!);
    expect(await approved).toMatchObject({ isError: false });
    expect(entries()).toEqual([]);
    writeChecks(memoryScope(projectDir), projectDir, ["node -e 0"], false);
    // مثل حفظ الإعداد من الواجهة: تعريف الفحوص الحالي معتمد، فما تطلع بطاقة
    await acceptCheckFiles(s);
    expect(await run()).toMatchObject({ isError: false });
    expect(entries()).toEqual([expect.objectContaining({ tool: "run_checks", what: "node -e 0", why: "check" })]);
  });

  it("جلسة بمجلد تخزين ثاني ما تكتب", async () => {
    const { ask } = await setup("full", path.join(logDir, "elsewhere"));
    expect(await ask("Bash", { command: "echo hi" })).toMatchObject({ approved: true });
    expect(existsSync(file())).toBe(false);
  });

  it("وصف الاستخدام: الأمر، الملفات، الخطوات، ثم المدخلات", () => {
    expect(describeUse({ command: "ls" })).toBe("ls");
    expect(describeUse({ file_path: "x" }, ["a.ts", "delete b.ts"])).toBe("a.ts\ndelete b.ts");
    expect(describeUse({ url: "http://localhost:3000", steps: ["Click Save"] })).toBe("http://localhost:3000\nClick Save");
    expect(describeUse({ q: 1 })).toBe('{"q":1}');
    expect(describeUse({})).toBe("");
  });
});

describe("قراءة السجل وتنظيفه", () => {
  const entry = (extra: Partial<AuditEntry> = {}): AuditEntry => ({ at: Date.now(), engine: "codex", tool: "Bash", what: "npm test", why: "partial", sessionId: "s", dir: "D:\\work\\shop", ...extra });
  const line = (e: unknown) => `${JSON.stringify(e)}\n`;

  it("الأحدث أول، والبحث بكل الكلمات، والحد، وتجاهل السطور التالفة والقديمة", () => {
    expect(auditLog("", 10)).toEqual({ entries: [], total: 0, query: "" });
    writeFileSync(file(), [entry({ what: "old", at: Date.now() - 100 * DAY }), entry(), entry({ what: "git push", engine: "opencode" }), entry({ what: "ls" }), { at: 1, engine: "codex" }, entry({ why: "nope" as never })].map(line).join("") + '{"at":1,');
    expect(auditLog("", 2)).toMatchObject({ total: 3, entries: [{ what: "ls" }, { what: "git push" }] });
    expect(auditLog("  SHOP opencode ", 10)).toMatchObject({ total: 1, entries: [{ what: "git push" }], query: "SHOP opencode" });
    expect(auditLog({}, "x")).toMatchObject({ total: 3, query: "" });
    expect(auditLog("", -5).entries).toHaveLength(1);
  });

  it("التنظيف يشيل القديم لما يكبر الملف بس", () => {
    const old = line(entry({ at: Date.now() - 100 * DAY }));
    const fresh = line(entry());
    writeFileSync(file(), old + fresh);
    pruneAudit();
    expect(readFileSync(file(), "utf8")).toBe(old + fresh);
    appendFileSync(file(), old.repeat(20_000));
    pruneAudit();
    expect(readFileSync(file(), "utf8")).toBe(fresh);
  });

  it("الخادم يرد على الطالب", async () => {
    writeFileSync(file(), line(entry()) + line(entry({ what: "ls" })));
    const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], createAdapter: () => new FakeAdapter() });
    const got: ServerEvent[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    try {
      ws.on("message", (m) => got.push(JSON.parse(m.toString())));
      await new Promise((r) => ws.once("open", r));
      ws.send(JSON.stringify({ type: "get-audit-log", query: "npm", limit: 5 }));
      await waitFor(() => got.some((e) => e.type === "audit-log"));
      expect(got.find((e) => e.type === "audit-log")).toMatchObject({ total: 1, query: "npm", entries: [{ what: "npm test" }] });
    } finally {
      ws.terminate();
      await h.stop();
      await new Promise((r) => setTimeout(r, 100)); // سطر «انقطع اتصال» المتأخر
    }
  });
});
