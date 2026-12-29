import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppControlAction, ApprovalMode, ServerEvent } from "@seework/shared";
import type { AppDeps } from "../src/agentApp.js";
import { DelegationLock } from "../src/delegationLock.js";
import { callSeeWorkTool, seeworkToolsFor } from "../src/seeworkTools.js";
import { memoryScope } from "../src/projectMemory.js";
import { readSchedules, saveSchedule } from "../src/schedules.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { addTasks, readTasks } from "../src/tasks.js";
import { FakeAdapter } from "./fake-adapter.js";

let root: string;
let events: ServerEvent[];
let actions: AppControlAction[];
let windowOpen: boolean;
let prefs: { app: boolean; listProjects: boolean };
const sessions: Session[] = [];
const app = {
  window: (a: AppControlAction) => (actions.push(a), windowOpen),
  startTask: vi.fn<AppDeps["startTask"]>(async () => "started-session"),
  startChat: vi.fn<AppDeps["startChat"]>(async () => "new-session-id"),
  removeChat: vi.fn<AppDeps["removeChat"]>(async () => 0),
  taskDone: vi.fn<AppDeps["taskDone"]>(),
  setPreference: vi.fn(),
};

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "seework-app-"));
  process.env.SEEWORK_DATA_DIR = path.join(root, "data");
  events = [];
  actions = [];
  windowOpen = true;
  prefs = { app: true, listProjects: true };
  for (const f of [app.startTask, app.startChat, app.removeChat, app.taskDone, app.setPreference]) f.mockClear();
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  delete process.env.SEEWORK_DATA_DIR;
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const folder = (name: string) => path.join(root, name);
function open(name: string, o: { mode?: ApprovalMode; scratch?: boolean } = {}) {
  mkdirSync(folder(name), { recursive: true });
  const s = new Session(folder(name), (e) => events.push(e), "claude-code", new FakeAdapter(), {
    store: new SessionStore(path.join(root, "data", "sessions")),
    approvalMode: o.mode ?? "full",
    workspace: { mode: "direct", originalDir: folder(name), git: false, ...(o.scratch ? { scratch: true } : {}) },
    siblings: () => sessions,
    delegation: {
      lock: new DelegationLock(),
      prepare: async () => new FakeAdapter(),
      prefs: () => ({ allow: false, timeoutMin: 30, ...prefs }),
      busyElsewhere: () => undefined,
      readyEngines: () => [],
      app: app as AppDeps,
    },
  });
  sessions.push(s);
  return s;
}
const call = (s: Session, args: Record<string, unknown>) => callSeeWorkTool(s, "seework_app", args, new AbortController().signal);
const requests = () => events.flatMap((e) => (e.type === "tool-request" ? [e.request] : []));
/** يرد على البطاقة الجاية */
async function answer(s: Session, args: Record<string, unknown>, approve: boolean) {
  const before = requests().length;
  const done = call(s, args);
  await vi.waitFor(() => expect(requests().length).toBeGreaterThan(before));
  approve ? s.approve(requests().at(-1)!.id) : s.reject(requests().at(-1)!.id);
  return done;
}

it("تظهر في كل محادثة، وتختفي لو أطفاها المستخدم", () => {
  const has = (s: Session) => seeworkToolsFor(s)!.tools.some((t) => t.name === "seework_app");
  expect(has(open("quick", { scratch: true }))).toBe(true);
  prefs.app = false;
  expect(has(open("shop"))).toBe(false);
});

it("حذف مهمة: بطاقة حتى في الوصول الكامل، والرفض ما يحذف", async () => {
  const s = open("shop");
  const scope = memoryScope(folder("shop"));
  const [t] = addTasks(scope, folder("shop"), [{ title: "Fix cart" }]);
  const args = { action: "delete_task", id: t!.id.slice(0, 8) };
  expect((await answer(s, args, false)).isError).toBe(true);
  expect(readTasks(scope)).toHaveLength(1);
  expect((await answer(s, args, true)).text).toContain("Deleted");
  expect(readTasks(scope)).toEqual([]);
});

it("بطاقة الحذف ما تنقبل لحالها لو صار الوضع وصول كامل وهي مفتوحة", async () => {
  const s = open("shop", { mode: "partial" });
  const [t] = addTasks("general", folder("general"), [{ title: "x" }]);
  const done = call(s, { action: "delete_task", id: t!.id });
  await vi.waitFor(() => expect(requests()).toHaveLength(1));
  s.setApprovalMode("full");
  await new Promise((r) => setTimeout(r, 50));
  expect(readTasks("general")).toHaveLength(1);
  s.reject(requests()[0]!.id);
  expect((await done).isError).toBe(true);
});

