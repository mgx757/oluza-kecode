import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceState } from "@seework/shared";
import { userDataDir } from "../src/datadir.js";
import { checkWav, cleanTranscript, Voice, type VoiceDeps } from "../src/voice.js";

const wav = (samples = 16_000, rate = 16_000) => {
  const b = Buffer.alloc(44 + samples * 2);
  b.write("RIFF", 0, "latin1");
  b.write("WAVEfmt ", 8, "latin1");
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt16LE(16, 34);
  return b;
};
const files = { "https://x/p.zip": Buffer.from("program"), "https://x/m.bin": Buffer.from("model"), "https://x/big.bin": Buffer.from("bigger model") };
const item = (url: keyof typeof files) => ({ url, sha256: createHash("sha256").update(files[url]).digest("hex"), bytes: files[url].length });
const dir = () => path.join(userDataDir(), "voice");

function setup(over: Partial<VoiceDeps> = {}) {
  const states: VoiceState[] = [];
  const run = vi.fn(async (exe: string, args: string[]) => {
    if (!exe.endsWith("tar.exe")) return " أضف زر الحفظ \n";
    mkdirSync(path.join(args[3], "Release"), { recursive: true });
    writeFileSync(path.join(args[3], "Release", "whisper-cli.exe"), "x");
    return "";
  });
  const voice = new Voice({ changed: (s) => states.push(s), platform: "win32", program: item("https://x/p.zip"), models: { fast: item("https://x/m.bin"), accurate: item("https://x/big.bin") }, fetch: (async (u: string) => new Response(files[u as keyof typeof files])) as never, run, free: async () => 1e12, ...over });
  return { voice, states, run };
}
beforeEach(() => rmSync(dir(), { recursive: true, force: true }));

