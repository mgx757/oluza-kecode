import { describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "@seework/shared";
import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { checkAnswers, parseQuestions } from "../src/questions.js";
import { Session } from "../src/session.js";
import { FakeAdapter } from "./fake-adapter.js";

// SDK وهمي: نلتقط canUseTool من خيارات query() ونستدعيه بأنفسنا مثل ما يسوي SDK لما يطلب النموذج الأداة
const sdk = vi.hoisted(() => ({ options: null as null | { canUseTool: CanUseTool } }));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options }: { options: { canUseTool: CanUseTool } }) => {
    sdk.options = options;
    const gen = (async function* () {
      await new Promise(() => {});
    })();
    return Object.assign(gen, { close() {}, interrupt: async () => {} });
  },
}));

const { ClaudeAdapter } = await import("../src/engines/claude.js");

/** مدخلات AskUserQuestion بنفس شكل AskUserQuestionInput في SDK */
const askInput = () => ({
  questions: [
    {
      question: "أي مكتبة نستخدم للتواريخ؟",
      header: "المكتبة",
      multiSelect: false,
      options: [
        { label: "date-fns", description: "خفيفة ودوال منفصلة" },
        { label: "dayjs", description: "واجهة شبيهة بـ moment" },
      ],
    },
    {
      question: "وش الميزات اللي نفعّلها؟",
      header: "الميزات",
      multiSelect: true,
      options: [
        { label: "ترجمة", description: "" },
        { label: "مناطق زمنية", description: "دعم tz" },
        { label: "تنسيق نسبي", description: "قبل 3 دقائق" },
      ],
    },
  ],
});

function setup(adapter: FakeAdapter | InstanceType<typeof ClaudeAdapter> = new FakeAdapter()) {
  const events: ServerEvent[] = [];
  const session = new Session(process.cwd(), (e) => events.push(e), "claude-code", adapter);
  const ofType = <T extends ServerEvent["type"]>(t: T) => events.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  return { session, ofType };
}

describe("parseQuestions وcheckAnswers", () => {
  it("يقرأ شكل SDK، ويرفض الشكل الغريب", () => {
    const qs = parseQuestions(askInput())!;
    expect(qs).toHaveLength(2);
    expect(qs[0]).toEqual({ question: "أي مكتبة نستخدم للتواريخ؟", header: "المكتبة", multiSelect: false, options: askInput().questions[0].options });
    expect(qs[1].multiSelect).toBe(true);
    expect(parseQuestions({})).toBeNull();
    expect(parseQuestions({ questions: [] })).toBeNull();
    expect(parseQuestions({ questions: [{ question: "؟", options: [{ description: "بدون label" }] }] })).toBeNull();
    // سؤالين بنفس النص: الأجوبة مربوطة بنص السؤال فما نقدر نفرّقهم
    expect(parseQuestions({ questions: [askInput().questions[0], askInput().questions[0]] })).toBeNull();
  });

  it("الجواب لازم يغطي كل سؤال، وما فيه أسئلة غريبة", () => {
    const qs = parseQuestions(askInput())!;
    expect(checkAnswers(qs, { [qs[0].question]: " dayjs ", [qs[1].question]: "ترجمة, مناطق زمنية" })).toEqual({ [qs[0].question]: "dayjs", [qs[1].question]: "ترجمة, مناطق زمنية" });
    expect(() => checkAnswers(qs, { [qs[0].question]: "dayjs" })).toThrow("جاوب على كل الأسئلة");
    expect(() => checkAnswers(qs, { [qs[0].question]: "dayjs", [qs[1].question]: "  " })).toThrow("جاوب على كل الأسئلة");
    expect(() => checkAnswers(qs, { [qs[0].question]: "a", [qs[1].question]: "b", "سؤال ثالث؟": "c" })).toThrow("ما انسأل");
    expect(() => checkAnswers(qs, "dayjs")).toThrow();
  });
});

