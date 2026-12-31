/**
 * قواعد التصميم المشتركة (docs/seework-design/themes.md): المقاسات والألوان والطبقات من مصدر واحد،
 * عشان ما ترجع القيم العشوائية في المكوّنات. أي استثناء جديد يتكتب هنا بسببه.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(web, "src");
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const files = walk(src);
const rel = (f: string) => path.relative(web, f).replace(/\\/g, "/");
const read = (f: string) => readFileSync(f, "utf8");
/** بدون التعليقات (الأمثلة داخلها، مثل markup التصميم الأصلي، مو كود)، وبنفس أرقام الأسطر */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, "")).replace(/(^|[^:])\/\/.*$/gm, "$1");
const tsx = files.filter((f) => f.endsWith(".tsx"));
const css = files.filter((f) => f.endsWith(".css"));

/** كل مخالفة: الملف والسطر والنص، عشان رسالة الفشل تدلّك عليها */
function offenders(list: string[], pattern: RegExp, text: (f: string) => string = code): string[] {
  return list.flatMap((f) =>
    text(f)
      .split("\n")
      .flatMap((line, i) => (pattern.test(line) ? [`${rel(f)}:${i + 1}: ${line.trim().slice(0, 120)}`] : [])),
  );
}

describe("قواعد التصميم", () => {
  it("الأيقونات بسلّم المقاسات (text-icon-xs لين text-icon-2xl)، مو بكسلات عشوائية", () => {
    expect(offenders(tsx, /text-\[\d+(\.\d+)?px\]/)).toEqual([]);
  });

  it("طبقات z-index من tokens.css بس: في المكوّنات z-raised وأخواتها، وفي CSS من 0 لين 9 أو var(--z-…)", () => {
    expect(offenders(tsx, /(^|[^\w-])z-(\d{2,}|\[)/)).toEqual([]);
    const tokens = path.join(src, "tokens.css");
    const bad = offenders(css.filter((f) => f !== tokens), /z-index:(?!\s*(var\(--z-[a-z]+\)|-?\d\b))/);
    expect(bad).toEqual([]);
    // الطبقات نفسها مرتّبة، وكل وحدة لها أداة في Tailwind
    const layers = [...read(tokens).matchAll(/--z-([a-z]+):\s*(\d+)/g)].map((m) => [m[1]!, Number(m[2])] as const);
    expect(layers.map(([, n]) => n)).toEqual([...layers.map(([, n]) => n)].sort((a, b) => a - b));
    const tw = read(path.join(web, "tailwind.seework.config.cjs"));
    for (const [name] of layers) expect(tw).toContain(`'${name}': 'var(--z-${name})'`);
  });

  it("ما فيه ألوان hex داخل كلاسات المكوّنات: اللون من متغيّر التصميم (bg-[var(--…)] أو أداة Tailwind)", () => {
    expect(offenders(tsx, /-\[#[0-9a-fA-F]{3,8}\]/)).toEqual([]);
  });

  it("الزوايا من --sw-r-* بس: --radius-* القديمة مشتقّة منها في seework.css، وما تتكتب في ملفات التصاميم", () => {
    const designs = ["artk2", "artk3"].map((d) => path.join(src, "seework", `${d}.css`)).concat(path.join(src, "seework", "chat.css"));
    expect(offenders(designs, /--radius(-[a-z]+)?:/)).toEqual([]);
    expect(read(path.join(src, "seework", "seework.css"))).toMatch(/--radius-sm: var\(--sw-r-sm\)/);
  });

  it("أزرار الأيقونات في الهياكل الثلاثة تمر من IconButton (التلميح واسم قارئ الشاشة والضغط بنفس الطريقة)", () => {
    for (const shell of ["ArtkShell", "Artk2Shell", "Artk3Shell"]) {
      const text = code(path.join(src, "seework", `${shell}.tsx`));
      expect(text, shell).toContain("<IconButton");
      // أزرار الشريط القديمة اللي كانت تتكرر بكلاساتها
      expect(text, shell).not.toMatch(/\b(HDR_BTN|PILL_BTN|HIST_BTN|ROUND_ON|DOCK_BTN|DOCK_ON|FRAME_BTN|FRAME_BTN_ON)\b/);
    }
  });

  it("البحث السريع والجرس ملف مشترك، والهياكل ما تستورد من بعض", () => {
    for (const shell of ["Artk2Shell", "Artk3Shell"]) expect(read(path.join(src, "seework", `${shell}.tsx`))).not.toMatch(/from "\.\/ArtkShell"/);
    expect(read(path.join(src, "seework", "ArtkShell.tsx"))).toContain("<NoticeBell");
  });
});