it("يعدّل وينهي ويبدأ مهام أي لوحة", async () => {
  const s = open("quick", { scratch: true });
  open("shop");
  const scope = memoryScope(folder("shop"));
  const [t] = addTasks(scope, folder("shop"), [{ title: "Fix cart" }]);
  expect((await call(s, { action: "list_tasks", project: "all" })).text).toContain(`${t!.id.slice(0, 8)} "Fix cart"`);
  await call(s, { action: "edit_task", id: t!.id, title: "Fix the cart" });
  await call(s, { action: "complete_task", id: t!.id });
  expect(readTasks(scope)[0]).toMatchObject({ title: "Fix the cart", doneAt: expect.any(Number) });
  expect(app.taskDone).toHaveBeenCalledWith(expect.objectContaining({ scope }), t!.id);
  await call(s, { action: "start_task", id: t!.id });
  // ما ياخذ الوصول الكامل من المحادثة اللي طلبت
  expect(app.startTask).toHaveBeenCalledWith(expect.objectContaining({ scope }), t!.id, expect.objectContaining({ approvalMode: "partial" }));
});

it("يوقف الموعد ويكمّله بدون ما يغيّر باقي إعداداته", async () => {
  const s = open("shop");
  const scope = memoryScope(folder("shop"));
  const saved = saveSchedule(scope, folder("shop"), { title: "Report", engine: "claude-code", approvalMode: "partial", lang: "en", time: "09:00", days: [1, 3] }).at(-1)!;
  await call(s, { action: "pause_schedule", id: saved.id });
  expect(readSchedules(scope)[0]).toMatchObject({ paused: true, days: [1, 3], time: "09:00" });
  await call(s, { action: "resume_schedule", id: saved.id });
  expect(readSchedules(scope)[0]!.paused).toBeUndefined();
});

it("يضيف مشروع في مجلد جديد، ويرفض القرص كامل ومجلد بيانات SeeWork", async () => {
  const s = open("quick", { scratch: true });
  const dir = folder("my-site");
  expect((await call(s, { action: "add_project", folder: dir })).isError).toBe(false);
  expect(existsSync(dir)).toBe(true);
  expect(app.startChat).toHaveBeenCalledWith(expect.objectContaining({ dir, approvalMode: "partial" }));
  for (const bad of [path.parse(root).root, path.join(root, "data", "x"), "my-site"]) expect((await call(s, { action: "add_project", folder: bad })).isError).toBe(true);
  expect(existsSync(path.join(root, "data", "x"))).toBe(false);
});

it("الأسماء والتثبيت والإزالة والصفحات تطبّقها النافذة، وبدون نافذة يقول ما انطبق", async () => {
  const s = open("shop");
  await call(s, { action: "rename_project", project: "shop", name: "  متجري\n " });
  await call(s, { action: "remove_project" });
  await call(s, { action: "pin_chat", id: "this" });
  await call(s, { action: "open_page", page: "tasks" });
  await call(s, { action: "change_setting", setting: "theme", value: "dark" });
  expect(actions).toEqual([
    { kind: "project", dir: folder("shop"), name: "متجري" },
    { kind: "hide-project", dir: folder("shop"), chats: [s.id] },
    { kind: "chat", id: s.id, pinned: true },
    { kind: "page", page: "tasks" },
    { kind: "theme", theme: "dark" },
  ]);
  windowOpen = false;
  expect((await call(s, { action: "open_page", page: "tasks" })).isError).toBe(true);
});

it("حذف محادثة فيها شغل ما اندمج يسأل مرتين، وما يحذف نفسه", async () => {
  const s = open("shop");
  const o = open("blog");
  expect((await call(s, { action: "delete_chat", id: s.id })).isError).toBe(true);
  app.removeChat.mockResolvedValueOnce(3).mockResolvedValueOnce(0);
  const done = call(s, { action: "delete_chat", id: o.id });
  await vi.waitFor(() => expect(requests()).toHaveLength(1));
  s.approve(requests()[0]!.id);
  await vi.waitFor(() => expect(requests()).toHaveLength(2));
  expect(requests()[1]!.input).toMatchObject({ files: 3 });
  s.approve(requests()[1]!.id);
  expect((await done).isError).toBe(false);
  expect(app.removeChat).toHaveBeenLastCalledWith(o, 3);
});

it("إعدادات الصلاحيات ممنوعة، والمشاريع الثانية ما تبان لو المستخدم مطفّي قائمتها", async () => {
  const s = open("shop");
  open("secret-client");
  for (const setting of ["approval_mode", "agentApp", "allowAgentDelegation"]) expect((await call(s, { action: "change_setting", setting, value: "on" })).isError).toBe(true);
  expect(app.setPreference).not.toHaveBeenCalled();
  prefs.listProjects = false;
  for (const a of [{ action: "list_chats" }, { action: "list_tasks", project: "secret-client" }, { action: "list_tasks", project: "all" }]) expect((await call(s, a)).text.replace(/matches "[^"]*"/, "")).not.toContain("secret-client");
});
