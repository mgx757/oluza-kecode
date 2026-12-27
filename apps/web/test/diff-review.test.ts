import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyUsage, type ChangedFile, type SessionInfo } from "@seework/shared";
import { ChangesReviewDialog, orderFiles } from "../src/ChangesReview";
import { CodeView, DiffView } from "../src/DiffView";
import { checkState, nextStep, turnMark } from "../src/delivery";
import { DIFF_STEP, diffRows, diffText, foldRows, notesMessage, putNote, splitItems, type LineNote } from "../src/diffModel";
import { SwChangesInspector } from "../src/seework/ChangesInspector";
import { UnmergedBar } from "../src/UnmergedBar";
import type { FeedItem } from "../src/useServer";

const lines = (n: number, tag = "x") => Array.from({ length: n }, (_, i) => `${tag}${i}`).join("\n") + "\n";
const view = (props: Parameters<typeof DiffView>[0]) => renderToStaticMarkup(createElement(DiffView, props));
const rowsIn = (html: string) => html.match(/class="diff-row/g)?.length ?? 0;
const file = (path: string, before: string, after: string): ChangedFile => ({ path, status: "modified", before, after });
const session = (extra: Partial<SessionInfo> = {}): SessionInfo =>
  ({ id: "a", cwd: "D:/copies/a/p", engine: "codex", status: "idle", usage: emptyUsage(), createdAt: 0, lastActivity: 0, unmerged: 2, workspace: { mode: "worktree", originalDir: "D:/p", git: true, worktreePath: "D:/copies/a/p", branch: "seework/a", state: "active" }, ...extra }) as SessionInfo;

describe("نموذج الفرق", () => {
  it("المطوي ينفتح لحاله بكل أسطره، والباقي يبقى مطوياً", () => {
    const before = lines(40);
    const after = before.replace("x5\n", "y5\n").replace("x35\n", "y35\n");
    const rows = diffRows(before, after);
    const folded = foldRows(rows);
    const gaps = folded.filter((r) => r.type === "gap");
    expect(gaps.map((g) => g.type === "gap" && g.count)).toEqual([2, 23, 1]);
    const middle = gaps[1]!;
    if (middle.type !== "gap") throw new Error("gap");
    const open = foldRows(rows, new Set([middle.at]));
    expect(open.filter((r) => r.type === "gap")).toHaveLength(2);
    expect(open.length).toBe(folded.length - 1 + 23);
    // كل سطر إما ظاهر أو محسوب في مطوي
    expect(folded.reduce((n, r) => n + (r.type === "gap" ? r.count : 1), 0)).toBe(rows.length);
  });

  it("ما فيه فرق: ما ينعرض شي، والنسخ كنص بنفس شكله القديم", () => {
    expect(foldRows(diffRows("a\nb\n", "a\nb\n"))).toEqual([]);
    expect(diffText("a\nb\n", "a\nc\n")).toBe("  a\n- b\n+ c");
  });

  it("جنب بعض: المحذوف يقابل المضاف، والزايد يقابله فراغ، وما يضيع سطر", () => {
    const items = foldRows(diffRows("a\nb\nc\n", "a\nB\nC\nD\n"));
    const pairs = splitItems(items);
    expect(pairs.map((p) => (p.type === "pair" ? [p.left?.text, p.right?.text] : "gap"))).toEqual([["a", "a"], ["b", "B"], ["c", "C"], [undefined, "D"]]);
  });
});

describe("عارض الفرق الكامل", () => {
  it("ملف فيه 2000 سطر متغيّر: ينرسم على دفعات، والباقي مكتوب عدده", () => {
    const html = view({ before: "", after: lines(2000) });
    expect(rowsIn(html)).toBe(DIFF_STEP);
    expect(html).toContain(`data-diff-rest="${2000 - DIFF_STEP}"`);
    expect(html).toContain(`باقي ${2000 - DIFF_STEP} سطر`);
  });

  it("البطاقة اللي تنتظر قرار: كل الأسطر مرسومة، بدون «باقي»", () => {
    const html = view({ before: "", after: lines(1000), pending: true });
    expect(rowsIn(html)).toBe(1000);
    expect(html).not.toContain("data-diff-rest");
  });

  it("بدون ملاحظات رقم السطر نص، ومعها زر ومفتاح Tab يمر على واحد بس", () => {
    expect(view({ before: "a\n", after: "b\n" })).not.toContain("ln-note");
    const html = view({ before: "a\n", after: "b\n", notes: { notes: [{ path: "f", side: "new", line: 1, code: "b", text: "غيّر الاسم" }], onNote: () => {} } });
    expect(html.match(/ln-note/g)).toHaveLength(2);
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html).toContain("غيّر الاسم");
  });

  it("الكود الحالي: كل الأسطر محسوبة", () => {
    const html = renderToStaticMarkup(createElement(CodeView, { text: lines(DIFF_STEP + 7) }));
    expect(rowsIn(html)).toBe(DIFF_STEP);
    expect(html).toContain('data-diff-rest="7"');
  });

  it("الصندوق الجانبي: المعاينة مقطوعة بعدد مكتوب وزر يفتح الكامل", () => {
    const html = renderToStaticMarkup(createElement(SwChangesInspector, { session: session(), changes: { files: [file("a.ts", "", lines(100))], at: 1 }, loading: false, onClose: () => {}, onOpenFull: () => {} }));
    expect(html).toContain('data-diff-rest="60"');
    expect(html).toContain("باقي 60 سطر");
    expect(html).toContain("مراجعة كاملة");
  });
});

