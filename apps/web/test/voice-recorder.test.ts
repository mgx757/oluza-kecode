import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientCommand } from "@seework/shared";
import { VoiceButton, VoiceSection, VoiceStatus } from "../src/VoiceButton";
import { micProblem, peak, SILENCE, voiceRecorder, wavOf } from "../src/voiceRecorder";

const button = () => renderToStaticMarkup(createElement(VoiceButton, { owner: "a", sw: false, disabled: false, onText: () => {}, onNotice: () => {} }));
const none = { fast: { installed: false, bytes: 199_000_000 }, accurate: { installed: false, bytes: 583_000_000 } };
const section = () => renderToStaticMarkup(createElement(VoiceSection));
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
    voiceRecorder.handle({ type: "voice-state", voice: { state: "missing", model: "fast", models: none } });
    expect(button()).toContain('aria-label="الإملاء الصوتي"');
    expect(sent).toEqual([{ type: "voice-state" }]);
  });

  it("وقت التنزيل الزر مطفّي والنسبة تبان", () => {
    voiceRecorder.handle({ type: "voice-state", voice: { state: "installing", model: "fast", models: none, download: { model: "fast", percent: 42 } } });
    expect(button()).toContain("disabled");
    expect(renderToStaticMarkup(createElement(VoiceStatus, { owner: "a" }))).toContain("42%");
  });

  it("الإعدادات: النموذجين، وتنزيل الأدق ما يعطّل السريع، وحذف اللي مو مستخدم", () => {
    expect(section()).toBe("");
    const one = { fast: { installed: true, bytes: 0 }, accurate: { installed: false, bytes: 574_000_000 } };
    voiceRecorder.handle({ type: "voice-state", voice: { state: "ready", model: "fast", models: one } });
    expect(section()).toContain("تنزيل 574 ميجا");
    expect(section()).not.toContain("احذف");
    voiceRecorder.handle({ type: "voice-state", voice: { state: "ready", model: "fast", models: one, download: { model: "accurate", percent: 7 } } });
    expect(section()).toMatch(/7%[\s\S]*إلغاء/);
    expect(button()).not.toContain("disabled");
    voiceRecorder.handle({ type: "voice-state", voice: { state: "ready", model: "accurate", models: { fast: one.fast, accurate: { installed: true, bytes: 0 } } } });
    expect(section()).toContain("احذف السريع");
    voiceRecorder.handle({ type: "voice-state", voice: { state: "missing", model: "fast", models: none, error: "ما كمل التنزيل." } });
    expect(section()).toContain("نزّل السريع (199 ميجابايت)");
    expect(section()).toContain("ما كمل التنزيل");
  });

  it("مايك محجوب: السبب يوصل والحالة ترجع", async () => {
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => Promise.reject(Object.assign(new Error(), { name: "NotAllowedError" })) } });
    const problems: unknown[] = [];
    await voiceRecorder.start("a", () => {}, (p) => problems.push(p));
    vi.unstubAllGlobals();
    expect([problems, voiceRecorder.phase]).toEqual([["blocked"], "idle"]);
  });
});
