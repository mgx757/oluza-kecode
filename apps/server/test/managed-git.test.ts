import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { brainDir, projectKey } from "../src/brain.js";
import { GithubError } from "../src/github.js";
import { deleteBlockers, deleteManaged, managedDir, moveManaged, readManaged, reposRoot, sweepManaged, updateManaged } from "../src/managedRepos.js";
import { addProject, clearRegistryForTests, listRegistry } from "../src/projectRegistry.js";
import { tasksDir } from "../src/tasks.js";
import { removeDirs } from "./tmp-helper.js";

/**
 * النسخ المُدارة مع git حقيقي: «نقل لمجلد على جهازي» يحافظ على الهوية (المفتاح والعقل والمهام).
 * (حراسات الحذف في نفس الملف)
 */

const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** مستودع «origin» (bare) ونسخة مُدارة منه في repos/acme/api */
function makeManaged(): { dir: string; origin: string; key: string } {
  const origin = mkdtempSync(path.join(os.tmpdir(), "seework-origin-"));
  run(origin, "init", "-q", "--bare", "-b", "main");
  const dir = managedDir("acme/api");
  mkdirSync(path.dirname(dir), { recursive: true });
  run(path.dirname(dir), "clone", "-q", origin, "api");
  run(dir, "config", "user.email", "t@example.com");
  run(dir, "config", "user.name", "t");
  writeFileSync(path.join(dir, "README.md"), "hi\n");
  run(dir, "add", "-A");
  run(dir, "commit", "-q", "-m", "init");
  run(dir, "push", "-q", "-u", "origin", "main");
  const key = addProject(dir).key;
  updateManaged(key, () => ({ repo: "acme/api", dir, nodeId: "R_1", clonedAt: 1, lastUsedAt: 1 }));
  return { dir, origin, key };
}

let tmp: string[] = [];
beforeEach(() => {
  rmSync(reposRoot(), { recursive: true, force: true });
  clearRegistryForTests();
});
afterEach(async () => {
  await removeDirs([...tmp, reposRoot()]);
  tmp = [];
});

describe("نقل النسخة المُدارة يحافظ على الهوية", () => {
  it("المفتاح نفسه، العقل والمهام تبقى، وآخر مسار يتحدّث", async () => {
    const m = makeManaged();
    tmp.push(m.origin);
    mkdirSync(path.join(brainDir(), "projects"), { recursive: true });
    writeFileSync(path.join(brainDir(), "projects", `${m.key}.json`), JSON.stringify({ v: 1, docs: [{ id: "a", title: "قاعدة", content: "x", updatedAt: 1 }] }));
    mkdirSync(tasksDir(), { recursive: true });
    writeFileSync(path.join(tasksDir(), `${m.key}.json`), JSON.stringify({ v: 2, dir: m.dir, lists: [], tasks: [{ id: "t1" }] }));

    const parent = mkdtempSync(path.join(os.tmpdir(), "seework-move-"));
    tmp.push(parent);
    const r = await moveManaged(m.dir, parent, { activeSessions: () => 0 });

    const to = path.join(parent, "api");
    expect(r).toEqual({ key: m.key, to });
    expect(existsSync(path.join(to, ".git"))).toBe(true);
    expect(existsSync(m.dir)).toBe(false);
    // نفس المفتاح (أول commit) من المسار الجديد، والسجل يشير له
    expect(projectKey(to)).toBe(m.key);
    expect(listRegistry().filter((p) => p.key === m.key).map((p) => p.dir)).toEqual([to]);
    // العقل بنفس المفتاح بدون تغيير، والمهام آخر مسار حقها الجديد
    expect(JSON.parse(readFileSync(path.join(brainDir(), "projects", `${m.key}.json`), "utf8")).docs).toHaveLength(1);
    expect(JSON.parse(readFileSync(path.join(tasksDir(), `${m.key}.json`), "utf8"))).toMatchObject({ dir: to, tasks: [{ id: "t1" }] });
    // ما عاد نسخة مُدارة
    expect(readManaged()[m.key]).toBeUndefined();
  });

  it("ممنوع وفيه جلسة شغّالة", async () => {
    const m = makeManaged();
    tmp.push(m.origin);
    const parent = mkdtempSync(path.join(os.tmpdir(), "seework-move-"));
    tmp.push(parent);
    await expect(moveManaged(m.dir, parent, { activeSessions: () => 1 })).rejects.toThrow(GithubError);
    expect(existsSync(path.join(m.dir, ".git"))).toBe(true);
  });

  it("ممنوع وفيه نسخة worktree منها (تنكسر بالنقل)", async () => {
    const m = makeManaged();
    tmp.push(m.origin);
    const wt = mkdtempSync(path.join(os.tmpdir(), "seework-wt-"));
    tmp.push(wt);
    run(m.dir, "worktree", "add", "-q", "-b", "seework/abc12345", path.join(wt, "x"));
    const parent = mkdtempSync(path.join(os.tmpdir(), "seework-move-"));
    tmp.push(parent);
    await expect(moveManaged(m.dir, parent, { activeSessions: () => 0 })).rejects.toThrow(/worktree/);
    expect(existsSync(path.join(m.dir, ".git"))).toBe(true);
  });

  it("ما ينقل لمجلد فيه ملفات، ولا داخل مجلد بيانات SeeWork", async () => {
    const m = makeManaged();
    tmp.push(m.origin);
    const parent = mkdtempSync(path.join(os.tmpdir(), "seework-move-"));
    tmp.push(parent);
    mkdirSync(path.join(parent, "api"));
    writeFileSync(path.join(parent, "api", "x.txt"), "x");
    await expect(moveManaged(m.dir, parent, { activeSessions: () => 0 })).rejects.toThrow(GithubError);
    await expect(moveManaged(m.dir, reposRoot(), { activeSessions: () => 0 })).rejects.toThrow(GithubError);
  });

  it("مجلد مو نسخة مُدارة مرفوض", async () => {
    const parent = mkdtempSync(path.join(os.tmpdir(), "seework-move-"));
    tmp.push(parent);
    await expect(moveManaged(parent, os.tmpdir(), { activeSessions: () => 0 })).rejects.toThrow("مو نسخة مُدارة");
  });
});

