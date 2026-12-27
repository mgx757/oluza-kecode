import { describe, expect, it } from "vitest";
import { deviceKind, isRemoteMode } from "../src/deviceAuth";
import { takePairSecret } from "../src/RemotePair";

describe("isRemoteMode", () => {
  it("https بدون رمز محقون = جوال؛ http (التطوير) أو Electron = محلي", () => {
    expect(isRemoteMode({ location: { protocol: "https:" } })).toBe(true);
    expect(isRemoteMode({ location: { protocol: "http:" } })).toBe(false);
    expect(isRemoteMode({ location: { protocol: "seework:" }, seework: { token: "t" } })).toBe(false);
    expect(isRemoteMode({ location: { protocol: "https:" }, seework: { token: "t" } })).toBe(false);
  });
});

describe("deviceKind", () => {
  it("النظام والمتصفح بس", () => {
    expect(deviceKind("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36")).toBe("Android · Chrome");
    expect(deviceKind("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1")).toBe("iPhone · Safari");
    expect(deviceKind("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1")).toBe("iPhone · Chrome");
    expect(deviceKind("Mozilla/5.0 (Linux; Android 15; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0 Mobile Safari/537.36")).toBe("Android · Samsung Internet");
  });
});

describe("takePairSecret", () => {
  const fake = (hash: string) => {
    const calls: unknown[][] = [];
    return { win: { location: { hash, pathname: "/pair" }, history: { replaceState: (...a: unknown[]) => calls.push(a) } } as never, calls };
  };

  it("يقرأ السر ويشيله من الرابط", () => {
    const secret = "A".repeat(43);
    const { win, calls } = fake(`#${secret}`);
    expect(takePairSecret(win)).toBe(secret);
    expect(calls).toEqual([[null, "", "/pair"]]);
  });

  it("سر ناقص أو بحروف غريبة = null، والرابط ينمسح برضو", () => {
    for (const h of ["", "#", "#abc", "#<script>aaaaaaaaaaaaaaaaaaaaaaa"]) {
      const { win, calls } = fake(h);
      expect(takePairSecret(win)).toBeNull();
      expect(calls).toHaveLength(1);
    }
  });
});
