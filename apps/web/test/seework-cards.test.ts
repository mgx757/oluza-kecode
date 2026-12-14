import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FeedEntry } from "../src/Chat";
import { PlanCard } from "../src/PlanCard";
import { ArmDelay } from "../src/armDelay";
import { submitsOnEnter } from "../src/questionModel";
import { SeeworkUi } from "../src/seework/ui";
import { cards, longEn, plan, run, S } from "./cards-fixture";

/**
 * بطاقات SeeWork (S5): السؤال، والخطة، والتفويض. نفس البيانات والأوامر؛ الشكل بس يتغيّر داخل SeeWork،
 * وclassic/v2 (نفس markup: v2 يغيّر CSS بس) لازم يطلع مثل قبل حرفياً (لقطات markup أُخذت من master قبل التعديل).
 */
const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const sw = (el: ReactElement, armDelay?: number) => {
  const inner = createElement(SeeworkUi.Provider, { value: true }, el);
  return renderToStaticMarkup(armDelay === undefined ? inner : createElement(ArmDelay.Provider, { value: armDelay }, inner));
};

/** أزرار عنصر (بالترتيب) مع خصائصها */
const buttons = (html: string) => [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => ({ attrs: m[1], text: m[2].replace(/<[^>]+>/g, "") }));
/** محتوى صف القرار (data-decision-row="apart") */
const decisionRow = (html: string) => {
  const at = html.indexOf('data-decision-row="apart"');
  expect(at).toBeGreaterThan(-1);
  const tag = html.lastIndexOf("<", at);
  const name = html.slice(tag + 1).match(/^\w+/)![0];
  // يقص لين إغلاق نفس العنصر (العدّ للعناصر المتداخلة بنفس الاسم)
  let depth = 0;
  const re = new RegExp(`<(/?)${name}\\b[^>]*>`, "g");
  re.lastIndex = tag;
  for (let m; (m = re.exec(html)); ) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(tag, re.lastIndex);
  }
  throw new Error("unclosed");
};

describe("بطاقات SeeWork: كل بطاقة تنرسم بشكل التصميم", () => {
  it.each(["ar", "en"] as const)("%s: السؤال والخطة وطلب التفويض وكتلة التفويض بإطار بطاقة الموافقة، بدون أصناف الشكل القديم", (lang) => {
    stubLang(lang);
    const old = { question: "q-card", questionAnswered: "q-card", plan: "plan-card", delegationRequest: "approval-description", delegationBlock: "delegation-card" } as const;
    for (const [name, make] of Object.entries(cards) as [keyof typeof cards, () => ReactElement][]) {
      const html = sw(make());
      expect(html, name).toContain("bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-md");
      const classes = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(" "));
      expect(classes, name).not.toContain(old[name]);
      expect(classes, name).not.toContain("edit-card");
    }
  });

  it("السؤال: نص السؤال والخيارات والإنجليزي الطويل كلها موجودة، والجواب المختار يتعلّم بعد الإجابة", () => {
    stubLang("ar");
    const html = sw(cards.question());
    for (const t of ["أسئلة من الوكيل", "النطاق", longEn, "src/ فقط", "كود التطبيق بس", "symlinks", "إجابة أخرى…", "إرسال", "تقدر تختار أكثر من خيار"]) expect(html).toContain(t);
    expect(html).toContain("ينتظر إجابتك");
    expect(html).toContain('dir="auto"');
    // ما فيه إرسال عند ترك الحقل
    expect(html).not.toMatch(/onblur/i);
    const done = sw(cards.questionAnswered());
    expect(done).toContain("تمت الإجابة");
    expect(done).toMatch(/aria-pressed="true"[^>]*>(?:(?!<\/button>)[\s\S])*src\/ فقط/);
    expect(done).not.toContain("إجابة أخرى…");
  });

  it("السؤال: Enter في حقل «إجابة أخرى» فاضي ما يرسل، حتى لو الجواب كامل من الخيارات", () => {
    expect(submitsOnEnter(true, "")).toBe(false);
    expect(submitsOnEnter(true, "   ")).toBe(false);
    expect(submitsOnEnter(false, "نص")).toBe(false);
    expect(submitsOnEnter(true, "نص")).toBe(true);
  });

  it("طلب التفويض: مين يستلم المهمة ومين طلبها ونص المهمة كامل يبانون قبل أزرار القرار", () => {
    stubLang("en");
    const html = sw(cards.delegationRequest());
    const to = html.indexOf('data-delegate-to="codex"');
    const task = html.indexOf("data-delegate-task");
    const row = html.indexOf('data-decision-row="apart"');
    expect(to).toBeGreaterThan(-1);
    expect(task).toBeGreaterThan(to);
    expect(row).toBeGreaterThan(task);
    for (const t of ["Delegate a task to Codex", "Receives the task", "Requested by", "Claude", "Execute", longEn, "pnpm test"]) expect(html).toContain(t);
  });

  it("كتلة التفويض: الحالة والنوع والمدة والنتيجة", () => {
    stubLang("ar");
    const html = sw(cards.delegationBlock());
    for (const t of ["مراجعة Codex", "مراجعة · قراءة فقط", "منك", "1:01", "التغيير سليم", "ملف تغيّر", "النتيجة تنضاف لرسالتك الجاية"]) expect(html).toContain(t);
  });
});

