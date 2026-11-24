import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyUsage, type SessionInfo } from "@seework/shared";
import { MergePanel } from "../src/MergePanel";
import type { ReviewState } from "../src/useServer";

const session: SessionInfo = {
  id: "s1",
  cwd: "C:\wt",
  workspace: { mode: "worktree", originalDir: "C:\p", git: true, worktreePath: "C:\wt", branch: "seework/s1", baseBranch: "main", state: "active" },
  engine: "claude-code",
  status: "idle",
  usage: emptyUsage(),
  createdAt: 1,
  lastActivity: 2,
};
const base = { type: "review", sessionId: "s1", path: "C:\p", diffHash: "h", status: "approved", files: [], checks: [], runs: [], peers: [], history: [], at: 1 };
const render = (extra: Partial<ReviewState>) =>
  renderToStaticMarkup(createElement(MergePanel, { session, review: { ...base, ...extra } as ReviewState, dir: "C:\p", connected: true, busy: false, send: () => true, onNavigate: () => {} }));
const box = (html: string) => /<input type="checkbox"([^>]*)\/>/.exec(html)?.[1] ?? null;

describe("«حذف النسخة والفرع» بعد الدمج أو PR", () => {
  it("قبل أي دمج أو PR ما يظهر", () => {
    expect(render({})).not.toContain("حذف النسخة والفرع");
  });
  it("بعد دمج ناجح: الخيار مفعّل افتراضياً والزر مفتوح", () => {
    const html = render({ merged: { target: "main", commit: "abc", where: "project", at: 1 } });
    expect(html).toContain("حذف النسخة والفرع");
    expect(box(html)).toContain('checked=""');
    expect(html).toMatch(/<button[^>]*class="btn small danger[^"]*"(?![^>]*disabled)[^>]*>/);
  });
  it("بعد PR: الخيار مطفي افتراضياً والزر مقفول لين يفعّله", () => {
    const html = render({ pr: { url: "https://github.com/o/r/pull/1", base: "main", at: 1 } });
    expect(html).toContain("حذف النسخة والفرع");
    expect(box(html)).not.toContain("checked");
    expect(html).toMatch(/<button[^>]*class="btn small danger[^"]*"[^>]*disabled=""/);
  });
  it("دمج معلّق: ما يظهر خيار الحذف (الدمج لازم يكتمل أو يتلغى أول)", () => {
    const html = render({ merged: { target: "main", commit: "abc", where: "project", at: 1 }, mergeState: { target: "main", where: "project", dir: "C:\p", targetHead: "t", branchHead: "b", startedAt: 1, files: ["a"], conflicted: ["a"], resultHash: null, runs: [] } });
    expect(html).not.toContain("حذف النسخة والفرع");
  });
});
