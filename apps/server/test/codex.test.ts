import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DRAFT_BLOCK_PROMPT } from "../src/draftBlock.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyUsage, type ServerEvent } from "@seework/shared";
import { API_KEY_MESSAGE, CodexAdapter, KEY_REDIRECT_MESSAGE, NEEDS_LOGIN_MESSAGE, NO_KEY_MESSAGE, POLICY_MESSAGE, SANDBOX_SHELL_NOTICE } from "../src/engines/codex.js";
import { networkRetry, RESUME_PROMPT } from "../src/sessionNetwork.js";
import { Logger, setLogger, type LogRecord } from "../src/log.js";
import { RESUME_FAILED_NOTICE, Session } from "../src/session.js";
import { addMemory, memoryScope } from "../src/projectMemory.js";
import { saveSecret } from "../src/projectSecrets.js";
import { codexAuthInfo, deleteCodexKey, saveCodexKey, setCodexAuthMode } from "../src/codexAuth.js";
import { engineProvider } from "../src/engines/providers.js";

// كل الاختبارات على عملية وهمية (fake-codex.mjs) تحاكي codex app-server برسائل مسجّلة من تشغيل حقيقي؛ ما في Codex حقيقي
const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-codex", "fake-codex.mjs");

let project: string;
let tmp: string;
let logDir: string;
const sessions: Session[] = [];
/** معرّفات العمليات الوهمية لكل اختبار؛ ننتظر موتها قبل حذف المجلدات (القتل في ويندوز غير متزامن) */
const pidSources: (() => number[])[] = [];