describe("بطاقات SeeWork: حماية الموافقة على الخطة والتفويض", () => {
  it("الخطة: «إلغاء الخطة» أول صف القرار و«تنفيذ الخطة» آخره (justify-between)، والتنفيذ متعطّل أول 500ms", () => {
    stubLang("ar");
    const row = decisionRow(sw(cards.plan()));
    expect(row).toContain("justify-between");
    const list = buttons(row);
    expect(list[0].text).toBe("إلغاء الخطة");
    expect(list.at(-1)!.text).toBe("تنفيذ الخطة");
    // الإلغاء والتنفيذ مو في نفس المجموعة: الإلغاء ابن مباشر للصف، والتنفيذ داخل مجموعة الطرف الثاني
    expect(row).toMatch(/^<footer[^>]*><button[^>]*data-plan-action="cancel"/);
    const runBtn = list.at(-1)!.attrs;
    expect(runBtn).toContain('aria-disabled="true"');
    expect(runBtn).toContain("data-arming");
    // الإلغاء مو قرار موافقة: ما ينتظر
    expect(list[0].attrs).not.toContain("data-arming");
  });

  it("الخطة: بعد التسليح يختفي data-arming، ولما البطاقة معطّلة كل الأزرار disabled", () => {
    stubLang("ar");
    const armed = buttons(decisionRow(sw(cards.plan(), 0)));
    expect(armed.at(-1)!.attrs).not.toContain("data-arming");
    const off = buttons(sw(createElement(PlanCard, { plan, sessionId: S, disabled: true, send: () => {}, onSplit: () => {}, delegateEngines: ["codex"] })));
    for (const b of off) expect(b.attrs, b.text).toContain("disabled");
  });

  it("طلب التفويض: «رفض» في بداية صف و«موافقة» في نهايته، والاثنين متعطّلين أول 500ms", () => {
    stubLang("en");
    const row = decisionRow(sw(cards.delegationRequest()));
    expect(row).toContain("justify-between");
    const list = buttons(row);
    expect(list.map((b) => b.text)).toEqual(["Reject (N)", "Approve once (Y)"]);
    for (const b of list) {
      expect(b.attrs, b.text).toContain('aria-disabled="true"');
      expect(b.attrs, b.text).toContain("data-arming");
    }
    const armed = buttons(decisionRow(sw(cards.delegationRequest(), 0)));
    for (const b of armed) expect(b.attrs, b.text).not.toContain("data-arming");
  });

  it("بطاقة الموافقة العادية في SeeWork ما تغيّرت (الصف المتباعد لبطاقة التفويض بس)", () => {
    stubLang("ar");
    const state = run([{ type: "tool-request", sessionId: S, request: { id: "r1", tool: "Bash", input: { command: "pnpm test" } } }]);
    const html = sw(createElement(FeedEntry, { item: state.feeds[S]![0]!, sessionId: S, cwd: "C:\\p", send: () => true }));
    expect(html).not.toContain("data-decision-row");
    expect(html).toContain("موافقة مرة واحدة (Y)");
  });
});
