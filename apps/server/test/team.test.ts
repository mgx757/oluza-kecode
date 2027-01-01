import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { dropStep, orderTeam, sharedFile, WS_PROTOCOL, WS_TOKEN_PREFIX, type ClientCommand, type Engine, type ServerEvent, type SessionInfo, type TeamStep } from "@seework/shared";
import { Logger, setLogger } from "../src/log.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { addTeam, deleteTask, followersOf, linkTask, readTasks, releaseWaits, taskPrompt } from "../src/tasks.js";
import { cleanSteps, parsePlan, supervisorPrompt } from "../src/team.js";
import { FakeAdapter } from "./fake-adapter.js";

const step = (title: string, files: string[], after: number[] = [], role: TeamStep["role"] = "build"): TeamStep => ({ title, role, files, after });

describe("ترتيب خطوات الفريق", () => {
  it("المكان المشترك: ملف أو مجلد فوقه، بأي شكل مسار، والمراجعة ما تتعارض", () => {
    const f = (a: string[], b: string[]) => sharedFile(step("a", a), step("b", b));
    expect(f(["src/a.ts"], ["src/b.ts"])).toBeNull();
    expect(f(["src/auth/"], ["./src/Auth/login.ts"])).toBe("./src/Auth/login.ts");
    expect(f(["src/auth/**"], ["src\\auth"])).not.toBeNull();
    // بداية الاسم ما تكفي
    expect(f(["src/auth"], ["src/authors.ts"])).toBeNull();
    // ما نعرف وش تعدّل: نفترض كل شي
    expect(f([], ["src/a.ts"])).toBe("src/a.ts");
    expect(f([], [])).toBe("");
    expect(sharedFile(step("a", ["x"]), step("b", [], [], "review"))).toBeNull();
  });

  it("خطوتان على نفس الملف ما تشتغلان مع بعض، والانتظار المكرر ينشال", () => {
    const [a, b, c, d] = orderTeam([step("A", ["src/a.ts"]), step("B", ["src/b.ts"]), step("C", ["src/a.ts", "src/b.ts"]), step("D", [], [0, 1, 2], "review")]);
    expect([a!.after, b!.after, c!.after, d!.after]).toEqual([[], [], [0, 1], [2]]);
    expect(c!.shared).toEqual([{ step: 0, file: "src/a.ts" }, { step: 1, file: "src/b.ts" }]);
    expect(a!.shared).toBeUndefined();
  });

  it("حذف خطوة: اللي بعدها ينتظر اللي قبلها، والانتظار بسبب ملفها يروح", () => {
    const steps = orderTeam([step("A", ["a"]), step("B", ["b"], [0]), step("C", ["c"], [1]), step("D", ["b"])]);
    expect(steps[3]!.after).toEqual([1]);
    const left = dropStep(steps, 1);
    expect(left.map((s) => [s.title, s.after])).toEqual([["A", []], ["C", [0]], ["D", []]]);
    // ج تطلب أ وب، وب تنتظر أ: انتظار أ مكرر فانشال، ولازم يرجع لو راح الوسيط
    const chain = orderTeam([step("A", ["a"]), step("B", ["a"]), step("C", ["c"], [0, 1])]);
    expect(chain[2]).toMatchObject({ after: [1], asked: [0, 1] });
    expect(dropStep(chain, 1).map((s) => [s.title, s.after])).toEqual([["A", []], ["C", [0]]]);
  });
});

describe("خطة المشرف", () => {
  it("تنقرأ من وسط الكلام، والأرقام تصير من صفر، والترتيب يتصلّح", () => {
    const plan = parsePlan('Sure {x}:\n```json\n{"steps":[{"title":"UI","role":"ui","files":["web/"],"after":[2]},{"title":"API","role":"nope","files":["../secret","C:/x","/etc","api/a.ts"],"criteria":["- works"]}],"note":" n "}\n```', "g");
    expect(plan).toEqual({ goal: "g", note: "n", steps: [
      { title: "API", role: "build", files: ["api/a.ts"], after: [], criteria: ["works"] },
      { title: "UI", role: "ui", files: ["web/"], after: [0] },
    ] });
  });

  it("الحلقة، وخطوة وحدة، والكثير، والرد غير المفهوم: سبب واضح", () => {
    const s = (after: number[]) => ({ title: "t", files: ["a"], after });
    expect(() => cleanSteps([s([2]), s([1])], 1)).toThrow(/بلا نهاية/);
    expect(() => cleanSteps([s([])], 1)).toThrow(/خطوتين/);
    expect(() => cleanSteps(Array.from({ length: 9 }, () => s([])), 1)).toThrow(/أقصى 8/);
    expect(() => cleanSteps([{ title: " " }, s([])], 1)).toThrow(/بدون عنوان/);
    for (const bad of ["", "no json", '{"steps": 3}']) expect(() => parsePlan(bad, "g"), bad).toThrow(/غير مفهومة/);
  });

  it("الهدف داخل إطاره والأسرار محجوبة", () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const p = supervisorPrompt(`Add login ${secret}`, "ar");
    expect(p).toContain("<goal>\nAdd login");
    expect(p).toContain("formal Arabic");
    expect(p).not.toContain(secret);
  });
});

