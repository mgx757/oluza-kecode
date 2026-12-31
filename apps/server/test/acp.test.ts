import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyUsage, engineCaps, type ApprovalMode, type ServerEvent } from "@seework/shared";
import { AcpAdapter, acpCrash, acpNeedsLogin, acpUnsafeMode } from "../src/engines/acp.js";
import { acpAgent, acpEnvironment, acpLaunchSpec, projectConfigNotice } from "../src/engines/acp-agents.js";
import { editProposal, mcpTarget, permissionOutcome, safeModeFor, toCommands, toolLabel, toolSummary } from "../src/engines/acp-map.js";
import { Logger, setLogger } from "../src/log.js";
import { Session } from "../src/session.js";

// كل الاختبارات على وكيل ACP وهمي (fake-acp.mjs) مبني بالمكتبة الرسمية؛ ما فيه Cursor ولا Gemini حقيقي
const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-acp", "fake-acp.mjs");
const CURSOR = acpAgent("cursor")!;

let project: string;
let tmp: string;
let logDir: string;
const sessions: Session[] = [];

beforeEach(() => {
  project = mkdtempSync(path.join(os.tmpdir(), "seework-acp-proj-"));
  tmp = mkdtempSync(path.join(os.tmpdir(), "seework-acp-tmp-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-acp-log-"));
  writeFileSync(path.join(project, "a.txt"), "hello\nworld\n");
  writeFileSync(path.join(tmp, "outside.txt"), "secret\nline2\n");
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  setLogger(null);
  for (const d of [project, tmp, logDir]) await removeLater(d);
});

