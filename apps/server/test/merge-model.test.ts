import { describe, expect, it } from "vitest";
import { completeGate, mergeGate, prText, type CheckCommand, type CheckRun, type MergePlan, type ReviewDecision } from "@seework/shared";

const H = "a".repeat(64);
const H2 = "b".repeat(64);
const checks: CheckCommand[] = [
  { id: "t", command: "pnpm test", required: true },
  { id: "l", command: "pnpm lint", required: false },
];
const run = (checkId: string, exitCode: number, diffHash = H): CheckRun => ({ checkId, command: checks.find((c) => c.id === checkId)!.command, required: checkId === "t", exitCode, durationMs: 1, output: "", at: 1, diffHash });
const approved: ReviewDecision = { kind: "approved", note: "", diffHash: H, at: 1 };
const plan: Pick<MergePlan, "target" | "targetHead" | "where" | "targetProblem" | "commits" | "uncommitted"> = { target: "main", targetHead: "c".repeat(40), where: "temp", commits: [{ sha: "d".repeat(40), subject: "x", author: "T", at: 1 }], uncommitted: 0 };
const base = { decision: approved, diffHash: H, checks, runs: [run("t", 0)], plan, currentTargetHead: plan.targetHead };

describe("شروط «دمج»", () => {
  it("كلها متحققة: معتمد على نفس الـ diff، والإلزامي نجح عليه، والهدف متحقّق منه (الاختياري الفاشل ما يمنع)", () => {
    expect(mergeGate({ ...base, runs: [run("t", 0), run("l", 1)] })).toEqual({ ok: true, reasons: [] });
  });
  it("بدون اعتماد، أو قرار غير الاعتماد، أو اعتماد على diff ثاني: ممنوع", () => {
    expect(mergeGate({ ...base, decision: undefined }).ok).toBe(false);
    expect(mergeGate({ ...base, decision: { ...approved, kind: "rejected" } }).ok).toBe(false);
    const g = mergeGate({ ...base, decision: { ...approved, diffHash: H2 } });
    expect(g.ok).toBe(false);
    expect(g.reasons.join()).toContain("تغيّر بعد الاعتماد");
  });
  it("الفحص الإلزامي: فشل، أو ما اشتغل، أو اشتغل على diff ثاني، أو شغّال الحين = ممنوع", () => {
    expect(mergeGate({ ...base, runs: [run("t", 1)] }).reasons.join()).toContain("فشل");
    expect(mergeGate({ ...base, runs: [] }).reasons.join()).toContain("ما اشتغلت");
    expect(mergeGate({ ...base, runs: [run("t", 0, H2)] }).ok).toBe(false);
    expect(mergeGate({ ...base, running: ["t"] }).ok).toBe(false);
  });
  it("مشروع بدون فحوص: شرط الفحوص متحقق", () => {
    expect(mergeGate({ ...base, checks: [], runs: [] }).ok).toBe(true);
  });
  it("الهدف: ما انختار، فيه مشكلة، تغيّر عن اللي شافه المستخدم، أو ما فيه شي يندمج = ممنوع", () => {
    expect(mergeGate({ ...base, plan: null }).ok).toBe(false);
    expect(mergeGate({ ...base, plan: { ...plan, targetProblem: "مجلد المشروع فيه تعديلات" } }).reasons).toContain("مجلد المشروع فيه تعديلات");
    expect(mergeGate({ ...base, currentTargetHead: "e".repeat(40) }).reasons.join()).toContain("الفرع الهدف تغيّر");
    expect(mergeGate({ ...base, plan: { ...plan, commits: [], uncommitted: 0 } }).ok).toBe(false);
    expect(mergeGate({ ...base, plan: { ...plan, commits: [], uncommitted: 2 } }).ok).toBe(true);
  });
  it("بدون خطة (plan undefined) = شروط المراجعة فقط (للـ PR)", () => {
    expect(mergeGate({ decision: approved, diffHash: H, checks, runs: [run("t", 0)] }).ok).toBe(true);
  });
});

describe("شروط «إكمال الدمج» بعد التعارض", () => {
  const ok = { conflicted: [], resultHash: H, runs: [run("t", 0)], approval: { hash: H, at: 2 } };
  it("كل الملفات انحلّت، والإلزامي نجح على النتيجة، والنتيجة معتمدة = مسموح", () => {
    expect(completeGate(ok, checks)).toEqual({ ok: true, reasons: [] });
  });
  it("ملف باقي، أو الفحوص على نتيجة قديمة، أو بدون اعتماد، أو اعتماد نتيجة قديمة = ممنوع", () => {
    expect(completeGate({ ...ok, conflicted: ["a.txt"] }, checks).ok).toBe(false);
    expect(completeGate({ ...ok, runs: [run("t", 0, H2)] }, checks).ok).toBe(false);
    expect(completeGate({ ...ok, approval: undefined }, checks).ok).toBe(false);
    expect(completeGate({ ...ok, approval: { hash: H2, at: 2 } }, checks).reasons.join()).toContain("تغيّرت بعد الاعتماد");
  });
});

describe("نص الـ PR", () => {
  it("العنوان من المهمة (سطر واحد)، والنص فيه الوصف وملاحظة المراجعة", () => {
    const t = prText({ title: "إضافة\nميزة", description: "الوصف", note: "تمام", branch: "seework/abcd1234" });
    expect(t.title).toBe("إضافة ميزة");
    expect(t.body).toContain("الوصف");
    expect(t.body).toContain("## ملاحظة المراجعة\n\nتمام");
  });
  it("بدون مهمة: عنوان من الفرع", () => {
    expect(prText({ branch: "seework/abcd1234" }).title).toBe("SeeWork: seework/abcd1234");
  });
});
