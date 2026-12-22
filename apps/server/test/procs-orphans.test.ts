import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { userDataDir } from "../src/datadir.js";
import { collectTree, killProcessTree, killSnapshot, reapOrphans, setReapOnExit, settleReaps, snapshotTree, trackProcess, untrackProcess, type ProcEntry } from "../src/procs.js";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function waitFor(cond: () => boolean, what: string) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 50));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

const spawned: number[] = [];
// هذا الملف يختبر المنظّف الحقيقي (setup.ts يطفّيه لباقي الاختبارات)
beforeEach(() => setReapOnExit(true));
afterEach(async () => {
  setReapOnExit(false);
  for (const pid of spawned.splice(0)) if (alive(pid)) await killProcessTree(pid);
  writeFileSync(path.join(userDataDir(), "procs.json"), "[]");
});

const t0 = 1_000_000;
const p = (pid: number, ppid: number, startedAt: number): ProcEntry => ({ pid, ppid, startedAt });

describe("شجرة العمليات مع اليتامى", () => {
  it("يلقى الأحفاد عبر آباء أحياء، واليتيم اللي أبوه (الجذر) مات", () => {
    const table = [p(10, 1, t0), p(11, 10, t0 + 5), p(12, 11, t0 + 9), p(20, 99, t0 + 3), p(21, 20, t0 + 4)];
    expect(collectTree([{ pid: 10 }], table).map((e) => e.pid).sort()).toEqual([11, 12]);
    // الجذر 99 مات (مو في الجدول)، وابنه 20 يتيم ما زال يشير له
    expect(collectTree([{ pid: 99, startedAt: t0 }], table).map((e) => e.pid).sort()).toEqual([20, 21]);
  });

  it("ابن بدأ قبل الجذر ما ينحسب (الرقم كان لبرنامج قبله)", () => {
    const table = [p(30, 99, t0 - 60_000), p(31, 99, t0 + 1)];
    expect(collectTree([{ pid: 99, startedAt: t0 }], table).map((e) => e.pid)).toEqual([31]);
  });

  it("رقم الجذر أخذه برنامج ثاني: أبناء البرنامج الجديد ما ينحسبون، ويتامى الجذر القديم ينحسبون", () => {
    const table = [p(99, 1, t0 + 600_000), p(40, 99, t0 + 10), p(41, 99, t0 + 600_100)];
    expect(collectTree([{ pid: 99, startedAt: t0 }], table).map((e) => e.pid)).toEqual([40]);
  });

  it("ما يرجّع الخادم نفسه أبداً", () => {
    expect(collectTree([{ pid: 77, startedAt: t0 }], [p(process.pid, 77, t0 + 10)])).toEqual([]);
  });

  it("reapOrphans يقتل اليتامى بس، وkillProcessTree ما يقتل رقماً أخذه برنامج ثاني", async () => {
    const table = [p(99, 1, t0 + 600_000), p(40, 99, t0 + 10), p(42, 40, t0 + 20)];
    const killed: number[] = [];
    const deps = { list: async () => table, kill: async (pids: number[]) => void killed.push(...pids) };
    expect((await reapOrphans({ pid: 99, startedAt: t0 }, deps)).sort()).toEqual([40, 42]);
    expect(killed.sort()).toEqual([40, 42]);
    killed.length = 0;
    // 99 مو من عملياتنا ووقت بدئه مجهول: نتصرف مثل taskkill /T القديم (الجذر وشجرته)
    await killProcessTree(99, deps);
    expect(killed).toContain(99);
  });

  it("قتل عملية من عملياتنا: ابن مات مع الجذر وأخذ رقمه برنامج ثاني ما ينقتل (taskkill /T كان يقتل شجرته)", async () => {
    const root = 7_701;
    trackProcess({ pid: root, once: () => undefined }, "fake-engine");
    const started = Date.now();
    // اللقطة (قبل القتل): ابنين أحياء. بعد القتل: 41 مات ورقمه صار لبرنامج غريب، و40 باقي
    const before = [p(root, 1, started), p(40, root, started + 10), p(41, root, started + 20)];
    const after = [p(40, root, started + 10), p(41, 3, started + 900_000)];
    let reads = 0;
    const killed: number[][] = [];
    const deps = { list: async () => (reads++ === 0 ? before : after), kill: async (pids: number[]) => void killed.push(pids) };
    try {
      await killProcessTree(root, deps);
      await settleReaps();
    } finally {
      untrackProcess(root);
    }
    expect(killed).toEqual([[root], [40]]);
  });

  it("عملية من عملياتنا خرجت وأخذ رقمها برنامج بعد 3 ثواني (داخل هامش الـ 15): ما ينقتل هو ولا أبناؤه، ويتيمنا ينقتل", async () => {
    const pid = 7_702;
    let exit: () => void = () => {};
    setReapOnExit(false);
    trackProcess({ pid, once: (_e: "exit", cb: () => void) => void (exit = cb) }, "fake-engine");
    const started = Date.now();
    exit();
    setReapOnExit(true);
    // 60 يتيمنا (بدأ قبل البرنامج الجديد)، 7702 الحين برنامج غريب بدأ بعد 3 ثواني، و61 ابنه
    const table = [p(60, pid, started + 500), p(pid, 5, started + 3_000), p(61, pid, started + 3_500)];
    const killed: number[] = [];
    await killProcessTree(pid, { list: async () => table, kill: async (pids) => void killed.push(...pids) });
    expect(killed).toEqual([60]);
  });

  it("killSnapshot: وقت بدء اللقطة من جدول النظام فالمقارنة بالضبط، وجذر خارج ما ينقتل رقمه", async () => {
    // 70 في اللقطة، وبعدها رقمه صار لبرنامج بدأ بعد ثانيتين: لا هو ولا ابنه 71
    const killed: number[] = [];
    await killSnapshot([p(70, 1, t0 + 1), { ...p(80, 1, t0), exited: true }], {
      list: async () => [p(70, 9, t0 + 2_000), p(71, 70, t0 + 2_500), p(80, 9, t0 + 1_000), p(81, 80, t0 + 500)],
      kill: async (pids) => void killed.push(...pids),
    });
    // 81 بدأ قبل البرنامج اللي أخذ رقم 80، فهو يتيم الجذر الخارج
    expect(killed).toEqual([81]);
  });

  it("killSnapshot يقتل اللي بقي من اللقطة بنفس وقت البدء وأحفاده، ويترك رقماً انعاد استخدامه", async () => {
    const snap = [p(50, 10, t0 + 1), p(51, 10, t0 + 2)];
    const table = [p(50, 10, t0 + 1), p(51, 10, t0 + 999_999), p(52, 50, t0 + 3)];
    const killed: number[] = [];
    await killSnapshot(snap, { list: async () => table, kill: async (pids) => void killed.push(...pids) });
    expect(killed.sort()).toEqual([50, 52]);
  });
});

