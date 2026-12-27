import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type HistoryEvent, type ServerEvent, type SessionInfo } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { MAX_MERGE_NOTES, notesPrompt, parseNotes, readMergeNotes } from "../src/mergeNotes.js";
import { addMemory, memoryScope, readMemory } from "../src/projectMemory.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

describe("اقتراحات الذاكرة بعد الدمج: الرسالة والرد", () => {
  it("يقرأ القائمة حتى لو حولها كلام، ويتجاهل الناقص، وبحد أقصى", () => {
    const note = (text: string, kind = "note") => ({ kind, text, reason: "r" });
    expect(parseNotes("[]")).toEqual([]);
    expect(parseNotes('See [1] first.\n```json\n[{"kind":"decision","text":" Use [pnpm] ","reason":" "}]\n```')).toEqual([{ kind: "decision", text: "Use [pnpm]" }]);
    expect(parseNotes(JSON.stringify([note("a"), note("b", "summary"), note(""), note("x".repeat(601)), "z", null, note("c")]))!.map((n) => n.text)).toEqual(["a", "c"]);
    expect(parseNotes(JSON.stringify(Array.from({ length: 9 }, (_, i) => note(`n${i}`))))).toHaveLength(MAX_MERGE_NOTES);
    for (const bad of ["", "nothing to add", "[oops", '{"kind":"note"}']) expect(parseNotes(bad), bad).toBeNull();
  });

  it("بدون تغييرات ما فيه رسالة", () => {
    expect(notesPrompt([{ type: "user-text", sessionId: "s", text: "hi" } as HistoryEvent], [])).toBeNull();
  });
});

describe("بعد دمج فعلي عبر الخادم", () => {
  let dirs: string[];
  let proj: string;
  let h: ServerHandle;
  let ws: WebSocket;
  let got: ServerEvent[];
  let adapters: FakeAdapter[];
  const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const of = <T extends ServerEvent["type"]>(type: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === type);
  const session = (): SessionInfo => of("session").at(-1)!.session;
  async function waitFor(cond: () => boolean) {
    const end = Date.now() + 15_000;
    while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(cond()).toBe(true);
  }
  beforeEach(async () => {
    dirs = ["data", "proj", "log"].map((n) => mkdtempSync(path.join(os.tmpdir(), `seework-notes-${n}-`)));
    proj = dirs[1]!;
    process.env.SEEWORK_DATA_DIR = dirs[0];
    setLogger(new Logger({ dir: dirs[2]!, level: "debug", console: false }));
    git("init", "-q", "-b", "main");
    for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["core.autocrlf", "false"]] as const) git("config", k, v);
    writeFileSync(path.join(proj, "a.txt"), "1\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    adapters = [];
    got = [];
    h = await startServer({
      port: 0, host: "127.0.0.1", checkEngines: async () => [{ engine: "claude-code", state: "ready" }],
      createAdapter: () => {
        const a = new FakeAdapter();
        adapters.push(a);
        return a;
      },
    });
    ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
  });
  afterEach(async () => {
    ws.terminate();
    await h.stop();
    // سطر «انقطع اتصال» يوصل بعد الإيقاف بلحظات؛ بدون مسجّلنا ينكتب في مجلد البيانات بعد حذفه
    await new Promise((r) => setTimeout(r, 100));
    setLogger(null);
    for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  /** جلسة بنسخة مستقلة: طلب وتعديل بموافقة، ثم دمج */
  async function mergeWork(on: boolean) {
    send({ type: "set-project-config", path: proj, mergeNotes: on });
    await waitFor(() => of("folder-info").length === 1);
    expect(of("folder-info")[0]!.info.mergeNotes).toBe(on);
    send({ type: "start-session", cwd: proj });
    await waitFor(() => of("session").length > 0 && adapters.length === 1);
    const s = session();
    send({ type: "prompt", sessionId: s.id, text: "Set a.txt to 2, we always end files with a newline" });
    await waitFor(() => adapters[0]!.sent.length === 1);
    const file = path.join(s.cwd, "a.txt");
    const edit = adapters[0]!.host.requestApproval({ kind: "edit", files: [{ filePath: file, change: "content", after: "2\n" }], signal: new AbortController().signal } as never);
    await waitFor(() => of("edit-request").length === 1);
    send({ type: "approve", sessionId: s.id, id: of("edit-request")[0]!.edit.id });
    expect((await edit).approved).toBe(true);
    writeFileSync(file, "2\n");
    adapters[0]!.host.onTurnDone({ isError: false });
    await waitFor(() => session().status === "idle");
    send({ type: "merge-workspace", sessionId: s.id, message: "two" });
    await waitFor(() => of("workspace-result").length === 1);
    expect(of("workspace-result")[0]).toMatchObject({ ok: true });
    return s;
  }

  it("مطفّي: الدمج ما يشغّل محرّكاً ثانياً", async () => {
    expect(readMergeNotes(memoryScope(proj))).toBe(false);
    await mergeWork(false);
    await new Promise((r) => setTimeout(r, 300));
    expect(adapters).toHaveLength(1);
  }, 30_000);

  it("مفعّل: محرّك جديد للقراءة فقط في المشروع الأصلي، والاقتراح ينحفظ بعد الموافقة بس", async () => {
    const scope = memoryScope(proj);
    addMemory(scope, proj, "note", "Known already");
    const s = await mergeWork(true);
    await waitFor(() => adapters[1]?.sent.length === 1);
    const a = adapters[1]!;
    expect(a.options).toMatchObject({ planMode: true });
    expect(path.resolve(a.options.cwd).toLowerCase()).toBe(path.resolve(proj).toLowerCase());
    expect(a.sent[0]).toContain("we always end files with a newline");
    expect(a.sent[0]).toContain("- Known already");
    expect(a.sent[0]).toMatch(/-1\n\+2/);
    const signal = new AbortController().signal;
    const ask = (tool: string, input: Record<string, unknown>) => a.host.requestApproval({ kind: "tool", tool, input, signal } as never);
    expect((await ask("Bash", { command: "echo hi" })).approved).toBe(false);
    expect((await ask("Read", { file_path: path.join(os.tmpdir(), "x") })).approved).toBe(false);
    expect((await ask("Read", { file_path: path.join(proj, "a.txt") })).approved).toBe(true);
    a.host.onText(JSON.stringify([{ kind: "convention", text: "Files end with a newline" }, { kind: "note", text: "known  ALREADY" }]));
    a.host.onTurnDone({ isError: false });
    await waitFor(() => a.closed);
    expect(of("memory-proposal").map((p) => p.text)).toEqual(["Files end with a newline"]);
    expect(readMemory(scope).map((e) => e.text)).not.toContain("Files end with a newline");
    send({ type: "resolve-memory-proposal", sessionId: s.id, id: of("memory-proposal")[0]!.id, accept: true });
    await waitFor(() => readMemory(scope).some((e) => e.text === "Files end with a newline" && e.kind === "convention"));
  }, 30_000);

  it("إيقاف الخادم وسط الاقتراح يقفل محرّكه، والدمج باقي", async () => {
    await mergeWork(true);
    await waitFor(() => adapters[1]?.sent.length === 1);
    expect(git("show", "main:a.txt")).toBe("2\n");
    await h.stop();
    expect(adapters[1]!.closed).toBe(true);
    expect(of("memory-proposal")).toEqual([]);
    expect(of("error")).toEqual([]);
  }, 30_000);
});
