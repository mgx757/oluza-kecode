import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PendingPlan, ProjectTask, SessionInfo, TaskSchedule } from "@seework/shared";
import { PlanCard } from "../src/PlanCard";
import { linkTargets, TasksPanel, taskSessions, taskStart, taskStatus } from "../src/Tasks";
import { limitsText } from "../src/seework/limits";
import { SwTasks, taskMenu } from "../src/seework/TasksPage";
import { AttemptCompare, attemptFiles, leftoverAttempts } from "../src/seework/AttemptCompare";
import { reducer } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const sess = (id: string, extra: Partial<SessionInfo> = {}) => ({ id, status: "idle", ...extra }) as SessionInfo;
const task = (id: string, extra: Partial<ProjectTask> = {}): ProjectTask => ({ id, title: `task ${id}`, createdAt: 1, ...extra });

describe("لوحة مهام المشروع في الواجهة", () => {
  it("الحالة تنحسب من الجلسة المربوطة: ما بدأت، شغّالة، تنتظرك، تمت (يدوياً أو بعد الدمج)", () => {
    const sessions = {
      r: sess("r", { status: "running" }),
      a: sess("a", { status: "awaiting-approval" }),
      i: sess("i"),
      m: sess("m", { workspace: { state: "merged" } as SessionInfo["workspace"] }),
    };
    expect(taskStatus(task("1"), sessions)).toBe("todo");
    expect(taskStatus(task("2", { sessionId: "gone" }), sessions)).toBe("todo");
    expect(taskStatus(task("3", { sessionId: "r" }), sessions)).toBe("running");
    expect(taskStatus(task("4", { sessionId: "a" }), sessions)).toBe("waiting");
    expect(taskStatus(task("5", { sessionId: "i" }), sessions)).toBe("waiting");
    expect(taskStatus(task("6", { sessionId: "m" }), sessions)).toBe("done");
    expect(taskStatus(task("7", { sessionId: "r", doneAt: 2 }), sessions)).toBe("done");
  });

  it("حدث tasks ما يدخل المحادثة، وبدء المهمة بلغة الواجهة", () => {
    const state = { sessions: {}, feeds: {}, lost: {}, loaded: {} };
    expect(reducer(state, { type: "event", event: { type: "tasks", sessionId: "s", scope: "x", dir: "/p", tasks: [] } })).toBe(state);
    stubLang("en");
    expect(taskStart(task("1"))).toEqual({ id: "1", lang: "en" });
    stubLang("ar");
    expect(taskStart(task("1"))).toEqual({ id: "1", lang: "ar" });
  });

  it("اللوحة: العدّاد والحالات، «افتح الجلسة» للمربوطة و«ابدأ» لغيرها، وإضافة مهمة", () => {
    stubLang("en");
    const tasks = { dir: "/p", at: 1, tasks: [task("1", { title: "Add the button", detail: "in the header" }), task("2", { sessionId: "r" }), task("3", { doneAt: 5 })] };
    const props = { sessionId: "s", tasks, sessions: { r: sess("r", { status: "running" }) }, disabled: null, send: () => true, onStart: () => {}, onOpenSession: () => {}, onClose: () => {} };
    const html = renderToStaticMarkup(createElement(TasksPanel, props));
    for (const t of ["Tasks · 1/3", "Add the button", "in the header", "To do", "Running", "Done", "Open session", "Start session", "New task", "Delete task: task 3"]) expect(html).toContain(t);
    // المهمة اللي تمت بدون جلسة ما لها زر بدء
    expect(html.match(/Start session/g)).toHaveLength(1);
    const off = renderToStaticMarkup(createElement(TasksPanel, { ...props, disabled: "Offline" }));
    expect(off).toContain("Offline");
    expect(off).toMatch(/<button type="button" class="btn primary small" disabled=""/);
    stubLang("ar");
    const empty = renderToStaticMarkup(createElement(TasksPanel, { ...props, tasks: { dir: "/p", at: 1, tasks: [], error: "مرفوض" } }));
    expect(empty).toContain("لا توجد مهام بعد.");
    expect(empty).toContain("مرفوض");
    expect(renderToStaticMarkup(createElement(TasksPanel, { ...props, tasks: undefined }))).toContain("جارٍ التحميل…");
  });

  it("بطاقة الخطة: زر «قسّمها لمهام» يظهر للمشاريع بس", () => {
    stubLang("en");
    const plan = { id: "p", text: "1. a\n2. b" } as PendingPlan;
    const base = { plan, sessionId: "s", disabled: false, send: () => {} };
    expect(renderToStaticMarkup(createElement(PlanCard, { ...base, onSplit: () => {} }))).toContain("Split into tasks");
    expect(renderToStaticMarkup(createElement(PlanCard, base))).not.toContain("Split into tasks");
  });
});

