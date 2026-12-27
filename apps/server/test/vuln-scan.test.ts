import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_MERGE_GUARD } from "@seework/shared";
import { evaluate } from "../src/mergeGuard.js";
import { setAdvisoryFetch, type AdvisoryFetch } from "../src/npmAdvisories.js";
import { privateScopes, readLock, scanPackages } from "../src/vulnScan.js";

let repo: string;
let base: string;
let asked: Record<string, string[]>[];
const sh = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true }).trim();
const put = (name: string, body: string) => writeFileSync(path.join(repo, name), body);
const npmLock = (pkgs: Record<string, [version: string, host?: string]>) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: Object.fromEntries([["", { name: "app", version: "1.0.0" }], ...Object.entries(pkgs).map(([n, [version, host = "registry.npmjs.org"]]) => [`node_modules/${n}`, { version, resolved: `https://${host}/${n}/-/x-${version}.tgz` }])]),
  });
const HIGH = { title: "Bad thing", severity: "high", url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc" };

beforeEach(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), "seework-vuln-"));
  sh("init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "SeeWork Test"], ["user.email", "test@seework.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh("config", k!, v!);
  put("package-lock.json", npmLock({ old: ["1.0.0"] }));
  sh("add", "-A");
  sh("commit", "-q", "-m", "init");
  base = sh("rev-parse", "HEAD");
  asked = [];
  setAdvisoryFetch(async (body) => {
    asked.push(body);
    const found: Awaited<ReturnType<AdvisoryFetch>> = body.bad ? { bad: [{ title: "Minor", severity: "moderate" }, HIGH, { title: "Worst", severity: "critical", url: "https://evil.example/x" }] } : {};
    return found;
  });
});
afterEach(() => {
  setAdvisoryFetch(async () => ({}));
  rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("قراءة ملفات القفل", () => {
  it("npm القديم والجديد، والأسماء البديلة والمتداخلة", () => {
    const v3 = { lockfileVersion: 3, packages: { "": {}, "packages/a": { version: "1.0.0" }, "node_modules/a": { link: true }, "node_modules/x/node_modules/@s/y": { version: "2.0.0" }, "node_modules/alias": { name: "real", version: "3.0.0" } } };
    expect(readLock("package-lock.json", JSON.stringify(v3))).toEqual([{ name: "@s/y", version: "2.0.0" }, { name: "real", version: "3.0.0" }]);
    const v1 = { lockfileVersion: 1, dependencies: { a: { version: "1.0.0", dependencies: { b: { version: "2.0.0" } } } } };
    expect(readLock("sub/package-lock.json", JSON.stringify(v1))).toEqual([{ name: "a", version: "1.0.0" }, { name: "b", version: "2.0.0" }]);
  });

  it("pnpm: حزمة من git ما تلصق رابطها باللي قبلها", () => {
    const text = "lockfileVersion: '9.0'\n\npackages:\n\n  '@s/a@1.0.0':\n    resolution: {integrity: x}\n\n  g@https://codeload.github.com/o/g/tar.gz/abc:\n    resolution: {tarball: https://codeload.github.com/o/g/tar.gz/abc}\n\n  /b@2.0.0(peer@3.0.0):\n    resolution: {integrity: x}\n\nsnapshots:\n\n  c@9.0.0: {}\n";
    expect(readLock("pnpm-lock.yaml", text)).toEqual([{ name: "@s/a", version: "1.0.0" }, { name: "b", version: "2.0.0" }]);
  });

  it("yarn بنوعيه وbun", () => {
    const classic = '# yarn lockfile v1\n\n"@s/a@^1.0.0":\n  version "1.2.0"\n  resolved "https://registry.yarnpkg.com/@s/a/-/a-1.2.0.tgz#abc"\n';
    expect(readLock("yarn.lock", classic)).toMatchObject([{ name: "@s/a", version: "1.2.0" }]);
    const berry = '__metadata:\n  version: 8\n\n"b@npm:^2.0.0":\n  version: 2.1.0\n  resolution: "b@npm:2.1.0"\n';
    expect(readLock("yarn.lock", berry)).toEqual([{ name: "b", version: "2.1.0" }]);
    expect(readLock("bun.lock", '{\n  "packages": {\n    "c": ["c@3.0.0", "", {}, "sha512-x"],\n  }\n}\n')).toEqual([{ name: "c", version: "3.0.0" }]);
  });
});

describe("فحص ثغرات الحزم الجديدة", () => {
  it("يسأل عن الجديد بس، ويوقف الدمج للعالية والحرجة، ورابط غريب ما ينعرض", async () => {
    put("package-lock.json", npmLock({ old: ["1.0.0"], bad: ["1.0.0"], fine: ["2.0.0"] }));
    const r = await scanPackages(repo, base);
    expect(asked).toEqual([{ bad: ["1.0.0"], fine: ["2.0.0"] }]);
    expect(r).toMatchObject({ failed: false, findings: [{ name: "bad", versions: ["1.0.0"], severity: "critical", title: "Worst", count: 2 }] });
    expect(r.findings[0]!.url).toBeUndefined();
    const { review } = evaluate([], DEFAULT_MERGE_GUARD, new Set(), { packages: r });
    expect(review).toMatchObject({ reasons: ["package"], packages: r.findings });
    expect(review!.fingerprint).not.toBe(evaluate([], DEFAULT_MERGE_GUARD, new Set(), { packages: { ...r, digest: "x" } }).review!.fingerprint);
  });

  it("ملف قفل ما تغيّر أو مستبعد: ما نسأل", async () => {
    put("a.txt", "x");
    expect(await scanPackages(repo, base)).toEqual({ findings: [], failed: false, digest: "" });
    put("package-lock.json", npmLock({ bad: ["1.0.0"] }));
    expect((await scanPackages(repo, base, ["package-lock.json"])).findings).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("اللي انرفع قبل ما ينذكر مرة ثانية", async () => {
    put("package-lock.json", npmLock({ old: ["1.0.0"], bad: ["1.0.0"] }));
    sh("commit", "-qam", "pushed");
    const pushed = sh("rev-parse", "HEAD");
    expect((await scanPackages(repo, [base, pushed])).findings).toEqual([]);
    expect((await scanPackages(repo, base)).findings).toHaveLength(1);
  });

  it("أسماء حزم السجل الخاص ما تنرسل", async () => {
    put("package-lock.json", npmLock({ "@corp/secret": ["1.0.0", "npm.corp.example"], fine: ["2.0.0"] }));
    expect((await scanPackages(repo, base)).failed).toBe(true);
    put("package-lock.json", npmLock({ old: ["1.0.0"] }));
    put(".npmrc", "@corp:registry=https://npm.corp.example/\n");
    put("pnpm-lock.yaml", "packages:\n\n  '@corp/secret@1.0.0':\n    resolution: {integrity: x}\n\n  fine@2.0.0:\n    resolution: {integrity: x}\n");
    expect((await scanPackages(repo, base)).failed).toBe(true);
    expect(asked).toEqual([{ fine: ["2.0.0"] }, { fine: ["2.0.0"] }]);
    expect(privateScopes([], ['npmRegistryServer: "https://npm.corp.example"']).all).toBe(true);
    expect(privateScopes(["registry=https://registry.npmjs.org"], ['npmRegistryServer: "https://registry.yarnpkg.com"']).all).toBe(false);
  });

  it("بدون نت: ما يوقف الدمج، ويقول إنه ما انفحص", async () => {
    setAdvisoryFetch(async () => {
      throw new Error("offline");
    });
    put("package-lock.json", npmLock({ bad: ["1.0.0"] }));
    expect(await scanPackages(repo, base)).toEqual({ findings: [], failed: true, digest: "" });
  });
});
