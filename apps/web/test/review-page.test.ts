import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyUsage, summarizeChecks, type SessionInfo } from "@seework/shared";
import { ReviewPage } from "../src/Review";
import { checksLine, fileEntries, filterEntries, sideBySide } from "../src/reviewModel";
import type { ReviewState } from "../src/useServer";

const session = (id: string, extra: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  cwd: `C:\\data\\wt\\${id}`,
  workspace: { mode: "worktree", originalDir: "C:\\p", git: true, worktreePath: `C:\\data\\wt\\${id}`, branch: `seework/${id}`, baseBranch: "main", baseCommit: "a".repeat(40), state: "active" },
  engine: "claude-code",
  status: "idle",
  usage: emptyUsage(),
  createdAt: 1,
  lastActivity: 2,
  ...extra,
});

describe("قائمة ملفات المراجعة", () => {
  const list = fileEntries(
    { sessionId: "s1", engine: "claude-code", files: [{ path: "a.ts", status: "modified" }, { path: "b.ts", status: "added" }] },
    [{ sessionId: "s2", engine: "codex", files: [{ path: "a.ts", status: "deleted" }, { path: "c.ts", status: "modified" }] }],
  );

  it("الملف المشترك بين جلستين معلّم بالمحرّكين في صفوف الجلستين", () => {
    expect(list.filter((f) => f.path === "a.ts").map((f) => [f.sessionId, f.sessions.map((x) => x.engine)])).toEqual([
      ["s1", ["claude-code", "codex"]],
      ["s2", ["claude-code", "codex"]],
    ]);
    expect(list.find((f) => f.path === "b.ts")!.sessions).toEqual([]);
  });

  it("التصفية بالجلسة والمحرّك ونوع التغيير", () => {
    expect(filterEntries(list, "session", "all").map((f) => f.path)).toEqual(["a.ts", "b.ts"]);
    expect(filterEntries(list, "all", "all")).toHaveLength(4);
    expect(filterEntries(list, "engine:codex", "all").map((f) => f.path)).toEqual(["a.ts", "c.ts"]);
    expect(filterEntries(list, "all", "modified").map((f) => `${f.sessionId}:${f.path}`)).toEqual(["s1:a.ts", "s2:c.ts"]);
  });
});

describe("العرض الجانبي", () => {
  it("المحذوف يقابل المضاف، والسياق البعيد ينطوي", () => {
    const before = ["1", "2", "3", "4", "5", "6", "7", "8", "old", "10"].join("\n") + "\n";
    const after = ["1", "2", "3", "4", "5", "6", "7", "8", "new", "extra", "10"].join("\n") + "\n";
    const rows = sideBySide(before, after);
    expect(rows[0]).toMatchObject({ kind: "gap", count: 5 });
    expect(rows[0]!.kind === "gap" && rows[0]!.rows.length).toBe(5);
    const pair = rows.find((r) => r.kind === "line" && r.left?.type === "del");
    expect(pair).toMatchObject({ left: { text: "old", no: 9, type: "del" }, right: { text: "new", no: 9, type: "add" } });
    expect(rows.find((r) => r.kind === "line" && !r.left && r.right?.text === "extra")).toBeTruthy();
  });
});

describe("سطر الفحوص", () => {
  it("يعرض الإلزامية والاختيارية", () => {
    const checks = [
      { id: "t", command: "pnpm test", required: true },
      { id: "l", command: "pnpm lint", required: false },
    ];
    const run = (checkId: string, command: string, exitCode: number) => ({ checkId, command, required: true, exitCode, durationMs: 1, output: "", at: 1, diffHash: "h" });
    expect(checksLine(summarizeChecks([], [], "h"))).toBe("ما فيه فحوص للمشروع");
    expect(checksLine(summarizeChecks(checks, [], "h"))).toContain("يحتاج تشغيل 1");
    expect(checksLine(summarizeChecks(checks, [run("t", "pnpm test", 0), run("l", "pnpm lint", 1)], "h"))).toBe("الإلزامية 1/1 نجحت — الاختيارية 0/1 · فشل 1");
  });
});

describe("صفحة المراجعة", () => {
  const s1 = session("s1");
  const review: ReviewState = {
    type: "review",
    sessionId: "s1",
    path: "C:\\p",
    diffHash: "h",
    status: "pending",
    files: [{ path: "src/a.ts", status: "modified", before: "x\n", after: "y\n" }],
    checks: [{ id: "t", command: "pnpm test", required: true }],
    runs: [],
    peers: [{ sessionId: "s2", engine: "codex", files: [{ path: "src/a.ts", status: "modified" }] }],
    history: [{ kind: "command", tool: "Bash", command: "pnpm test", exitCode: 0, durationMs: 1200, output: "ok", test: true }],
    at: 5,
  };
  const render = (extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(ReviewPage, { session: s1, sessions: [s1, session("s2", { engine: "codex" })], titleOf: (s: SessionInfo) => `جلسة ${s.id}`, lost: {}, connected: true, review, patch: null, send: () => true, onSelect: () => {}, onUsage: () => {}, onDelete: () => {}, onNavigate: () => {}, onOpenChat: () => {}, ...extra }),
    );

  it("ثلاث لوحات بالترتيب (الملفات ثم الـ diff ثم الفحوص والقرار)، ومسار النسخة LTR، وA/M/D و+/-", () => {
    const html = render();
    const files = html.indexOf('aria-label="الملفات"');
    const diff = html.indexOf('aria-label="الفرق"');
    const side = html.indexOf('aria-label="الفحوص والقرار"');
    expect(files).toBeGreaterThan(-1);
    expect(files < diff && diff < side).toBe(true);
    expect(html).toContain('<bdi dir="ltr" class="mono">C:\\data\\wt\\s1</bdi>');
    expect(html).toMatch(/class="file-letter modified"[^>]*>M</);
    expect(html).toContain('<span class="plus">+1</span>');
    expect(html).toContain("فتح في مساحة العمل");
    expect(html).toContain("تنزيل patch");
  });

  it("الملف المشترك يعرض محرّكات الجلستين؛ الفحص اللي ما اشتغل «يحتاج تشغيل»؛ واختبار الوكيل منفصل", () => {
    const html = render();
    expect(html).toContain("تعدّله 2 جلسات");
    expect(html).toMatch(/Codex[^<]*M/i);
    expect(html).toContain("يحتاج تشغيل");
    expect(html).toContain("اختبارات شغّلها الوكيل");
    expect(html).toContain("ما اشتغل أي فحص على هذي الجلسة.");
  });

  it("أزرار القرار: «طلب تعديل» معطّل بدون ملاحظة، والكل معطّل والجلسة تعمل", () => {
    const btn = (html: string, text: string) => new RegExp(`<button[^>]*disabled=""[^>]*>${text}</button>`).test(html);
    const idle = render();
    expect(btn(idle, "اعتماد")).toBe(false);
    expect(btn(idle, "طلب تعديل")).toBe(true);
    expect(btn(idle, "رفض")).toBe(false);
    const busy = render({ session: { ...s1, status: "running" } });
    expect(btn(busy, "اعتماد")).toBe(true);
    expect(btn(busy, "رفض")).toBe(true);
  });
});
