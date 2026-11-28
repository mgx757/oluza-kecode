import { describe, expect, it, vi } from "vitest";
import { scope } from "../src/log.js";
import { PlanUsageCache, type Plan } from "../src/planUsage.js";

const PLAN: Plan = { subscription: "max", limits: [{ label: "كل 5 ساعات", utilization: 30, resetsAt: "2026-10-17T20:00:00Z" }] };

function cache(over: { probe?: (s: AbortSignal) => Promise<Plan | null>; apiKey?: boolean; timeoutMs?: number } = {}) {
  let t = 1_000;
  const probe = vi.fn(over.probe ?? (async () => PLAN));
  const c = new PlanUsageCache({ probe, apiKey: () => over.apiKey ?? false, log: scope("server"), now: () => t, ...(over.timeoutMs ? { timeoutMs: over.timeoutMs } : {}) });
  return { c, probe, advance: (ms: number) => (t += ms) };
}

describe("PlanUsageCache", () => {
  it("يكاش 60 ثانية، وبعدها يفحص من جديد", async () => {
    const { c, probe, advance } = cache();
    expect(await c.get()).toEqual({ plan: PLAN, at: 1_000 });
    advance(59_000);
    expect((await c.get()).plan).toEqual(PLAN);
    expect(probe).toHaveBeenCalledTimes(1);
    advance(2_000);
    await c.get();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("الطلبات المتزامنة تشارك فحصاً واحداً", async () => {
    let release!: (p: Plan) => void;
    const { c, probe } = cache({ probe: () => new Promise<Plan>((r) => (release = r)) });
    const all = Promise.all([c.get(), c.get(), c.get()]);
    release(PLAN);
    const rs = await all;
    expect(probe).toHaveBeenCalledTimes(1);
    expect(rs.every((r) => r.plan === PLAN)).toBe(true);
  });

  it("مفتاح API: plan = null بدون تشغيل أي فحص", async () => {
    const { c, probe } = cache({ apiKey: true });
    expect(await c.get()).toEqual({ plan: null, at: 1_000 });
    expect(probe).not.toHaveBeenCalled();
  });

  it("الفشل يرجع null مع الخطأ ويُكاش؛ invalidate يمسح الكاش", async () => {
    const { c, probe } = cache({ probe: async () => { throw new Error("ما فيه اتصال"); } });
    expect(await c.get()).toEqual({ plan: null, error: "ما فيه اتصال", at: 1_000 });
    await c.get();
    expect(probe).toHaveBeenCalledTimes(1);
    c.invalidate();
    await c.get();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("المهلة: يرجع خطأ ويطلق signal حتى تنقفل عملية الفحص", async () => {
    let aborted = false;
    const { c } = cache({
      timeoutMs: 20,
      probe: (signal) => {
        signal.addEventListener("abort", () => (aborted = true));
        return new Promise<Plan>(() => {});
      },
    });
    const r = await c.get();
    expect(r.plan).toBeNull();
    expect(r.error).toBeTruthy();
    expect(aborted).toBe(true);
  });
});
