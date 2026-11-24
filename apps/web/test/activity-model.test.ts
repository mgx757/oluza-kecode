import { describe, expect, it } from "vitest";
import { applyLive, applyPage, applySettings, dateToMs, emptyActivity, exportFileName, groupByDay, hasFilter, msToDate, startActivity, startMore } from "../src/activityModel";
import { filterToQuery, hashFor, parseHash, queryToFilter } from "../src/nav";

const rec = (at: number, extra: Record<string, unknown> = {}) => ({ at, type: "manual-edit", root: "/r", file: "a.ts", ...extra });
const meta = { projects: {}, archives: [], keepDays: 90 };

describe("نموذج صفحة النشاط", () => {
  it("الصفحات تتراكم بدون تكرار، والرد بطلب قديم يُهمل", () => {
    let s = startActivity(emptyActivity(), "r1", null);
    s = applyPage(s, { reqId: "r1", events: [{ id: "10", rec: rec(2) }, { id: "5", rec: rec(1) }], next: "5", ...meta }, false);
    expect(s.rows.map((r) => r.id)).toEqual(["10", "5"]);
    s = startMore(s, "r2");
    s = applyPage(s, { reqId: "r2", events: [{ id: "5", rec: rec(1) }, { id: "1", rec: rec(0) }], next: null, ...meta }, true);
    expect(s.rows.map((r) => r.id)).toEqual(["10", "5", "1"]);
    expect(s.next).toBeNull();
    const stale = applyPage(startActivity(s, "r3", null), { reqId: "old", events: [{ id: "9", rec: rec(9) }], next: null, ...meta }, false);
    expect(stale.rows).toEqual([]);
    expect(stale.loading).toBe(true);
  });

  it("الحدث الحي يدخل أعلى القائمة لو طابق المرشّح وفي السجل الحالي فقط", () => {
    const s = startActivity(emptyActivity(), "r", null);
    expect(applyLive(s, rec(5), {}).rows).toHaveLength(1);
    expect(applyLive(s, rec(5), { group: "merge" }).rows).toHaveLength(0);
    expect(applyLive(startActivity(s, "r", "2026-01"), rec(5), {}).rows).toHaveLength(0);
    const two = applyLive(applyLive(s, rec(5), {}), rec(6), {});
    expect(two.rows.map((r) => r.rec.at)).toEqual([6, 5]);
    expect(new Set(two.rows.map((r) => r.id)).size).toBe(2);
  });

  it("إعدادات الاحتفاظ والأرشفة", () => {
    const s = applySettings(emptyActivity(), { keepDays: 30, archives: [{ month: "2026-01", bytes: 10 }], rotated: 4 });
    expect(s).toMatchObject({ keepDays: 30, rotated: 4 });
    expect(applySettings(s, { keepDays: 30, archives: [], error: "x" }).settingsError).toBe("x");
  });

  it("تجميع بالأيام مع «اليوم» و«أمس»", () => {
    const now = new Date(2026, 10, 19, 15).getTime();
    const g = groupByDay([{ id: "1", rec: rec(now) }, { id: "2", rec: rec(now - 3600_000) }, { id: "3", rec: rec(now - 86_400_000) }, { id: "4", rec: rec(now - 5 * 86_400_000) }], now);
    expect(g.map((x) => [x.label, x.rows.length])).toEqual([["اليوم", 2], ["أمس", 1], [expect.any(String), 1]]);
  });

  it("التواريخ: «إلى» تشمل اليوم كله، والفاسد يُتجاهل", () => {
    const from = dateToMs("2026-11-19", false)!;
    const to = dateToMs("2026-11-19", true)!;
    expect(to - from).toBe(86_400_000 - 1);
    expect(msToDate(from)).toBe("2026-11-19");
    expect(dateToMs("", false)).toBeUndefined();
    expect(dateToMs("x", true)).toBeUndefined();
    expect(msToDate(undefined)).toBe("");
    expect(hasFilter({})).toBe(false);
    expect(hasFilter({ q: "x" })).toBe(true);
    expect(exportFileName("csv", Date.parse("2026-11-19T10:00:00Z"))).toBe("seework-activity-2026-11-19.csv");
  });
});

describe("رابط النشاط", () => {
  it("المرشّحات تروح وترجع في الرابط", () => {
    const f = { project: "p/1", group: "merge" as const, from: 1000, q: "a b" };
    const h = hashFor({ page: "activity", filter: f });
    expect(h.startsWith("#/activity?")).toBe(true);
    expect(parseHash(h)).toEqual({ page: "activity", filter: f });
    expect(hashFor({ page: "activity" })).toBe("#/activity");
    expect(parseHash("#/activity")).toEqual({ page: "activity" });
  });
  it("قيم غريبة تُتجاهل (مجموعة مجهولة، رقم فاسد، مفتاح غريب)", () => {
    expect(queryToFilter("group=zzz&from=abc&evil=1&session=s1")).toEqual({ session: "s1" });
    expect(filterToQuery({})).toBe("");
  });
});
