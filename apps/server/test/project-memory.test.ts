import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type HistoryEvent, type MemoryEntry, type ServerEvent } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import {
  GENERAL_PROMPT_CHARS,
  generalMemory,
  MAX_SUMMARIES,
  MemoryError,
  QUICK_CHATS_SCOPE,
  addMemory,
  deleteMemory,
  memoryPrompt,
  memoryScope,
  readMemory,
  saveSummary,
  summarizeHistory,
  updateMemory,
  chatMemoryScope,
  removeChatMemory,
} from "../src/projectMemory.js";
import { startServer } from "../src/server.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-memory-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "seework-memory-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-memory-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(() => {
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true });
});

const sid = "s1";
const ev = (e: Record<string, unknown>) => ({ sessionId: sid, ...e }) as HistoryEvent;

describe("ذاكرة المشروع: التخزين", () => {
  it("المفتاح من المجلد الأصلي (بدون فرق الأحرف في ويندوز)، والمحادثات السريعة لها نطاق واحد", () => {
    expect(memoryScope(null)).toBe(QUICK_CHATS_SCOPE);
    expect(memoryScope(projectDir)).toMatch(/^[0-9a-f]{24}$/);
    expect(memoryScope(projectDir + path.sep)).toBe(memoryScope(projectDir));
    if (process.platform === "win32") expect(memoryScope(projectDir.toUpperCase())).toBe(memoryScope(projectDir));
    expect(memoryScope(path.join(projectDir, "other"))).not.toBe(memoryScope(projectDir));
  });

  it("إضافة وتعديل وحذف، داخل مجلد البيانات مو المشروع", () => {
    const scope = memoryScope(projectDir);
    let entries = addMemory(scope, projectDir, "decision", "  نستخدم pnpm فقط  ", sid);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "decision", text: "نستخدم pnpm فقط", sessionId: sid });
    expect(readdirSync(path.join(dataDir, "memory"))).toEqual([`${scope}.json`]);
    expect(readdirSync(projectDir)).toEqual([]);
    const id = entries[0]!.id;
    entries = updateMemory(scope, projectDir, id, { text: "pnpm فقط، بدون npm", kind: "convention" });
    expect(entries[0]).toMatchObject({ kind: "convention", text: "pnpm فقط، بدون npm", edited: true });
    expect(readMemory(scope)).toEqual(entries);
    expect(deleteMemory(scope, projectDir, id)).toEqual([]);
    expect(readMemory(scope)).toEqual([]);
  });

  it("يرفض النص الفاضي والنوع الغلط، والمستخدم ما يكتب ملخصاً بنفسه", () => {
    const scope = memoryScope(projectDir);
    expect(() => addMemory(scope, projectDir, "note", "   ")).toThrow(MemoryError);
    expect(() => addMemory(scope, projectDir, "secret", "x")).toThrow(MemoryError);
    expect(() => addMemory(scope, projectDir, "summary", "x")).toThrow(MemoryError);
    expect(() => updateMemory(scope, projectDir, "missing", { text: "x" })).toThrow(MemoryError);
    const [e] = addMemory(scope, projectDir, "note", "x".repeat(10_000));
    expect(e!.text.length).toBeLessThanOrEqual(4001);
  });

  it("ملف تالف = ذاكرة فاضية بدل ما يطيح", () => {
    const scope = memoryScope(projectDir);
    addMemory(scope, projectDir, "note", "x");
    const file = path.join(dataDir, "memory", `${scope}.json`);
    writeFileSync(file, "{not json");
    expect(readMemory(scope)).toEqual([]);
  });

  it("ملخص الجلسة: مدخل واحد لكل جلسة يتحدّث، وما يكتب فوق تعديل المستخدم إلا بطلبه", () => {
    const scope = memoryScope(projectDir);
    expect(saveSummary(scope, projectDir, sid, "v1")).toHaveLength(1);
    expect(saveSummary(scope, projectDir, sid, "v1")).toBeNull();
    const entries = saveSummary(scope, projectDir, sid, "v2")!;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "summary", text: "v2", sessionId: sid });
    updateMemory(scope, projectDir, entries[0]!.id, { text: "عدّلته بيدي" });
    expect(saveSummary(scope, projectDir, sid, "v3")).toBeNull();
    expect(readMemory(scope)[0]!.text).toBe("عدّلته بيدي");
    const forced = saveSummary(scope, projectDir, sid, "v3", { force: true })!;
    expect(forced[0]).toMatchObject({ text: "v3" });
    expect(forced[0]!.edited).toBeUndefined();
  });

  it(`يحتفظ بآخر ${MAX_SUMMARIES} ملخص ويحذف الأقدم، والملاحظات ما تتأثر`, () => {
    const scope = memoryScope(projectDir);
    addMemory(scope, projectDir, "decision", "قرار قديم");
    for (let i = 0; i < MAX_SUMMARIES + 5; i++) saveSummary(scope, projectDir, `s${i}`, `ملخص ${i}`);
    const entries = readMemory(scope);
    const summaries = entries.filter((e) => e.kind === "summary");
    expect(summaries).toHaveLength(MAX_SUMMARIES);
    expect(summaries.some((e) => e.sessionId === "s0")).toBe(false);
    expect(summaries.some((e) => e.sessionId === `s${MAX_SUMMARIES + 4}`)).toBe(true);
    expect(entries.some((e) => e.kind === "decision")).toBe(true);
  });
});

