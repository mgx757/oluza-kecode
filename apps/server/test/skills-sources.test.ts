import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SkillsService, discoverSkills, nestedSkillDirs, skillRoots } from "../src/skills.js";
import { removeDirs } from "./tmp-helper.js";

// مصادر المهارات حسب وثائق Claude Code: الإضافات (مساحة اسم)، synced (الحساب)، المتداخلة، المؤسسة، الأعلام

let tmp: string;
let home: string;
let proj: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "seework-skills2-"));
  home = path.join(tmp, "home");
  proj = path.join(tmp, "proj");
  mkdirSync(home);
  mkdirSync(proj);
});
afterEach(() => removeDirs([tmp]));

const skill = (root: string, dir: string, content: string) => {
  const d = path.join(root, dir);
  mkdirSync(d, { recursive: true });
  writeFileSync(path.join(d, "SKILL.md"), content);
  return d;
};
const md = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n\nنص\n`;
const userRoot = () => path.join(home, ".claude", "skills");
const projSkills = () => path.join(proj, ".claude", "skills");
const managed = () => path.join(tmp, "managed");
const input = (withManaged = false) => ({ home, managedDir: withManaged ? managed() : null, projects: [{ key: "pk", name: "proj", dir: proj }] });
const plugin = (name: string, version: string) => {
  const plug = path.join(home, ".claude", "plugins", "cache", "mk", name, version);
  mkdirSync(path.join(plug, ".claude-plugin"), { recursive: true });
  writeFileSync(path.join(plug, ".claude-plugin", "plugin.json"), JSON.stringify({ name }));
  return path.join(plug, "skills");
};
const entries = (withManaged = false) => discoverSkills(input(withManaged)).map((i) => i.entry);

describe("مهارات الإضافات: مساحة اسم ولا تتعارض", () => {
  it("الاستدعاء /<الإضافة>:<المهارة>، وما تُعدّ مكررة مع الشخصي أو المشروع بنفس الاسم", () => {
    skill(plugin("acme", "1.0.0"), "deploy", md("deploy", "إضافة"));
    skill(userRoot(), "deploy", md("deploy", "شخصي"));
    skill(projSkills(), "deploy", md("deploy", "مشروع"));
    const e = entries();
    const p = e.find((x) => x.source === "plugin")!;
    expect(p.invoke).toBe("/acme:deploy");
    expect(p.duplicate).toBeUndefined();
    expect(e.filter((x) => x.duplicate).map((x) => x.source).sort()).toEqual(["project", "user"]);
  });
  it("نسختان من نفس الإضافة (نفس الاستدعاء): مكرر بلا ترتيب", () => {
    for (const v of ["1.0.0", "2.0.0"]) skill(plugin("acme", v), "x", md("x", v));
    expect(entries().map((x) => x.duplicate)).toEqual([{ count: 2 }, { count: 2 }]);
  });
});

describe("مهارات الحساب (synced)", () => {
  it("synced مو مهارة؛ اللي داخله مصدره «الحساب» بالاسم المجرّد", () => {
    skill(userRoot(), "synced", md("synced", "ما يُعامل مهارة"));
    skill(path.join(userRoot(), "synced"), "from-web", md("from-web", "من claude.ai"));
    skill(userRoot(), "mine", md("mine", "شخصي"));
    const e = entries();
    expect(e.map((x) => x.name).sort()).toEqual(["from-web", "mine"]);
    expect(e.find((x) => x.name === "from-web")).toMatchObject({ source: "account", invoke: "/from-web" });
    expect(e.find((x) => x.name === "mine")!.source).toBe("user");
  });
  it("synced رابط يطلع من الجذر: ما نقرأ محتواه", () => {
    const outside = skill(path.join(tmp, "outside"), "evil", md("evil", "سرّي"));
    mkdirSync(userRoot(), { recursive: true });
    symlinkSync(path.dirname(outside), path.join(userRoot(), "synced"), "junction");
    const e = entries();
    expect(e.length).toBeGreaterThan(0);
    expect(e.every((x) => x.error && x.description === "")).toBe(true);
  });
  it("الشخصي ثم الحساب ثم المشروع: الشخصي يفوز", () => {
    skill(path.join(userRoot(), "synced"), "same", md("same", "حساب"));
    skill(projSkills(), "same", md("same", "مشروع"));
    skill(userRoot(), "same", md("same", "شخصي"));
    const e = Object.fromEntries(entries().map((x) => [x.source, x.duplicate]));
    expect(e).toEqual({
      user: { count: 3, first: true, winner: "user" },
      account: { count: 3, first: false, winner: "user" },
      project: { count: 3, first: false, winner: "user" },
    });
  });
});

describe("مهارات المشروع المتداخلة", () => {
  it("الجذر والمتداخلة تُحمَّل معاً، والمتداخلة باسم المجلد الفرعي (/apps/web:deploy)، بدون تكرار بينها", () => {
    skill(projSkills(), "deploy", md("deploy", "جذر"));
    skill(path.join(proj, "apps", "web", ".claude", "skills"), "deploy", md("deploy", "ويب"));
    skill(path.join(proj, "packages", "ui", "docs", ".claude", "skills"), "lint", md("lint", "عمق 3"));
    const e = entries();
    expect(e.map((x) => x.invoke).sort()).toEqual(["/apps/web:deploy", "/deploy", "/packages/ui/docs:lint"]);
    expect(e.find((x) => x.invoke === "/apps/web:deploy")).toMatchObject({ source: "project", subdir: "apps/web", project: { key: "pk" } });
    expect(e.some((x) => x.duplicate)).toBe(false);
  });
  it("يتخطى node_modules وdist وgit، ولا يتجاوز عمق 4", () => {
    for (const d of ["node_modules/x", "dist/x", ".git/x"]) skill(path.join(proj, d, ".claude", "skills"), "hidden", md("hidden", "x"));
    skill(path.join(proj, "a", "b", "c", "d", ".claude", "skills"), "depth4", md("depth4", "ok"));
    skill(path.join(proj, "a", "b", "c", "d", "e", ".claude", "skills"), "depth5", md("depth5", "كثير"));
    expect(entries().map((x) => x.invoke)).toEqual(["/a/b/c/d:depth4"]);
  });
  it("الجذر نفسه ليس «متداخلاً»", () => {
    skill(projSkills(), "root", md("root", "x"));
    expect(nestedSkillDirs(proj)).toEqual([]);
  });
  it("المتداخلة محصورة بجذر مجلد مهاراتها (رابط يطلع منه يُرفض)", () => {
    const outside = skill(path.join(tmp, "outside"), "evil", md("evil", "سرّي"));
    const sk = path.join(proj, "apps", "web", ".claude", "skills");
    mkdirSync(sk, { recursive: true });
    symlinkSync(outside, path.join(sk, "evil"), "junction");
    const e = entries();
    expect(e).toHaveLength(1);
    expect(e[0].error).toMatch(/خارج/);
  });
  it("تفاصيل المتداخلة تُقرأ عبر الخدمة (محصورة بجذرها)", () => {
    skill(path.join(proj, "apps", "web", ".claude", "skills"), "deploy", md("deploy", "ويب"));
    const svc = new SkillsService({ home: () => home, managedDir: () => null, projects: () => [{ key: "pk", name: "proj", dir: proj }] });
    const e = svc.list().skills[0];
    expect(svc.detail(e.id).frontmatter).toEqual([["name", "deploy"], ["description", "ويب"]]);
  });
});

describe("مهارات المؤسسة", () => {
  it("من مجلد الإعدادات المُدارة، مصدرها «المؤسسة»", () => {
    skill(path.join(managed(), ".claude", "skills"), "policy", md("policy", "سياسة"));
    expect(entries(true)[0]).toMatchObject({ source: "enterprise", invoke: "/policy" });
  });
  it("الأولوية: المؤسسة ثم الشخصي ثم المشروع، ويُعلَّم الفائز", () => {
    skill(path.join(managed(), ".claude", "skills"), "deploy", md("deploy", "مؤسسة"));
    skill(userRoot(), "deploy", md("deploy", "شخصي"));
    skill(projSkills(), "deploy", md("deploy", "مشروع"));
    const e = Object.fromEntries(entries(true).map((x) => [x.source, x.duplicate]));
    expect(e).toEqual({
      enterprise: { count: 3, first: true, winner: "enterprise" },
      user: { count: 3, first: false, winner: "enterprise" },
      project: { count: 3, first: false, winner: "enterprise" },
    });
  });
  it("بدون مجلد مُدار: لا شي ولا خطأ، والجذر يظهر كغير موجود", () => {
    expect(entries(true)).toEqual([]);
    expect(skillRoots(input(true))[0]).toMatchObject({ label: "Claude — المؤسسة", exists: false });
  });
  it("managedDir: null يخفيها من القائمة والجذور", () => {
    expect(skillRoots(input(false)).some((r) => r.label.includes("المؤسسة"))).toBe(false);
  });
});

describe("علم disable-model-invocation", () => {
  it("true يعلّم «يدوي فقط»؛ غيره لا", () => {
    skill(userRoot(), "manual", "---\nname: manual\ndescription: d\ndisable-model-invocation: true\n---\nx");
    skill(userRoot(), "auto", "---\nname: auto\ndescription: d\ndisable-model-invocation: false\n---\nx");
    skill(userRoot(), "plain", md("plain", "d"));
    const e = Object.fromEntries(entries().map((x) => [x.name, x]));
    expect(e.manual.manualOnly).toBe(true);
    expect(e.auto.manualOnly).toBeUndefined();
    expect(e.plain.manualOnly).toBeUndefined();
  });
});
