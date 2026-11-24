import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type GitStatus, type ServerEvent } from "@seework/shared";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";
import { removeDirs } from "./tmp-helper.js";

let dataDir: string;
const servers: ServerHandle[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-onb-data-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  delete process.env.SEEWORK_ONBOARDING;
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  delete process.env.SEEWORK_ONBOARDING;
  await removeDirs([dataDir]);
});

async function waitFor(cond: () => boolean, what: string, ms = 8000) {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

const GIT_OK: GitStatus = { installed: true, version: "2.45.0" };

async function boot(git: GitStatus = GIT_OK) {
  const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], checkGit: async () => git, createAdapter: () => new FakeAdapter() });
  servers.push(h);
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "onboarding"), "onboarding");
  const of = () => got.filter((e): e is Extract<ServerEvent, { type: "onboarding" }> => e.type === "onboarding");
  const ask = async (cmd: ClientCommand) => {
    const n = of().length;
    ws.send(JSON.stringify(cmd));
    await waitFor(() => of().length > n, cmd.type);
    return of().at(-1)!;
  };
  return { first: of()[0], ask, close: () => ws.close() };
}

describe("الإعداد الأول عبر WebSocket", () => {
  it("أول تشغيل: بدون completedAt، والخطوة 1، ومجلد البيانات قابل للكتابة", async () => {
    const c = await boot();
    expect(c.first.state).toEqual({ step: 1 });
    expect(c.first.profile).toBeNull();
    expect(c.first.dataDirWritable).toBe(true);
    expect(c.first.forced).toBe(false);
  });

  it("الخطوة والملف الشخصي يُحفظون في مجلد البيانات ويرجعون لاتصال جديد (يكمل من حيث وقف)", async () => {
    const a = await boot();
    const ev = await a.ask({ type: "onboarding-save", step: 2, profile: { name: "  صالح  المالكي ", email: "me@example.com" } });
    expect(ev.state.step).toBe(2);
    expect(ev.profile).toEqual({ name: "صالح المالكي", email: "me@example.com" });
    expect(JSON.parse(readFileSync(path.join(dataDir, "profile.json"), "utf8"))).toMatchObject({ name: "صالح المالكي" });
    a.close();
    const b = await boot();
    expect(b.first.state.step).toBe(2);
    expect(b.first.profile?.email).toBe("me@example.com");
  });

  it("يرفض ملفاً شخصياً غير صالح بسبب عربي وما يكتب شي", async () => {
    const c = await boot();
    const ev = await c.ask({ type: "onboarding-save", profile: { name: "ص", email: "bad" } });
    expect(ev.error).toMatch(/الاسم/);
    expect(existsSync(path.join(dataDir, "profile.json"))).toBe(false);
    expect((await c.ask({ type: "onboarding-save", profile: { name: "صالح", email: "no-at.com" } })).error).toMatch(/البريد/);
    expect((await c.ask({ type: "onboarding-save", step: 7 as 1 })).error).toMatch(/خطوة/);
    expect((await c.ask({ type: "onboarding-save", projectsDir: "relative/dir" })).error).toMatch(/المجلد/);
  });

  it("«ابدأ» مرفوض بدون git، ومقبول بعد ما يتوفر", async () => {
    const noGit = await boot({ installed: false, message: "git غير مثبّت." });
    const ev = await noGit.ask({ type: "onboarding-complete" });
    expect(ev.error).toMatch(/git/);
    expect(ev.state.completedAt).toBeUndefined();
    const ok = await boot();
    const done = await ok.ask({ type: "onboarding-complete" });
    expect(done.error).toBeUndefined();
    expect(done.state.completedAt).toBeGreaterThan(0);
  });

  it("مجلد المشاريع يُحفظ ويصير مجلد النسخ الافتراضي من GitHub، وnull يزيله", async () => {
    const c = await boot();
    const dir = path.resolve(dataDir, "projects");
    expect((await c.ask({ type: "onboarding-save", projectsDir: dir })).state.projectsDir).toBe(dir);
    expect(JSON.parse(readFileSync(path.join(dataDir, "github.json"), "utf8")).cloneParent).toBe(dir);
    expect((await c.ask({ type: "onboarding-save", projectsDir: null })).state.projectsDir).toBeUndefined();
  });

  it("SEEWORK_ONBOARDING=1 يجبر الإعداد حتى بعد الإكمال", async () => {
    process.env.SEEWORK_ONBOARDING = "1";
    const c = await boot();
    expect(c.first.forced).toBe(true);
  });
});
