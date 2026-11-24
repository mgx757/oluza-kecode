import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRAIN_INJECT_MAX_BYTES, BRAIN_MAX_BYTES, BRAIN_MAX_DOCS } from "@seework/shared";
import { BrainError, brainDir, brainPreview, setGitRunnerForTests, buildBrainPrompt, gitRootCommit, pathKey, onBrainChange, previewApplied, projectKey, readDocs, saveDocs, type BrainChange } from "../src/brain.js";

const doc = (title: string, content = "x") => ({ id: title, title, content, updatedAt: 0 });
let proj: string;
beforeEach(() => {
  process.env.SEEWORK_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "seework-brain-"));
  proj = path.join(os.tmpdir(), "some-project-" + Math.random());
});

describe("تخزين عقل المشروع", () => {
  it("يحفظ ويقرأ كل مخزن على حدة داخل مجلد البيانات", () => {
    saveDocs("project", [doc("A", "aa")], proj);
    saveDocs("global", [doc("G", "gg")]);
    expect(readDocs("project", proj).map((d) => d.title)).toEqual(["A"]);
    expect(readDocs("global").map((d) => d.title)).toEqual(["G"]);
    expect(readDocs("project", path.join(proj, "other"))).toEqual([]);
    expect(projectKey(proj)).toMatch(/^[0-9a-f]{32}$/);
  });
  it("بدون ملف = قائمة فاضية", () => {
    expect(readDocs("global")).toEqual([]);
  });
});

describe("الحدود", () => {
  it("أكثر من 50 وثيقة مرفوض", () => {
    const many = Array.from({ length: BRAIN_MAX_DOCS + 1 }, (_, i) => doc(`d${i}`));
    expect(() => saveDocs("global", many)).toThrow(BrainError);
    expect(() => saveDocs("global", many.slice(0, BRAIN_MAX_DOCS))).not.toThrow();
  });
  it("أكثر من 100 كيلوبايت مرفوض", () => {
    expect(() => saveDocs("global", [doc("big", "a".repeat(BRAIN_MAX_BYTES))])).toThrow(/كيلوبايت/);
    expect(() => saveDocs("global", [doc("ok", "a".repeat(BRAIN_MAX_BYTES - 10))])).not.toThrow();
  });
  it("عنوان فاضي أو شكل غلط مرفوض والمحفوظ ما يتغير", () => {
    saveDocs("global", [doc("keep")]);
    expect(() => saveDocs("global", [doc("  ")])).toThrow(BrainError);
    expect(() => saveDocs("global", [{ title: 1 }])).toThrow(BrainError);
    expect(() => saveDocs("global", "no")).toThrow(BrainError);
    expect(readDocs("global").map((d) => d.title)).toEqual(["keep"]);
  });
});

describe("الحقن والمعاينة", () => {
  it("العامة أولاً ثم المشروع، وكل وثيقة موسومة بمصدرها", () => {
    saveDocs("project", [doc("P1", "project body")], proj);
    saveDocs("global", [doc("G1", "global body")]);
    const text = buildBrainPrompt(proj)!;
    expect(text.indexOf("[Global rule] G1")).toBeGreaterThan(-1);
    expect(text.indexOf("[Global rule] G1")).toBeLessThan(text.indexOf("[Project doc] P1"));
    expect(text).toContain("global body");
    expect(text).toContain("project body");
  });
  it("بدون وثائق = null", () => {
    expect(buildBrainPrompt(proj)).toBeNull();
  });
  it("المعاينة بنفس ترتيب الحقن مع المصدر، وتتجاهل الوثائق الفاضية", () => {
    saveDocs("project", [doc("P1")], proj);
    saveDocs("global", [doc("G1"), doc("G2"), doc("empty", "  ")]);
    expect(previewApplied(proj).map((a) => `${a.source}:${a.title}`)).toEqual(["global:G1", "global:G2", "project:P1"]);
  });
});

