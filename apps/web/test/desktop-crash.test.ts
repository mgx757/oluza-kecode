import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

type Entry = [level: string, msg: string, fields?: { err?: unknown; data?: Record<string, unknown> }];
interface Log { write(...e: Entry): void; attach(logger: { write(level: string, source: string, msg: string, fields?: unknown): void }): void }
interface Win { isDestroyed(): boolean; close(): void; webContents: EventEmitter & { isCrashed(): boolean } }
const require = createRequire(import.meta.url);
const crash = require("../../desktop/crash.cjs") as {
  RELOAD_GAP_MS: number;
  MAX_ERRORS: number;
  ERRORS_WINDOW_MS: number;
  createDesktopLog(): Log;
  watchErrors(proc: EventEmitter, log: Pick<Log, "write">, now?: () => number): void;
  watchHelpers(app: EventEmitter, log: Pick<Log, "write">): void;
  trackRun(file: string, version: string, log: Pick<Log, "write">): { end(): void };
  createRecovery(deps: Record<string, unknown>): { open(win: Win): Promise<void>; gone(win: Win, details: { reason: string; exitCode: number }): Promise<void>; revive(win: Win): Promise<void> };
};

const memoryLog = () => {
  const entries: Entry[] = [];
  return { entries, write: (...e: Entry) => void entries.push(e), lines: () => entries.map((e) => `${e[0]} ${e[1]}`) };
};

describe("سجل سطح المكتب", () => {
  it("اللي ينكتب قبل ما يجهز سجل SeeWork ينتظر وينكتب بترتيبه", () => {
    const log = crash.createDesktopLog();
    log.write("error", "أول", { data: { a: 1 } });
    const got: unknown[] = [];
    log.attach({ write: (...e) => void got.push(e) });
    log.write("info", "ثاني");
    expect(got).toEqual([["error", "desktop", "أول", { data: { a: 1 } }], ["info", "desktop", "ثاني", undefined]]);
  });

  it("خطأ ما مسكه أحد ينكتب مع تفاصيله، والوعد المرفوض مثله", () => {
    const proc = new EventEmitter();
    const log = memoryLog();
    crash.watchErrors(proc, log);
    const err = new Error("boom");
    proc.emit("uncaughtException", err);
    proc.emit("unhandledRejection", "reason");
    expect(log.entries.map((e) => [e[0], e[2]?.err])).toEqual([["error", err], ["error", "reason"]]);
    expect(log.lines()[0]).toContain("uncaughtException");
    expect(log.lines()[1]).toContain("unhandledRejection");
  });

  it("خطأ يتكرر بلا توقف ما يعبّي السجل، وعدد اللي انحذف ينكتب", () => {
    const proc = new EventEmitter();
    const log = memoryLog();
    let now = 0;
    crash.watchErrors(proc, log, () => now);
    for (let i = 0; i < 500; i++) proc.emit("uncaughtException", new Error("loop"));
    expect(log.entries).toHaveLength(crash.MAX_ERRORS);
    now = crash.ERRORS_WINDOW_MS;
    proc.emit("uncaughtException", new Error("later"));
    expect(log.entries).toHaveLength(crash.MAX_ERRORS + 2);
    expect(log.entries.at(-2)![2]!.data).toEqual({ skipped: 500 - crash.MAX_ERRORS });
  });

  it("عملية مساعدة طاحت تنكتب، واللي طلعت عادي لا", () => {
    const app = new EventEmitter();
    const log = memoryLog();
    crash.watchHelpers(app, log);
    app.emit("child-process-gone", {}, { type: "Utility", reason: "clean-exit", exitCode: 0 });
    app.emit("child-process-gone", {}, { type: "GPU", reason: "crashed", exitCode: 5 });
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]![2]!.data).toMatchObject({ type: "GPU", reason: "crashed", exitCode: 5 });
  });
});

describe("التشغيل السابق انتهى فجأة", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "seework-desktop-crash-"));
    file = path.join(dir, "running.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("خروج عادي: ما ينكتب شي بالتشغيل الجاي", () => {
    const log = memoryLog();
    crash.trackRun(file, "1.0.0", log).end();
    expect(existsSync(file)).toBe(false);
    crash.trackRun(file, "1.0.0", log);
    expect(log.entries).toEqual([]);
  });

  it("بدون خروج عادي: ينكتب مرة، بوقت التشغيل السابق وإصداره", () => {
    const log = memoryLog();
    crash.trackRun(file, "1.0.0", log);
    crash.trackRun(file, "1.1.0", log).end();
    crash.trackRun(file, "1.1.0", log);
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]![0]).toBe("error");
    expect(log.entries[0]![2]!.data).toEqual({ startedAt: expect.stringMatching(/^\d{4}-/), version: "1.0.0" });
  });

  it("علامة تالفة تنحسب، ومجلد ما ينكتب فيه ما يوقف التشغيل", () => {
    const log = memoryLog();
    for (const text of ["", "null", "{"]) {
      writeFileSync(file, text);
      crash.trackRun(file, "1.0.0", log);
    }
    expect(log.entries).toHaveLength(3);
    expect(() => crash.trackRun(path.join(dir, "missing", "running.json"), "1.0.0", log).end()).not.toThrow();
  });
});

