import { describe, expect, it } from "vitest";
import { engineAction, modelAction, pickerEngines, stepIndex } from "../src/enginePicker";
import type { EnginesInfo } from "../src/useServer";

const info = (...states: [string, string][]): EnginesInfo => ({ statuses: states.map(([engine, state]) => ({ engine, state })) as unknown as EnginesInfo["statuses"], checkedAt: 0, git: undefined as never });

describe("منتقي المحرّك والنموذج", () => {
  it("يظهر الجاهز فقط ويُخفى غيره، بترتيب المحرّكات", () => {
    const e = info(["claude-code", "ready"], ["codex", "not-installed"], ["cursor", "ready"], ["gemini", "not-installed"]);
    // وكلاء ACP (cursor وgemini) متاحين ويظهرون لما يكونون جاهزين، وغير الجاهز ينخفي
    expect(pickerEngines(e, "claude-code")).toEqual(["claude-code", "cursor"]);
    expect(pickerEngines(info(["claude-code", "ready"], ["codex", "ready"]), "claude-code")).toEqual(["claude-code", "codex"]);
  });

  it("جاهز واحد: أيقونته تظهر (نفس التخطيط)", () => {
    expect(pickerEngines(info(["claude-code", "needs-login"], ["codex", "ready"]), "codex")).toEqual(["codex"]);
  });

  it("المحرّك الحالي يبقى حتى لو الفحص ما جاء أو تعطّل", () => {
    expect(pickerEngines(null, "claude-code")).toEqual(["claude-code"]);
    expect(pickerEngines(info(["claude-code", "needs-api-key"], ["codex", "ready"]), "claude-code")).toEqual(["claude-code", "codex"]);
  });

  it("اختيار محرّك مختلف = تبديل محرّك (جلسة جديدة)، ونفس الحالي = لا شي", () => {
    expect(engineAction("claude-code", "codex")).toEqual({ kind: "engine", engine: "codex" });
    expect(engineAction("codex", "codex")).toBeNull();
  });

  it("اختيار نموذج: نفس الحالي = لا شي، غيره = تطبيقه", () => {
    expect(modelAction("opus", "opus")).toBeNull();
    expect(modelAction("opus", "haiku")).toEqual({ kind: "model", model: "haiku" });
  });

  it("الأسهم داخل العمود لا تلفّ ولا تخرج عن الحدود", () => {
    expect(stepIndex(0, 3, -1)).toBe(0);
    expect(stepIndex(0, 3, 1)).toBe(1);
    expect(stepIndex(2, 3, 1)).toBe(2);
    expect(stepIndex(0, 0, 1)).toBe(0);
  });
});
