import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/Markdown";
import { parseInline, parseMarkdown, replyDir, splitRow, textDir, type Inline } from "../src/markdownModel";

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));
const flat = (nodes: Inline[]): string => nodes.map((n) => (n.t === "br" ? "\n" : "kids" in n ? `<${n.t}>${flat(n.kids)}</${n.t}>` : n.t === "code" ? `<code>${n.text}</code>` : n.text)).join("");
const inline = (s: string) => flat(parseInline(s));

describe("تقسيم الرد إلى كتل", () => {
  it("عناوين وفقرات وفاصل واقتباس وكود", () => {
    expect(parseMarkdown("## النتيجة ##\nسطر\nثاني\n\n---\n> ملاحظة\n> ثانية\n\n```ts\nconst a = 1;\n\n## x\n```\nنهاية")).toEqual([
      { t: "h", level: 2, text: "النتيجة" },
      { t: "p", text: "سطر\nثاني" },
      { t: "hr" },
      { t: "quote", blocks: [{ t: "p", text: "ملاحظة\nثانية" }] },
      { t: "code", lang: "ts", text: "const a = 1;\n\n## x" },
      { t: "p", text: "نهاية" },
    ]);
  });

  it("الكود اللي ما انقفل (الرد لسه ينكتب) يبقى كوداً لآخره", () => {
    expect(parseMarkdown("قبل\n```bash\npnpm test\n# مو عنوان")).toEqual([{ t: "p", text: "قبل" }, { t: "code", lang: "bash", text: "pnpm test\n# مو عنوان" }]);
  });

  it("قوائم: متداخلة، وأرقام عربية، وبداية من رقم، ومهام، وكود داخل عنصر", () => {
    expect(parseMarkdown("- أول\n  - داخل\n- ثاني\n\n3. ثالث\n4. رابع")).toEqual([
      { t: "list", ordered: false, start: 1, items: [{ blocks: [{ t: "p", text: "أول" }, { t: "list", ordered: false, start: 1, items: [{ blocks: [{ t: "p", text: "داخل" }] }] }] }, { blocks: [{ t: "p", text: "ثاني" }] }] },
      { t: "list", ordered: true, start: 3, items: [{ blocks: [{ t: "p", text: "ثالث" }] }, { blocks: [{ t: "p", text: "رابع" }] }] },
    ]);
    expect(parseMarkdown("١. واحد\n٢. اثنين")).toMatchObject([{ t: "list", ordered: true, start: 1, items: [{}, {}] }]);
    expect(parseMarkdown("- [x] تم\n- [ ] باقي")).toMatchObject([{ items: [{ done: true }, { done: false }] }]);
    expect(parseMarkdown("1. شغّل:\n   ```\n   npm i\n   ```\n2. بعدها")).toMatchObject([{ items: [{ blocks: [{ t: "p" }, { t: "code", text: "npm i" }] }, { blocks: [{ t: "p", text: "بعدها" }] }] }]);
    // سطر فاضي بين العناصر ما يقطع الترقيم
    expect(parseMarkdown("1. أ\n\n2. ب\n\nفقرة")).toMatchObject([{ items: [{}, {}] }, { t: "p", text: "فقرة" }]);
  });

  it("رقم أو شرطة وسط الكلام ما تصير قائمة", () => {
    expect(parseMarkdown("صدر في\n2024. وبعدها تغيّر")).toEqual([{ t: "p", text: "صدر في\n2024. وبعدها تغيّر" }]);
    expect(parseMarkdown("-5 درجات")).toEqual([{ t: "p", text: "-5 درجات" }]);
  });

  it("جدول: المحاذاة، والخلية الناقصة، و| داخل الكود", () => {
    expect(parseMarkdown("| الاسم | الحالة | N |\n|---|:-:|--:|\n| `a|b` | ✅ |\n\nبعده")).toEqual([
      { t: "table", head: ["الاسم", "الحالة", "N"], align: ["start", "center", "end"], rows: [["`a|b`", "✅", ""]] },
      { t: "p", text: "بعده" },
    ]);
    expect(splitRow("a \\| b | c")).toEqual(["a | b", "c"]);
    expect(parseMarkdown("a | b")).toEqual([{ t: "p", text: "a | b" }]);
  });

  it("تداخل عميق أو نص طويل ما يعلّق ولا يطيح", () => {
    const started = Date.now();
    parseMarkdown(`${">".repeat(5000)} x`);
    parseMarkdown(Array.from({ length: 300 }, (_, i) => `${"  ".repeat(i)}- x`).join("\n"));
    for (const s of ["*", "**", "`", "_", "[", "~~", "[x](", "|", "<", "** a"]) {
      parseInline(s.repeat(4000));
      parseMarkdown(s.repeat(4000));
    }
    expect(Date.now() - started).toBeLessThan(4000);
  });
});

