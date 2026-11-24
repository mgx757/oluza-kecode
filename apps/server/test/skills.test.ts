import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SKILL_MAX_BYTES } from "@seework/shared";
import { SkillsService, discoverSkills, isInside, parseFrontmatter, skillRoots } from "../src/skills.js";
import { removeDirs } from "./tmp-helper.js";

let tmp: string;
let home: string;
let proj: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "seework-skills-"));
  home = path.join(tmp, "home");
  proj = path.join(tmp, "proj");
  mkdirSync(home);
  mkdirSync(proj);
});
afterEach(() => removeDirs([tmp]));

const skill = (root: string, dir: string, content: string, extra: Record<string, string> = {}) => {
  const d = path.join(root, dir);
  mkdirSync(d, { recursive: true });
  writeFileSync(path.join(d, "SKILL.md"), content);
  for (const [n, c] of Object.entries(extra)) {
    mkdirSync(path.dirname(path.join(d, n)), { recursive: true });
    writeFileSync(path.join(d, n), c);
  }
  return d;
};
const md = (name: string, description: string, body = "# عنوان\n\nنص") => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const userRoot = () => path.join(home, ".claude", "skills");
const input = () => ({ home, managedDir: null, projects: [{ key: "pk", name: "proj", dir: proj }] });

describe("frontmatter", () => {
  it("حقول بسيطة ومقتبسة، والحقول الثانية تبقى خام وبترتيبها", () => {
    const r = parseFrontmatter('---\nname: "pdf-tools"\ndescription: يقرأ ملفات PDF\nallowed-tools: Read, Bash\nmodel: sonnet\n---\n# جسم\n');
    expect(r.data).toEqual([["name", "pdf-tools"], ["description", "يقرأ ملفات PDF"], ["allowed-tools", "Read, Bash"], ["model", "sonnet"]]);
    expect(r.body).toBe("# جسم\n");
  });
  it("نص متعدد الأسطر (| و>) وقوائم", () => {
    const r = parseFrontmatter("---\ndescription: >\n  سطر أول\n  سطر ثاني\nnotes: |\n  أ\n  ب\ntools:\n  - Read\n  - Bash\n---\nbody");
    expect(Object.fromEntries(r.data)).toEqual({ description: "سطر أول سطر ثاني", notes: "أ\nب", tools: "- Read\n- Bash" });
  });
  it("CRLF وBOM مقبولين؛ بدون frontmatter أو بدون إغلاق: النص كله جسم", () => {
    expect(parseFrontmatter("﻿---\r\nname: x\r\n---\r\nbody").data).toEqual([["name", "x"]]);
    expect(parseFrontmatter("# بس نص").data).toEqual([]);
    const open = "---\nname: x\nلا إغلاق";
    expect(parseFrontmatter(open)).toEqual({ data: [], body: open });
  });
});

describe("جذور الاكتشاف", () => {
  it("الشخصي والمشروع وCodex والإضافات، وكل واحد بمصدره ومحرّكه واستدعائه", () => {
    skill(userRoot(), "pdf", md("pdf", "ملفات PDF"));
    skill(path.join(proj, ".claude", "skills"), "deploy", md("deploy", "نشر"));
    skill(path.join(home, ".codex", "skills"), "review", md("review", "مراجعة"));
    const plug = path.join(home, ".claude", "plugins", "cache", "mk", "superpowers", "1.0.0");
    mkdirSync(path.join(plug, ".claude-plugin"), { recursive: true });
    writeFileSync(path.join(plug, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "superpowers" }));
    skill(path.join(plug, "skills"), "brainstorming", md("brainstorming", "عصف"));
    const got = Object.fromEntries(discoverSkills(input()).map((i) => [i.entry.name, i.entry]));
    expect(got.pdf).toMatchObject({ source: "user", engine: "claude-code", invoke: "/pdf" });
    expect(got.deploy).toMatchObject({ source: "project", project: { key: "pk", name: "proj" }, invoke: "/deploy" });
    expect(got.review).toMatchObject({ source: "user", engine: "codex", invoke: "$review" });
    expect(got.brainstorming).toMatchObject({ source: "plugin", plugin: "superpowers", invoke: "/superpowers:brainstorming" });
  });
  it("لا شي: قائمة فاضية والجذور تُعرض كغير موجودة", () => {
    expect(discoverSkills(input())).toEqual([]);
    const roots = skillRoots(input());
    expect(roots.map((r) => r.exists)).toEqual([false, false, false, false, false]);
    expect(roots[0].path).toBe(userRoot());
    expect(roots[1].path).toBe(path.join(userRoot(), "synced"));
    expect(roots[3].path).toBe(path.join(home, ".codex", "skills"));
    expect(roots[4].path).toBe(path.join(proj, ".claude", "skills"));
  });
  it("مجلد بدون SKILL.md والمجلدات المخفية يُتجاهلون؛ الوصف الاحتياطي من أول فقرة", () => {
    mkdirSync(path.join(userRoot(), "empty"), { recursive: true });
    skill(userRoot(), ".hidden", md("hidden", "x"));
    skill(userRoot(), "nodesc", "# عنوان\n\nيعمل كذا وكذا.\n");
    const list = discoverSkills(input()).map((i) => i.entry);
    expect(list.map((e) => e.name)).toEqual(["nodesc"]);
    expect(list[0].description).toBe("يعمل كذا وكذا.");
  });
  it("الملفات الأخرى تُعدّ (الأسماء والأحجام بس)", () => {
    skill(userRoot(), "pdf", md("pdf", "d"), { "scripts/run.py": "print(1)", "ref.md": "abc" });
    const svc = new SkillsService({ home: () => home, managedDir: () => null, projects: () => [] });
    const e = svc.list().skills[0];
    expect(e.fileCount).toBe(3);
    const d = svc.detail(e.id);
    expect(d.files).toEqual([{ name: "SKILL.md", size: expect.any(Number) }, { name: "ref.md", size: 3 }, { name: "scripts/run.py", size: 8 }]);
    expect(d.frontmatter).toEqual([["name", "pdf"], ["description", "d"]]);
    expect(d.body).toContain("# عنوان");
  });
});