describe("محاولات متوازية والتشغيل في الخلفية", () => {
  const sessions = {
    r: sess("r", { status: "running", engine: "codex" }),
    a: sess("a", { status: "awaiting-approval", engine: "claude-code" }),
    i: sess("i", { engine: "gemini" }),
    m: sess("m", { workspace: { state: "merged" } as SessionInfo["workspace"] }),
  };

  it("الحالة من كل المحاولات: شغّالة لو وحدة شغّالة، تمت لو وحدة اندمجت، والمحذوفة ما تنحسب", () => {
    expect(taskStatus(task("1", { sessionId: "i", attempts: ["i", "r"] }), sessions)).toBe("running");
    expect(taskStatus(task("2", { sessionId: "a", attempts: ["a", "m"] }), sessions)).toBe("done");
    expect(taskStatus(task("3", { sessionId: "gone", attempts: ["gone", "i"] }), sessions)).toBe("waiting");
    expect(taskStatus(task("4", { attempts: ["gone"] }), sessions)).toBe("todo");
    expect(taskSessions(task("5", { sessionId: "i", attempts: ["i", "gone", "r"] }), sessions).map((s) => s.id)).toEqual(["i", "r"]);
    // مهمة قديمة بدون attempts
    expect(taskSessions(task("6", { sessionId: "r" }), sessions).map((s) => s.id)).toEqual(["r"]);
    expect(taskStart(task("7"), true)).toMatchObject({ id: "7", attempt: true });
    expect(taskStart(task("7"))).not.toHaveProperty("attempt");
  });

  it("اللوحة: المحاولات تحت المهمة بمحرّكها، وأزرار الخلفية والتجربة بأكثر من محرّك", () => {
    stubLang("en");
    const base = { cwd: "D:/proj", workspace: { mode: "direct", originalDir: "D:/proj", git: true }, lastActivity: 1, createdAt: 1, title: "x" };
    const list = [
      sess("anchor", { ...base, engine: "claude-code" } as Partial<SessionInfo>),
      sess("r", { ...base, status: "running", engine: "codex" } as Partial<SessionInfo>),
      sess("a", { ...base, status: "awaiting-approval", engine: "claude-code" } as Partial<SessionInfo>),
    ];
    const html = renderToStaticMarkup(createElement(SwTasks, {
      sessions: list,
      lost: {},
      tasks: { scope: { dir: "D:/proj", at: 1, tasks: [task("t1", { title: "Fix login", sessionId: "r", attempts: ["r", "a"] }), task("t2", { title: "Add tests", createdAt: 2 })] } },
      connected: true,
      send: () => true,
      onOpenSession: () => {},
      onStartTask: () => {},
      readyEngines: ["claude-code", "codex"],
    }));
    expect(html).toContain('aria-label="Attempts"');
    expect(html).toContain('aria-label="Open the Codex attempt"');
    expect(html).toContain('aria-label="Open the Claude attempt"');
    // المهمة فيها محاولة تنتظر موافقة
    expect(html).toContain("Awaiting approval");
    expect(html).toContain('aria-label="Task options: Add tests"');
    const attempt = { engine: "codex" } as SessionInfo;
    const item = (attempts: number, column: "todo" | "progress" | "done" = "progress", remote = false) => taskMenu({ column, attempts: Array(attempts).fill(attempt), task: {} as ProjectTask }, remote);
    expect(item(0)).toEqual(expect.arrayContaining(["background", "engines"]));
    // المهمة الأولى بدأت: بدون «في الخلفية»، والتجربة باقية (محاولتين من 4)
    expect(item(2)).not.toContain("background");
    expect(item(2)).toContain("engines");
    expect(item(4)).not.toContain("engines");
    expect(item(0, "done")).toEqual(["done", "edit", "delete"]);
  });

  it("مهمة تنتظر ثانية: مين تقدر تنتظر، ووش يبان عليها", () => {
    stubLang("en");
    const after = (id: string, failed?: string) => ({ task: id, engine: "codex" as const, approvalMode: "partial" as const, lang: "en" as const, ...(failed ? { failed } : {}) });
    const a = task("a", { title: "First" });
    const b = task("b", { title: "Second", after: after("a") });
    const c = task("c", { title: "Third", after: after("b") });
    const d = task("d", { title: "Finished", doneAt: 1 });
    // «أ» ما تنتظر اللي ينتظرونها، وما أحد ينتظر مهمة خلصت
    expect(linkTargets(a, [a, b, c, d], {}).map((t) => t.id)).toEqual([]);
    expect(linkTargets(c, [a, b, c, d], {}).map((t) => t.id)).toEqual(["a", "b"]);
    const html = (tasks: ProjectTask[]) =>
      renderToStaticMarkup(createElement(SwTasks, {
        sessions: [sess("s", { cwd: "D:/proj", createdAt: 1, engine: "codex", workspace: { mode: "direct", originalDir: "D:/proj", git: true } } as Partial<SessionInfo>)],
        lost: {},
        tasks: { scope: { dir: "D:/proj", at: 1, tasks } } as never,
        connected: true,
        send: () => true,
        onOpenSession: () => {},
        onStartTask: () => {},
        readyEngines: ["codex"],
      }));
    const linked = html([a, b]);
    expect(linked.replace(/[\u2068\u2069]/g, "")).toContain("Starts after “First” · Codex");
    expect(linked).toContain('aria-label="Remove link: Second"');
    expect(taskMenu({ column: "todo", attempts: [], task: a }, false)).toContain("link");
    expect(taskMenu({ column: "todo", attempts: [], task: b }, false)).not.toContain("link");
    expect(html([{ ...a, doneAt: 1 }, b])).toContain("The task before it is finished");
    expect(html([{ ...a, doneAt: 1 }, { ...b, after: after("a", "boom") }])).toContain("start on its own: boom");
  });
});

