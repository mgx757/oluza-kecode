import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dependencyNote } from "../src/engines/instructions.js";
import { excludeLine, inspectDeps, linkDeps, originalRoot, readDepsChoice, unlinkDepsLinks, writeDepsChoice } from "../src/deps.js";
import { createWorktree, discardWorktree, removeMergedWorktree } from "../src/workspace.js";

// مستودع git مؤقت ومجلد بيانات مؤقت لكل اختبار؛ الروابط حقيقية (junction في ويندوز، رابط مجلد في غيره)
let dataDir: string;
let repo: string;

function sh(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** مستودع npm: package-lock.json متتبَّع، وnode_modules متجاهل فيه حزمة بملف */
function makeRepo(lock = "package-lock.json"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kecode-deps-repo-"));
  sh(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "Kecode Test"], ["user.email", "test@kecode.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh(dir, "config", k, v);
  writeFileSync(path.join(dir, "package.json"), "{}\n");
  writeFileSync(path.join(dir, lock), "lock-v1\n");
  writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "init");
  mkdirSync(path.join(dir, "node_modules", "pkg"), { recursive: true });
  writeFileSync(path.join(dir, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
  return dir;
}

const pkgFile = () => path.join(repo, "node_modules", "pkg", "index.js");
const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "kecode-deps-data-"));
  process.env.KECODE_DATA_DIR = dataDir;
  repo = makeRepo();
});
afterEach(() => {
  delete process.env.KECODE_DATA_DIR;
  for (const d of [dataDir, repo]) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* ويندوز ممكن يمسك ملفاً لحظات */
    }
  }
});

describe("inspectDeps", () => {
  it("يعرض الربط لو الأصل فيه node_modules وملف الـ lock مطابق", async () => {
    const { workspace, cwd } = await createWorktree(repo, "aaaa0001");
    const plan = inspectDeps(workspace.worktreePath!, cwd, repo)!;
    expect(plan.state).toBe("missing");
    expect(plan.linkTarget).toBe(path.join(repo, "node_modules"));
    expect(plan.linkReason).toBeUndefined();
    await discardWorktree(workspace);
  });

  it("ما يعرض الربط لو ملف الـ lock مختلف أو الأصل بدون node_modules", async () => {
    const { workspace, cwd } = await createWorktree(repo, "aaaa0002");
    writeFileSync(path.join(workspace.worktreePath!, "package-lock.json"), "lock-v2\n");
    expect(inspectDeps(workspace.worktreePath!, cwd, repo)!.linkReason).toMatch(/يختلف/);
    writeFileSync(path.join(workspace.worktreePath!, "package-lock.json"), "lock-v1\n");
    rmSync(path.join(repo, "node_modules"), { recursive: true });
    expect(inspectDeps(workspace.worktreePath!, cwd, repo)!.linkReason).toMatch(/ما فيه node_modules/);
    await discardWorktree(workspace);
  });

  it("pnpm: التثبيت فقط", async () => {
    rmSync(repo, { recursive: true, force: true });
    repo = makeRepo("pnpm-lock.yaml");
    const { workspace, cwd } = await createWorktree(repo, "aaaa0003");
    const plan = inspectDeps(workspace.worktreePath!, cwd, repo)!;
    expect(plan.manager).toBe("pnpm");
    expect(plan.linkTarget).toBeUndefined();
    expect(plan.linkReason).toMatch(/pnpm/);
    await discardWorktree(workspace);
  });

  it("جذر المستودع الأصلي من مجلد فرعي", () => {
    const wt = path.resolve("/w/repo");
    expect(originalRoot(wt, path.join(wt, "apps", "x"), path.resolve("/orig/apps/x"))).toBe(path.resolve("/orig"));
    expect(originalRoot(wt, wt, path.resolve("/orig"))).toBe(path.resolve("/orig"));
  });
});

describe("linkDeps", () => {
  it("ينشئ رابطاً، ويستبعده من git فما يظهر في status", async () => {
    const { workspace, cwd } = await createWorktree(repo, "bbbb0001");
    const wt = workspace.worktreePath!;
    const plan = await linkDeps(wt, cwd, repo);
    expect(plan.state).toBe("linked");
    expect(isLink(path.join(wt, "node_modules"))).toBe(true);
    expect(readFileSync(path.join(wt, "node_modules", "pkg", "index.js"), "utf8")).toContain("module.exports");
    expect(inspectDeps(wt, cwd, repo)!.state).toBe("linked");
    // git يشوف الرابط ملفاً (node_modules/ في .gitignore ما يطابقه)؛ سطر الاستبعاد يغطيه
    expect(sh(wt, "status", "--porcelain")).toBe("");
    const exclude = path.resolve(wt, sh(wt, "rev-parse", "--git-path", "info/exclude"));
    expect(readFileSync(exclude, "utf8").split(/\r?\n/)).toContain("/node_modules");
    // مرة ثانية ما تتكرر
    await expect(linkDeps(wt, cwd, repo)).rejects.toThrow(/موجودة/);
    await discardWorktree(workspace);
  });

  it("سطر الاستبعاد مرسى، وبدون شرطة أخيرة", () => {
    expect(excludeLine(".")).toBe("/node_modules");
    expect(excludeLine(path.join("apps", "web"))).toBe("/apps/web/node_modules");
  });
});

