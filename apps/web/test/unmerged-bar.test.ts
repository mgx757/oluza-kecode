import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_PREFERENCES, emptyUsage, type LineEndingsOnly, type SessionInfo } from "@kecode/shared";
import { LargeReadsSection } from "../src/Settings";
import { hasUnmerged, LineEndingsHint, UnmergedBar } from "../src/UnmergedBar";

const session = (extra: Partial<SessionInfo> = {}): SessionInfo =>
  ({ id: "a", cwd: "D:/copies/a/p", engine: "codex", status: "idle", usage: emptyUsage(), createdAt: 0, lastActivity: 0, workspace: { mode: "worktree", originalDir: "D:/p", git: true, worktreePath: "D:/copies/a/p", branch: "kecode/a", state: "active" }, ...extra }) as SessionInfo;
const bar = (s: SessionInfo, mergeBlock: string | null = null) => renderToStaticMarkup(createElement(UnmergedBar, { session: s, mergeBlock, disabled: null, onMerge: () => {}, send: () => {} }));

describe("شريط التعديلات اللي ما انضمت", () => {
  it("ما فيه تعديلات، أو الدمج شغّال: ما يطلع", () => {
    expect(bar(session())).toBe("");
    expect(bar(session({ unmerged: 0 }))).toBe("");
    expect(bar(session({ unmerged: 3, workspaceOp: "merging" }))).toBe("");
    expect(hasUnmerged(session({ unmerged: 1 }))).toBe(true);
  });

  it("العدد بصيغته، وزر الدمج يتعطل بسببه", () => {
    expect(bar(session({ unmerged: 1 }))).toContain("تعديل ملف واحد");
    expect(bar(session({ unmerged: 2 }))).toContain("تعديلات ملفين");
    expect(bar(session({ unmerged: 5 }))).toContain("5 ملفات متعدّلة");
    const h = bar(session({ unmerged: 5 }), "أوقف الجلسة أولاً");
    expect(h).toContain("ما انضمت لمشروعك بعد");
    expect(h).toMatch(/<button[^>]*disabled=""[^>]*title="أوقف الجلسة أولاً"[^>]*>حفظ ودمج/);
  });

  it("فيه طلب دمج مفتوح: يقول إنها فيه", () => {
    const s = session({ unmerged: 2 });
    expect(bar({ ...s, workspace: { ...s.workspace, pr: { url: "https://github.com/a/b/pull/1" } } })).toContain("في طلب الدمج");
  });
});

describe("توضيح نهايات الأسطر", () => {
  const hint = (info: LineEndingsOnly, total: number) => renderToStaticMarkup(createElement(LineEndingsHint, { info, total }));
  it("كلها أو بعضها، والأمر لو موجود، ونصيحة .gitattributes لو ناقص", () => {
    const all = hint({ count: 2, attributes: false, command: "git restore x" }, 2);
    expect(all).toContain("محتوى هالملفات ما تغيّر");
    expect(all).toContain("git restore x");
    expect(all).toContain("* text=auto");
    const some = hint({ count: 1, attributes: true }, 3);
    expect(some).toContain("والباقي تعديلات فعلية");
    expect(some).not.toContain("جرّب الدمج");
    expect(some).toContain("راجع قواعد هذا الملف");
  });
});

it("إعداد الملفات الكبيرة: يعكس القيمة المحفوظة", () => {
  const box = (warnLargeReads: boolean) => renderToStaticMarkup(createElement(LargeReadsSection, { preferences: { ...DEFAULT_PREFERENCES, warnLargeReads }, connected: true, send: () => {} }));
  expect(box(true)).toContain("checked");
  expect(box(false)).not.toContain("checked");
});
