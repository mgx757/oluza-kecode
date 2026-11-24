import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SKILLS_DOCS_URL, SKILL_SOURCE_LABEL, skillInvoke, type SkillEntry } from "@seework/shared";
import { SkillsPage } from "../src/Skills";
import { duplicateHint, filterSkills, EMPTY_SKILL_FILTER, insertText, SKILL_SOURCE_FILTERS, SOURCE_TEXT } from "../src/skillsModel";

const entry = (over: Partial<SkillEntry> = {}): SkillEntry => ({ id: "a1", name: "deploy", dirName: "deploy", description: "نشر", source: "user", engine: "claude-code", path: "/p", fileCount: 1, invoke: "/deploy", ...over });
const render = (skills: SkillEntry[], roots: { label: string; path: string; exists: boolean }[] = []) =>
  renderToStaticMarkup(createElement(SkillsPage, { state: { skills, roots, at: Date.now() }, details: {}, folder: null, connected: true, send: () => {}, sessions: [], projects: [], titleOf: (s) => s.id, dirOfSession: (s) => s.workspace.originalDir, onUse: () => {} }));

describe("الاستدعاء بمساحة الاسم", () => {
  it("الإضافة /<الإضافة>:<المهارة>، والمجلد الفرعي /<المجلد>:<المهارة>، والباقي مجرّد؛ Codex بـ $", () => {
    expect(skillInvoke("claude-code", "deploy", "acme")).toBe("/acme:deploy");
    expect(skillInvoke("claude-code", "deploy", "apps/web")).toBe("/apps/web:deploy");
    expect(skillInvoke("claude-code", "deploy")).toBe("/deploy");
    expect(skillInvoke("codex", "deploy")).toBe("$deploy");
  });
  it("«استخدم في جلسة» يدرج الصيغة المسبوقة بمساحة الاسم", () => {
    expect(insertText(entry({ source: "plugin", plugin: "acme", invoke: "/acme:deploy" }))).toBe("/acme:deploy ");
    expect(insertText(entry({ source: "project", subdir: "apps/web", invoke: "/apps/web:deploy" }))).toBe("/apps/web:deploy ");
  });
});

describe("مصادر جديدة: الحساب والمؤسسة", () => {
  it("التسميات والمرشّحات تشمل الخمسة", () => {
    expect(SKILL_SOURCE_LABEL).toMatchObject({ enterprise: "المؤسسة", account: "الحساب", user: "شخصي", project: "مشروع", plugin: "إضافة" });
    expect(SKILL_SOURCE_FILTERS.map((f) => f.id)).toEqual(["all", "enterprise", "user", "account", "project", "plugin"]);
    const list = [entry({ id: "1", source: "account" }), entry({ id: "2", source: "enterprise" }), entry({ id: "3" })];
    expect(filterSkills(list, { ...EMPTY_SKILL_FILTER, source: "account" }).map((s) => s.id)).toEqual(["1"]);
    expect(filterSkills(list, { ...EMPTY_SKILL_FILTER, source: "enterprise" }).map((s) => s.id)).toEqual(["2"]);
  });
  it("نص المصدر: الإضافة باسمها، ومشروع بمجلده الفرعي", () => {
    expect(SOURCE_TEXT(entry({ source: "plugin", plugin: "acme" }))).toBe("إضافة: acme");
    expect(SOURCE_TEXT(entry({ source: "project", subdir: "apps/web" }))).toBe("مشروع · apps/web");
    expect(SOURCE_TEXT(entry({ source: "account" }))).toBe("الحساب");
  });
  it("البطاقة تعرض شارة المصدر الجديد", () => {
    const html = render([entry({ source: "account" }), entry({ id: "2", source: "enterprise", name: "policy", invoke: "/policy" })]);
    expect(html).toContain("الحساب");
    expect(html).toContain("المؤسسة");
  });
});

describe("من يفوز عند تكرار الاسم", () => {
  it("الفائز يُعلَّم، والمتغطّية تسمّي مصدر الفائز", () => {
    expect(duplicateHint(entry({ duplicate: { count: 3, first: true, winner: "enterprise" } }))).toMatch(/اللي يحمّلها Claude أولاً/);
    const hint = duplicateHint(entry({ source: "project", duplicate: { count: 3, first: false, winner: "enterprise" } }))!;
    expect(hint).toContain("«المؤسسة»");
    expect(hint).toContain("المؤسسة ثم الشخصي ثم المشروع");
    expect(duplicateHint(entry({ duplicate: { count: 2 } }))).toMatch(/أكثر من مكان/);
  });
  it("شارة «مكرر» تظهر على البطاقة", () => {
    expect(render([entry({ duplicate: { count: 2, first: true, winner: "user" } })])).toContain(">مكرر<");
  });
});

describe("علم disable-model-invocation", () => {
  it("شارة «يدوي فقط» للمعلَّمة بس", () => {
    const html = render([entry({ manualOnly: true }), entry({ id: "2", name: "auto", invoke: "/auto" })]);
    expect(html.match(/يدوي فقط/g)).toHaveLength(1);
  });
});

describe("رابط الدليل في الحالة الفاضية", () => {
  it("code.claude.com/docs/en/skills", () => {
    expect(SKILLS_DOCS_URL).toBe("https://code.claude.com/docs/en/skills");
    const html = render([], [{ label: "Claude — شخصي", path: "/h/.claude/skills", exists: false }]);
    expect(html).toContain('href="https://code.claude.com/docs/en/skills"');
  });
});
