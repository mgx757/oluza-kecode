import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HistoryEvent } from "@seework/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_DIFF_BYTES, blobReader, describeChanges, diffTrees, locateRepo, takeSnapshot } from "../src/snapshot.js";
import { SessionStore } from "../src/store.js";
import { aggregateTurns, readTurnLogs } from "../src/usage.js";
import { removeLater } from "./removeLater.js";

const spawned = vi.hoisted(() => [] as string[][]);
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return { ...real, spawn: (cmd: string, args: string[], opts: object) => (spawned.push(args), real.spawn(cmd, args, opts)) };
});
/** أوامر git اللي شغّلها الخادم، بدون الخيارات العامة */
const commands = () => spawned.map((a) => { let i = 0; while (a[i] === "-c") i += 2; return a[i]; });

let root: string;
let prevData: string | undefined;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "seework-large-"));
  prevData = process.env.SEEWORK_DATA_DIR;
  process.env.SEEWORK_DATA_DIR = path.join(root, "data");
});
afterEach(async () => {
  if (prevData === undefined) delete process.env.SEEWORK_DATA_DIR;
  else process.env.SEEWORK_DATA_DIR = prevData;
  await removeLater(root);
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const makeRepo = (dir: string) => {
  mkdirSync(path.join(dir, "sub"), { recursive: true });
  git(dir, "init", "-q");
  git(dir, "config", "core.autocrlf", "false");
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  writeFileSync(path.join(dir, "sub", "b.txt"), "b\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
};
const filesOf = (dir: string, tree: string) => git(dir, "ls-tree", "-r", "--name-only", tree).split("\n").filter(Boolean);

describe("اللقطة قبل كل أمر", () => {
  it("مكان الـ index ينسأل عنه git مرة لكل مستودع، ومقارنة لقطتين متطابقتين بدون أمر", async () => {
    const dir = path.join(root, "repo");
    makeRepo(dir);
    const before = await takeSnapshot(dir);
    spawned.length = 0;
    const after = await takeSnapshot(dir);
    expect(commands()).toEqual(["add", "write-tree"]);
    expect(await diffTrees({ top: dir, prefix: "" }, before, after)).toEqual([]);
    expect(commands()).toHaveLength(2);
    // اللي انضاف لـ index المستخدم بعدها ينقرأ منه: اللقطة تبدأ من نسخة جديدة كل مرة
    writeFileSync(path.join(dir, "c.txt"), "c\n");
    git(dir, "add", "c.txt");
    expect(filesOf(dir, await takeSnapshot(dir))).toEqual(["a.txt", "c.txt", "sub/b.txt"]);
  });

  it("المستودع انعمل من جديد، أو صار فيه مستودع أقرب: ما نستعمل index القديم", async () => {
    const dir = path.join(root, "repo");
    makeRepo(dir);
    const sub = path.join(dir, "sub");
    expect(filesOf(dir, await takeSnapshot(sub))).toEqual(["a.txt", "sub/b.txt"]);
    git(sub, "init", "-q");
    expect(filesOf(sub, await takeSnapshot(sub))).toEqual(["b.txt"]);

    await takeSnapshot(dir);
    renameSync(path.join(dir, ".git"), path.join(root, "old-git"));
    rmSync(path.join(sub, ".git"), { recursive: true, force: true, maxRetries: 5 });
    rmSync(path.join(dir, "a.txt"));
    git(dir, "init", "-q");
    expect(filesOf(dir, await takeSnapshot(dir))).toEqual(["sub/b.txt"]);
  });

  it("نسخة العمل (worktree) لها index لحالها، ولو انحذفت وانعملت من جديد بنفس المسار", async () => {
    const dir = path.join(root, "repo");
    const copy = path.join(root, "copy");
    makeRepo(dir);
    await takeSnapshot(dir);
    for (const name of ["one.txt", "two.txt"]) {
      git(dir, "worktree", "add", "-q", "--detach", copy);
      writeFileSync(path.join(copy, name), "x\n");
      expect(filesOf(copy, await takeSnapshot(copy))).toEqual(["a.txt", name, "sub/b.txt"].sort());
      git(dir, "worktree", "remove", "--force", copy);
    }
    expect(filesOf(dir, await takeSnapshot(dir))).toEqual(["a.txt", "sub/b.txt"]);
  });
});

describe("محتوى الملفات المتغيّرة", () => {
  it("كل الملفات بعملية وحدة: عربي وفاضي وثنائي وكبير وبدون سطر أخير", async () => {
    const dir = path.join(root, "repo");
    makeRepo(dir);
    const put = (name: string, data: string | Buffer) => writeFileSync(path.join(dir, name), data);
    put("same.txt", "نفس المحتوى");
    const before = await takeSnapshot(dir);
    put("a.txt", "سطر\nثاني بدون نهاية");
    put("empty.txt", "");
    put("bin.dat", Buffer.from([1, 0, 2, 10, 0]));
    put("big.txt", "x".repeat(MAX_DIFF_BYTES + 1));
    put("big.bin", Buffer.concat([Buffer.from([0]), Buffer.alloc(MAX_DIFF_BYTES + 5, 65)]));
    put("edge.txt", `${"y".repeat(MAX_DIFF_BYTES - 1)}\n`);
    // يشبه رأس cat-file نفسه
    put("trick.txt", `${"0".repeat(40)} blob 5\nabc\n`);
    // نفس محتوى ملف ثاني: blob واحد لملفين
    put("copy.txt", "نفس المحتوى");
    rmSync(path.join(dir, "sub", "b.txt"));
    const loc = (await locateRepo(dir))!;
    const changes = await diffTrees(loc, before, await takeSnapshot(dir));
    spawned.length = 0;
    const files = Object.fromEntries((await describeChanges(loc, changes)).map((f) => [f.path, f]));
    expect(commands()).toEqual(["cat-file"]);
    expect(Object.keys(files)).toHaveLength(9);
    expect(files["a.txt"]).toEqual({ path: "a.txt", status: "modified", before: "a\n", after: "سطر\nثاني بدون نهاية" });
    expect(files["empty.txt"]).toEqual({ path: "empty.txt", status: "added", before: "", after: "" });
    expect(files["bin.dat"]).toMatchObject({ binary: true, after: "" });
    expect(files["big.bin"]).toMatchObject({ binary: true, after: "" });
    expect(files["big.txt"]).toMatchObject({ truncated: true, after: "" });
    expect(files["edge.txt"].after).toHaveLength(MAX_DIFF_BYTES);
    expect(files["trick.txt"].after).toBe(`${"0".repeat(40)} blob 5\nabc\n`);
    expect(files["copy.txt"].after).toBe("نفس المحتوى");
    expect(files["sub/b.txt"]).toMatchObject({ status: "deleted", before: "b\n", after: "" });
  });

  it("المخرجات توصل مقطّعة في أي مكان، والناقص أو غير الموجود خطأ مو محتوى فاضي", async () => {
    const sha = (c: string) => c.repeat(40);
    const raw = Buffer.concat([Buffer.from(`${sha("a")} blob 6\nab\ncd\n\n${sha("b")} blob 0\n\n${sha("c")} blob 4\n`), Buffer.from("نص"), Buffer.from("\n")]);
    for (const step of [1, 2, 7, 45, raw.length]) {
      const got: [string, string][] = [];
      const reader = blobReader((id, b) => got.push([id[0], b.content.toString("utf8")]));
      for (let i = 0; i < raw.length; i += step) reader.push(raw.subarray(i, i + step));
      expect(reader.done()).toBe(true);
      expect(got).toEqual([["a", "ab\ncd\n"], ["b", ""], ["c", "نص"]]);
    }
    const cut = blobReader(() => {});
    cut.push(raw.subarray(0, 52));
    expect(cut.done()).toBe(false);

    const dir = path.join(root, "repo");
    makeRepo(dir);
    const gone = { status: "modified" as const, repoPath: "a.txt", path: "a.txt", oldBlob: sha("1"), newBlob: sha("0") };
    await expect(describeChanges((await locateRepo(dir))!, [gone])).rejects.toThrow(/missing/);
  });
});

describe("سجل الأدوار لصفحة الاستهلاك", () => {
  const id = "11111111-2222-4333-8444-555555555555";
  const usage = (n: number) => ({ inputTokens: n, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 });
  const line = (n: number, ts = Date.now()) => `${JSON.stringify({ ts, type: "turn-done", usage: usage(n), turnCostUsd: 0.1, isError: false, seq: n })}\n`;
  const text = (t: string) => `${JSON.stringify({ ts: Date.now(), type: "assistant-text", text: t })}\n`;
  const totals = (list: { usage: { inputTokens: number } }[]) => list.map((t) => t.usage.inputTokens);
  let store: SessionStore;
  let file: string;
  beforeEach(() => {
    const dir = path.join(root, "sessions");
    mkdirSync(dir, { recursive: true });
    store = new SessionStore(dir);
    file = path.join(dir, `${id}.jsonl`);
  });

  it("يحسب اللي زاد بس، والسطر الناقص ينحسب لما يكتمل، والتالف ما يخرّب الباقي", async () => {
    expect(await store.turnLog(id)).toEqual([]);
    writeFileSync(file, text('كتب "type":"turn-done" في رده') + line(10));
    expect(totals(await store.turnLog(id))).toEqual([10]);
    // نفس الملف: نفس النتيجة بدون قراءة
    expect(await store.turnLog(id)).toBe(await store.turnLog(id));
    const half = line(20);
    appendFileSync(file, half.slice(0, 30));
    expect(totals(await store.turnLog(id))).toEqual([10]);
    appendFileSync(file, half.slice(30));
    expect(totals(await store.turnLog(id))).toEqual([10, 20]);
    // الخادم طاح وهو يكتب، والكتابة الجاية بدأت بسطر جديد
    appendFileSync(file, `{"ts":1,"type":"turn-done","usa\n${line(30)}`);
    expect(totals(await store.turnLog(id))).toEqual([10, 20, 30]);
    // سطر أخير سليم بدون نهاية سطر: ينحسب مرة وحدة
    appendFileSync(file, line(40).trimEnd());
    expect(totals(await store.turnLog(id))).toEqual([10, 20, 30, 40]);
    appendFileSync(file, `\n${line(50)}`);
    expect(totals(await store.turnLog(id))).toEqual([10, 20, 30, 40, 50]);
  });

  it("نفس نتيجة القراءة الكاملة، والملف المستبدل أو الأقصر ينقرأ من أوله", async () => {
    const event = (n: number) => ({ type: "turn-done", sessionId: id, usage: usage(n), turnCostUsd: n / 10, durationMs: n, isError: false }) as unknown as HistoryEvent;
    const writer = store.writer(id);
    for (const n of [1, 2]) writer.append(event(n));
    await store.turnLog(id);
    writer.append({ type: "assistant-text", sessionId: id, text: "x" } as unknown as HistoryEvent);
    writer.append(event(3));
    expect(await store.turnLog(id)).toEqual(await new SessionStore(path.dirname(file)).turnLog(id));
    expect(await store.turnLog(id)).toMatchObject([1, 2, 3].map((n) => ({ usage: usage(n), costUsd: n / 10, durationMs: n })));
    writeFileSync(file, line(7));
    expect(totals(await store.turnLog(id))).toEqual([7]);
    writeFileSync(`${file}.new`, line(8) + line(9) + line(10));
    renameSync(`${file}.new`, file);
    expect(totals(await store.turnLog(id))).toEqual([8, 9, 10]);
    store.remove(id);
    expect(await store.turnLog(id)).toEqual([]);
  });

  it("ملفين رقمهم متقارب ما ينخلطون (رقم الملف أكبر من دقة number على ويندوز)", async () => {
    // ملفين نفس الرقم بعد التقريب، ولو ما لقينا (نظام ثاني) أي ملفين
    const seen = new Map<number, string>();
    let pair = [`${file}.0`, `${file}.1`];
    for (let i = 0; i < 400; i++) {
      const f = `${file}.${i}`;
      writeFileSync(f, "");
      const same = seen.get(statSync(f).ino);
      if (same) { pair = [same, f]; break; }
      seen.set(statSync(f).ino, f);
    }
    writeFileSync(pair[0]!, line(7));
    writeFileSync(pair[1]!, line(8) + line(9));
    renameSync(pair[0]!, file);
    expect(totals(await store.turnLog(id))).toEqual([7]);
    renameSync(pair[1]!, file);
    expect(totals(await store.turnLog(id))).toEqual([8, 9]);
  }, 60_000);

  it("جلسة ما اشتغلت من قبل الأسبوع ما تنقرأ، والأرقام نفسها", async () => {
    const now = Date.now();
    const day = 86_400_000;
    writeFileSync(file, line(100, now - 20 * day) + line(150, now - 9 * day));
    utimesSync(file, new Date(now - 9 * day), new Date(now - 9 * day));
    const s = { turnLog: (since?: number) => store.turnLog(id, since) };
    const [old] = await readTurnLogs([s], now);
    expect(old.turns).toEqual([]);
    expect(aggregateTurns([old.turns], new Date(now))).toEqual(aggregateTurns([await store.turnLog(id)], new Date(now)));
    // رجعت تشتغل: الدور الجديد ينحسب بالفرق عن اللي قبله
    appendFileSync(file, line(180, now));
    const [active] = await readTurnLogs([s], now);
    expect(aggregateTurns([active.turns], new Date(now)).week.tokens).toBe(30);
  });
});
