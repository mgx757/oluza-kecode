import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SKILLS_DOCS_URL, type ProjectEntry, type SessionInfo, type SkillDetail, type SkillEntry } from "@seework/shared";
import { Markdown, parseBlocks, safeHref } from "../src/markdown";
import { hashFor, parseHash } from "../src/nav";
import { SkillsPage } from "../src/Skills";
import { appendInvocation, compatibleSessions, duplicateHint, EMPTY_SKILL_FILTER, filterSkills, insertText, skillProjects } from "../src/skillsModel";

const entry = (over: Partial<SkillEntry> = {}): SkillEntry => ({ id: "a1", name: "pdf-tools", dirName: "pdf-tools", description: "يقرأ ملفات PDF ويستخرج النص", source: "user", engine: "claude-code", path: "/home/u/.claude/skills/pdf-tools", fileCount: 3, invoke: "/pdf-tools", ...over });
const skills: SkillEntry[] = [
  entry(),
  entry({ id: "b2", name: "deploy", dirName: "deploy", description: "نشر المشروع", source: "project", project: { key: "p1", name: "alpha" }, invoke: "/deploy", duplicate: { count: 2, first: false } }),
  entry({ id: "c3", name: "deploy", dirName: "deploy", description: "نشر شخصي", invoke: "/deploy", duplicate: { count: 2, first: true } }),
  entry({ id: "d4", name: "review", dirName: "review", description: "مراجعة", engine: "codex", invoke: "$review" }),
  entry({ id: "e5", name: "brainstorm", dirName: "brainstorm", description: "عصف", source: "plugin", plugin: "superpowers", invoke: "/superpowers:brainstorm" }),
];
const proj: ProjectEntry = { key: "p1", dir: "/w/alpha", name: "alpha", addedAt: 1, source: "local", git: null, openTasks: 0, exists: true };
const sess = (id: string, dir: string, engine: SessionInfo["engine"] = "claude-code"): SessionInfo => ({ id, cwd: dir, workspace: { mode: "direct", originalDir: dir, git: false }, engine, status: "idle", usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }, createdAt: 1, lastActivity: 1 });

const render = (state: Parameters<typeof SkillsPage>[0]["state"], extra: Partial<Parameters<typeof SkillsPage>[0]> = {}) =>
  renderToStaticMarkup(createElement(SkillsPage, { state, details: {}, folder: null, connected: true, send: () => {}, sessions: [], projects: [proj], titleOf: (s) => s.id, dirOfSession: (s) => s.workspace.originalDir, onUse: () => {}, ...extra }));

