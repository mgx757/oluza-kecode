import { describe, expect, it } from "vitest";
import { MAX_FIXES, saidNoRun, TurnCheck } from "../src/engines/huomVerify.js";

const good = (text = "ok") => ({ text, isError: false });
const bad = (text: string) => ({ text, isError: true });
const edit = (c: TurnCheck, path = "src/a.ts") => c.note("edit_file", { path }, good());

describe("التحقق قبل نهاية الدور", () => {
  it("بدون تعديل، أو توثيق بس، أو تعديل فشل: ينتهي عادي", () => {
    const c = new TurnCheck();
    c.note("run_command", { command: "npm test" }, bad("x"));
    edit(c, "README.md");
    c.note("edit_file", { path: "src/a.ts" }, bad("declined"));
    expect(c.next(true)).toEqual({ do: "finish" });
  });

  it("فحوص المشروع معتمدة: المحرّك يشغّلها، ونجاحها ينهي، وتعديل بعدها يطلبها من جديد", () => {
    const c = new TurnCheck();
    edit(c);
    expect(c.next(true)).toEqual({ do: "run" });
    c.note("run_checks", {}, good("Checks passed (3s).\n- npm test: pass"));
    expect(c.next(true)).toEqual({ do: "finish" });
    edit(c, "README.md");
    expect(c.next(true)).toEqual({ do: "finish" });
    edit(c);
    expect(c.next(true)).toEqual({ do: "run" });
  });

  it("ما فيه فحوص: يطلب من النموذج مرتين بالكثير، ثم ينتهي «ما انفحص»", () => {
    const c = new TurnCheck();
    edit(c);
    expect(c.next(false)).toMatchObject({ do: "ask", text: expect.stringContaining("src/a.ts") });
    c.note("run_command", { command: "ls" }, good());
    expect(c.next(false)).toMatchObject({ do: "ask" });
    expect(c.next(false)).toEqual({ do: "finish", why: "unchecked" });
  });

  it("الفشل يرجع للنموذج، ونفس الفشل مرتين يوقف حتى لو اختلفت الأوقات", () => {
    const c = new TurnCheck();
    edit(c);
    c.note("run_command", { command: "pnpm test" }, bad("Exit code 1.\n1 failed in 312ms"));
    expect(c.next(true)).toMatchObject({ do: "ask", text: expect.stringContaining("failed") });
    edit(c);
    c.note("run_command", { command: "pnpm test" }, bad("Exit code 1.\n1 failed in 95ms"));
    expect(c.next(true)).toEqual({ do: "finish", why: "failing" });
  });

  it("فشل ثاني بقيمة مختلفة تقدّم مو تكرار، واختبار ما خلص مو نجاح", () => {
    const c = new TurnCheck();
    edit(c);
    c.note("run_checks", {}, good("Checks failed (1s).\nexpected 2, got 1"));
    c.next(true);
    edit(c);
    c.note("run_checks", {}, good("Checks failed (1s).\nexpected 2, got 3"));
    expect(c.next(true).do).toBe("ask");
    edit(c);
    for (const t of ["Affected tests did not finish.", "No affected tests found."]) c.note("affected_tests", {}, good(t));
    expect(c.next(true)).toEqual({ do: "run" });
  });

  it("حد للمحاولات", () => {
    const c = new TurnCheck();
    for (let i = 0; i < MAX_FIXES; i++) {
      edit(c);
      c.note("run_checks", {}, good(`Checks failed (1s).\n- t: FAIL\n${"abcdef"[i]}`));
      expect(c.next(true).do).toBe("ask");
    }
    edit(c);
    c.note("run_checks", {}, good("Checks failed (1s).\nother"));
    expect(c.next(true)).toEqual({ do: "finish", why: "failing" });
  });

  it("المستخدم رفض الفحص: ما نلح عليه", () => {
    const c = new TurnCheck();
    edit(c);
    c.note("run_command", { command: "npm test" }, bad("The user did not allow this command. Don't try"));
    expect(c.next(false)).toEqual({ do: "finish" });
  });

  it("طلب المستخدم الصريح يغلب", () => {
    expect(["أضفها فقط ولا تشغّل شيئًا", "عدّلها بدون تشغيل", "لا تفحص", "من غير اختبار", "don't run anything", "Do not run the tests", "without running tests", "skip the checks"].map(saidNoRun)).toEqual(Array(8).fill(true));
    expect(["أصلح الاختبار الفاشل", "شغّل الاختبارات", "ما سبب فشل التشغيل؟", "run the tests", "the test does not pass", "add a run command", "لا تحذف الملف ثم شغّل الفحص"].map(saidNoRun)).toEqual(Array(7).fill(false));
  });

  it("وش ينحسب فحصاً", () => {
    const state = (command: string, r = good()) => {
      const c = new TurnCheck();
      edit(c, "src/sum.js");
      c.note("run_command", { command }, r);
      return c.state;
    };
    expect(["npx tsc --noEmit", "python -m pytest -q", "go vet ./...", "cargo clippy", "node src/sum.js", "node --check x.js", "./gradlew assemble"].map((x) => state(x))).toEqual(Array(7).fill("passed"));
    expect(["git status", "ls src", "cat package.json", "git checkout main", "git diff -- src/sum.js", "cat src/sum.js", "ls test", "cd test && git log", "Get-Content build/a.js"].map((x) => state(x))).toEqual(Array(9).fill("none"));
    expect(["cd src && npm test", "git status; node sum.js", "./sum.js"].map((x) => state(x))).toEqual(Array(3).fill("passed"));
    const c = new TurnCheck();
    edit(c);
    c.note("diagnostics", {}, good("Problems found.\nTypes: 1 error(s)"));
    expect(c.state).toBe("failed");
    c.note("run_checks", {}, bad("This project has no checks set up"));
    expect(c.state).toBe("failed");
  });
});