describe("حدث النشاط", () => {
  it("يُبث عند الإضافة والتعديل والحذف فقط", () => {
    const events: BrainChange[] = [];
    const off = onBrainChange((c) => events.push(c));
    saveDocs("global", [doc("A", "1")]);
    saveDocs("global", [doc("A", "1")]);
    saveDocs("global", [doc("A", "2")]);
    saveDocs("global", []);
    off();
    expect(events.map((e) => [e.added, e.changed, e.removed])).toEqual([[["A"], [], []], [[], ["A"], []], [[], [], ["A"]]]);
  });
});

describe("هوية المشروع: أول commit في المستودع", () => {
  const sh = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 }).trim();
  const mkRepo = () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-brain-repo-"));
    sh(dir, "init", "-q", "-b", "main");
    for (const [k, v] of [["user.name", "T"], ["user.email", "t@seework.local"], ["commit.gpgsign", "false"]]) sh(dir, "config", k, v);
    writeFileSync(path.join(dir, "a.txt"), "1\n");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-q", "-m", "first");
    writeFileSync(path.join(dir, "a.txt"), "2\n");
    sh(dir, "commit", "-qam", "second");
    return dir;
  };

  it("مستودع: المفتاح من أول commit، وgitRootCommit يرجّعه", () => {
    const repo = mkRepo();
    expect(gitRootCommit(repo)).toBe(sh(repo, "rev-list", "--max-parents=0", "HEAD").split("\n")[0]);
    expect(projectKey(repo)).not.toBe(pathKey(repo));
  });

  it("نسخة worktree وclone ونقل المجلد = نفس المفتاح ونفس الوثائق", () => {
    const repo = mkRepo();
    saveDocs("project", [doc("P", "shared")], repo);
    const wt = path.join(os.tmpdir(), "seework-brain-wt-" + Math.random().toString(36).slice(2));
    sh(repo, "worktree", "add", "-q", "-b", "wt", wt);
    const clone = path.join(os.tmpdir(), "seework-brain-clone-" + Math.random().toString(36).slice(2));
    sh(os.tmpdir(), "clone", "-q", repo, clone);
    expect(projectKey(wt)).toBe(projectKey(repo));
    expect(projectKey(clone)).toBe(projectKey(repo));
    expect(readDocs("project", wt).map((d) => d.title)).toEqual(["P"]);
    expect(buildBrainPrompt(wt)).toContain("shared");
  });

  it("مجلد غير git (أو git بدون commit): بصمة المسار", () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), "seework-brain-plain-"));
    expect(gitRootCommit(plain)).toBeNull();
    expect(projectKey(plain)).toBe(pathKey(plain));
    const empty = mkdtempSync(path.join(os.tmpdir(), "seework-brain-empty-"));
    sh(empty, "init", "-q");
    expect(projectKey(empty)).toBe(pathKey(empty));
  });

  it("هجرة: مخزن قديم بمفتاح المسار ينتقل لمفتاح المستودع عند أول تحميل", () => {
    const repo = mkRepo();
    const legacy = path.join(brainDir(), "projects", `${pathKey(repo)}.json`);
    mkdirSync(path.dirname(legacy), { recursive: true });
    writeFileSync(legacy, JSON.stringify({ v: 1, docs: [doc("Old", "legacy text")] }));
    expect(readDocs("project", repo).map((d) => d.title)).toEqual(["Old"]);
    expect(existsSync(legacy)).toBe(false);
    expect(existsSync(path.join(brainDir(), "projects", `${projectKey(repo)}.json`))).toBe(true);
    // ما نكتب فوق مخزن جديد موجود
    writeFileSync(legacy, JSON.stringify({ v: 1, docs: [doc("Stale")] }));
    expect(readDocs("project", repo).map((d) => d.title)).toEqual(["Old"]);
  });
});