/** أب يشغّل ابناً يبقى شغّالاً ثم يخرج هو: الابن يصير يتيماً (مثل خادم تطوير شغّلته أداة Bash) */
function spawnOrphaner(): Promise<{ parent: ChildProcess; orphan: number; startedAt: number }> {
  const startedAt = Date.now();
  const script = `const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore", detached: true }); c.unref(); console.log(c.pid); setTimeout(() => process.exit(0), 300);`;
  const parent = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  return new Promise((resolve, reject) => {
    parent.once("error", reject);
    parent.stdout!.once("data", (d) => {
      const orphan = Number(String(d).trim());
      spawned.push(orphan);
      resolve({ parent, orphan, startedAt });
    });
  });
}
const exited = (c: ChildProcess) => new Promise<void>((r) => (c.exitCode !== null ? r() : c.once("exit", () => r())));

describe.runIf(process.platform === "win32")("ويندوز الحقيقي: عمليات يتيمة", () => {
  it("عملية مسجّلة تخرج بهدوء وتترك ابناً شغّالاً: يُقتل اليتيم، وsettleReaps ينتظر القتل", async () => {
    const { parent, orphan } = await spawnOrphaner();
    trackProcess(parent, process.execPath);
    await exited(parent);
    await settleReaps();
    await waitFor(() => !alive(orphan), "موت اليتيم");
  }, 60_000);

  it("reapOrphans يوصل لليتيم بعد موت أبوه", async () => {
    const { parent, orphan, startedAt } = await spawnOrphaner();
    await exited(parent);
    expect(alive(orphan)).toBe(true);
    await reapOrphans({ pid: parent.pid!, startedAt });
    await waitFor(() => !alive(orphan), "موت اليتيم");
  }, 60_000);

  it("snapshotTree يلتقط الأحفاد الأحياء، وkillSnapshot يقتلهم بعد خروج الجذر", async () => {
    const script = `const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore", detached: true }); console.log(c.pid); setInterval(()=>{},1000);`;
    const root = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    const child = await new Promise<number>((r) => root.stdout!.once("data", (d) => r(Number(String(d).trim()))));
    spawned.push(child, root.pid!);
    const snap = await snapshotTree(root.pid!);
    expect(snap.map((e) => e.pid)).toContain(child);
    // الجذر يموت لحاله (بدون شجرته)، والابن (detached، مثل start أو Start-Process) يبقى
    process.kill(root.pid!);
    await exited(root);
    expect(alive(child)).toBe(true);
    await killSnapshot(snap);
    await waitFor(() => !alive(child), "موت الابن");
  }, 60_000);
});
