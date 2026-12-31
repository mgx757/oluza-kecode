import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ToolkitItem } from "@seework/shared";
import { SwToolkit, toolkitRows } from "../src/seework/ToolkitPage";

const item = (o: Partial<ToolkitItem>): ToolkitItem => ({ kind: "skill", name: "a", engine: "claude-code", scope: "user", file: "f", ...o });

describe("صفحة التخصيص", () => {
  it("حق المشروع أول، والبحث في الاسم والوصف", () => {
    const items = [item({ name: "b" }), item({ name: "a" }), item({ name: "z", scope: "project" }), item({ name: "x", kind: "agent", description: "PDF" })];
    expect(toolkitRows(items, "skill", "").map((i) => i.name)).toEqual(["z", "a", "b"]);
    expect(toolkitRows(items, "agent", "pdf").map((i) => i.name)).toEqual(["x"]);
  });

  it("التعديل أيقونة باسمها، وبدون «لكل المشاريع»", () => {
    const html = renderToStaticMarkup(createElement(SwToolkit, { data: { items: [item({ name: "mine" })] }, projects: [], connected: true, send: () => {}, start: "skills" }));
    expect(html).toMatch(/aria-label="\S+ mine"[^>]*><svg/);
    expect(html).not.toMatch(/لكل المشاريع|All projects/);
  });

  it("تبويب لكل نوع مع شرحه، والمشروع مفصول عن كل المشاريع لو فيه الاثنين", () => {
    const html = renderToStaticMarkup(createElement(SwToolkit, { data: { dir: "D:/p", items: [item({ name: "mine" }), item({ name: "shop", scope: "project", file: "g" }), item({ kind: "agent", name: "r" })] }, projects: [{ dir: "D:/p", name: "p" }], current: "D:/p", connected: true, send: () => {}, start: "skills" }));
    for (const t of ["التطبيقات", "المهارات <bdi>(2)</bdi>", "الوكلاء <bdi>(1)</bdi>", "يستخدمها الوكيل من تلقاء نفسه"]) expect(html).toContain(t);
    expect(html).toMatch(/هذا المشروع<\/h2>[\s\S]*shop[\s\S]*كل المشاريع<\/h2>[\s\S]*mine/);
  });

  it("رد مشروع ثاني ما ينعرض", () => {
    const html = (dir?: string) => renderToStaticMarkup(createElement(SwToolkit, { data: { items: [item({ name: "mine" })], ...(dir ? { dir } : {}) }, projects: [], connected: true, send: () => {}, start: "skills" }));
    expect(html()).toContain("mine");
    expect(html("D:/other")).not.toContain("mine");
  });
});
