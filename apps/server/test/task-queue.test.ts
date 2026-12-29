import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "@seework/shared";
import { boardAt } from "../src/taskBoards.js";
import { TaskQueue } from "../src/taskQueue.js";
import { addTasks, deleteTask, updateTask } from "../src/tasks.js";
import { removeLater } from "./removeLater.js";

let data: string;
const dir = path.resolve("/p/shop");
beforeEach(() => {
  data = mkdtempSync(path.join(os.tmpdir(), "seework-queue-"));
  process.env.SEEWORK_DATA_DIR = data;
});
afterEach(() => removeLater(data));

function setup(limit = 2) {
  const { scope } = boardAt(dir);
  const ids = addTasks(scope, dir, ["A", "B", "C", "D"].map((title) => ({ title }))).map((t) => t.id);
  const sessions = new Map<string, { id: string; engine: string; status: string; closed: boolean }>();
  const events: ServerEvent[] = [];
  let max = limit;
  let fail = "";
  const start = vi.fn(async (_ctx: unknown, cmd: { engine?: string; task?: { id: string } }) => {
    if (fail) throw new Error(fail);
    const id = `s-${cmd.task!.id}-${cmd.engine}`;
    sessions.set(id, { id, engine: cmd.engine!, status: "running", closed: false });
    updateTask(scope, dir, cmd.task!.id, { attempt: id });
    return id;
  });
  const q = new TaskQueue({ sessions, broadcast: (e: ServerEvent) => events.push(e) } as never, () => max, start as never);
  const run = (n: number, engine = "codex", attempt = false) => q.run({ type: "start-session", cwd: dir, engine: engine as "codex", task: { id: ids[n]!, ...(attempt ? { attempt } : {}) } });
  const started = () => start.mock.calls.map(([, c]) => `${"ABCD"[ids.indexOf(c.task!.id)]}:${c.engine}`);
  const waiting = () => q.list().map((x) => "ABCD"[ids.indexOf(x.id)]);
  return { q, run, started, waiting, sessions, events, scope, ids, setMax: (n: number) => { max = n; q.wake(); }, setFail: (m: string) => { fail = m; } };
}
const settle = () => new Promise((r) => setTimeout(r, 450));

describe("حد المهام على الوكيل الواحد", () => {
  it("الزايد ينتظر ويبدأ بالترتيب لما يفضى، وكل محرّك حسابه لحاله", async () => {
    const { q, run, started, waiting, sessions, events } = setup();
    expect(await run(0)).toMatch(/^s-/);
    await run(1);
    expect(await run(2)).toBeUndefined();
    await run(3, "codex", true);
    await run(3, "codex", true);
    expect(waiting()).toEqual(["C", "D"]);
    expect(events.at(-1)).toMatchObject({ type: "task-queue", waiting: [{ engine: "codex" }, { engine: "codex" }] });
    await run(3, "claude-code", true);
    expect(started()).toEqual(["A:codex", "B:codex", "D:claude-code"]);
    [...sessions.values()][0]!.status = "idle";
    q.wake();
    await settle();
    expect(started().at(-1)).toBe("C:codex");
    expect(waiting()).toEqual(["D"]);
    q.stop();
  });

  it("تنتظر موافقتك: ما تاخذ دور غيرها. وبدون حد كلها تبدأ", async () => {
    const { q, run, started, waiting, sessions, setMax } = setup(1);
    await run(0);
    await run(1);
    [...sessions.values()][0]!.status = "awaiting-approval";
    q.wake();
    await settle();
    expect(started()).toHaveLength(2);
    await run(2);
    await run(3);
    expect(waiting()).toEqual(["C", "D"]);
    setMax(0);
    await settle();
    expect(started()).toHaveLength(4);
    q.stop();
  });

  it("«ابدأ الحين» و«إلغاء»، والمحذوفة واللي بدأها المستخدم بيده ما تبدأ", async () => {
    const { q, run, started, waiting, sessions, scope, ids } = setup(1);
    await run(0);
    for (const n of [1, 2, 3]) await run(n);
    await q.decide(scope, ids[1], "start");
    expect(started().at(-1)).toBe("B:codex");
    await q.decide(scope, ids[2], "nope");
    expect(waiting()).toEqual(["C", "D"]);
    deleteTask(scope, dir, ids[2]);
    sessions.set("mine", { id: "mine", engine: "claude-code", status: "idle", closed: false });
    updateTask(scope, dir, ids[3], { sessionId: "mine" });
    for (const s of sessions.values()) s.status = "idle";
    q.wake();
    await settle();
    expect([started().length, waiting()]).toEqual([2, []]);
    q.stop();
  });

  it("فشل البدء لما وصل دورها يوصل للمستخدم أو لصاحب الطلب", async () => {
    const { q, run, sessions, events, setFail, ids } = setup(1);
    await run(0);
    await run(1);
    const failed = vi.fn();
    await q.run({ type: "start-session", cwd: dir, engine: "codex", task: { id: ids[2]! } }, undefined, failed);
    setFail("المحرّك غير متاح.");
    [...sessions.values()][0]!.status = "idle";
    q.wake();
    await settle();
    await settle();
    expect(events.some((e) => e.type === "error" && e.message.includes("غير متاح"))).toBe(true);
    expect(failed).toHaveBeenCalledTimes(1);
    q.stop();
  });
});