describe("أمان الحذف: الرابط ينحذف، والحزم الأصلية تبقى", () => {
  it("discardWorktree", async () => {
    const { workspace, cwd } = await createWorktree(repo, "cccc0001");
    await linkDeps(workspace.worktreePath!, cwd, repo);
    await discardWorktree(workspace);
    expect(existsSync(workspace.worktreePath!)).toBe(false);
    expect(readFileSync(pkgFile(), "utf8")).toContain("module.exports");
  });

  it("removeMergedWorktree", async () => {
    const { workspace, cwd } = await createWorktree(repo, "cccc0002");
    await linkDeps(workspace.worktreePath!, cwd, repo);
    expect(await removeMergedWorktree(workspace)).toBeNull();
    expect(existsSync(workspace.worktreePath!)).toBe(false);
    expect(readFileSync(pkgFile(), "utf8")).toContain("module.exports");
  });

  it("rmSync على مجلد فيه junction حقيقي (بدون فصل مسبق) ما يدخل فيه", async () => {
    const holder = mkdtempSync(path.join(os.tmpdir(), "kecode-deps-holder-"));
    mkdirSync(path.join(holder, "wt", "sub"), { recursive: true });
    symlinkSync(path.join(repo, "node_modules"), path.join(holder, "wt", "sub", "node_modules"), process.platform === "win32" ? "junction" : "dir");
    rmSync(holder, { recursive: true, force: true });
    expect(existsSync(holder)).toBe(false);
    expect(readFileSync(pkgFile(), "utf8")).toContain("module.exports");
  });

  it("git worktree remove --force والنسخة لسا فيها الرابط", async () => {
    const { workspace } = await createWorktree(repo, "cccc0003");
    const wt = workspace.worktreePath!;
    symlinkSync(path.join(repo, "node_modules"), path.join(wt, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    sh(repo, "worktree", "remove", "--force", "--", wt);
    // git في ويندوز يترك الرابط ومجلد النسخة وراه (ما يدخل فيه)؛ في غيره يحذف الرابط. بالحالتين الحزم الأصلية باقية
    expect(readFileSync(pkgFile(), "utf8")).toContain("module.exports");
    expect(sh(repo, "worktree", "list")).not.toContain("cccc0003");
    if (existsSync(wt)) {
      expect(unlinkDepsLinks(wt)).toBe(1);
      rmSync(path.dirname(wt), { recursive: true, force: true });
    }
    expect(readFileSync(pkgFile(), "utf8")).toContain("module.exports");
    sh(repo, "branch", "-D", workspace.branch!);
  });

  it("unlinkDepsLinks يحذف الروابط بس (حتى المتداخلة) ويترك node_modules الحقيقي", () => {
    const wt = mkdtempSync(path.join(os.tmpdir(), "kecode-deps-wt-"));
    mkdirSync(path.join(wt, "apps", "web"), { recursive: true });
    mkdirSync(path.join(wt, "real", "node_modules"), { recursive: true });
    writeFileSync(path.join(wt, "real", "node_modules", "x.js"), "x");
    const type = process.platform === "win32" ? "junction" : "dir";
    symlinkSync(path.join(repo, "node_modules"), path.join(wt, "node_modules"), type);
    symlinkSync(path.join(repo, "node_modules"), path.join(wt, "apps", "web", "node_modules"), type);
    expect(unlinkDepsLinks(wt)).toBe(2);
    expect(existsSync(path.join(wt, "node_modules"))).toBe(false);
    expect(existsSync(path.join(wt, "apps", "web", "node_modules"))).toBe(false);
    expect(existsSync(path.join(wt, "real", "node_modules", "x.js"))).toBe(true);
    expect(readFileSync(pkgFile(), "utf8")).toContain("module.exports");
    rmSync(wt, { recursive: true, force: true });
  });
});

describe("تذكّر الاختيار وسطر التعليمات", () => {
  it("يحفظ الاختيار لكل مشروع ويرفض القيم الغريبة", () => {
    expect(readDepsChoice("abc123")).toBeNull();
    writeDepsChoice("abc123", repo, "link");
    expect(readDepsChoice("abc123")).toBe("link");
    expect(() => writeDepsChoice("abc123", repo, "rm" as never)).toThrow();
    expect(() => writeDepsChoice("../x", repo, "ignore")).toThrow();
  });

  it("سطر تعليمات الوكيل حسب الحالة", () => {
    expect(dependencyNote("linked")).toMatch(/linked/);
    expect(dependencyNote("installed")).toMatch(/installed/);
    expect(dependencyNote("missing")).toMatch(/Do not try to install/);
  });
});
