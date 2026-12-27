import { beforeEach, describe, expect, it, vi } from "vitest";

const saved = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) });

import { cardShortcut } from "../src/risk";
import { captureShortcuts, comboLabel, comboOf, DEFAULT_SHORTCUTS, isSearchKey, isShortcut, resetShortcuts, saveShortcut, SHORTCUT_IDS, shortcutLabel, shortcutProblem, shortcuts } from "../src/shortcuts";

beforeEach(() => saved.clear());

describe("اختصارات يعدّلها المستخدم", () => {
  it("الأصلية كلها صالحة وبدون تكرار", () => {
    for (const id of SHORTCUT_IDS) expect(shortcutProblem(id, DEFAULT_SHORTCUTS[id]), id).toBeNull();
  });

  it("الضغطة بمكان المفتاح، وأزرار التحكم لحالها ما تنحسب", () => {
    expect(comboOf({ code: "KeyK", ctrlKey: true })).toBe("Ctrl+KeyK");
    expect(comboOf({ code: "NumpadEnter" })).toBe("Enter");
    expect(comboOf({ code: "ControlLeft", ctrlKey: true })).toBeNull();
    expect(comboLabel("Ctrl+Shift+Digit2")).toBe("Ctrl+Shift+2");
    expect(comboLabel("Ctrl+Backquote")).toBe("Ctrl+`");
  });

  it("الجديد يشتغل والقديم يوقف، والرجوع للأصلي", () => {
    saveShortcut("search", "Ctrl+KeyJ");
    expect([isSearchKey({ code: "KeyJ", ctrlKey: true }), isSearchKey({ code: "KeyJ", metaKey: true }), isSearchKey({ code: "KeyK", ctrlKey: true })]).toEqual([true, true, false]);
    expect(shortcutLabel("search")).toBe("Ctrl+J");
    resetShortcuts();
    expect(shortcuts()).toEqual(DEFAULT_SHORTCUTS);
  });

  it("الموافقة بالحرف الجديد؛ وبطاقة الخطر وحقل الكتابة ما توافق أبداً", () => {
    saveShortcut("approve", "KeyA");
    const press = (code: string, extra = {}) => cardShortcut({ code, ctrlKey: false, altKey: false, metaKey: false, editable: false, ...extra });
    expect([press("KeyA"), press("KeyY"), press("KeyN")]).toEqual(["approve", null, "reject"]);
    expect([press("KeyA", { danger: true }), press("KeyA", { editable: true }), press("KeyA", { terminal: true })]).toEqual([null, null, null]);
  });

  it.each([
    ["search", "Ctrl+KeyC"],
    ["search", "KeyF"],
    ["search", "Ctrl+Backquote"],
    ["terminal", "Ctrl+Alt+KeyQ"],
    ["approve", "Enter"],
    ["approve", "Space"],
    ["approve", "KeyN"],
    ["send", "KeyS"],
    ["send", "Shift+Enter"],
    ["reject", "Escape"],
  ] as const)("%s ما يقبل %s", (id, combo) => expect(shortcutProblem(id, combo)).toBeTruthy());

  it("الإرسال بـ Ctrl+Enter يقبل، ومحفوظ خربان يرجع للأصلي", () => {
    expect(shortcutProblem("send", "Ctrl+Enter")).toBeNull();
    for (const raw of ["{", '{"approve":"Enter"}', '{"approve":"KeyN"}', "[]"]) {
      saved.set("seework.shortcuts", raw);
      expect(shortcuts()).toEqual(DEFAULT_SHORTCUTS);
    }
  });

  it("وقت اختيار اختصار جديد ما يشتغل شي", () => {
    captureShortcuts(true);
    expect(isShortcut({ code: "Enter" }, "send")).toBe(false);
    captureShortcuts(false);
    expect(isShortcut({ code: "Enter" }, "send")).toBe(true);
  });
});
