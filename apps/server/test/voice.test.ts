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
const files = { "https://x/p.zip": Buffer.from("program"), "https://x/m.bin": Buffer.from("model") };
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
  const voice = new Voice({ changed: (s) => states.push(s), platform: "win32", program: item("https://x/p.zip"), model: item("https://x/m.bin"), fetch: (async (u: string) => new Response(files[u as keyof typeof files])) as never, run, ...over });
  return { voice, states, run };
}
beforeEach(() => rmSync(dir(), { recursive: true, force: true }));

describe("تحويل الصوت لنص على الجهاز", () => {
  it("ما ينزّل ولا يشغّل شي قبل الطلب، وبعده يجهز ويحوّل ويحذف التسجيل", async () => {
    const { voice, states, run } = setup();
    expect(voice.state().state).toBe("missing");
    await expect(voice.transcribe(wav())).rejects.toThrow("مو جاهز");
    expect(run).not.toHaveBeenCalled();
    await voice.install();
    expect(voice.state().state).toBe("ready");
    expect(states[0]).toEqual({ state: "installing", percent: 0 });
    expect(await voice.transcribe(wav())).toBe("أضف زر الحفظ");
    expect(run.mock.calls.at(-1)![1]).toEqual(expect.arrayContaining(["-l", "auto"]));
    expect(readdirSync(dir()).filter((f) => /\.(wav|part)$/.test(f))).toEqual([]);
  });

  it("ملف ما يطابق بصمته ينحذف وما يتشغّل", async () => {
    const { voice, run } = setup({ program: { ...item("https://x/p.zip"), sha256: "0".repeat(64) } });
    await voice.install();
    expect(voice.state()).toMatchObject({ state: "missing", error: expect.stringContaining("ما يطابق الأصلي") });
    expect(run).not.toHaveBeenCalled();
    expect(existsSync(path.join(dir(), "program.zip.part"))).toBe(false);
  });

  it("إلغاء التنزيل يرجع بدون رسالة خطأ", async () => {
    const { voice } = setup({ fetch: ((_u: string, o: { signal: AbortSignal }) => new Promise((_, no) => o.signal.addEventListener("abort", () => no(new Error("aborted"))))) as never });
    const job = voice.install();
    await vi.waitFor(() => expect(voice.state().state).toBe("installing"));
    voice.cancel();
    await job;
    expect(voice.state()).toEqual({ state: "missing", bytes: expect.any(Number) });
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
