import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyUsage, type AskQuestion, type ServerEvent, type SessionInfo } from "@seework/shared";
import { FeedEntry } from "../src/Chat";
import { answerText, buildAnswers, emptyDraft, parseAnswer, setOther, toggleOption } from "../src/questionModel";
import { sessionStatus } from "../src/sessionUi";
import { emptyState, reducer, type FeedItem, type State } from "../src/useServer";

const single: AskQuestion = {
  question: "أي مكتبة؟",
  header: "المكتبة",
  multiSelect: false,
  options: [
    { label: "date-fns", description: "دوال منفصلة" },
    { label: "dayjs", description: "شبيهة بـ moment" },
  ],
};
const multi: AskQuestion = {
  question: "وش الميزات؟",
  header: "الميزات",
  multiSelect: true,
  options: [
    { label: "ترجمة", description: "" },
    { label: "مناطق زمنية", description: "دعم tz" },
    { label: "تنسيق نسبي", description: "" },
  ],
};

const session = (id: string, status: SessionInfo["status"] = "idle"): SessionInfo => ({ id, cwd: "C:\\tmp\\p", workspace: { mode: "direct", originalDir: "C:\\tmp\\p", git: true }, engine: "claude-code", status, usage: emptyUsage(), createdAt: 1, lastActivity: 2 });
const ev = (event: ServerEvent) => ({ type: "event" as const, event });
const render = (item: FeedItem) => renderToStaticMarkup(createElement(FeedEntry, { item, sessionId: "a", send: () => {} }));

describe("جواب السؤال (questionModel)", () => {
  it("اختيار واحد: الخيار يستبدل، والإجابة الأخرى تلغي الخيار", () => {
    let d = toggleOption(single, emptyDraft(), "date-fns");
    d = toggleOption(single, d, "dayjs");
    expect(answerText(single, d)).toBe("dayjs");
    d = setOther(single, d, "luxon");
    expect(d.chosen).toEqual([]);
    expect(answerText(single, d)).toBe("luxon");
  });

  it("متعدد: labels بترتيب الخيارات مفصولة بفواصل، والإجابة الأخرى آخرها", () => {
    let d = toggleOption(multi, emptyDraft(), "تنسيق نسبي");
    d = toggleOption(multi, d, "ترجمة");
    d = toggleOption(multi, d, "مناطق زمنية");
    d = toggleOption(multi, d, "مناطق زمنية");
    expect(answerText(multi, d)).toBe("ترجمة, تنسيق نسبي");
    expect(answerText(multi, setOther(multi, d, " تقويم هجري "))).toBe("ترجمة, تنسيق نسبي, تقويم هجري");
  });

  it("buildAnswers: null لين يتجاوب كل سؤال، والمفتاح نص السؤال", () => {
    expect(buildAnswers([single, multi], [toggleOption(single, emptyDraft(), "dayjs"), emptyDraft()])).toBeNull();
    expect(buildAnswers([single, multi], [toggleOption(single, emptyDraft(), "dayjs"), toggleOption(multi, emptyDraft(), "ترجمة")])).toEqual({ "أي مكتبة؟": "dayjs", "وش الميزات؟": "ترجمة" });
  });

  it("parseAnswer يرجّع المختار من جواب محفوظ", () => {
    expect(parseAnswer(single, "dayjs")).toEqual({ chosen: ["dayjs"], other: "" });
    expect(parseAnswer(single, "luxon")).toEqual({ chosen: [], other: "luxon" });
    expect(parseAnswer(multi, "ترجمة, تنسيق نسبي, تقويم هجري")).toEqual({ chosen: ["ترجمة", "تنسيق نسبي"], other: "تقويم هجري" });
    expect(parseAnswer(multi, undefined)).toEqual(emptyDraft());
  });
});

