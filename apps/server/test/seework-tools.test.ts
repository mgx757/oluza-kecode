import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { tailLines } from "../src/agentProcs.js";
import { writeChecks } from "../src/checks.js";
import { callSeeWorkTool, seeworkToolsFor, MAX_OPEN_PROPOSALS, resolveMemoryProposal } from "../src/seeworkTools.js";
import { addMemory, deleteMemory, readMemory, saveSummary, updateMemory } from "../src/projectMemory.js";
import { findBrowser } from "../src/agentPreview.js";
import { Logger, setLogger } from "../src/log.js";
import { memoryScope } from "../src/projectMemory.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;
const sessions: Session[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-tools-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-tools-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-tools-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

function setup(opts: { approvalMode?: "partial" | "full"; scratch?: boolean; engine?: "claude-code" | "gemini" } = {}) {
  const store = new SessionStore(path.join(dataDir, "sessions"));
  const events: ServerEvent[] = [];
  const s = new Session(projectDir, (e) => events.push(e), opts.engine ?? "claude-code", new FakeAdapter(), {
    store,
    approvalMode: opts.approvalMode ?? "full",
    workspace: { mode: "direct", originalDir: projectDir, git: false, ...(opts.scratch ? { scratch: true } : {}) },
  });
  sessions.push(s);
  const call = (name: string, args: unknown = {}) => callSeeWorkTool(s, name, args, new AbortController().signal);
  const ofType = <T extends ServerEvent["type"]>(t: T) => events.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  return { s, events, call, ofType };
}

const waitFor = async (cond: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
};

describe("قائمة أدوات SeeWork", () => {
  it("بدون التفويض: run_checks وupdate_plan وproc_*؛ بدون run_checks في المحادثة السريعة؛ ولا شي في التخطيط أو مع محرّك ما يدعم الخادم", async () => {
    const { s } = setup();
    expect(seeworkToolsFor(s)!.tools.map((t) => t.name).filter((n) => !["preview_screenshot", "browser_page", "page_tests"].includes(n))).toEqual(["run_checks", "update_plan", "proc_start", "proc_logs", "proc_stop", "proc_list", "memory_read", "memory_propose", "add_tasks", "schedule_task", "set_reminder"]);
    const quick = setup({ scratch: true }).s;
    expect(seeworkToolsFor(quick)!.tools.map((t) => t.name)).not.toContain("run_checks");
    s.planning = true;
    expect(seeworkToolsFor(s)).toBeNull();
    s.planning = false;
    // كل المحرّكات تاخذها
    expect(seeworkToolsFor(setup({ engine: "gemini" }).s)!.tools.map((t) => t.name)).toContain("run_checks");
  });

  it("أداة غير معروفة أو غير متاحة، وفي التخطيط: خطأ للوكيل بدون رمي", async () => {
    const { s, call } = setup();
    expect(await call("delegate", { engine: "codex", task: "x" })).toMatchObject({ isError: true, text: expect.stringContaining("Unknown or unavailable") });
    expect(await call("rm_rf")).toMatchObject({ isError: true });
    s.planning = true;
    expect((await call("proc_list")).isError).toBe(true);
  });
});

describe("update_plan", () => {
  it("ينشر خطة الوكيل وتنحفظ في السجل، ويرفض المدخلات الغلط", async () => {
    const { s, call, ofType } = setup();
    const r = await call("update_plan", { steps: [{ step: "Read the code", status: "completed" }, { step: "  Fix   the bug ", status: "in_progress" }, { step: "Run tests", status: "pending" }], explanation: "Found the cause" });
    expect(r).toEqual({ isError: false, text: "Plan updated (1/3 done)." });
    expect(ofType("agent-plan")).toEqual([expect.objectContaining({ steps: [
      { step: "Read the code", status: "completed" }, { step: "Fix the bug", status: "in_progress" }, { step: "Run tests", status: "pending" },
    ], explanation: "Found the cause" })]);
    expect(s.history().some((e) => e.type === "agent-plan")).toBe(true);
    for (const bad of [{}, { steps: [] }, { steps: [{ step: "", status: "pending" }] }, { steps: [{ step: "a", status: "done" }] },
      { steps: [{ step: "a", status: "in_progress" }, { step: "b", status: "in_progress" }] }, { steps: Array.from({ length: 21 }, () => ({ step: "a", status: "pending" })) }]) {
      expect((await call("update_plan", bad)).isError).toBe(true);
    }
    expect(ofType("agent-plan")).toHaveLength(1);
  });
});

describe("run_checks", () => {
  it("الأوامر المضبوطة تنشغّل بدون بطاقة حتى والدور شغّال، والنتيجة ملخّصة للوكيل ومنشورة كبطاقة", async () => {
    writeFileSync(path.join(projectDir, "ok.js"), "console.log('all good')");
    writeFileSync(path.join(projectDir, "fail.js"), "console.error('boom: 2 tests failed'); process.exit(2)");
    writeChecks(memoryScope(projectDir), projectDir, ["node ok.js", "node fail.js"], false);
    const { s, call, ofType } = setup({ approvalMode: "partial" });
    await s.send("ابدأ");
    const r = await call("run_checks");
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Checks failed");
    expect(r.text).toContain("- node ok.js: pass");
    expect(r.text).toContain("- node fail.js: FAIL (exit 2)");
    expect(r.text).toContain("boom: 2 tests failed");
    expect(ofType("tool-request")).toHaveLength(0);
    expect(ofType("checks-result")).toEqual([expect.objectContaining({ ok: false, agent: true })]);
  });

  it("المقترحة (بدون إعداد) تمر على بطاقة أمر؛ الرفض يرجع للوكيل، وبدون مقترح رسالة واضحة", async () => {
    const { s, call, ofType } = setup({ approvalMode: "partial" });
    expect(await call("run_checks")).toMatchObject({ isError: true, text: expect.stringContaining("no checks set up") });
    writeFileSync(path.join(projectDir, "package.json"), JSON.stringify({ scripts: { test: "node -e 0" } }));
    const pending = call("run_checks");
    await waitFor(() => ofType("tool-request").length === 1);
    const card = ofType("tool-request")[0]!;
    expect(card.request).toMatchObject({ tool: "Bash", input: { command: "npm run test" } });
    s.reject(card.request.id);
    expect(await pending).toMatchObject({ isError: true, text: expect.stringContaining("did not approve") });
    expect(ofType("checks-result")).toHaveLength(0);
  });
});

it.skipIf(!findBrowser())("حفظ اختبار متصفح يسأل كل مرة، حتى لو الموقع انوافق عليه قبل، وما يفتحه لغيره", async () => {
  const { s, call, ofType } = setup({ approvalMode: "partial" });
  const origin = "http://localhost:3999";
  s.previewOrigins.add(origin);
  const save = (name: string) => call("page_tests", { action: "save", name, url: `${origin}/`, steps: [{ action: "click", target: "Go" }] });
  const first = save("one");
  await waitFor(() => ofType("tool-request").length === 1);
  const card = ofType("tool-request")[0]!.request;
  expect(card.input).toMatchObject({ description: expect.stringContaining('"one"'), steps: ['1. click "Go"'] });
  s.reject(card.id);
  expect(await first).toMatchObject({ isError: true });
  s.previewOrigins.clear();
  const second = save("two");
  await waitFor(() => ofType("tool-request").length === 2);
  s.approve(ofType("tool-request")[1]!.request.id);
  expect(await second).toMatchObject({ isError: false, text: expect.stringContaining('Saved "two"') });
  expect([...s.previewOrigins]).toEqual([]);
});

describe("عمليات الخلفية", () => {
  const node = (code: string) => `node -e "${code}"`;

  it("proc_start ينتظر النص ويكمّل في الخلفية، proc_logs يقرأ ويفلتر، proc_stop يوقف، proc_list يعرض", async () => {
    const { call } = setup();
    const start = await call("proc_start", {
      command: node("console.log('booting'); setTimeout(() => console.log('Server READY on 4000'), 300); setInterval(() => console.log('tick'), 100)"),
      wait_for: "ready",
      timeout_sec: 20,
    });
    expect(start.isError).toBe(false);
    expect(start.text).toMatch(/^Started p1: running in the background\. Found "ready" after/);
    expect(start.text).toContain("Server READY on 4000");
    const logs = await call("proc_logs", { id: "p1", filter: "ready" });
    const [header, , ...lines] = logs.text.split("\n");
    expect(header).toMatch(/^p1 \(running\): node -e/);
    expect(lines).toEqual(["Server READY on 4000"]);
    expect((await call("proc_list")).text).toMatch(/- p1 \(running, started \d+s ago\)/);
    expect((await call("proc_stop", { id: "p1" })).text).toMatch(/^p1 stopped\./);
    expect((await call("proc_list")).text).toContain("p1 (stopped");
    expect((await call("proc_logs", { id: "nope" })).isError).toBe(true);
  }, 30_000);

  it("أمر ينتهي بخطأ قبل المهلة: exited بكوده ومخرجاته، وisError", async () => {
    const { call } = setup();
    const r = await call("proc_start", { command: node("console.error('bad config'); process.exit(3)"), wait_for: "ready", timeout_sec: 20 });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("exited with code 3");
    expect(r.text).toContain("bad config");
  }, 30_000);

  it("يمر على بطاقة الأمر في الوضع اليدوي؛ الرفض ما يشغّل شي", async () => {
    const { s, call, ofType } = setup({ approvalMode: "partial" });
    const pending = call("proc_start", { command: node("setInterval(() => {}, 1000)") });
    await waitFor(() => ofType("tool-request").length === 1);
    expect(ofType("tool-request")[0]!.request).toMatchObject({ tool: "Bash" });
    s.reject(ofType("tool-request")[0]!.request.id);
    expect(await pending).toMatchObject({ isError: true, text: expect.stringContaining("did not approve") });
    expect(s.agentProcs.list()).toHaveLength(0);
  });

  it("حد العمليات، وإغلاق الجلسة يوقفها كلها", async () => {
    const { s, call } = setup();
    for (let i = 0; i < 4; i++) expect((await call("proc_start", { command: node("setInterval(() => {}, 1000)"), timeout_sec: 0 })).isError).toBe(false);
    expect(await call("proc_start", { command: node("0"), timeout_sec: 0 })).toMatchObject({ isError: true, text: expect.stringContaining("Up to 4") });
    expect(s.agentProcs.running()).toBe(4);
    await s.close();
    expect(s.agentProcs.running()).toBe(0);
    expect(s.agentProcs.list().every((p) => p.exit?.stopped)).toBe(true);
  }, 30_000);

  it("tailLines: آخر الأسطر بعد تنظيف رموز الطرفية، والفلتر بدون حساسية للحروف", () => {
    expect(tailLines("a\n\x1b[31mERROR one\x1b[0m\nb\nerror two\n", 10, "error")).toEqual({ text: "ERROR one\nerror two", total: 2, shown: 2 });
    expect(tailLines("1\n2\n3\n", 2)).toEqual({ text: "2\n3", total: 3, shown: 2 });
  });
});

describe("ذاكرة المشروع", () => {
  it("memory_read: الملاحظات قبل الملخصات، والبحث والنوع، وبدون ملخص الجلسة نفسها", async () => {
    const { s, call } = setup();
    expect((await call("memory_read")).text).toBe("The memory is empty.");
    expect((await call("memory_read", { about: "project" })).text).toBe("This project's memory is empty.");
    const scope = memoryScope(projectDir);
    addMemory(scope, projectDir, "decision", "Use pnpm, not npm");
    addMemory(scope, projectDir, "convention", "Arabic strings live in strings.ts");
    saveSummary(scope, projectDir, "other-session", "Built the project page");
    saveSummary(scope, projectDir, s.id, "This very session");
    const all = (await call("memory_read")).text;
    expect(all).toMatch(/^3 of 3 matching entries:\n- \[convention, \d{4}-\d\d-\d\d, id [0-9a-f]{8}\] Arabic strings live in strings\.ts\n- \[decision, [^\]]+\] Use pnpm, not npm\n- \[summary, [^\]]+\] Built the project page$/);
    expect(all).not.toContain("This very session");
    expect((await call("memory_read", { query: "PNPM" })).text).toContain("1 of 1 matching entry:");
    expect((await call("memory_read", { kind: "summary" })).text).toContain("Built the project page");
    expect((await call("memory_read", { query: "rust" })).text).toBe("No memory entries match (3 in total).");
    // انحفظت بنفس اللحظة: الأخيرة أول
    vi.spyOn(Date, "now").mockReturnValue(Date.now());
    addMemory(scope, projectDir, "note", "same moment 1");
    addMemory(scope, projectDir, "note", "same moment 2");
    vi.mocked(Date.now).mockRestore();
    expect((await call("memory_read", { query: "same moment" })).text).toMatch(/same moment 2[^]*same moment 1/);
  });

  it("memory_propose: بطاقة بدون حفظ؛ القبول يحفظ والتجاهل لا، والقرار مرة وحدة وينحفظ في السجل", async () => {
    const { s, call, ofType } = setup();
    const scope = memoryScope(projectDir);
    const r = await call("memory_propose", { kind: "convention", text: "Every shell command needs a timeout.", reason: "Agents hang otherwise" });
    expect(r).toMatchObject({ isError: false, text: expect.stringContaining("only if they accept") });
    const [p] = ofType("memory-proposal");
    expect(p).toMatchObject({ kind: "convention", text: "Every shell command needs a timeout.", reason: "Agents hang otherwise" });
    expect(readMemory(scope)).toHaveLength(0);
    // تكرار نفس الاقتراح
    expect((await call("memory_propose", { kind: "note", text: "every shell   command needs a timeout." })).text).toContain("already proposed");
    const entries = resolveMemoryProposal(s, p!.id, true);
    expect(entries!.entries).toEqual([expect.objectContaining({ kind: "convention", text: "Every shell command needs a timeout.", sessionId: s.id })]);
    expect(ofType("memory-proposal-resolved")).toEqual([expect.objectContaining({ id: p!.id, accepted: true })]);
    expect(() => resolveMemoryProposal(s, p!.id, false)).toThrow("حُسم");
    // موجود في الذاكرة الحين
    expect((await call("memory_propose", { kind: "note", text: "Every shell command needs a timeout." })).text).toContain("already in the project's memory");
    await call("memory_propose", { kind: "note", text: "Second idea" });
    const second = ofType("memory-proposal")[1]!;
    expect(resolveMemoryProposal(s, second.id, false)).toBeNull();
    expect(readMemory(scope)).toHaveLength(1);
    expect(s.history().filter((e) => e.type === "memory-proposal" || e.type === "memory-proposal-resolved")).toHaveLength(4);
    expect(() => resolveMemoryProposal(s, "nope", true)).toThrow("لم نعثر");
  });

  it("الذاكرة العامة: اقتراح عن المستخدم ينحفظ فيها بس، وتنقرا معلّمة", async () => {
    const { s, call, ofType } = setup();
    addMemory(memoryScope(projectDir), projectDir, "note", "Reply in Arabic");
    // نفس النص في ذاكرة المشروع ما يمنع حفظه للكل
    expect((await call("memory_propose", { about: "user", kind: "convention", text: "Reply in Arabic" })).text).toContain("general memory");
    const [p] = ofType("memory-proposal");
    expect(p).toMatchObject({ general: true, text: "Reply in Arabic" });
    expect(resolveMemoryProposal(s, p!.id, true)).toMatchObject({ scope: "general", dir: null, entries: [{ text: "Reply in Arabic" }] });
    expect(readMemory(memoryScope(projectDir))).toHaveLength(1);
    expect((await call("memory_propose", { about: "user", kind: "note", text: "reply in arabic" })).text).toContain("already in the general memory");
    expect((await call("memory_read", { about: "user" })).text).toMatch(/^1 of 1 matching entry:\n- \[user, convention, [^\]]*id [0-9a-f]{8}\] Reply in Arabic$/);
    expect((await call("memory_read")).text).toContain("2 of 2");
    expect((await call("memory_propose", { about: "world", kind: "note", text: "x" })).isError).toBe(true);
  });

  it("اقتراح تعديل وحذف: ما يتغيّر شي قبل الموافقة، وبطاقة قديمة ما تكتب فوق تعديل المستخدم", async () => {
    const { s, call, ofType } = setup();
    const scope = memoryScope(projectDir);
    addMemory(scope, projectDir, "decision", "Use npm");
    addMemory(scope, projectDir, "note", "Port is 3000");
    const id = (text: string) => readMemory(scope).find((e) => e.text === text)!.id;
    const last = () => ofType("memory-proposal").at(-1)!;
    expect((await call("memory_propose", { action: "edit", id: id("Use npm").slice(0, 8), text: "Use pnpm, not npm", reason: "Switched" })).isError).toBe(false);
    expect(last()).toMatchObject({ action: "edit", kind: "decision", before: "Use npm", text: "Use pnpm, not npm", entry: id("Use npm") });
    expect((await call("memory_propose", { action: "delete", id: id("Use npm") })).text).toContain("already waiting");
    expect(readMemory(scope)).toHaveLength(2);
    expect(resolveMemoryProposal(s, last().id, true)!.entries.map((e) => [e.kind, e.text])).toEqual([["decision", "Use pnpm, not npm"], ["note", "Port is 3000"]]);

    await call("memory_propose", { action: "delete", id: id("Port is 3000") });
    const stale = last();
    updateMemory(scope, projectDir, id("Port is 3000"), { text: "Port is 4000" });
    expect(() => resolveMemoryProposal(s, stale.id, true)).toThrow("تغيّر هذا المدخل");
    expect(readMemory(scope)).toHaveLength(2);
    expect(resolveMemoryProposal(s, stale.id, false)).toBeNull();
    // السر ينخفي في البطاقة، فالنص المعروض نفسه بعد التعديل، والبصمة تعرف الفرق
    addMemory(scope, projectDir, "note", "api_key=abcdefghijklmnop1234");
    await call("memory_propose", { action: "delete", id: id("api_key=abcdefghijklmnop1234") });
    const hidden = last();
    updateMemory(scope, projectDir, hidden.entry!, { text: "api_key=zyxwvutsrqponmlk9876" });
    expect(hidden.before).not.toContain("abcdefgh");
    expect(() => resolveMemoryProposal(s, hidden.id, true)).toThrow("تغيّر هذا المدخل");
    resolveMemoryProposal(s, hidden.id, false);
    deleteMemory(scope, projectDir, hidden.entry!);
    await call("memory_propose", { action: "delete", id: id("Port is 4000") });
    expect(resolveMemoryProposal(s, last().id, true)!.entries.map((e) => e.text)).toEqual(["Use pnpm, not npm"]);

    saveSummary(scope, projectDir, "other", "Built it");
    for (const bad of [{ action: "edit", id: "nope", text: "x" }, { action: "delete" }, { action: "edit", id: id("Built it"), text: "x" }, { action: "edit", id: id("Use pnpm, not npm"), text: " " }, { action: "wipe" }]) expect((await call("memory_propose", bad)).isError, JSON.stringify(bad)).toBe(true);
  });

  it("memory_propose: مدخلات غلط، وحد الاقتراحات المفتوحة", async () => {
    const { call } = setup();
    for (const bad of [{ kind: "summary", text: "x" }, { kind: "note", text: "  " }, { kind: "note" }, { kind: "note", text: "x".repeat(5000) }]) {
      expect((await call("memory_propose", bad)).isError).toBe(true);
    }
    for (let i = 0; i < MAX_OPEN_PROPOSALS; i++) expect((await call("memory_propose", { kind: "note", text: `idea ${i}` })).isError).toBe(false);
    expect(await call("memory_propose", { kind: "note", text: "one more" })).toMatchObject({ isError: true, text: expect.stringContaining("already waiting") });
  });

  it("بعد إعادة تشغيل الخادم: الاقتراح يتقرر من سجل الجلسة", async () => {
    const { s, call } = setup();
    await call("memory_propose", { kind: "decision", text: "Ship on Fridays" });
    const id = s.history().find((e) => e.type === "memory-proposal")!.id as string;
    const store = new SessionStore(path.join(dataDir, "sessions"));
    const again = new Session(projectDir, () => {}, "claude-code", new FakeAdapter(), { store, restore: store.listMeta().find((m) => m.id === s.id)!, workspace: { mode: "direct", originalDir: projectDir, git: false } });
    sessions.push(again);
    expect(resolveMemoryProposal(again, id, true)!.entries).toEqual([expect.objectContaining({ text: "Ship on Fridays" })]);
  });
});
