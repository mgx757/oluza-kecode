import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverSkills } from "../src/skills.js";
import { removeDirs } from "./tmp-helper.js";

// مهارات الحساب (synced): أدنى أولوية للاسم المجرّد، وتشتغل دائماً باسم المساحة /anthropic-skills:<name>

let tmp: string;
let home: string;
let proj: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "seework-skills3-"));
  home = path.join(tmp, "home");
  proj = path.join(tmp, "proj");
  mkdirSync(home);
  mkdirSync(proj);
});
afterEach(() => removeDirs([tmp]));

const skill = (root: string, dir: string, name: string, description = "d") => {
  const d = path.join(root, dir);
  mkdirSync(d, { recursive: true });
  writeFileSync(path.join(d, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\nنص\n`);
};
const userRoot = () => path.join(home, ".claude", "skills");
const accountRoot = () => path.join(userRoot(), "synced");
const projSkills = () => path.join(proj, ".claude", "skills");
const managed = () => path.join(tmp, "managed");
const entries = () => discoverSkills({ home, managedDir: managed(), projects: [{ key: "pk", name: "proj", dir: proj }] }).map((i) => i.entry);
const by = (list: ReturnType<typeof entries>) => Object.fromEntries(list.map((e) => [e.source, e]));

describe("مهارة الحساب بدون تعارض", () => {
  it("الصيغتان تشتغلان: /name هي الأساس، و/anthropic-skills:name بديل", () => {
    skill(accountRoot(), "report", "report");
    const [a] = entries();
    expect(a).toMatchObject({ source: "account", invoke: "/report", aliases: ["/anthropic-skills:report"] });
    expect(a.shadowed).toBeUndefined();
    expect(a.duplicate).toBeUndefined();
  });
});

describe("الأولوية للاسم المجرّد: المؤسسة > الشخصي > المشروع > الحساب", () => {
  it("شخصي بنفس الاسم يغطّي الحساب: الحساب يُستدعى بصيغة المساحة بس", () => {
    skill(userRoot(), "deploy", "deploy");
    skill(accountRoot(), "deploy", "deploy");
    const e = by(entries());
    expect(e.user).toMatchObject({ invoke: "/deploy", duplicate: { count: 2, first: true, winner: "user" } });
    expect(e.account).toMatchObject({ invoke: "/anthropic-skills:deploy", shadowed: true, duplicate: { count: 2, first: false, winner: "user" } });
    expect(e.account.aliases).toBeUndefined();
  });
  it("مشروع بنفس الاسم يغطّي الحساب أيضاً (المشروع فوق الحساب)", () => {
    skill(projSkills(), "deploy", "deploy");
    skill(accountRoot(), "deploy", "deploy");
    const e = by(entries());
    expect(e.project).toMatchObject({ invoke: "/deploy", duplicate: { first: true, winner: "project" } });
    expect(e.account).toMatchObject({ invoke: "/anthropic-skills:deploy", shadowed: true, duplicate: { first: false, winner: "project" } });
  });
  it("الترتيب الكامل: المؤسسة تفوز، ثم الشخصي، ثم المشروع، والحساب آخرهم", () => {
    skill(path.join(managed(), ".claude", "skills"), "x", "x");
    skill(userRoot(), "x", "x");
    skill(projSkills(), "x", "x");
    skill(accountRoot(), "x", "x");
    const e = by(entries());
    for (const s of ["enterprise", "user", "project", "account"]) expect(e[s].duplicate).toMatchObject({ count: 4, winner: "enterprise", first: s === "enterprise" });
    expect(e.account.invoke).toBe("/anthropic-skills:x");
    expect(e.user.invoke).toBe("/x");
    expect(e.project.invoke).toBe("/x");
  });
  it("الشخصي يفوز على المشروع حين ما فيه مؤسسة (والحساب خارج المنافسة على الفوز)", () => {
    skill(userRoot(), "x", "x");
    skill(projSkills(), "x", "x");
    skill(accountRoot(), "x", "x");
    const e = by(entries());
    expect(e.user.duplicate).toMatchObject({ first: true, winner: "user" });
    expect(e.project.duplicate).toMatchObject({ first: false, winner: "user" });
    expect(e.account.duplicate).toMatchObject({ first: false, winner: "user" });
  });
  it("مهارة إضافة أو مجلد فرعي بنفس الاسم ما تغطّي الحساب (مساحة اسم)", () => {
    skill(path.join(proj, "apps", "web", ".claude", "skills"), "deploy", "deploy");
    skill(accountRoot(), "deploy", "deploy");
    const e = by(entries());
    expect(e.account).toMatchObject({ invoke: "/deploy", aliases: ["/anthropic-skills:deploy"] });
    expect(e.account.shadowed).toBeUndefined();
  });
});

describe("المطابقة بدون حساسية لحالة الأحرف", () => {
  it("Deploy (حساب) و deploy (شخصي) مكرران، والحساب يتغطّى", () => {
    skill(accountRoot(), "a", "Deploy");
    skill(userRoot(), "b", "deploy");
    const e = by(entries());
    expect(e.account).toMatchObject({ shadowed: true, invoke: "/anthropic-skills:Deploy", duplicate: { count: 2, first: false, winner: "user" } });
    expect(e.user.duplicate).toMatchObject({ count: 2, first: true });
  });
  it("الحالة المختلطة بين مشروع وشخصي أيضاً", () => {
    skill(userRoot(), "a", "DEPLOY");
    skill(projSkills(), "b", "Deploy");
    const e = by(entries());
    expect(e.user.duplicate).toMatchObject({ count: 2, first: true });
    expect(e.project.duplicate).toMatchObject({ count: 2, first: false });
  });
});
