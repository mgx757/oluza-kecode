import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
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
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-projws-data-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "seework-projws-repo-"));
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

const last = (c: Awaited<ReturnType<typeof boot>>) => c.of("projects").at(-1)!.projects;

describe("سجل المشاريع عبر WebSocket", () => {
  it("مجلد الجلسة يتسجّل تلقائياً، وحالة git تنقرأ، وعدّاد المهام المفتوحة يتحدّث حياً", async () => {
    const c = await boot();
    c.send({ type: "start-session", cwd: repo });
    await waitFor(() => last(c)?.some((p) => p.dir.toLowerCase() === repo.toLowerCase() && p.git?.isRepo === true), "تسجيل ومعلومات git");
    const p = last(c).find((x) => x.dir.toLowerCase() === repo.toLowerCase())!;
    expect(p).toMatchObject({ source: "local", openTasks: 0, exists: true, git: { branch: "main", changed: 0 } });
    expect(p.remoteUrl).toBeUndefined();

    await c.ask({ type: "task-save", path: repo, task: { listId: "default", title: "T1", description: "d", engine: "claude-code", approvalMode: "protected" } }, "tasks");
    await waitFor(() => last(c).find((x) => x.key === p.key)?.openTasks === 1, "عدّاد المهام");
  });

  it("المصدر من origin، والرابط بدون بيانات دخول وما يتسرّب الخام", async () => {
    sh(repo, "remote", "add", "origin", "https://user:secret@github.com/o/r.git");
    const c = await boot();
    // ننتظر الشرط نفسه بدل «أول بث بعد الأمر»: بث المشاريع يجي أيضاً من تحديثات git الخلفية
    c.send({ type: "project-add", path: repo });
    await waitFor(() => !!last(c)?.some((p) => p.dir.toLowerCase() === repo.toLowerCase()), "إضافة");
    c.send({ type: "projects-refresh" });
    await waitFor(() => last(c).some((p) => p.source === "github"), "github");
    const p = last(c).find((x) => x.source === "github")!;
    expect(p.remoteUrl).toBe("https://github.com/o/r");
    expect(JSON.stringify(c.of("projects"))).not.toContain("secret");
  });

  it("الإزالة من القائمة ما تمسح الملفات، والمجلد غير الموجود يُرفض", async () => {
    const c = await boot();
    c.send({ type: "project-add", path: repo });
    await waitFor(() => last(c)?.some((p) => p.dir.toLowerCase() === repo.toLowerCase()), "إضافة");
    c.send({ type: "project-remove", path: repo });
    await waitFor(() => !last(c).some((p) => p.dir.toLowerCase() === repo.toLowerCase()), "إزالة");
    expect(existsSync(path.join(repo, "a.txt"))).toBe(true);
    // الرفض يرجع في حدث projects فيه error؛ ممكن يسبقه بث خلفي بدون خطأ، فننتظر الحدث اللي فيه الخطأ
    const n = c.of("projects").length;
    c.send({ type: "project-add", path: path.join(repo, "nope") });
    await waitFor(() => c.of("projects").slice(n).some((e) => e.error), "رفض المجلد غير الموجود");
    expect(c.of("projects").slice(n).find((e) => e.error)!.error).toMatch(/غير موجود/);
  });
});
