import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type EngineStatus, type HistoryEvent, type ServerEvent } from "@kecode/shared";
import type { EngineHost, EngineStartOptions, SavedAttachment } from "../src/engines/types.js";
import { Logger, scope, setLogger } from "../src/log.js";
import { buildDiff, changesFromHistory, readInside, reviewPrompt } from "../src/review.js";
import { startServer } from "../src/server.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let projectDir: string;
let logDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-review-data-"));
  projectDir = mkdtempSync(path.join(os.tmpdir(), "kecode-review-proj-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "kecode-review-log-"));
  process.env.KECODE_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(() => {
  setLogger(null);
  for (const d of [dataDir, projectDir, logDir]) rmSync(d, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
}

const ev = (e: Record<string, unknown>) => ({ sessionId: "s", ...e }) as HistoryEvent;
const edit = (id: string, filePath: string, before: string, after: string, tool = "Edit") => ev({ type: "edit-request", edit: { id, tool, filePath, before, after } });
const ok = (id: string, approved = true) => ev({ type: "approval-resolved", id, approved });

/** محرّك مراجِع وهمي: يسجّل خياراته ورسالته، ويرد (أو يطلب أدوات) بالسيناريو اللي نعطيه */
class ReviewerAdapter extends FakeAdapter {
  decisions: unknown[] = [];
  constructor(private readonly script: (host: EngineHost, self: ReviewerAdapter) => Promise<void> | void) {
    super();
  }
  override start(options: EngineStartOptions, host: EngineHost) {
    super.start(options, host);
  }
  override send(text: string, attachments: SavedAttachment[]) {
    super.send(text, attachments);
    void Promise.resolve().then(() => this.script(this.host, this));
  }
}

describe("مراجعة بمحرّك ثاني: التغييرات والرسالة", () => {
  it("من السجل: التعديلات المقبولة وملفات الأوامر، أول محتوى قبل وآخر محتوى بعد، وآخر دور فيه تغييرات", () => {
    const events = [
      ev({ type: "user-text", text: "الدور الأول" }),
      edit("e1", "a.ts", "one", "two"),
      ok("e1"),
      edit("e2", "rejected.ts", "x", "y"),
      ok("e2", false),
      ev({ type: "user-text", text: "الدور الثاني" }),
      edit("e3", "a.ts", "two", "three"),
      ok("e3"),
      ev({ type: "shell-changes", id: "c", command: "gen", note: "changed", files: [{ path: "gen.txt", status: "added", before: "", after: "new" }, { path: "logo.png", status: "modified", before: "", after: "", binary: true }] }),
      edit("e4", "old.ts", "bye", "", "Delete"),
      ok("e4"),
      ev({ type: "user-text", text: "سؤال بدون تعديل" }),
      ev({ type: "assistant-text", text: "جواب" }),
    ];
    const session = changesFromHistory(events, "session");
    expect(session.map((f) => [f.path, f.status, f.before, f.after])).toEqual([
      ["a.ts", "modified", "one", "three"],
      ["gen.txt", "added", "", "new"],
      ["logo.png", "modified", "", ""],
      ["old.ts", "deleted", "bye", ""],
    ]);
    expect(session.find((f) => f.path === "logo.png")?.partial).toBe(true);
    const turn = changesFromHistory(events, "turn");
    expect(turn.map((f) => [f.path, f.before, f.after])).toEqual([
      ["a.ts", "two", "three"],
      ["gen.txt", "", "new"],
      ["logo.png", "", ""],
      ["old.ts", "bye", ""],
    ]);
    expect(changesFromHistory([ev({ type: "user-text", text: "x" })], "turn")).toEqual([]);
  });

  it("buildDiff: diff موحّد ضمن الحد، والباقي والملفات بدون محتوى بأسمائها", () => {
    const { diff, omitted } = buildDiff([
      { path: "a.ts", before: "one\n", after: "two\n", status: "modified" },
      { path: "big.ts", before: "", after: "x\n".repeat(500), status: "added" },
      { path: "logo.png", before: "", after: "", status: "modified", partial: true },
    ], 300);
    expect(diff).toContain("--- a/a.ts");
    expect(diff).toContain("+++ b/a.ts");
    expect(diff).toContain("-one");
    expect(diff).toContain("+two");
    expect(diff).not.toContain("big.ts");
    expect(omitted).toEqual([expect.stringContaining("big.ts (added; left out"), expect.stringContaining("logo.png (modified; content not available")]);
  });

  it("الرسالة: المراجع يقرأ بس، الطلب الأصلي، النطاق، الـ diff، ولغة الرد", () => {
    const p = reviewPrompt({ diff: "--- a/x\n+++ b/x\n", omitted: ["y.ts (added; …)"], scope: "turn", goal: "أصلح الدخول", author: "Claude", lang: "ar" });
    expect(p).toContain("another coding agent (Claude)");
    expect(p).toContain("do not edit files, do not run commands");
    expect(p).toContain("the changes from the agent's latest turn");
    expect(p).toContain("The user's request to the agent: أصلح الدخول");
    expect(p).toContain("Write the review in Arabic");
    expect(p).toContain("```diff\n--- a/x\n+++ b/x\n```");
    expect(p).toContain("- y.ts (added; …)");
    expect(reviewPrompt({ diff: "", omitted: [], scope: "session", author: "Codex", lang: "en" })).toContain("Write the review in English");
  });
});

describe("قاعدة القراءة في المراجعة", () => {
  it("القراءة داخل المجلد بس، وأي كتابة أو أمر أو قراءة برا المجلد ما تنقبل", () => {
    const signal = new AbortController().signal;
    const req = (tool: string, input: Record<string, unknown>) => ({ kind: "tool" as const, tool, input, signal });
    expect(readInside(req("Read", { file_path: "src/a.ts" }), projectDir)).toBe(true);
    expect(readInside(req("Grep", { pattern: "x" }), projectDir)).toBe(true);
    expect(readInside(req("Read", { file_path: "../outside.txt" }), projectDir)).toBe(false);
    expect(readInside(req("Read", {}), projectDir)).toBe(false);
    expect(readInside(req("Write", { file_path: "a" }), projectDir)).toBe(false);
    expect(readInside(req("Bash", { command: "ls" }), projectDir)).toBe(false);
    expect(readInside({ kind: "edit", files: [], signal }, projectDir)).toBe(false);
  });
});

describe("المراجعة في الجلسة", () => {
  const setup = () => {
    const store = new SessionStore(path.join(dataDir, "sessions"));
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const s = new Session(projectDir, (e) => events.push(e), "claude-code", adapter, { store, workspace: { mode: "direct", originalDir: projectDir, git: false } });
    // المراجعة صارت تفويض review: النتيجة delegation-result
    const results = () => events.filter((e): e is Extract<ServerEvent, { type: "delegation-result" }> => e.type === "delegation-result");
    return { s, adapter, events, results };
  };
  const approveWrite = async (s: Session, adapter: FakeAdapter, file: string, content: string) => {
    const p = adapter.host.requestApproval({ kind: "tool", tool: "Write", input: { file_path: file, content }, signal: new AbortController().signal });
    await waitFor(() => s.history().filter((e) => e.type === "edit-request").length > s.history().filter((e) => e.type === "approval-resolved").length);
    const pending = s.history().filter((e): e is Extract<HistoryEvent, { type: "edit-request" }> => e.type === "edit-request").at(-1)!;
    s.approve(pending.edit.id);
    await p;
  };

  it("تراجع تغييرات آخر دور بمحرّك ثاني والنتيجة بطاقة في السجل، والحالة تظهر وقت المراجعة", async () => {
    const { s, adapter, events, results } = setup();
    await s.send("أضف ملف الإعداد");
    await approveWrite(s, adapter, "config.json", "{\"debug\": true}\n");
    adapter.host.onTurnDone({ isError: false });
    let prompt = "";
    const reviewer = new ReviewerAdapter((host, self) => {
      prompt = self.sent[0]!;
      host.onText("config.json: debug مفعّل؛ اطفه قبل النشر.");
      host.onTurnDone({ isError: false });
    });
    await s.review("codex", reviewer, "turn", "ar");
    expect(prompt).toContain("+++ b/config.json");
    expect(prompt).toContain('+{"debug": true}');
    expect(prompt).toContain("The user's request to the agent: أضف ملف الإعداد");
    expect(prompt).toContain("(Claude)");
    expect(results()[0]).toMatchObject({ engine: "codex", mode: "review", ok: true, text: "config.json: debug مفعّل؛ اطفه قبل النشر." });
    expect(reviewer.options.planMode).toBe(true);
    expect(events.some((e) => e.type === "session" && e.session.delegation?.engine === "codex" && e.session.delegation.mode === "review")).toBe(true);
    expect(s.info().delegation).toBeUndefined();
    expect(s.history().some((e) => e.type === "delegation-result")).toBe(true);
    s.close();
  });

  it("يرفض نفس المحرّك، وبدون تغييرات رسالة واضحة، وفشل المراجِع بطاقة بسببه", async () => {
    const { s, adapter, results } = setup();
    await expect(s.review("claude-code", new ReviewerAdapter(() => {}), "turn")).rejects.toThrow("لمحرّك غير محرّك الجلسة");
    await expect(s.review("codex", new ReviewerAdapter(() => {}), "session")).rejects.toThrow("ما فيه تغييرات");
    await expect(s.review("codex", new ReviewerAdapter(() => {}), "all")).rejects.toThrow("نطاق المراجعة");
    await s.send("x");
    await approveWrite(s, adapter, "a.txt", "a");
    adapter.host.onTurnDone({ isError: false });
    await s.review("opencode", new ReviewerAdapter((host) => host.onError("انقطع الاتصال")), "session");
    expect(results()[0]).toMatchObject({ ok: false, error: "انقطع الاتصال", engine: "opencode" });
    s.close();
  });

  it("الإلغاء يقفل المراجِع وبطاقة «أُلغيت»", async () => {
    const { s, adapter, results } = setup();
    await s.send("x");
    await approveWrite(s, adapter, "a.txt", "a");
    adapter.host.onTurnDone({ isError: false });
    const reviewer = new ReviewerAdapter(() => {});
    const running = s.review("codex", reviewer, "turn");
    await waitFor(() => !!s.info().delegation);
    await expect(s.review("codex", new ReviewerAdapter(() => {}), "turn")).rejects.toThrow("تفويض شغّال");
    s.cancelReview();
    await running;
    expect(results()[0]).toMatchObject({ ok: false, cancelled: true });
    expect(reviewer.closed).toBe(true);
    s.close();
  });
});

describe("المراجعة عبر الخادم", () => {
  it("review-changes يبني محوّل المحرّك المراجِع ويبث النتيجة؛ نفس المحرّك يرجع خطأ", async () => {
    const reviewers: ReviewerAdapter[] = [];
    let n = 0;
    const h = await startServer({
      port: 0,
      host: "127.0.0.1",
      checkEngines: async () => [{ engine: "codex", state: "ready" } as EngineStatus],
      createAdapter: () => {
        // أول محوّل للجلسة نفسها، والباقي مراجِعين
        if (n++ === 0) return new FakeAdapter();
        const r = new ReviewerAdapter((host) => {
          host.onText("لا ملاحظات مهمة.");
          host.onTurnDone({ isError: false });
        });
        reviewers.push(r);
        return r;
      },
    });
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
      const got: ServerEvent[] = [];
      ws.on("message", (m) => got.push(JSON.parse(m.toString())));
      await new Promise((r) => ws.once("open", r));
      const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
      send({ type: "start-session", cwd: projectDir, isolation: "direct" });
      await waitFor(() => got.some((e) => e.type === "session"));
      const id = (got.find((e) => e.type === "session") as Extract<ServerEvent, { type: "session" }>).session.id;
      send({ type: "review-changes", sessionId: id, engine: "claude-code", scope: "turn" });
      await waitFor(() => got.some((e) => e.type === "error"));
      expect((got.find((e) => e.type === "error") as { message: string }).message).toContain("بمحرّك غير محرّك الجلسة");
      send({ type: "review-changes", sessionId: id, engine: "codex", scope: "session" });
      await waitFor(() => got.filter((e) => e.type === "error").length === 2);
      expect((got.filter((e) => e.type === "error")[1] as { message: string }).message).toContain("ما فيه تغييرات");
      // المحوّل اللي انبنى للمراجعة المرفوضة ينقفل
      expect(reviewers).toHaveLength(1);
      expect(reviewers[0]!.closed).toBe(true);
      ws.close();
    } finally {
      await h.stop();
    }
  });
});
