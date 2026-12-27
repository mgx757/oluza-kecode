import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalMode, Engine, ServerEvent } from "@seework/shared";
import { DelegationLock } from "../src/delegationLock.js";
import { callSeeWorkTool, seeworkToolsFor } from "../src/seeworkTools.js";
import { memoryScope } from "../src/projectMemory.js";
import { nextSlot, readSchedules } from "../src/schedules.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { addTasks, MAX_TASKS, readTasks, updateTask } from "../src/tasks.js";
import { FakeAdapter } from "./fake-adapter.js";

let root: string;
let dir: string;
let events: ServerEvent[];
let changed: number;
const sessions: Session[] = [];

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "seework-task-tools-"));
  process.env.SEEWORK_DATA_DIR = path.join(root, "data");
  dir = path.join(root, "shop");
  mkdirSync(dir);
  events = [];
  changed = 0;
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  delete process.env.SEEWORK_DATA_DIR;
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

function open(o: { mode?: ApprovalMode; scratch?: boolean; ready?: Engine[]; model?: string } = {}) {
  const s = new Session(dir, (e) => events.push(e), "claude-code", new FakeAdapter(), {
    store: new SessionStore(path.join(root, "data", "sessions")),
    approvalMode: o.mode ?? "ask",
    ...(o.model ? { model: o.model } : {}),
    workspace: { mode: "direct", originalDir: dir, git: false, ...(o.scratch ? { scratch: true } : {}) },
    delegation: {
      lock: new DelegationLock(),
      prepare: async () => new FakeAdapter(),
      prefs: () => ({ allow: false, timeoutMin: 30 }),
      busyElsewhere: () => undefined,
      readyEngines: () => o.ready ?? [],
      tasksChanged: () => void changed++,
    },
  });
  sessions.push(s);
  return s;
}
const call = (s: Session, name: string, args: unknown) => callSeeWorkTool(s, name, args, new AbortController().signal);
const scope = () => memoryScope(dir);
const cards = () => events.filter((e) => e.type === "tasks-added");

describe("add_tasks", () => {
  it("يضيف المهام في لوحة المشروع بدون ما تبدأ، وبطاقة في المحادثة، وتحديث للنوافذ", async () => {
    const s = open();
    const r = await call(s, "add_tasks", { tasks: [{ title: " صلّح  صفحة الدخول ", detail: "الزر ما يستجيب" }, { title: "Update docs" }] });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("not started");
    const tasks = readTasks(scope());
    expect(tasks).toMatchObject([{ title: "صلّح صفحة الدخول", detail: "الزر ما يستجيب" }, { title: "Update docs" }]);
    expect(tasks.every((t) => !t.sessionId && !t.attempts && !t.after)).toBe(true);
    expect(cards()).toMatchObject([{ tasks: tasks.map(({ id, title }) => ({ id, title })) }]);
    expect(changed).toBe(1);
    // البطاقة تنحفظ مع المحادثة
    expect(s.eventsSince(0)?.filter((e) => e.type === "tasks-added")).toHaveLength(1);
  });

  it("نفس العنوان المفتوح ما يتكرر، والمهمة اللي تمّت ما تمنع إضافته", async () => {
    const s = open();
    addTasks(scope(), dir, [{ title: "Fix login" }]);
    expect((await call(s, "add_tasks", { tasks: [{ title: "fix  LOGIN" }, { title: "New" }, { title: "new" }] })).text).toContain("2 already there");
    expect(readTasks(scope()).map((t) => t.title)).toEqual(["Fix login", "New"]);
    expect((await call(s, "add_tasks", { tasks: [{ title: "New" }] })).text).toContain("nothing was added");
    expect(cards()).toHaveLength(1);
    updateTask(scope(), dir, readTasks(scope())[0]!.id, { done: true });
    await call(s, "add_tasks", { tasks: [{ title: "Fix login" }] });
    expect(readTasks(scope())).toHaveLength(3);
  });

  it("الأسرار تنحجب، والمدخلات الغلط والحد الأقصى يرجعون خطأ بدون إضافة جزئية", async () => {
    const s = open();
    const key = ["ghp", "a1B2".repeat(9)].join("_");
    await call(s, "add_tasks", { tasks: [{ title: "Rotate key", detail: `old one is ${key}` }] });
    expect(readTasks(scope())[0]!.detail).not.toContain(key);
    for (const tasks of [undefined, [], [{ title: "ok" }, { title: " " }], [{}], Array.from({ length: 21 }, (_, i) => ({ title: `t${i}` }))]) expect((await call(s, "add_tasks", { tasks })).isError).toBe(true);
    addTasks(scope(), dir, Array.from({ length: MAX_TASKS - 1 }, (_, i) => ({ title: `x${i}` })));
    expect((await call(s, "add_tasks", { tasks: [{ title: "one more" }] })).isError).toBe(true);
    expect(readTasks(scope())).toHaveLength(MAX_TASKS);
  });
});