describe("Markdown الآمن", () => {
  it("HTML الخام يظهر نصاً مهرّباً: لا سكربت ولا معالجات أحداث ولا iframe", () => {
    const html = renderToStaticMarkup(createElement(Markdown, { source: '<script>alert(1)</script>\n\n<img src=x onerror="alert(2)">\n\n<iframe src="//evil"></iframe>\n\n<a href="javascript:alert(3)" onclick="x()">hi</a>' }));
    // النص يبقى ظاهراً كنص؛ المهم ما يتحوّل لعناصر حقيقية
    expect(html).not.toMatch(/<(script|iframe|img)\b/i);
    expect(html).not.toMatch(/<[a-z][^>]*\son\w+=/i);
    expect(html).not.toMatch(/<a\b/i);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
  it("الروابط: http/https/mailto فقط مع rel آمن؛ javascript: وdata: تصير نصاً", () => {
    expect(safeHref("https://a.com/x")).toBe("https://a.com/x");
    expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c");
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:1", "data:text/html,x", "vbscript:x", "//evil.com", "/relative", " javascript:1"]) expect(safeHref(bad)).toBeNull();
    const html = renderToStaticMarkup(createElement(Markdown, { source: "[ok](https://a.com) و[bad](javascript:alert(1)) و[d](data:text/html,x)" }));
    expect(html).toContain('<a href="https://a.com/" target="_blank" rel="noopener noreferrer nofollow">ok</a>');
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text");
    expect(html).toContain("bad");
  });
  it("الصور ما تُحمّل: نص بديل فقط", () => {
    const html = renderToStaticMarkup(createElement(Markdown, { source: "![شعار](https://a.com/x.png)" }));
    expect(html).not.toContain("<img");
    expect(html).toContain("[صورة: شعار]");
  });
  it("العناوين والقوائم والكود والجداول والاقتباس", () => {
    const html = renderToStaticMarkup(createElement(Markdown, { source: "# عنوان\n\nنص **غامق** و`code`\n\n- أ\n- ب\n\n1. واحد\n2. اثنين\n\n```bash\nnpm i <x>\n```\n\n> اقتباس\n\n| a | b |\n|---|---|\n| 1 | 2 |\n" }));
    expect(html).toContain("<h3");
    expect(html).toContain("<strong>غامق</strong>");
    expect(html).toContain('<code dir="ltr" class="md-code">code</code>');
    expect(html).toContain("<ul");
    expect(html).toContain("<ol");
    expect(html).toContain("npm i &lt;x&gt;");
    expect(html).toContain("<blockquote");
    expect(html).toContain("<table>");
    expect(html).toContain('<pre class="md-pre" dir="ltr" data-lang="bash">');
  });
  it("كتلة كود مفتوحة بلا إغلاق ما تكسر شي، والفاضي آمن", () => {
    expect(parseBlocks("```js\nconst a = 1;")).toEqual([{ t: "code", lang: "js", code: "const a = 1;" }]);
    expect(renderToStaticMarkup(createElement(Markdown, { source: "" }))).toBe('<div class="md"></div>');
  });
  it("الملف ما يستخدم dangerouslySetInnerHTML", () => {
    expect(readFileSync(new URL("../src/markdown.tsx", import.meta.url), "utf8")).not.toMatch(/dangerouslySetInnerHTML\s*[=:]/);
    expect(readFileSync(new URL("../src/Skills.tsx", import.meta.url), "utf8")).not.toMatch(/dangerouslySetInnerHTML/);
  });
});

describe("نموذج المهارات", () => {
  it("بحث ومرشّحات المصدر والمحرّك والمشروع", () => {
    expect(filterSkills(skills, EMPTY_SKILL_FILTER)).toHaveLength(5);
    expect(filterSkills(skills, { ...EMPTY_SKILL_FILTER, q: "pdf" }).map((s) => s.id)).toEqual(["a1"]);
    expect(filterSkills(skills, { ...EMPTY_SKILL_FILTER, q: "SUPERPOWERS" }).map((s) => s.id)).toEqual(["e5"]);
    expect(filterSkills(skills, { ...EMPTY_SKILL_FILTER, source: "project" }).map((s) => s.id)).toEqual(["b2"]);
    expect(filterSkills(skills, { ...EMPTY_SKILL_FILTER, engine: "codex" }).map((s) => s.id)).toEqual(["d4"]);
    expect(filterSkills(skills, { ...EMPTY_SKILL_FILTER, project: "p1" }).map((s) => s.id)).toEqual(["b2"]);
    expect(skillProjects(skills)).toEqual([{ key: "p1", name: "alpha" }]);
  });
  it("تلميح التكرار يقول مين يحمّله Claude Code أولاً", () => {
    expect(duplicateHint(skills[2])).toMatch(/يحمّلها Claude أولاً/);
    expect(duplicateHint(skills[1])).toMatch(/تتغطّى/);
    expect(duplicateHint({ ...skills[1], duplicate: { count: 2 } })).toMatch(/أكثر من مكان/);
    expect(duplicateHint(skills[0])).toBeNull();
  });
  it("الإدراج: نص الاستدعاء بمسافة، ويُضاف لما في الخانة بدون إرسال", () => {
    expect(insertText(skills[0])).toBe("/pdf-tools ");
    expect(insertText(skills[3])).toBe("$review ");
    expect(appendInvocation("", "/x ")).toBe("/x ");
    expect(appendInvocation("لخّص الملف  ", "/x ")).toBe("لخّص الملف /x ");
  });
  it("الجلسات المناسبة: نفس المحرّك، ومهارة المشروع لجلسات مشروعها", () => {
    const dir = (s: SessionInfo) => s.workspace.originalDir;
    const all = [sess("s1", "/w/alpha"), sess("s2", "/w/beta"), sess("s3", "/w/alpha", "codex")];
    expect(compatibleSessions(skills[0], all, dir).map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(compatibleSessions({ ...skills[1], project: { key: "/w/alpha", name: "alpha" } }, all, dir).map((s) => s.id)).toEqual(["s1"]);
    expect(compatibleSessions(skills[3], all, dir).map((s) => s.id)).toEqual(["s3"]);
  });
});

describe("صفحة المهارات", () => {
  it("بطاقات: الاسم والوصف والمصدر والمحرّك ومشروع وعدد الملفات وشارة مكرر", () => {
    const html = render({ skills, roots: [], at: Date.now() });
    expect(html.match(/data-skill=/g)).toHaveLength(5);
    expect(html).toContain("pdf-tools");
    expect(html).toContain("يقرأ ملفات PDF");
    expect(html).toContain("شخصي");
    expect(html).toContain("مشروع");
    expect(html).toContain("إضافة: superpowers");
    expect(html).toContain("alpha");
    expect(html).toContain("3 ملف");
    expect(html.match(/>مكرر</g)).toHaveLength(2);
    expect(html).toContain('placeholder="بحث في المهارات…"');
  });
  it("الحالة الفاضية: أماكن المهارات مع وجودها، ورابط دليل Anthropic", () => {
    const html = render({ skills: [], roots: [{ label: "Claude Code — شخصي", path: "/h/.claude/skills", exists: false }, { label: "Codex", path: "/h/.codex/skills", exists: true }], at: 1 });
    expect(html).toContain('data-empty="skills"');
    expect(html).toContain("SKILL.md");
    expect(html).toContain("/h/.claude/skills");
    expect(html).toContain("غير موجود");
    expect(html).toContain(`href="${SKILLS_DOCS_URL}"`);
    expect(html).toContain('rel="noopener noreferrer"');
  });
  it("قبل وصول القائمة: تحميل؛ والانقطاع يظهر تنبيه", () => {
    expect(render(null)).toContain("جارٍ فحص المهارات");
    expect(render(null, { connected: false })).toContain("الخادم غير متصل");
  });
  it("القراءة فقط: ما فيه أزرار إنشاء أو تعديل أو حذف", () => {
    const html = render({ skills, roots: [], at: 1 });
    expect(html).not.toMatch(/حذف|إنشاء مهارة|تعديل المهارة|مهارة جديدة/);
  });
});

describe("المسار", () => {
  it("#/skills صفحة معروفة", () => {
    expect(parseHash("#/skills")).toEqual({ page: "skills" });
    expect(hashFor({ page: "skills" })).toBe("#/skills");
  });
});

describe("تفاصيل مهارة (بيانات الخادم)", () => {
  it("النوع يحمل كل الحقول المطلوبة", () => {
    const d: SkillDetail = { id: "a1", body: "# x", frontmatter: [["name", "x"]], files: [{ name: "SKILL.md", size: 3 }], path: "/p", file: "/p/SKILL.md" };
    expect(d.files[0].size).toBe(3);
  });
});