describe("مقارنة المحاولات", () => {
  const usage = (cost?: number) => ({ inputTokens: 1000, outputTokens: 234, cacheReadTokens: 0, cacheCreationTokens: 0, ...(cost !== undefined ? { costUsd: cost } : {}) });
  const ws = (state: "active" | "merged" = "active") => ({ mode: "worktree", originalDir: "D:/proj", git: true, state, worktreePath: "x", branch: "seework/x" }) as SessionInfo["workspace"];
  const file = (p: string, before: string, after: string) => ({ path: p, status: before ? "modified" : "added", before, after }) as const;

  it("attemptFiles: عدد الأسطر لكل ملف، والملف الثنائي صفر، وبدون تغييرات = لسا ما وصلت", () => {
    expect(attemptFiles(undefined)).toBeUndefined();
    const out = attemptFiles({ at: 1, files: [file("a.ts", "x\ny\n", "x\nz\nw\n"), { path: "img.png", status: "added", before: "", after: "", binary: true }] })!;
    expect(out[0]).toMatchObject({ path: "a.ts", added: 2, removed: 1 });
    expect(out[1]).toMatchObject({ path: "img.png", added: 0, removed: 0 });
  });

  it("عمود لكل محاولة: الحالة والفحوص والتكلفة والملفات (مع «هنا بس»)، ودمج للنسخة الشغّالة فقط", () => {
    stubLang("en");
    const a = sess("a", { engine: "claude-code", model: "opus", workspace: ws(), usage: usage(0.42), workMs: 95_000, lastChecks: { ok: true, failed: 0, total: 2, at: 1 } } as Partial<SessionInfo>);
    const b = sess("b", { engine: "codex", status: "running", workspace: ws(), usage: usage(), lastChecks: { ok: false, failed: 1, total: 2, at: 1 } } as Partial<SessionInfo>);
    const c = sess("c", { engine: "gemini", workspace: ws("merged"), usage: usage() } as Partial<SessionInfo>);
    const html = renderToStaticMarkup(createElement(AttemptCompare, {
      task: task("t", { title: "Fix login" }),
      attempts: [a, b, c],
      changes: { a: { at: 1, files: [file("src/login.ts", "a\n", "b\n"), file("src/new.ts", "", "x\ny\n")] }, b: { at: 1, files: [file("src/login.ts", "a\n", "c\n")] } },
      send: () => true,
      onOpen: () => {},
      onMerge: () => {},
      onClose: () => {},
    }));
    expect(html).toContain("Compare attempts: Fix login");
    expect(html).toContain('aria-label="Claude attempt"');
    expect(html).toContain('aria-label="Codex attempt"');
    expect(html).toContain("Checks passed");
    expect(html).toContain("1 of 2 failed");
    expect(html).toContain("Not run");
    expect(html).toContain("$0.42");
    // وقت الشغل: للي خلصت بس، والمحاولات القديمة بدون وقت محفوظ شرطة
    expect(html.match(/Work time<\/dt><dd[^>]*>([^<]*)</g)?.map((x) => x.replace(/.*>([^<]*)<$/, "$1"))).toEqual(["1:35", "…", "—"]);
    expect(html).toContain("1,234");
    expect(html).toContain("Merged");
    // new.ts بمحاولة وحدة بس، وlogin.ts بالثنتين
    expect(html.match(/Only here/g)).toHaveLength(1);
    // الدمج: Claude جاهز، Codex شغّال (معطّل)، والمدموجة بدون زر
    const mergeBtn = (engine: string) => html.match(new RegExp(`<button[^>]*aria-label="Save and merge the ${engine} attempt"[^>]*>`))?.[0] ?? "";
    expect(mergeBtn("Claude")).not.toContain('disabled=""');
    expect(mergeBtn("Codex")).toContain('disabled=""');
    // كل ملف نصي زر يفتح فرقه، والثنائي معطّل
    expect(html).toContain('aria-label="Show the diff of src/new.ts"');
    // Gemini اندمجت: شريط التنظيف يعدّ Claude بس (Codex شغّالة فتنستثنى)
    expect(html).toContain("The Gemini attempt was merged. 1 attempt is left over.");
    expect(html).toContain("Delete the leftover attempt");
    // المدموجة ما لها نسخة: شرطة بدل «…» للأبد
    expect(html).toMatch(/aria-label="Gemini attempt"[\s\S]*?Changed files<\/dt><dd[^>]*><span[^>]*>—<\/span>/);
    expect(html).not.toContain("Save and merge the Gemini attempt");
  });
});

