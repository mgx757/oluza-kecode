import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceInfo } from "@kecode/shared";
import { abortMerge, completeMerge, conflictedFiles, mergesRoot, planMerge, resolveConflict, resultHashOf, startMerge } from "../src/merge.js";
import { createWorktree } from "../src/workspace.js";
import { removeDirs } from "./tmp-helper.js";

vi.setConfig({ testTimeout: 90_000 });

let dataDir: string;
let repo: string;
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
let n = 0;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-merge-data-"));
  process.env.KECODE_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "kecode-merge-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "T"], ["user.email", "t@kecode.local"], ["commit.gpgsign", "false"]]) sh(repo, "config", k, v);
  writeFileSync(path.join(repo, "a.txt"), "one\ntwo\nthree\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
  sh(repo, "branch", "release");
});
afterEach(async () => {
  await removeDirs([dataDir, repo]);
});

async function session(): Promise<{ ws: WorkspaceInfo; wt: string }> {
  const id = (0xabc00000 + n++).toString(16);
  const r = await createWorktree(repo, id);
  return { ws: r.workspace, wt: r.workspace.worktreePath! };
}

const head = (cwd: string, ref = "HEAD") => sh(cwd, "rev-parse", ref);
/** core.autocrlf في ويندوز يكتب الملفات بـ CRLF */
const lf = (s: string) => s.replace(/\r\n/g, "\n");

describe("خطة الدمج", () => {
  it("تعرض الفروع (بدون فروع الجلسات) والـ commits والملفات غير المحفوظة، والهدف المفتوح في المشروع = في مجلد المشروع", async () => {
    const { ws, wt } = await session();
    writeFileSync(path.join(wt, "b.txt"), "b\n");
    sh(wt, "add", "-A");
    sh(wt, "commit", "-q", "-m", "إضافة b");
    writeFileSync(path.join(wt, "c.txt"), "c\n");
    const p = await planMerge(ws);
    expect(p.target).toBe("main");
    expect(p.targets.map((t) => t.name).sort()).toEqual(["main", "release"]);
    expect(p.targets.find((t) => t.name === "main")?.inProject).toBe(true);
    expect(p.commits.map((c) => c.subject)).toEqual(["إضافة b"]);
    expect(p.uncommitted).toBe(1);
    expect(p.where).toBe("project");
    expect(p.targetProblem).toBeUndefined();
    expect((await planMerge(ws, "release")).where).toBe("temp");
    expect((await planMerge(ws, "nope")).targetProblem).toContain("غير موجود");
  });

  it("مجلد مشروع غير نظيف (حتى ملف غير متتبَّع) = مرفوض، وما يتلمس", async () => {
    const { ws, wt } = await session();
    writeFileSync(path.join(wt, "b.txt"), "b\n");
    writeFileSync(path.join(repo, "notes.txt"), "mine\n");
    const p = await planMerge(ws, "main");
    expect(p.targetProblem).toContain("غير نظيف");
    expect(p.dirty).toEqual(["notes.txt"]);
    const before = head(repo);
    await expect(startMerge(ws, { target: "main", targetHead: p.targetHead!, sessionMessage: "x" })).rejects.toThrow(/غير نظيف/);
    expect(head(repo)).toBe(before);
    expect(readFileSync(path.join(repo, "notes.txt"), "utf8")).toBe("mine\n");
    expect(existsSync(path.join(repo, "b.txt"))).toBe(false);
  });

  it("الهدف تغيّر بعد الخطة = مرفوض", async () => {
    const { ws, wt } = await session();
    writeFileSync(path.join(wt, "b.txt"), "b\n");
    const p = await planMerge(ws, "release");
    sh(repo, "commit", "-q", "--allow-empty", "-m", "x");
    sh(repo, "branch", "-f", "release", "HEAD");
    await expect(startMerge(ws, { target: "release", targetHead: p.targetHead!, sessionMessage: "x" })).rejects.toThrow(/تغيّر/);
  });
});

