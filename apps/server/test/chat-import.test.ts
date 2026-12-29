import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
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
let before: { claude: string; codex: string | undefined; xdg: string | undefined };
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
  before = { claude: sharedClaudeDir(), codex: process.env.CODEX_HOME, xdg: process.env.XDG_DATA_HOME };
  process.env.XDG_DATA_HOME = path.join(dir, "xdg");
  setDefaultSharedClaudeDir(path.join(dir, "claude"));
  process.env.CODEX_HOME = path.join(dir, "codex");
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  setDefaultSharedClaudeDir(before.claude);
  if (before.codex === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = before.codex;
  if (before.xdg === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = before.xdg;
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

const O = "ses_1a2b3c4d5e6fOpenCode";
/** قاعدة OpenCode بشكل إصداره 2 أو اللي قبله */
function openCode(v2 = true) {
  const f = path.join(dir, "xdg", "opencode", "opencode.db");
  mkdirSync(path.dirname(f), { recursive: true });
  const db = new DatabaseSync(f);
  const s = v2 ? "session_v2" : "session";
  db.exec(`create table ${s} (id text, parent_id text, directory text, title text, time_updated integer, time_archived integer)`);
  const add = (id: string, over: { parent?: string; cwd?: string; title?: string; archived?: number } = {}) => db.prepare(`insert into ${s} values (?, ?, ?, ?, ?, ?)`).run(id, over.parent ?? null, over.cwd ?? project, over.title ?? "صفحة الدفع", 5000, over.archived ?? null);
  add(O);
  add("ses_sub0000000", { parent: O });
  add("ses_archived00", { archived: 1 });
  add("ses_seework000", { cwd: path.join(dir, "SeeWork", "worktrees", "12ab34cd", "shop") });
  add("ses_empty00000");
  if (v2) {
    db.exec("create table session_message (id text, session_id text, type text, seq integer, time_created integer, data text); create table session_part (message_id text, session_id text, ordinal integer, data text)");
    const m = (id: string, session: string, type: string, seq: number, data: object) => db.prepare("insert into session_message values (?, ?, ?, ?, ?, ?)").run(id, session, type, seq, 1000 + seq, JSON.stringify(data));
    for (const x of ["ses_sub0000000", "ses_archived00", "ses_seework000"]) m(`m-${x}`, x, "user", 1, { text: "x" });
    m("m1", O, "user", 1, { text: "أضف بطاقة" });
    m("m2", O, "assistant", 2, { content: [{ type: "reasoning", text: "سر" }, { type: "tool", name: "bash", state: { input: { command: "npm test" }, content: ["مخرجات"] } }, { type: "text", text: "أضفتها." }] });
    m("m3", O, "synthetic", 3, { text: "تذكير" });
    m("m4", O, "assistant", 4, { content: [] });
    const p = db.prepare("insert into session_part values ('m4', ?, ?, ?)");
    p.run(O, 1, JSON.stringify({ type: "text", text: "ثاني" }));
    p.run(O, 0, JSON.stringify({ type: "text", text: "أول" }));
  } else {
    db.exec("create table message (id text, session_id text, time_created integer, data text); create table part (id text, message_id text, session_id text, data text)");
    db.prepare("insert into message values ('m1', ?, 1001, ?), ('m2', ?, 1002, ?)").run(O, JSON.stringify({ role: "user" }), O, JSON.stringify({ role: "assistant" }));
    const p = db.prepare("insert into part values (?, ?, ?, ?)");
    p.run("p1", "m1", O, JSON.stringify({ type: "text", text: "أضف بطاقة" }));
    p.run("p2", "m1", O, JSON.stringify({ type: "text", text: "محتوى ملف", synthetic: true }));
    p.run("p3", "m2", O, JSON.stringify({ type: "tool", tool: "bash", state: { input: { command: "npm test" }, output: "x" } }));
    p.run("p4", "m2", O, JSON.stringify({ type: "text", text: "أضفتها." }));
  }
  db.close();
  return f;
}
const texts = (events: { event: object }[]) => events.map((e) => ("text" in e.event ? e.event.text : "summary" in e.event ? `$ ${e.event.summary}` : ""));

describe("محادثات OpenCode", () => {
  it("من قاعدته: الأصلية بس، وبترتيبها بدون التفكير والمخرجات", async () => {
    openCode();
    expect(await listImportable(new Set())).toMatchObject([{ engine: "opencode", id: O, title: "صفحة الدفع", cwd: project, folder: true, at: 5000 }]);
    expect((await listImportable(new Set([O])))[0]!.imported).toBe(true);
    const chat = await readImportable("opencode", O);
    expect(texts(chat.events("s"))).toEqual(["أضف بطاقة", "$ npm test", "أضفتها.", "أول", "ثاني"]);
    await expect(readImportable("opencode", "ses_sub0000000")).rejects.toThrow("ما لقينا");
    await expect(readImportable("opencode", "x' or 1=1")).rejects.toThrow("ما لقينا");
  });

  it("إصدار قديم من OpenCode، وقاعدة تالفة ما تمنع الباقي", async () => {
    const f = openCode(false);
    expect(texts((await readImportable("opencode", O)).events("s"))).toEqual(["أضف بطاقة", "$ npm test", "أضفتها."]);
    writeFileSync(f, "مو قاعدة بيانات أبداً، نص عادي طويل شوي");
    claude();
    expect((await listImportable(new Set())).map((c) => c.engine)).toEqual(["claude-code"]);
  });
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

  it("تنضاف كجلسة على مجلدها بوضع «جزئي» وتكمل نفس المحادثة، والأصل ما يتغيّر", async () => {
    const files = [claude(), codex()];
    const original = files.map((f) => readFileSync(f, "utf8"));
    const { ctx, store, events, map } = setup();
    const r = await importChats(ctx, { type: "import-chats", chats: [{ engine: "claude-code", id: A }, { engine: "codex", id: B }] });
    expect(r).toMatchObject({ failed: 0, done: [{ title: "صفحة الدخول" }, { title: "اكتب README" }] });
    const [a, b] = r.done.map((d) => map.get(d.sessionId)!);
    expect(a!.info()).toMatchObject({ engine: "claude-code", cwd: project, status: "idle", approvalMode: "partial", workspace: { mode: "direct", git: false } });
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

  it("OpenCode: على مجلدها بمحادثة جديدة عنده، وسياق القديمة يوصل مع أول رسالة، والقاعدة ما تتغيّر", async () => {
    const f = openCode();
    const original = readFileSync(f);
    const { ctx, map } = setup();
    const r = await importChats(ctx, { type: "import-chats", chats: [{ engine: "opencode", id: O }] });
    expect(r).toMatchObject({ failed: 0, done: [{ title: "صفحة الدفع" }] });
    const s = map.get(r.done[0]!.sessionId)!;
    expect(s.info()).toMatchObject({ engine: "opencode", cwd: project, workspace: { mode: "direct" } });
    expect([s.engineSessionId, s.importedFrom]).toEqual([undefined, O]);
    // المستورد ما له سياق ثاني: ينتقل حتى لو نقل السياق مطفّي
    s.handoffEnabledFn = () => false;
    // أول رسالة فشلت والوكيل ما رد: السياق يرجع مع الثانية. رد ثم فشل = وصله، فما يتكرر
    const a = s.adapter as unknown as FakeAdapter;
    await s.send("كمّل");
    expect(a.prompts[0]).toMatch(/أضف بطاقة[\s\S]*ثاني/);
    a.host.onTurnDone({ isError: true, errorMessage: "sign in first" });
    expect(s.handoffPending).toMatchObject({ required: true });
    await s.send("مرة ثانية");
    expect(a.prompts[1]).toMatch(/أضف بطاقة[\s\S]*ثاني/);
    a.host.onText("بدأت");
    a.host.onTurnDone({ isError: true, errorMessage: "x" });
    await s.send("ثالثة");
    expect(a.prompts[2]).toBe("ثالثة");
    // وفشلها بدون رد ما يرجّع سياق وصل من قبل
    a.host.onTurnDone({ isError: true, errorMessage: "x" });
    await s.send("رابعة");
    expect(a.prompts[3]).toBe("رابعة");
    expect(readFileSync(f).equals(original)).toBe(true);
    expect(await importChats(ctx, { type: "import-chats", chats: [{ engine: "opencode", id: O }] })).toMatchObject({ failed: 1 });
  });

  it("طلب غلط ينرفض", async () => {
    const { ctx } = setup();
    await expect(importChats(ctx, { type: "import-chats", chats: [] })).rejects.toThrow("اختر من محادثة");
    expect(await importChats(ctx, { type: "import-chats", chats: [{ engine: "gemini" as "codex", id: A }] })).toMatchObject({ done: [], failed: 1 });
  });
});
