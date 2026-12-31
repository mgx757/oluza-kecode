import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { BrowserElement } from "@seework/shared";
import { findSource, openSource, parseSource, saveSource } from "../src/browserSource.js";

/** ملف العنصر المختار في المتصفح: لقاه وفتحه وحفظه، داخل مجلد المحادثة بس */

let root = "";
const put = (rel: string, text: string | Buffer) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const el = (over: Partial<BrowserElement> = {}): BrowserElement => ({ tag: "button", html: "<button>", text: "", selector: "button", components: [], source: "", styles: "", box: { x: 0, y: 0, width: 1, height: 1 }, ...over });

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "seework-source-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("مصدر العنصر بأشكاله", () => {
  expect(parseSource("src/Form.tsx:42")).toEqual({ file: "src/Form.tsx", line: 42 });
  expect(parseSource("C:\\p\\src\\Form.tsx:42:7")).toEqual({ file: "C:/p/src/Form.tsx", line: 42 });
  expect(parseSource("http://localhost:5173/src/Form.tsx?t=1")).toEqual({ file: "src/Form.tsx" });
  expect(parseSource("src/App.vue")).toEqual({ file: "src/App.vue" });
});

it("المصدر المعروف يكفي: نسبي، أو من أصل المشروع والمحادثة في نسخة منه، أو من مشروع داخل المستودع", async () => {
  put("apps/web/src/Form.tsx", "a\nb\n<button id=\"go\">\n");
  const at = (source: string, original?: string) => findSource(root, el({ source, html: '<button id="go">' }), original);
  expect(await at("src/Form.tsx:2")).toEqual([{ file: "apps/web/src/Form.tsx", line: 2 }]);
  expect(await at("/src/Form.tsx")).toEqual([{ file: "apps/web/src/Form.tsx", line: 3 }]);
  expect(await at("D:\\work\\shop\\apps\\web\\src\\Form.tsx:1", "D:\\work\\shop")).toEqual([{ file: "apps/web/src/Form.tsx", line: 1 }]);
});

it("بدون مصدر: يدوّر بالمعرّف والأصناف والنص، والأرجح أول، ويتجاهل المتجاهَل", async () => {
  execFileSync("git", ["init", "-q"], { cwd: root });
  put(".gitignore", "public/\n");
  put("public/index.html", '<button class="btn save">احفظ</button>');
  put("src/Other.tsx", 'const a = <a className="save">x</a>;\n');
  put("src/SaveButton.tsx", 'export const SaveButton = () => (\n  <button\n    className="btn save"\n  >احفظ</button>\n);\n');
  put("node_modules/x/index.js", '<button class="btn save">احفظ</button>');
  const found = await findSource(root, el({ html: '<button class="btn save">', text: "احفظ", components: ["SaveButton"] }));
  expect(found).toEqual([{ file: "src/SaveButton.tsx", line: 2 }]);
  expect(await findSource(root, el({ html: '<button class="zzzz">', text: "مو موجود" }))).toEqual([]);
  // وسم بدون أي دليل ما نخمّن له
  expect(await findSource(root, el())).toEqual([]);
});

it("الفتح داخل المجلد بس، وبدون الملفات الحساسة", async () => {
  put("a.html", "hi");
  put(".env", "KEY=1");
  put(".git/config", "x");
  expect((await openSource(root, "a.html")).text).toBe("hi");
  const out = mkdtempSync(path.join(os.tmpdir(), "seework-out-"));
  writeFileSync(path.join(out, "x.html"), "secret");
  try {
    symlinkSync(out, path.join(root, "link"), "junction");
    for (const f of [".env", ".git/config", `../${path.basename(out)}/x.html`, path.join(out, "x.html"), "link/x.html", "missing.html", "."]) await expect(openSource(root, f), f).rejects.toThrow("لا يمكن فتح");
  } finally {
    rmSync(path.join(root, "link"), { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

it("الحفظ يبقي نهايات الأسطر وBOM، وما يكتب فوق ملف تغيّر", async () => {
  put("a.html", "\uFEFF<p>\r\nواحد\r\n</p>");
  const { text, hash } = await openSource(root, "a.html");
  expect(text).toBe("<p>\nواحد\n</p>");
  const next = await saveSource(root, "a.html", hash, "<p>\nاثنين\n</p>");
  expect(readFileSync(path.join(root, "a.html"), "utf8")).toBe("\uFEFF<p>\r\nاثنين\r\n</p>");
  await expect(saveSource(root, "a.html", hash, "x")).rejects.toThrow("تغيّر الملف بعد");
  await saveSource(root, "a.html", next, "x");
  // حفظين بنفس اللحظة من نفس النسخة: واحد ينحفظ والثاني يعرف
  const same = (await openSource(root, "a.html")).hash;
  const both = await Promise.allSettled(["y", "z"].map((t) => saveSource(root, "a.html", same, t)));
  expect(both.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
  expect((await openSource(root, "a.html")).text).toBe("y");
  // ترميز ثاني أو نهايات مخلوطة: الحفظ كان بيغيّر أسطر ما لمسها
  put("b.html", Buffer.from([0x3c, 0xe9, 0x3e]));
  put("c.html", "a\r\nb\nc");
  for (const f of ["b.html", "c.html"]) await expect(openSource(root, f)).rejects.toThrow("ترميز");
});
