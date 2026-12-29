import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Reminder, ScheduleInput } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { memoryScope } from "../src/projectMemory.js";
import { nextSlot, publicSchedules, readSchedules, saveSchedule } from "../src/schedules.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { readTasks } from "../src/tasks.js";
import { FakeAdapter } from "./fake-adapter.js";

type Options = { toastXml?: string; title?: string; body?: string };
const { createReminders, reminderXml } = createRequire(import.meta.url)("../../desktop/reminders.cjs") as {
  createReminders: (o: Record<string, unknown>) => (r: Reminder) => void;
  reminderXml: (r: Reminder) => string;
};

let root: string;
let dir: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "seework-remind-"));
  dir = path.join(root, "proj");
  process.env.SEEWORK_DATA_DIR = path.join(root, "data");
  setLogger(new Logger({ dir: path.join(root, "log"), level: "debug", console: false }));
});
afterEach(() => {
  setLogger(null);
  delete process.env.SEEWORK_DATA_DIR;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const local = (y: number, m: number, d: number, h: number, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const now = local(2026, 12, 27, 10);
const input = (patch: Record<string, unknown> = {}) => ({ title: "Call Ahmad", remind: true, engine: "codex", approvalMode: "partial", lang: "en", time: "12:35", days: [], date: "2026-12-27", catchUp: true, ...patch }) as ScheduleInput;
const clock = (at: number) => `${String(new Date(at).getHours()).padStart(2, "0")}:${String(new Date(at).getMinutes()).padStart(2, "0")}`;
const day = (at: number) => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

describe("موعد لمرة وحدة", () => {
  it("ينحفظ بتاريخه، وما له موعد ثاني بعده", () => {
    const [s] = saveSchedule("s1", dir, input({ days: [1, 2] }), now);
    expect(s).toMatchObject({ remind: true, date: "2026-12-27", days: [] });
    expect(publicSchedules("s1", now)[0]!.next).toBe(local(2026, 12, 27, 12, 35));
    expect(nextSlot(s!, local(2026, 12, 27, 12, 35))).toBeNull();
  });

  it("يرفض وقت فات أو تاريخ غلط، والتذكير ما يحتاج محرّك", () => {
    for (const [bad, why] of [[{ time: "09:59" }, /فات/], [{ date: "2026-02-31" }, /تاريخ/], [{ date: "tomorrow" }, /تاريخ/], [{ date: undefined }, /يوم/]] as const) expect(() => saveSchedule("s1", dir, input(bad), now), JSON.stringify(bad)).toThrow(why);
    expect(saveSchedule("s1", dir, input({ engine: "nope" }), now)).toHaveLength(1);
    expect(() => saveSchedule("s1", dir, input({ engine: "nope", remind: undefined }), now)).toThrow(/المحرّك/);
  });
});

describe("التذكير عبر الخادم", () => {
  let h: ServerHandle | undefined;
  let shown: Reminder[];
  let started: number;
  afterEach(async () => {
    await h?.stop();
    h = undefined;
  });
  const boot = async () => {
    shown = [];
    started = 0;
    h = await startServer({
      port: 0,
      host: "127.0.0.1",
      scheduleTickMs: 40,
      onReminder: (r) => {
        shown.push(r);
        // عطل العرض ما يوقف الجدولة ولا يكرر التذكير
        throw new Error("toast failed");
      },
      checkEngines: async () => [{ engine: "codex", state: "ready" }],
      createAdapter: () => {
        started++;
        return new FakeAdapter();
      },
    });
  };
  const waitFor = async (cond: () => boolean) => {
    const end = Date.now() + 10_000;
    while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(cond()).toBe(true);
  };
  /** تذكير انحفظ قبل موعده بخمس دقايق، وموعده قبل minutes دقيقة */
  const due = (minutes: number, patch: Record<string, unknown> = {}) => {
    const at = Date.now() - minutes * 60_000;
    return saveSchedule(memoryScope(dir), dir, input({ time: clock(at), date: day(at), ...patch }), at - 5 * 60_000).at(-1)!;
  };

  it("يعرض الإشعار مرة وحدة بدون وكيل، وينتقل لـ «مكتملة»", async () => {
    await boot();
    const s = due(0, { detail: "about the invoice" });
    const scope = memoryScope(dir);
    await waitFor(() => readTasks(scope).length === 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(shown).toMatchObject([{ id: s.id, title: "Call Ahmad", detail: "about the invoice", lang: "en" }]);
    expect(shown[0]).not.toHaveProperty("late");
    expect(readSchedules(scope)).toEqual([]);
    expect(readTasks(scope)).toMatchObject([{ title: "Call Ahmad", doneAt: expect.any(Number) }]);
    expect(started).toBe(0);
  });

  it("اللي فات والتطبيق مقفول يطلع أول ما ينفتح، والمتكرر يبقى", async () => {
    const s = due(45, { date: undefined, days: [0, 1, 2, 3, 4, 5, 6] });
    await boot();
    const scope = memoryScope(dir);
    await waitFor(() => shown.length === 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(shown).toMatchObject([{ id: s.id, late: true }]);
    expect(readSchedules(scope)[0]).toMatchObject({ id: s.id, last: { result: "reminded" } });
    expect(readTasks(scope)).toEqual([]);
  });
});

describe("إشعار ويندوز", () => {
  const r: Reminder = { id: "r1", title: `<b>"A" & 'B'</b>\u0001`, detail: "x < y", lang: "en", at: local(2026, 12, 27, 12, 35) };

  it("النص ينحط كنص، والأزرار بلغة التذكير", () => {
    const xml = reminderXml(r);
    expect(xml).toContain("&lt;b&gt;&quot;A&quot; &amp; &apos;B&apos;&lt;/b&gt;</text>");
    expect(xml).toContain("x &lt; y");
    for (const part of ['scenario="reminder"', 'arguments="snooze"', 'arguments="dismiss"', "Snooze"]) expect(xml).toContain(part);
    expect(reminderXml({ ...r, lang: "ar", late: true })).toMatch(/تأجيل.*تم/);
    expect(reminderXml({ ...r, lang: "ar", late: true })).toContain("كان موعده");
  });

  it("الضغط يفتح التطبيق، ولو رفض ويندوز الشكل الكامل يطلع إشعار عادي", () => {
    const made: (EventEmitter & { options: Options })[] = [];
    let opened = 0;
    const show = createReminders({
      Notification: class extends EventEmitter {
        constructor(readonly options: Options) {
          super();
          made.push(this);
        }
        show() {}
      },
      platform: "win32",
      onOpen: () => opened++,
      log: { write: () => {} },
    });
    show(r);
    expect(made[0]!.options.toastXml).toContain("<toast");
    made[0]!.emit("failed", {}, "bad xml");
    expect(made[1]!.options).toMatchObject({ title: r.title });
    made[1]!.emit("click");
    expect(opened).toBe(1);
  });
});