describe("ميزانية الحقن (32 كيلوبايت مشتركة)", () => {
  const big = (title: string, kb: number) => doc(title, "a".repeat(kb * 1024));

  it("تحت السقف: كله ينحقن، وتقدير التوكنز = أحرف النص المحقون / 4", () => {
    saveDocs("global", [doc("G", "global body")]);
    saveDocs("project", [doc("P", "project body")], proj);
    const { applied, budget } = brainPreview(proj);
    expect(budget.over).toBe(false);
    expect(budget.dropped).toEqual([]);
    expect(applied.some((a) => a.dropped)).toBe(false);
    expect(budget.tokens).toBe(Math.ceil(buildBrainPrompt(proj)!.length / 4));
    expect(budget.injectedBytes).toBeLessThanOrEqual(budget.capBytes);
  });

  it("فوق السقف: يُحقن لحد السقف (العامة أولاً) والمسقَط يتسجّل، والحفظ ما انرفض", () => {
    saveDocs("global", [big("G1", 20), big("G2", 20)]);
    saveDocs("project", [big("P1", 1)], proj);
    const prompt = buildBrainPrompt(proj)!;
    expect(prompt).toContain("[Global rule] G1");
    expect(prompt).not.toContain("[Global rule] G2");
    // P1 صغيرة وتدخل لو تُركت لوحدها، لكن ما نقفز فوق وثيقة أعلى أولوية أُسقطت
    expect(prompt).not.toContain("[Project doc] P1");
    const { applied, budget } = brainPreview(proj);
    expect(budget.over).toBe(true);
    expect(budget.dropped.map((d) => `${d.source}:${d.title}`)).toEqual(["global:G2", "project:P1"]);
    expect(applied.filter((a) => a.dropped).map((a) => a.title)).toEqual(["G2", "P1"]);
    expect(budget.injectedBytes).toBeLessThanOrEqual(budget.capBytes);
    expect(budget.totalBytes).toBeGreaterThan(budget.capBytes);
    expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(BRAIN_INJECT_MAX_BYTES);
  });

  it("وثيقة وحدها أكبر من السقف: تُسقط ويبقى الباقي بدون حقن، والحدود لكل مخزن ثابتة", () => {
    expect(() => saveDocs("global", [big("Huge", 99)])).not.toThrow();
    expect(buildBrainPrompt(proj)).toBeNull();
    expect(brainPreview(proj).budget.dropped.map((d) => d.title)).toEqual(["Huge"]);
    expect(() => saveDocs("global", [big("TooBig", 101)])).toThrow(BrainError);
  });
});

describe("ذاكرة مفتاح المشروع", () => {
  afterEach(() => setGitRunnerForTests());
  const ROOT = "a".repeat(40);

  it("النجاح يُخزَّن لكل مسار: النداء الثاني يتخطى git", () => {
    let calls = 0;
    setGitRunnerForTests(() => (calls++, ROOT));
    const k1 = projectKey(proj);
    const k2 = projectKey(proj);
    expect(k1).toBe(k2);
    expect(k1).not.toBe(pathKey(proj));
    expect(calls).toBe(1);
    projectKey(path.join(proj, "other"));
    expect(calls).toBe(2);
  });

  it("فشل git أو مهلته: مفتاح المسار لهذي المرة بدون تخزين، والنجاح بعده يتخزّن", () => {
    let calls = 0;
    let fail = true;
    setGitRunnerForTests(() => {
      calls++;
      if (fail) throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
      return ROOT;
    });
    expect(projectKey(proj)).toBe(pathKey(proj));
    expect(projectKey(proj)).toBe(pathKey(proj));
    expect(calls).toBe(2); // الفشل ما انخزّن
    fail = false;
    const good = projectKey(proj);
    expect(good).not.toBe(pathKey(proj));
    expect(projectKey(proj)).toBe(good);
    expect(calls).toBe(3);
  });

  it("«مو مستودع git» نهائي: يتخزّن مفتاح المسار والنداء الثاني يتخطى git", () => {
    let calls = 0;
    setGitRunnerForTests(() => {
      calls++;
      throw Object.assign(new Error("Command failed"), { status: 128, stderr: "fatal: not a git repository (or any of the parent directories): .git" });
    });
    expect(projectKey(proj)).toBe(pathKey(proj));
    expect(projectKey(proj)).toBe(pathKey(proj));
    expect(calls).toBe(1);
  });

  it("مستودع بدون commit ما يتخزّن (ممكن يصير فيه commit)", () => {
    let calls = 0;
    setGitRunnerForTests(() => {
      calls++;
      throw Object.assign(new Error("Command failed"), { status: 128, stderr: "fatal: ambiguous argument 'HEAD': unknown revision" });
    });
    projectKey(proj);
    projectKey(proj);
    expect(calls).toBe(2);
  });
});