describe("حراسات حذف النسخة المُدارة", () => {
  const deps = (active = 0, unregistered: string[] = []) => ({ activeSessions: () => active, unregister: (d: string) => void unregistered.push(d) });

  it("نظيفة ومدفوعة: تنحذف وتطلع من القائمة", async () => {
    const m = makeManaged();
    tmp.push(m.origin);
    expect(await deleteBlockers(m.dir, 0)).toEqual([]);
    const gone: string[] = [];
    const r = await deleteManaged(m.dir, "user", deps(0, gone));
    expect(r).toEqual({ deleted: true, reasons: [] });
    expect(existsSync(m.dir)).toBe(false);
    expect(gone).toEqual([m.dir]);
    expect(readManaged()[m.key]).toBeUndefined();
  });

  it("تغييرات ما انحفظت: ممنوع والسبب ينحفظ للبطاقة", async () => {
    const m = makeManaged();
    tmp.push(m.origin);
    writeFileSync(path.join(m.dir, "README.md"), "changed\n");
    const r = await deleteManaged(m.dir, "user", deps());
    expect(r.deleted).toBe(false);
    expect(r.reasons.join(" ")).toContain("ملف متغيّر");
    expect(existsSync(path.join(m.dir, ".git"))).toBe(true);
    expect(readManaged()[m.key]?.blockers).toEqual(r.reasons);
  });

  it("commit ما اندفع (حتى في فرع ثاني): ممنوع", async () => {
    const m = makeManaged();
    tmp.push(m.origin);
    run(m.dir, "checkout", "-q", "-b", "local-only");
    writeFileSync(path.join(m.dir, "a.txt"), "a\n");
    run(m.dir, "add", "-A");
    run(m.dir, "commit", "-q", "-m", "local");
    run(m.dir, "checkout", "-q", "main");
    const reasons = await deleteBlockers(m.dir, 0);
    expect(reasons.join(" ")).toContain("ما اندفع");
  });

  it("جلسة شغّالة أو نسخة worktree: ممنوع", async () => {
    const m = makeManaged();
    tmp.push(m.origin);
    expect((await deleteBlockers(m.dir, 1)).join(" ")).toContain("جلسة شغّالة");
    const wt = mkdtempSync(path.join(os.tmpdir(), "seework-wt-"));
    tmp.push(wt);
    run(m.dir, "worktree", "add", "-q", "--detach", path.join(wt, "x"));
    expect((await deleteBlockers(m.dir, 0)).join(" ")).toContain("worktree");
  });

  it("فشل الفحص (مو مستودع) يمنع الحذف", async () => {
    const m = makeManaged();
    tmp.push(m.origin);
    rmSync(path.join(m.dir, ".git"), { recursive: true, force: true });
    expect((await deleteBlockers(m.dir, 0)).join(" ")).toContain("تعذّر فحص");
  });

  it("التنظيف التلقائي: القديمة فقط، و0 = أبداً", async () => {
    const m = makeManaged();
    tmp.push(m.origin);
    const now = 100 * 86_400_000;
    updateManaged(m.key, (r) => r && { ...r, lastUsedAt: now - 10 * 86_400_000 });
    expect(await sweepManaged(30, deps(), now)).toEqual({ deleted: [], blocked: [] });
    expect(await sweepManaged(0, deps(), now)).toEqual({ deleted: [], blocked: [] });
    expect(existsSync(m.dir)).toBe(true);
    expect(await sweepManaged(5, deps(), now)).toEqual({ deleted: ["acme/api"], blocked: [] });
    expect(existsSync(m.dir)).toBe(false);
  });

  it("التنظيف التلقائي ما يحذف الممنوعة ويسجّل السبب", async () => {
    const m = makeManaged();
    tmp.push(m.origin);
    writeFileSync(path.join(m.dir, "new.txt"), "x\n");
    updateManaged(m.key, (r) => r && { ...r, lastUsedAt: 0 });
    expect(await sweepManaged(1, deps(), 10 * 86_400_000)).toEqual({ deleted: [], blocked: ["acme/api"] });
    expect(existsSync(m.dir)).toBe(true);
    expect(readManaged()[m.key]?.blockers?.length).toBeGreaterThan(0);
  });
});