beforeEach(() => {
  project = mkdtempSync(path.join(os.tmpdir(), "seework-codex-proj-"));
  tmp = mkdtempSync(path.join(os.tmpdir(), "seework-codex-tmp-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-codex-log-"));
  writeFileSync(path.join(project, "a.txt"), "hello\nworld\nline3\n");
  writeFileSync(path.join(project, "old.txt"), "remove me\n");
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(async () => {
  for (const s of sessions.splice(0)) s.close();
  const pids = pidSources.splice(0).flatMap((f) => f());
  await waitFor(() => pids.every((pid) => !alive(pid)), "انتهاء العمليات الوهمية");
  setLogger(null);
  // ويندوز ممكن يمسك المجلد لحظات بعد موت العملية (مثل فحص مكافح الفيروسات)؛ المجلد مؤقت فما نفشّل الاختبار بسببه
  for (const d of [project, tmp, logDir]) await removeLater(d);
});

async function waitFor(cond: () => boolean, what = "الشرط") {
  for (let i = 0; i < 250 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

const logRecords = () =>
  readdirSync(logDir)
    .flatMap((n) => readFileSync(path.join(logDir, n), "utf8").split("\n"))
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LogRecord);

type FakeLine = { pid?: number; apiKeyEnv?: string[]; in?: { id?: number | string; method?: string; params?: any; result?: any } };

function setup(opts: { flags?: string[]; resumeId?: string; importedFrom?: string } = {}) {
  const fakeLog = path.join(tmp, `fake-${randomUUID()}.jsonl`);
  const adapter = new CodexAdapter({ launchSpec: () => ({ file: process.execPath, args: [FAKE, fakeLog, ...(opts.flags ?? [])] }) });
  const events: ServerEvent[] = [];
  const restore = opts.resumeId
    ? { v: 1, id: randomUUID(), engine: "codex" as const, cwd: project, createdAt: 1, lastActivity: 1, usage: emptyUsage(), engineSessionId: opts.resumeId, ...(opts.importedFrom ? { importedFrom: opts.importedFrom } : {}), status: "idle" as const }
    : undefined;
  const session = new Session(project, (e) => events.push(e), "codex", adapter, { restore });
  sessions.push(session);
  const of = <T extends ServerEvent["type"]>(t: T) => events.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  /** كل ما وصل للعملية الوهمية (من كل تشغيلاتها) بالترتيب */
  const fake = (): FakeLine[] => (existsSync(fakeLog) ? readFileSync(fakeLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const received = () => fake().flatMap((l) => (l.in ? [l.in] : []));
  const requests = (method: string) => received().filter((m) => m.method === method);
  /** ردودنا على طلبات الموافقة (رسائل فيها result.decision) */
  const decisions = () => received().filter((m) => m.result && "decision" in m.result).map((m) => m.result.decision as string);
  const pids = () => fake().flatMap((l) => (l.pid ? [l.pid] : []));
  pidSources.push(pids);
  const status = () => session.info().status;
  const idleAfterTurn = (n = 1) => waitFor(() => of("turn-done").length >= n && status() === "idle", `انتهاء الدور ${n}`);
  return { adapter, session, events, of, fake, received, requests, decisions, pids, status, idleAfterTurn };
}

async function removeLater(dir: string) {
  for (let i = 0; i < 30; i++) {
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("Codex Reasoning Effort", () => {
  it("ذاكرة المشروع تروح كـ developerInstructions عند بدء الخيط", async () => {
    addMemory(memoryScope(project), project, "decision", "MEMORY_MARKER");
    const t = setup();
    await t.session.send("hello");
    await t.idleAfterTurn();
    expect(t.requests("thread/start")[0].params.developerInstructions).toContain("MEMORY_MARKER");
  });

  it("CLAUDE.md يروح لـ Codex في developerInstructions، وAGENTS.md لا (يقرأه بنفسه)", async () => {
    writeFileSync(path.join(project, "CLAUDE.md"), "CLAUDE_MARKER\n@AGENTS.md\n");
    writeFileSync(path.join(project, "AGENTS.md"), "AGENTS_MARKER");
    try {
      const t = setup();
      await t.session.send("hello");
      await t.idleAfterTurn();
      const dev = t.requests("thread/start")[0].params.developerInstructions as string;
      expect(dev).toContain("CLAUDE_MARKER");
      expect(dev).not.toContain("AGENTS_MARKER");
    } finally {
      rmSync(path.join(project, "CLAUDE.md"), { force: true });
      rmSync(path.join(project, "AGENTS.md"), { force: true });
    }
  });

  it("بدون ذاكرة: developerInstructions فيها تعليمة مربع النص بس", async () => {
    const t = setup();
    await t.session.send("hello");
    await t.idleAfterTurn();
    expect(t.requests("thread/start")[0].params.developerInstructions).toBe(DRAFT_BLOCK_PROMPT);
  });

  it("lists the available account models and switches on the next turn", async () => {
    const t = setup({ flags: ["--effort-models"] });
    await t.session.loadModels();
    expect(t.of("models").at(-1)?.models.map((model) => model.value)).toEqual(["default", "gpt-6.1-sol", "other-model"]);
    expect(() => t.session.setModel("missing-model")).toThrow("Model unavailable");
    t.session.setModel("other-model");
    await t.session.send("hello");
    await t.idleAfterTurn();
    expect(t.requests("turn/start")[0].params.model).toBe("other-model");
    t.session.setModel("default");
    await t.session.send("hello");
    await t.idleAfterTurn(2);
    expect(t.requests("turn/start")[1].params.model).toBe("gpt-6.1-sol");
    expect(t.requests("thread/start")).toHaveLength(1);
  });
  it("uses the effective model catalog and changes effort on new turns in the same process", async () => {
    const t = setup({ flags: ["--effort-models"] });
    await t.session.loadEffortOptions();
    expect(t.session.info().effortOptions).toEqual(["low", "high", "ultra"]);
    expect(() => t.session.setEffort("medium")).toThrow();
    expect(() => t.session.setEffort("not-a-level")).toThrow();
    for (const [index, effort] of (["ultra", "high", null] as const).entries()) {
      t.session.setEffort(effort);
      await t.session.send("scenario:text");
      await t.idleAfterTurn(index + 1);
    }
    expect(t.pids()).toHaveLength(1);
    expect(t.requests("turn/start").map((m) => m.params.effort)).toEqual(["ultra", "high", "low"]);
    expect(t.requests("thread/start")[0].params).toMatchObject({ model: "gpt-6.1-sol", sandbox: "workspace-write", approvalPolicy: "untrusted" });
  });

  it("رد turn/start والدور كامل في نفس الـ chunk: الدور ينتهي فعلاً، والرسالة الجاية تبدأ دور جديد (مو توجيه لدور خلص)", async () => {
    const t = setup({ flags: ["--one-chunk"] });
    for (let n = 1; n <= 3; n++) {
      await t.session.send("scenario:text");
      await t.idleAfterTurn(n);
    }
    expect(t.requests("turn/start")).toHaveLength(3);
    expect(t.requests("turn/steer")).toHaveLength(0);
  });

  it("preserves Plan Mode and its approval policy with an explicit effort", async () => {
    const t = setup({ flags: ["--effort-models"], resumeId: "resume-plan" });
    await t.session.setApprovalMode("full");
    await t.session.setPlanMode(true);
    await t.session.loadEffortOptions();
    t.session.setEffort("high");
    await t.session.send("scenario:command:write");
    await t.idleAfterTurn();
    expect(t.requests("turn/start")[0].params).toMatchObject({
      collaborationMode: { mode: "plan", settings: { reasoning_effort: "high" } },
      environments: [], sandboxPolicy: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted",
    });
    expect(t.requests("turn/start")[0].params.effort).toBeUndefined();
    expect(t.decisions()).toEqual(["decline"]);
    expect(readFileSync(path.join(project, "a.txt"), "utf8")).toBe("hello\nworld\nline3\n");
    expect(t.session.info().approvalMode).toBe("full");
  });
});

describe("Codex Plan Mode", () => {
  it("starts a native planning turn with command execution and each configured MCP disabled", async () => {
    const t = setup();
    await t.session.setPlanMode(true);
    await t.session.send("scenario:plan");
    await t.idleAfterTurn();
    expect(t.requests("initialize")[0].params.capabilities.experimentalApi).toBe(true);
    expect(t.requests("thread/start")[0].params).toMatchObject({ sandbox: "read-only", approvalPolicy: "untrusted", environments: [], config: { mcp_servers: { approved: { enabled: false } } } });
    expect(t.requests("turn/start")[0].params).toMatchObject({ environments: [], collaborationMode: { mode: "plan" }, sandboxPolicy: { type: "readOnly", networkAccess: false } });
    expect(t.session.info().pendingPlan?.text).toBe("A native proposal");
    await t.session.executePlan(t.session.info().pendingPlan!.id);
    await t.idleAfterTurn(2);
    expect(t.requests("thread/resume")[0].params).toMatchObject({ sandbox: "workspace-write", approvalPolicy: "untrusted" });
  });

  it.each(["--no-plan", "--ignore-sandbox", "--active-mcp", "--managed-hooks"])("fails closed on capability mismatch %s", async (flag) => {
    const t = setup({ flags: [flag], resumeId: "resume-plan" });
    await t.session.setPlanMode(true);
    await t.session.send("scenario:plan");
    await waitFor(() => t.status() === "error");
    expect(t.requests("turn/start")).toHaveLength(0);
    expect(t.session.planMode).toBe(true);
  });

  it.each(["command:write", "edit:ok"])("declines provider requests under full approvals: %s", async (scenario) => {
    const t = setup({ resumeId: "resume-plan" });
    await t.session.setApprovalMode("full");
    await t.session.setPlanMode(true);
    await t.session.send("scenario:" + scenario);
    await t.idleAfterTurn();
    expect(t.decisions()).toEqual(["decline"]);
    expect(t.of("edit-request")).toHaveLength(0);
    expect(t.of("tool-request")).toHaveLength(0);
    expect(readFileSync(path.join(project, "a.txt"), "utf8")).toBe("hello\nworld\nline3\n");
  });

  it("answers native clarification and supplies selected text without shell access", async () => {
    const t = setup();
    await t.session.setPlanMode(true);
    await t.session.send("scenario:plan:question", [{ name: "notes.txt", mime: "text/plain", dataBase64: Buffer.from("project notes").toString("base64") }]);
    await waitFor(() => t.of("question-request").length === 1);
    const question = t.of("question-request")[0];
    t.session.answer(question.id, { "Which scope?": "Local" });
    await t.idleAfterTurn();
    expect(t.requests("turn/start")[0].params.input[0].text).toContain("project notes");
    expect(t.of("assistant-text").at(-1)?.text).toBe("Local");
  });
});

describe("CodexAdapter: ملخّص الاستدلال", () => {
  it("يعرض ملخّص reasoning كتفكير مطوي، وما يعرض النص الخام ولا الملخّص الفاضي", async () => {
    const t = setup();
    await t.session.send("scenario:reasoning");
    await t.idleAfterTurn();
    expect(t.of("assistant-thinking").map((e) => e.text)).toEqual(["**Planning**\n\nCheck the file first."]);
    expect(JSON.stringify(t.of("assistant-thinking"))).not.toContain("raw chain of thought");
    expect(t.of("assistant-text").at(-1)?.text).toBe("تم.");
  });
});

describe("CodexAdapter: قراءة ملف كبير", () => {
  it("الملف الكامل ينبه مرة، والجزء ما ينحسب", async () => {
    writeFileSync(path.join(project, "big.txt"), "x".repeat(80 * 1024));
    const t = setup();
    t.session.largeReadsFn = () => true;
    await t.session.send("scenario:read");
    await t.idleAfterTurn();
    await waitFor(() => t.of("notice").length > 0, "التنبيه");
    expect(t.of("notice").map((e) => e.text)).toEqual([expect.stringContaining("big.txt (80 KB)")]);
  });
});

describe("CodexAdapter: دور كامل", () => {
  it("نص وأداة ونهاية الدور، بالتوكنز وبدون تكلفة، وبوضع الأمان المطلوب", async () => {
    process.env.OPENAI_API_KEY = "sk-test-should-not-pass-0000000000";
    try {
      const t = setup();
      await t.session.send("scenario:text مرحبا");
      await t.idleAfterTurn();
      expect(t.of("assistant-text").map((e) => e.text)).toEqual(["سأشغّل أمراً.", "تم."]);
      expect(t.of("tool-use")[0]).toMatchObject({ tool: "Shell", summary: "git status --short" });
      const done = t.of("turn-done")[0];
      // inputTokens عند codex يشمل الكاش: 1000 منها 500 من الكاش
      expect(done.usage).toMatchObject({ inputTokens: 500, cacheReadTokens: 500, outputTokens: 50 });
      expect(done.usage.costUsd).toBeUndefined();
      expect(done.turnCostUsd).toBeUndefined();

      const [init] = t.requests("initialize");
      expect(init.params.capabilities).toEqual({ experimentalApi: false, requestAttestation: false });
      const [start] = t.requests("thread/start");
      // صندوق workspace-write وموافقة على كل شي، وبدون تغيير النموذج
      expect(start.params).toEqual({ cwd: project, approvalPolicy: "untrusted", approvalsReviewer: "user", sandbox: "workspace-write", developerInstructions: DRAFT_BLOCK_PROMPT });
      expect(t.requests("account/read")[0].params).toEqual({ refreshToken: false });
      expect(t.fake()[0].apiKeyEnv).toEqual([]);
    } finally {
      delete process.env.OPENAI_API_KEY;
    }
  });

  it("حدث وطلب غير معروفين وسطر مو JSON: تتجاهل بدون ما تطيح، والطلب يُرد عليه بخطأ", async () => {
    const t = setup();
    await t.session.send("scenario:unknown");
    await t.idleAfterTurn();
    expect(t.of("assistant-text").at(-1)?.text).toBe("ما زلت شغّال.");
    expect(t.of("error")).toEqual([]);
    const reply = t.received().find((m) => m.id === 900 && !m.method) as { error?: { code: number } } | undefined;
    expect(reply?.error?.code).toBe(-32601);
    const recs = logRecords();
    expect(recs.some((r) => r.level === "debug" && r.msg.startsWith("حدث غير معروف") && r.data?.method === "thread/fancyNewThing/updated")).toBe(true);
    expect(recs.some((r) => r.msg.startsWith("سطر غير JSON"))).toBe(true);
    expect(recs.some((r) => r.level === "warn" && r.msg === "تنبيه من Codex")).toBe(true);
  });

  it("دور فاشل: رسالة الخطأ من Codex تظهر للمستخدم والجلسة ترجع جاهزة", async () => {
    const t = setup();
    await t.session.send("scenario:fail");
    await t.idleAfterTurn();
    expect(t.of("error")[0].message).toContain("usage limit reached");
  });
});

describe("CodexAdapter: موافقة الأوامر", () => {
  it("طلب أمر يظهر بالأمر والمجلد، والموافقة توصل accept", async () => {
    const t = setup();
    await t.session.send("scenario:command");
    await waitFor(() => t.of("tool-request").length === 1, "طلب الأمر");
    const req = t.of("tool-request")[0].request;
    expect(req.tool).toBe("Shell");
    expect(req.input.command).toContain("git status --short");
    expect(req.input.cwd).toBe(project);
    // المجلد ينعرض من cwd بلغة الواجهة، مو كنص عربي ثابت في الوصف
    expect(String(req.input.description ?? "")).not.toContain("المجلد");
    expect(t.status()).toBe("awaiting-approval");
    t.session.approve(req.id);
    await t.idleAfterTurn();
    expect(t.decisions()).toEqual(["accept"]);
    expect(t.of("assistant-text").at(-1)?.text).toBe("نفّذت الأمر.");
  });

  it("رفض بسبب: السبب يوصل كرسالة مستخدم داخل نفس الدور قبل decline", async () => {
    const t = setup();
    await t.session.send("scenario:command");
    await waitFor(() => t.of("tool-request").length === 1, "طلب الأمر");
    t.session.reject(t.of("tool-request")[0].request.id, "استخدم git log بدلاً منه");
    await t.idleAfterTurn();
    expect(t.decisions()).toEqual(["decline"]);
    const msgs = t.received();
    const steerAt = msgs.findIndex((m) => m.method === "turn/steer");
    const declineAt = msgs.findIndex((m) => m.result?.decision === "decline");
    expect(steerAt).toBeGreaterThanOrEqual(0);
    expect(steerAt).toBeLessThan(declineAt);
    expect(msgs[steerAt].params.input[0].text).toContain("استخدم git log بدلاً منه");
    expect(msgs[steerAt].params.expectedTurnId).toBe("turn-1");
    // codex استجاب للسبب
    expect(t.of("assistant-text").at(-1)?.text).toContain("استخدم git log بدلاً منه");
    expect(t.of("approval-resolved")[0]).toMatchObject({ approved: false });
  });

  it("declines a rejected command without steering when no reason was provided", async () => {
    const t = setup();
    const file = path.join(project, "a.txt");
    const before = readFileSync(file, "utf8");
    await t.session.send("scenario:command:write");
    await waitFor(() => t.of("tool-request").length === 1);
    t.session.reject(t.of("tool-request")[0].request.id);
    await t.idleAfterTurn();
    expect(t.decisions()).toEqual(["decline"]);
    expect(t.requests("turn/steer")).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});

describe("CodexAdapter: تعديل الملفات", () => {
  it("الـ diff محسوب من الملف الحالي، والموافقة توصل accept ويتعدّل الملف", async () => {
    const t = setup();
    await t.session.send("scenario:edit:ok");
    await waitFor(() => t.of("edit-request").length === 1, "طلب التعديل");
    const { edit } = t.of("edit-request")[0];
    expect(edit).toMatchObject({ tool: "Edit", filePath: "a.txt", before: "hello\nworld\nline3\n", after: "hello\nseework\nline3\n" });
    expect(edit.more).toBeUndefined();
    t.session.approve(edit.id);
    await t.idleAfterTurn();
    expect(t.decisions()).toEqual(["accept"]);
    expect(readFileSync(path.join(project, "a.txt"), "utf8")).toBe("hello\nseework\nline3\n");
  });

  it("رفض تعديل بسبب: الملف ما يتغير والسبب يوصل", async () => {
    const t = setup();
    await t.session.send("scenario:edit:ok");
    await waitFor(() => t.of("edit-request").length === 1, "طلب التعديل");
    t.session.reject(t.of("edit-request")[0].edit.id, "أبي سلام بدل seework");
    await t.idleAfterTurn();
    expect(t.decisions()).toEqual(["decline"]);
    expect(t.requests("turn/steer")[0].params.input[0].text).toContain("أبي سلام بدل seework");
    expect(readFileSync(path.join(project, "a.txt"), "utf8")).toBe("hello\nworld\nline3\n");
    expect(t.of("assistant-text").at(-1)?.text).toContain("أبي سلام بدل seework");
  });

  it("طلب واحد بعدة ملفات (من التسجيل الحقيقي): بطاقة وحدة فيها كل الملفات وقرار واحد", async () => {
    const t = setup();
    await t.session.send("scenario:edit:multi");
    await waitFor(() => t.of("edit-request").length === 1, "طلب التعديل");
    const { edit } = t.of("edit-request")[0];
    expect(edit).toMatchObject({ filePath: "a.txt", after: "hello\nseework\nline3\n" });
    expect(edit.more).toEqual([
      { tool: "Write", filePath: "new.txt", before: "", after: "new file\n" },
      { tool: "Delete", filePath: "old.txt", before: "remove me\n", after: "" },
    ]);
    t.session.approve(edit.id);
    await t.idleAfterTurn();
    expect(t.decisions()).toEqual(["accept"]);
  });

  it("ملف خارج المشروع في الطلب: يُرفض كاملاً تلقائياً بدون بطاقة", async () => {
    const t = setup();
    await t.session.send("scenario:edit:outside");
    await t.idleAfterTurn();
    expect(t.of("edit-request")).toEqual([]);
    expect(t.decisions()).toEqual(["decline"]);
    expect(t.requests("turn/steer")[0].params.input[0].text).toContain("خارج مجلد المشروع");
    expect(existsSync(path.join(project, "..", "outside-seework.txt"))).toBe(false);
  });

  it("patch ما ينطبق: يُعرض خاماً وما يتوافق عليه تلقائياً", async () => {
    const t = setup();
    await t.session.send("scenario:edit:badpatch");
    await waitFor(() => t.of("edit-request").length === 1, "طلب التعديل");
    const { edit } = t.of("edit-request")[0];
    expect(edit).toMatchObject({ filePath: "a.txt", before: "", after: "", raw: "@@ -1 +1 @@\n-not in the file\n+y\n" });
    await new Promise((r) => setTimeout(r, 200));
    expect(t.decisions()).toEqual([]);
    expect(t.status()).toBe("awaiting-approval");
    t.session.reject(edit.id);
    await t.idleAfterTurn();
    expect(t.decisions()).toEqual(["decline"]);
  });
});

describe("CodexAdapter: موت العملية والإيقاف والاستئناف", () => {
  it("موت العملية مع موافقة معلّقة: الحالة error والموافقة تنلغي، والرسالة الجاية تشغّلها وتستأنف", async () => {
    const t = setup();
    await t.session.send("scenario:die");
    await waitFor(() => t.of("tool-request").length === 1, "طلب الأمر");
    await waitFor(() => t.status() === "error", "حالة error");
    const reqId = t.of("tool-request")[0].request.id;
    expect(t.of("approval-resolved")).toEqual([expect.objectContaining({ id: reqId, approved: false, cancelled: true })]);
    expect(t.of("error")[0].message).toContain("توقفت عملية Codex");
    const [firstPid] = t.pids();
    await waitFor(() => !alive(firstPid), "انتهاء العملية الأولى");

    await t.session.send("scenario:text");
    await t.idleAfterTurn();
    expect(t.pids()).toHaveLength(2);
    // التشغيل الثاني يستأنف نفس الـ thread بدل ما يبدأ جديد
    expect(t.requests("thread/start")).toHaveLength(1);
    const reported = logRecords().find((r) => r.msg === "حُفظ معرّف جلسة المحرّك للاستئناف")?.data?.engineSessionId;
    expect(reported).toBeTruthy();
    expect(t.requests("thread/resume")[0].params).toMatchObject({ threadId: reported, approvalPolicy: "untrusted", sandbox: "workspace-write" });
    expect(t.of("assistant-text").at(-1)?.text).toBe("تم.");
  });

  it("محادثة مستوردة: أول تشغيل يفرّع منها وما يكتب فيها، ويحفظ معرّف التفريعة", async () => {
    const from = "01a13ef0-0000-7000-8000-import000001";
    const t = setup({ resumeId: from, importedFrom: from });
    await t.session.send("scenario:text");
    await t.idleAfterTurn();
    expect(t.requests("thread/resume")).toEqual([]);
    expect(t.requests("thread/start")).toEqual([]);
    expect(t.requests("thread/fork")[0].params).toMatchObject({ threadId: from, cwd: project, approvalPolicy: "untrusted", sandbox: "workspace-write" });
    expect(t.session.engineSessionId).toBeTruthy();
    expect(t.session.engineSessionId).not.toBe(from);
    expect(t.session.importedFrom).toBe(from);
  });

  it("الاستئناف بعد إعادة التشغيل يمرر معرّف thread، والاستخدام القديم ما ينحسب مرتين", async () => {
    const t = setup({ resumeId: "01a13ef0-0000-7000-8000-resume00001" });
    await t.session.send("scenario:text");
    await t.idleAfterTurn();
    expect(t.requests("thread/start")).toEqual([]);
    expect(t.requests("thread/resume")[0].params).toEqual({ threadId: "01a13ef0-0000-7000-8000-resume00001", cwd: project, approvalPolicy: "untrusted", approvalsReviewer: "user", sandbox: "workspace-write", developerInstructions: DRAFT_BLOCK_PROMPT });
    // مجاميع الـ thread القديمة (90000) خط أساس، وما يُحسب إلا الدور الجديد
    expect(t.of("turn-done")[0].usage.inputTokens).toBeLessThan(90000);
  });

  it("thread ما لقاه codex: سطر توضيحي، thread جديد، والرسالة توصل له", async () => {
    const t = setup({ resumeId: "missing-thread" });
    await t.session.send("scenario:text");
    await t.idleAfterTurn();
    expect(t.of("notice")[0].text).toBe(RESUME_FAILED_NOTICE);
    expect(t.requests("thread/start")).toHaveLength(1);
    expect(t.requests("turn/start")[0].params.input[0].text).toContain("scenario:text");
  });

  it("انقطاع الشبكة: الجلسة تعرض إنها تنتظر الشبكة لين يرجع Codex", async () => {
    const t = setup();
    await t.session.send("scenario:network:back");
    await waitFor(() => t.session.info().networkWait === true, "ينتظر الشبكة");
    expect(t.session.info().status).toBe("running");
    await t.idleAfterTurn();
    expect(t.session.info().networkWait).toBeUndefined();
    expect(t.of("error")).toEqual([]);
  });

  it("Codex استسلم من الاتصال: SeeWork يكمّل الدور لحاله؛ ورفض الخادم بكود HTTP ما ينعاد", async () => {
    const delays = networkRetry.delaysMs;
    networkRetry.delaysMs = [20];
    try {
      const t = setup();
      await t.session.send("scenario:network:lost");
      await waitFor(() => t.requests("turn/start").length === 2, "الإكمال");
      expect(t.requests("turn/start")[1].params.input[0].text).toBe(RESUME_PROMPT);
      await t.idleAfterTurn(2);
      expect(t.of("error")).toEqual([]);
      const refused = setup();
      await refused.session.send("scenario:network:403");
      await refused.idleAfterTurn();
      expect(refused.of("error")).toHaveLength(1);
      expect(refused.requests("turn/start")).toHaveLength(1);
    } finally {
      networkRetry.delaysMs = delays;
    }
  });

  it("ساندبوكس ويندوز يرفض تشغيل الطرفية: تنبيه وحده بالسبب والحل، والدور يكمل", async () => {
    const t = setup();
    await t.session.send("scenario:text stderr:sandbox");
    await t.idleAfterTurn();
    await expect.poll(() => t.of("notice").map((e) => e.text)).toEqual([SANDBOX_SHELL_NOTICE]);
    expect(SANDBOX_SHELL_NOTICE).toContain("winget install --id Microsoft.PowerShell");
    expect(t.of("assistant-text").length).toBeGreaterThan(0);
    await t.session.send("scenario:text");
    await t.idleAfterTurn(2);
    expect(t.of("notice")).toHaveLength(1);
  });

  it("زر الإيقاف أثناء دور شغّال: turn/interrupt وتنتهي الجلسة جاهزة", async () => {
    const t = setup();
    await t.session.send("scenario:slow");
    await waitFor(() => t.of("assistant-text").length === 1, "بداية الدور");
    await t.session.interrupt();
    await t.idleAfterTurn();
    expect(t.requests("turn/interrupt")[0].params).toEqual({ threadId: expect.any(String), turnId: "turn-1" });
  });

  it("الإيقاف وموافقة معلّقة: الرد cancel بدون سبب", async () => {
    const t = setup();
    await t.session.send("scenario:command");
    await waitFor(() => t.of("tool-request").length === 1, "طلب الأمر");
    await t.session.interrupt();
    await t.idleAfterTurn();
    expect(t.decisions()).toEqual(["cancel"]);
    expect(t.requests("turn/steer")).toEqual([]);
    expect(t.requests("turn/interrupt")).toHaveLength(1);
    expect(t.of("approval-resolved")).toEqual([expect.objectContaining({ cancelled: true, approved: false })]);
  });

  it("إغلاق الجلسة يقتل العملية بمعرّفها", async () => {
    const t = setup();
    await t.session.send("scenario:slow");
    await waitFor(() => t.pids().length === 1 && t.of("assistant-text").length === 1, "تشغيل العملية");
    const [pid] = t.pids();
    expect(alive(pid)).toBe(true);
    t.session.close();
    await waitFor(() => !alive(pid), "قتل العملية");
    expect(logRecords().some((r) => r.msg === "أُنهيت عملية Codex وأبناؤها" && r.data?.pid === pid)).toBe(true);
  });
});

describe("CodexAdapter: الدخول والإصدار ووضع الأمان", () => {
  const failsWith = async (flags: string[], expected: string) => {
    const t = setup({ flags });
    await t.session.send("scenario:text");
    await waitFor(() => t.status() === "error", "حالة error");
    expect(t.of("error")[0].message).toContain(expected);
    expect(t.requests("turn/start")).toEqual([]);
    const [pid] = t.pids();
    await waitFor(() => !alive(pid), "قتل العملية");
  };

  it("غير مسجّل دخول: خطأ عربي فيه الأمر", () => failsWith(["--no-login"], NEEDS_LOGIN_MESSAGE));
  it("مسجّل بمفتاح API: يرفض", () => failsWith(["--api-key"], API_KEY_MESSAGE));

  it("أسرار المشروع: Codex ياخذ المسموح للوكيل بس", async () => {
    saveSecret(memoryScope(project), project, { name: "SHOP_API_KEY", value: "shop-value", agent: true });
    saveSecret(memoryScope(project), project, { name: "PRIVATE_API_KEY", value: "private-value" });
    const t = setup();
    await t.session.send("scenario:text");
    await t.idleAfterTurn();
    expect(t.fake()[0].apiKeyEnv).toEqual(["SHOP_API_KEY"]);
    expect(Object.keys(t.session.secrets("user"))).toEqual(["PRIVATE_API_KEY", "SHOP_API_KEY"]);
  });

  describe("مفتاح API من إعدادات SeeWork", () => {
    const key = "sk-" + "fake".repeat(8);
    afterEach(() => {
      setCodexAuthMode("chatgpt");
      deleteCodexKey();
    });

    it("يوصل عبر stdin لذاكرة Codex بس: مو في البيئة ولا الأمر ولا السجل", async () => {
      saveCodexKey(key);
      setCodexAuthMode("apiKey");
      const t = setup();
      await t.session.send("scenario:text");
      await t.idleAfterTurn();
      expect(t.requests("account/login/start").map((r) => r.params)).toEqual([{ type: "apiKey", apiKey: key }]);
      expect(t.fake()[0]).toMatchObject({ apiKeyEnv: [], memoryLogin: true });
      expect(JSON.stringify(t.fake()[0])).not.toContain(key);
      expect(JSON.stringify(logRecords())).not.toContain(key);
      expect(codexAuthInfo()).toEqual({ mode: "apiKey", keySaved: true, keyHint: "fake" });
    });

    it("بدون مفتاح محفوظ: يوقف قبل ما يشغّل Codex، وحالة المحرّك «يحتاج مفتاح»", async () => {
      setCodexAuthMode("apiKey");
      const t = setup();
      await t.session.send("scenario:text");
      await waitFor(() => t.status() === "error", "حالة error");
      expect(t.of("error")[0].message).toContain(NO_KEY_MESSAGE);
      expect(t.pids()).toEqual([]);
      expect(await engineProvider("codex")!.login!(async () => { throw new Error("ما ينسأل"); })).toMatchObject({ state: "needs-api-key" });
    });

    it("إعدادات توجّه الطلبات لمزوّد ثاني: المفتاح ما ينرسل", async () => {
      saveCodexKey(key);
      setCodexAuthMode("apiKey");
      const t = setup({ flags: ["--other-provider"] });
      await t.session.send("scenario:text");
      await waitFor(() => t.status() === "error", "حالة error");
      expect(t.of("error")[0].message).toContain(KEY_REDIRECT_MESSAGE);
      expect(t.requests("account/login/start")).toEqual([]);
    });

    it("تغيير الطريقة: الرسالة الجاية تشغّل Codex من جديد وتكمل نفس المحادثة", async () => {
      const t = setup();
      await t.session.send("scenario:text");
      await t.idleAfterTurn();
      expect(t.requests("account/login/start")).toEqual([]);
      saveCodexKey(key);
      setCodexAuthMode("apiKey");
      t.session.credentialsChanged();
      await t.session.send("scenario:text");
      await waitFor(() => t.requests("turn/start").length === 2, "الدور الثاني");
      expect(t.requests("account/login/start")).toHaveLength(1);
      expect(t.requests("thread/resume")).toHaveLength(1);
    });

    it("مفتاح شكله غلط ينرفض بدون ما ينذكر في الرسالة", () => {
      const bad = "sk-ant with spaces";
      expect(() => saveCodexKey(bad)).toThrow(/مفتاح OpenAI غير صحيح/);
      try { saveCodexKey(bad); } catch (e) { expect((e as Error).message).not.toContain(bad); }
      expect(codexAuthInfo().keySaved).toBe(false);
    });
  });
  it("إصدار أقدم من المدعوم: يرفض", () => failsWith(["--old"], "أقل إصدار مدعوم"));
  it("codex ما طبّق وضع الأمان: يوقف", () => failsWith(["--bad-policy"], POLICY_MESSAGE));
  it("Codex refuses an automated approvals reviewer", () => failsWith(["--bad-reviewer"], POLICY_MESSAGE));

  it("refuses to open a working thread if the native delegation flags are ineffective", async () => {
    const t = setup({ flags: ["--enabled-subagents"] });
    await t.session.send("scenario:text");
    await waitFor(() => t.status() === "error");
    expect(t.requests("thread/start")).toEqual([]);
    expect(t.requests("turn/start")).toEqual([]);
  });

  it("refuses to send prompts when resume returns a child thread", async () => {
    const t = setup({ flags: ["--resume-child"], resumeId: "subagent-thread" });
    await t.session.send("scenario:text");
    await waitFor(() => t.status() === "error");
    expect(t.requests("thread/resume")).toHaveLength(1);
    expect(t.requests("turn/start")).toEqual([]);
  });

  it("declines foreign and stale approvals without mixing child events into the root feed", async () => {
    const t = setup();
    await t.session.send("scenario:foreign:approval");
    await t.idleAfterTurn();
    expect(t.decisions()).toEqual(["decline", "decline"]);
    expect(t.of("tool-request")).toEqual([]);
    expect(t.of("tool-use")).toEqual([]);
    expect(t.of("assistant-text")).toHaveLength(1);
    expect(JSON.stringify(t.of("assistant-text"))).toContain("Denied requests: decline, decline");
  });
});

describe("السجل", () => {
  it("ما فيه محتوى ملفات ولا بريد الحساب", async () => {
    const t = setup();
    await t.session.send("scenario:edit:ok");
    await waitFor(() => t.of("edit-request").length === 1, "طلب التعديل");
    t.session.approve(t.of("edit-request")[0].edit.id);
    await t.idleAfterTurn();
    const text = readdirSync(logDir).map((n) => readFileSync(path.join(logDir, n), "utf8")).join("");
    expect(text).not.toContain("user@example.com");
    expect(text).not.toContain("line3");
    expect(text).toContain("Codex جاهز");
  });
});

describe("CodexAdapter: الأوامر والسكلز", () => {
  it("loadCommands: /compact الثابت + السكلز المفعّلة من skills/list (المعطّلة لا)، قبل أي رسالة", async () => {
    const t = setup();
    const list = await t.session.loadCommands();
    expect(list.map((c) => c.name)).toEqual(["compact", "project-map"]);
    expect(list[1]).toEqual({ name: "project-map", description: "خريطة مختصرة", skill: { provider: "codex", source: "user" } });
    expect(list[1].description).toBe("خريطة مختصرة");
    expect(t.requests("skills/list")[0].params).toEqual({ cwds: [project] });
    // ما انرسلت أي رسالة للنموذج
    expect(t.requests("turn/start")).toEqual([]);
    expect(t.session.cachedCommands).toEqual(list);
  });

  it("skills/list غير مدعوم (إصدار أقدم): يرجع /compact بس بدون ما يطيح", async () => {
    const t = setup({ flags: ["--no-skills"] });
    expect((await t.session.loadCommands()).map((c) => c.name)).toEqual(["compact"]);
    expect(logRecords().some((r) => r.level === "warn" && r.msg === "تعذّر جلب مهارات Codex")).toBe(true);
  });

  it("/اسم-سكل: تنرسل كعنصر skill مع إشارة $الاسم بدل نص /الاسم", async () => {
    const t = setup();
    await t.session.loadCommands();
    await t.session.send("/project-map اشرح الهيكل");
    await t.idleAfterTurn();
    const input = t.requests("turn/start").at(-1)!.params.input;
    expect(input).toEqual([
      { type: "text", text: "$project-map اشرح الهيكل", text_elements: [] },
      { type: "skill", name: "project-map", path: "/skills/project-map/SKILL.md" },
    ]);
  });

  it("/اسم-سكل مع مرفقات: يُرفض برسالة واضحة بدل ما تضيع المرفقات؛ والنص العادي مع مرفقات يمر", async () => {
    const t = setup();
    await t.session.loadCommands();
    const file = { name: "a.png", mime: "image/png", dataBase64: Buffer.from("png").toString("base64") };
    await expect(t.session.send("/project-map اشرح", [file])).rejects.toThrow("لا يمكن إرسال مهارة Codex (/project-map) مع مرفقات");
    // ما انكتبت الرسالة ولا انرسل دور
    expect(t.of("user-text")).toEqual([]);
    expect(t.requests("turn/start")).toEqual([]);
    expect(t.adapter.rejectInput("/unknown-thing", 1)).toBeNull();
    expect(t.adapter.rejectInput("/project-map", 0)).toBeNull();
  });

  it("اسم غير سكل: يبقى نصاً عادياً", async () => {
    const t = setup();
    await t.session.loadCommands();
    await t.session.send("/unknown-thing hi");
    await t.idleAfterTurn();
    expect(t.requests("turn/start").at(-1)!.params.input).toEqual([{ type: "text", text: "/unknown-thing hi", text_elements: [] }]);
  });

  it("/compact: يطلب thread/compact/start (مو نص للنموذج) وينتهي الدور", async () => {
    const t = setup();
    await t.session.send("scenario:text");
    await t.idleAfterTurn(1);
    await t.session.send("/compact");
    await waitFor(() => t.requests("thread/compact/start").length === 1, "طلب التلخيص");
    expect(t.requests("thread/compact/start")[0].params).toEqual({ threadId: expect.any(String) });
    // ما انرسل للنموذج كرسالة
    expect(t.requests("turn/start")).toHaveLength(1);
    await t.idleAfterTurn(2);
  });
});

describe("CodexAdapter: توجيه الدور (turn/steer)", () => {
  const userTexts = (t: ReturnType<typeof setup>) => t.of("user-text").map((e) => ({ text: e.text, steered: !!e.steered }));

  it("الرسالة الموجّهة توصل وسط الدور، والدور يكمل بدور واحد، وتنكتب في مكانها بعلامة التوجيه", async () => {
    const t = setup();
    await t.session.send("scenario:steerable");
    await waitFor(() => t.of("assistant-text").length === 1, "بداية الدور");
    expect(await t.session.steer("غيّر الاتجاه")).toBe("steered");
    await t.idleAfterTurn();
    expect(t.requests("turn/start")).toHaveLength(1);
    expect(t.requests("turn/steer")).toHaveLength(1);
    expect(t.requests("turn/steer")[0].params).toMatchObject({ expectedTurnId: "turn-1", input: [expect.objectContaining({ text: "غيّر الاتجاه" })] });
    expect(t.of("turn-done")).toHaveLength(1);
    expect(t.of("assistant-text").at(-1)!.text).toContain("غيّر الاتجاه");
    expect(userTexts(t)).toEqual([{ text: "scenario:steerable", steered: false }, { text: "غيّر الاتجاه", steered: true }]);
    // مكانها في السجل: بعد أول رد (وقت ما وصلت للمحرّك) وقبل الرد عليها
    const order = t.events.filter((e) => e.type === "user-text" || e.type === "assistant-text").map((e) => e.type);
    expect(order).toEqual(["user-text", "assistant-text", "user-text", "assistant-text"]);
    expect(t.session.info().queue).toBeUndefined();
  });

  it("فشل التوجيه: الرسالة ترجع لقائمة الانتظار بمرفقاتها وتنرسل بعد الدور مرة وحدة", async () => {
    const t = setup({ flags: ["--reject-steer"] });
    await t.session.send("scenario:steerable");
    await waitFor(() => t.of("assistant-text").length === 1, "بداية الدور");
    const file = { name: "note.txt", mime: "text/plain", dataBase64: Buffer.from("hi").toString("base64") };
    expect(await t.session.steer("بعدين", [file])).toBe("queued");
    const queued = t.session.info().queue!;
    expect(queued.map((q) => [q.text, q.files?.map((f) => f.name)])).toEqual([["بعدين", ["note.txt"]]]);
    expect(t.session.info().queuePaused).toBeUndefined();
    expect(userTexts(t)).toEqual([{ text: "scenario:steerable", steered: false }]);
    // الدور ما يخلص بدون توجيه: نوقفه، والقائمة توقف، ونكمّلها
    await t.session.interrupt();
    await t.idleAfterTurn();
    expect(t.session.info().queuePaused).toBe(true);
    t.session.queueResume();
    await t.idleAfterTurn(2);
    expect(t.requests("turn/start")).toHaveLength(2);
    expect(JSON.stringify(t.requests("turn/start")[1].params.input)).toContain("بعدين");
    expect(t.of("user-text").at(-1)).toMatchObject({ text: "بعدين", files: [expect.objectContaining({ name: "note.txt" })] });
    expect(t.of("user-text").at(-1)!.steered).toBeUndefined();
    expect(t.session.info().queue).toBeUndefined();
  });

  it("الإيقاف وسط التوجيه: الرسالة ترجع للانتظار الموقوف، بدون ضياع ولا تكرار", async () => {
    const t = setup({ flags: ["--slow-steer"] });
    await t.session.send("scenario:steerable");
    await waitFor(() => t.of("assistant-text").length === 1, "بداية الدور");
    const steering = t.session.steer("في الطريق");
    await waitFor(() => t.requests("turn/steer").length === 1, "طلب التوجيه وصل");
    await t.session.interrupt();
    expect(await steering).toBe("queued");
    await t.idleAfterTurn();
    expect(t.session.info().queue!.map((q) => q.text)).toEqual(["في الطريق"]);
    expect(t.session.info().queuePaused).toBe(true);
    expect(userTexts(t).filter((u) => u.text === "في الطريق")).toEqual([]);
    t.session.queueResume();
    await t.idleAfterTurn(2);
    expect(userTexts(t).filter((u) => u.text === "في الطريق")).toEqual([{ text: "في الطريق", steered: false }]);
    expect(t.requests("turn/start").filter((r) => JSON.stringify(r.params.input).includes("في الطريق"))).toHaveLength(1);
    expect(t.session.info().queue).toBeUndefined();
  });

  it("وضع التخطيط: التوجيه مسموح", async () => {
    const t = setup();
    await t.session.setPlanMode(true);
    await t.session.send("scenario:steerable");
    await waitFor(() => t.of("assistant-text").length === 1, "بداية الدور");
    expect(await t.session.steer("ركّز على الملف الأول")).toBe("steered");
    await t.idleAfterTurn();
    expect(t.requests("turn/start")).toHaveLength(1);
  });
});
