import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Composer } from "../src/Composer";

// نتيجة الفحص نفسها في voice-draft.test.ts؛ هنا: المربع يرسم الزر حسبها
const voice = vi.hoisted(() => ({ available: false }));
vi.mock("../src/useVoiceDraft", () => ({ useVoiceDraft: () => ({ available: voice.available, active: false, toggle: async () => {} }) }));

const html = () => renderToStaticMarkup(createElement(Composer, {
  busy: false, cwd: "C:/p", engine: "claude-code", onSend: async () => {}, onStop: () => {}, onPickFolder: () => {}, onPickEngine: () => {}, engines: null, models: [], onPickModel: () => {},
} as never));

describe("زر الإملاء في مربع الكتابة", () => {
  it("متاح: يبان", () => {
    voice.available = true;
    expect(html()).toContain('aria-label="الإملاء الصوتي"');
  });

  it("غير متاح: ما يبان، وباقي الأزرار مكانها", () => {
    voice.available = false;
    const out = html();
    expect(out).not.toContain('aria-label="الإملاء الصوتي"');
    expect(out).toContain('aria-label="إرسال"');
  });
});
