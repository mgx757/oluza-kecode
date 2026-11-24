import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SkillEntry } from "@seework/shared";
import { Details } from "../src/Skills";
import { duplicateHint, insertText } from "../src/skillsModel";

const entry = (over: Partial<SkillEntry> = {}): SkillEntry => ({ id: "a1", name: "report", dirName: "report", description: "تقرير", source: "account", engine: "claude-code", path: "/h/.claude/skills/synced/report", fileCount: 1, invoke: "/report", aliases: ["/anthropic-skills:report"], ...over });
const detail = (s: SkillEntry) =>
  renderToStaticMarkup(createElement(Details, { skill: s, detail: { id: s.id, body: "x", frontmatter: [], files: [], path: s.path, file: s.path + "/SKILL.md" }, folder: null, sessions: [], projects: [], titleOf: (x) => x.id, dirOfSession: (x) => x.workspace.originalDir, connected: true, onBack: () => {}, onOpenFolder: () => {}, onUse: () => {} }));

describe("مهارات الحساب في الواجهة", () => {
  it("ملاحظة «للقراءة فقط — تُعدَّل من claude.ai» في التفاصيل، ولغير الحساب لا", () => {
    expect(detail(entry())).toContain("للقراءة فقط — تُعدَّل من claude.ai");
    expect(detail(entry({ source: "user", aliases: undefined }))).not.toContain("للقراءة فقط");
  });
  it("بدون تعارض: الصيغتان ظاهرتان /name و/anthropic-skills:name", () => {
    const html = detail(entry());
    expect(html).toMatch(/data-invoke[^>]*>\/report</);
    expect(html).toMatch(/data-aliases[^>]*>\/anthropic-skills:report</);
  });
  it("«استخدم في جلسة» يدرج الصيغة اللي تشتغل فعلاً: المجرّدة، أو بالمساحة لو انغطّت", () => {
    expect(insertText(entry())).toBe("/report ");
    const shadowed = entry({ invoke: "/anthropic-skills:report", aliases: undefined, shadowed: true, duplicate: { count: 2, first: false, winner: "user" } });
    expect(insertText(shadowed)).toBe("/anthropic-skills:report ");
    expect(detail(shadowed)).toMatch(/data-invoke[^>]*>\/anthropic-skills:report</);
    expect(detail(shadowed)).not.toContain("data-aliases");
  });
  it("تلميح التكرار: الترتيب الكامل، وللمتغطّية الصيغة اللي تُستدعى بها", () => {
    const h = duplicateHint(entry({ invoke: "/anthropic-skills:report", shadowed: true, duplicate: { count: 2, first: false, winner: "project" } }))!;
    expect(h).toContain("«مشروع»");
    expect(h).toContain("المؤسسة ثم الشخصي ثم المشروع ثم الحساب");
    expect(h).toContain("تُستدعى بـ /anthropic-skills:report");
  });
});