describe("set_reminder", () => {
  it("بعد دقايق أو بوقت: مرة وحدة، بدون محرّك، وبطاقة في المحادثة", async () => {
    const s = open();
    const before = Date.now();
    const r = await call(s, "set_reminder", { title: "زر بطان", in_minutes: 10 });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Windows notification");
    const [saved] = readSchedules(scope());
    expect(saved).toMatchObject({ title: "زر بطان", remind: true, days: [], lang: "ar", catchUp: true });
    const at = nextSlot(saved!, before)!;
    expect(at - before).toBeGreaterThanOrEqual(10 * 60_000);
    expect(at - before).toBeLessThan(11 * 60_000 + 1000);
    expect(cards()).toMatchObject([{ tasks: [], schedule: { title: "زر بطان", remind: true, date: saved!.date } }]);
    expect(changed).toBe(1);
    // الوقت لحاله = الجاي
    await call(s, "set_reminder", { title: "Drink water", time: "9:00" });
    expect(nextSlot(readSchedules(scope())[1]!, before)! - before).toBeLessThanOrEqual(24 * 3_600_000);
    await call(s, "set_reminder", { title: "Drink water", time: "09:00", days: ["friday"] });
    expect(readSchedules(scope())[2]).toMatchObject({ days: [5], remind: true });
    expect((await call(s, "set_reminder", { title: "drink  WATER", time: "09:00", days: ["friday"] })).text).toContain("nothing was added");
  });

  it("المدخلات الغلط ترجع خطأ", async () => {
    const s = open();
    for (const a of [{ in_minutes: 5 }, { title: "x" }, { title: "x", in_minutes: 0 }, { title: "x", in_minutes: 5, time: "09:00" }, { title: "x", time: "25:00" }, { title: "x", time: "09:00", date: "2020-01-01" }, { title: "x", time: "09:00", date: "2099-01-01", days: ["friday"] }, { title: "x", time: "09:00", days: ["someday"] }]) expect((await call(s, "set_reminder", a)).isError, JSON.stringify(a)).toBe(true);
    expect(readSchedules(scope())).toEqual([]);
  });
});

