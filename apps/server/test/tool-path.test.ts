import { afterEach, describe, expect, it } from "vitest";
import { REG_MACHINE_ENV, REG_USER_ENV, expandWinVars, freshPathValue, parseRegQuery, refreshToolPaths, setPathDepsForTests, toolPath, type PathDeps } from "../src/toolPath.js";

afterEach(() => setPathDepsForTests());

/** بيئة ويندوز وهمية: PATH العملية قديم (وقت التشغيل)، والسجل فيه الجديد */
function winDeps(files: string[], reg: Record<string, string | null>, extra: Partial<PathDeps> = {}): Partial<PathDeps> {
  return {
    platform: "win32",
    env: { Path: "C:\\Windows\\system32", PATHEXT: ".COM;.EXE;.BAT;.CMD", ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", APPDATA: "C:\\Users\\me\\AppData\\Roaming", USERPROFILE: "C:\\Users\\me" },
    exists: (p) => files.some((f) => f.toLowerCase() === p.toLowerCase()),
    readRegistryPath: async (key) => reg[key] ?? null,
    loginShellPath: async () => {
      throw new Error("ما تنشغّل صدفة في ويندوز");
    },
    npmPrefix: async () => null,
    now: () => 0,
    ...extra,
  };
}

describe("مسارات الأدوات بـ PATH حديث", () => {
  it("PATH العملية قديم والسجل فيه gh (بعد توسيع %VARS%) → ينكشف بمساره المطلق", async () => {
    const gh = "C:\\Tools\\GitHub CLI\\gh.exe";
    setPathDepsForTests(winDeps([gh], { [REG_MACHINE_ENV]: "%SystemRoot%\\system32;C:\\Tools\\GitHub CLI", [REG_USER_ENV]: null }));
    expect(toolPath("gh")).toBeNull();
    expect(await refreshToolPaths(["gh"])).toEqual({ gh });
    expect(toolPath("gh")).toBe(gh);
    expect(freshPathValue()).toContain("C:\\Tools\\GitHub CLI");
  });

  it("Path المستخدم من HKCU كمان، وcodex.cmd يُلقى بـ PATHEXT", async () => {
    const codex = "C:\\Users\\me\\bin\\codex.cmd";
    setPathDepsForTests(winDeps([codex], { [REG_MACHINE_ENV]: null, [REG_USER_ENV]: "%USERPROFILE%\\bin" }));
    expect(await refreshToolPaths(["codex"])).toEqual({ codex });
  });

  it("المواقع المعروفة: gh في Program Files بدون أي PATH", async () => {
    const gh = "C:\\Program Files\\GitHub CLI\\gh.exe";
    setPathDepsForTests(winDeps([gh], {}));
    expect(toolPath("gh")).toBeNull();
    await refreshToolPaths(["gh"]);
    expect(toolPath("gh")).toBe(gh);
  });

  it("المواقع المعروفة: claude/codex من بادئة npm العامة", async () => {
    const claude = "D:\\node\\global\\claude.cmd";
    setPathDepsForTests(winDeps([claude], {}, { npmPrefix: async () => "D:\\node\\global" }));
    expect(await refreshToolPaths(["claude", "codex"])).toEqual({ claude });
  });

  it("macOS: PATH صدفة الدخول مرة ومخزّن 60 ثانية، وhomebrew معروف", async () => {
    let calls = 0;
    let t = 0;
    setPathDepsForTests({
      platform: "darwin",
      env: { PATH: "/usr/bin:/bin" },
      exists: (p) => p === "/Users/me/.npm/bin/codex" || p === "/opt/homebrew/bin/gh",
      readRegistryPath: async () => {
        throw new Error("ما فيه سجل خارج ويندوز");
      },
      loginShellPath: async () => (calls++, "/usr/bin:/Users/me/.npm/bin"),
      npmPrefix: async () => null,
      now: () => t,
    });
    expect(await refreshToolPaths(["codex", "gh"])).toEqual({ codex: "/Users/me/.npm/bin/codex", gh: "/opt/homebrew/bin/gh" });
    await refreshToolPaths(["codex"]);
    expect(calls).toBe(1);
    t = 61_000;
    await refreshToolPaths(["codex"]);
    expect(calls).toBe(2);
  });

  it("الأداة اللي انحذفت تنشال من الذاكرة", async () => {
    const files = ["C:\\Program Files\\GitHub CLI\\gh.exe"];
    setPathDepsForTests(winDeps(files, {}));
    await refreshToolPaths(["gh"]);
    files.length = 0;
    await refreshToolPaths(["gh"]);
    expect(toolPath("gh")).toBeNull();
  });

  it("تحليل reg query وتوسيع المتغيرات", () => {
    const out = "\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\bin;C:\\x\r\n\r\n";
    expect(parseRegQuery(out)).toBe("%USERPROFILE%\\bin;C:\\x");
    expect(expandWinVars("%userprofile%\\bin;%NOPE%", { USERPROFILE: "C:\\Users\\me" })).toBe("C:\\Users\\me\\bin;%NOPE%");
  });
});
