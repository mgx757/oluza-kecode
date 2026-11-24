import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, existsSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { GIT_STATUS_TIMEOUT_MS, detectSource, parseStatus, readGitInfo, webUrl } from "../src/projectGit.js";
import { addProject, autoRegister, clearRegistryForTests, listRegistry, removeProject } from "../src/projectRegistry.js";
import { isOpenTask } from "@seework/shared";

describe("مصدر المشروع", () => {
  it("github.com بكل الصيغ = GitHub", () => {
    for (const r of ["https://github.com/o/r.git", "git@github.com:o/r.git", "ssh://git@github.com/o/r", "https://user:tok@github.com/o/r", "HTTPS://GitHub.com/o/r/"]) expect(detectSource(r)).toBe("github");
  });
  it("remote ثاني = Git، وبدون remote = محلي", () => {
    expect(detectSource("https://gitlab.com/o/r.git")).toBe("git");
    expect(detectSource("git@example.org:o/r")).toBe("git");
    expect(detectSource("/srv/git/r.git")).toBe("git");
    expect(detectSource("notgithub.com.evil.io:o/r")).toBe("git");
    expect(detectSource("")).toBe("local");
    expect(detectSource(undefined)).toBe("local");
  });
  it("رابط الويب بدون بيانات دخول، والمسار المحلي بدون رابط", () => {
    expect(webUrl("https://user:secret@github.com/o/r.git")).toBe("https://github.com/o/r");
    expect(webUrl("git@gitlab.com:g/s/r.git")).toBe("https://gitlab.com/g/s/r");
    expect(webUrl("/srv/git/r.git")).toBeNull();
    expect(webUrl("C:\repos\r")).toBeNull();
    expect(webUrl("file:///x/y")).toBeNull();
  });
});

describe("تحليل git status", () => {
  it("فرع ومتقدم/متأخر وعدد الملفات", () => {
    const t = ["# branch.oid abc", "# branch.head main", "# branch.upstream origin/main", "# branch.ab +2 -1", "1 .M N... 100644 100644 100644 a b src/a.ts", "? new.txt", "u UU N... 1 2 3 4 c d e f"].join("\n");
    expect(parseStatus(t)).toEqual({ branch: "main", changed: 3, ahead: 2, behind: 1, hasUpstream: true });
  });
  it("نظيف بدون upstream، وdetached", () => {
    expect(parseStatus("# branch.oid x\n# branch.head dev\n")).toEqual({ branch: "dev", changed: 0, hasUpstream: false });
    expect(parseStatus("# branch.head (detached)\n")).toMatchObject({ detached: true, changed: 0 });
  });
});

describe("قراءة حالة git من مجلدات فعلية", () => {
  let tmp: string;
  beforeEach(() => void (tmp = mkdtempSync(path.join(os.tmpdir(), "seework-pg-"))));
  const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, stdio: "pipe", timeout: 20_000 });

  it("مجلد غير git → ليس مستودعاً", async () => {
    expect(await readGitInfo(tmp)).toMatchObject({ isRepo: false });
  });
  it("مستودع بتعديل وremote", async () => {
    g(tmp, "init", "-q", "-b", "main");
    writeFileSync(path.join(tmp, "a.txt"), "1");
    g(tmp, "add", ".");
    g(tmp, "commit", "-qm", "x");
    g(tmp, "remote", "add", "origin", "https://github.com/o/r.git");
    writeFileSync(path.join(tmp, "b.txt"), "2");
    const info = await readGitInfo(tmp);
    expect(info).toMatchObject({ isRepo: true, branch: "main", changed: 1, remote: "https://github.com/o/r.git", hasUpstream: false });
    expect(info.lastCommitAt).toBeGreaterThan(Date.now() - 60_000);
  });
  it("مستودع فاضي بدون commit ما يفشل", async () => {
    g(tmp, "init", "-q", "-b", "main");
    expect(await readGitInfo(tmp)).toMatchObject({ isRepo: true, branch: "main", changed: 0 });
  });
  it("المهلة ترجع error=timeout بدون ما ترمي", async () => {
    g(tmp, "init", "-q");
    expect(GIT_STATUS_TIMEOUT_MS).toBe(5000);
    const info = await readGitInfo(tmp, { timeoutMs: 1 });
    expect(info.error).toBe("timeout");
  });
});

describe("سجل المشاريع", () => {
  let a: string;
  let b: string;
  beforeEach(() => {
    clearRegistryForTests();
    a = mkdtempSync(path.join(os.tmpdir(), "seework-reg-a-"));
    b = mkdtempSync(path.join(os.tmpdir(), "seework-reg-b-"));
  });
  it("التسجيل التلقائي لمجلدات الجلسات بدون تكرار", () => {
    expect(autoRegister([a, a, b])).toBe(true);
    expect(autoRegister([a])).toBe(false);
    expect(listRegistry().map((p) => p.dir).sort()).toEqual([a, b].sort());
  });
  it("الإزالة تخفي من القائمة بدون مسح ملفات، والتسجيل التلقائي ما يرجّعه، والإضافة الصريحة ترجّعه", () => {
    autoRegister([a]);
    expect(removeProject(a)).toBe(true);
    expect(existsSync(a)).toBe(true);
    expect(listRegistry()).toHaveLength(0);
    expect(autoRegister([a])).toBe(false);
    expect(listRegistry()).toHaveLength(0);
    addProject(a);
    expect(listRegistry()).toHaveLength(1);
    expect(removeProject(path.join(a, "nope"))).toBe(false);
  });
});

describe("عدّاد المهام المفتوحة", () => {
  it("جديدة وقيد التنفيذ وبانتظار المراجعة فقط", () => {
    const n = ["new", "running", "review", "done", "failed"].filter((s) => isOpenTask({ status: s })).length;
    expect(n).toBe(3);
  });
});
