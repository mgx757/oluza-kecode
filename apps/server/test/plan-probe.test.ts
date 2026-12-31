import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { toEnglish } from "@seework/shared";
import type { EngineAdapter, EngineStartOptions } from "../src/engines/types.js";
import { parseAgyUsage, probePlan } from "../src/planProbe.js";
import { FakeAdapter } from "./fake-adapter.js";

const usage = (buckets: unknown[]) => JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets }] } } });
const never = () => {
  throw new Error("ما المفروض يشتغل محرّك");
};

describe("حدود الخطة بدون جلسة", () => {
  it("Antigravity: الباقي ينقلب مستخدم، ووقت الرجوع ينحفظ", async () => {
    const out = usage([{ name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.75, reset_time: "2027-01-02T12:00:00Z" }, { name: "Daily", remaining_fraction: 0 }, { name: "bad" }]);
    const calls: string[][] = [];
    const r = await probePlan("antigravity", { createAdapter: never, run: async (c, a) => (calls.push([c, ...a]), { kind: "done", code: 0, stdout: out, stderr: "" }) });
    expect(calls).toEqual([["agy", "usage", "--json"]]);
    expect(r).toEqual({ subscription: null, limits: [
      { label: "Gemini Models (كل 7 أيام)", utilization: 25, resetsAt: "2027-01-02T12:00:00Z", windowMins: 10080 },
      { label: "Gemini Models (Daily)", utilization: 100, resetsAt: null },
    ] });
  });

  it("ناتج غير مفهوم أو أمر فاشل: ما فيه حدود، والمهلة خطأ واضح", async () => {
    for (const bad of ["", "not json", "{}", usage([])]) expect(parseAgyUsage(bad)).toBeNull();
    expect(await probePlan("antigravity", { createAdapter: never, run: async () => ({ kind: "done", code: 1, stdout: "", stderr: "signed out" }) })).toBeNull();
    await expect(probePlan("antigravity", { createAdapter: never, run: async () => ({ kind: "timeout" }) })).rejects.toThrow("لم يردّ");
  });

  it("محرّك يعطي حدوده: نشغّله في مجلد مؤقت بدون رسالة، ونقفله ونمسح المجلد", async () => {
    let cwd = "";
    let closed = 0;
    let sent = 0;
    const adapter = new FakeAdapter() as unknown as EngineAdapter;
    adapter.start = (o: EngineStartOptions) => void (cwd = o.cwd);
    adapter.send = () => void sent++;
    adapter.close = () => void closed++;
    adapter.planUsage = async () => ({ subscription: "plus", limits: [] });
    expect(await probePlan("codex", { createAdapter: () => adapter })).toEqual({ subscription: "plus", limits: [] });
    expect([sent, closed]).toEqual([0, 1]);
    expect(cwd).not.toBe("");
    expect(existsSync(cwd)).toBe(false);
    // معلّق: نوقف الانتظار ونقفله
    adapter.planUsage = () => new Promise(() => {});
    await expect(probePlan("codex", { createAdapter: () => adapter, ms: 30 })).rejects.toThrow("لم يردّ");
    expect(closed).toBe(2);
    Object.defineProperty(adapter, "planUsage", { value: undefined });
    expect(await probePlan("cursor", { createAdapter: () => adapter })).toBe("unsupported");
  });

  it("الرسائل لها ترجمة", () => {
    for (const m of ["Codex غير جاهز. جهّزه من إعدادات المحرّكات لكي تظهر حدوده.", "Cursor لا يعطي SeeWork حدود خطته.", "Codex غير جاهز الآن؛ هذه آخر قيم معروفة."])
      expect(toEnglish(m)).not.toMatch(/[\u0600-\u06ff]/);
  });
});
