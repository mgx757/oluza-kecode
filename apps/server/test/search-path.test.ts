import { describe, expect, it } from "vitest";
import { missingDirs } from "../src/searchPath.js";

describe("تحديث PATH والتطبيق مفتوح", () => {
  const env = { LOCALAPPDATA: "C:\\L", USERPROFILE: "C:\\U" };
  const all = () => true;

  it("يضيف الجديد بس، ويفك المتغيرات، وما يكرر", () => {
    expect(missingDirs("C:\\A;C:\\B\\", ["c:\\b;%USERPROFILE%\\bin;C:\\U\\bin;;relative", '"C:\\New"'], env, all)).toEqual(["C:\\U\\bin", "C:\\New", "C:\\L\\agy\\bin"]);
  });

  it("مجلد Antigravity ينضاف حتى لو مثبّته ما أضافه، والمجلد غير الموجود يُتجاهل", () => {
    expect(missingDirs("", ["C:\\Gone"], env, (p) => p.includes("agy"))).toEqual(["C:\\L\\agy\\bin"]);
    expect(missingDirs("C:\\L\\agy\\bin", [], env, all)).toEqual([]);
  });
});
