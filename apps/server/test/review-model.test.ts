import { describe, expect, it } from "vitest";
import { checkCheckCommands, isTestCommand, reviewStatus, sharedFiles, summarizeChecks, type CheckCommand, type CheckRun } from "@seework/shared";

const run = (checkId: string, command: string, exitCode: number | null, diffHash = "h1", extra: Partial<CheckRun> = {}): CheckRun => ({ checkId, command, required: true, exitCode, durationMs: 10, output: "", at: 1, diffHash, ...extra });

describe("حالة المراجعة وبصمة الـ diff", () => {
  it("بدون قرار = بانتظار المراجعة؛ القرار يسري ما دام الـ diff نفسه، وأي تغيير يرجّعها بانتظار المراجعة", () => {
    expect(reviewStatus(undefined, "h1")).toBe("pending");
    const d = { kind: "approved" as const, note: "", diffHash: "h1", at: 1 };
    expect(reviewStatus(d, "h1")).toBe("approved");
    expect(reviewStatus(d, "h2")).toBe("pending");
    expect(reviewStatus({ ...d, kind: "rejected" }, "h2")).toBe("pending");
    // ما انحسبت البصمة (خطأ git مثلاً): القرار يبقى
    expect(reviewStatus(d, null)).toBe("approved");
  });
});

describe("ملخص الفحوص (إلزامي/اختياري)", () => {
  const checks: CheckCommand[] = [
    { id: "t", command: "pnpm test", required: true },
    { id: "c", command: "pnpm typecheck", required: true },
    { id: "l", command: "pnpm lint", required: false },
  ];

  it("بدون فحوص = none؛ إلزامي ما اشتغل = يحتاج تشغيل", () => {
    expect(summarizeChecks([], [], "h1").overall).toBe("none");
    const s = summarizeChecks(checks, [], "h1");
    expect(s.overall).toBe("needs-run");
    expect(s.rows.map((r) => r.state)).toEqual(["never-run", "never-run", "never-run"]);
    expect(s.required).toEqual({ passed: 0, failed: 0, pending: 2 });
    expect(s.optional).toEqual({ passed: 0, failed: 0, pending: 1 });
  });

  it("الاختياري الفاشل ما يمنع النجاح؛ الإلزامي الفاشل يفشّل الكل", () => {
    const ok = summarizeChecks(checks, [run("t", "pnpm test", 0), run("c", "pnpm typecheck", 0), run("l", "pnpm lint", 1)], "h1");
    expect(ok.overall).toBe("passed");
    expect(ok.optional).toEqual({ passed: 0, failed: 1, pending: 0 });
    const bad = summarizeChecks(checks, [run("t", "pnpm test", 2), run("c", "pnpm typecheck", 0)], "h1");
    expect(bad.overall).toBe("failed");
    expect(bad.required).toEqual({ passed: 1, failed: 1, pending: 0 });
  });

  it("آخر تشغيل هو المعتمد؛ diff تغيّر = قديم؛ أمر انعدّل = يحتاج تشغيل؛ مهلة أو خطأ = فشل؛ الشغّال = يشتغل", () => {
    const runs = [run("t", "pnpm test", 1), run("t", "pnpm test", 0), run("c", "pnpm typecheck", 0, "old"), run("l", "npm run lint", 0)];
    const s = summarizeChecks(checks, runs, "h1", []);
    expect(s.rows.map((r) => r.state)).toEqual(["passed", "stale", "never-run"]);
    expect(s.overall).toBe("needs-run");
    expect(summarizeChecks(checks, [run("t", "pnpm test", 0, "h1", { timedOut: true })], "h1").rows[0].state).toBe("failed");
    expect(summarizeChecks(checks, [run("t", "pnpm test", null, "h1", { error: "x" })], "h1").rows[0].state).toBe("failed");
    expect(summarizeChecks(checks, runs, "h1", ["c"]).rows[1].state).toBe("running");
  });

  it("التحقق من قائمة الفحوص", () => {
    expect(checkCheckCommands([{ id: "a", command: " pnpm test ", required: true }])).toEqual({ ok: true, checks: [{ id: "a", command: "pnpm test", required: true }] });
    expect(checkCheckCommands([{ id: "a", command: "", required: true }]).ok).toBe(false);
    expect(checkCheckCommands([{ id: "a", command: "x\ny", required: true }]).ok).toBe(false);
    expect(checkCheckCommands([{ id: "a", command: "x", required: "yes" }]).ok).toBe(false);
    expect(checkCheckCommands([{ id: "a", command: "x", required: true }, { id: "a", command: "y", required: true }]).ok).toBe(false);
    expect(checkCheckCommands([{ id: "a", command: "x", required: true }, { id: "b", command: "x", required: false }]).ok).toBe(false);
    expect(checkCheckCommands("nope").ok).toBe(false);
  });
});

describe("أوامر الوكيل اللي تبان فحوصاً", () => {
  it("يتعرّف على الاختبارات وtypecheck وlint، ويتجاهل git وecho", () => {
    for (const c of ["pnpm test", "npm run test:unit", "pnpm -r typecheck", "npx vitest run", "cd app && pnpm test", "pytest -q", "cargo test", "go test ./...", "npx tsc --noEmit", "yarn lint"]) expect(isTestCommand(c), c).toBe(true);
    for (const c of ["git commit -m test", "echo test", "ls tests", "pnpm install", "node build.js", "cat test.txt"]) expect(isTestCommand(c), c).toBe(false);
  });
});

describe("ملف تعدّله أكثر من جلسة", () => {
  it("يرجّع الملفات المشتركة فقط مع كل الجلسات والمحرّكات", () => {
    const m = sharedFiles([
      { sessionId: "s1", engine: "claude-code", files: [{ path: "a.ts", status: "modified" }, { path: "b.ts", status: "added" }] },
      { sessionId: "s2", engine: "codex", files: [{ path: "a.ts", status: "deleted" }] },
      { sessionId: "s3", engine: "claude-code", files: [{ path: "a.ts", status: "modified" }, { path: "c.ts", status: "modified" }] },
    ]);
    expect(Object.keys(m)).toEqual(["a.ts"]);
    expect(m["a.ts"]).toEqual([
      { sessionId: "s1", engine: "claude-code", status: "modified" },
      { sessionId: "s2", engine: "codex", status: "deleted" },
      { sessionId: "s3", engine: "claude-code", status: "modified" },
    ]);
    expect(sharedFiles([{ sessionId: "s1", engine: "codex", files: [{ path: "a", status: "added" }] }])).toEqual({});
  });
});
