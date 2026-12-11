import { describe, expect, it } from "vitest";
import { engineAction, modelAction, pickerEngines, pickerEntries, stepIndex } from "../src/enginePicker";
import type { EnginesInfo } from "../src/useServer";

const info = (...states: [string, string][]): EnginesInfo => ({ statuses: states.map(([engine, state]) => ({ engine, state })) as unknown as EnginesInfo["statuses"], checkedAt: 0, git: undefined as never });

describe("منتقي المحرّك والنموذج", () => {
  it("يظهر الجاهز فقط ويُخفى غيره، بترتيب المحرّكات", () => {
    const e = info(["claude-code", "ready"], ["codex", "not-installed"], ["cursor", "ready"], ["gemini", "not-installed"], ["grok", "ready"]);
    // وكلاء ACP (cursor وgemini وgrok) متاحين ويظهرون لما يكونون جاهزين، وغير الجاهز ينخفي
    expect(pickerEngines(e, "claude-code")).toEqual(["claude-code", "cursor", "grok"]);
    expect(pickerEngines(info(["claude-code", "ready"], ["codex", "ready"]), "claude-code")).toEqual(["claude-code", "codex"]);
  });

  it("كل المحرّكات تظهر بحالتها: الشغّال أولاً وينختار، والطافي معطّل بسببه (ما يختفي)", () => {
    const e = info(["claude-code", "needs-login"], ["codex", "ready"], ["grok", "ready"], ["gemini", "not-installed"]);
    const entries = pickerEntries(e, "codex");
    expect(entries.slice(0, 2).map((x) => [x.id, x.selectable])).toEqual([["codex", true], ["grok", true]]);
    const claude = entries.find((x) => x.id === "claude-code")!;
    expect(claude).toMatchObject({ ready: false, selectable: false, status: { state: "needs-login" } });
    expect(entries.map((x) => x.id)).toEqual(expect.arrayContaining(["claude-code", "codex", "opencode", "cursor", "gemini", "grok", "antigravity"]));
    // قبل ما يرجع الفحص: الكل يظهر بدون حالة، والحالي بس ينختار
    expect(pickerEntries(null, "claude-code").filter((x) => x.selectable).map((x) => x.id)).toEqual(["claude-code"]);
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
