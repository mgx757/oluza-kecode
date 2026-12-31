import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type HistoryEvent, type ServerEvent } from "@seework/shared";
import { ChecksError, normalizeChecks, parseCheck, readChecks, suggestChecks, turnChangedFiles, writeChecks } from "../src/checks.js";
import { Logger, setLogger } from "../src/log.js";
import { memoryScope } from "../src/projectMemory.js";
import { startServer } from "../src/server.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { addTasks, updateTask } from "../src/tasks.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;
const sessions: Session[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-checks-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-checks-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-checks-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, ms = 15_000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
}

const ev = (e: Record<string, unknown>) => ({ sessionId: "s", ...e }) as HistoryEvent;

describe("أوامر الفحص", () => {
  it("تنقسم لبرنامج ووسائط، وأي شي يحتاج shell يُرفض برسالة", () => {
    expect(parseCheck("  pnpm   --filter @seework/web test ")).toEqual(["pnpm", "--filter", "@seework/web", "test"]);
    expect(parseCheck("go test ./...")).toEqual(["go", "test", "./..."]);
    for (const bad of ["pnpm test && rm -rf .", "echo \"x\"", "a|b", "type %PATH%", "echo $HOME", "npm test > out.txt", "a;b", "x `y`", ""]) {
      expect(() => parseCheck(bad), bad).toThrow(ChecksError);
    }
    expect(normalizeChecks(["pnpm  test", "pnpm test", "", " pnpm lint "])).toEqual(["pnpm test", "pnpm lint"]);
    expect(() => normalizeChecks(Array.from({ length: 9 }, (_, i) => `cmd${i}`))).toThrow(ChecksError);
    expect(() => normalizeChecks("pnpm test")).toThrow(ChecksError);
  });

  it("الإعداد ينحفظ في مجلد البيانات لكل مشروع، والتلقائي مطفأ افتراضياً", () => {
    const scope = memoryScope(projectDir);
    expect(readChecks(scope)).toBeNull();
    expect(writeChecks(scope, projectDir, ["pnpm test"], false)).toEqual({ commands: ["pnpm test"], auto: false });
    expect(readChecks(scope)).toEqual({ commands: ["pnpm test"], auto: false });
    expect(() => writeChecks(scope, projectDir, ["pnpm test"], "yes")).toThrow(ChecksError);
  });

  it("الاقتراح من package.json (بمدير الحزم من ملف lock) وCargo وgo بدون تشغيل شي", () => {
    expect(suggestChecks(projectDir)).toEqual([]);
    writeFileSync(path.join(projectDir, "package.json"), JSON.stringify({ scripts: { test: "vitest run", lint: "eslint .", dev: "vite", typecheck: "tsc" } }));
    expect(suggestChecks(projectDir)).toEqual(["npm run typecheck", "npm run lint", "npm run test"]);
    writeFileSync(path.join(projectDir, "pnpm-lock.yaml"), "");
    expect(suggestChecks(projectDir)).toEqual(["pnpm run typecheck", "pnpm run lint", "pnpm run test"]);
    writeFileSync(path.join(projectDir, "Cargo.toml"), "");
    writeFileSync(path.join(projectDir, "go.mod"), "");
    expect(suggestChecks(projectDir).slice(-2)).toEqual(["cargo test", "go test ./..."]);
    writeFileSync(path.join(projectDir, "package.json"), "{broken");
    expect(suggestChecks(projectDir)).toEqual(["cargo test", "go test ./..."]);
  });

  it("turnChangedFiles: آخر دور فقط، وتعديل مقبول أو أمر غيّر ملفات", () => {
    const edit = { id: "e1", tool: "Write", filePath: "a.txt", before: "", after: "x" };
    expect(turnChangedFiles([ev({ type: "user-text", text: "x" }), ev({ type: "turn-done", usage: {} })])).toBe(false);
    expect(turnChangedFiles([ev({ type: "user-text", text: "x" }), ev({ type: "edit-request", edit }), ev({ type: "approval-resolved", id: "e1", approved: true })])).toBe(true);
    expect(turnChangedFiles([ev({ type: "user-text", text: "x" }), ev({ type: "edit-request", edit }), ev({ type: "approval-resolved", id: "e1", approved: false })])).toBe(false);
    expect(turnChangedFiles([ev({ type: "user-text", text: "x" }), ev({ type: "shell-changes", id: "c", command: "x", note: "changed", files: [{ path: "a", status: "added", before: "", after: "" }] })])).toBe(true);
    // تعديل في دور سابق ما يحسب
    expect(turnChangedFiles([ev({ type: "edit-request", edit }), ev({ type: "approval-resolved", id: "e1", approved: true }), ev({ type: "user-text", text: "y" })])).toBe(false);
  });
});

