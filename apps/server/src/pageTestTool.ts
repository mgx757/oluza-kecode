import { MAX_TEST_EXPECT, MAX_TEST_NAME, type PageTest } from "@seework/shared";
import { previewUrlProblem } from "./agentPreview.js";
import { parseSteps, STEP_ACTIONS, stepText, type PreviewStep } from "./agentPreviewSteps.js";
import type { SeeWorkToolResult, SeeWorkToolSpec } from "./engines/types.js";
import { keepResult, readPageTests, runPageTest, savePageTest, runningPageTest } from "./pageTests.js";
import type { Session } from "./session.js";
import { boardOf } from "./taskBoards.js";

/** اختبار شغّله المستخدم من اللوحة يبقى ظاهر فيها وإحنا نحدّث القائمة */
const nowRunning = (scope: string) => {
  const id = runningPageTest(scope);
  return id ? { running: id } : {};
};

/** أداة الوكيل لاختبارات المتصفح المحفوظة: يشوفها ويشغّلها بعد تعديله، ويحفظ اختباراً بموافقة المستخدم على خطواته */
export const PAGE_TESTS = "page_tests";

export const pageTestSpec = (): SeeWorkToolSpec => ({
  name: PAGE_TESTS,
  description: [
    "The project's saved browser tests: steps on a local page that the user recorded, or that you saved, and the text that must show at the end. Each run uses a fresh browser with no sign-ins.",
    "Run the ones your change could affect before you say UI work is done. The dev server must be running first.",
    "Save a test when the user asks for one, or after you fixed a UI bug they may want to guard against; the user approves its steps. Saved tests can't be deleted from here.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "run", "save"], description: "list, run or save." },
      name: { type: "string", description: `run: a test's name; leave it out to run all. save: a short name in the user's language, up to ${MAX_TEST_NAME} characters.` },
      url: { type: "string", description: "save: the local address where the test starts." },
      steps: {
        type: "array",
        description: "save: the steps in order, as in preview_screenshot. Use visible names as targets, not coordinates.",
        items: {
          type: "object",
          description: "One step.",
          properties: {
            action: { type: "string", enum: STEP_ACTIONS.filter((a) => a !== "drag"), description: "What to do." },
            target: { type: "string", description: "The element's visible text or label, or a CSS selector that starts with css=." },
            text: { type: "string", description: "type: the text. select: the option. press: the key. wait_for: the text to wait for." },
            direction: { type: "string", enum: ["up", "down", "left", "right"], description: "scroll: the direction." },
          },
          required: ["action"],
          additionalProperties: false,
        },
      },
      expect: { type: "array", items: { type: "string", description: "One text." }, description: `save: up to ${MAX_TEST_EXPECT} texts that must show after the last step.` },
      mobile: { type: "boolean", description: "save: use a phone-sized screen." },
    },
    required: ["action"],
    additionalProperties: false,
  },
});

const ok = (text: string): SeeWorkToolResult => ({ text, isError: false });
const fail = (text: string): SeeWorkToolResult => ({ text, isError: true });
const line = (t: PageTest) => `- "${t.name}" (${t.url}): ${t.steps.length} step(s)${t.expect.length ? `, expects ${t.expect.map((e) => JSON.stringify(e)).join(", ")}` : ""}${t.last ? `. Last run ${t.last.ok ? "passed" : "failed"}` : ""}`;

export async function pageTestTool(s: Session, a: Record<string, unknown>, signal: AbortSignal, ask: (name: string, url: string, steps: readonly PreviewStep[]) => Promise<{ approved: boolean; reason?: string | undefined }>): Promise<SeeWorkToolResult> {
  const { scope, dir } = boardOf(s);
  const tests = readPageTests(scope);
  const name = typeof a.name === "string" ? a.name.trim() : "";
  if (a.action === "list") return ok(tests.length ? tests.map(line).join("\n") : "This project has no saved browser tests.");
  if (a.action === "run") {
    const list = name ? tests.filter((t) => t.name.toLowerCase() === name.toLowerCase()) : tests;
    if (!list.length) return fail(name ? `No saved test is named "${name}". ${tests.length ? `There are: ${tests.map((t) => JSON.stringify(t.name)).join(", ")}.` : "There are none."}` : "This project has no saved browser tests.");
    const lines: string[] = [];
    let failed = 0;
    for (const t of list) {
      if (signal.aborted) return fail("Cancelled.");
      const { result: r, image } = await runPageTest(t, signal);
      // اللوحة تعرض نتيجة الوكيل مثل نتيجة المستخدم
      if (!signal.aborted && keepResult(scope, dir, t, r)) s.emit({ type: "page-tests", sessionId: s.id, scope, tests: readPageTests(scope), ...nowRunning(scope), done: { id: t.id, ...(image ? { image } : {}) } });
      if (!r.ok) failed++;
      lines.push(`- "${t.name}": ${r.ok ? "passed" : `FAILED. ${r.error ?? ""}`}${r.messages.length ? `\n  Page errors: ${r.messages.join("; ")}` : ""}`);
    }
    return { text: `${list.length - failed} of ${list.length} passed.\n${lines.join("\n")}`, isError: failed > 0 };
  }
  if (a.action !== "save") return fail("action must be list, run or save.");
  const url = typeof a.url === "string" ? a.url.trim() : "";
  const problem = previewUrlProblem(url);
  if (problem) return fail(problem);
  const steps = parseSteps(a.steps);
  if (typeof steps === "string") return fail(steps);
  if (tests.some((t) => t.name.toLowerCase() === name.toLowerCase())) return fail(`A test named "${name}" exists already. Use another name.`);
  const decision = await ask(name, url, steps);
  if (!decision.approved) return fail(`The user did not approve this test${decision.reason ? `: ${decision.reason}` : "."}`);
  const test = savePageTest(scope, dir, { name, expect: a.expect }, { url, steps, ...(a.mobile === true ? { mobile: true } : {}) });
  s.emit({ type: "page-tests", sessionId: s.id, scope, tests: readPageTests(scope), ...nowRunning(scope) });
  return ok(`Saved "${test.name}" with ${test.steps.length} step(s): ${steps.map(stepText).join("; ")}. Run it to check that it passes.`);
}
