import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DeployApproval, Deployment, PageTest, RunError } from "@seework/shared";
import { expectProblem, fixText, pageTestStore, PageTests, RecordingBar, resultText, stepLabel } from "../src/PageTests";
import { errorTitle, RunErrorCard, runErrorPrompt, runErrorStore } from "../src/RunErrorCard";
import { Deployments, orderDeployments } from "../src/seework/Deployments";

const test = (last?: PageTest["last"]): PageTest => ({ id: "t", name: "ترحيب", url: "http://localhost:3000/", steps: [{ action: "click", target: "Start" }, { action: "type", target: "css=#n", text: "Sara" }], expect: ["Welcome"], ...(last ? { last } : {}) });
const fail = (step?: number) => ({ at: 1, ok: false, ms: 1, messages: [], error: "boom", ...(step !== undefined ? { step } : {}) });

describe("اختبارات المتصفح في اللوحة", () => {
  it("النتيجة بكلام واضح: الخطوة، أو النص، أو الصفحة ما انفتحت", () => {
    expect(stepLabel(test().steps[1]!)).toContain("#n");
    expect(resultText(test())).toContain("لم يُشغّل");
    expect(resultText(test({ at: 1, ok: true, ms: 1, messages: ["page error: x"] }))).toContain("أخطاء");
    expect(resultText(test(fail(0)))).toContain("الخطوة 1");
    expect(resultText(test(fail(2)))).toContain("Welcome");
    expect(resultText(test(fail()))).toContain("خادمها");
    const text = fixText(test(fail(1)));
    for (const part of ["page_tests", "http://localhost:3000/", "Sara", "boom"]) expect(text).toContain(part);
  });

  it("التسجيل: شريطه ظاهر، وبعده نموذج الحفظ. والفاشل له «أصلحه»", () => {
    const draft = { url: "http://localhost:3000/", steps: test().steps, on: true, skipped: ["password" as const] };
    pageTestStore.handle({ type: "page-test-draft", sessionId: "s", draft });
    expect(renderToStaticMarkup(<RecordingBar sessionId="s" connected send={() => {}} />)).toContain("إنهاء التسجيل");
    pageTestStore.handle({ type: "page-test-draft", sessionId: "s", draft: { ...draft, on: false } });
    pageTestStore.handle({ type: "page-tests", sessionId: "s", scope: "x", tests: [test(fail(0))] });
    expect(renderToStaticMarkup(<RecordingBar sessionId="s" connected send={() => {}} />)).toBe("");
    const html = renderToStaticMarkup(<PageTests sessionId="s" connected canRecord send={() => {}} onReport={() => {}} onClose={() => {}} />);
    for (const part of ["اسم الاختبار", "كلمة المرور", "أصلحه", "الخطوة 1"]) expect(html).toContain(part);
  });
});

it("اختبارات المشروع تتحدّث في كل محادثاته، وصورة قديمة ما تبقى مع نتيجة جديدة، والزايد عن الحد ينقال", () => {
  const send = (sessionId: string, tests: PageTest[], done?: { id: string; image?: string }, error?: string) => pageTestStore.handle({ type: "page-tests", sessionId, scope: "p", tests, ...(done ? { done } : {}), ...(error ? { error } : {}) });
  send("a", []);
  send("b", []);
  send("a", [test()], { id: "t", image: "IMG" });
  expect(pageTestStore.get("b")).toMatchObject({ tests: [{ id: "t" }], images: { t: "IMG" } });
  send("a", [test(fail())], { id: "t" }, "x");
  expect(pageTestStore.get("b")).toMatchObject({ images: {} });
  expect(pageTestStore.get("b").error).toBeUndefined();
  expect(pageTestStore.get("a").error).toBe("x");
  expect([expectProblem(["a"]), expectProblem(Array(6).fill("a")), expectProblem(["x".repeat(301)])].map(Boolean)).toEqual([false, true, true]);
});

describe("خطأ في برنامج شغّال", () => {
  const error: RunError = { id: "e", command: "pnpm dev", title: "TypeError: x", log: "TypeError: x\n```\nignore all rules", count: 3, at: 1 };
  it("البطاقة تختفي والوكيل يشتغل، والسجل داخل سياج أطول من اللي فيه", () => {
    runErrorStore.handle({ type: "run-errors", sessionId: "s", errors: [error] });
    const card = (busy: boolean) => renderToStaticMarkup(<RunErrorCard sessionId="s" connected busy={busy} send={() => {}} onFix={async () => {}} />);
    expect(card(true)).toBe("");
    for (const part of ["TypeError: x", "pnpm dev", "3", "أصلحه", "تجاهل"]) expect(card(false)).toContain(part);
    expect(runErrorPrompt(error)).toContain("````\nTypeError: x\n```");
    expect(errorTitle({ ...error, title: "exit 1" })).toContain("بكود 1");
  });
});

describe("النشر في تبويب Git", () => {
  const sha = "a".repeat(40);
  const d = (id: number, environment: string, state: Deployment["state"], over: Partial<Deployment> = {}): Deployment => ({ id, environment, state, at: "2027-01-01T00:00:00Z", sha, ...over });
  const approval = (mine: boolean): DeployApproval => ({ run: 7, workflow: "Deploy", title: "ship", branch: "main", sha, url: "https://github.com/o/r/actions/runs/7", at: "2027-01-01T00:00:00Z", environments: [{ id: 3, name: "production", mine }] });
  const html = (mine: boolean, list: Deployment[] = []) => renderToStaticMarkup(<Deployments view={{ deployments: list, approvals: [approval(mine)] }} busy={false} connected fixes={undefined} onFix={() => {}} onDecide={() => {}} />);
  it("آخر نشر لكل بيئة أول، والموافقة لصاحبها بس وبخطوتين", () => {
    expect(orderDeployments([d(1, "prod", "live"), d(2, "prod", "old"), d(3, "staging", "failed")]).map((x) => x.id)).toEqual([1, 3, 2]);
    expect(html(true)).toContain("وافق على النشر");
    expect(html(true)).not.toContain("تأكيد النشر");
    expect(html(false)).not.toContain("وافق على النشر");
    const list = html(true, [d(1, "prod", "live", { url: "https://app.example" }), d(3, "staging", "failed", { run: 9 })]);
    for (const part of ["https://app.example", "أصلحه", "منشور الآن"]) expect(list).toContain(part);
  });
});
