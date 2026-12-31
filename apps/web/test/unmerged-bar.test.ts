import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_PREFERENCES, emptyUsage, type LineEndingsOnly, type SessionInfo } from "@seework/shared";
import { LargeReadsSection } from "../src/Settings";
import { mergeBlockReason } from "../src/sessionUi";
import { hasUnmerged, LineEndingsHint, UnmergedBar } from "../src/UnmergedBar";

const session = (extra: Partial<SessionInfo> = {}): SessionInfo =>
  ({ id: "a", cwd: "D:/copies/a/p", engine: "codex", status: "idle", usage: emptyUsage(), createdAt: 0, lastActivity: 0, workspace: { mode: "worktree", originalDir: "D:/p", git: true, worktreePath: "D:/copies/a/p", branch: "seework/a", state: "active" }, ...extra }) as SessionInfo;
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
    expect(bar(session({ unmerged: 5 }))).toContain("5 ملفات معدّلة");
    const h = bar(session({ unmerged: 5 }), "أوقف الجلسة أولاً");
    expect(h).toContain("لم تُضمّ إلى مشروعك بعد");
    expect(h).toMatch(/<button[^>]*disabled=""[^>]*title="أوقف الجلسة أولاً"[^>]*>حفظ ودمج/);
  });

  it("فيه طلب دمج مفتوح: يقول إنها فيه", () => {
    const s = session({ unmerged: 2 });
    expect(bar({ ...s, workspace: { ...s.workspace, pr: { url: "https://github.com/a/b/pull/1" } } })).toContain("في طلب الدمج");
  });
});

describe("تعارض في نسخة الجلسة", () => {
  const s = (extra: Partial<SessionInfo> = {}) => {
    const base = session({ unmerged: 3, ...extra });
    return { ...base, workspace: { ...base.workspace, conflicts: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"] } };
  };
  it("خطوات الدمج تختفي، ويطلع حل التعارض بملفاته", () => {
    const h = bar(s());
    expect(h).toContain('data-step="conflict"');
    expect(h).toContain("5 ملفات فيها تعارض");
    expect(h).toContain("و1 غيرها");
    expect(h).toMatch(/class="btn small primary"[^>]*>دع الوكيل يحلّه/);
    expect(h).not.toContain('data-step="merge"');
    expect(mergeBlockReason(s(), true)).toBe("حل التعارض أولاً");
  });

  it("والوكيل شغّال الأزرار مقفلة، ووقت التحديث ما يطلع شي", () => {
    const h = bar(s({ status: "running" }));
    expect(h).toContain("الوكيل يحله داخل نسخة الجلسة");
    expect(h.match(/<button/g)).toHaveLength(3);
    expect(h.match(/disabled=""/g)).toHaveLength(3);
    expect(bar(s({ workspaceOp: "updating" }))).toBe("");
  });
});

describe("توضيح نهايات الأسطر", () => {
  const hint = (info: LineEndingsOnly, total: number) => renderToStaticMarkup(createElement(LineEndingsHint, { info, total }));
  it("كلها أو بعضها، والأمر لو موجود، ونصيحة .gitattributes لو ناقص", () => {
    const all = hint({ count: 2, attributes: false, command: "git restore x" }, 2);
    expect(all).toContain("محتوى هذه الملفات لم يتغيّر");
    expect(all).toContain("git restore x");
    expect(all).toContain("* text=auto");
    const some = hint({ count: 1, attributes: true }, 3);
    expect(some).toContain("والبقية تعديلات فعلية");
    expect(some).not.toContain("جرّب الدمج");
    expect(some).toContain("راجع قواعد هذا الملف");
  });
});

it("إعداد الملفات الكبيرة: يعكس القيمة المحفوظة", () => {
  const box = (warnLargeReads: boolean) => renderToStaticMarkup(createElement(LargeReadsSection, { preferences: { ...DEFAULT_PREFERENCES, warnLargeReads }, connected: true, send: () => {} }));
  expect(box(true)).toContain("checked");
  expect(box(false)).not.toContain("checked");
});
