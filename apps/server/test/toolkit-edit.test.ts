import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toEnglish, type ToolkitDraft } from "@seework/shared";
import { listToolkit } from "../src/toolkit.js";
import { readInstructions, readToolkitFile, saveInstructions, saveToolkitFile, setHead } from "../src/toolkitEdit.js";

let root: string;
const at = (...p: string[]) => path.join(root, ...p);
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(at(file)), { recursive: true });
  writeFileSync(at(file), text);
  return at(file);
};
vi.mock("../src/claudeConfig.js", async (original) => ({ ...(await original<object>()), sharedClaudeDir: () => path.join(root, "home", ".claude") }));

const draft = (o: Partial<ToolkitDraft> = {}): ToolkitDraft => ({ kind: "agent", engine: "claude-code", scope: "user", name: "code-reviewer", description: 'يراجع: "الكود"', body: "راجع التغييرات.", ...o });

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "seework-toolkit-edit-"));
  mkdirSync(at("proj"));
  vi.stubEnv("CODEX_HOME", at("codex"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("إنشاء وتعديل التخصيصات", () => {
  it("ينشئ كل نوع في مكانه، ويطلع في القائمة بوصفه", () => {
    expect(saveToolkitFile(draft({ model: "sonnet" }))).toBe(at("home", ".claude", "agents", "code-reviewer.md"));
    expect(saveToolkitFile(draft({ kind: "skill", scope: "project", dir: at("proj") }))).toBe(at("proj", ".claude", "skills", "code-reviewer", "SKILL.md"));
    expect(saveToolkitFile(draft({ kind: "command", engine: "codex", description: "" }))).toBe(at("codex", "prompts", "code-reviewer.md"));
    expect(listToolkit().find((i) => i.kind === "agent")).toMatchObject({ name: "code-reviewer", description: 'يراجع: "الكود"', model: "sonnet" });
  });

  it("ما يكتب فوق موجود، ويرفض الأسماء اللي تطلع من المجلد", () => {
    const f = saveToolkitFile(draft());
    const text = readFileSync(f, "utf8");
    expect(() => saveToolkitFile(draft({ body: "ثاني" }))).toThrow(/بالاسم نفسه/);
    expect(readFileSync(f, "utf8")).toBe(text);
    for (const name of ["../x", "a/b", "A", "con", "", "a.b"]) expect(() => saveToolkitFile(draft({ name })), name).toThrow(/الاسم من حروف/);
  });

  it("التعديل يخلي باقي الرأس، ويرفض لو تغيّر الملف من برا", () => {
    const f = put("home/.claude/agents/a.md", "---\r\nname: a\r\ndescription: >\r\n  one\r\n  two\r\ntools: Read, Grep\r\n---\r\nold\r\n");
    const open = readToolkitFile(f);
    expect(open).toMatchObject({ description: "one two", model: "", body: "old\n" });
    saveToolkitFile(draft({ name: "a", description: "new", body: "x\ny\n", file: f, hash: open.hash }));
    expect(readFileSync(f, "utf8")).toBe("---\r\nname: a\r\ndescription: new\r\ntools: Read, Grep\r\n---\r\nx\r\ny\r\n");
    expect(() => saveToolkitFile(draft({ name: "a", file: f, hash: open.hash }))).toThrow(/تغيّر الملف من الخارج/);
  });

  it("ما يفتح ملف مو من القائمة", () => {
    const f = put("home/.claude/settings.json", "{}");
    expect(() => readToolkitFile(f)).toThrow(/القائمة/);
    expect(() => saveToolkitFile(draft({ file: f, hash: "x" }))).toThrow(/القائمة/);
  });

  it("رابط داخل المشروع لبرا: ما نقرا ولا نكتب", () => {
    put("outside/x.md", "---\nname: x\n---\nsecret");
    mkdirSync(at("proj", ".claude"));
    symlinkSync(at("outside"), at("proj", ".claude", "agents"), "junction");
    expect(() => readToolkitFile(at("proj", ".claude", "agents", "x.md"), at("proj"))).toThrow(/خارج مجلد المشروع/);
    expect(() => saveToolkitFile(draft({ scope: "project", dir: at("proj") }))).toThrow(/خارج مجلد المشروع/);
    expect(existsSync(at("outside", "code-reviewer.md"))).toBe(false);
  });

  it("الأخطاء لها ترجمة", () => {
    for (const bad of [{ name: "A" }, { body: "" }, { description: "" }, { model: "a b" }, { engine: "codex" as const }, { scope: "project" as const }]) {
      try {
        saveToolkitFile(draft(bad));
        expect.unreachable();
      } catch (err) {
        expect(toEnglish((err as Error).message)).not.toMatch(/[\u0600-\u06FF]/);
      }
    }
  });

  it("ملف بدون رأس: ينضاف الرأس لو احتجناه بس", () => {
    expect(setHead("hi", {}, "hi")).toBe("hi");
    expect(setHead("hi", { description: "a: b" }, "hi")).toBe('---\ndescription: "a: b"\n---\nhi');
  });
});

describe("تعليمات المشروع", () => {
  it("تنقرا وتنحفظ من جذر المشروع، بنهايات أسطرها، وترفض لو تغيّرت من برا", () => {
    const dir = at("proj");
    expect(readInstructions(dir)).toEqual([{ name: "CLAUDE.md", text: "" }, { name: "AGENTS.md", text: "" }]);
    saveInstructions(dir, "AGENTS.md", "شغّل pnpm test\n\n", undefined);
    expect(readFileSync(path.join(dir, "AGENTS.md"), "utf8")).toBe("شغّل pnpm test\n");
    writeFileSync(path.join(dir, "CLAUDE.md"), "one\r\ntwo\r\n");
    const claude = readInstructions(dir)[0]!;
    expect(claude.text).toBe("one\ntwo\n");
    saveInstructions(dir, "CLAUDE.md", "one\nthree", claude.hash);
    expect(readFileSync(path.join(dir, "CLAUDE.md"), "utf8")).toBe("one\r\nthree\r\n");
    expect(() => saveInstructions(dir, "CLAUDE.md", "x", claude.hash)).toThrow(/تغيّر الملف من الخارج/);
    expect(() => saveInstructions(dir, "AGENTS.md", "x", undefined)).toThrow(/تغيّر الملف من الخارج/);
    // الحد على اللي ينكتب بنهايات أسطره، فاللي انحفظ ينفتح دايماً
    expect(() => saveInstructions(dir, "CLAUDE.md", "a\n".repeat(200_000), readInstructions(dir)[0]!.hash)).toThrow(/طويلة/);
    expect(readInstructions(dir)[0]!.text).toBe("one\nthree\n");
  });

  it("ملفين بس، وداخل مشروع موجود بس", () => {
    const dir = at("proj");
    for (const name of ["../x.md", "package.json", ""]) expect(() => saveInstructions(dir, name, "x", undefined)).toThrow(/لا يمكن حفظ/);
    expect(() => saveInstructions(dir, "CLAUDE.md", "  ", undefined)).toThrow(/اكتب التعليمات/);
    expect(() => readInstructions("relative")).toThrow(/اختر مشروع/);
    expect(() => readInstructions(at("missing"))).toThrow(/اختر مشروع/);
  });
});
