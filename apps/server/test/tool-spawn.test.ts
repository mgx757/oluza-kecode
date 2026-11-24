import { EventEmitter } from "node:events";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/** نلتقط كل spawn/execFile: ولا واحد منها يمر عبر shell، وgh يشتغل بمساره المطلق المحلول */
const calls = vi.hoisted(() => ({ spawn: [] as { file: string; args: string[]; opts: Record<string, unknown> }[], execFile: [] as { file: string; args: string[]; opts: Record<string, unknown> }[] }));

vi.mock("node:child_process", async (importOriginal) => {
  const orig = await importOriginal<typeof import("node:child_process")>();
  const fakeChild = (code: number, stdout = "") => {
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter & { setEncoding(): void }; stderr: EventEmitter & { setEncoding(): void }; pid: number };
    const stream = () => Object.assign(new EventEmitter(), { setEncoding() {} });
    child.stdout = stream();
    child.stderr = stream();
    child.pid = 4242;
    setTimeout(() => {
      if (stdout) child.stdout.emit("data", stdout);
      child.emit("close", code);
    }, 1);
    return child;
  };
  return {
    ...orig,
    spawn: (file: string, args: string[], opts: Record<string, unknown>) => {
      calls.spawn.push({ file, args, opts });
      // --version ينجح، وauth status: ما سجّل دخول
      return fakeChild(args[0] === "--version" ? 0 : 1, args[0] === "--version" ? "gh version 2.60.0" : "");
    },
    execFile: (file: string, args: string[], opts: Record<string, unknown>, cb: (err: Error | null, out: string) => void) => {
      calls.execFile.push({ file, args, opts });
      cb(null, "\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    C:\\fresh\r\n");
    },
  };
});

const { ghStatus } = await import("../src/github.js");
const { realPathDeps, REG_USER_ENV, setPathDepsForTests } = await import("../src/toolPath.js");

afterEach(() => {
  setPathDepsForTests();
  calls.spawn.length = 0;
  calls.execFile.length = 0;
});

describe("تشغيل الأدوات بدون shell", () => {
  it("gh انثبّت وSeeWork شغّال: الفحص يلقاه ويشغّله بمساره المطلق، وسائط مصفوفة وshell: false", async () => {
    const gh = "C:\\Program Files\\GitHub CLI\\gh.exe";
    setPathDepsForTests({
      platform: "win32",
      env: { Path: "C:\\stale", ProgramFiles: "C:\\Program Files" },
      exists: (p) => p.toLowerCase() === gh.toLowerCase(),
      readRegistryPath: async () => null,
      npmPrefix: async () => null,
    });
    const st = await ghStatus();
    expect(st).toMatchObject({ state: "logged-out", path: gh });
    expect(calls.spawn.length).toBeGreaterThan(0);
    for (const c of calls.spawn) {
      expect(c.file).toBe(gh);
      expect(Array.isArray(c.args)).toBe(true);
      expect(c.opts.shell).toBe(false);
    }
  });

  it("قراءة Path من السجل: reg.exe بمسار مطلق ووسائط مصفوفة، بدون shell", async () => {
    expect(await realPathDeps.readRegistryPath(REG_USER_ENV)).toBe("C:\\fresh");
    expect(calls.execFile).toHaveLength(1);
    const c = calls.execFile[0]!;
    expect(path.isAbsolute(c.file) && /reg\.exe$/i.test(c.file)).toBe(true);
    expect(c.args).toEqual(["query", REG_USER_ENV, "/v", "Path"]);
    expect(c.opts.shell).toBe(false);
  });
});