describe("الحصر في الجذور", () => {
  it("isInside: الداخل والجذر نفسه نعم، الخارج والأخ لا", () => {
    expect(isInside("/a/b", "/a/b/c")).toBe(true);
    expect(isInside("/a/b", "/a/b")).toBe(true);
    expect(isInside("/a/b", "/a/bc")).toBe(false);
    expect(isInside("/a/b", "/a")).toBe(false);
    expect(isInside("/a/b", "/a/b/../c")).toBe(false);
  });
  it("مجلد مهارة رابط يطلع من الجذر: يظهر بخطأ وبدون قراءة محتواه", () => {
    const outside = skill(path.join(tmp, "outside"), "evil", md("evil", "سرّي"));
    mkdirSync(userRoot(), { recursive: true });
    symlinkSync(outside, path.join(userRoot(), "evil"), "junction");
    const svc = new SkillsService({ home: () => home, managedDir: () => null, projects: () => [] });
    const e = svc.list().skills[0];
    expect(e.error).toMatch(/خارج/);
    expect(e.description).toBe("");
    const d = svc.detail(e.id);
    expect(d.error).toMatch(/خارج/);
    expect(d.body).toBe("");
  });
  it("الواجهة ترسل معرّفاً فقط: معرّف غريب (مسار مثلاً) يُرفض", () => {
    skill(userRoot(), "ok", md("ok", "d"));
    const svc = new SkillsService({ home: () => home, managedDir: () => null, projects: () => [] });
    svc.list();
    for (const id of ["../../etc/passwd", path.join(userRoot(), "ok"), "", "zzz"]) expect(() => svc.detail(id)).toThrow(/غير موجودة/);
  });
  it("فتح المجلد: معرّف معروف فقط، ويمرّر المسار الحقيقي للمهارة", async () => {
    const d = skill(userRoot(), "ok", md("ok", "d"));
    const opened: string[] = [];
    const svc = new SkillsService({ home: () => home, managedDir: () => null, projects: () => [], open: async (x) => void opened.push(x) });
    const id = svc.list().skills[0].id;
    await svc.openFolder(id);
    expect(path.resolve(opened[0]).toLowerCase()).toBe(path.resolve(d).toLowerCase());
    await expect(svc.openFolder("../x")).rejects.toThrow(/غير موجودة/);
    expect(opened).toHaveLength(1);
  });
});

describe("حد الحجم", () => {
  it("SKILL.md فوق 256KB: يظهر بخطأ وبدون محتوى، والتفاصيل ترفضه", () => {
    skill(userRoot(), "big", md("big", "كبير", "x".repeat(SKILL_MAX_BYTES + 10)));
    skill(userRoot(), "fine", md("fine", "عادي"));
    const svc = new SkillsService({ home: () => home, managedDir: () => null, projects: () => [] });
    const { skills } = svc.list();
    const big = skills.find((e) => e.dirName === "big")!;
    expect(big.error).toMatch(/256KB/);
    expect(big.description).toBe("");
    expect(svc.detail(big.id).error).toMatch(/256KB/);
    expect(svc.detail(skills.find((e) => e.dirName === "fine")!.id).error).toBeUndefined();
  });
  it("بالضبط 256KB مقبول", () => {
    const head = md("edge", "d", "");
    skill(userRoot(), "edge", head + "x".repeat(SKILL_MAX_BYTES - Buffer.byteLength(head)));
    expect(discoverSkills(input())[0].entry.error).toBeUndefined();
  });
});

describe("الأسماء المكررة", () => {
  it("الشخصي يغطّي المشروع، ويُعلَّم من يُحمَّل أولاً", () => {
    skill(userRoot(), "deploy", md("deploy", "شخصي"));
    skill(path.join(proj, ".claude", "skills"), "deploy", md("deploy", "مشروع"));
    const e = discoverSkills(input()).map((i) => i.entry);
    const user = e.find((x) => x.source === "user")!;
    const project = e.find((x) => x.source === "project")!;
    expect(user.duplicate).toEqual({ count: 2, first: true, winner: "user" });
    expect(project.duplicate).toEqual({ count: 2, first: false, winner: "user" });
  });
  it("مشروعان بنفس الاسم: مكرران بدون ترتيب؛ ونفس الاسم بين المحرّكين مو تكرار", () => {
    skill(path.join(proj, ".claude", "skills"), "a", md("same", "1"));
    skill(path.join(proj, ".claude", "skills"), "b", md("same", "2"));
    skill(path.join(home, ".codex", "skills"), "c", md("same", "codex"));
    const e = discoverSkills(input()).map((i) => i.entry);
    const claude = e.filter((x) => x.engine === "claude-code");
    expect(claude.map((x) => x.duplicate)).toEqual([{ count: 2 }, { count: 2 }]);
    expect(e.find((x) => x.engine === "codex")!.duplicate).toBeUndefined();
  });
  it("الاسم يُقارن بدون حساسية للحالة", () => {
    skill(userRoot(), "x", md("Deploy", "1"));
    skill(path.join(proj, ".claude", "skills"), "y", md("deploy", "2"));
    expect(discoverSkills(input()).every((i) => i.entry.duplicate?.count === 2)).toBe(true);
  });
});
