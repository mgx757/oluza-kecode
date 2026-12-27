import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@seework/shared";
import { readTrust, trustRoot } from "../src/projectTrust.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { TRUST_CHANGED_RUNNING_NOTICE } from "../src/session.js";
import { FakeAdapter } from "./fake-adapter.js";

const servers: ServerHandle[] = [];
afterAll(async () => {
  for (const h of servers) await h.stop();
});

async function waitFor(cond: () => boolean, what = "الشرط") {
  for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

async function boot() {
  const adapters: FakeAdapter[] = [];
  const h = await startServer({
    port: 0,
    host: "127.0.0.1",
    checkEngines: async () => [{ engine: "opencode", state: "ready", installCommand: "", loginCommand: "" }],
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
  return { adapters, of, ask, send: (cmd: ClientCommand) => ws.send(JSON.stringify(cmd)) };
}

/** مجلد مشروع مؤقت فيه سكل وخادم MCP (ما نبدأ جلسات في مجلد SeeWork نفسه) */
function project() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "seework-srv-trust-"));
  mkdirSync(path.join(dir, ".claude", "skills", "s"), { recursive: true });
  writeFileSync(path.join(dir, ".claude", "skills", "s", "SKILL.md"), "---\nname: s\nallowed-tools: Bash\n---\nx\n");
  writeFileSync(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "node", args: ["db.js"] } } }));
  return dir;
}

describe("الثقة بالمجلد عبر الخادم", () => {
  it("persists and revokes consent by engine without inheriting Claude workspace trust", async () => {
    const c = await boot();
    const dir = project();
    await c.ask({ type: "start-session", cwd: dir, isolation: "direct", trust: { decision: "trusted", mcp: { db: true } } }, "session");
    const info = (await c.ask({ type: "inspect-folder", path: dir }, "folder-info")).info;
    expect(info.trust?.decision).toBe("trusted");
    expect(info.openCodeTrust).toMatchObject({ engine: "opencode", decision: null, mcp: [] });
    await c.ask({ type: "start-session", engine: "opencode", cwd: dir, isolation: "direct", trust: { decision: "trusted", root: path.join(dir, "other") } }, "error");
    expect(readTrust(trustRoot(dir), "opencode")).toBeNull();
    await c.ask({ type: "start-session", engine: "opencode", cwd: dir, isolation: "direct", trust: { decision: "trusted", root: trustRoot(dir), mcp: { db: true } } }, "session");
    expect(readTrust(trustRoot(dir), "opencode")).toMatchObject({ decision: "trusted", mcp: {} });
    const both = await c.ask({ type: "list-trust" }, "trust-list");
    expect(both.entries.filter((e) => e.root === trustRoot(dir))).toHaveLength(2);
    await c.ask({ type: "forget-trust", engine: "opencode", root: dir }, "trust-list");
    expect(readTrust(trustRoot(dir), "opencode")).toBeNull();
    expect(readTrust(trustRoot(dir))?.decision).toBe("trusted");
  });
  it("inspect-folder يرجع ما بينحمّل، وstart-session يحفظ القرار قبل الجلسة", async () => {
    const c = await boot();
    const dir = project();
    const info = (await c.ask({ type: "inspect-folder", path: dir }, "folder-info")).info;
    expect(info.trust).toMatchObject({ decision: null, skills: 1, strippedKeys: 1, mcp: [{ name: "db", state: "new", command: "node db.js" }] });
    await c.ask({ type: "start-session", cwd: dir, isolation: "direct", trust: { decision: "trusted", mcp: { db: true } } }, "session");
    expect(readTrust(trustRoot(dir))).toMatchObject({ decision: "trusted", mcp: { db: { approved: true } } });
    const again = (await c.ask({ type: "inspect-folder", path: dir }, "folder-info")).info;
    expect(again.trust).toMatchObject({ decision: "trusted", mcp: [{ state: "approved" }] });
  });

  it("set-trust يكتب في الجلسات المفتوحة سطراً مع زر إعادة التشغيل، وrestart-engine يعيد تشغيل المحرّك", async () => {
    const c = await boot();
    const dir = project();
    const s = (await c.ask({ type: "start-session", cwd: dir, isolation: "direct", trust: { decision: "trusted" } }, "session")).session;
    // آخر محوّل = محوّل الجلسة الجديدة (قبله محوّلات الجلسات المستعادة من الاختبار السابق)
    const adapter = c.adapters.at(-1)!;
    adapter.running = true;
    const list = await c.ask({ type: "set-trust", root: trustRoot(dir), decision: "untrusted" }, "trust-list");
    expect(list.entries.find((e) => e.root === trustRoot(dir))?.decision).toBe("untrusted");
    await waitFor(() => c.of("notice").some((n) => n.sessionId === s.id && n.action === "restart-engine"), "سطر إعادة التشغيل");
    expect(c.of("notice").find((n) => n.action === "restart-engine")?.text).toBe(TRUST_CHANGED_RUNNING_NOTICE);
    c.send({ type: "restart-engine", sessionId: s.id });
    await waitFor(() => adapter.restarts === 1, "إعادة التشغيل");
  });

  it("forget-trust ينسى القرار، وقرار غير معروف ومجلد غير موجود يُرفضان", async () => {
    const c = await boot();
    const dir = project();
    await c.ask({ type: "set-trust", root: dir, decision: "trusted" }, "trust-list");
    const list = await c.ask({ type: "forget-trust", root: trustRoot(dir) }, "trust-list");
    expect(list.entries.some((e) => e.root === trustRoot(dir))).toBe(false);
    expect(readTrust(trustRoot(dir))).toBeNull();
    const bad = await c.ask({ type: "set-trust", root: dir, decision: "everything" as "trusted" }, "error");
    expect(bad.message).toContain("قرار الثقة غير معروف");
    const missing = await c.ask({ type: "set-trust", root: path.join(dir, "nope"), decision: "trusted" }, "error");
    expect(missing.message).toContain("المجلد غير موجود");
  });
});
