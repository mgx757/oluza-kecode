import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@kecode/shared";
import { readActivity } from "../src/activity.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let repo: string;
const servers: ServerHandle[] = [];
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-ghws-data-"));
  process.env.KECODE_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "kecode-ghws-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "T"], ["user.email", "t@kecode.local"], ["commit.gpgsign", "false"]]) sh(repo, "config", k, v);
  writeFileSync(path.join(repo, "a.txt"), "hi\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  for (const d of [dataDir, repo]) {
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

import { mkdirSync } from "node:fs";
import { setGhSpawnForTests, type GhResult } from "../src/github.js";

afterEach(() => setGhSpawnForTests());
const ok = (stdout = ""): GhResult => ({ code: 0, stdout, stderr: "" });

describe("الاستيراد من GitHub عبر WebSocket", () => {
  it("حالة gh: غير مثبّت", async () => {
    setGhSpawnForTests(() => ({ done: Promise.resolve({ code: -1, stdout: "", stderr: "", missing: true }), kill() {} }));
    const c = await boot();
    expect(await c.ask({ type: "github-status-get" }, "github-status")).toMatchObject({ state: "missing" });
  });

  it("القائمة تعلّم المستودع الموجود محلياً، والنسخ يسجّل مشروعاً جديداً ويبث التقدّم", async () => {
    sh(repo, "remote", "add", "origin", "https://github.com/me/here.git");
    const parent = mkdtempSync(path.join(os.tmpdir(), "kecode-ghws-parent-"));
    const clonedArgs: string[][] = [];
    setGhSpawnForTests((args, opts) => {
      if (args[0] === "repo" && args[1] === "list") {
        const j = JSON.stringify([
          { nameWithOwner: "me/here", isPrivate: false, updatedAt: "2026-01-01T00:00:00Z" },
          { nameWithOwner: "me/new", isPrivate: true, defaultBranchRef: { name: "main" }, updatedAt: "2026-01-01T00:00:00Z" },
        ]);
        return { done: Promise.resolve(ok(j)), kill() {} };
      }
      if (args[0] === "repo" && args[1] === "clone") {
        clonedArgs.push(args);
        return {
          done: new Promise<GhResult>((res) =>
            setTimeout(() => {
              opts.onStderr?.("Receiving objects:  50% (1/2)");
              mkdirSync(args[3], { recursive: true });
              res(ok());
            }, 30),
          ),
          kill() {},
        };
      }
      return { done: Promise.resolve(ok()), kill() {} };
    });
    const c = await boot();
    c.send({ type: "project-add", path: repo });
    await waitFor(() => (c.of("projects").at(-1)?.projects ?? []).some((p) => p.dir.toLowerCase() === repo.toLowerCase()), "تسجيل المحلي");
    const repos = await c.ask({ type: "github-repos-get" }, "github-repos");
    expect(repos.repos.find((r) => r.nameWithOwner === "me/here")?.localDir?.toLowerCase()).toBe(repo.toLowerCase());
    expect(repos.repos.find((r) => r.nameWithOwner === "me/new")?.localDir).toBeUndefined();

    c.send({ type: "github-clone", repo: "me/new", parent });
    await waitFor(() => c.of("github-clone").some((e) => e.state === "done"), "نسخ");
    expect(clonedArgs[0].slice(0, 3)).toEqual(["repo", "clone", "me/new"]);
    expect(c.of("github-clone").some((e) => e.percent === 50)).toBe(true);
    const target = path.join(parent, "new");
    await waitFor(() => (c.of("projects").at(-1)?.projects ?? []).some((p) => p.dir === target), "تسجيل المشروع");
    try {
      rmSync(parent, { recursive: true, force: true });
    } catch {
      /* ويندوز: git يمسك المجلد لحظات */
    }
  });

  it("رفض التحقق: اسم مشبوه ومجلد فيه ملفات، بدون تشغيل gh", async () => {
    let spawned = 0;
    setGhSpawnForTests(() => (spawned++, { done: Promise.resolve(ok()), kill() {} }));
    const c = await boot();
    const bad = await c.ask({ type: "github-clone", repo: "--x/y", parent: repo }, "github-clone");
    expect(bad).toMatchObject({ state: "failed" });
    mkdirSync(path.join(repo, "full"));
    writeFileSync(path.join(repo, "full", "f"), "1");
    const bad2 = await c.ask({ type: "github-clone", repo: "me/full", parent: repo }, "github-clone");
    expect(bad2.error).toMatch(/فيه ملفات/);
    expect(spawned).toBe(0);
  });
});
