import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyUsage, type ServerEvent } from "@kecode/shared";
import { AcpAdapter } from "../src/engines/acp.js";
import { acpAgent } from "../src/engines/acp-agents.js";
import { CodexAdapter } from "../src/engines/codex.js";
import { Logger, setLogger } from "../src/log.js";
import { setReapOnExit } from "../src/procs.js";
import { Session, type SessionOptions } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { FakeAdapter } from "./fake-adapter.js";

// نقل سياق المحادثة عند تبديل المحرّك: Claude وهمي (FakeAdapter) ← Codex وهمي (fake-codex) ووكيل ACP وهمي (fake-acp)
const here = path.dirname(fileURLToPath(import.meta.url));
const FAKE_CODEX = path.join(here, "fake-codex", "fake-codex.mjs");
const FAKE_ACP = path.join(here, "fake-acp", "fake-acp.mjs");

let project: string;
let tmp: string;
let logDir: string;
const sessions: Session[] = [];
const pidFiles: string[] = [];

beforeEach(() => {
  project = mkdtempSync(path.join(os.tmpdir(), "kecode-handoff-proj-"));
  tmp = mkdtempSync(path.join(os.tmpdir(), "kecode-handoff-tmp-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "kecode-handoff-log-"));
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
  // المحرّكات هنا سكربتات node وهمية بدون أبناء: منظّف اليتامى بعد خروجها يشغّل PowerShell (Get-CimInstance) لكل عملية،
  // ~1 ثانية لحاله وأضعافها والاختبارات متوازية، وSession.close ينتظره. هذا كان سبب وصول الملف للمهلة؛ المنظّف نفسه مختبر في procs.test
  setReapOnExit(false);
});
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  setReapOnExit(true);
  setLogger(null);
  for (const d of [project, tmp, logDir]) {
    for (let i = 0; i < 30; i++) {
      try {
        rmSync(d, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }
  pidFiles.length = 0;
});

async function waitFor(cond: () => boolean, what = "الشرط") {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

const lines = (file: string): any[] => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

function codexAdapter() {
  const log = path.join(tmp, `codex-${randomUUID()}.jsonl`);
  pidFiles.push(log);
  const adapter = new CodexAdapter({ launchSpec: () => ({ file: process.execPath, args: [FAKE_CODEX, log] }) });
  const turnStarts = () => lines(log).flatMap((l) => (l.in?.method === "turn/start" ? [l.in.params] : []));
  return { adapter, turnStarts, log };
}

function acpAdapter() {
  const log = path.join(tmp, `acp-${randomUUID()}.jsonl`);
  const adapter = new AcpAdapter(acpAgent("cursor")!, { launchSpec: () => ({ file: process.execPath, args: [FAKE_ACP, log] }) });
  const prompts = () => lines(log).flatMap((l) => (l.req === "session/prompt" ? [l.params] : []));
  return { adapter, prompts };
}

function setup(opts: { restore?: SessionOptions["restore"] } = {}) {
  const store = new SessionStore(path.join(tmp, "sessions"));
  const events: ServerEvent[] = [];
  const claude = new FakeAdapter();
  const session = new Session(project, (e) => events.push(e), "claude-code", claude, { store, restore: opts.restore });
  sessions.push(session);
  const of = <T extends ServerEvent["type"]>(t: T) => events.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  /** دور كامل على Claude الوهمي */
  const claudeTurn = async (a: FakeAdapter, text: string, reply: string) => {
    await session.send(text);
    a.host.onText(reply);
    a.host.onTurnDone({ isError: false });
  };
  const idleAfter = (n: number) => waitFor(() => of("turn-done").length >= n && session.info().status === "idle", `انتهاء الدور ${n}`);
  return { store, events, of, claude, session, claudeTurn, idleAfter };
}

describe("نقل السياق عند تبديل المحرّك", () => {
  it("Claude ← Codex: السياق يوصل في أول رسالة لـ Codex مرة وحدة بس، وسطر النقل فيه النص نفسه", async () => {
    const t = setup();
    t.claude.host.onEngineSessionId("claude-sess-1");
    await t.claudeTurn(t.claude, "ابنِ صفحة الدخول", "بنيت الصفحة في login.ts");
    const codex = codexAdapter();
    await t.session.switchEngine("codex", codex.adapter, undefined, {});
    await t.session.send("كمّل وأضف الاختبارات");
    await t.idleAfter(2);
    await t.session.send("وبعدها README");
    await t.idleAfter(3);

    const [first, second] = codex.turnStarts();
    const handoff = first.input[0].text as string;
    expect(handoff.startsWith('<kecode_handoff from="claude-code" to="codex">')).toBe(true);
    expect(handoff).toContain("ابنِ صفحة الدخول");
    expect(handoff).toContain("بنيت الصفحة في login.ts");
    expect(handoff).toContain("Do not re-run the commands");
    expect(first.input[1].text).toBe("كمّل وأضف الاختبارات");
    expect(JSON.stringify(second.input)).not.toContain("kecode_handoff");
    const lines = t.of("handoff");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ from: "claude-code", to: "codex", text: handoff, messages: 2, chars: Array.from(handoff).length });
    expect(lines[0].since).toBeUndefined();
  });

  it("الرجوع للمحرّك القديم وجلسته تُستأنف: ينتقل له اللي صار بعده بس", async () => {
    const t = setup();
    t.claude.host.onEngineSessionId("claude-sess-1");
    await t.claudeTurn(t.claude, "المهمة الأصلية", "رد Claude الأول");
    const codex = codexAdapter();
    await t.session.switchEngine("codex", codex.adapter, undefined, {});
    await t.session.send("رسالة لـ Codex");
    await t.idleAfter(2);

    const back = new FakeAdapter();
    await t.session.switchEngine("claude-code", back, undefined, {});
    expect(back.options.resumeId).toBe("claude-sess-1");
    await t.session.send("رجعنا لك");
    const prompt = back.prompts[0]!;
    expect(prompt).toContain('<kecode_handoff from="codex" to="claude-code">');
    expect(prompt).toContain("since you last worked on it");
    expect(prompt).toContain("رسالة لـ Codex");
    expect(prompt).not.toContain("المهمة الأصلية");
    expect(prompt).not.toContain("رد Claude الأول");
    expect(prompt.endsWith("رجعنا لك")).toBe(true);
    expect(t.of("handoff").at(-1)).toMatchObject({ from: "codex", to: "claude-code", since: true });
  });

  it("الرجوع وفشل الاستئناف: ينتقل السياق كامل", async () => {
    // Codex كان في المحادثة بجلسة ما عادت موجودة (fake-codex يرفض استئناف أي معرّف فيه missing)
    const id = randomUUID();
    const restore = { v: 1, id, engine: "claude-code" as const, cwd: project, createdAt: 1, lastActivity: 1, usage: emptyUsage(), status: "idle" as const,
      otherEngines: { codex: { engineSessionId: "thread-missing-1", leftAt: 0 } } };
    const t = setup({ restore });
    await t.claudeTurn(t.claude, "المهمة من البداية", "رد Claude");
    const codex = codexAdapter();
    await t.session.switchEngine("codex", codex.adapter, undefined, {});
    await t.session.send("كمّل");
    await t.idleAfter(2);
    const handoff = codex.turnStarts()[0].input[0].text as string;
    expect(handoff).toContain("## Original task");
    expect(handoff).toContain("المهمة من البداية");
    expect(handoff).not.toContain("since you last worked on it");
    expect(t.of("handoff")).toHaveLength(1);
    expect(t.of("handoff")[0].since).toBeUndefined();
  });

  it("فشل الاستئناف بعد إرسال سطر الفرق: النقل الكامل يعلّم إنه حلّ محله (سطر واحد بس وصل)", async () => {
    const t = setup();
    t.claude.host.onEngineSessionId("claude-sess-1");
    await t.claudeTurn(t.claude, "المهمة الأصلية", "رد Claude الأول");
    await t.session.switchEngine("codex", codexAdapter().adapter, undefined, {});
    await t.session.send("رسالة لـ Codex");
    await t.idleAfter(2);

    const back = new FakeAdapter();
    await t.session.switchEngine("claude-code", back, undefined, {});
    await t.session.send("رجعنا لك");
    expect(back.prompts[0]).toContain("since you last worked on it");
    expect(t.of("handoff").map((h) => h.since)).toEqual([undefined, true]);
    expect(t.of("handoff")[1].replaces).toBeUndefined();

    // الاستئناف فشل بعد ما انرسل الفرق: المحوّل يعيد إرسال الرسالة، والنقل الكامل يوصل بدلاً منه
    back.host.onResumeFailed("no conversation found");
    await t.session.send("رجعنا لك مرة ثانية");
    expect(back.prompts[1]).toContain("## Original task");
    expect(back.prompts[1]).not.toContain("since you last worked on it");
    const lines = t.of("handoff");
    expect(lines).toHaveLength(3);
    expect(lines[2].since).toBeUndefined();
    expect(lines[2].replaces).toBe(true);
    // مرة وحدة بس: النقل بعده عادي
    back.host.onTurnDone({ isError: false });
    await t.session.send("وبعدين");
    expect(t.of("handoff")).toHaveLength(3);
  });

  it("وكيل ACP الوهمي يستلم السياق في أول session/prompt", async () => {
    const t = setup();
    await t.claudeTurn(t.claude, "رتّب ملف الإعدادات", "رتّبته");
    const acp = acpAdapter();
    await t.session.switchEngine("cursor", acp.adapter, undefined, {});
    await t.session.send("hello");
    await t.idleAfter(2);
    const text = JSON.stringify(acp.prompts()[0].prompt);
    expect(text).toContain("kecode_handoff from=\\\"claude-code\\\" to=\\\"cursor\\\"");
    expect(text).toContain("رتّب ملف الإعدادات");
    expect(t.of("handoff")).toHaveLength(1);
  });

  it("وضع التخطيط ينتقل للمحرّك الجديد، والإعداد العام يوقف النقل", async () => {
    const t = setup();
    await t.session.setPlanMode(true);
    await t.claudeTurn(t.claude, "خطط لصفحة الدخول", "<proposed_plan>1. login</proposed_plan>");
    const codex = codexAdapter();
    const off = new Session(project, () => {}, "claude-code", new FakeAdapter(), { handoffEnabled: () => false });
    sessions.push(off);
    await t.session.switchEngine("codex", codex.adapter, undefined, {});
    expect(t.session.info().planMode).toBe(true);

    const offClaude = (off as unknown as { adapter: FakeAdapter }).adapter;
    await off.send("مهمة");
    offClaude.host.onText("رد");
    offClaude.host.onTurnDone({ isError: false });
    const second = new FakeAdapter();
    await off.switchEngine("opencode", second, undefined, {});
    await off.send("كمّل");
    expect(second.prompts).toEqual(["كمّل"]);
  });

  it("حفظ المحادثة وإعادة تحميلها: سطر النقل باقٍ بنصه، والنقل المعلّق قبل أول رسالة ينحفظ", async () => {
    const t = setup();
    await t.claudeTurn(t.claude, "المهمة", "الرد");
    const next = new FakeAdapter();
    await t.session.switchEngine("opencode", next, undefined, {});
    // الخادم «يعيد التشغيل» قبل أول رسالة للمحرّك الجديد
    const meta = t.store.listMeta().find((m) => m.id === t.session.id)!;
    expect(meta.handoffPending).toMatchObject({ from: "claude-code", to: "opencode" });
    await t.session.close();
    const again = new FakeAdapter();
    const restored = new Session(project, () => {}, "opencode", again, { store: t.store, restore: meta });
    sessions.push(restored);
    await restored.send("كمّل");
    expect(again.prompts[0]).toContain('<kecode_handoff from="claude-code" to="opencode">');
    const history = new Session(project, () => {}, "opencode", new FakeAdapter(), { store: t.store, restore: t.store.listMeta().find((m) => m.id === t.session.id)! });
    sessions.push(history);
    const saved = history.history().filter((e) => e.type === "handoff");
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ from: "claude-code", to: "opencode", text: again.prompts[0]!.slice(0, again.prompts[0]!.lastIndexOf("\n\nكمّل")) });
  });

  it("حالة خروج الأمر وسبب الرفض ينحفظون في السجل للنقل", async () => {
    const t = setup();
    await t.session.send("شغّل الاختبارات");
    const run = t.claude.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "npm test" }, callId: "call-1", signal: new AbortController().signal } as never);
    await waitFor(() => t.of("tool-request").length === 1, "طلب الأمر");
    await t.session.approve(t.of("tool-request")[0].request.id);
    await run;
    t.claude.host.onToolDone("call-1", { exitCode: 2 });
    const rejectRun = t.claude.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "rm -rf /" }, callId: "call-2", signal: new AbortController().signal } as never);
    await waitFor(() => t.of("tool-request").length === 2, "الطلب الثاني");
    t.session.reject(t.of("tool-request")[1].request.id, "خطير");
    await rejectRun;
    t.claude.host.onTurnDone({ isError: false });
    expect(t.of("command-exit")).toEqual([expect.objectContaining({ id: t.of("tool-request")[0].request.id, exitCode: 2 })]);
    expect(t.of("approval-resolved").at(-1)).toMatchObject({ approved: false, reason: "خطير" });
    const next = new FakeAdapter();
    await t.session.switchEngine("opencode", next, undefined, {});
    await t.session.send("كمّل");
    expect(next.prompts[0]).toContain("- `npm test`: exit 2");
    expect(next.prompts[0]).toContain("- `rm -rf /`: rejected — reason: خطير");
  });
});
