import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientCommand } from "@seework/shared";
import { VoiceButton, VoiceStatus } from "../src/VoiceButton";
import { micProblem, peak, SILENCE, voiceRecorder, wavOf } from "../src/voiceRecorder";

const button = () => renderToStaticMarkup(createElement(VoiceButton, { owner: "a", sw: false, disabled: false, onText: () => {}, onNotice: () => {} }));
afterEach(() => {
  voiceRecorder.connect(null);
  voiceRecorder.handle({ type: "voice-state", voice: { state: "unsupported" } });
});

describe("المايك", () => {
  it("يكتب ملف WAV بالصيغة اللي يقبلها الخادم", () => {
    const w = wavOf(new Float32Array([0, 1, -1, 2]));
    const v = new DataView(w.buffer);
    expect(String.fromCharCode(...w.slice(0, 4), ...w.slice(8, 16))).toBe("RIFFWAVEfmt ");
    expect([v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true)]).toEqual([1, 1, 16_000, 16]);
    expect([0, 1, 2, 3].map((i) => v.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32767, 32767]);
  });

  it("الصمت ينعرف، وأسباب فشل المايك تتفرّق", () => {
    expect(peak(new Float32Array(100))).toBeLessThan(SILENCE);
    expect(peak(new Float32Array([0, -0.4]))).toBeGreaterThan(SILENCE);
    expect(["NotAllowedError", "NotFoundError", "x"].map((name) => micProblem({ name }))).toEqual(["blocked", "no-mic", "failed"]);
  });

  it("يسأل عن الحالة لما يتصل، وما ينزّل شي من نفسه", () => {
    const sent: ClientCommand[] = [];
    voiceRecorder.connect((c) => sent.push(c));
    voiceRecorder.handle({ type: "voice-state", voice: { state: "missing", bytes: 199_000_000 } });
    expect(button()).toContain('aria-label="الإملاء الصوتي"');
    expect(sent).toEqual([{ type: "voice-state" }]);
  });

  it("وقت التنزيل الزر مطفّي والنسبة تبان", () => {
    voiceRecorder.handle({ type: "voice-state", voice: { state: "installing", percent: 42 } });
    expect(button()).toContain("disabled");
    expect(renderToStaticMarkup(createElement(VoiceStatus, { owner: "a" }))).toContain("42%");
  });

  it("مايك محجوب: السبب يوصل والحالة ترجع", async () => {
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => Promise.reject(Object.assign(new Error(), { name: "NotAllowedError" })) } });
    const problems: unknown[] = [];
    await voiceRecorder.start("a", () => {}, (p) => problems.push(p));
    vi.unstubAllGlobals();
    expect([problems, voiceRecorder.phase]).toEqual([["blocked"], "idle"]);
  });
});
