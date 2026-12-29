import { afterEach, describe, expect, it } from "vitest";
import { acpConfirmText, ENGINES, engineCaps, isKnownEngine, setCustomEngines, type CustomAcpAgentInfo } from "@seework/shared";
import { emptyAgentForm, formFromAgent, parseArgs, prepareSave } from "../src/acpAgentForm";
import { pickerEntries } from "../src/enginePicker";
import type { EnginesInfo } from "../src/useServer";

const agent: CustomAcpAgentInfo = { id: "acp-my-agent", label: "My Agent", command: "my-agent", args: ["--acp", "a b"], envKeys: ["MY_KEY"] };

afterEach(() => setCustomEngines([]));

describe("نموذج إضافة وكيل ACP", () => {
  it("الوسائط: سطر لكل وسيط كما هو (بدون تقسيم على المسافات ولا تنصيص)، والأسطر الفاضية تنشال", () => {
    expect(parseArgs('--acp\r\n"quoted arg" & %PATH%\n\n  spaced  ')).toEqual(["--acp", '"quoted arg" & %PATH%', "  spaced  "]);
    expect(parseArgs("")).toEqual([]);
  });

  it("وكيل جديد: يحتاج تأكيد، ونص التأكيد للأمر والوسائط والمتغيرات بالضبط", () => {
    const form = { ...emptyAgentForm(), label: " X ", command: " my-agent ", args: "--acp", env: [{ name: "MY_KEY", value: "s" }] };
    const r = prepareSave(form);
    expect(r.needsConfirm).toBe(true);
    expect(r.command).toEqual({ type: "acp-agent-save", label: "X", command: "my-agent", args: ["--acp"], env: { MY_KEY: "s" } });
    expect(r.confirmText).toBe(acpConfirmText({ command: "my-agent", args: ["--acp"], envKeys: ["MY_KEY"] }));
  });

  it("تعديل: الاسم بس = بدون تأكيد والقيم المحفوظة تبقى null؛ أي تغيير في التشغيل = تأكيد", () => {
    const form = formFromAgent(agent);
    const renamed = prepareSave({ ...form, label: "Other" }, agent);
    expect(renamed.needsConfirm).toBe(false);
    expect(renamed.command).toMatchObject({ id: "acp-my-agent", env: { MY_KEY: null } });
    expect(prepareSave({ ...form, args: form.args + "\n--x" }, agent).needsConfirm).toBe(true);
    expect(prepareSave({ ...form, command: "other" }, agent).needsConfirm).toBe(true);
    expect(prepareSave({ ...form, env: [{ name: "MY_KEY", value: "new" }] }, agent).needsConfirm).toBe(true);
    expect(prepareSave({ ...form, env: [] }, agent).needsConfirm).toBe(true);
    expect(prepareSave(form, { ...agent, needsConfirm: true }).needsConfirm).toBe(true);
  });
});

describe("الوكيل المضاف في قائمة المحرّكات", () => {
  it("setCustomEngines يضيفه لـ ENGINES بقدرات ACP، والمنتقي يعرضه بحالته، والحذف يشيله", () => {
    setCustomEngines([agent]);
    expect(ENGINES.find((e) => e.id === agent.id)?.label).toBe("My Agent");
    expect(engineCaps(agent.id)).toEqual({ planMode: true, effort: "dynamic", delegateTool: true });
    const info = { statuses: [{ engine: "claude-code", state: "ready" }, { engine: agent.id, state: "ready" }], checkedAt: 0 } as unknown as EnginesInfo;
    expect(pickerEntries(info, "claude-code").find((e) => e.id === agent.id)).toMatchObject({ selectable: true });
    // تحديث ثاني يستبدل القائمة (ما يكرر) والمحرّكات المعروفة ما تتغير
    const builtins = ENGINES.filter((e) => !e.id.startsWith("acp-")).length;
    setCustomEngines([{ ...agent, label: "Renamed" }]);
    expect(ENGINES.filter((e) => e.id === agent.id)).toHaveLength(1);
    expect(ENGINES.find((e) => e.id === agent.id)?.label).toBe("Renamed");
    setCustomEngines([]);
    expect(ENGINES.some((e) => e.id === agent.id)).toBe(false);
    expect(ENGINES).toHaveLength(builtins);
    // جلسة محفوظة لوكيل محذوف تبقى معروفة
    expect(isKnownEngine(agent.id)).toBe(true);
    expect(isKnownEngine("acp-")).toBe(false);
  });
});