describe("الدمج", () => {
  it("الهدف مو مفتوح: يدمج (--no-ff) في نسخة مؤقتة تنحذف بعدها، ومجلد المشروع ما يتلمس", async () => {
    const { ws, wt } = await session();
    writeFileSync(path.join(wt, "b.txt"), "b\n");
    writeFileSync(path.join(repo, "untracked-local.txt"), "x\n");
    const p = await planMerge(ws, "release");
    const before = head(repo);
    const r = await startMerge(ws, { target: "release", targetHead: p.targetHead!, sessionMessage: "حفظ", title: "المهمة" });
    expect(r.kind).toBe("merged");
    expect(r.where).toBe("temp");
    if (r.kind !== "merged") return;
    expect(head(repo, "refs/heads/release")).toBe(r.commit);
    expect(sh(repo, "rev-list", "--parents", "-n", "1", r.commit).split(" ")).toHaveLength(3);
    expect(sh(repo, "log", "-1", "--format=%s", r.commit)).toBe(`Merge ${ws.branch} into release`);
    expect(sh(repo, "show", `${r.commit}:b.txt`)).toBe("b");
    expect(head(repo)).toBe(before);
    expect(existsSync(path.join(repo, "b.txt"))).toBe(false);
    expect(existsSync(r.dir)).toBe(false);
    expect(readdirSync(mergesRoot())).toEqual([]);
    expect(sh(repo, "worktree", "list")).not.toContain("merges");
  });

  it("الهدف مفتوح في مجلد نظيف: يدمج هناك", async () => {
    const { ws, wt } = await session();
    writeFileSync(path.join(wt, "b.txt"), "b\n");
    const p = await planMerge(ws, "main");
    const r = await startMerge(ws, { target: "main", targetHead: p.targetHead!, sessionMessage: "حفظ" });
    expect(r).toMatchObject({ kind: "merged", where: "project" });
    expect(lf(readFileSync(path.join(repo, "b.txt"), "utf8"))).toBe("b\n");
    expect(sh(repo, "status", "--porcelain")).toBe("");
  });

  it("تعارض → يبقى معلّقاً بقائمة الملفات، والإلغاء يرجّع مجلد المشروع زي ما كان", async () => {
    const { ws, wt } = await session();
    writeFileSync(path.join(wt, "a.txt"), "one\nAGENT\nthree\n");
    writeFileSync(path.join(repo, "a.txt"), "one\nMINE\nthree\n");
    sh(repo, "commit", "-q", "-am", "mine");
    const p = await planMerge(ws, "main");
    const before = head(repo);
    const r = await startMerge(ws, { target: "main", targetHead: p.targetHead!, sessionMessage: "حفظ" });
    expect(r).toMatchObject({ kind: "conflicts", files: ["a.txt"], where: "project" });
    expect(await conflictedFiles(repo)).toEqual(["a.txt"]);
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toContain("<<<<<<<");
    expect(await abortMerge(r)).toBeNull();
    expect(head(repo)).toBe(before);
    expect(sh(repo, "status", "--porcelain")).toBe("");
    expect(lf(readFileSync(path.join(repo, "a.txt"), "utf8"))).toBe("one\nMINE\nthree\n");
  });

  it("تعارض في نسخة مؤقتة: «نسخة الوكيل» تحل الملف، والإكمال يتحقق من بصمة النتيجة المعتمدة ثم commit وتنحذف النسخة", async () => {
    const { ws, wt } = await session();
    writeFileSync(path.join(wt, "a.txt"), "one\nAGENT\nthree\n");
    sh(repo, "checkout", "-q", "release");
    writeFileSync(path.join(repo, "a.txt"), "one\nMINE\nthree\n");
    sh(repo, "commit", "-q", "-am", "mine");
    sh(repo, "checkout", "-q", "main");
    const p = await planMerge(ws, "release");
    const r = await startMerge(ws, { target: "release", targetHead: p.targetHead!, sessionMessage: "حفظ" });
    expect(r).toMatchObject({ kind: "conflicts", where: "temp" });
    // «تم الحل» والعلامات باقية = مرفوض
    await expect(resolveConflict(r.dir, "a.txt", "manual")).rejects.toThrow(/علامات تعارض/);
    await expect(resolveConflict(r.dir, "../x", "theirs")).rejects.toThrow();
    await expect(resolveConflict(r.dir, "other.txt", "theirs")).rejects.toThrow(/مو في قائمة/);
    await resolveConflict(r.dir, "a.txt", "theirs");
    expect(await conflictedFiles(r.dir)).toEqual([]);
    const hash = await resultHashOf(r.dir);
    // اعتماد نتيجة قديمة = مرفوض
    await expect(completeMerge(r, "f".repeat(40))).rejects.toThrow(/تغيّرت بعد الاعتماد/);
    const commit = await completeMerge(r, hash);
    expect(head(repo, "refs/heads/release")).toBe(commit);
    expect(sh(repo, "show", `${commit}:a.txt`)).toBe("one\nAGENT\nthree");
    expect(sh(repo, "log", "-1", "--format=%B", commit)).not.toContain("#");
    expect(existsSync(r.dir)).toBe(false);
  });

  it("«اعتماد نسختي» يرجّع نسخة الهدف", async () => {
    const { ws, wt } = await session();
    writeFileSync(path.join(wt, "a.txt"), "one\nAGENT\nthree\n");
    writeFileSync(path.join(repo, "a.txt"), "one\nMINE\nthree\n");
    sh(repo, "commit", "-q", "-am", "mine");
    const p = await planMerge(ws, "main");
    const r = await startMerge(ws, { target: "main", targetHead: p.targetHead!, sessionMessage: "حفظ" });
    await resolveConflict(r.dir, "a.txt", "ours");
    expect(lf(readFileSync(path.join(repo, "a.txt"), "utf8"))).toBe("one\nMINE\nthree\n");
    const commit = await completeMerge(r, await resultHashOf(r.dir));
    expect(head(repo)).toBe(commit);
  });
});