describe("التنسيق داخل السطر", () => {
  it.each([
    ["**مهم** و*مائل* و~~قديم~~ و`كود`", "<b>مهم</b> و<i>مائل</i> و<s>قديم</s> و<code>كود</code>"],
    ["**شغّل `npm test` الحين**", "<b>شغّل <code>npm test</code> الحين</b>"],
    ["src/**/*.ts و test/**/*.ts", "src/**/*.ts و test/**/*.ts"],
    ["2*3*4 و snake_case_name و __init__.py", "2*3*4 و snake_case_name و __init__.py"],
    ["D:\\_work\\*.log", "D:\\_work\\*.log"],
    ["نجمة \\*حرفية\\*", "نجمة *حرفية*"],
    ["سطر<br>ثاني", "سطر\nثاني"],
    ["نص **ما انقفل", "نص **ما انقفل"],
  ])("%s", (from, to) => expect(inline(from)).toBe(to));

  it("الروابط: http وmailto بس تنفتح، والمسار نص، والصورة رابط ما تتحمّل", () => {
    expect(html("[الدليل](https://example.com/a_(b))")).toContain('<a href="https://example.com/a_(b)" title="https://example.com/a_(b)" target="_blank" rel="noopener noreferrer">الدليل</a>');
    expect(html("شوف https://example.com/x.")).toContain('>https://example.com/x</a></bdi>.');
    const bad = html("[اضغط](javascript:alert(1)) و[App.tsx](src/App.tsx:12) و![صورة](https://evil.test/p.png)");
    expect(bad).not.toContain('href="javascript');
    expect(bad).not.toContain("<img");
    expect(bad).toContain('title="src/App.tsx:12">App.tsx</code>');
  });

  it("وسوم HTML تبقى نصاً", () => {
    expect(html("<img src=x onerror=alert(1)> <b>x</b>")).toBe('<div class="rich md" dir="ltr"><p dir="ltr">&lt;img src=x onerror=alert(1)&gt; &lt;b&gt;x&lt;/b&gt;</p></div>');
  });
});

describe("اتجاه العربي والإنجليزي", () => {
  it("اتجاه النص من لغته، والمخلوط يتبع الرد", () => {
    expect(textDir("مرحبا", "ltr")).toBe("rtl");
    expect(textDir("Hello", "rtl")).toBe("ltr");
    expect(textDir("React هو مكتبة", "rtl")).toBe("rtl");
    expect(textDir("The word مرحبا means hello", "ltr")).toBe("ltr");
    expect(textDir("123 ✅", "rtl")).toBe("rtl");
    // الكود والرابط ما يقررون الاتجاه
    expect(textDir("`src/index.ts` فيه الخطأ", "ltr")).toBe("rtl");
  });

  it("الرد التقني العربي يبقى من اليمين مع كثرة الأسماء الإنجليزية", () => {
    expect(replyDir("عدّلت SessionManager و TaskScheduler عشان التنظيف", "ltr")).toBe("rtl");
    expect(replyDir("I renamed «المهام» in the sidebar and updated the tests", "rtl")).toBe("ltr");
    // رد إنجليزي فيه جملة عربية طويلة، ورد عربي عنوانه إنجليزي
    expect(replyDir("Done. The total is right.\n\n- The discount is applied before tax.\n\nملاحظة: النص العربي يبقى من اليمين.", "rtl")).toBe("ltr");
    expect(replyDir("## Summary of changes\n\nعدّلت SessionManager و TaskScheduler", "ltr")).toBe("rtl");
    expect(replyDir("```\nconst onlyCode = 1\n```", "rtl")).toBe("rtl");
  });

  it("رد عربي: القائمة والعنوان والجدول من اليمين، والإنجليزي داخلهم معزول، والكود من اليسار", () => {
    const out = html("## Summary\n\nعدّلت ملفين:\n\n- Run it again.\n- React صار أسرع\n\n| الملف | الحالة |\n|---|---|\n| App.tsx | تم |\n\n```\nx\n```");
    expect(out).toContain('<h4 class="md-h md-h2" dir="rtl"><bdi dir="ltr">Summary</bdi></h4>');
    expect(out).toContain('<ul dir="rtl"><li><div class="md-item"><bdi dir="ltr">Run it again.</bdi></div></li><li><div class="md-item">React صار أسرع</div></li></ul>');
    expect(out).toContain('<div class="md-table" dir="rtl"');
    expect(out).toContain('<td><bdi dir="ltr">App.tsx</bdi></td><td>تم</td>');
    expect(out).toContain('<pre class="code-block" dir="ltr">');
  });

  it("رد إنجليزي: من اليسار، والفقرة العربية فيه من اليمين", () => {
    const out = html("Done. Two files changed.\n\nملاحظة بالعربي\n\n1. first\n2. second");
    expect(out).toContain('<div class="rich md" dir="ltr"><p dir="ltr">');
    expect(out).toContain('<p dir="rtl">ملاحظة بالعربي</p>');
    expect(out).toContain('<ol dir="ltr" start="1">');
  });
});