describe("إرجاع النافذة", () => {
  const GONE = { reason: "crashed", exitCode: -1073741819 };
  function setup(opts: { answer?: number; locale?: string; load?: () => Promise<void> } = {}) {
    const log = memoryLog();
    const state = { now: 1_000_000, hidden: false, quitting: false, destroyed: false, crashed: true, loads: 0, closed: 0, asked: [] as { message: string; buttons: string[] }[] };
    const win: Win = { isDestroyed: () => state.destroyed, close: () => void state.closed++, webContents: Object.assign(new EventEmitter(), { isCrashed: () => state.crashed }) };
    const recovery = crash.createRecovery({
      log,
      locale: opts.locale ?? "ar",
      now: () => state.now,
      isHidden: () => state.hidden,
      isQuitting: () => state.quitting,
      load: async () => {
        state.loads++;
        await opts.load?.();
      },
      dialog: { showMessageBox: async (_w: Win, o: { message: string; buttons: string[] }) => (state.asked.push(o), { response: opts.answer ?? 0 }) },
    });
    return { log, state, win, recovery };
  }

  it("أول طيحة: ينكتب السبب والنافذة ترجع بدون سؤال", async () => {
    const t = setup();
    await t.recovery.gone(t.win, GONE);
    expect(t.state).toMatchObject({ loads: 1, asked: [] });
    expect(t.log.entries[0]![2]!.data).toEqual({ ...GONE, hidden: false });
    expect(t.log.lines().at(-1)).toContain("رجعت");
  });

  it("طيحة ثانية بسرعة تسأل بدل ما تدور، وبعد مدة ترجع لحالها", async () => {
    const t = setup();
    await t.recovery.gone(t.win, GONE);
    t.state.now += crash.RELOAD_GAP_MS - 1;
    await t.recovery.gone(t.win, GONE);
    expect(t.state.asked).toHaveLength(1);
    expect(t.state.loads).toBe(2);
    t.state.now += crash.RELOAD_GAP_MS;
    await t.recovery.gone(t.win, GONE);
    expect(t.state.asked).toHaveLength(1);
    expect(t.state.loads).toBe(3);
  });

  it("«أقفل النافذة» يقفلها وما يحمّل", async () => {
    const t = setup({ answer: 1, locale: "en-US" });
    await t.recovery.gone(t.win, GONE);
    await t.recovery.gone(t.win, GONE);
    expect(t.state).toMatchObject({ loads: 1, closed: 1 });
    expect(t.state.asked[0]!.buttons).toEqual(["Reload the window", "Close the window"]);
  });

  it("مخفية: ترجع بصمت، والثانية تنتظر لين يفتحها المستخدم", async () => {
    const t = setup();
    t.state.hidden = true;
    await t.recovery.gone(t.win, GONE);
    await t.recovery.gone(t.win, GONE);
    expect(t.state).toMatchObject({ loads: 1, asked: [] });
    await t.recovery.revive(t.win);
    expect(t.state.loads).toBe(2);
    t.state.crashed = false;
    await t.recovery.revive(t.win);
    expect(t.state.loads).toBe(2);
  });

  it("وقت الخروج أو نافذة انقفلت: ما يصير شي", async () => {
    const t = setup();
    t.state.quitting = true;
    await t.recovery.gone(t.win, GONE);
    t.state.quitting = false;
    t.state.destroyed = true;
    await t.recovery.gone(t.win, GONE);
    expect(t.state.loads).toBe(0);
    expect(t.log.entries).toEqual([]);
  });

  it("أول تحميل: طيحة وسطه ما ترمي (gone يرجّعها)، وفشل ثاني يرمي", async () => {
    const t = setup({ load: () => Promise.reject(new Error("ERR_FAILED")) });
    const opening = t.recovery.open(t.win);
    setTimeout(() => t.win.webContents.emit("render-process-gone", {}, GONE), 20);
    await expect(opening).resolves.toBeUndefined();
    await expect(t.recovery.open(t.win)).rejects.toThrow("ERR_FAILED");
  });

  it("إعادة تحميل طاحت: ينكتب وما يرمي", async () => {
    const t = setup({ load: () => Promise.reject(new Error("ERR_FAILED")) });
    await expect(t.recovery.gone(t.win, GONE)).resolves.toBeUndefined();
    expect(t.log.lines().at(-1)).toContain("ما اكتمل");
  });
});
