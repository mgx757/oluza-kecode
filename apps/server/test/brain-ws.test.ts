import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type BrainDoc, type ClientCommand, type ServerEvent } from "@kecode/shared";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let repo: string;
const servers: ServerHandle[] = [];

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const doc = (title: string, content: string): BrainDoc => ({ id: title, title, content, updatedAt: 0 });

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-brainws-data-"));
  process.env.KECODE_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "kecode-brainws-repo-"));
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

describe("brain عبر WebSocket", () => {
  it("حفظ وقراءة العامة والمشروع، والمعاينة بالترتيب مع المصدر", async () => {
    const c = await boot();
    await c.ask({ type: "brain-save", scope: "global", docs: [doc("G", "g")] }, "brain");
    const r = await c.ask({ type: "brain-save", scope: "project", path: repo, docs: [doc("P", "p")] }, "brain");
    expect(r.error).toBeUndefined();
    expect(r.applied.map((a) => `${a.source}:${a.title}`)).toEqual(["global:G", "project:P"]);
    const g = await c.ask({ type: "brain-get" }, "brain");
    expect(g.global.map((d) => d.title)).toEqual(["G"]);
    expect(g.applied).toEqual([]);
  });

  it("تجاوز الحد يرجع error والمحفوظ ما يتغير؛ والمشروع بدون path مرفوض", async () => {
    const c = await boot();
    await c.ask({ type: "brain-save", scope: "global", docs: [doc("keep", "k")] }, "brain");
    const big = await c.ask({ type: "brain-save", scope: "global", docs: [doc("big", "a".repeat(101 * 1024))] }, "brain");
    expect(big.error).toMatch(/كيلوبايت/);
    expect(big.global.map((d) => d.title)).toEqual(["keep"]);
    const noPath = await c.ask({ type: "brain-save", scope: "project", docs: [] }, "brain");
    expect(noPath.error).toBeTruthy();
  });

  it("جلسة نسخة مستقلة تأخذ عقل المجلد الأصلي للمشروع", async () => {
    const c = await boot();
    await c.ask({ type: "brain-save", scope: "global", docs: [doc("G", "global text")] }, "brain");
    await c.ask({ type: "brain-save", scope: "project", path: repo, docs: [doc("P", "project text")] }, "brain");
    c.send({ type: "start-session", cwd: repo, isolation: "worktree" });
    await waitFor(() => c.adapters.length > 0 && !!c.adapters[0].options, "بدء الجلسة");
    const brain = c.adapters[0].options.brain!;
    expect(c.adapters[0].options.cwd).not.toBe(repo);
    expect(brain.indexOf("[Global rule] G")).toBeLessThan(brain.indexOf("[Project doc] P"));
  });
});
