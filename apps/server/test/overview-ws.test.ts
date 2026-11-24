import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@seework/shared";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";
import { removeDirs } from "./tmp-helper.js";

// عدّاد استدعاءات git (كل قراءات المشاريع تمر من هذي الدالة)
const gitCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock("../src/git.js", async (orig) => {
  const mod = await orig<typeof import("../src/git.js")>();
  return {
    ...mod,
    git: (...args: Parameters<typeof mod.git>) => {
      gitCalls.n++;
      return mod.git(...args);
    },
  };
});

let dataDir: string;
let repo: string;
const servers: ServerHandle[] = [];
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 }).trim();

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-ovw-data-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "seework-ovw-repo-"));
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond: () => boolean, what: string, ms = 8000) {
  for (let i = 0; i < ms / 20 && !cond(); i++) await sleep(20);
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

async function boot() {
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
  return { adapters, ask, of, send: (c: ClientCommand) => ws.send(JSON.stringify(c)) };
}

describe("النظرة العامة عبر WebSocket", () => {
  it("بدون مشاريع: رد فاضي مع تهيئة غير مكتملة", async () => {
    const c = await boot();
    const o = (await c.ask({ type: "overview-get" }, "overview")).overview;
    expect(o.projectCount).toBe(0);
    expect(o.onboarding).toEqual({ project: false, brain: false, task: false, reviewed: false });
  });

  it("التحميل ما يستدعي git (يقرأ الحالة المخزّنة فقط)", async () => {
    const c = await boot();
    c.send({ type: "project-add", path: repo });
    await waitFor(() => c.of("projects").some((e) => e.projects.some((p) => p.git !== null)), "حالة git المخزّنة");
    await sleep(300);
    const before = gitCalls.n;
    const o = (await c.ask({ type: "overview-get" }, "overview")).overview;
    await sleep(400);
    expect(gitCalls.n).toBe(before);
    expect(o.projects[0]).toMatchObject({ branch: "main", changed: 0 });
  });

  it("تحديث حي بعد أي تغيّر (مؤجّل)، مع تجميع الأحداث المتتالية", async () => {
    const c = await boot();
    c.send({ type: "project-add", path: repo });
    await c.ask({ type: "overview-get" }, "overview");
    await sleep(500);
    const base = c.of("overview").length;
    const t0 = Date.now();
    c.send({ type: "task-save", path: repo, task: { listId: "default", title: "جديدة", description: "x", engine: "claude-code", approvalMode: "manual" } });
    await waitFor(() => c.of("overview").some((e, i) => i >= base && e.overview.openTasks === 1), "تحديث حي بالمهمة");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);

    // موافقة معلّقة: تظهر في «تنتظرك» وفي «يحتاج انتباهك»
    const t = c.of("tasks").at(-1)!.tasks[0];
    c.send({ type: "task-run", path: repo, taskId: t.id });
    await waitFor(() => c.adapters.length === 1 && c.adapters[0].sent.length > 0, "الجلسة");
    void c.adapters[0].host.requestApproval({ kind: "tool", tool: "Bash", callId: "c1", input: { command: "npm i x" }, signal: new AbortController().signal });
    await waitFor(() => c.of("overview").at(-1)!.overview.pending.approvals === 1, "موافقة معلّقة");
    const o = c.of("overview").at(-1)!.overview;
    expect(o.attention.map((x) => x.kind)).toContain("approval");
    expect(o.agents).toHaveLength(1);
  });

  it("اتصال ما اشترك ما يستلم البث", async () => {
    const c = await boot();
    c.send({ type: "project-add", path: repo });
    await sleep(700);
    expect(c.of("overview")).toHaveLength(0);
  });
});
