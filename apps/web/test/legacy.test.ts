import { LEGACY_NAME } from "@seework/shared";
import { describe, expect, it } from "vitest";
import { moveSavedKeys } from "../src/legacy";
import { staleCaches } from "../src/sw";

function store(init: Record<string, string>) {
  const m = new Map(Object.entries(init));
  return {
    data: m,
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}

describe("المحفوظ قبل تغيير الاسم", () => {
  it("إعدادات الواجهة تنتقل، والموجود بالاسم الجديد ما ينلمس، وغيرها يبقى", () => {
    const s = store({ [`${LEGACY_NAME}.theme`]: "light", [`${LEGACY_NAME}.titles`]: '{"a":"b"}', [`${LEGACY_NAME}.lang`]: "ar", "seework.lang": "en", other: "x" });
    expect(moveSavedKeys(s)).toBe(3);
    expect(Object.fromEntries(s.data)).toEqual({ "seework.theme": "light", "seework.titles": '{"a":"b"}', "seework.lang": "en", other: "x" });
    expect(moveSavedKeys(s)).toBe(0);
  });

  it("كاش الاسم السابق ينحذف مع التحديث", () => {
    expect(staleCaches([`${LEGACY_NAME}-shell-1`, "seework-shell-1", "seework-shell-2", "data"], "2")).toEqual([`${LEGACY_NAME}-shell-1`, "seework-shell-1"]);
  });
});