describe("تحويل الصوت لنص على الجهاز", () => {
  it("ما ينزّل ولا يشغّل شي قبل الطلب، وبعده يجهز ويحوّل ويحذف التسجيل", async () => {
    const { voice, states, run } = setup();
    expect(voice.state().state).toBe("missing");
    await expect(voice.transcribe(wav())).rejects.toThrow("غير جاهز");
    expect(run).not.toHaveBeenCalled();
    await voice.install();
    expect(voice.state().state).toBe("ready");
    expect(states[0]).toMatchObject({ state: "installing", download: { model: "fast", percent: 0 } });
    expect(voice.state()).toMatchObject({ model: "fast", models: { fast: { installed: true, bytes: 0 }, accurate: { installed: false, bytes: 12 } } });
    expect(await voice.transcribe(wav())).toBe("أضف زر الحفظ");
    expect(run.mock.calls.at(-1)![1]).toEqual(expect.arrayContaining(["-l", "auto"]));
    expect(readdirSync(dir()).filter((f) => /\.(wav|part)$/.test(f))).toEqual([]);
  });

  it("ملف ما يطابق بصمته ينحذف وما يتشغّل", async () => {
    const { voice, run } = setup({ program: { ...item("https://x/p.zip"), sha256: "0".repeat(64) } });
    await voice.install();
    expect(voice.state()).toMatchObject({ state: "missing", error: expect.stringContaining("لا يطابق الأصلي") });
    expect(run).not.toHaveBeenCalled();
    expect(existsSync(path.join(dir(), "program.zip.part"))).toBe(false);
  });

  it("إلغاء التنزيل يرجع بدون رسالة خطأ", async () => {
    const { voice } = setup({ fetch: ((_u: string, o: { signal: AbortSignal }) => new Promise((_, no) => o.signal.addEventListener("abort", () => no(new Error("aborted"))))) as never });
    const job = voice.install();
    await vi.waitFor(() => expect(voice.state().state).toBe("installing"));
    voice.cancel();
    await job;
    expect(voice.state()).toMatchObject({ state: "missing", models: { fast: { installed: false, bytes: 12 } } });
    expect(voice.state()).not.toHaveProperty("error");
  });

  it("النموذج الأدق: ينزل والسريع شغّال، ويتبدّل بعد ما يكمل بس، ويرجع للسريع بدون تنزيل", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const fetched: string[] = [];
    const { voice, run } = setup({ fetch: (async (u: string) => {
      fetched.push(u);
      if (u.endsWith("big.bin")) await gate;
      return new Response(files[u as keyof typeof files]);
    }) as never });
    await voice.install();
    const job = voice.install("accurate");
    await vi.waitFor(() => expect(voice.state()).toMatchObject({ state: "ready", model: "fast", download: { model: "accurate" } }));
    expect(await voice.transcribe(wav())).toBe("أضف زر الحفظ");
    const used = () => run.mock.calls.at(-1)![1][1] as string;
    const fast = used();
    release();
    await job;
    expect(voice.state()).toMatchObject({ state: "ready", model: "accurate" });
    await voice.transcribe(wav());
    expect(used()).not.toBe(fast);
    expect(run.mock.calls.at(-1)![1]).toEqual(expect.arrayContaining(["-bs", "5"]));
    // المختار يبقى بعد إعادة التشغيل، والمستخدم ما ينحذف
    const again = setup().voice;
    expect(again.state()).toMatchObject({ model: "accurate" });
    await again.remove("accurate");
    expect(again.state()).toMatchObject({ model: "accurate", models: { fast: { installed: true } } });
    await voice.install("fast");
    expect(fetched).toEqual(["https://x/p.zip", "https://x/m.bin", "https://x/big.bin"]);
    expect(voice.state()).toMatchObject({ model: "fast" });
    await voice.remove("accurate");
    expect(voice.state()).toMatchObject({ model: "fast", models: { accurate: { installed: false } } });
    await voice.install("../x");
    expect(voice.state()).not.toHaveProperty("download");
  });

  it("قرص ما فيه مساحة: يرفض قبل ما ينزّل شي ويقول كم يحتاج، والنموذج النازل يتبدّل عادي", async () => {
    let free = 1e12;
    const fetched: string[] = [];
    const { voice } = setup({ free: async () => free, fetch: (async (u: string) => (fetched.push(u), new Response(files[u as keyof typeof files]))) as never });
    await voice.install();
    free = 260_000_000;
    fetched.length = 0;
    await voice.install("accurate");
    expect(voice.state()).toMatchObject({ state: "ready", model: "fast", error: expect.stringMatching(/المساحة لا تكفي.*260 ميجابايت/) });
    expect(fetched).toEqual([]);
    await voice.install("fast");
    expect(voice.state()).not.toHaveProperty("error");
  });

  it("فشل تنزيل الأدق ما يلمس السريع", async () => {
    const { voice } = setup({ fetch: (async (u: string) => new Response(u.endsWith("big.bin") ? "tampered" : files[u as keyof typeof files])) as never });
    await voice.install();
    await voice.install("accurate");
    expect(voice.state()).toMatchObject({ state: "ready", model: "fast", error: expect.stringContaining("لا يطابق") });
  });

  it("إلغاء الكتابة: نص فاضي بدون خطأ، والمايك يرجع يشتغل", async () => {
    const { voice, run } = setup();
    await voice.install();
    run.mockImplementationOnce(((_f: string, _a: string[], signal: AbortSignal) => new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("aborted"))))) as never);
    const text = voice.transcribe(wav(), "a");
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    // إلغاء من نافذة ثانية ما يلمس هذا التسجيل
    voice.cancelTranscribe("b");
    expect((run.mock.calls[1] as unknown as [string, string[], AbortSignal])[2].aborted).toBe(false);
    voice.cancelTranscribe("a");
    expect(await text).toBe("");
    expect(await voice.transcribe(wav())).toBe("أضف زر الحفظ");
  });

  it("يقبل صيغة التسجيل المتوقعة بس، وبطول محدود", () => {
    expect(() => checkWav(wav())).not.toThrow();
    for (const bad of [Buffer.from("no"), wav(100, 44_100)]) expect(() => checkWav(bad)).toThrow("غير صالح");
    expect(() => checkWav(wav(16_000 * 200))).toThrow("طويل");
  });

  it("ينظّف وصف الأصوات والجمل اللي يخترعها النموذج من الصمت", () => {
    expect(cleanTranscript(" [موسيقى]  صلّح   الخطأ\nفي App.tsx (ضحك)")).toBe("صلّح الخطأ في App.tsx");
    for (const t of ["ترجمة نانسي قنقر", "اشتركوا في القناة.", "Thanks for watching!"]) expect(cleanTranscript(t)).toBe("");
    expect(cleanTranscript("اشتركوا في القناة الجديدة للأخبار")).not.toBe("");
  });

  it("غير ويندوز: مو متاح", () => expect(setup({ platform: "darwin" }).voice.state()).toEqual({ state: "unsupported" }));
});