describe("schedule_task", () => {
  it("مرة وحدة بتاريخ", async () => {
    const s = open();
    expect((await call(s, "schedule_task", { title: "Release", time: "09:00", date: "2099-03-04" })).text).toContain("once on 2099-03-04 at 09:00");
    expect(readSchedules(scope())).toMatchObject([{ date: "2099-03-04", days: [] }]);
    expect(readSchedules(scope())[0]).not.toHaveProperty("remind");
    expect((await call(s, "schedule_task", { title: "x", time: "09:00", date: "2099-03-04", days: ["friday"] })).isError).toBe(true);
  });

  it("كل يوم بشكل افتراضي، بمحرّك المحادثة ونموذجها، وبطاقة في المحادثة", async () => {
    const s = open({ model: "claude-haiku-5-5" });
    const r = await call(s, "schedule_task", { title: "حدّث المكتبات", detail: "pnpm update", time: "9:05" });
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/every day at 09:05.*\n.*Next run: \w+ \d{4}-\d\d-\d\d 09:05/);
    expect(readSchedules(scope())).toMatchObject([{ title: "حدّث المكتبات", detail: "pnpm update", time: "09:05", days: [0, 1, 2, 3, 4, 5, 6], engine: "claude-code", model: "claude-haiku-5-5", lang: "ar", approvalMode: "ask" }]);
    expect(cards()).toMatchObject([{ tasks: [], schedule: { title: "حدّث المكتبات", time: "09:05", engine: "claude-code", approvalMode: "ask" } }]);
    expect(changed).toBe(1);
  });

  it("الموافقات ما تتعدّى موافقات المحادثة، وأقصاها «وصول جزئي»", async () => {
    for (const [mode, want] of [["ask", "ask"], ["partial", "partial"], ["full", "partial"]] as const) await call(open({ mode }), "schedule_task", { title: `t-${mode}`, time: "10:00", approvalMode: "full" }).then(() => expect(readSchedules(scope()).at(-1)).toMatchObject({ title: `t-${mode}`, approvalMode: want }));
  });

  it("أيام ومحرّك محددين، والمحرّك غير الجاهز يترفض", async () => {
    const s = open({ ready: ["claude-code", "codex"], model: "claude-haiku-5-5" });
    expect((await call(s, "schedule_task", { title: "Links", time: "21:30", days: ["Thursday", "sunday", "sunday"], engine: "codex", catch_up: true })).text).toContain("sunday, thursday at 21:30");
    const [saved] = readSchedules(scope());
    expect(saved).toMatchObject({ days: [0, 4], engine: "codex", catchUp: true, lang: "en" });
    expect(saved!.model).toBeUndefined();
    expect((await call(s, "schedule_task", { title: "x", time: "21:30", engine: "opencode" })).text).toContain("Ready: claude-code, codex");
    expect((await call(s, "schedule_task", { title: "links", time: "21:30", days: ["sunday", "thursday"] })).text).toContain("nothing was added");
    expect(readSchedules(scope())).toHaveLength(1);
  });

  it("وقت أو يوم غلط يترفض", async () => {
    const s = open();
    for (const a of [{ title: "x" }, { title: "x", time: "24:00" }, { title: "x", time: "9am" }, { title: "", time: "09:00" }, { title: "x", time: "09:00", days: ["someday"] }, { title: "x", time: "09:00", days: "sunday" }]) expect((await call(s, "schedule_task", a)).isError, JSON.stringify(a)).toBe(true);
    expect(readSchedules(scope())).toEqual([]);
  });

  it("محادثة بدأتها جدولة ما تضيف جدولة ثانية", async () => {
    const s = open();
    const [t] = addTasks(scope(), dir, [{ title: "nightly" }], undefined, "sched-1");
    updateTask(scope(), dir, t!.id, { sessionId: s.id });
    expect((await call(s, "schedule_task", { title: "x", time: "09:00" })).text).toContain("started by a schedule");
    expect(readSchedules(scope())).toEqual([]);
    expect((await call(s, "add_tasks", { tasks: [{ title: "follow-up" }] })).isError).toBe(false);
  });
});

it("المحادثة السريعة بدون مشروع: مهامها ومواعيدها في لوحة «عام»", async () => {
  const names = (s: Session) => seeworkToolsFor(s)!.tools.map((t) => t.name);
  expect(names(open())).toEqual(expect.arrayContaining(["add_tasks", "schedule_task", "set_reminder"]));
  const quick = open({ scratch: true });
  expect(names(quick)).toEqual(expect.arrayContaining(["add_tasks", "schedule_task"]));
  expect((await call(quick, "add_tasks", { tasks: [{ title: "زر بطان" }] })).text).toContain("general board");
  expect((await call(quick, "schedule_task", { title: "Water the plants", time: "09:00" })).isError).toBe(false);
  expect(readTasks("general").map((t) => t.title)).toEqual(["زر بطان"]);
  expect(readSchedules("general").map((x) => x.title)).toEqual(["Water the plants"]);
  expect(readTasks(scope())).toEqual([]);
});