describe("مهام الفريق في اللوحة", () => {
  const S = "team-scope";
  const D = "C:/p";
  const ids = () => readTasks(S).map((t) => t.id) as [string, string, string];
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "seework-team-board-"));
    process.env.SEEWORK_DATA_DIR = dir;
    addTeam(Array.from({ length: 3 }, () => ({ scope: S, dir: D })), "Goal", [step("A", ["a"]), step("B", ["b"]), step("C", ["c"], [0, 1], "test")].map((s) => ({ ...s, engine: "codex" as Engine })), "en");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("المنتظرة لمهمتين: تخلص وحدة فيبقى انتظار الثانية", () => {
    const [a, b, c] = ids();
    expect(readTasks(S)[2]!.after).toEqual({ task: a, also: [b], engine: "codex", approvalMode: "partial", lang: "en" });
    expect(followersOf(S, b).map((t) => t.id)).toEqual([c]);
    expect(releaseWaits(S, D, b, [c])![2]!.after).toEqual({ task: a, engine: "codex", approvalMode: "partial", lang: "en" });
    // آخر انتظار ما ينشال هنا: بدء المهمة هو اللي يشيله
    expect(releaseWaits(S, D, a, [c])).toBeNull();
    expect(followersOf(S, a).map((t) => t.id)).toEqual([c]);
  });

  it("حذف مهمة منتظَرة يبقي الانتظار الثاني، والحلقة عبر أي انتظار مرفوضة", () => {
    const [a, b, c] = ids();
    const none = { live: () => false, merged: () => false };
    expect(() => linkTask(S, D, b, { task: c, engine: "codex", approvalMode: "partial" }, none)).toThrow(/بلا نهاية/);
    expect(deleteTask(S, D, a).find((t) => t.id === c)!.after!.task).toBe(b);
    expect(deleteTask(S, D, b).find((t) => t.id === c)!.after).toBeUndefined();
  });

  it("الحلقة اللي تمر بلوحة مشروع ثاني مرفوضة، والحذف يبلّغ عن اللوحة الثانية", () => {
    const [one, two] = [{ scope: "one", dir: "C:/one" }, { scope: "two", dir: "C:/two" }];
    const plan = (title: string, after: number[]) => ({ ...step(title, [title], after), engine: "codex" as const });
    const { added } = addTeam([one, two, one, one], "g", [plan("A", []), plan("B", [0]), plan("C", [1]), plan("D", [])], "ar");
    const ask = { task: added[2]!.id, engine: "codex", approvalMode: "partial" };
    expect(() => linkTask("one", one.dir, added[0]!.id, ask, { live: () => false, merged: () => false })).toThrow(/بلا نهاية/);
    const changed: string[] = [];
    deleteTask("one", one.dir, added[0]!.id, (b) => changed.push(b.scope));
    expect(changed).toEqual(["two"]);
  });

  it("رسالة الوكيل فيها دوره وملفاته وباقي الفريق", () => {
    const p = taskPrompt(readTasks(S)[0]!, "en");
    expect(p).toContain("Your role in the team: build");
    expect(p).toContain("Edit only these places");
    expect(p).toContain("3. [test] C (c)");
  });
});

