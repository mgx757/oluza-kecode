import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { listImportable, readImportable, userWords } from "../src/chatImport.js";
import { setDefaultSharedClaudeDir, sharedClaudeDir } from "../src/claudeConfig.js";
import { importChats, knownChats } from "../src/importChats.js";
import { Session } from "../src/session.js";
import { SessionStore, type SessionMeta } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

/** محادثات وهمية بنفس أشكال ملفات Claude Code وCodex. ملفات المستخدم الحقيقية ما تنقرأ أبداً */

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const at = (s: number) => new Date(Date.UTC(2026, 9, 1, 10, 0, s)).toISOString();
let dir: string;
let project: string;
let before: { claude: string; codex: string | undefined };
const sessions: Session[] = [];
const file = (rel: string, rows: unknown[]) => {
  const f = path.join(dir, rel);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n");
  return f;
};
const said = (uuid: string, parentUuid: string | null, type: "user" | "assistant", content: unknown, over: object = {}) =>
  ({ uuid, parentUuid, type, cwd: project, isSidechain: false, timestamp: at(Number(uuid.slice(1))), message: { role: type, content }, ...over });
const claude = () => file(`claude/projects/slug/${A}.jsonl`, [
  { type: "mode", mode: "x" },
  said("u1", null, "user", "<system-reminder>secret</system-reminder>أصلح صفحة الدخول"),
  said("u2", "u1", "assistant", [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "أشوفها." }]),
  said("u3", "u2", "assistant", [{ type: "tool_use", name: "Bash", input: { command: "npm test" } }]),
  said("u4", "u3", "user", [{ type: "tool_result", content: "3 failed" }]),
  // فرع مهجور: المستخدم رجع لرسالة قبله
  said("u5", "u4", "assistant", [{ type: "text", text: "رد مهجور" }]),
  said("u6", "u4", "assistant", [{ type: "text", text: "خلصت." }]),
  said("u7", "u6", "user", "وكيل فرعي", { isSidechain: true }),
  { type: "ai-title", aiTitle: "صفحة الدخول" },
  "{ سطر مقطوع",
]);
const codex = (id = B, originator = "codex_cli", source: unknown = "cli") => file(`codex/sessions/2026/10/01/rollout-2026-10-01T10-00-00-${id}.jsonl`, [
  { timestamp: at(0), type: "session_meta", payload: { id, cwd: project, originator, source } },
  { timestamp: at(1), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>x</environment_context>" }] } },
  { timestamp: at(2), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "اكتب README" }] } },
  { timestamp: at(2), type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "اكتب README" }] } } },
  { timestamp: at(3), type: "event_msg", payload: { type: "item_completed", item: { type: "CommandExecution", command: ["bash", "-lc", "ls"], aggregated_output: "a b" } } },
  { timestamp: at(4), type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", content: [{ type: "Text", text: "كتبته." }] } } },
]);

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "seework-import-")));
  project = path.join(dir, "shop");
  mkdirSync(project);
  before = { claude: sharedClaudeDir(), codex: process.env.CODEX_HOME };
  setDefaultSharedClaudeDir(path.join(dir, "claude"));
  process.env.CODEX_HOME = path.join(dir, "codex");
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  setDefaultSharedClaudeDir(before.claude);
  if (before.codex === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = before.codex;
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

describe("قائمة المحادثات", () => {
  it("من البرنامجين بعنوانها ومجلدها، بدون الوكلاء الفرعيين ومحادثات SeeWork نفسه", async () => {
    claude();
    codex();
    codex(C, "seework");
    codex("44444444-4444-4444-8444-444444444444", "codex_cli", { subagent: "review" });
    file(`claude/projects/slug/${A}/subagents/agent-1.jsonl`, [said("u1", null, "user", "x")]);
    file("claude/projects/slug/agent-2.jsonl", [said("u1", null, "user", "x")]);
    file(`claude/projects/slug/${C}.jsonl`, [{ type: "mode", mode: "x" }]);
    const list = await listImportable(new Set([B]));
    expect(list.map((c) => [c.engine, c.id, c.title, c.folder, c.imported]).sort()).toEqual([
      ["claude-code", A, "صفحة الدخول", true, undefined],
      ["codex", B, "اكتب README", true, true],
    ]);
    expect(list.every((c) => c.cwd === project)).toBe(true);
  });

  it("ما فيه برامج على الجهاز: قائمة فاضية", async () => expect(await listImportable(new Set())).toEqual([]));
});

describe("قراءة المحادثة", () => {
  it("Claude: كلام المستخدم والرد والأدوات من الفرع الأخير بس، بأوقاتها", async () => {
    claude();
    const c = await readImportable("claude-code", A);
    expect(c.events("s").map((e) => ({ ...e.event, ts: e.ts }))).toEqual([
      { type: "user-text", sessionId: "s", text: "أصلح صفحة الدخول", ts: Date.parse(at(1)) },
      { type: "assistant-text", sessionId: "s", text: "أشوفها.", ts: Date.parse(at(2)) },
      { type: "tool-use", sessionId: "s", tool: "Bash", summary: "npm test", ts: Date.parse(at(3)) },
      { type: "assistant-text", sessionId: "s", text: "خلصت.", ts: Date.parse(at(6)) },
    ]);
    expect([c.createdAt, c.lastActivity]).toEqual([Date.parse(at(1)), Date.parse(at(6))]);
  });

  it("Codex: ما تتكرر الرسالة المكتوبة بشكلين، والشكل الأقدم يشتغل", async () => {
    codex();
    const texts = async (id: string) => (await readImportable("codex", id)).events("s").map((e) => ("text" in e.event ? e.event.text : "summary" in e.event ? e.event.summary : ""));
    expect(await texts(B)).toEqual(["اكتب README", "ls", "كتبته."]);
    file(`codex/sessions/2025/rollout-2025-01-01T10-00-00-${C}.jsonl`, [
      { timestamp: at(0), type: "session_meta", payload: { id: C, cwd: project, originator: "codex_cli" } },
      { timestamp: at(1), type: "event_msg", payload: { type: "user_message", message: "سؤال" } },
      { timestamp: at(2), type: "event_msg", payload: { type: "agent_message", message: "جواب" } },
    ]);
    expect(await texts(C)).toEqual(["سؤال", "جواب"]);
  });

  it("Codex المضغوطة تطلع وتنقرا، وما تتكرر مع نسختها غير المضغوطة", async () => {
    const f = codex();
    writeFileSync(`${f}.zst`, zstdCompressSync(readFileSync(f)));
    expect(await listImportable(new Set())).toHaveLength(1);
    rmSync(f);
    const list = await listImportable(new Set());
    expect(list).toMatchObject([{ id: B, title: "اكتب README", at: Date.parse(at(4)) }]);
    expect((await readImportable("codex", B)).events("s")).toHaveLength(3);
  });

  it("Claude: اللي قبل ضغط السياق يبقى، وملخص الضغط ما يطلع", async () => {
    file(`claude/projects/slug/${A}.jsonl`, [
      said("u1", null, "user", "أول"),
      said("u2", "u1", "assistant", [{ type: "text", text: "رد أول" }]),
      { ...said("u3", null, "user", ""), type: "system", subtype: "compact_boundary", logicalParentUuid: "gone" },
      said("u4", "u3", "user", "ملخص طويل", { isCompactSummary: true }),
      said("u5", "u4", "user", "ثاني"),
      said("u6", "u5", "assistant", [{ type: "text", text: "رد ثاني" }]),
    ]);
    expect((await readImportable("claude-code", A)).events("s").map((e) => "text" in e.event && e.event.text)).toEqual(["أول", "رد أول", "ثاني", "رد ثاني"]);
  });

  it("معرّف غلط أو مسار ما ينقرأ", async () => {
    await expect(readImportable("claude-code", "../../x")).rejects.toThrow("ما لقينا");
    await expect(readImportable("codex", A)).rejects.toThrow("ما لقينا");
  });

  it("إضافات البرنامج على رسالة المستخدم تنشال", () => {
    expect(userWords("<command-name>/review</command-name><command-args>12</command-args>")).toBe("/review 12");
    expect(userWords("<send_user_message_question_reply>إيه</send_user_message_question_reply>")).toBe("إيه");
    for (const t of ["<local-command-stdout>x</local-command-stdout>", "<task-notification>x", "[Request interrupted by user]", "# AGENTS.md instructions for x"]) expect(userWords(t)).toBe("");
    expect(userWords("<div> وش هذا؟")).toBe("<div> وش هذا؟");
  });
});

describe("الاستيراد", () => {
  const setup = () => {
    const store = new SessionStore(path.join(dir, "sessions"));
    const events: ServerEvent[] = [];
    const map = new Map<string, Session>();
    const ctx = {
      store, sessions: map, broadcast: (e: ServerEvent) => void events.push(e),
      restore: (meta: SessionMeta) => {
        const s = new Session(meta.cwd, (e) => events.push(e), meta.engine, new FakeAdapter(), { store, restore: meta });
        sessions.push(s);
        map.set(s.id, s);
        return s;
      },
    };
    return { ctx, store, events, map };
  };

  it("تنضاف كجلسة على مجلدها بوضع «يدوي» وتكمل نفس المحادثة، والأصل ما يتغيّر", async () => {
    const files = [claude(), codex()];
    const original = files.map((f) => readFileSync(f, "utf8"));
    const { ctx, store, events, map } = setup();
    const r = await importChats(ctx, { type: "import-chats", chats: [{ engine: "claude-code", id: A }, { engine: "codex", id: B }] });
    expect(r).toMatchObject({ failed: 0, done: [{ title: "صفحة الدخول" }, { title: "اكتب README" }] });
    const [a, b] = r.done.map((d) => map.get(d.sessionId)!);
    expect(a!.info()).toMatchObject({ engine: "claude-code", cwd: project, status: "idle", approvalMode: "ask", workspace: { mode: "direct", git: false } });
    expect(a!.info().createdAt).toBe(Date.parse(at(1)));
    expect(store.readEvents(a!.id).map((e) => e.type)).toEqual(["user-text", "assistant-text", "tool-use", "assistant-text"]);
    expect([a!.engineSessionId, a!.importedFrom, b!.engineSessionId, b!.importedFrom]).toEqual([A, A, B, B]);
    expect(events.filter((e) => e.type === "session")).toHaveLength(2);
    expect(files.map((f) => readFileSync(f, "utf8"))).toEqual(original);
    // الأصل ما ينستورد مرتين، حتى بعد ما ياخذ المحرّك معرّف جديد وبعد إعادة التشغيل
    b!.engineSessionId = C;
    b!.saveMeta();
    expect(knownChats(ctx)).toEqual(new Set([A, B, C]));
    expect(store.listMeta().find((m) => m.id === b!.id)).toMatchObject({ engineSessionId: C, importedFrom: B });
    expect(await importChats(ctx, { type: "import-chats", chats: [{ engine: "codex", id: B }] })).toMatchObject({ done: [], failed: 1, error: "المحادثة موجودة في SeeWork من قبل." });
  });

  it("مجلدها انتقل أو انحذف: محادثة سريعة، وسياقها يوصل للمحرّك مع أول رسالة", async () => {
    claude();
    rmSync(project, { recursive: true });
    const { ctx, map } = setup();
    const r = await importChats(ctx, { type: "import-chats", chats: [{ engine: "claude-code", id: A }] });
    expect(r.failed).toBe(0);
    const s = map.get(r.done[0]!.sessionId)!;
    expect(s.info().workspace).toMatchObject({ scratch: true, git: false });
    expect(existsSync(s.cwd)).toBe(true);
    expect([s.engineSessionId, s.importedFrom]).toEqual([undefined, A]);
    const context = s.takeHandoff();
    expect(context).toContain("أصلح صفحة الدخول");
    expect(context).toContain("خلصت.");
    expect(knownChats(ctx)).toEqual(new Set([A]));
  });

  it("طلب غلط ينرفض", async () => {
    const { ctx } = setup();
    await expect(importChats(ctx, { type: "import-chats", chats: [] })).rejects.toThrow("اختر من محادثة");
    expect(await importChats(ctx, { type: "import-chats", chats: [{ engine: "gemini" as "codex", id: A }] })).toMatchObject({ done: [], failed: 1 });
  });
});