describe("ذاكرة المشروع: الملخص والتعليمات", () => {
  it("الملخص من السجل بدون نموذج: الهدف وآخر طلب والملفات المقبولة والفحوص وآخر رد", () => {
    const events = [
      ev({ type: "user-text", text: "أضف زر تسجيل الخروج" }),
      ev({ type: "edit-request", edit: { id: "e1", tool: "Edit", filePath: "src/a.ts", before: "", after: "x", more: [{ tool: "Write", filePath: "src/b.ts", before: "", after: "y" }] } }),
      ev({ type: "approval-resolved", id: "e1", approved: true }),
      ev({ type: "edit-request", edit: { id: "e2", tool: "Edit", filePath: "src/rejected.ts", before: "", after: "x" } }),
      ev({ type: "approval-resolved", id: "e2", approved: false }),
      ev({ type: "tool-use", tool: "Bash", summary: "pnpm test" }),
      ev({ type: "tool-use", tool: "Read", summary: "src/a.ts" }),
      ev({ type: "shell-changes", id: "c1", command: "pnpm fmt", note: "changed", files: [{ path: "src/c.ts", status: "modified", before: "", after: "" }] }),
      ev({ type: "turn-done", usage: {} }),
      ev({ type: "user-text", text: "وأضف اختبار" }),
      ev({ type: "assistant-text", text: "خلصت، كل الاختبارات تمر." }),
      ev({ type: "turn-done", usage: {} }),
    ];
    const s = summarizeHistory(events, { engine: "claude-code", branch: "seework/abc" })!;
    expect(s).toContain("claude-code · branch seework/abc · 2 turns");
    expect(s).toContain("Goal: أضف زر تسجيل الخروج");
    expect(s).toContain("Last request: وأضف اختبار");
    expect(s).toContain("Files changed (3): src/a.ts, src/b.ts, src/c.ts");
    expect(s).not.toContain("rejected.ts");
    expect(s).toContain("Checks run: pnpm test");
    expect(s).toContain("agent's last reply): خلصت، كل الاختبارات تمر.");
    expect(summarizeHistory([ev({ type: "notice", text: "x" })])).toBeNull();
  });

  it("مدخل أطول من المكان ينقص، وما يمنع اللي بعده", () => {
    const at = (n: number, text: string) => ({ id: `e${n}`, kind: "note" as const, text, at: n });
    const out = memoryPrompt([at(1, "short note"), at(2, "x".repeat(4000))], { general: true });
    expect(out).toContain("short note");
    expect(out).toMatch(/x{200,}…/);
    expect(out.length).toBeLessThanOrEqual(3000);
  });

  it("نص التعليمات: ملاحظات المستخدم أولاً ثم الملخصات، الأحدث أولاً، بدون ملخص الجلسة نفسها وضمن الحد", () => {
    const at = Date.now();
    const entries: MemoryEntry[] = [
      { id: "1", kind: "summary", text: "ملخص قديم", at: at - 3000, sessionId: "old" },
      { id: "2", kind: "summary", text: "ملخص جديد", at: at - 1000, sessionId: "new" },
      { id: "3", kind: "summary", text: "ملخصي", at, sessionId: "me" },
      { id: "4", kind: "convention", text: "الواجهة بالعربي", at: at - 5000 },
      { id: "5", kind: "decision", text: "SQLite بدل Postgres", at: at - 9000 },
    ];
    const p = memoryPrompt(entries, { exclude: "me" });
    expect(p.startsWith("# SeeWork project memory")).toBe(true);
    expect(p).not.toContain("ملخصي");
    const order = ["## Decisions", "SQLite", "## Conventions", "الواجهة بالعربي", "## Earlier sessions", "ملخص جديد", "ملخص قديم"].map((t) => p.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(memoryPrompt([])).toBe("");
    expect(memoryPrompt([entries[2]!], { exclude: "me" })).toBe("");
    // الحد: الأقدم يُقص
    const small = memoryPrompt(entries, { exclude: "me", maxChars: 420 });
    expect(small.length).toBeLessThanOrEqual(420);
    expect(small).toContain("SQLite");
    expect(small).not.toContain("ملخص قديم");
  });
});

describe("ذاكرة المشروع في الجلسة", () => {
  it("دور المساعد العائم في تعليمات محادثته هو بس", () => {
    const memory = (assistant?: true) => {
      const adapter = new FakeAdapter();
      new Session(projectDir, () => {}, "claude-code", adapter, { workspace: { mode: "direct", originalDir: projectDir, git: false, scratch: true, ...(assistant ? { assistant } : {}) } });
      return adapter.options.memory!();
    };
    expect(memory(true)).toContain("You are the SeeWork assistant");
    expect(memory()).not.toContain("SeeWork assistant");
  });

  it("تنضاف لخيارات المحرّك، وملخص الجلسة ينكتب بعد كل دور ويُبث، والجلسة الجاية تلقاه", async () => {
    const store = new SessionStore(path.join(dataDir, "sessions"));
    const scope = memoryScope(projectDir);
    addMemory(scope, projectDir, "decision", "نستخدم pnpm فقط");
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const s = new Session(projectDir, (e) => events.push(e), "claude-code", adapter, { store, workspace: { mode: "direct", originalDir: projectDir, git: false } });
    expect(s.memory).toEqual({ scope, dir: projectDir });
    expect(adapter.options.memory?.()).toContain("نستخدم pnpm فقط");

    await s.send("أصلح خطأ الدخول");
    adapter.host.onToolUse("Bash", "pnpm test");
    adapter.host.onText("أصلحته والاختبارات تمر.");
    adapter.host.onTurnDone({ isError: false });
    const summary = readMemory(scope).find((e) => e.kind === "summary")!;
    expect(summary).toMatchObject({ sessionId: s.id });
    expect(summary.text).toContain("Goal: أصلح خطأ الدخول");
    expect(summary.text).toContain("Checks run: pnpm test");
    expect(events.some((e) => e.type === "memory" && e.scope === scope && e.entries.length === 2)).toBe(true);
    // الجلسة نفسها ما تلقى ملخصها، والجديدة على نفس المشروع تلقاه
    expect(adapter.options.memory?.()).not.toContain("أصلح خطأ الدخول");
    const next = new FakeAdapter();
    new Session(projectDir, () => {}, "claude-code", next, { store, workspace: { mode: "direct", originalDir: projectDir, git: false } });
    const text = next.options.memory?.() ?? "";
    expect(text).toContain("Goal: أصلح خطأ الدخول");
    expect(text).toContain("نستخدم pnpm فقط");
    // ملف الذاكرة في مجلد البيانات فقط
    expect(existsSync(path.join(dataDir, "memory", `${scope}.json`))).toBe(true);
    expect(readFileSync(path.join(dataDir, "memory", `${scope}.json`), "utf8")).toContain("pnpm");
  });

  it("الذاكرة العامة توصل لأي مشروع وللمحادثة السريعة قبل ذاكرتهم، وما تتسرب لها ذاكرة مشروع، ولها حدها", async () => {
    const g = generalMemory();
    addMemory(g.scope, "", "convention", "جاوبني باختصار");
    addMemory(memoryScope(projectDir), projectDir, "decision", "نستخدم pnpm فقط");
    const store = new SessionStore(path.join(dataDir, "sessions"));
    const text = (scratch: boolean) => {
      const a = new FakeAdapter();
      new Session(projectDir, () => {}, "claude-code", a, { store, workspace: { mode: "direct", originalDir: projectDir, git: false, ...(scratch ? { scratch: true } : {}) } });
      return a.options.memory?.() ?? "";
    };
    expect(text(false)).toMatch(/^# About the user[\s\S]*جاوبني باختصار[\s\S]*# SeeWork project memory[\s\S]*نستخدم pnpm فقط/);
    expect(text(true)).toContain("جاوبني باختصار");
    expect(text(true)).not.toContain("pnpm");
    // ملخصات الجلسات ما تدخلها
    const s = new Session(projectDir, () => {}, "claude-code", new FakeAdapter(), { store, workspace: { mode: "direct", originalDir: projectDir, git: false } });
    await s.send("سؤال");
    s.saveSummary(true);
    expect(readMemory(g.scope).map((e) => e.kind)).toEqual(["convention"]);
    for (let i = 0; i < 20; i++) addMemory(g.scope, "", "note", `${i} ${"x".repeat(400)}`);
    const p = memoryPrompt(readMemory(g.scope), { general: true });
    expect(p.length).toBeLessThanOrEqual(GENERAL_PROMPT_CHARS);
    expect(p).toContain("19 x");
  });

  it("المحادثة خارج المشاريع ذاكرتها لها لحالها، وتاخذ ملاحظاتها من الملف المشترك القديم", () => {
    const s = new Session(projectDir, () => {}, "claude-code", new FakeAdapter(), { workspace: { mode: "direct", originalDir: projectDir, git: false, scratch: true } });
    expect(s.memory).toEqual({ scope: chatMemoryScope(s.id), dir: null });
    const old = (id: string, sessionId: string) => ({ id, kind: "summary", text: `من ${sessionId}`, at: 1, sessionId });
    mkdirSync(path.join(dataDir, "memory"), { recursive: true });
    writeFileSync(path.join(dataDir, "memory", `${QUICK_CHATS_SCOPE}.json`), JSON.stringify({ entries: [old("1", s.id), old("2", "other")] }));
    expect(readMemory(s.memory.scope).map((e) => e.id)).toEqual(["1"]);
    writeFileSync(path.join(dataDir, "memory", `${s.memory.scope}.json`), JSON.stringify({ entries: [] }));
    expect(readMemory(s.memory.scope)).toEqual([]);
    removeChatMemory(s.id);
    expect(existsSync(path.join(dataDir, "memory", `${s.memory.scope}.json`))).toBe(false);
  });
});

describe("أوامر الذاكرة عبر الخادم", () => {
  it("get/add/update/delete/save-summary: الرد للطالب، والتغيير يُبث لكل النوافذ، والرفض برسالة", async () => {
    const h = await startServer({
      port: 0,
      host: "127.0.0.1",
      checkEngines: async () => [],
      createAdapter: () => new FakeAdapter(),
    });
    const open = async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
      const got: ServerEvent[] = [];
      ws.on("message", (m) => got.push(JSON.parse(m.toString())));
      await new Promise((r) => ws.once("open", r));
      await waitFor(() => got.some((e) => e.type === "sync"));
      const memory = () => got.filter((e): e is Extract<ServerEvent, { type: "memory" }> => e.type === "memory");
      return { ws, got, memory, send: (cmd: ClientCommand) => ws.send(JSON.stringify(cmd)) };
    };
    try {
      const a = await open();
      const b = await open();
      a.send({ type: "start-session", cwd: projectDir, isolation: "direct" });
      await waitFor(() => a.got.some((e) => e.type === "session"));
      const id = (a.got.find((e) => e.type === "session") as Extract<ServerEvent, { type: "session" }>).session.id;

      a.send({ type: "get-memory", sessionId: id });
      await waitFor(() => a.memory().length === 1);
      expect(a.memory()[0]).toMatchObject({ sessionId: id, scope: memoryScope(projectDir), dir: path.resolve(projectDir), entries: [] });
      expect(b.memory()).toHaveLength(0);

      a.send({ type: "add-memory", sessionId: id, kind: "decision", text: "قرار مهم" });
      await waitFor(() => a.memory().length === 2 && b.memory().length === 1);
      const entry = b.memory()[0]!.entries[0]!;
      expect(entry).toMatchObject({ kind: "decision", text: "قرار مهم" });

      a.send({ type: "update-memory", sessionId: id, id: entry.id, text: "قرار معدّل" });
      await waitFor(() => b.memory().length === 2);
      expect(b.memory()[1]!.entries[0]!.text).toBe("قرار معدّل");

      a.send({ type: "add-memory", sessionId: id, kind: "note", text: "  " });
      await waitFor(() => a.memory().some((e) => e.error));
      expect(a.memory().find((e) => e.error)!.entries).toHaveLength(1);
      expect(b.memory()).toHaveLength(2);

      a.send({ type: "save-summary", sessionId: id });
      a.send({ type: "delete-memory", sessionId: id, id: entry.id });
      await waitFor(() => b.memory().length === 3);
      expect(b.memory()[2]!.entries).toEqual([]);

      // العامة: نفس الأوامر بملفها، وذاكرة المشروع ما تتأثر
      a.send({ type: "add-memory", sessionId: id, general: true, kind: "note", text: "عني" });
      await waitFor(() => b.memory().length === 4);
      expect(b.memory()[3]).toMatchObject({ scope: "general", dir: null, entries: [{ text: "عني" }] });
      expect(readMemory(memoryScope(projectDir)).filter((e) => e.kind !== "summary")).toEqual([]);
      a.send({ type: "delete-memory", sessionId: id, general: true, id: b.memory()[3]!.entries[0]!.id });
      await waitFor(() => b.memory().length === 5);
      expect(b.memory()[4]!.entries).toEqual([]);
      a.ws.close();
      b.ws.close();
    } finally {
      await h.stop();
    }
  });
});

async function waitFor(cond: () => boolean) {
  for (let i = 0; i < 150 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
}
