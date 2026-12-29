import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionStatus } from "@seework/shared";
import { DelegationLock } from "../src/delegationLock.js";
import { callSeeWorkTool, seeworkToolsFor } from "../src/seeworkTools.js";
import { memoryScope } from "../src/projectMemory.js";
import { PreferencesStore } from "../src/preferences.js";
import { Session } from "../src/session.js";
import { SessionStore } from "../src/store.js";
import { addTasks, updateTask } from "../src/tasks.js";
import { FakeAdapter } from "./fake-adapter.js";

let root: string;
let listProjects: boolean;
const sessions: Session[] = [];

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "seework-list-projects-"));
  process.env.SEEWORK_DATA_DIR = path.join(root, "data");
  listProjects = true;
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  delete process.env.SEEWORK_DATA_DIR;
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const folder = (name: string) => {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  return dir;
};

function open(dir: string, o: { status?: SessionStatus; at?: number; scratch?: boolean; worktree?: string } = {}) {
  const s = new Session(o.worktree ?? dir, () => {}, "claude-code", new FakeAdapter(), {
    store: new SessionStore(path.join(root, "data", "sessions")),
    approvalMode: "partial",
    workspace: { mode: "direct", originalDir: dir, git: false, ...(o.scratch ? { scratch: true } : {}) },
    siblings: () => sessions,
    delegation: {
      lock: new DelegationLock(),
      prepare: async () => new FakeAdapter(),
      prefs: () => ({ allow: false, timeoutMin: 30, listProjects }),
      busyElsewhere: () => undefined,
      readyEngines: () => [],
    },
  });
  if (o.status) s.status = o.status;
  if (o.at) s.lastActivity = o.at;
  sessions.push(s);
  return s;
}
const call = (s: Session, args: unknown = {}) => callSeeWorkTool(s, "list_projects", args, new AbortController().signal);
const names = (s: Session) => seeworkToolsFor(s)!.tools.map((t) => t.name);

describe("list_projects", () => {
  it("المشاريع الأحدث أولاً، وعدد المحادثات وحالاتها، بدون المحادثات السريعة والمقفلة", async () => {
    const shop = folder("shop");
    const blog = folder("blog");
    const at = new Date(2026, 0, 2, 3, 4).getTime();
    // المحادثة نفسها شغّالة وقت الاستدعاء، وما تنحسب «working»
    const s = open(shop, { at, status: "running" });
    open(shop, { status: "running", at: at - 1000 });
    // نسخة مستقلة: تنحسب على المجلد الأصلي
    open(shop, { status: "awaiting-approval", at: at - 2000, worktree: folder("copies/shop-1") });
    open(blog, { at: at + 60_000 });
    open(folder("quick"), { scratch: true, at: at + 90_000 });
    await open(folder("gone"), { at: at + 90_000 }).close();

    const r = await call(s);
    expect(r.isError).toBe(false);
    expect(r.text).toBe([
      "2 projects, most recent first:",
      "- blog",
      `  folder: ${blog}`,
      "  last activity: 2026-01-02 03:05; 1 chat",
      "- shop (this chat's project)",
      `  folder: ${shop}`,
      "  last activity: 2026-01-02 03:04; 3 chats (1 working, 1 waiting for the user)",
    ].join("\n"));
  });

  it("المهام المفتوحة بعناوينها بس: بدون المنتهية ولا التفاصيل، والأسرار محجوبة", async () => {
    const dir = folder("shop");
    const s = open(dir);
    const scope = memoryScope(dir);
    const key = `ghp_${"a1B2".repeat(9)}`;
    const tasks = addTasks(scope, dir, [{ title: "Fix the cart", detail: "private detail" }, { title: "Old one" }, { title: `Rotate ${key}` }]);
    const id = (title: string) => tasks.find((t) => t.title.startsWith(title))!.id;
    updateTask(scope, dir, id("Fix"), { sessionId: s.id });
    updateTask(scope, dir, id("Old"), { done: true });
    const { text } = await call(s);
    expect(text).toContain("  2 open tasks:");
    expect(text).toContain("    - Fix the cart (started)");
    expect(text).toMatch(/ {4}- Rotate .*\(not started\)/);
    for (const hidden of ["Old one", "private detail", key]) expect(text).not.toContain(hidden);
  });

  it("البحث بالاسم أو المسار، والقوائم الطويلة تنقص", async () => {
    const s = open(folder("shop"), { at: 5000 });
    for (let i = 0; i < 41; i++) open(folder(`many/p${i}`), { at: 10_000 + i });
    const all = (await call(s)).text;
    expect(all).toContain("42 projects, most recent first:");
    expect(all).toContain("2 older ones not shown; use query to find them.");
    expect(all).not.toContain("- shop");
    const one = (await call(s, { query: " SHOP " })).text;
    expect(one).toContain("1 of 42 projects match");
    expect(one).toContain("- shop (this chat's project)");
    expect((await call(s, { query: "zzz" })).text).toBe("No projects match (42 in total).");

    const dir = folder("shop");
    addTasks(memoryScope(dir), dir, Array.from({ length: 12 }, (_, i) => ({ title: `Task ${i}` })));
    expect((await call(s, { query: "shop" })).text).toContain("    - and 2 more");
  });

  it("من محادثة سريعة تشتغل، وبدون مشاريع تقول كذا", async () => {
    const quick = open(folder("quick"), { scratch: true });
    expect(names(quick)).toContain("list_projects");
    expect((await call(quick)).text).toBe("The user has no projects in SeeWork yet.");
    open(folder("shop"));
    const { text } = await call(quick);
    expect(text).toContain("1 project, most recent first:");
    expect(text).not.toContain("this chat's project");
  });

  it("الإطفاء يمنعها فوراً حتى لو المحرّك شغّال، وما تنعرض في التخطيط", async () => {
    const s = open(folder("shop"));
    expect(names(s)).toContain("list_projects");
    listProjects = false;
    expect(names(s)).not.toContain("list_projects");
    expect(await call(s)).toMatchObject({ isError: true, text: expect.stringContaining("Unknown or unavailable") });
    listProjects = true;
    s.planning = true;
    expect((await call(s)).isError).toBe(true);
  });

  it("الإعداد: مفعّل من البداية حتى مع ملف قديم، وينحفظ إطفاؤه", () => {
    const file = path.join(folder("prefs"), "preferences.json");
    expect(new PreferencesStore(file).get().agentListsProjects).toBe(true);
    writeFileSync(file, JSON.stringify({ v: 1, handoff: false }));
    const store = new PreferencesStore(file);
    expect(store.get()).toMatchObject({ handoff: false, agentListsProjects: true });
    store.set("agentListsProjects", false);
    expect(() => store.set("agentListsProjects", "yes")).toThrow();
    expect(new PreferencesStore(file).get().agentListsProjects).toBe(false);
  });
});
