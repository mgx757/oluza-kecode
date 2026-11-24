import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@seework/shared";
import { readActivity } from "../src/activity.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";
import { removeDirs } from "./tmp-helper.js";

let dataDir: string;
let repo: string;
const servers: ServerHandle[] = [];
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 }).trim();

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-schedws-data-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "seework-schedws-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "T"], ["user.email", "t@seework.local"], ["commit.gpgsign", "false"]]) sh(repo, "config", k, v);
  writeFileSync(path.join(repo, "a.txt"), "hi\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  await removeDirs([dataDir, repo]);
});

async function waitFor(cond: () => boolean, what: string, ms = 8000) {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

// 09:00 بالرياض = 06:00 UTC
const SLOT = Date.parse("2026-11-19T06:00:00Z");

async function boot() {
  const adapters: FakeAdapter[] = [];
  let now = Date.parse("2026-11-19T00:00:00Z");
  const h = await startServer({
    port: 0,
    host: "127.0.0.1",
    checkEngines: async () => [],
    createAdapter: () => {
      const a = new FakeAdapter();
      adapters.push(a);
      return a;
    },
    schedule: { now: () => now, tickMs: 20 },
  });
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
  return { adapters, ask, of, send: (c: ClientCommand) => ws.send(JSON.stringify(c)), setNow: (t: number) => void (now = t) };
}

const bash = () => ({ kind: "tool" as const, tool: "Bash", callId: "c1", input: { command: "npm install left-pad" }, signal: new AbortController().signal });

describe("الجدولة عبر WebSocket", () => {
  it("حفظ الجدول وقراءته مع الموعد الجاي، والرفض يرجع للطالب بسببه", async () => {
    const c = await boot();
    expect((await c.ask({ type: "schedule-get", path: repo }, "schedule")).schedule).toBeNull();
    const r = await c.ask({ type: "schedule-save", path: repo, schedule: { listId: "default", time: "09:00", enabled: true } }, "schedule");
    expect(r.error).toBeUndefined();
    expect(r.schedule).toMatchObject({ listId: "default", time: "09:00", timeZone: "Asia/Riyadh", enabled: true, nextRun: SLOT });
    const bad = await c.ask({ type: "schedule-save", path: repo, schedule: { listId: "default", time: "9am", enabled: true } }, "schedule");
    expect(bad.error).toMatch(/HH:MM/);
    expect(bad.schedule?.time).toBe("09:00");
  });

  it("وقت الموعد يشغّل المهام الجديدة الحين، وإذا وقفت على موافقة يوصل إشعار (task-attention)، وغير المجدولة لا", async () => {
    const c = await boot();
    const t1 = (await c.ask({ type: "task-save", path: repo, task: { listId: "default", title: "مجدولة", description: "x", engine: "claude-code", approvalMode: "manual" } }, "tasks")).tasks[0];
    await c.ask({ type: "schedule-save", path: repo, schedule: { listId: "default", time: "09:00", enabled: true } }, "schedule");
    // مهمة انضافت بعد الإعداد، وقبل الموعد: تدخل التشغيل لأنها «جديدة» وقت الموعد
    const t2 = (await c.ask({ type: "task-save", path: repo, task: { listId: "default", title: "بعد الإعداد", description: "y", engine: "claude-code", approvalMode: "manual" } }, "tasks")).tasks.find((t) => t.title === "بعد الإعداد")!;
    c.setNow(SLOT + 100);
    await waitFor(() => c.of("schedule").some((e) => e.schedule?.lastRun?.result === "started"), "تشغيل مجدول");
    expect(c.of("schedule").at(-1)!.schedule!.lastRun).toMatchObject({ at: SLOT, result: "started", tasks: 2 });
    await waitFor(() => c.adapters.length === 2 && c.adapters.every((a) => a.sent.length > 0), "جلستين");
    expect(readActivity().filter((e) => e.type === "schedule-run")).toMatchObject([{ result: "started", slot: SLOT, tasks: 2 }]);

    const a = c.adapters.find((x) => x.sent[0].includes("# Task: مجدولة"))!;
    void a.host.requestApproval(bash());
    await waitFor(() => c.of("task-attention").length === 1, "إشعار");
    expect(c.of("task-attention")[0]).toMatchObject({ path: repo, taskId: t1.id, title: "مجدولة", reason: "approval" });
    expect(c.of("task-attention")[0].sessionId).toBe(c.of("session").find((e) => e.session.task?.id === t1.id)!.session.id);
    expect(t2.id).not.toBe(t1.id);
  });

  it("مهمة تشتغل يدوياً (مو من جدول) وتوقف على موافقة: بدون إشعار الجدولة", async () => {
    const c = await boot();
    const t = (await c.ask({ type: "task-save", path: repo, task: { listId: "default", title: "يدوية", description: "x", engine: "claude-code", approvalMode: "manual" } }, "tasks")).tasks[0];
    c.send({ type: "task-run", path: repo, taskId: t.id });
    await waitFor(() => c.adapters.length === 1 && c.adapters[0].sent.length > 0, "الجلسة");
    void c.adapters[0].host.requestApproval(bash());
    await waitFor(() => c.of("session").some((e) => e.session.status === "awaiting-approval"), "انتظار موافقة");
    await new Promise((r) => setTimeout(r, 100));
    expect(c.of("task-attention")).toHaveLength(0);
  });

  it("موعد فات والخادم مطفي: ينعلّم «فات» عند التشغيل التالي ولا يشغّل المهام", async () => {
    const c1 = await boot();
    await c1.ask({ type: "task-save", path: repo, task: { listId: "default", title: "T", description: "x", engine: "claude-code", approvalMode: "manual" } }, "tasks");
    await c1.ask({ type: "schedule-save", path: repo, schedule: { listId: "default", time: "09:00", enabled: true } }, "schedule");
    await servers.pop()!.stop();
    // الخادم الجديد يشتغل بعد الموعد
    const adapters: FakeAdapter[] = [];
    const h = await startServer({
      port: 0,
      host: "127.0.0.1",
      checkEngines: async () => [],
      createAdapter: () => {
        const a = new FakeAdapter();
        adapters.push(a);
        return a;
      },
      schedule: { now: () => SLOT + 3_600_000 },
    });
    servers.push(h);
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    const got: ServerEvent[] = [];
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
    await waitFor(() => got.some((e) => e.type === "sync"), "sync");
    ws.send(JSON.stringify({ type: "schedule-get", path: repo }));
    await waitFor(() => got.some((e) => e.type === "schedule"), "schedule");
    const ev = got.find((e): e is Extract<ServerEvent, { type: "schedule" }> => e.type === "schedule")!;
    expect(ev.schedule!.lastRun).toMatchObject({ at: SLOT, result: "missed" });
    await new Promise((r) => setTimeout(r, 100));
    expect(adapters).toHaveLength(0);
    ws.close();
  });
});