describe("ملاحظات الأسطر", () => {
  const note = (over: Partial<LineNote> = {}): LineNote => ({ path: "b.ts", side: "new", line: 3, code: "const a = 1;", text: "سمّه أوضح", ...over });

  it("تعديلها يستبدلها، والفاضية تحذفها", () => {
    const one = putNote([], note());
    expect(putNote(one, note({ text: "غيره" }))).toEqual([note({ text: "غيره" })]);
    expect(putNote(one, note({ side: "old" }))).toHaveLength(2);
    expect(putNote(one, note({ text: "  " }))).toEqual([]);
  });

  it("رسالة وحدة مرتبة بالملف والسطر، والكود اللي فيه ``` ما يكسرها", () => {
    const text = notesMessage([note(), note({ path: "a.ts", side: "old", line: 9, code: "```js", text: "ليش انحذف؟" })]);
    expect(text.indexOf("1. a.ts (السطر المحذوف 9)")).toBeGreaterThan(0);
    expect(text.indexOf("2. b.ts (سطر 3)")).toBeGreaterThan(text.indexOf("a.ts"));
    expect(text).toContain("````\n```js\n````\nليش انحذف؟");
  });

  it("النافذة: المتعارض أول، والملاحظة على سطر تغيّر تبقى ظاهرة", () => {
    const files = [file("a.ts", "1\n", "2\n"), file("b.ts", "x\n", "y\n")];
    expect(orderFiles(files, ["b.ts"]).map((f) => f.path)).toEqual(["b.ts", "a.ts"]);
    const html = renderToStaticMarkup(createElement(ChangesReviewDialog, {
      session: session({ workspace: { ...session().workspace, resolved: ["b.ts"] } }),
      changes: { files, at: 1 }, loading: false, notes: [note({ line: 1, code: "old text", text: "راجع هذا" })],
      onNotes: () => {}, onSend: () => true, sendBlock: null, queued: false, onRefresh: () => {}, onClose: () => {},
    }));
    expect(html.indexOf("b.ts")).toBeLessThan(html.indexOf("a.ts"));
    expect(html).toContain("كان فيه تعارض");
    expect(html).toContain("تغيّر السطر 1 بعد ملاحظتك عليه");
    expect(html).toContain("راجع هذا");
    expect(html).toContain("ملاحظة واحدة");
  });
});

describe("خطوات التسليم بعد الدور", () => {
  const turn = (key: string) => ({ kind: "turn", key }) as unknown as FeedItem;
  const edit = (key: string, state: string) => ({ kind: "edit", key, state }) as unknown as FeedItem;
  const checks = (key: string, ok: boolean) => ({ kind: "checks", key, ok, results: [] }) as unknown as FeedItem;
  const last = { ok: true, failed: 0, total: 1, at: 1 };

  it("نتيجة الفحص تنحسب للكود الحالي بس", () => {
    expect(checkState([edit("e", "approved"), turn("t")])).toBe("none");
    expect(checkState([edit("e", "approved"), turn("t"), checks("c", true)], last)).toBe("passed");
    expect(checkState([edit("e", "approved"), checks("c", false), turn("t")], last)).toBe("failed");
    expect(checkState([checks("c", true), edit("e", "approved"), turn("t")], last)).toBe("stale");
    // تعديل انرفض ما غيّر شي
    expect(checkState([checks("c", true), edit("e", "rejected"), turn("t")], last)).toBe("passed");
    expect(checkState([], last)).toBe("stale");
  });

  it("الخطوة الجاية: راجع، ثم الفحص لو فشل أو قدم، ثم التسليم", () => {
    expect(nextStep(false, "passed")).toBe("review");
    expect(nextStep(true, "failed")).toBe("checks");
    expect(nextStep(true, "stale")).toBe("checks");
    expect(nextStep(true, "none")).toBe("deliver");
    expect(nextStep(true, "passed")).toBe("deliver");
    expect(turnMark([turn("t1"), edit("e", "approved")])).toBe("t1");
    expect(turnMark([])).toBe("");
  });

  const bar = (extra: Partial<Parameters<typeof UnmergedBar>[0]> = {}) =>
    renderToStaticMarkup(createElement(UnmergedBar, { session: session(), mergeBlock: null, disabled: null, onMerge: () => {}, onOpenPr: () => {}, onReview: () => {}, onOpenChecks: () => {}, send: () => {}, ...extra }));
  const primary = (html: string) => [...html.matchAll(/<(?:button|a)[^>]*class="btn small primary[^"]*"[^>]*data-step="([\w-]+)"/g)].map((m) => m[1]);

  it("زر واحد بارز، وطلب الدمج ظاهر دائماً", () => {
    expect(primary(bar())).toEqual(["review"]);
    expect(primary(bar({ reviewed: true, checks: "failed" }))).toEqual(["checks"]);
    expect(primary(bar({ reviewed: true, checks: "passed" }))).toEqual(["merge"]);
    for (const html of [bar(), bar({ reviewed: true })]) expect(html).toContain('data-step="pr"');
  });

  it("بعد فتح الطلب: رابطه في نفس المكان، ورابط مو http ما ينعرض", () => {
    const withPr = (url: string) => session({ workspace: { ...session().workspace, pr: { url } } });
    const html = bar({ session: withPr("https://github.com/a/b/pull/7"), reviewed: true });
    expect(primary(html)).toEqual(["pr-link"]);
    expect(html).toContain('href="https://github.com/a/b/pull/7"');
    expect(html).toContain("حدّث طلب الدمج");
    expect(bar({ session: withPr("javascript:alert(1)") })).not.toContain("pr-link");
  });

  it("الفحص شغّال: التقدّم وزر الإيقاف بدل زر الفحص", () => {
    const html = bar({ session: session({ checks: { index: 1, total: 3, current: "pnpm test" } as never }) });
    expect(html).toContain("2/3");
    expect(html).not.toContain('data-step="checks"');
  });
});
