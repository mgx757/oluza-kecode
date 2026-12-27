import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { engineCaps, ENGINES, type ModelChoice, type QueuedPrompt } from "@seework/shared";
import { buildBlocks } from "../src/chatModel";
import { FeedEntry } from "../src/Chat";
import { Composer } from "../src/Composer";
import { EngineModelPicker } from "../src/EngineModelPicker";
import { QueueList } from "../src/Queue";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const MODELS: ModelChoice[] = [
  { value: "default", label: "Default" },
  { value: "opus", label: "Opus" },
];
const queue: QueuedPrompt[] = [
  { id: "1", text: "Then add tests", model: "opus", createdAt: 1 },
  { id: "2", text: "And update the README", createdAt: 2, files: [{ name: "a.png", mime: "image/png", path: "/u/a.png" }, { name: "b.txt", mime: "text/plain", path: "/u/b.txt" }] },
];
const base = { sessionId: "s", queue, models: MODELS, modelSupported: true, disabled: null, send: () => true };

const composer = (extra: Record<string, unknown>) =>
  renderToStaticMarkup(
    createElement(Composer, {
      busy: false,
      cwd: "C:\\p",
      engine: "claude-code",
      onSend: async () => {},
      onStop: () => {},
      onPickFolder: () => {},
      onPickEngine: () => {},
      loadCommands: async () => [],
      onSeeWorkCommand: () => {},
      engines: null,
      models: MODELS,
      onPickModel: () => {},
      ...extra,
    }),
  );

describe("قائمة الانتظار في الواجهة", () => {
  it("كل رسالة بنصها ونموذجها وأزرار التعديل والإزالة، و«امسح الكل»", () => {
    stubLang("en");
    const html = renderToStaticMarkup(createElement(QueueList, base));
    for (const t of ["Waiting its turn", "a.png", "Then add tests", "Opus", "And update the README", "Edit: Then add tests", "Remove: And update the README", "Clear waiting messages", "b.txt"]) expect(html).toContain(t);
    // النموذج ينكتب بس لو يختلف عن نموذج المحادثة
    expect(renderToStaticMarkup(createElement(QueueList, { ...base, model: "opus" }))).not.toContain("Opus");
    expect(html).not.toContain("Resume");
  });

  it("متوقفة: «كمّل» يظهر، وسبب الانتظار يظهر، والقائمة الفاضية ما تنعرض", () => {
    stubLang("ar");
    const paused = renderToStaticMarkup(createElement(QueueList, { ...base, paused: true }));
    expect(paused).toContain("كمّل");
    expect(paused).toContain("queue-resume");
    expect(paused).not.toContain("متوقفة");
    expect(renderToStaticMarkup(createElement(QueueList, { ...base, waitingFor: "جاري الدمج…" }))).toContain("جاري الدمج…");
    expect(renderToStaticMarkup(createElement(QueueList, { ...base, queue: [] }))).toBe("");
    const off = renderToStaticMarkup(createElement(QueueList, { ...base, paused: true, disabled: "غير متصل" }));
    expect(off.match(/disabled=""/g)!.length).toBeGreaterThanOrEqual(4);
  });

  it("مربع الكتابة والوكيل شغّال: يبقى قابل للكتابة وزر الإيقاف موجود، والنموذج قابل للاختيار", () => {
    stubLang("en");
    const busy = composer({ busy: true, queueMode: true, onQueue: () => true });
    expect(busy).toContain('aria-label="Stop"');
    expect(busy).not.toMatch(/<textarea[^>]*disabled/);
    expect(busy).toMatch(/aria-label="Model: [^"]*"[^>]*>|<button[^>]*aria-label="Model: /);
    expect(busy).not.toMatch(/<button[^>]*disabled=""[^>]*aria-label="Model:/);
    // انتظار بدون ما يكون شغّال (مثلاً بعد توقف القائمة): زر الإرسال يصير «أضف للانتظار»
    expect(composer({ queueMode: true, onQueue: () => true })).toContain('aria-label="Queue message"');
    // أثناء الدمج: المحرّك والتخطيط مقفولين، والكتابة مفتوحة
    const held = composer({ queueMode: true, held: true, onQueue: () => true, planMode: false, onTogglePlan: () => {} });
    expect(held).toMatch(/<button[^>]*aria-label="Plan mode"[^>]*disabled=""|<button[^>]*disabled=""[^>]*aria-label="Plan mode"/);
    expect(held).not.toMatch(/<textarea[^>]*disabled/);
  });

  it("محرّك اشتراكه يحتاج مفتاح: صف يفتح مكانه تحت النماذج، ويختفي بعد الحفظ", () => {
    stubLang("ar");
    const menu = (needsKey: boolean) => renderToStaticMarkup(createElement(EngineModelPicker, { engine: "opencode", engines: null, model: "default", models: MODELS, modelSupported: true, open: true, onOpenChange: () => {}, onPickEngine: () => {}, onPickModel: () => {}, needsKey }));
    expect(menu(true)).toContain("عندك اشتراك OpenCode؟");
    expect(menu(false)).not.toContain("عندك اشتراك");
  });

  it("الدور شغّال: ما فيه اختيار لوقت الإرسال في أي محرّك", () => {
    stubLang("ar");
    const steer = composer({ busy: true, queueMode: true, onQueue: () => true, onQueueFiles: async () => {}, engine: "codex" });
    const acp = composer({ busy: true, queueMode: true, onQueue: () => true, engine: "cursor" });
    for (const html of [steer, acp]) {
      expect(html).not.toContain("وجّه الحين");
      expect(html).not.toContain("بعد الدور");
      expect(html).not.toContain('role="radio"');
    }
    // القدرة نفسها: Codex وOpenCode بس (Claude ما يضمن الدمج، وACP ما فيه توجيه)
    expect(ENGINES.filter((e) => engineCaps(e.id).steer).map((e) => e.id)).toEqual(["codex", "opencode"]);
  });

  it("الرسالة الموجّهة في السجل: علامة صغيرة، وما تقسم رد الدور", () => {
    stubLang("ar");
    const html = renderToStaticMarkup(createElement(FeedEntry, { item: { kind: "user", key: "u2", text: "غيّر الاتجاه", steered: true }, sessionId: "s", send: () => true }));
    expect(html).toContain("وُجّهت أثناء الدور");
    expect(renderToStaticMarkup(createElement(FeedEntry, { item: { kind: "user", key: "u1", text: "ابدأ" }, sessionId: "s", send: () => true }))).not.toContain("وُجّهت أثناء الدور");
    const blocks = buildBlocks([
      { kind: "user", key: "u1", text: "ابدأ" },
      { kind: "assistant", key: "a1", text: "أول" },
      { kind: "user", key: "u2", text: "غيّر", steered: true },
      { kind: "assistant", key: "a2", text: "ثاني" },
      { kind: "turn", key: "t1" },
    ]);
    expect(blocks.find((b) => b.kind === "turn")).toMatchObject({ reply: ["أول", "ثاني"].join("\n\n") });
  });
});
