import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, toEnglish, type ClientCommand, type ServerEvent } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

// نقل محادثة لمشروع ثاني: مستودعات git ومجلد بيانات مؤقتة، ومحرّك وهمي
let dataDir: string;
let logDir: string;
let store: string;
let docs: string;
const servers: ServerHandle[] = [];

function sh(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function makeRepo(name: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), `seework-move-${name}-`));
  sh(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "SeeWork Test"], ["user.email", "test@seework.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh(dir, "config", k!, v!);
  writeFileSync(path.join(dir, `${name}.txt`), `${name}\n`);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "init");
  return dir;
}

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-move-data-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "seework-move-log-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
  store = makeRepo("store");
  docs = makeRepo("docs");
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  setLogger(null);
  for (const d of [dataDir, logDir, store, docs]) {
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(d, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }
});

async function waitFor(cond: () => boolean, what: string) {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

async function boot(make: (n: number) => FakeAdapter = () => new FakeAdapter()) {
  const adapters: FakeAdapter[] = [];
  const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], createAdapter: () => {
    const a = make(adapters.length);
    adapters.push(a);
    return a;
  } });
  servers.push(h);
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "sync"), "sync");
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  const ask = async <T extends ServerEvent["type"]>(cmd: ClientCommand, t: T) => {
    const n = of(t).length;
    ws.send(JSON.stringify(cmd));
    await waitFor(() => of(t).length > n, t);
    return of(t).at(-1)!;
  };
  const info = (id: string) => of("session").filter((e) => e.session.id === id).at(-1)!.session;
  const open = async (cmd: Partial<Extract<ClientCommand, { type: "start-session" }>>) => {
    const ids = new Set(of("session").map((e) => e.session.id));
    ws.send(JSON.stringify({ type: "start-session", cwd: "", ...cmd }));
    const fresh = () => of("session").find((e) => !ids.has(e.session.id));
    await waitFor(() => !!fresh() || of("error").length > 0, "بدء الجلسة");
    if (!fresh()) throw new Error(of("error").at(-1)!.message);
    return fresh()!.session.id;
  };
  /** دور كامل: رسالة ورد */
  const turn = async (id: string, a: FakeAdapter, text: string, reply: string) => {
    ws.send(JSON.stringify({ type: "prompt", sessionId: id, text }));
    await waitFor(() => a.sent.includes(text), "وصول الرسالة");
    a.host!.onText(reply);
    a.host!.onTurnDone({ isError: false });
    await waitFor(() => info(id).status === "idle", "نهاية الدور");
  };
  const move = (id: string, dir: string) => ask({ type: "move-session", sessionId: id, dir }, "move-result");
  const notices = (id: string) => of("notice").filter((e) => e.sessionId === id).map((e) => e.text);
  return { h, ws, got, of, ask, info, open, turn, move, notices, adapters };
}

const branches = (dir: string) => sh(dir, "branch", "--format=%(refname:short)").split(/\r?\n/).filter(Boolean);
const worktrees = () => (existsSync(path.join(dataDir, "worktrees")) ? readdirSync(path.join(dataDir, "worktrees")) : []);

