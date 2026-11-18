import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type FsCommand, type FsEvent, type ServerEvent, type SessionInfo } from "@kecode/shared";
import { readActivity } from "../src/activity.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let repo: string;
const servers: ServerHandle[] = [];
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-fsws-data-"));
  process.env.KECODE_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "kecode-fsws-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "T"], ["user.email", "t@kecode.local"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) sh(repo, "config", k, v);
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

/** أمر ملفات بدون reqId (المساعد يضيفه) */
type FsReq = { [K in FsCommand["type"]]: Omit<Extract<FsCommand, { type: K }>, "reqId"> }[FsCommand["type"]];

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
  let seq = 0;
  /** يرسل أمر ملفات وينتظر رده بنفس reqId */
  const fs = async <T extends FsEvent["type"]>(cmd: FsReq, t: T) => {
    const reqId = `r${++seq}`;
    ws.send(JSON.stringify({ ...cmd, reqId }));
    let hit: Extract<FsEvent, { type: T }> | undefined;
    await waitFor(() => !!(hit = got.find((e): e is Extract<FsEvent, { type: T }> => e.type === t && (e as FsEvent).reqId === reqId)), `${t} ${reqId}`);
    return hit!;
  };
  const sessions = () => got.filter((e): e is Extract<ServerEvent, { type: "session" }> => e.type === "session").map((e) => e.session);
  return { adapters, fs, sessions, send: (c: ClientCommand) => ws.send(JSON.stringify(c)) };
}

const latest = (list: SessionInfo[], id: string) => list.filter((s) => s.id === id).at(-1)!;

describe("ملفات مساحة العمل عبر WebSocket", () => {
  it("نسخة جلسة وكيلها شغّال = للقراءة فقط (الخادم يرفض الحفظ)، وبعد ما يخلص الدور يحفظ ويسجّل النشاط", async () => {
    const c = await boot();
    c.send({ type: "start-session", cwd: repo });
    await waitFor(() => c.sessions().some((s) => s.workspace.mode === "worktree"), "جلسة بنسخة");
    const s = c.sessions().find((x) => x.workspace.mode === "worktree")!;
    const root = { kind: "session" as const, sessionId: s.id };

    const opened = await c.fs({ type: "fs-read", root, file: "a.txt" }, "fs-file");
    expect(opened).toMatchObject({ content: "hi\n", readOnly: false });

    c.send({ type: "prompt", sessionId: s.id, text: "اشتغل" });
    await waitFor(() => latest(c.sessions(), s.id).status === "running", "الوكيل يعمل");
    expect((await c.fs({ type: "fs-status", root }, "fs-status")).readOnly).toBe(true);
    expect((await c.fs({ type: "fs-read", root, file: "a.txt" }, "fs-file")).readOnly).toBe(true);
    const refused = await c.fs({ type: "fs-write", root, file: "a.txt", content: "mine\n", baseHash: opened.hash!, force: true }, "fs-saved");
    expect(refused).toMatchObject({ ok: false, readOnly: true });
    expect(readFileSync(path.join(s.workspace.worktreePath!, "a.txt"), "utf8")).toBe("hi\n");

    c.adapters[0].host.onTurnDone({ usage: {}, isError: false });
    await waitFor(() => latest(c.sessions(), s.id).status === "idle", "انتهى الدور");
    const saved = await c.fs({ type: "fs-write", root, file: "a.txt", content: "mine\n", baseHash: opened.hash! }, "fs-saved");
    expect(saved).toMatchObject({ ok: true });
    expect(readFileSync(path.join(s.workspace.worktreePath!, "a.txt"), "utf8")).toBe("mine\n");
    expect(readActivity().filter((e) => e.type === "manual-edit")).toEqual([expect.objectContaining({ type: "manual-edit", file: "a.txt", sessionId: s.id })]);

    // الحالة: a.txt معدّل في النسخة
    expect((await c.fs({ type: "fs-status", root }, "fs-status")).files).toEqual({ "a.txt": "modified" });
  });

  it("تعارض: الملف تغيّر على القرص بعد الفتح", async () => {
    const c = await boot();
    c.send({ type: "project-add", path: repo });
    const root = { kind: "project" as const, path: repo };
    const opened = await c.fs({ type: "fs-read", root, file: "a.txt" }, "fs-file");
    expect(opened.content).toBe("hi\n");
    writeFileSync(path.join(repo, "a.txt"), "outside edit\n");
    const r = await c.fs({ type: "fs-write", root, file: "a.txt", content: "mine\n", baseHash: opened.hash! }, "fs-saved");
    expect(r).toMatchObject({ ok: false, conflict: true });
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("outside edit\n");
    expect(readActivity().some((e) => e.type === "manual-edit")).toBe(false);
  });

  it("مجلد مو مشروع مسجّل، ومسارات تطلع برا الجذر: رفض بنفس reqId", async () => {
    const c = await boot();
    const notProject = await c.fs({ type: "fs-list", root: { kind: "project", path: os.tmpdir() }, dir: "" }, "fs-list");
    expect(notProject.error).toMatch(/مشروع/);
    c.send({ type: "project-add", path: repo });
    const root = { kind: "project" as const, path: repo };
    const listed = await c.fs({ type: "fs-list", root, dir: "" }, "fs-list");
    expect(listed.entries.map((e) => e.name)).toEqual(["a.txt"]);
    for (const file of ["../outside.txt", path.join(repo, "a.txt"), ".git/config"]) {
      expect((await c.fs({ type: "fs-read", root, file }, "fs-file")).error).toBeTruthy();
      expect((await c.fs({ type: "fs-write", root, file, content: "x", baseHash: null, force: true }, "fs-saved")).ok).toBe(false);
    }
    const unknownSession = await c.fs({ type: "fs-status", root: { kind: "session", sessionId: "nope" } }, "fs-status");
    expect(unknownSession.error).toBeTruthy();
  });
});
