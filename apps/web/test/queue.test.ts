import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelChoice, QueuedPrompt } from "@kecode/shared";
import { Composer } from "../src/Composer";
import { QueueList } from "../src/Queue";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const MODELS: ModelChoice[] = [
  { value: "default", label: "Default" },
  { value: "opus", label: "Opus" },
];
const queue: QueuedPrompt[] = [
  { id: "1", text: "Then add tests", model: "opus", createdAt: 1 },
  { id: "2", text: "And update the README", createdAt: 2 },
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
      onKecodeCommand: () => {},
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
    for (const t of ["Queued · 2", "Then add tests", "Opus", "And update the README", "Edit: Then add tests", "Remove: And update the README", "Clear queue", "Sent in order when the current turn ends."]) expect(html).toContain(t);
    // الرسالة بدون نموذج تنرسل بنموذج الجلسة
    expect(renderToStaticMarkup(createElement(QueueList, { ...base, model: "opus", queue: [queue[1]!] }))).toContain("Opus");
    expect(html).not.toContain("Resume");
  });

  it("متوقفة: «كمّل» يظهر، وسبب الانتظار يظهر، والقائمة الفاضية ما تنعرض", () => {
    stubLang("ar");
    const paused = renderToStaticMarkup(createElement(QueueList, { ...base, paused: true }));
    expect(paused).toContain("كمّل");
    expect(paused).toContain("متوقفة");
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
});
