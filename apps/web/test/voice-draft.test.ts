import { describe, expect, it } from "vitest";
import { localSpeechAvailable } from "../src/useVoiceDraft";

/** SpeechRecognition وهمي: state = رد available()، وbare = بدون available أو processLocally */
function speech(state: string | Error, opts: { local?: boolean; check?: boolean } = {}) {
  const asked: unknown[] = [];
  class Fake {}
  if (opts.local !== false) (Fake.prototype as { processLocally?: boolean }).processLocally = false;
  if (opts.check !== false) {
    (Fake as unknown as { available: (o: unknown) => Promise<string> }).available = async (o) => {
      asked.push(o);
      if (state instanceof Error) throw state;
      return state;
    };
  }
  return { asked, runtime: { webkitSpeechRecognition: Fake } as never };
}

describe("زر الإملاء: يبان بس لو الإملاء المحلي متاح", () => {
  it.each(["available", "downloadable", "downloading"])("%s: متاح", async (state) => {
    const s = speech(state);
    expect(await localSpeechAvailable(s.runtime, "ar-SA")).toBe(true);
    expect(s.asked).toEqual([{ langs: ["ar-SA"], processLocally: true }]);
  });

  it("unavailable (سطح المكتب)، أو خطأ، أو بدون available أو processLocally، أو بدون الواجهة أصلاً: مخفي", async () => {
    for (const s of [speech("unavailable"), speech(new Error("x")), speech("available", { check: false }), speech("available", { local: false })]) {
      expect(await localSpeechAvailable(s.runtime, "en-US")).toBe(false);
    }
    expect(await localSpeechAvailable({}, "en-US")).toBe(false);
  });
});
