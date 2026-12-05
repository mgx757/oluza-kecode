import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { RELEASES_REPO, isAllowedReleaseUrl } from "@kecode/shared";

// نسخة Electron (CommonJS) لازم تطابق نسخة shared حرفياً في القرار
const desktop = createRequire(import.meta.url)("../../desktop/release-url.cjs") as { RELEASES_REPO: string; isAllowedReleaseUrl: (u: unknown) => boolean };

const allowed = [
  "https://github.com/saleh0x1/kecode-releases/releases/tag/v0.3.0",
  "https://github.com/saleh0x1/kecode-releases/releases/latest",
  "https://github.com/saleh0x1/kecode-releases",
];
const refused: unknown[] = [
  // دومين آخر، أو github.com كجزء من دومين ثاني
  "https://evil.example/saleh0x1/kecode-releases/releases/tag/v0.3.0",
  "https://github.com.evil.example/saleh0x1/kecode-releases/releases",
  "https://gist.github.com/saleh0x1/kecode-releases",
  "https://objects.githubusercontent.com/saleh0x1/kecode-releases/x",
  // مو https
  "http://github.com/saleh0x1/kecode-releases/releases",
  "javascript:alert(1)",
  "file:///C:/Windows/System32/calc.exe",
  // مستودع ثاني (منها المستودع الخاص)، أو اسم يبدأ بنفس الحروف، أو خروج بـ ..
  "https://github.com/saleh0x1/oluza-kecode/releases/tag/v0.3.0",
  "https://github.com/saleh0x1/kecode-releases-evil/releases",
  "https://github.com/saleh0x1/kecode-releases/../oluza-kecode/releases",
  "https://github.com/saleh0x1/kecode-releases/%2e%2e/oluza-kecode",
  // منفذ أو بيانات دخول داخل الرابط
  "https://github.com:8443/saleh0x1/kecode-releases/releases",
  "https://user:pass@github.com/saleh0x1/kecode-releases/releases",
  // مو نص أو نص مو رابط
  "not a url",
  "",
  null,
  42,
  `https://github.com/saleh0x1/kecode-releases/${"a".repeat(600)}`,
];

describe("isAllowedReleaseUrl (shared وElectron)", () => {
  it("نفس المستودع في النسختين", () => {
    expect(desktop.RELEASES_REPO).toBe(RELEASES_REPO);
  });

  for (const [name, check] of [["shared", isAllowedReleaseUrl], ["desktop", desktop.isAllowedReleaseUrl]] as const) {
    it(`${name}: يقبل صفحات مستودع الإصدارات`, () => {
      for (const u of allowed) expect(check(u), u).toBe(true);
    });
    it(`${name}: يرفض أي دومين أو مستودع أو بروتوكول ثاني`, () => {
      for (const u of refused) expect(check(u), String(u)).toBe(false);
    });
  }
});
