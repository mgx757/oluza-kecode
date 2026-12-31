import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toEnglish, type ServerEvent } from "@seework/shared";
import { Session } from "../src/session.js";
import { FakeAdapter } from "./fake-adapter.js";

let dir: string;
let dataDir: string;
const sessions: Session[] = [];
const savedData = process.env.SEEWORK_DATA_DIR;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-ctx-data-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-ctx-"));
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  if (savedData === undefined) delete process.env.SEEWORK_DATA_DIR;
  else process.env.SEEWORK_DATA_DIR = savedData;
  for (const d of [dir, dataDir]) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

function setup(auto = true, at = 85, limit = 0) {
  const events: ServerEvent[] = [];
  const adapter = new FakeAdapter();
  const sent: string[] = [];
  const send = adapter.send.bind(adapter);
  adapter.send = (text: string, ...rest: unknown[]) => {
    sent.push(text);
    return (send as (...a: unknown[]) => void)(text, ...rest);
  };
  const s = new Session(dir, (e) => events.push(e), "claude-code", adapter, { workspace: { mode: "direct", originalDir: dir, git: false }, autoCompact: () => (auto ? at : 0), contextLimit: () => limit });
  sessions.push(s);
  const done = (isError = false) => adapter.host.onTurnDone({ isError, ...(isError ? { errorMessage: "boom" } : {}) });
  const lines = () => events.flatMap((e) => (e.type === "notice" && e.compact ? [e.text] : []));
  return { s, adapter, sent, done, lines, events };
}
const tick = () => new Promise((r) => setTimeout(r, 40));

describe("سياق المحادثة", () => {
  it("تحت الحد: ينعرض الحجم بس وما ينضغط شي", async () => {
    const t = setup();
    await t.s.send("ابدأ");
    t.adapter.host.onContext?.(80_000, 100_000);
    t.done();
    expect(t.s.info().context).toEqual({ used: 80_000, window: 100_000 });
    expect(t.sent).toEqual(["ابدأ"]);
    expect(t.lines()).toEqual([]);
  });

  it("حد المستخدم: يصغّر سياق النموذج وما يكبّره، والضغط يمشي عليه", async () => {
    const small = setup(true, 85, 300_000);
    small.adapter.host.onContext?.(100_000, 200_000);
    expect(small.s.info().context).toEqual({ used: 100_000, window: 200_000 });
    const big = setup(true, 85, 300_000);
    await big.s.send("ابدأ");
    big.adapter.host.onContext?.(270_000, 1_000_000);
    expect(big.s.info().context).toEqual({ used: 270_000, window: 300_000 });
    big.done();
    await tick();
    expect(big.sent).toEqual(["ابدأ", "/compact"]);
  });

  it("وصل الحد: يضغط مرة، ويطلع سطرين، والرسالة المنتظرة تنرسل بعده", async () => {
    const t = setup();
    await t.s.send("ابدأ");
    t.s.queueAdd("بعدها");
    t.adapter.host.onContext?.(90_000, 100_000);
    t.done();
    await tick();
    expect(t.sent).toEqual(["ابدأ", "/compact"]);
    expect(t.s.info()).toMatchObject({ status: "running", compacting: true });
    t.adapter.host.onCompacted?.(90_000, 9_000);
    expect(t.s.info().context).toEqual({ used: 9_000, window: 100_000 });
    const turns = t.events.filter((e) => e.type === "turn-done").length;
    t.done();
    await tick();
    expect(t.sent).toEqual(["ابدأ", "/compact", "بعدها"]);
    expect(t.s.info().compacting).toBeUndefined();
    // دور الضغط ما ينحسب دوراً للمستخدم
    expect(t.events.filter((e) => e.type === "turn-done").length).toBe(turns);
    expect(t.lines()).toHaveLength(2);
    expect(t.lines()[0]).toContain("90%");
    for (const text of t.lines()) expect(toEnglish(text)).not.toMatch(/[\u0600-\u06ff]/);
  });

  it("رسالة وسط الضغط تنتظر وما تدخل دور التلخيص", async () => {
    const t = setup();
    const steered: string[] = [];
    (t.adapter as unknown as { steer: (x: string) => Promise<boolean> }).steer = async (x) => (steered.push(x), true);
    await t.s.send("ابدأ");
    t.adapter.host.onContext?.(90_000, 100_000);
    t.done();
    expect(await t.s.steer("وسط الضغط")).toBe("queued");
    expect(steered).toEqual([]);
    t.done();
    await tick();
    expect(t.sent).toEqual(["ابدأ", "/compact", "وسط الضغط"]);
  });

  it("الضغط ما نفع أو فشل: ما ينعاد لين يخلص دور جديد", async () => {
    const t = setup();
    await t.s.send("ابدأ");
    t.adapter.host.onContext?.(95_000, 100_000);
    t.done();
    t.done(true);
    await tick();
    expect(t.sent).toEqual(["ابدأ", "/compact"]);
    expect(t.s.status).toBe("idle");
    expect(t.lines().at(-1)).toContain("لم يُضغط السياق");
    await t.s.send("كمّل");
    t.done();
    expect(t.sent).toEqual(["ابدأ", "/compact", "كمّل", "/compact"]);
  });

  it("الإعداد مطفي، أو الدور انتهى بخطأ، أو الحد مو معروف: ما نضغط", async () => {
    const off = setup(false);
    await off.s.send("ابدأ");
    off.adapter.host.onContext?.(95_000, 100_000);
    off.done();
    expect(off.sent).toEqual(["ابدأ"]);
    const failed = setup();
    await failed.s.send("ابدأ");
    failed.adapter.host.onContext?.(95_000, 100_000);
    failed.done(true);
    expect(failed.sent).toEqual(["ابدأ"]);
    const unknown = setup();
    await unknown.s.send("ابدأ");
    unknown.adapter.host.onContext?.(950_000);
    unknown.done();
    expect(unknown.sent).toEqual(["ابدأ"]);
    expect(unknown.s.info().context).toEqual({ used: 950_000 });
  });
});
