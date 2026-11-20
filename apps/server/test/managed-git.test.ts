import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { brainDir, projectKey } from "../src/brain.js";
import { GithubError } from "../src/github.js";
import { managedDir, moveManaged, readManaged, reposRoot, updateManaged } from "../src/managedRepos.js";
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
  const origin = mkdtempSync(path.join(os.tmpdir(), "kecode-origin-"));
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

    const parent = mkdtempSync(path.join(os.tmpdir(), "kecode-move-"));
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
    const parent = mkdtempSync(path.join(os.tmpdir(), "kecode-move-"));
    tmp.push(parent);
    await expect(moveManaged(m.dir, parent, { activeSessions: () => 1 })).rejects.toThrow(GithubError);
    expect(existsSync(path.join(m.dir, ".git"))).toBe(true);
  });

  it("ممنوع وفيه نسخة worktree منها (تنكسر بالنقل)", async () => {
    const m = makeManaged();
    tmp.push(m.origin);
    const wt = mkdtempSync(path.join(os.tmpdir(), "kecode-wt-"));
    tmp.push(wt);
    run(m.dir, "worktree", "add", "-q", "-b", "kecode/abc12345", path.join(wt, "x"));
    const parent = mkdtempSync(path.join(os.tmpdir(), "kecode-move-"));
    tmp.push(parent);
    await expect(moveManaged(m.dir, parent, { activeSessions: () => 0 })).rejects.toThrow(/worktree/);
    expect(existsSync(path.join(m.dir, ".git"))).toBe(true);
  });

  it("ما ينقل لمجلد فيه ملفات، ولا داخل مجلد بيانات Kecode", async () => {
    const m = makeManaged();
    tmp.push(m.origin);
    const parent = mkdtempSync(path.join(os.tmpdir(), "kecode-move-"));
    tmp.push(parent);
    mkdirSync(path.join(parent, "api"));
    writeFileSync(path.join(parent, "api", "x.txt"), "x");
    await expect(moveManaged(m.dir, parent, { activeSessions: () => 0 })).rejects.toThrow(GithubError);
    await expect(moveManaged(m.dir, reposRoot(), { activeSessions: () => 0 })).rejects.toThrow(GithubError);
  });

  it("مجلد مو نسخة مُدارة مرفوض", async () => {
    const parent = mkdtempSync(path.join(os.tmpdir(), "kecode-move-"));
    tmp.push(parent);
    await expect(moveManaged(parent, os.tmpdir(), { activeSessions: () => 0 })).rejects.toThrow("مو نسخة مُدارة");
  });
});
