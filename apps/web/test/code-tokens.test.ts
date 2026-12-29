import { describe, expect, it } from "vitest";
import { codeTokens, MAX_HIGHLIGHT_CHARS, type TokenKind } from "../src/codeTokens";

/** نص كل قطعة ملوّنة مع نوعها */
const seen = (lang: string, text: string) => codeTokens(lang, text).map((t) => [t.kind, text.slice(t.from, t.to)] as [TokenKind, string]);
const has = (lang: string, text: string, ...want: [TokenKind, string][]) => {
  const got = seen(lang, text);
  for (const w of want) expect(got, `${lang}: ${w.join(" ")}`).toContainEqual(w);
};

describe("تلوين الكود في الردود", () => {
  it("TypeScript: كلمات ونصوص وتعليقات، والكلمة داخل نص أو بعد نقطة ما تنحسب", () => {
    const code = 'import { a } from "./if"; // return هنا\nconst n: Item = map.delete(0x1F) / 2;\nconst r = /a\\/b/g;';
    has("ts", code, ["kw", "import"], ["str", '"./if"'], ["com", "// return هنا"], ["kw", "const"], ["typ", "Item"], ["fn", "delete"], ["num", "0x1F"], ["num", "2"], ["str", "/a\\/b/g"]);
    expect(seen("ts", code).filter(([k, t]) => k === "kw" && (t === "return" || t === "delete" || t === "if"))).toEqual([]);
  });

  it("كل لغة نذكرها تلوّن سطراً منها", () => {
    has("tsx", "<Card title=\"x\" />", ["typ", "Card"], ["str", '"x"']);
    has("json", '{ "a": "b", "n": -1.5, "t": true }', ["var", '"a"'], ["str", '"b"'], ["num", "-1.5"], ["num", "true"]);
    has("bash", "# علّق\nPORT=3000 pnpm dev --host $HOME | grep 'x'", ["com", "# علّق"], ["var", "PORT"], ["typ", "--host"], ["var", "$HOME"], ["fn", "grep"], ["str", "'x'"]);
    has("powershell", 'get-childitem -Path "C:\\x" | Where-Object { $_.Name }', ["fn", "get-childitem"], ["typ", "-Path"], ["str", '"C:\\x"'], ["fn", "Where-Object"], ["var", "$_"]);
    has("python", '@app.get("/")\ndef f(self):\n    """شرح"""\n    return None', ["var", "@app.get"], ["kw", "def"], ["fn", "f"], ["str", '"""شرح"""'], ["num", "None"]);
    has("SQL", "SELECT count(*) from users where name = 'it''s' -- x", ["kw", "SELECT"], ["fn", "count"], ["kw", "where"], ["str", "'it''s'"], ["com", "-- x"]);
    has("css", ".a { color: #fff; margin: 0 12px; --x: 1 }", ["typ", ".a"], ["var", "color"], ["num", "#fff"], ["num", "12px"], ["var", "--x"]);
    has("html", '<!-- x --><a href="/b">don\'t</a>', ["com", "<!-- x -->"], ["typ", "<a"], ["var", "href"], ["str", '"/b"']);
    has("yaml", "on:\n  - name: test # x\n    ok: true", ["com", "# x"], ["num", "true"]);
    has("rust", "fn f<'a>(x: &'a str) { println!(\"hi\") }", ["kw", "fn"], ["var", "'a"], ["fn", "println!"], ["str", '"hi"']);
    has("go", "func main() { x := `a` }", ["kw", "func"], ["fn", "main"], ["str", "`a`"]);
    has("cs", "public class A { }", ["kw", "public"]);
    has("php", "<?php echo $x;", ["kw", "echo"], ["var", "$x"]);
    has("dockerfile", "FROM node:22 AS build", ["kw", "FROM"], ["kw", "AS"]);
    has("toml", "[a]\nb = \"c\"", ["typ", "[a]"], ["str", '"c"']);
    has("bat", "@echo off\nset X=%PATH%", ["var", "%PATH%"]);
    for (const [lang, text, kind] of [["java", "return 1;", "kw"], ["cpp", "#include <x>", "var"], ["swift", "let a = 1", "kw"], ["dart", "final a = 1;", "kw"], ["ruby", "def a; end", "kw"], ["lua", "local a = 1", "kw"]] as const) expect(seen(lang, text).map((x) => x[0]), lang).toContain(kind);
  });

  it("diff بالسطر: مضاف ومحذوف، وعناوين الملفات مو منهم", () => {
    expect(seen("diff", "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n same")).toEqual([["com", "--- a/x"], ["com", "+++ b/x"], ["kw", "@@ -1 +1 @@"], ["del", "-old"], ["add", "+new"]]);
  });

  it("اسم اللغة مع مسار، ولغة مجهولة، وكود طويل", () => {
    expect(seen("TS:src/a.ts", "const a")).toEqual([["kw", "const"]]);
    for (const lang of ["", "text", "constructor", "mermaid"]) expect(codeTokens(lang, "const a = 1")).toEqual([]);
    expect(codeTokens("ts", "a ".repeat(MAX_HIGHLIGHT_CHARS))).toEqual([]);
  });

  it("الرد وهو ينكتب: نص وتعليق ما انقفلوا، والقطع مرتبة وما تتداخل", () => {
    has("ts", "/* لسه", ["com", "/* لسه"]);
    has("ts", "const a = `x ${b", ["str", "`x ${b"]);
    has("python", 'a = """x\ny', ["str", '"""x\ny']);
    const t = codeTokens("ts", "const a = 'x'; // y\nfoo(1)");
    t.forEach((x, i) => expect(x.from).toBeGreaterThanOrEqual(i ? t[i - 1]!.to : 0));
  });

  it("نص غريب ما يعلّق الواجهة", () => {
    const langs = "ts jsx json html css bash powershell bat python sql yaml toml diff dockerfile go rust java cpp cs swift dart php ruby lua".split(" ");
    for (const bad of ['"', "'", "`", "\\", "/", "-", " ", "\t", "a", "a-", "<a ", "/*", "[", "#", "$", ":", "- ", "0", "\n", "=/["]) {
      const text = bad.repeat(Math.floor(MAX_HIGHLIGHT_CHARS / bad.length));
      for (const lang of langs) {
        const t0 = performance.now();
        codeTokens(lang, text);
        expect(performance.now() - t0, `${lang} ${JSON.stringify(bad)}`).toBeLessThan(1000);
      }
    }
  }, 60_000);
});
