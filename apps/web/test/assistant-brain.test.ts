import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL, ENGINES } from "@seework/shared";
import { brainModels, brainStart } from "../src/assistant/brain";
import { pickerEntries } from "../src/enginePicker";

const list = [{ value: DEFAULT_MODEL, label: "تلقائي" }, { value: "lmstudio/q", label: "LM Studio / Qwen", local: true as const }, { value: "openrouter/t", label: "OpenRouter / Tiny", light: true as const }];

describe("من يشغّل المساعد", () => {
  it("تلقائي: محرّك HUOM لو فيه نموذج بدون تكلفة، وإلا آخر وكيل", () => {
    expect(brainStart("auto", list)).toEqual({ engine: "huom", model: DEFAULT_MODEL });
    expect(brainStart("auto", list.slice(1))).toBeNull();
    expect(brainStart("agent", list)).toBeNull();
    expect(brainStart("lmstudio/gone", [])).toEqual({ engine: "huom", model: "lmstudio/gone" });
  });
  it("القائمة: البحث بالاسم، والخفيف ما ينعرض", () => {
    expect(brainModels(list, "").map((m) => m.value)).toEqual(["lmstudio/q"]);
    expect(brainModels(list, "qwen")).toHaveLength(1);
    expect(brainModels(list, "xyz")).toHaveLength(0);
  });
  it("المحرّك نفسه وكيل برمجة: يطلع في الاختيار، وما ينختار إلا وهو جاهز", () => {
    expect(ENGINES.find((e) => e.id === "huom")?.builtIn).toBe(true);
    expect(pickerEntries(null, "codex").find((e) => e.id === "huom")?.selectable).toBe(false);
  });
});