describe("الفريق عبر الخادم", () => {
  let dirs: string[];
  let proj: string;
  let h: ServerHandle;
  let ws: WebSocket;
  let got: ServerEvent[];
  let adapters: Array<FakeAdapter & { asked: Engine }>;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, stdio: "ignore" });
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const of = <T extends ServerEvent["type"]>(type: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === type);
  const sessions = () => [...new Map(of("session").map((e) => [e.session.id, e.session] as [string, SessionInfo])).values()];
  const tasks = () => of("tasks").at(-1)?.tasks ?? [];
  const plan = () => of("team-plan").at(-1);
  async function waitFor(cond: () => boolean) {
    const end = Date.now() + 20_000;
    while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(cond()).toBe(true);
  }
  beforeEach(async () => {
    dirs = ["data", "proj", "log"].map((n) => mkdtempSync(path.join(os.tmpdir(), `seework-team-${n}-`)));
    proj = dirs[1]!;
    process.env.SEEWORK_DATA_DIR = dirs[0];
    setLogger(new Logger({ dir: dirs[2]!, level: "debug", console: false }));
    git("init", "-q", "-b", "main");
    for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["core.autocrlf", "false"]] as const) git("config", k, v);
    writeFileSync(path.join(proj, "a.txt"), "1\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    adapters = [];
    got = [];
    h = await startServer({
      port: 0, host: "127.0.0.1", checkEngines: async () => [{ engine: "claude-code", state: "ready" }, { engine: "codex", state: "ready" }],
      createAdapter: (engine) => {
        const a = Object.assign(new FakeAdapter(), { asked: engine });
        adapters.push(a);
        return a;
      },
    });
    ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
    ws.on("message", (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.once("open", r));
    send({ type: "start-session", cwd: proj });
    await waitFor(() => adapters.length === 1 && sessions().length === 1);
  });
  afterEach(async () => {
    ws.terminate();
    await h.stop();
    await new Promise((r) => setTimeout(r, 100));
    setLogger(null);
    for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it("المشرف يقرأ فقط ويقترح، وما يبدأ شي قبل الموافقة، ثم المستقلة تبدأ والتابعة بعد آخر دمج", async () => {
    const root = sessions()[0]!.id;
    send({ type: "team-plan", sessionId: root, goal: "Add login", engine: "codex", model: "default", lang: "en" });
    await waitFor(() => adapters[1]?.sent.length === 1);
    expect(adapters[1]!.options.model).toBeUndefined();
    await waitFor(() => plan()?.running === true);
    expect(adapters[1]!.asked).toBe("codex");
    expect(adapters[1]!.options).toMatchObject({ planMode: true });
    send({ type: "team-plan", sessionId: root, goal: "Again", engine: "codex" });
    await waitFor(() => !!plan()?.error?.includes("يخطط"));
    adapters[1]!.host.onText('{"steps":[{"title":"API","role":"build","files":["api.txt"]},{"title":"UI","role":"ui","files":["ui.txt"]},{"title":"Check","role":"review","files":[],"after":[1,2]}],"note":""}');
    adapters[1]!.host.onTurnDone({ isError: false });
    await waitFor(() => !!plan()?.plan);
    expect(plan()!.running).toBe(false);
    expect(sessions()).toHaveLength(1);
    expect(tasks()).toHaveLength(0);
    // الخطة تبقى لو انقفلت النافذة
    send({ type: "get-tasks", sessionId: root });
    const n = of("team-plan").length;
    await waitFor(() => of("team-plan").length > n && !!plan()?.plan);

    const steps = plan()!.plan!.steps.map((s) => ({ ...s, engine: "codex" as const }));
    // موافقتان مع بعض (نافذتان): فريق واحد
    for (let i = 0; i < 2; i++) send({ type: "team-start", sessionId: root, goal: "Add login", steps, lang: "en" });
    await waitFor(() => tasks().filter((t) => t.sessionId).length === 2 && adapters.length === 4 && adapters.slice(2).every((a) => a.sent.length === 1));
    expect(plan()!.plan).toBeUndefined();
    expect(tasks()).toHaveLength(3);
    expect(of("team-plan").filter((e) => e.error?.includes("بدأ هذا الفريق"))).toHaveLength(1);
    const [api, ui, check] = tasks();
    expect(check!.after).toMatchObject({ task: api!.id, also: [ui!.id] });
    expect(check!.sessionId).toBeUndefined();
    const workers = [api!, ui!].map((t) => sessions().find((s) => s.id === t.sessionId)!);
    expect(new Set(workers.map((s) => s.cwd)).size).toBe(2);
    expect(workers.every((s) => s.workspace.mode === "worktree" && s.approvalMode === "partial")).toBe(true);

    send({ type: "update-task", sessionId: root, id: ui!.id, done: true });
    await waitFor(() => !tasks()[2]!.after?.also);
    await new Promise((r) => setTimeout(r, 300));
    expect(adapters).toHaveLength(4);
    send({ type: "update-task", sessionId: root, id: api!.id, done: true });
    await waitFor(() => adapters.length === 5 && adapters[4]!.sent.length === 1);
    expect(adapters[4]!.sent[0]).toContain("Do not edit any file");
    expect(of("error")).toEqual([]);
  }, 60_000);

  it("إيقاف التخطيط يقفل المشرف وما يترك خطة", async () => {
    const root = sessions()[0]!.id;
    send({ type: "team-plan", sessionId: root, goal: "Add login", engine: "codex" });
    await waitFor(() => adapters[1]?.sent.length === 1);
    send({ type: "team-plan-cancel", sessionId: root });
    await waitFor(() => plan()?.running === false);
    expect(plan()).not.toHaveProperty("plan");
    expect(plan()).not.toHaveProperty("error");
    expect(tasks()).toHaveLength(0);
  }, 30_000);
});
