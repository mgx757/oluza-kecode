import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_OUTPUT_STYLE_TEXT, OUTPUT_STYLES, toEnglish } from "@seework/shared";
import { outputStylePrompt } from "../src/outputStyle.js";
import { PreferencesStore } from "../src/preferences.js";

const file = () => path.join(mkdtempSync(path.join(os.tmpdir(), "seework-style-")), "p.json");

describe("أسلوب الردود", () => {
  it("العادي والمخصّص الفاضي ما يضيفون شي", () => {
    expect(outputStylePrompt({ outputStyle: "default", outputStyleText: "x" })).toBe("");
    expect(outputStylePrompt({ outputStyle: "custom", outputStyleText: "  " })).toBe("");
    expect(outputStylePrompt({ outputStyle: "custom", outputStyleText: "رد بجدول" })).toContain("رد بجدول");
    expect(outputStylePrompt({ outputStyle: "concise", outputStyleText: "رد بجدول" })).not.toContain("رد بجدول");
  });

  it("ينحفظ وينقرا، ويرفض قيمة غلط", () => {
    const f = file();
    const store = new PreferencesStore(f);
    for (const s of OUTPUT_STYLES) expect(store.set("outputStyle", s).outputStyle).toBe(s);
    store.set("outputStyleText", "قصير");
    expect(new PreferencesStore(f).get()).toMatchObject({ outputStyle: "custom", outputStyleText: "قصير" });
    expect(() => store.set("outputStyle", "loud")).toThrow();
    expect(() => store.set("outputStyleText", "x".repeat(MAX_OUTPUT_STYLE_TEXT + 1))).toThrow();
    writeFileSync(f, JSON.stringify({ outputStyle: 5 }));
    expect(new PreferencesStore(f).get().outputStyle).toBe("default");
  });

  it("سطور ضغط السياق لها ترجمة", () => {
    expect(toEnglish("انضغط سياق المحادثة: من 120k إلى 9k توكن.")).toBe("The conversation context was compacted: from 120k to 9k tokens.");
    expect(toEnglish("انضغط سياق المحادثة.")).toBe("The conversation context was compacted.");
  });
});
