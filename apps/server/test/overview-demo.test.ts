// DEMO: remove before release
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ServerEvent } from "@seework/shared";
import { buildDemoOverview } from "../src/demo/overviewFixture.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { removeDirs } from "./tmp-helper.js";

const NOW = Date.parse("2026-11-19T12:00:00Z");

describe("بيانات النظرة العامة التجريبية", () => {
  it("المحتوى: 4 مشاريع، 3 جلسات، موافقات وسؤال، كل الحالات، 7 أيام تكلفة، جدولتان", () => {
    const o = buildDemoOverview(NOW);
    expect(o.demo).toBe(true);
    expect(o.projectCount).toBe(4);
    expect(o.projects.map((p) => p.name).sort()).toEqual(["atlas-commerce", "oluza-cms", "oluza-shell", "zarx"]);
    expect(new Set(o.projects.map((p) => p.source))).toEqual(new Set(["github", "local"]));
    expect(o.running).toBe(3);
    expect(o.agents.map((a) => a.engine).sort()).toEqual(["claude-code", "claude-code", "codex"]);
    expect(new Set(o.agents.map((a) => a.mode))).toEqual(new Set(["manual", "protected"]));
    expect(o.pending).toEqual({ approvals: 3, questions: 1 });
    expect(o.totalTasks).toBeGreaterThanOrEqual(17);
    expect(o.totalTasks).toBeLessThanOrEqual(19);
    expect(o.attention.map((a) => a.kind)).toEqual(expect.arrayContaining(["question", "approval", "review", "failed", "stopped", "blocked"]));
    expect(o.cost.claudeDays).toHaveLength(7);
    for (const c of o.cost.claudeDays) expect(c).toBeGreaterThanOrEqual(0.2), expect(c).toBeLessThanOrEqual(1.8);
    expect(o.cost.codex).toBe(true);
    expect(o.schedules).toHaveLength(2);
    expect(o.recent).toHaveLength(10);
    expect(o.recent.every((r) => r.at <= NOW && r.at > NOW - 3 * 86_400_000)).toBe(true);
  });

  it("ثابت لنفس الـ seed ومختلف لغيره", () => {
    expect(buildDemoOverview(NOW)).toEqual(buildDemoOverview(NOW));
    expect(buildDemoOverview(NOW, 8).cost.claudeDays).not.toEqual(buildDemoOverview(NOW).cost.claudeDays);
  });
});

describe("وضع SEEWORK_DEMO في الخادم", () => {
  let dataDir: string;
  const servers: ServerHandle[] = [];
  const prevDemo = process.env.SEEWORK_DEMO;
  beforeEach(() => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-demo-data-"));
    process.env.SEEWORK_DATA_DIR = dataDir;
  });
  afterEach(async () => {
    if (prevDemo === undefined) delete process.env.SEEWORK_DEMO;
    else process.env.SEEWORK_DEMO = prevDemo;
    for (const s of servers.splice(0)) await s.stop();
    await removeDirs([dataDir]);
  });

  async function overview(demo: boolean) {
    if (demo) process.env.SEEWORK_DEMO = "1";
    else delete process.env.SEEWORK_DEMO;
    const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [] });
    servers.push(h);
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    const got: ServerEvent[] = [];
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ type: "overview-get" }));
    for (let i = 0; i < 300 && !got.some((e) => e.type === "overview"); i++) await new Promise((r) => setTimeout(r, 20));
    const ev = got.find((e): e is Extract<ServerEvent, { type: "overview" }> => e.type === "overview")!;
    ws.close();
    return ev.overview;
  }

  it("بدون SEEWORK_DEMO: بيانات حقيقية (فاضية هنا) بدون علامة demo", async () => {
    const o = await overview(false);
    expect(o.demo).toBeUndefined();
    expect(o.projectCount).toBe(0);
  });

  it("مع SEEWORK_DEMO=1: الـ fixture، وما يُكتب شي في مجلد البيانات ولا سجل النشاط", async () => {
    const before = readdirSync(dataDir).sort();
    const o = await overview(true);
    expect(o.demo).toBe(true);
    expect(o.projectCount).toBe(4);
    expect(existsSync(path.join(dataDir, "activity.jsonl"))).toBe(false);
    for (const d of ["tasks", "registry", "schedules"]) expect(existsSync(path.join(dataDir, d))).toBe(false);
    expect(readdirSync(dataDir).filter((n) => !before.includes(n) && !/token|log|sessions|chats/i.test(n))).toEqual([]);
  });
});
