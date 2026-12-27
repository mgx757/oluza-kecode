import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditFile, PendingEdit } from "@seework/shared";
import { Feed } from "../src/Chat";
import { HEADLINE_CHARS, SUMMARY_FILES, TurnSummaryCard, headlineOf, relPath, summaryLine, turnSummaries, type TurnSummary } from "../src/TurnSummary";
import type { FeedItem } from "../src/useServer";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const file = (filePath: string, before: string, after: string, extra: Partial<EditFile> = {}): EditFile => ({ tool: before ? "Edit" : "Write", filePath, before, after, ...extra });
const edit = (k: string, e: EditFile, state: "approved" | "rejected" = "approved", more?: EditFile[]): FeedItem => ({ kind: "edit", key: k, edit: { id: k, ...e, ...(more ? { more } : {}) } as PendingEdit, state });
const cmd = (k: string, command: string, state: "approved" | "rejected" = "approved"): FeedItem => ({ kind: "request", key: k, request: { id: k, tool: "Bash", input: { command } }, state });

describe("ملخص الدور", () => {
  it("يجمع الملفات اللي تغيّرت فعلاً وأسطرها، والأوامر والمرفوض والفحوص، ورسالة الوكيل الأخيرة", () => {
    const feed: FeedItem[] = [
      { kind: "user", key: "u1", text: "fix" },
      { kind: "assistant", key: "a1", text: "Looking." },
      edit("e1", file("/p/src/a.ts", "a\nb\n", "a\nc\nd\n")),
      // نفس الملف مرة ثانية: الأسطر تنجمع
      edit("e2", file("/p/src/a.ts", "a\nc\nd\n", "a\nc\nd\ne\n")),
      edit("e3", file("/p/new.ts", "", "x\n"), "approved", [file("/p/gone.ts", "old\n", "", { tool: "Delete" })]),
      edit("e4", file("/p/no.ts", "a", "b"), "rejected"),
      cmd("c1", "npm test"),
      // أمر قراءة ما ينحسب
      cmd("c2", "ls"),
      { kind: "shell", key: "shell-c1", command: "npm test", note: "changed", files: [{ path: "out/log.txt", status: "added", before: "", after: "1\n2\n" }] },
      { kind: "checks", key: "ch", ok: false, results: [], durationMs: 1 },
      { kind: "assistant", key: "a2", text: "## Done\n\nFixed **the bug** in `a.ts` and added [tests](t.md).\n\nMore details." },
      { kind: "turn", key: "t1", durationMs: 5 },
      // دور سؤال وجواب: بدون ملخص
      { kind: "user", key: "u2", text: "why?" },
      { kind: "assistant", key: "a3", text: "Because." },
      { kind: "turn", key: "t2" },
    ];
    const map = turnSummaries(feed);
    expect([...map.keys()]).toEqual(["t1"]);
    const s = map.get("t1")!;
    expect(s.files).toEqual([
      { path: "/p/src/a.ts", status: "modified", added: 3, removed: 1 },
      { path: "/p/new.ts", status: "added", added: 1, removed: 0 },
      { path: "/p/gone.ts", status: "deleted", added: 0, removed: 1 },
      { path: "out/log.txt", status: "added", added: 2, removed: 0 },
    ]);
    expect(s).toMatchObject({ commands: 1, rejected: 1, checks: false, headline: "Fixed the bug in a.ts and added tests." });
  });

  it("العنوان أول فقرة بدون تنسيق ومقطوع، والمسار نسبةً للمجلد", () => {
    expect(headlineOf("**Fixed** the `parser` ([PR](x)).\n\nRest")).toBe("Fixed the parser (PR).");
    expect(headlineOf("```\ncode\n```\n\n- first point")).toBe("first point");
    expect(headlineOf("x".repeat(400))).toHaveLength(HEADLINE_CHARS);
    // عنوان لحاله ينترك لو بعده كلام
    expect(headlineOf("## وش تغيّر\n\nصلّحت الدخول.")).toBe("صلّحت الدخول.");
    expect(headlineOf("## Done")).toBe("Done");
    expect(headlineOf("")).toBe("");
    expect(relPath("C:\\Proj\\src\\a.ts", "c:\\proj")).toBe("src/a.ts");
    expect(relPath("/other/a.ts", "/proj")).toBe("/other/a.ts");
    expect(relPath("rel/a.ts", "/proj")).toBe("rel/a.ts");
  });

  it("سطر الأرقام بالعربي والإنجليزي", () => {
    const s: TurnSummary = { files: [{ path: "a", status: "added" }, { path: "b", status: "modified" }], commands: 1, rejected: 3, checks: true, headline: "" };
    stubLang("ar");
    expect(summaryLine(s)).toBe("غيّر ملفين · نفّذ أمراً · رفضت 3 طلبات · الفحوص نجحت");
    stubLang("en");
    expect(summaryLine(s)).toBe("changed 2 files · ran 1 command · you rejected 3 requests · checks passed");
  });

  it("البطاقة: الأرقام والمجموع وقول الوكيل والملفات، والزايد «و N غيرها»", () => {
    stubLang("en");
    const files = Array.from({ length: SUMMARY_FILES + 2 }, (_, i) => ({ path: `/p/f${i}.ts`, status: "modified" as const, added: 1, removed: 1 }));
    const html = renderToStaticMarkup(createElement(TurnSummaryCard, { summary: { files, commands: 0, rejected: 0, headline: "Fixed it." }, cwd: "/p" }));
    for (const t of ["Turn summary", "Changed 10 files", "+10", "−10", "The agent said: ", "Fixed it.", "f0.ts", "and 2 more"]) expect(html).toContain(t);
    expect(html).not.toContain("f9.ts");
    expect(html).not.toContain("/p/f0.ts</bdi>");
  });

  it("تظهر في المحادثة تحت الدور اللي غيّر ملفات بس", () => {
    stubLang("en");
    const feed: FeedItem[] = [
      { kind: "user", key: "u1", text: "go" },
      edit("e1", file("/p/a.ts", "", "x\n")),
      { kind: "assistant", key: "a1", text: "Created a.ts." },
      { kind: "turn", key: "t1" },
      { kind: "user", key: "u2", text: "thanks" },
      { kind: "assistant", key: "a2", text: "Sure." },
      { kind: "turn", key: "t2" },
    ];
    const html = renderToStaticMarkup(createElement(Feed, { feed, sessionId: "s", cwd: "/p", engine: "claude-code", worktree: false, running: false, send: () => {} }));
    expect(html.match(/Turn summary/g)).toHaveLength(2); // aria-label + العنوان، لبطاقة وحدة
    expect(html).toContain("Changed 1 file");
  });
});
