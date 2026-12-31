import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyUsage, type SessionInfo, type SessionProblem } from "@seework/shared";
import { ProblemCard } from "../src/ProblemCard";

const html = (problem?: SessionProblem, extra: Partial<SessionInfo> = {}) =>
  renderToStaticMarkup(createElement(ProblemCard, { session: { id: "a", cwd: "D:/p", workspace: { mode: "direct", originalDir: "D:/p", git: true }, engine: "codex", status: "idle", usage: emptyUsage(), createdAt: 1, ...(problem ? { problem } : {}), ...extra } as unknown as SessionInfo, disabled: null, send: () => {} }));

describe("بطاقة الخطأ المعروف", () => {
  it("ما فيه خطأ، أو التثبيت شغّال: ما تطلع", () => {
    expect(html()).toBe("");
    expect(html({ id: "1", kind: "native", command: "npm rebuild" }, { install: { manager: "npm", command: "npm ci", dir: ".", running: true } })).toBe("");
  });

  it("مكتبة: الإصدارين والأمر، والمربوطة تتثبّت في النسخة", () => {
    const h = html({ id: "1", kind: "native", built: "22", running: "24", command: "npm rebuild" });
    expect(h).toContain("بُنيت لإصدار 22، وعمل الأمر على 24");
    expect(h).toContain("أعد بناء المكتبات");
    expect(h).toContain("npm rebuild");
    expect(html({ id: "1", kind: "native", linked: true, command: "npm ci" })).toContain("ثبّت في النسخة");
    expect(html({ id: "1", kind: "native" })).not.toContain("أعد بناء المكتبات");
  });

  it("ملف مقفول: زر الإيقاف للي شغّله SeeWork بس", () => {
    const one = (h: object) => html({ id: "1", kind: "locked", path: "D:\\p\\a.node", holders: [{ pid: 42, name: "Node.js", ...h }] });
    expect(one({ ours: true })).toContain("أوقفه");
    expect(one({})).not.toContain("أوقفه");
    expect(one({})).toContain("أغلقه بنفسك");
    expect(html({ id: "1", kind: "locked", path: "D:\\p\\a.node", checking: true })).toContain("جارٍ البحث عن البرنامج الذي يقفله");
    expect(html({ id: "1", kind: "locked", path: "D:\\p\\a.node", holders: [] })).toContain("لا يوجد برنامج يقفله الآن");
  });
});