describe("تشغيل الفحوص في الجلسة", () => {
  const setup = () => {
    writeFileSync(path.join(projectDir, "ok.js"), "console.log('all good')");
    writeFileSync(path.join(projectDir, "fail.js"), "console.error('boom: 2 tests failed'); process.exit(2)");
    const store = new SessionStore(path.join(dataDir, "sessions"));
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const s = new Session(projectDir, (e) => events.push(e), "claude-code", adapter, { store, workspace: { mode: "direct", originalDir: projectDir, git: false } });
    sessions.push(s);
    const results = () => events.filter((e): e is Extract<ServerEvent, { type: "checks-result" }> => e.type === "checks-result");
    return { s, adapter, events, results };
  };

  it("بطلب المستخدم: كل أمر بنتيجته ومخرجاته، والنتيجة في السجل، والحالة تظهر وقت التشغيل", async () => {
    const { s, events, results } = setup();
    writeChecks(memoryScope(projectDir), projectDir, ["node ok.js", "node fail.js"], false);
    await s.runChecks();
    const [r] = results();
    expect(r).toMatchObject({ ok: false, results: [{ command: "node ok.js", ok: true, code: 0 }, { command: "node fail.js", ok: false, code: 2 }] });
    expect(r!.auto).toBeUndefined();
    expect(r!.results[0]!.output).toContain("all good");
    expect(r!.results[1]!.output).toContain("boom: 2 tests failed");
    expect(events.some((e) => e.type === "session" && e.session.checks?.current === "node fail.js" && e.session.checks.index === 1 && e.session.checks.total === 2)).toBe(true);
    expect(s.info().checks).toBeUndefined();
    expect(s.history().some((e) => e.type === "checks-result")).toBe(true);
  });

  it("بدون إعداد: يشغّل المقترح، وبدون مقترح: رسالة واضحة. ومحجوب أثناء دور شغّال أو في المحادثة السريعة", async () => {
    const { s, adapter, results } = setup();
    await expect(s.runChecks()).rejects.toThrow("لا توجد أوامر فحص");
    writeFileSync(path.join(projectDir, "package.json"), JSON.stringify({ scripts: { test: "node ok.js" } }));
    expect(s.checksConfig()).toMatchObject({ configured: false, commands: [], suggested: ["npm run test"] });
    await s.send("ابدأ");
    await expect(s.runChecks()).rejects.toThrow("الجلسة تعمل الآن");
    adapter.host.onTurnDone({ isError: false });
    expect(results()).toHaveLength(0);
    const quick = new Session(projectDir, () => {}, "claude-code", new FakeAdapter(), { workspace: { mode: "direct", originalDir: projectDir, git: false, scratch: true } });
    sessions.push(quick);
    await expect(quick.runChecks()).rejects.toThrow("وليست للمحادثات السريعة");
  });

  it("الإيقاف: الأمر الحالي يتوقف والباقي ما ينشغّل", async () => {
    const { s, results } = setup();
    writeFileSync(path.join(projectDir, "slow.js"), "setTimeout(() => {}, 60000)");
    writeChecks(memoryScope(projectDir), projectDir, ["node slow.js", "node ok.js"], false);
    const running = s.runChecks();
    await waitFor(() => s.info().checks?.current === "node slow.js");
    await new Promise((r) => setTimeout(r, 300));
    s.stopChecks();
    await running;
    expect(results()[0]).toMatchObject({ ok: false, results: [{ command: "node slow.js", ok: false }, { command: "node ok.js", ok: false, message: "لم يُشغَّل: أُوقفت الفحوص." }] });
  });

  it("التشغيل التلقائي (لو مفعّل) بعد دور غيّر ملفات فقط", async () => {
    const { s, adapter, results } = setup();
    writeChecks(memoryScope(projectDir), projectDir, ["node ok.js"], true);
    // دور بلا تعديلات: ما ينشغّل
    await s.send("اشرح");
    adapter.host.onTurnDone({ isError: false });
    await new Promise((r) => setTimeout(r, 300));
    expect(results()).toHaveLength(0);
    // دور فيه تعديل مقبول: ينشغّل تلقائياً
    await s.send("عدّل");
    const approval = adapter.host.requestApproval({ kind: "tool", tool: "Write", input: { file_path: "new.txt", content: "x" }, signal: new AbortController().signal });
    await waitFor(() => s.history().some((e) => e.type === "edit-request"));
    const editId = s.history().find((e): e is Extract<HistoryEvent, { type: "edit-request" }> => e.type === "edit-request")!.edit.id;
    s.approve(editId);
    await approval;
    adapter.host.onTurnDone({ isError: false });
    await waitFor(() => results().length === 1);
    expect(results()[0]).toMatchObject({ ok: true, auto: true });
  });

  it("ملخص آخر فحوص على الجلسة، وينحفظ ويرجع بعد إعادة التحميل", async () => {
    const { s } = setup();
    expect(s.info().lastChecks).toBeUndefined();
    writeChecks(memoryScope(projectDir), projectDir, ["node ok.js", "node fail.js"], false);
    await s.runChecks();
    expect(s.info().lastChecks).toMatchObject({ ok: false, failed: 1, total: 2 });
    const store = new SessionStore(path.join(dataDir, "sessions"));
    const meta = store.listMeta().find((m) => m.id === s.id)!;
    expect(meta.lastChecks).toMatchObject({ ok: false, failed: 1, total: 2 });
    await s.close();
    const again = new Session(projectDir, () => {}, "claude-code", new FakeAdapter(), { store, restore: meta });
    sessions.push(again);
    expect(again.info().lastChecks).toEqual(meta.lastChecks);
    // ملف تالف ما يطلع للواجهة
    const broken = new Session(projectDir, () => {}, "claude-code", new FakeAdapter(), { store, restore: { ...meta, id: randomUUID(), lastChecks: { ok: "yes" } as never } });
    sessions.push(broken);
    expect(broken.info().lastChecks).toBeUndefined();
  });

  it("محاولة متوازية لمهمة: الفحوص تنشغّل بعد دور غيّر ملفات حتى لو التلقائي مطفأ", async () => {
    const { s, adapter, results } = setup();
    writeChecks(memoryScope(projectDir), projectDir, ["node ok.js"], false);
    const scope = memoryScope(projectDir);
    const [task] = addTasks(scope, projectDir, [{ title: "اصلح" }]);
    updateTask(scope, projectDir, task!.id, { sessionId: "other" });
    const edits = () => s.history().filter((e) => e.type === "edit-request").length;
    const runTurn = async () => {
      const before = edits();
      await s.send("عدّل");
      const approval = adapter.host.requestApproval({ kind: "tool", tool: "Write", input: { file_path: `f${before}.txt`, content: "x" }, signal: new AbortController().signal });
      await waitFor(() => edits() === before + 1);
      const pending = s.history().filter((e): e is Extract<HistoryEvent, { type: "edit-request" }> => e.type === "edit-request").at(-1)!;
      s.approve(pending.edit.id);
      await approval;
      adapter.host.onTurnDone({ isError: false });
    };
    // جلسة عادية لمهمة بمحاولة وحدة: ما تنفحص
    await runTurn();
    await new Promise((r) => setTimeout(r, 300));
    expect(results()).toHaveLength(0);
    // صارت محاولة ثانية جنب الأولى: تنفحص
    updateTask(scope, projectDir, task!.id, { attempt: s.id });
    await runTurn();
    await waitFor(() => results().length === 1);
    expect(results()[0]).toMatchObject({ ok: true, auto: true });
  });
});

