import { afterEach, describe, expect, it, vi } from "vitest";
import { activeSkin, glassOff, initGlass, initSkin, isModernSkin, selectSkin, setGlassOff } from "../src/skin";

function browser(search = "", saved?: string) {
  const values = new Map(saved ? [["kecode.skin", saved]] : []);
  const location = new URL(`http://localhost/${search}`);
  const history = { state: { entry: 1 }, replaceState: vi.fn() };
  vi.stubGlobal("window", { location, history });
  vi.stubGlobal("document", { documentElement: { dataset: { theme: "light" } } });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  return { values, history };
}

afterEach(() => vi.unstubAllGlobals());

describe("experimental appearance", () => {
  it.each([undefined, "classic", "unknown"])("uses classic for the stored preference %s", (saved) => {
    browser("?skin=unknown", saved);
    initSkin();
    expect(document.documentElement.dataset).toEqual({ theme: "light" });
  });

  it("restores an explicit choice independently of the color theme", () => {
    const { values } = browser();
    selectSkin("v2");
    expect(values.get("kecode.skin")).toBe("v2");
    delete document.documentElement.dataset.skin;
    initSkin();
    expect(activeSkin()).toBe("v2");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("opens the preview without changing the saved preference or URL", () => {
    const { values, history } = browser("?skin=v2", "classic");
    initSkin();
    expect(activeSkin()).toBe("v2");
    expect(values.get("kecode.skin")).toBe("classic");
    expect(history.replaceState).not.toHaveBeenCalled();
  });

  it.each(["classic", "v2", "seework"] as const)("saves %s and removes only the preview parameter", (skin) => {
    const { values, history } = browser("?skin=v2&project=demo#chat");
    initSkin();
    selectSkin(skin);
    expect(activeSkin()).toBe(skin);
    expect(values.get("kecode.skin")).toBe(skin);
    expect(history.replaceState).toHaveBeenCalledWith(history.state, "", "/?project=demo#chat");
  });

  it.each(["v2", "seework"] as const)("previews %s from the URL and restores it when saved", (skin) => {
    const { values } = browser(`?skin=${skin}`, "classic");
    initSkin();
    expect(activeSkin()).toBe(skin);
    expect(values.get("kecode.skin")).toBe("classic");
    browser("", skin);
    initSkin();
    expect(activeSkin()).toBe(skin);
    expect(document.documentElement.dataset.skin).toBe(skin);
  });

  it("treats v2 and seework as modern skins (shared rules in skin-v2.css)", () => {
    expect(isModernSkin("classic")).toBe(false);
    expect(isModernSkin("v2")).toBe(true);
    expect(isModernSkin("seework")).toBe(true);
  });

  it("keeps the switch usable when browser storage is unavailable", () => {
    browser();
    vi.stubGlobal("localStorage", undefined);
    initSkin();
    expect(activeSkin()).toBe("classic");
    selectSkin("v2");
    expect(activeSkin()).toBe("v2");
  });
});

describe("reduce transparency", () => {
  it("is off by default and leaves the root untouched", () => {
    browser();
    initGlass();
    expect(glassOff()).toBe(false);
    expect(document.documentElement.dataset.glass).toBeUndefined();
  });

  it("saves kecode.glass = off and marks the root for solid surfaces", () => {
    const { values } = browser();
    setGlassOff(true);
    expect(values.get("kecode.glass")).toBe("off");
    expect(document.documentElement.dataset.glass).toBe("off");
    setGlassOff(false);
    expect(values.get("kecode.glass")).toBe("on");
    expect(document.documentElement.dataset.glass).toBeUndefined();
  });

  it("restores a saved off choice on start", () => {
    browser("", undefined);
    localStorage.setItem("kecode.glass", "off");
    initGlass();
    expect(document.documentElement.dataset.glass).toBe("off");
  });
});
