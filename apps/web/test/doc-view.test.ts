import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DocText, parseTable } from "../src/DocView";
import { Markdown } from "../src/Markdown";
import { MediaScope } from "../src/mediaScope";
import { codeFile } from "../src/media";

const doc = (path: string, text: string, line?: number) => renderToStaticMarkup(createElement(DocText, { path, text, ...(line ? { line } : {}) }));
const reply = (text: string, scoped = true) => renderToStaticMarkup(createElement(MediaScope.Provider, { value: scoped ? { sessionId: "s", send: () => true } : null }, createElement(Markdown, { text })));

describe("مسارات الملفات في الرد", () => {
  it("ملف كود أو نص بسطره، وغيره يبقى نصاً", () => {
    expect(codeFile("src/cart.ts:42")).toEqual({ path: "src/cart.ts", line: 42 });
    expect(codeFile("D:\\app\\main.py:3:7")).toEqual({ path: "D:\\app\\main.py", line: 3 });
    expect(codeFile("app/[id]/page.tsx")).toEqual({ path: "app/[id]/page.tsx" });
    expect(codeFile("package.json")).toEqual({ path: "package.json" });
    for (const t of ["npm test", "node a.mjs", "Array.from", "a.ts, b.ts", "\\\\server\\x.ts", "//host/x.ts", ".env", "src/**/*.ts", "photo.png"]) expect(codeFile(t), t).toBeNull();
  });

  it("زر يفتحه داخل محادثة بس", () => {
    expect(reply("عدّلت `src/cart.ts:42` وشغّلت `npm test`")).toMatch(/<button[^>]*file-link[^>]*>src\/cart\.ts:42<\/button>[\s\S]*<code[^>]*>npm test/);
    expect(reply("عدّلت `src/cart.ts`", false)).not.toContain("<button");
  });
});

describe("عرض الملف حسب نوعه", () => {
  it("كود بأرقام أسطره والسطر المقصود", () => {
    const html = doc("a.ts", "const a = 1;\nconst b = 2;\n", 2);
    expect(html).toMatch(/<span>1<\/span><span class="on">2<\/span><\/div>/);
    expect(html).toContain("const b = 2;");
  });

  it("Markdown منسّق، وروابط ملفاته ما تنفتح منه", () => {
    const html = doc("README.md", "# عنوان\n\nشوف `src/a.ts`");
    expect(html).toContain("md-h1");
    expect(html).toContain("اعرض النص الأصلي");
    expect(html).not.toContain("file-link");
  });

  it("CSV جدول: التنصيص والفاصلة داخله، والفاصلة المنقوطة، ونص مو جدول", () => {
    expect(parseTable('name,note\nسارة,"a, ""b""\nc"\r\nx,\n', ",")).toEqual([["name", "note"], ["سارة", 'a, "b"\nc'], ["x", ""]]);
    expect(doc("a.csv", "x;y\n1;2")).toMatch(/<th>x<\/th><th>y<\/th>[\s\S]*<td>1<\/td>/);
    expect(doc("a.csv", 'Name;"Comment, notes";Status\nA;ok;done')).toMatch(/<th>Comment, notes<\/th><th>Status<\/th>/);
    expect(parseTable("just text\nmore", ",")).toBeNull();
    expect(doc("a.csv", "just text")).toContain("<pre");
  });
});