describe("تنظيف المحاولات بعد الدمج", () => {
  const ws = (state: "active" | "merged" = "active") => ({ mode: "worktree", originalDir: "D:/proj", git: true, state }) as SessionInfo["workspace"];
  it("بعد دمج محاولة: الباقي الجاهز للحذف (مو الشغّالة ولا اللي عليها عملية)، وقبل الدمج ولا شي", () => {
    const a = sess("a", { workspace: ws() });
    const b = sess("b", { workspace: ws(), status: "running" });
    const c = sess("c", { workspace: ws(), workspaceOp: "deleting" });
    const m = sess("m", { workspace: ws("merged") });
    expect(leftoverAttempts([a, b, c])).toEqual([]);
    expect(leftoverAttempts([a, b, c, m]).map((s) => s.id)).toEqual(["a"]);
  });

  it("المهام المجدولة: الموعد والمحرّك ونتيجة آخر مرة، وما تنعرض بدون جدولة", () => {
    stubLang("en");
    const sched = (id: string, extra: Partial<TaskSchedule> = {}): TaskSchedule => ({ id, title: `sched ${id}`, engine: "codex", approvalMode: "partial", lang: "en", time: "02:00", days: [0, 1, 2, 3, 4, 5, 6], createdAt: 1, ...extra });
    const html = (schedules: TaskSchedule[], error?: string) =>
      renderToStaticMarkup(createElement(SwTasks, {
        sessions: [sess("s", { cwd: "D:/proj", createdAt: 1, engine: "codex", workspace: { mode: "direct", originalDir: "D:/proj", git: true } } as Partial<SessionInfo>)],
        lost: {},
        tasks: {},
        schedules: { scope: { dir: "D:/proj", schedules, ...(error ? { error } : {}) } },
        connected: true,
        send: () => true,
        onOpenSession: () => {},
        onStartTask: () => {},
        readyEngines: ["codex"],
      }));
    const none = html([]);
    expect(none).toContain('aria-label="New reminder or scheduled task"');
    expect(none).not.toContain("Scheduled tasks");
    const at = new Date(2026, 11, 23, 2, 0).getTime();
    const page = html([
      sched("a", { next: at, last: { at, result: "started", sessionId: "s" } }),
      sched("b", { days: [1, 5], paused: true, last: { at, result: "failed", message: "boom" } }),
      sched("c", { last: { at, result: "skipped", sessionId: "s" } }),
      sched("d", { last: { at, result: "missed" } }),
    ]);
    expect(page).toContain("Every day");
    expect(page).toContain("Mon, Fri");
    expect(page).toMatch(/Next: Wed[^<]*02:00/);
    expect(page).toContain('aria-label="Resume schedule: sched b"');
    expect(page).toMatch(/start \([^)]*\): boom/);
    expect(page).toContain("waiting for your review");
    expect(page).toContain("running.");
    expect(page.match(/Open chat/g)).toHaveLength(2);
    expect(html([], "boom")).toContain("boom");
  });
});