describe("أوامر الفحوص عبر الخادم", () => {
  it("get-checks يرجع المقترح، وset-checks يحفظ أو يرجع سبب الرفض، وrun-checks يبث النتيجة", async () => {
    writeFileSync(path.join(projectDir, "ok.js"), "console.log('fine')");
    writeFileSync(path.join(projectDir, "package.json"), JSON.stringify({ scripts: { test: "x" } }));
    const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], createAdapter: () => new FakeAdapter() });
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
      const got: ServerEvent[] = [];
      ws.on("message", (m) => got.push(JSON.parse(m.toString())));
      await new Promise((r) => ws.once("open", r));
      const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
      const configs = () => got.filter((e): e is Extract<ServerEvent, { type: "checks-config" }> => e.type === "checks-config");
      send({ type: "start-session", cwd: projectDir, isolation: "direct" });
      await waitFor(() => got.some((e) => e.type === "session"));
      const id = (got.find((e) => e.type === "session") as Extract<ServerEvent, { type: "session" }>).session.id;
      send({ type: "get-checks", sessionId: id });
      await waitFor(() => configs().length === 1);
      expect(configs()[0]).toMatchObject({ commands: [], auto: false, configured: false, suggested: ["npm run test"] });
      send({ type: "set-checks", sessionId: id, commands: ["node ok.js && rm x"], auto: false });
      await waitFor(() => configs().length === 2);
      expect(configs()[1]!.error).toContain("بدون shell");
      expect(configs()[1]!.configured).toBe(false);
      send({ type: "set-checks", sessionId: id, commands: ["node ok.js"], auto: false });
      await waitFor(() => configs().length === 3);
      expect(configs()[2]).toMatchObject({ commands: ["node ok.js"], configured: true });
      expect(configs()[2]!.error).toBeUndefined();
      send({ type: "run-checks", sessionId: id });
      await waitFor(() => got.some((e) => e.type === "checks-result"));
      expect(got.find((e) => e.type === "checks-result")).toMatchObject({ ok: true, results: [{ command: "node ok.js", ok: true }] });
      ws.close();
    } finally {
      await h.stop();
    }
  });
});