describe("نقل المحادثة لمشروع ثاني", () => {
  it("محادثة سريعة: نفس المعرّف والسجل، ونسخة في المشروع، والسياق مع أول رسالة مرة وحدة", async () => {
    const t = await boot();
    const other = await t.open({ cwd: store });
    const id = await t.open({ scratch: true });
    const folder = t.info(id).cwd;
    await t.turn(id, t.adapters[1]!, "كيف أرتّب المنتجات؟", "رتبها حسب السعر");
    expect(await t.move(id, store)).toMatchObject({ sessionId: id, ok: true });

    const now = t.info(id);
    expect(now.workspace).toMatchObject({ mode: "worktree", originalDir: store, state: "active" });
    expect(now.workspace.scratch).toBeUndefined();
    expect(now.workspaceOp).toBeUndefined();
    expect(now.cwd).toBe(now.workspace.worktreePath);
    expect(existsSync(path.join(now.cwd, "store.txt"))).toBe(true);
    expect(now.workspace.worktreePath).not.toBe(t.info(other).workspace.worktreePath);
    expect(existsSync(folder)).toBe(false);
    expect(t.adapters[1]!.closed).toBe(true);
    expect(t.notices(id).at(-1)).toContain("انتقلت المحادثة إلى مشروع");
    const history = await t.ask({ type: "load-history", sessionId: id }, "history");
    expect(history.events.some((e) => e.type === "user-text" && e.text === "كيف أرتّب المنتجات؟")).toBe(true);

    const a = t.adapters.at(-1)!;
    await t.turn(id, a, "طبّقها", "تم");
    expect(a.options!.cwd).toBe(now.cwd);
    expect(a.options!.resumeId).toBeUndefined();
    expect(a.prompts[0]).toContain("كيف أرتّب المنتجات؟");
    expect(a.prompts[0]).toContain("رتبها حسب السعر");
    expect(a.prompts[0]).toContain("moved this conversation here from another folder");
    expect(a.prompts[0]).not.toContain("another coding agent");
    await t.turn(id, a, "وبعدها؟", "بس");
    expect(a.prompts[1]).toBe("وبعدها؟");
  });

  it("من مشروع لمشروع: النسخة القديمة وفرعها ينحذفون، وتبقى بعد إعادة تشغيل الخادم", async () => {
    const t = await boot();
    await t.open({ cwd: docs });
    const id = await t.open({ cwd: store });
    const old = t.info(id).workspace;
    expect(branches(store)).toHaveLength(2);
    await t.turn(id, t.adapters[1]!, "اهلا", "هلا");
    expect((await t.move(id, docs)).ok).toBe(true);
    expect(existsSync(old.worktreePath!)).toBe(false);
    expect(branches(store)).toEqual(["main"]);
    expect(branches(docs)).toHaveLength(3);
    const cwd = t.info(id).cwd;
    await servers.splice(0)[0]!.stop();

    const again = await boot();
    await waitFor(() => again.of("session").some((e) => e.session.id === id), "رجوع المحادثة");
    const back = again.info(id);
    expect(back.cwd).toBe(cwd);
    expect(back.workspace.originalDir).toBe(docs);
  });

  it("فيها تعديلات ما انضمت: ما تنتقل، وتبقى مكانها بتعديلاتها", async () => {
    const t = await boot();
    await t.open({ cwd: docs });
    const id = await t.open({ cwd: store });
    const { cwd } = t.info(id);
    writeFileSync(path.join(cwd, "new.txt"), "شغل\n");
    const r = await t.move(id, docs);
    expect(r).toMatchObject({ ok: false });
    expect(r.message).toContain("تعديلات لم تُضمّ إلى مشروعها (1)");
    expect(toEnglish(r.message!)).toContain("aren’t in its project yet (1)");
    expect(t.info(id)).toMatchObject({ cwd });
    expect(t.info(id).workspaceOp).toBeUndefined();
    expect(existsSync(path.join(cwd, "new.txt"))).toBe(true);
    expect(branches(docs)).toHaveLength(2);
    await t.turn(id, t.adapters[1]!, "كمّل", "تم");
  });

  it("نسخة تشاركها محادثة ثانية (/clear): تبقى لها بتعديلاتها", async () => {
    const t = await boot();
    await t.open({ cwd: docs });
    const id = await t.open({ cwd: store });
    const { cwd } = t.info(id);
    t.ws.send(JSON.stringify({ type: "clear-session", sessionId: id }));
    await waitFor(() => new Set(t.of("session").map((e) => e.session.id)).size === 3, "جلسة /clear");
    writeFileSync(path.join(cwd, "new.txt"), "شغل\n");
    expect((await t.move(id, docs)).ok).toBe(true);
    expect(existsSync(path.join(cwd, "new.txt"))).toBe(true);
    expect(t.info(id).workspace.originalDir).toBe(docs);
  });

  it("ترفض: مشروع مو معروف، ونفس المشروع، وهي تشتغل", async () => {
    const t = await boot();
    const id = await t.open({ cwd: store });
    expect((await t.move(id, docs)).message).toBe("المشروع لم يعد موجوداً في مشاريعك.");
    expect((await t.move(id, store)).message).toBe("المحادثة في هذا المشروع أصلاً.");
    await t.open({ cwd: docs });
    t.ws.send(JSON.stringify({ type: "prompt", sessionId: id, text: "اشتغل" }));
    await waitFor(() => t.adapters[0]!.sent.length === 1, "الدور");
    expect((await t.move(id, docs)).message).toContain("المحادثة تعمل الآن");
    expect(worktrees()).toHaveLength(2);
  });

  it("محادثة سريعة فيها ملفات: ما تنحذف ملفاتها، والوصول الكامل ما ينتقل", async () => {
    const t = await boot();
    await t.open({ cwd: store });
    const id = await t.open({ scratch: true });
    const folder = t.info(id).cwd;
    writeFileSync(path.join(folder, "فكرة.txt"), "فكرة\n");
    t.ws.send(JSON.stringify({ type: "set-approval-mode", sessionId: id, mode: "full" }));
    await waitFor(() => t.info(id).approvalMode === "full", "الوصول الكامل");
    expect((await t.move(id, store)).ok).toBe(true);
    expect(t.info(id).approvalMode).toBe("partial");
    expect(existsSync(path.join(folder, "فكرة.txt"))).toBe(true);
    const texts = t.notices(id);
    expect(texts.some((x) => x.includes(folder))).toBe(true);
    expect(texts.some((x) => x.includes("«جزئي»"))).toBe(true);
    for (const x of texts.filter((n) => /انتقلت|باقية|رجع وضع/.test(n))) expect(toEnglish(x)).not.toMatch(/انتقلت|باقية|رجع/);
  });

  it("تعثّر النقل بعد إقفال المحادثة: ترجع مكانها وتكمّل، بدون نسخة زايدة", async () => {
    // المحرّك الجديد بدون وضع تخطيط: فتح المحادثة في المشروع الجديد يفشل
    const t = await boot((n) => {
      const a = new FakeAdapter();
      if (n === 2) Object.defineProperty(a, "setPlanMode", { value: undefined });
      return a;
    });
    await t.open({ cwd: docs });
    const id = await t.open({ cwd: store });
    const { cwd } = t.info(id);
    t.ws.send(JSON.stringify({ type: "set-plan-mode", sessionId: id, enabled: true }));
    await waitFor(() => t.info(id).planMode === true, "وضع التخطيط");
    expect((await t.move(id, docs)).ok).toBe(false);
    expect(t.info(id)).toMatchObject({ cwd, planMode: true });
    expect(t.info(id).workspaceOp).toBeUndefined();
    expect(existsSync(cwd)).toBe(true);
    expect(branches(docs)).toHaveLength(2);
    expect(worktrees()).toHaveLength(2);
  });
});