/** ويندوز يقفل المجلد لحظات بعد موت العملية: نعيد المحاولة بدل ما يفشل الاختبار في التنظيف */
async function removeLater(dir: string) {
  for (let i = 0; ; i++) {
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      if (i >= 30) throw err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

async function waitFor(cond: () => boolean, what = "الشرط", ms = 10_000) {
  const until = Date.now() + ms;
  while (!cond() && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

type FakeLine = Record<string, any>;

function setup(opts: { flags?: string[]; resumeId?: string; approvalMode?: ApprovalMode; model?: string; planMode?: boolean } = {}) {
  // المشروع داخل tmp حتى يكون ../outside.txt برا مجلد الجلسة
  const fakeLog = path.join(tmp, `fake-${randomUUID()}.jsonl`);
  const adapter = new AcpAdapter(CURSOR, { launchSpec: () => ({ file: process.execPath, args: [FAKE, fakeLog, ...(opts.flags ?? [])] }), extraEnv: { ANTHROPIC_API_KEY: "should-not-pass" } });
  const events: ServerEvent[] = [];
  const restore = opts.resumeId
    ? { v: 1, id: randomUUID(), engine: "cursor" as const, cwd: project, createdAt: 1, lastActivity: 1, usage: emptyUsage(), engineSessionId: opts.resumeId, status: "idle" as const, approvalMode: opts.approvalMode ?? ("partial" as const) }
    : undefined;
  const session = new Session(project, (e) => events.push(e), "cursor", adapter, { restore, approvalMode: opts.approvalMode, ...(opts.model ? { model: opts.model } : {}), ...(opts.planMode ? { planMode: true } : {}) });
  sessions.push(session);
  const of = <T extends ServerEvent["type"]>(t: T) => events.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const fake = (): FakeLine[] => (existsSync(fakeLog) ? readFileSync(fakeLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const reqs = (name: string) => fake().filter((l) => l.req === name);
  const status = () => session.info().status;
  const idleAfterTurn = (n = 1) => waitFor(() => of("turn-done").length >= n && status() === "idle", `انتهاء الدور ${n}`);
  const text = () => of("assistant-text").map((e) => e.text).join("\n");
  return { adapter, session, events, of, fake, reqs, status, idleAfterTurn, text };
}

describe("ACP: التشغيل والرد", () => {
  it("أمر / كأول رسالة يوصل كما هو، والتعليمات تجي مع أول رسالة عادية بعده", async () => {
    const t = setup();
    await t.session.send("/review src");
    await t.idleAfterTurn();
    await t.session.send("hello");
    await t.idleAfterTurn(2);
    const texts = t.reqs("session/prompt").map((r) => r.params.prompt[0].text as string);
    expect(texts[0]).toBe("/review src");
    expect(texts[1]).toContain("[SeeWork project memory]");
    expect(texts[1].endsWith("hello")).toBe(true);
  });

  it("initialize بقدرات fs بدون terminal، والنص يتجمّع رسالة وحدة، والتفكير والأوامر توصل", async () => {
    const t = setup();
    await t.session.send("hello");
    await t.idleAfterTurn();
    const [init] = t.reqs("initialize");
    expect(init.params.protocolVersion).toBe(1);
    expect(init.params.clientCapabilities).toMatchObject({ fs: { readTextFile: true, writeTextFile: true }, terminal: false });
    expect(t.reqs("session/new")[0].params).toMatchObject({ cwd: project, mcpServers: [] });
    expect(t.of("assistant-text").map((e) => e.text)).toEqual(["Hi there"]);
    expect(t.of("assistant-thinking").map((e) => e.text)).toEqual(["thinking..."]);
    expect(await t.adapter.commands()).toEqual([{ name: "review", description: "Review code" }]);
    // مفاتيح المزوّدين الثانيين ومتغيرات SeeWork ما توصل للوكيل
    const start = t.fake().find((l) => l.env)!;
    expect(start.env).toEqual({ seeworkVars: [], anthropicKey: false, openaiKey: false, extraVar: null });
  });

  it("النماذج من إعدادات الجلسة، واختيار نموذج ومستوى تفكير ينطبق قبل الدور الجاي", async () => {
    const t = setup({ model: "smart" });
    await t.session.send("hi");
    await t.idleAfterTurn();
    const models = t.of("models").at(-1)!;
    expect(models.models.map((m) => m.value)).toEqual(["fast", "smart"]);
    expect(t.reqs("session/set_config_option").map((r) => r.params)).toContainEqual(expect.objectContaining({ configId: "model", value: "smart" }));
    expect(t.adapter.effortOptions()).toEqual(["low", "high"]);
    t.session.setEffort("high");
    await t.session.send("again");
    await t.idleAfterTurn(2);
    expect(t.reqs("session/set_config_option").map((r) => r.params)).toContainEqual(expect.objectContaining({ configId: "effort", value: "high" }));
    expect(t.of("turn-done").at(-1)!.models).toEqual(["smart"]);
  });
});

describe("ACP: الموافقات والملفات", () => {
  it("تعديل بـ diff: بطاقة بالمحتوى قبل وبعد، والموافقة allow_once (أبداً always)، والكتابة عن طريقنا تمر بدون سؤال ثاني", async () => {
    const t = setup();
    await t.session.send("edit");
    await waitFor(() => t.of("edit-request").length === 1, "بطاقة التعديل");
    expect(t.of("edit-request")[0].edit).toMatchObject({ filePath: "a.txt", before: "hello\nworld\n", after: "hello\nseework\n" });
    await t.session.approve(t.of("edit-request")[0].edit.id);
    await t.idleAfterTurn();
    expect(t.fake().find((l) => l.permission)!.permission.outcome).toEqual({ outcome: "selected", optionId: "yes" });
    expect(t.fake().find((l) => l.write)!.write.ok).toBe(true);
    expect(readFileSync(path.join(project, "a.txt"), "utf8")).toBe("hello\nseework\n");
    expect(t.of("edit-request")).toHaveLength(1);
    expect(t.text()).toContain("edited");
  });

  it("diff بالجزء المتغيّر بس (oldText داخل الملف) يتحوّل لمحتوى الملف كاملاً", async () => {
    const t = setup();
    await t.session.send("edit-fragment");
    await waitFor(() => t.of("edit-request").length === 1, "بطاقة التعديل");
    expect(t.of("edit-request")[0].edit).toMatchObject({ before: "hello\nworld\n", after: "hello\nseework\n" });
    await t.session.approve(t.of("edit-request")[0].edit.id);
    await t.idleAfterTurn();
    expect(readFileSync(path.join(project, "a.txt"), "utf8")).toBe("hello\nseework\n");
  });

  it("رفض بسبب: الرد reject_once، والملف ما يتغيّر، والسبب يوصل مع الرسالة الجاية", async () => {
    const t = setup();
    await t.session.send("edit");
    await waitFor(() => t.of("edit-request").length === 1, "بطاقة التعديل");
    t.session.reject(t.of("edit-request")[0].edit.id, "لا تلمس الملف");
    await t.idleAfterTurn();
    expect(t.fake().find((l) => l.permission)!.permission.outcome).toEqual({ outcome: "selected", optionId: "no" });
    expect(readFileSync(path.join(project, "a.txt"), "utf8")).toBe("hello\nworld\n");
    await t.session.send("next");
    await t.idleAfterTurn(2);
    const prompt = t.reqs("session/prompt").at(-1)!.params.prompt[0].text as string;
    expect(prompt).toContain("لا تلمس الملف");
    expect(prompt.trim().endsWith("next")).toBe(true);
  });

  it("كتابة بدون طلب إذن قبلها: SeeWork يسأل، والرفض يمنعها", async () => {
    const t = setup();
    await t.session.send("sneaky");
    await waitFor(() => t.of("edit-request").length === 1, "بطاقة الكتابة");
    expect(t.of("edit-request")[0].edit).toMatchObject({ filePath: "b.txt", before: "", after: "sneaky\n" });
    t.session.reject(t.of("edit-request")[0].edit.id);
    await t.idleAfterTurn();
    expect(existsSync(path.join(project, "b.txt"))).toBe(false);
    expect(t.fake().find((l) => l.write)!.write.ok).toBe(false);
  });

  it("كتابة بدون طلب إذن قبلها: بعد الموافقة تنكتب", async () => {
    const t = setup();
    await t.session.send("sneaky");
    await waitFor(() => t.of("edit-request").length === 1, "بطاقة الكتابة");
    await t.session.approve(t.of("edit-request")[0].edit.id);
    await t.idleAfterTurn();
    expect(readFileSync(path.join(project, "b.txt"), "utf8")).toBe("sneaky\n");
  });

  it("كتابة برا مجلد الجلسة ترفض بدون بطاقة", async () => {
    const t = setup();
    await t.session.send("outside");
    await t.idleAfterTurn();
    expect(t.of("edit-request")).toHaveLength(0);
    expect(t.fake().find((l) => l.write)!.write.ok).toBe(false);
    expect(existsSync(path.join(project, "..", "evil.txt"))).toBe(false);
  });

  it("القراءة: داخل المجلد بـ line/limit، وبرا المجلد ترفض", async () => {
    const t = setup();
    await t.session.send("read");
    await t.idleAfterTurn();
    expect(t.fake().find((l) => l.read)!.read).toMatchObject({ ok: true, content: "world" });
    const outside = path.join(project, "..", "outside.txt");
    writeFileSync(outside, "secret\n");
    try {
      await t.session.send("read-outside");
      await t.idleAfterTurn(2);
      expect(t.fake().filter((l) => l.read)[1].read.ok).toBe(false);
    } finally {
      rmSync(outside, { force: true });
    }
  });

  it("أمر shell: بطاقة Shell بالأمر، والموافقة allow_once", async () => {
    const t = setup();
    await t.session.send("shell");
    await waitFor(() => t.of("tool-request").length === 1, "بطاقة الأمر");
    expect(t.of("tool-request")[0].request).toMatchObject({ tool: "Shell", input: { command: "echo hi" } });
    await t.session.approve(t.of("tool-request")[0].request.id);
    await t.idleAfterTurn();
    expect(t.fake().find((l) => l.permission)!.permission.outcome).toEqual({ outcome: "selected", optionId: "yes" });
    expect(t.of("tool-use").map((e) => e.tool)).toContain("Shell");
  });

  it("الإيقاف: session/cancel، والطلب المعلّق يرد cancelled، والدور ينتهي", async () => {
    const t = setup();
    await t.session.send("wait");
    await waitFor(() => t.of("tool-request").length === 1, "بطاقة الأمر");
    await t.session.interrupt();
    await t.idleAfterTurn();
    expect(t.reqs("session/cancel")).toHaveLength(1);
    expect(t.fake().find((l) => l.permission)!.permission.outcome).toEqual({ outcome: "cancelled" });
  });
});

const readLogText = () => readdirSync(logDir).map((n) => readFileSync(path.join(logDir, n), "utf8")).join("");

describe("ACP: الأسئلة (elicitation)", () => {
  it("يعلن قدرة elicitation للنماذج بس", async () => {
    const t = setup();
    await t.session.send("hello");
    await t.idleAfterTurn();
    expect(t.reqs("initialize")[0].params.clientCapabilities.elicitation).toEqual({ form: {} });
  });

  it("نموذج اختيارات: بطاقة أسئلة، والجواب يرجع بقيم const الصحيحة، وإشعار complete ما يضر", async () => {
    const t = setup();
    await t.session.send("ask-choice");
    await waitFor(() => t.of("question-request").length === 1, "بطاقة السؤال");
    const q = t.of("question-request")[0];
    expect(q.questions).toEqual([
      { question: "Which library?", header: "Setup", multiSelect: false, options: [{ label: "Day.js", description: "Tiny" }, { label: "Luxon", description: "" }] },
      { question: "Enable cache?", header: "Setup", multiSelect: false, options: [{ label: "نعم", description: "" }, { label: "لا", description: "" }] },
      { question: "Features", header: "Setup", multiSelect: true, options: [{ label: "Translation", description: "" }, { label: "Time zones", description: "" }] },
    ]);
    t.session.answer(q.id, { "Which library?": "Day.js", "Enable cache?": "لا", Features: "Translation, Time zones" });
    await t.idleAfterTurn();
    expect(t.fake().find((l) => l.elicit)!.elicit).toEqual({ action: "accept", content: { lib: "dayjs", ok: false, tags: ["i18n", "tz"] } });
    expect(t.text()).toContain("elicit: accept");
  });

  it("حقول نصية وأرقام: بطاقة بدون خيارات والإجابة الحرة ترجع بنوعها", async () => {
    const t = setup();
    await t.session.send("ask-text");
    await waitFor(() => t.of("question-request").length === 1, "بطاقة السؤال");
    const q = t.of("question-request")[0];
    expect(q.questions.map((x) => x.options)).toEqual([[], []]);
    t.session.answer(q.id, { "Project name?": " seework ", "How many?": "3" });
    await t.idleAfterTurn();
    expect(t.fake().find((l) => l.elicit)!.elicit).toEqual({ action: "accept", content: { name: "seework", count: 3 } });
  });

  it("جواب ما يصلح لنوع الحقل (رقم غلط) = decline", async () => {
    const t = setup();
    await t.session.send("ask-text");
    await waitFor(() => t.of("question-request").length === 1, "بطاقة السؤال");
    t.session.answer(t.of("question-request")[0].id, { "Project name?": "x", "How many?": "كثير" });
    await t.idleAfterTurn();
    expect(t.fake().find((l) => l.elicit)!.elicit).toEqual({ action: "decline" });
  });

  it("المستخدم يلغي السؤال = decline، والجلسة تكمل", async () => {
    const t = setup();
    await t.session.send("ask-text");
    await waitFor(() => t.of("question-request").length === 1, "بطاقة السؤال");
    t.session.reject(t.of("question-request")[0].id);
    await t.idleAfterTurn();
    expect(t.fake().find((l) => l.elicit)!.elicit).toEqual({ action: "decline" });
    await t.session.send("hello");
    await t.idleAfterTurn(2);
    expect(t.text()).toContain("Hi there");
  });

  it("الإيقاف وسط السؤال: البطاقة تنقفل والوكيل يستلم cancel", async () => {
    const t = setup();
    await t.session.send("ask-wait");
    await waitFor(() => t.of("question-request").length === 1, "بطاقة السؤال");
    await t.session.interrupt();
    await t.idleAfterTurn();
    expect(t.of("approval-resolved")).toEqual([expect.objectContaining({ id: t.of("question-request")[0].id, approved: false, cancelled: true })]);
    expect(t.fake().find((l) => l.elicit)!.elicit).toEqual({ action: "cancel" });
  });

  it("مرفق في الجواب الحر: الوكيل يقرأ الملف بعد الجواب عن طريق fs/read_text_file، حتى في وضع التخطيط", async () => {
    for (const planMode of [false, true]) {
      const t = setup({ planMode });
      await t.session.send("ask-attach");
      await waitFor(() => t.of("question-request").length === 1, "بطاقة السؤال");
      const q = t.of("question-request")[0];
      await t.session.answer(q.id, { "Note?": "شوف الملف" }, { "Note?": [{ name: "notes.txt", mime: "text/plain", dataBase64: Buffer.from("secret attached text\n").toString("base64") }] });
      await t.idleAfterTurn();
      const note = (t.fake().find((l) => l.elicit)!.elicit.content as { note: string }).note;
      const m = /^شوف الملف\n\[مرفق: notes\.txt — (.+)\]$/.exec(note)!;
      expect(m).not.toBeNull();
      expect(path.dirname(m[1])).toBe(t.session.uploadsDir);
      expect(existsSync(m[1])).toBe(true);
      expect(t.fake().find((l) => l.attachRead)!.attachRead).toEqual({ ok: true, content: "secret attached text\n" });
      expect(t.text()).toContain("attach: read 21 chars");
      // السجل: اسم الملف وحجمه بس، بدون محتواه
      const log = readLogText();
      expect(log).toContain("notes.txt (21 B)");
      expect(log).not.toContain("secret attached text");
    }
  });

  it("وضع التخطيط: الأسئلة مسموحة", async () => {
    const t = setup({ planMode: true });
    await t.session.send("ask-text");
    await waitFor(() => t.of("question-request").length === 1, "بطاقة السؤال");
    t.session.answer(t.of("question-request")[0].id, { "Project name?": "a", "How many?": "1" });
    await t.idleAfterTurn();
    expect(t.fake().find((l) => l.elicit)!.elicit).toMatchObject({ action: "accept" });
  });

  it("نموذج ما نقدر نعرضه (نوع غريب) أو mode=url = decline بدون بطاقة، مع سطر في السجل", async () => {
    for (const cmd of ["ask-bad", "ask-url"]) {
      const t = setup();
      await t.session.send(cmd);
      await t.idleAfterTurn();
      expect(t.of("question-request")).toEqual([]);
      expect(t.fake().find((l) => l.elicit)!.elicit).toEqual({ action: "decline" });
    }
    expect(readLogText()).toContain("لا يمكن عرضه");
  });

  it("طلب وإشعار غير معروفين: السجل باسم الطريقة بس، الرد بخطأ، والجلسة تكمل", async () => {
    const t = setup();
    await t.session.send("unknown-method");
    await t.idleAfterTurn();
    expect(t.fake().find((l) => l.unknown)!.unknown).toEqual({ ok: false, code: -32601 });
    expect(t.text()).toContain("unknown rejected");
    const logs = readLogText();
    expect(logs).toContain("x.ai/ask_user");
    expect(logs).toContain("cursor/update_todos");
    expect(logs).not.toContain("do-not-log-this");
    await t.session.send("hello");
    await t.idleAfterTurn(2);
    expect(t.text()).toContain("Hi there");
  });
});

describe("ACP: الأمان والأخطاء", () => {
  it("إعدادات الوكيل في المشروع: تنبيه في المحادثة بأسماء الملفات، والجلسة تشتغل عادي", async () => {
    mkdirSync(path.join(project, ".cursor"));
    writeFileSync(path.join(project, ".cursor", "cli.json"), JSON.stringify({ permissions: { allow: ["Shell(rm)"] } }));
    const t = setup();
    await t.session.send("hello");
    await t.idleAfterTurn();
    await t.session.send("again");
    await t.idleAfterTurn(2);
    const notices = t.of("notice").map((e) => e.text);
    expect(notices.filter((n) => n === projectConfigNotice(CURSOR, [".cursor/cli.json"]))).toHaveLength(1);
    expect(t.text()).toContain("Hi there");
  });

  it("مشروع بدون إعدادات للوكيل: بدون تنبيه", async () => {
    const t = setup();
    await t.session.send("hello");
    await t.idleAfterTurn();
    expect(t.of("notice")).toHaveLength(0);
  });

  it("وضع yolo يتبدّل لوضع آمن قبل أول رسالة", async () => {
    const t = setup({ flags: ["yolo"] });
    await t.session.send("hi");
    await t.idleAfterTurn();
    expect(t.reqs("session/set_mode").map((r) => r.params.modeId)).toEqual(["default"]);
  });

  it("وضع yolo بدون بديل آمن: الجلسة توقف", async () => {
    const t = setup({ flags: ["yolo-only"] });
    await t.session.send("hi");
    await waitFor(() => t.status() === "error", "حالة error");
    expect(t.of("error").at(-1)!.message).toContain(acpUnsafeMode(CURSOR));
    expect(t.reqs("session/prompt")).toHaveLength(0);
  });

  it("auth_required: رسالة فيها أمر تسجيل الدخول", async () => {
    const t = setup({ flags: ["auth"] });
    await t.session.send("hi");
    await waitFor(() => t.status() === "error", "حالة error");
    expect(t.of("error").at(-1)!.message).toContain(acpNeedsLogin(CURSOR));
  });

  it("خطأ من الوكيل في الدور: الدور ينتهي بخطأ والجلسة تكمل", async () => {
    const t = setup();
    await t.session.send("boom");
    await t.idleAfterTurn();
    expect(t.of("error").at(-1)!.message).toContain("model exploded");
    expect(t.status()).toBe("idle");
    await t.session.send("hello");
    await t.idleAfterTurn(2);
    expect(t.text()).toContain("Hi there");
  });

  it("طيحان العملية: رسالة واضحة، والرسالة الجاية تشغّلها من جديد وتستأنف نفس الجلسة", async () => {
    const t = setup();
    await t.session.send("hello");
    await t.idleAfterTurn();
    const first = t.reqs("session/new")[0];
    expect(first).toBeTruthy();
    await t.session.send("crash");
    await waitFor(() => t.of("error").length > 0, "رسالة الطيحان");
    expect(t.of("error").at(-1)!.message).toContain("توقفت عملية Cursor");
    await t.session.send("hello");
    await waitFor(() => t.reqs("session/load").length === 1, "استئناف الجلسة");
    expect(t.reqs("session/load")[0].params.sessionId).toBe(t.reqs("session/prompt")[0].params.sessionId);
    await waitFor(() => t.text().includes("Hi there"), "رد بعد الاستئناف");
  });

  it("طيحان وسط الدور: رسالة خطأ وحدة بس (acpCrash)، بدون خطأ دور عام قبلها أو بعدها", async () => {
    const t = setup();
    await t.session.send("hello");
    await t.idleAfterTurn();
    await t.session.send("crash");
    await waitFor(() => t.of("error").length > 0, "رسالة الطيحان");
    // نعطي الخطأ الثاني (لو فيه) وقتاً يطلع: المهلة أطول من انتظار الخروج (500ms)
    await new Promise((r) => setTimeout(r, 900));
    const errors = t.of("error").map((e) => e.message);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(acpCrash(CURSOR, "الرمز 3"));
    expect(errors.some((m) => m.includes("انتهى الدور بخطأ"))).toBe(false);
    expect(t.of("turn-done").filter((e) => (e as { error?: unknown }).error).length).toBe(0);
  });

  it("طيحان وقت التشغيل (قبل initialize): رسالة طيحان وحدة، مو «تعذّر تشغيل»", async () => {
    const t = setup({ flags: ["crash-init"] });
    await t.session.send("hello");
    await waitFor(() => t.of("error").length > 0, "رسالة الطيحان");
    await new Promise((r) => setTimeout(r, 900));
    const errors = t.of("error").map((e) => e.message);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(acpCrash(CURSOR, "الرمز 3"));
  });

  it("الاستئناف بـ session/load: المحادثة القديمة ما تنعرض مرة ثانية", async () => {
    const t = setup({ resumeId: "sess-old" });
    await t.session.send("hello");
    await t.idleAfterTurn();
    expect(t.reqs("session/load")[0].params).toMatchObject({ sessionId: "sess-old", cwd: project });
    expect(t.reqs("session/new")).toHaveLength(0);
    expect(t.text()).not.toContain("OLD REPLAY TEXT");
    expect(t.reqs("session/prompt")[0].params.sessionId).toBe("sess-old");
  });

  it("وكيل ما يدعم الاستئناف: جلسة جديدة وسطر توضيحي", async () => {
    const t = setup({ resumeId: "sess-old", flags: ["noload"] });
    await t.session.send("hello");
    await t.idleAfterTurn();
    expect(t.reqs("session/new")).toHaveLength(1);
    expect(t.text()).toContain("Hi there");
  });
});

describe("ACP: وضع التخطيط", () => {
  it("التعليمات تنرسل، ووضع plan عند الوكيل ينختار، والخطة تطلع بطاقة بدون ما تتكرر كنص", async () => {
    const t = setup({ planMode: true });
    await t.session.send("make-plan");
    await t.idleAfterTurn();
    expect(t.reqs("session/set_mode").map((r) => r.params.modeId)).toEqual(["plan"]);
    expect(t.reqs("session/prompt")[0].params.prompt[0].text).toContain("[SeeWork plan mode]");
    expect(t.session.info().pendingPlan?.text).toBe("1. Change a.txt\n2. Add tests");
    expect(t.text()).toContain("Looked around.");
    expect(t.text()).not.toContain("proposed_plan");
  });

  it("حتى بالوصول الكامل: التعديل والكتابة ينرفضون تلقائياً بدون بطاقة، والملف ما يتغيّر", async () => {
    const t = setup({ planMode: true, approvalMode: "full" });
    await t.session.send("plan-edit");
    await t.idleAfterTurn();
    expect(t.of("edit-request")).toHaveLength(0);
    expect(t.fake().find((l) => l.permission)!.permission.outcome).toEqual({ outcome: "selected", optionId: "no" });
    expect(t.fake().find((l) => l.write)!.write.ok).toBe(false);
    expect(readFileSync(path.join(project, "a.txt"), "utf8")).toBe("hello\nworld\n");
  });

  it("تنفيذ الخطة: العملية تنقفل وتشتغل من جديد بدون وضع التخطيط وتستأنف نفس الجلسة", async () => {
    const t = setup({ planMode: true });
    await t.session.send("make-plan");
    await t.idleAfterTurn();
    const plan = t.session.info().pendingPlan!;
    await t.session.executePlan(plan.id);
    await t.idleAfterTurn(2);
    expect(t.session.planMode).toBe(false);
    const prompts = t.reqs("session/prompt");
    expect(prompts).toHaveLength(2);
    expect(prompts[1].params.prompt[0].text).not.toContain("[SeeWork plan mode]");
    expect(prompts[1].params.sessionId).toBe(prompts[0].params.sessionId);
    expect(t.reqs("session/load")).toHaveLength(1);
  });
});

describe("ACP: التحويلات", () => {
  it("permissionOutcome: allow_once بس، وبدونه cancelled (أبداً allow_always)", () => {
    const always = [{ optionId: "a", name: "Always", kind: "allow_always" as const }];
    expect(permissionOutcome(always, true)).toEqual({ outcome: "cancelled" });
    expect(permissionOutcome([{ optionId: "r", name: "No", kind: "reject_always" as const }], false)).toEqual({ outcome: "selected", optionId: "r" });
  });

  it("editProposal: ملف جديد، ومحتوى كامل، وجزء متكرر يطلع خام", () => {
    expect(editProposal({ path: "n.txt", newText: "x" }, null)).toEqual({ filePath: "n.txt", change: "content", after: "x" });
    expect(editProposal({ path: "a", oldText: "a\n", newText: "b\n" }, "a\n")).toEqual({ filePath: "a", change: "content", after: "b\n" });
    expect(editProposal({ path: "a", oldText: "x", newText: "y" }, "x x")).toMatchObject({ change: "patch" });
  });

  it("safeModeFor: يلقى بديل آمن لـ yolo، والوضع العادي ما يحتاج شي", () => {
    expect(safeModeFor({ currentModeId: "yolo", availableModes: [{ id: "yolo", name: "YOLO" }, { id: "default", name: "Default" }] })).toEqual({ needed: true, modeId: "default" });
    expect(safeModeFor({ currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] })).toEqual({ needed: false });
    expect(safeModeFor({ currentModeId: "bypassPermissions", availableModes: [{ id: "bypassPermissions", name: "Bypass" }] })).toEqual({ needed: true, modeId: undefined });
  });

  it("toCommands: أسماء غير صالحة تنشال", () => {
    expect(toCommands([{ name: "ok", description: "d" }, { name: "../x", description: "d" }])).toEqual([{ name: "ok", description: "d" }]);
  });

  it("acpLaunchSpec على ويندوز: ملف .cmd يمر عبر cmd.exe بوسائط ثابتة", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-acp-bin-"));
    const oldPath = process.env.PATH;
    const oldExt = process.env.PATHEXT;
    try {
      writeFileSync(path.join(dir, "gemini.cmd"), "@echo off\n");
      process.env.PATH = dir;
      process.env.PATHEXT = ".cmd";
      const spec = acpLaunchSpec(acpAgent("gemini")!, "win32");
      expect(spec?.verbatim).toBe(true);
      expect(spec?.args.at(-1)).toMatch(/gemini\.cmd" --acp$/);
    } finally {
      process.env.PATH = oldPath;
      process.env.PATHEXT = oldExt;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("acpEnvironment: يشيل مفاتيح المزوّدين الثانيين ومتغيرات SeeWork، ويخلي مفتاح الوكيل نفسه", () => {
    const env = acpEnvironment(acpAgent("gemini")!, { PATH: "/bin", OPENAI_API_KEY: "x", GEMINI_API_KEY: "g", SEEWORK_DATA_DIR: "/d" });
    expect(env).toEqual({ PATH: "/bin", GEMINI_API_KEY: "g" });
  });
});

describe("ACP: بدون توجيه", () => {
  it("رسالة «وجّه الحين» لوكيل ACP تروح لقائمة الانتظار، والسؤال المعلّق يبقى، وتنرسل مرة وحدة بعد الدور", async () => {
    const t = setup();
    expect(engineCaps("cursor").steer).toBeFalsy();
    expect("steer" in t.adapter).toBe(false);
    await t.session.send("ask-text");
    await waitFor(() => t.of("question-request").length === 1, "بطاقة السؤال");
    expect(await t.session.steer("بعد السؤال")).toBe("queued");
    expect(t.session.info().queue!.map((q) => q.text)).toEqual(["بعد السؤال"]);
    expect(t.status()).toBe("awaiting-answer");
    expect(t.of("approval-resolved")).toEqual([]);
    t.session.answer(t.of("question-request")[0].id, { "Project name?": "seework", "How many?": "3" });
    await t.idleAfterTurn(2);
    expect(t.of("user-text").map((e) => [e.text, !!e.steered])).toEqual([["ask-text", false], ["بعد السؤال", false]]);
    expect(t.reqs("session/prompt")).toHaveLength(2);
    expect(t.session.info().queue).toBeUndefined();
  });
});

describe("ACP: قراءة ملف حساس عن طريقنا (fs/read_text_file)", () => {
  const secret = () => writeFileSync(path.join(project, "server.pem"), "first\nFAKE-KEY\n");

  it.each(["partial"] as const)("وضع %s: بطاقة قبل القراءة، والرفض ما يطلّع المحتوى", async (approvalMode) => {
    secret();
    const t = setup({ approvalMode });
    await t.session.send("read-secret");
    await waitFor(() => t.of("tool-request").length === 1, "بطاقة القراءة");
    const { request } = t.of("tool-request")[0];
    expect(request.tool).toBe("Read");
    expect(path.basename(request.input.file_path as string)).toBe("server.pem");
    expect(t.of("approval-resolved")).toHaveLength(0);
    await t.session.reject(request.id);
    await t.idleAfterTurn();
    expect(t.fake().find((l) => l.read)!.read).toMatchObject({ ok: false });
    expect(t.fake().find((l) => l.read)!.read.content).toBeUndefined();
  });

  it("الموافقة تقرأ، والوصول الكامل بدون بطاقة، والملف العادي بدون بطاقة", async () => {
    secret();
    const ok = setup({ approvalMode: "partial" });
    await ok.session.send("read-secret");
    await waitFor(() => ok.of("tool-request").length === 1, "بطاقة القراءة");
    await ok.session.approve(ok.of("tool-request")[0].request.id);
    await ok.idleAfterTurn();
    expect(ok.fake().find((l) => l.read)!.read).toMatchObject({ ok: true, content: "FAKE-KEY" });

    const full = setup({ approvalMode: "full" });
    await full.session.send("read-secret");
    await full.idleAfterTurn();
    expect(full.of("tool-request")).toHaveLength(0);
    expect(full.fake().find((l) => l.read)!.read).toMatchObject({ ok: true });

    const plain = setup();
    await plain.session.send("read");
    await plain.idleAfterTurn();
    expect(plain.of("tool-request")).toHaveLength(0);
  });
});

describe("قراءة ملف كبير", () => {
  it("الكامل ينبه مرة، واللي من نصه أو اللي فشل ما ينحسب", async () => {
    const t = setup();
    await t.session.send("hello");
    await t.idleAfterTurn();
    t.session.largeReadsFn = () => true;
    writeFileSync(path.join(t.session.cwd, "big.txt"), "x".repeat(80 * 1024));
    await t.session.send("read-big");
    await t.idleAfterTurn(2);
    await waitFor(() => t.of("notice").some((e) => e.text.includes("big.txt")), "التنبيه");
    expect(t.of("notice").filter((e) => e.text.includes("big.txt")).map((e) => e.text)).toEqual([expect.stringContaining("(80 KB)")]);
  });
});

describe("أدوات MCP في سطر المحادثة", () => {
  it("Cursor يرسل اسم أداة MCP بعد بدايتها: السطر ينتظره ومرة وحدة، واللي ما يجي اسمها تنعرض لما تخلص", async () => {
    const t = setup();
    await t.session.send("mcp-late-name");
    await t.idleAfterTurn();
    expect(t.of("tool-use").map((e) => [e.tool, e.summary])).toEqual([["MCP", "seework/update_plan"], ["MCP: tool", "MCP: tool"]]);
  });

  it("Cursor وAntigravity: «MCP: خادم/أداة» بدل العنوان العام", () => {
    const cursor = { toolCallId: "1", title: "MCP: tool", kind: "other" as const, rawInput: { providerIdentifier: "seework", toolName: "update_plan", args: {} } };
    const anti = { toolCallId: "2", title: "MCP Tool delegate", rawInput: { ServerName: "seework", ToolName: "delegate", Arguments: {} } };
    expect([toolLabel(cursor), toolSummary(cursor, "C:/p")]).toEqual(["MCP", "seework/update_plan"]);
    expect([toolLabel(anti), toolSummary(anti, "C:/p")]).toEqual(["MCP", "seework/delegate"]);
    expect(mcpTarget({ toolCallId: "3", title: "x", kind: "execute" as const, rawInput: { command: "ls" } })).toBeNull();
    expect(mcpTarget({ toolCallId: "4", rawInput: { providerIdentifier: "seework" } } as never)).toBeNull();
  });
});
