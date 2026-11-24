import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type ServerEvent } from "@seework/shared";
import { activityFile, appendActivity } from "../src/activity.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { removeDirs } from "./tmp-helper.js";

let dataDir: string;
const servers: ServerHandle[] = [];
const DAY = 86_400_000;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-actws-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  await removeDirs([dataDir]);
});

async function waitFor(cond: () => boolean, what: string, ms = 6000) {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

async function boot() {
  const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [] });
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
  return { ask, of };
}

const seed = (n: number) => {
  for (let i = 0; i < n; i++) appendActivity({ type: "manual-edit", root: "/r", file: `f${i}.ts` }, Date.now() - (n - i) * 1000);
};

describe("النشاط عبر WebSocket", () => {
  it("صفحات بمؤشر (الأحدث أولاً) ثم التصفية والتصدير", async () => {
    seed(60);
    appendActivity({ type: "merge-done", project: "p1", sessionId: "s1", target: "main", commit: "abc", where: "project", diffHash: "h" });
    const c = await boot();
    const p1 = await c.ask({ type: "activity-get", reqId: "a" }, "activity-page");
    expect(p1.reqId).toBe("a");
    expect(p1.events).toHaveLength(50);
    expect(p1.events[0].rec.type).toBe("merge-done");
    expect(p1.next).not.toBeNull();
    const p2 = await c.ask({ type: "activity-get", reqId: "b", cursor: p1.next! }, "activity-page");
    expect(p2.events).toHaveLength(11);
    expect(p2.next).toBeNull();

    const f = await c.ask({ type: "activity-get", reqId: "c", filter: { group: "merge", bogus: 1 } as never }, "activity-page");
    expect(f.events.map((e) => e.rec.type)).toEqual(["merge-done"]);

    const csv = await c.ask({ type: "activity-export", reqId: "d", format: "csv", filter: { session: "s1" } }, "activity-export");
    expect(csv).toMatchObject({ reqId: "d", format: "csv", count: 1, truncated: false });
    expect(csv.content.split("\r\n")[0]).toContain("time,group,type");
    const json = await c.ask({ type: "activity-export", reqId: "e", format: "json" }, "activity-export");
    expect(json.count).toBe(61);
  });

  it("حدث جديد يُبث حياً، والمرشّح غير الصالح يتجاهل الحقول الغريبة", async () => {
    const c = await boot();
    appendActivity({ type: "manual-edit", root: "/r", file: "live.ts" });
    await waitFor(() => c.of("activity-event").length === 1, "بث حي");
    expect(c.of("activity-event")[0].rec).toMatchObject({ type: "manual-edit", file: "live.ts" });
  });

  it("مدة الاحتفاظ: الحفظ يؤرشف الأقدم فوراً، والأرشيف يُقرأ بشهره، والقيمة الفاسدة والشهر الفاسد مرفوضان", async () => {
    const old = Date.now() - 200 * DAY;
    writeFileSync(activityFile(), JSON.stringify({ at: old, type: "manual-edit", root: "/r", file: "old.ts" }) + "\n");
    appendActivity({ type: "manual-edit", root: "/r", file: "new.ts" });
    const c = await boot(); // الأرشفة عند البدء (90 يوم افتراضياً)
    await waitFor(() => true, "");
    const month = new Date(old).toISOString().slice(0, 7);
    const s = await c.ask({ type: "activity-settings-get" }, "activity-settings");
    expect(s.keepDays).toBe(90);
    expect(s.archives.map((a) => a.month)).toEqual([month]);
    const cur = await c.ask({ type: "activity-get", reqId: "1" }, "activity-page");
    expect(cur.events.map((e) => e.rec.file)).toEqual(["new.ts"]);
    const arch = await c.ask({ type: "activity-get", reqId: "2", archive: month }, "activity-page");
    expect(arch.events.map((e) => e.rec.file)).toEqual(["old.ts"]);
    const none = await c.ask({ type: "activity-get", reqId: "3", archive: "../x" }, "activity-page");
    expect(none.events).toEqual([]);

    expect((await c.ask({ type: "activity-settings-set", keepDays: 0 }, "activity-settings")).error).toMatch(/1 و3650/);
    const ok = await c.ask({ type: "activity-settings-set", keepDays: 30 }, "activity-settings");
    expect(ok.keepDays).toBe(30);
    expect(ok.error).toBeUndefined();
  });
});