describe("سؤال AskUserQuestion في الجلسة", () => {
  it("يظهر كبطاقة سؤال، والحالة «ينتظر إجابتك»، والجواب يرجع للمحرّك مع المدخلات", async () => {
    const adapter = new FakeAdapter();
    const { session, ofType } = setup(adapter);
    const p = adapter.host.requestApproval({ kind: "tool", tool: "AskUserQuestion", input: askInput(), callId: "toolu_q", signal: new AbortController().signal });
    await Promise.resolve();

    expect(ofType("tool-request")).toEqual([]);
    const req = ofType("question-request")[0];
    expect(req.questions.map((q) => q.header)).toEqual(["المكتبة", "الميزات"]);
    expect(session.info().status).toBe("awaiting-answer");

    // «موافقة» بدون جواب ما تحل السؤال، والجواب الناقص يُرفض والسؤال يبقى
    await session.approve(req.id);
    expect(() => session.answer(req.id, { "أي مكتبة نستخدم للتواريخ؟": "dayjs" })).toThrow();
    expect(ofType("approval-resolved")).toEqual([]);
    expect(session.info().status).toBe("awaiting-answer");

    const answers = { "أي مكتبة نستخدم للتواريخ؟": "dayjs", "وش الميزات اللي نفعّلها؟": "ترجمة, تنسيق نسبي" };
    session.answer(req.id, answers);
    expect(await p).toEqual({ approved: true, input: { ...askInput(), answers } });
    expect(ofType("approval-resolved")[0]).toEqual({ type: "approval-resolved", sessionId: session.id, id: req.id, approved: true, answers });
    expect(session.info().status).toBe("running");
  });

  it("سؤال وموافقة معلّقين: الحالة «ينتظر إجابتك» حتى ينجاوب، بعدها «ينتظر موافقتك»", async () => {
    const adapter = new FakeAdapter();
    const { session, ofType } = setup(adapter);
    void adapter.host.requestApproval({ kind: "tool", tool: "Bash", input: { command: "ls" }, signal: new AbortController().signal });
    void adapter.host.requestApproval({ kind: "tool", tool: "AskUserQuestion", input: askInput(), signal: new AbortController().signal });
    await Promise.resolve();
    expect(session.info().status).toBe("awaiting-answer");
    session.answer(ofType("question-request")[0].id, { "أي مكتبة نستخدم للتواريخ؟": "date-fns", "وش الميزات اللي نفعّلها؟": "ترجمة" });
    expect(session.info().status).toBe("awaiting-approval");
  });

  it("الإيقاف يرفض السؤال، والمدخلات الغريبة تنعرض كطلب موافقة عادي", async () => {
    const adapter = new FakeAdapter();
    const { session, ofType } = setup(adapter);
    const p = adapter.host.requestApproval({ kind: "tool", tool: "AskUserQuestion", input: askInput(), signal: new AbortController().signal });
    await Promise.resolve();
    await session.interrupt();
    expect(await p).toMatchObject({ approved: false });
    expect(ofType("approval-resolved")[0]).toMatchObject({ approved: false });
    expect(ofType("approval-resolved")[0].answers).toBeUndefined();

    void adapter.host.requestApproval({ kind: "tool", tool: "AskUserQuestion", input: { questions: "؟" }, signal: new AbortController().signal });
    await Promise.resolve();
    expect(ofType("tool-request")[0].request.tool).toBe("AskUserQuestion");
    expect(session.info().status).toBe("awaiting-approval");
  });
});

describe("ClaudeAdapter مع AskUserQuestion", () => {
  it("canUseTool يرجع للـ SDK allow مع updatedInput فيه answers (صيغة AskUserQuestionInput)", async () => {
    const { session, ofType } = setup(new ClaudeAdapter());
    await session.send("اسألني");
    expect(sdk.options).not.toBeNull();

    const result = sdk.options!.canUseTool("AskUserQuestion", askInput(), { signal: new AbortController().signal, toolUseID: "toolu_q" } as Parameters<CanUseTool>[2]);
    await vi.waitFor(() => expect(ofType("question-request")).toHaveLength(1));
    const answers = { "أي مكتبة نستخدم للتواريخ؟": "مكتبة ثانية نكتبها بنفسنا", "وش الميزات اللي نفعّلها؟": "مناطق زمنية" };
    session.answer(ofType("question-request")[0].id, answers);

    expect(await result).toEqual({ behavior: "allow", updatedInput: { ...askInput(), answers } });
    session.close();
  });
});
