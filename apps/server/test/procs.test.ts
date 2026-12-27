import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { userDataDir } from "../src/datadir.js";
import { cleanupStaleProcesses, inspectProcesses, killProcessTree, killTrackedProcesses, reapOrphans, sameProcess, setReapOnExit, trackProcess, untrackProcess, type Inspector, type ProcRecord } from "../src/procs.js";

const file = () => path.join(userDataDir(), "procs.json");
const records = (): ProcRecord[] => (existsSync(file()) ? JSON.parse(readFileSync(file(), "utf8")) : []);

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

const spawned: ChildProcess[] = [];
afterEach(async () => {
  // اللي خرجت ما نقتلها: رقمها ممكن صار لبرنامج ثاني (عامل اختبار ثاني مثلاً)، وtaskkill /T يقتل شجرته
  for (const c of spawned.splice(0)) if (c.pid && c.exitCode === null && c.signalCode === null) await killProcessTree(c.pid);
  writeFileSync(file(), "[]");
});

/** عملية تنتظر، تطبع معرّف ابن لها يبقى شغّالاً هو كمان */
function spawnTree(): Promise<{ child: ChildProcess; grandchild: number }> {
  const script = `const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" }); console.log(c.pid); setInterval(()=>{},1000);`;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, detached: process.platform !== "win32" });
  spawned.push(child);
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.stdout!.once("data", (d) => resolve({ child, grandchild: Number(String(d).trim()) }));
  });
}

const dead = (over: Partial<ProcRecord> = {}): ProcRecord => ({ pid: 4242, startedAt: 1_000_000, marker: "claude", ownerPid: 999_999_001, ownerStartedAt: 5, ...over });
const fakeInspect = (table: Record<number, { command: string; startedAt: number }>): Inspector => async (pids) => new Map(pids.filter((p) => table[p]).map((p) => [p, table[p]]));

describe("سجل العمليات", () => {
  it("trackProcess يكتب العملية في procs.json، وينشال لما تنتهي", () => {
    const child = Object.assign(new EventEmitter(), { pid: 31337 });
    // عملية وهمية: ما نبي منظّف اليتامى يدوّر على أبناء رقم ما شغّلناه
    setReapOnExit(false);
    try {
      trackProcess(child as never, "C:\\tools\\claude.exe");
      expect(records()).toMatchObject([{ pid: 31337, marker: "claude", ownerPid: process.pid }]);
      child.emit("exit");
      expect(records()).toEqual([]);
    } finally {
      // الافتراضي في الاختبارات مطفّي (setup.ts)
      setReapOnExit(false);
    }
  });

  it("killTrackedProcesses يقتل شجرة العملية كاملة (الابن مع الحفيد) ويفرّغ السجل", async () => {
    const { child, grandchild } = await spawnTree();
    trackProcess(child, process.execPath);
    expect(alive(child.pid!) && alive(grandchild)).toBe(true);
    expect(await killTrackedProcesses()).toBe(1);
    await waitFor(() => !alive(child.pid!) && !alive(grandchild), "موت الشجرة");
    expect(records()).toEqual([]);
  });

  it("killProcessTree يقتل الحفيد مع الأب", async () => {
    const { child, grandchild } = await spawnTree();
    await killProcessTree(child.pid!);
    await waitFor(() => !alive(child.pid!) && !alive(grandchild), "موت الشجرة");
  });

  it("untrackProcess لعملية مجهولة ما يسوي شي", () => {
    untrackProcess(123456);
    expect(records()).toEqual([]);
  });
});

