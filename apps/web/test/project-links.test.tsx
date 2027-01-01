import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ProjectLink } from "@seework/shared";
import { ProjectLinks } from "../src/seework/ProjectLinks";

const page = (links: ProjectLink[], projects = [{ dir: "C:\\web", name: "web" }, { dir: "C:\\api", name: "الخادم" }], error?: string) =>
  renderToStaticMarkup(<ProjectLinks sessionId="s" dir={"C:\\web"} info={{ dir: "C:\\web", links, at: 1, ...(error ? { error } : {}) }} projects={projects} connected send={vi.fn()} onOpen={vi.fn()} />);

describe("صفحة المشاريع المربوطة", () => {
  it("تعرض المربوط وعلاقته، وما تعرض للربط إلا غيره", () => {
    expect(page([])).toContain('<option value="C:\\api"');
    expect(page([])).not.toContain('<option value="C:\\web"');
    const html = page([{ id: "1", dir: "c:\\API", name: "api", note: "خادم الواجهة" }]);
    expect(html).toContain("خادم الواجهة");
    expect(html).not.toContain("<option");
  });

  it("مشروع وحيد يقول وش المطلوب، والمجلد المفقود ما ينفتح", () => {
    expect(page([], [{ dir: "C:\\web", name: "web" }])).toContain("افتح المشروع الثاني");
    const gone = page([{ id: "1", dir: "C:\\api", name: "api", missing: true }]);
    expect(gone).toContain("مجلده غير موجود");
    expect(gone).not.toContain("افتحه");
  });
});
