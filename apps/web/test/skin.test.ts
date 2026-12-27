import { afterEach, describe, expect, it, vi } from "vitest";
import { initSkin } from "../src/skin";

function browser(saved?: string, bridge?: { setWindowStyle: (style: string) => Promise<boolean> }) {
  const values = new Map(saved ? [["seework.skin", saved]] : []);
  vi.stubGlobal("window", { location: new URL("http://localhost/?skin=v2"), ...(bridge ? { seework: bridge } : {}) });
  vi.stubGlobal("document", { documentElement: { dataset: { theme: "light" } as Record<string, string> } });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  return values;
}

afterEach(() => vi.unstubAllGlobals());

describe("SeeWork is the only skin", () => {
  it.each([undefined, "classic", "v2", "seework", "unknown"])("opens in SeeWork for the stored preference %s, even with ?skin=v2", (saved) => {
    const values = browser(saved);
    initSkin();
    expect(document.documentElement.dataset).toEqual({ theme: "light", skin: "seework" });
    // saved classic or v2 choices are migrated to seework
    expect(values.get("seework.skin")).toBe("seework");
  });

  it("asks the desktop window for the frameless SeeWork style", () => {
    const setWindowStyle = vi.fn(async () => true);
    browser("classic", { setWindowStyle });
    initSkin();
    expect(setWindowStyle).toHaveBeenCalledWith("seework");
  });

  it("still starts when browser storage is unavailable", () => {
    browser();
    vi.stubGlobal("localStorage", undefined);
    initSkin();
    expect(document.documentElement.dataset.skin).toBe("seework");
  });
});