describe("سقف المهمة", () => {
  const page = (tasks: ProjectTask[], sessions: SessionInfo[] = []) =>
    renderToStaticMarkup(createElement(SwTasks, {
      sessions: [sess("s", { cwd: "D:/proj", createdAt: 1, engine: "codex", workspace: { mode: "direct", originalDir: "D:/proj", git: true } as SessionInfo["workspace"] }), ...sessions],
      lost: {},
      tasks: { scope: { dir: "D:/proj", tasks, at: 1 } },
      connected: true,
      send: () => true,
      onOpenSession: () => {},
      onStartTask: () => {},
      readyEngines: ["codex"],
    }));

  it("النص: كل حد لحاله، وبدون حدود ما ينعرض شي", () => {
    stubLang("en");
    const plain = (s: string | null) => s?.replace(/[\u2068\u2069]/g, "");
    expect(plain(limitsText({ costUsd: 2.5, minutes: 30 }))).toBe("$2.5 · 30 min");
    expect(plain(limitsText({ minutes: 5 }))).toBe("5 min");
    expect(limitsText({})).toBeNull();
    expect(limitsText(undefined)).toBeNull();
  });

  it("اللوحة: زر السقف وقيمته، والمهمة اللي وقفت عنده تبيّن، والخالصة بدونه", () => {
    stubLang("en");
    const html = page([task("1", { limits: { minutes: 30 } })]);
    // السقف من الكمبيوتر بس
    expect(taskMenu({ column: "todo", attempts: [], task: task("1") }, false)).toContain("limit");
    expect(taskMenu({ column: "todo", attempts: [], task: task("1") }, true)).not.toContain("limit");
    expect(html).toContain("Limit: 30 min");
    expect(page([task("1")])).not.toContain("Limit:");
    const stopped = page([task("1", { sessionId: "r", limits: { costUsd: 1 } })], [sess("r", { cwd: "D:/proj", createdAt: 2, engine: "codex", limitHit: "cost", workspace: { mode: "direct", originalDir: "D:/proj", git: true } as SessionInfo["workspace"] })]);
    expect(stopped).toContain("Stopped: reached the cost limit");
    const done = page([task("1", { doneAt: 5, limits: { minutes: 30 } })]);
    expect(done).not.toContain("Limit: 30 min");
  });

  it("من الجوال ما يطلع زر السقف، والقيمة تبقى ظاهرة", () => {
    stubLang("en");
    vi.stubGlobal("window", { location: { protocol: "https:" } });
    const html = page([task("1", { limits: { minutes: 30 } })]);
    expect(html).not.toContain("Cost and time limit: task 1");
    expect(html).toContain("Limit: 30 min");
  });
});
