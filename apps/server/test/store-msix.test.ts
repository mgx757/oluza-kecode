import { createRequire } from "node:module";
import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { UpdateChecker } from "../src/updates.js";

const root = path.resolve(import.meta.dirname, "../../..");
const { IDENTITY, manifest, storeVersion } = createRequire(import.meta.url)(path.join(root, "scripts/build-msix.cjs")) as {
  IDENTITY: Record<string, string>;
  manifest: (version: string) => string;
  storeVersion: (version: string) => string;
};

describe("نسخة متجر مايكروسوفت", () => {
  it("الرقم أربع خانات، ويكبر بنفس ترتيب إصداراتنا", () => {
    expect(storeVersion("0.4.0-beta.26")).toBe("1.4.26.0");
    const order = ["0.4.0-beta.9", "0.4.0-beta.26", "0.4.0", "0.4.1-beta.1", "0.4.1", "0.5.0-beta.1", "1.0.0-beta.1", "1.0.0"].map((v) => storeVersion(v).split(".").map(Number));
    for (const [i, v] of order.entries()) {
      expect(v).toHaveLength(4);
      expect(v[0]).toBeGreaterThan(0);
      expect(v[3]).toBe(0);
      expect(v.every((n) => n <= 65535)).toBe(true);
      const next = order[i + 1];
      if (next) expect(v[0]! * 1e10 + v[1]! * 1e5 + v[2]!).toBeLessThan(next[0]! * 1e10 + next[1]! * 1e5 + next[2]!);
    }
    for (const v of ["0.4", "0.4.0-rc.1", "0.4.0-beta.0", "0.4.0-beta.999", "0.4.66"]) expect(() => storeVersion(v), v).toThrow();
  });

  it("الحزمة بهوية الحساب وصلاحياتها المطلوبة بس، وشعاراتها موجودة", () => {
    const xml = manifest("0.4.0-beta.26");
    expect(xml).toContain(`Name="${IDENTITY.name}" Publisher="${IDENTITY.publisher}" Version="1.4.26.0"`);
    expect([...xml.matchAll(/Capability Name="([^"]+)"/g)].map((m) => m[1])).toEqual(["internetClient", "runFullTrust", "microphone"]);
    expect(xml).not.toMatch(/desktop6|Virtualization/);
    const files = readdirSync(path.join(root, "brand/msix"));
    const logos = [...xml.matchAll(/assets\\([\w.]+\.png)/g)].map((m) => m[1]!);
    expect(logos).toHaveLength(3);
    for (const f of logos) expect(files).toContain(f);
  });

  it("ما تتحقق من GitHub ولا تعرض إصداراته", async () => {
    const fetch = vi.fn();
    const c = new UpdateChecker({ currentVersion: "0.4.0", store: true, file: path.join(import.meta.dirname, "no-such-file.json"), fetch });
    c.start();
    expect(await c.check()).toMatchObject({ store: true, available: false });
    expect(fetch).not.toHaveBeenCalled();
    c.stop();
  });
});