describe("التنظيف عند التشغيل", () => {
  it("عملية مسجّلة من تشغيل مات، لسا حيّة وهي نفسها: تنقتل ويتفرّغ السجل", async () => {
    writeFileSync(file(), JSON.stringify([dead()]));
    const killed: number[] = [];
    const r = await cleanupStaleProcesses({
      inspect: fakeInspect({ 4242: { command: "C:\\bin\\claude.exe --output-format stream-json", startedAt: 1_000_800 } }),
      kill: async (pid) => void killed.push(pid),
    });
    expect(killed).toEqual([4242]);
    expect(r.killed).toEqual([4242]);
    expect(records()).toEqual([]);
  });

  it("الرقم أخذه برنامج ثاني (اسم مختلف): ما يُقتل، والسجل يتنظف", async () => {
    writeFileSync(file(), JSON.stringify([dead()]));
    const killed: number[] = [];
    const r = await cleanupStaleProcesses({
      inspect: fakeInspect({ 4242: { command: "C:\\Windows\\notepad.exe", startedAt: 1_000_100 } }),
      kill: async (pid) => void killed.push(pid),
    });
    expect(killed).toEqual([]);
    expect(r.stale).toEqual([4242]);
    expect(records()).toEqual([]);
  });

  it("الرقم أخذته عملية بنفس الاسم لكن بدأت بعدها بساعات: ما تُقتل", async () => {
    writeFileSync(file(), JSON.stringify([dead()]));
    const killed: number[] = [];
    await cleanupStaleProcesses({
      inspect: fakeInspect({ 4242: { command: "claude --other-session", startedAt: 1_000_000 + 3 * 3600_000 } }),
      kill: async (pid) => void killed.push(pid),
    });
    expect(killed).toEqual([]);
  });

  it("العملية انتهت أصلاً: ما فيه قتل، والسجل يتنظف", async () => {
    writeFileSync(file(), JSON.stringify([dead()]));
    const killed: number[] = [];
    await cleanupStaleProcesses({ inspect: fakeInspect({}), kill: async (pid) => void killed.push(pid) });
    expect(killed).toEqual([]);
    expect(records()).toEqual([]);
  });

  it("خادم SeeWork ثاني لسا شغّال: عملياته ما تنقتل وتبقى في السجل", async () => {
    const other = dead({ ownerPid: 777, ownerStartedAt: 2_000_000 });
    writeFileSync(file(), JSON.stringify([other]));
    const killed: number[] = [];
    const r = await cleanupStaleProcesses({
      inspect: fakeInspect({ 4242: { command: "claude", startedAt: 1_000_000 }, 777: { command: "node server", startedAt: 2_000_300 } }),
      kill: async (pid) => void killed.push(pid),
    });
    expect(killed).toEqual([]);
    expect(r.foreign).toEqual([4242]);
    expect(records()).toEqual([other]);
  });

  it("ملف تالف: يُعامل كسجل فاضي بدون خطأ", async () => {
    writeFileSync(file(), "{ مو JSON");
    const r = await cleanupStaleProcesses({ inspect: fakeInspect({}), kill: async () => {} });
    expect(r).toEqual({ killed: [], stale: [], foreign: [] });
  });
});

describe("مطابقة العملية (sameProcess)", () => {
  const rec = { marker: "codex", startedAt: 50_000 };
  it("الاسم ووقت البدء", () => {
    expect(sameProcess(rec, { command: "node C:\\x\\CODEX.js app-server", startedAt: 52_000 })).toBe(true);
    expect(sameProcess(rec, { command: "node other.js", startedAt: 50_000 })).toBe(false);
    expect(sameProcess(rec, { command: "codex", startedAt: 50_000 + 60_000 })).toBe(false);
    expect(sameProcess(rec, undefined)).toBe(false);
  });
});

describe("قراءة العمليات من النظام الحقيقي", () => {
  it("inspectProcesses يرجّع سطر أمر ووقت بدء عملية شغّالة فعلاً، ويطابقها sameProcess", async () => {
    const before = Date.now();
    const { child } = await spawnTree();
    const info = (await inspectProcesses([child.pid!])).get(child.pid!);
    expect(info).toBeTruthy();
    expect(info!.command.toLowerCase()).toContain("node");
    expect(Math.abs(info!.startedAt - before)).toBeLessThan(15_000);
    expect(sameProcess({ marker: "node", startedAt: before }, info)).toBe(true);
  }, 30_000);

  it("رقم غير موجود: ما يرجع شي", async () => {
    expect((await inspectProcesses([2_147_000_000])).size).toBe(0);
  }, 30_000);
});

describe("reapOrphans وجدول العمليات", () => {
  it("قراءة الجدول فشلت (مهلة PowerShell تحت الضغط): يحاول مرة ثانية ويلقى اليتيم بدل ما يرجع بصمت", async () => {
    let calls = 0;
    const list = async () => {
      if (++calls === 1) throw new Error("timeout");
      return [{ pid: 4242, ppid: 100, startedAt: 2_000 }, { pid: 7, ppid: 1, startedAt: 0 }];
    };
    const killed: number[] = [];
    const out = await reapOrphans({ pid: 100, startedAt: 1_000 }, { list, kill: async (p) => void killed.push(...p) });
    expect(calls).toBe(2);
    expect(out).toEqual([4242]);
    expect(killed).toEqual([4242]);
  });

  it("فشل مرتين: ما يقتل شي وما يرمي", async () => {
    const killed: number[] = [];
    const out = await reapOrphans({ pid: 100, startedAt: 1_000 }, { list: async () => { throw new Error("timeout"); }, kill: async (p) => void killed.push(...p) });
    expect(out).toEqual([]);
    expect(killed).toEqual([]);
  });
});