describe("بطاقة السؤال في المحادثة", () => {
  it("question-request يصير بطاقة، والجواب يقفلها، وأداة AskUserQuestion ما تتكرر كخطوة", () => {
    let s: State = reducer(emptyState(), ev({ type: "session", session: session("a") }));
    s = reducer(s, ev({ type: "tool-use", sessionId: "a", tool: "AskUserQuestion", summary: "" }));
    s = reducer(s, ev({ type: "question-request", sessionId: "a", id: "q1", questions: [single, multi] }));
    expect(s.feeds.a).toMatchObject([{ kind: "question", key: "q1", questions: [single, multi], state: "pending" }]);
    const answers = { "أي مكتبة؟": "dayjs", "وش الميزات؟": "ترجمة, تقويم هجري" };
    s = reducer(s, ev({ type: "approval-resolved", sessionId: "a", id: "q1", approved: true, answers }));
    expect(s.feeds.a[0]).toMatchObject({ state: "approved", answers });
  });

  it("من السجل بعد إعادة التشغيل: المجاوب يرجع بجوابه، والمعلّق «أُلغي بسبب إعادة التشغيل»", () => {
    let s: State = reducer(emptyState(), ev({ type: "session", session: session("a") }));
    s = reducer(
      s,
      ev({
        type: "history",
        sessionId: "a",
        events: [
          { type: "question-request", sessionId: "a", id: "q1", questions: [single] },
          { type: "approval-resolved", sessionId: "a", id: "q1", approved: true, answers: { "أي مكتبة؟": "date-fns" } },
          { type: "question-request", sessionId: "a", id: "q2", questions: [multi] },
          { type: "approval-resolved", sessionId: "a", id: "q2", approved: false, cancelled: true, restart: true },
        ],
      }),
    );
    expect(s.feeds.a.map((i) => i.kind === "question" && [i.state, i.answers])).toEqual([
      ["approved", { "أي مكتبة؟": "date-fns" }],
      ["restart", undefined],
    ]);
  });

  it("الجلسة المنقطعة تقفل السؤال المعلّق", () => {
    let s: State = reducer(emptyState(), ev({ type: "session", session: session("a", "awaiting-answer") }));
    s = reducer(s, ev({ type: "question-request", sessionId: "a", id: "q1", questions: [single] }));
    s = reducer(s, ev({ type: "sync", sessionIds: [] }));
    expect(s.feeds.a[0]).toMatchObject({ kind: "question", state: "cancelled" });
  });

  it("المعلّقة: شارة، وزر لكل خيار مع وصفه، ومربعات للمتعدد، و«إجابة أخرى…» وزر «إرسال»", () => {
    const html = render({ kind: "question", key: "q1", questions: [single, multi], state: "pending" });
    expect(html).toContain("2 أسئلة من الوكيل");
    expect(html).toContain("ينتظر إجابتك");
    expect(html).toContain('class="q-chip" dir="auto">المكتبة<');
    expect(html.match(/<button type="button" class="q-option ?"/g)).toHaveLength(2);
    expect(html).toContain("شبيهة بـ moment");
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html.match(/placeholder="إجابة أخرى…"/g)).toHaveLength(2);
    expect(html).toContain(">إرسال<");
    expect(html).not.toContain("disabled=\"\" class=\"q-block\"");
  });

  it("سؤال واحد باختيار واحد: الضغط على الخيار يرسل، فما فيه زر «إرسال»", () => {
    const html = render({ kind: "question", key: "q1", questions: [single], state: "pending" });
    expect(html).toContain("سؤال من الوكيل");
    expect(html).not.toContain(">إرسال<");
  });

  it("بعد الإجابة: البطاقة مقفلة وتعلّم المختار والإجابة الأخرى", () => {
    const html = render({ kind: "question", key: "q1", questions: [single, multi], state: "approved", answers: { "أي مكتبة؟": "dayjs", "وش الميزات؟": "ترجمة, تقويم هجري" } });
    expect(html).toContain("تمت الإجابة");
    expect(html.match(/<fieldset[^>]*disabled=""/g)).toHaveLength(2);
    expect(html).toMatch(/class="q-option on" aria-pressed="true">.*?dayjs/);
    expect(html).toMatch(/aria-pressed="false">.*?date-fns/);
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).toContain("تقويم هجري");
    expect(html).not.toContain("إجابة أخرى…");
    expect(html).not.toContain(">إرسال<");
  });
});

describe("حالة الجلسة في القائمة الجانبية", () => {
  it("awaiting-answer: «ينتظر إجابتك»", () => {
    expect(sessionStatus(session("a", "awaiting-answer"), false)).toEqual({ label: "ينتظر إجابتك", kind: "wait" });
    expect(sessionStatus(session("a", "awaiting-approval"), false).label).toBe("ينتظر موافقتك");
  });
});
