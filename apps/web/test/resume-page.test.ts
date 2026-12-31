import { afterEach, expect, it, vi } from "vitest";
import { dropKeptPage, keepPage, keptPage, trackPage } from "../src/resumePage";

afterEach(() => vi.unstubAllGlobals());

it("تبديل اللغة يرجّع نفس الصفحة مرة وحدة، والتالف يفتح المحادثة", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  expect(keptPage()).toBeNull();
  trackPage({ page: "project", dir: "D:/shop" });
  keepPage();
  expect(keptPage()).toEqual({ page: "project", dir: "D:/shop" });
  dropKeptPage();
  expect(keptPage()).toBeNull();
  for (const bad of ["{", "5", '{"page":1,"dir":""}', '{"page":"project","dir":""}']) {
    store.set("seework.resume", bad);
    expect(keptPage(), bad).toBeNull();
  }
});
