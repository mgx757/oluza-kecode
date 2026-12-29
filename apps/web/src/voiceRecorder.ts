import { MAX_VOICE_SECONDS, type ClientCommand, type ServerEvent, type VoiceModel, type VoiceState } from "@seework/shared";

/**
 * المايك: يسجّل في النافذة، ويرسل الصوت لخادم SeeWork على نفس الجهاز يحوّله لنص (voice.ts). ما يطلع لأي خدمة.
 * MediaRecorder ثم فك الصوت بعد ما يخلص: سياسة الصفحة تمنع معالجات الصوت المضمّنة (AudioWorklet من blob).
 */
const RATE = 16_000;
/** أعلى صوت في التسجيل أقل من هذا = صمت (المايك مكتوم)؛ النموذج يخترع كلاماً من الصمت */
export const SILENCE = 0.01;

export type RecorderPhase = "idle" | "starting" | "recording" | "writing";
export type VoiceProblem = "blocked" | "no-mic" | "silent" | "failed" | { message: string };

/** عيّنات ← ملف WAV ‏(PCM 16 بت، قناة وحدة، 16kHz) */
export function wavOf(samples: Float32Array): Uint8Array {
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, s: string) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  out.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVEfmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, RATE, true);
  out.setUint32(28, RATE * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, "data");
  out.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 0x7fff, true));
  return new Uint8Array(out.buffer);
}

export const peak = (samples: Float32Array) => samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

/** سبب فشل فتح المايك من اسم خطأ المتصفح */
export function micProblem(err: unknown): VoiceProblem {
  const name = (err as { name?: string } | null)?.name;
  return name === "NotAllowedError" || name === "SecurityError" ? "blocked" : name === "NotFoundError" || name === "OverconstrainedError" ? "no-mic" : name === "NotReadableError" ? "blocked" : "failed";
}

const base64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

async function samplesOf(blob: Blob): Promise<Float32Array> {
  const ctx = new AudioContext();
  try {
    const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
    const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * RATE)), RATE);
    const src = off.createBufferSource();
    src.buffer = audio;
    src.connect(off.destination);
    src.start();
    return (await off.startRendering()).getChannelData(0);
  } finally {
    void ctx.close();
  }
}

/** مسجّل واحد للنافذة كلها: المايك واحد، وصندوق ثاني ما يبدأ فوقه */
class VoiceRecorder {
  state: VoiceState = { state: "unsupported" };
  phase: RecorderPhase = "idle";
  /** الصندوق اللي بدأ التسجيل */
  owner: string | null = null;
  startedAt = 0;
  private version = 0;
  private send: ((cmd: ClientCommand) => unknown) | null = null;
  private readonly listeners = new Set<() => void>();
  private media: MediaRecorder | null = null;
  private limit: ReturnType<typeof setTimeout> | undefined;
  private cancelled = false;
  private pending: { id: string; done: (r: { text?: string; error?: string }) => void } | null = null;

  getVersion = () => this.version;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private change(next: Partial<Pick<VoiceRecorder, "state" | "phase" | "owner" | "startedAt">>) {
    Object.assign(this, next);
    this.version++;
    for (const fn of this.listeners) fn();
  }

  /** الاتصال جاهز: نسأل عن الحالة. انقطع: اللي ينتظر ما بيرجع */
  connect(send: ((cmd: ClientCommand) => unknown) | null) {
    this.send = send;
    if (send) send({ type: "voice-state" });
    else this.pending?.done({ error: "" });
  }

  handle(event: ServerEvent): boolean {
    if (event.type === "voice-state") this.change({ state: event.voice });
    else if (event.type === "voice-text") {
      if (this.pending?.id === event.id) this.pending.done({ ...(event.text !== undefined ? { text: event.text } : {}), ...(event.error ? { error: event.error } : {}) });
    } else return false;
    return true;
  }

  /** ينزّل النموذج لو ناقص ويستخدمه */
  install = (model: VoiceModel) => void this.send?.({ type: "voice-install", model });
  remove = (model: VoiceModel) => void this.send?.({ type: "voice-remove", model });
  /** يوقف كتابة الكلام: التسجيل ينرمي */
  cancelWriting = () => {
    if (this.phase !== "writing") return;
    this.cancelled = true;
    // قبل ما ينرسل التسجيل ما فيه شي نوقفه عند الخادم
    if (this.pending) this.send?.({ type: "voice-transcribe-cancel", id: this.pending.id });
    this.pending?.done({ error: "" });
  };
  cancelInstall = () => void this.send?.({ type: "voice-install-cancel" });

  async start(owner: string, onText: (text: string) => void, onProblem: (p: VoiceProblem) => void): Promise<void> {
    if (this.phase !== "idle") return;
    this.cancelled = false;
    this.change({ phase: "starting", owner });
    const idle = () => this.change({ phase: "idle", owner: null });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (err) {
      idle();
      return onProblem(micProblem(err));
    }
    const release = () => stream.getTracks().forEach((t) => t.stop());
    if (this.cancelled) {
      release();
      return idle();
    }
    const parts: Blob[] = [];
    const media = (this.media = new MediaRecorder(stream));
    media.ondataavailable = (e) => void (e.data.size && parts.push(e.data));
    media.onerror = () => media.state !== "inactive" && media.stop();
    media.onstop = () => {
      clearTimeout(this.limit);
      this.media = null;
      release();
      if (this.cancelled) return idle();
      this.change({ phase: "writing", startedAt: Date.now() });
      void this.write(new Blob(parts, { type: media.mimeType }))
        .then((r) => (this.cancelled ? undefined : typeof r === "string" ? onText(r) : onProblem(r)), () => (this.cancelled ? undefined : onProblem("failed")))
        .finally(idle);
    };
    media.start(1000);
    this.limit = setTimeout(() => this.stop(), MAX_VOICE_SECONDS * 1000);
    this.change({ phase: "recording", startedAt: Date.now() });
  }

  private async write(blob: Blob): Promise<string | VoiceProblem> {
    const samples = await samplesOf(blob);
    if (samples.length < RATE / 4 || peak(samples) < SILENCE) return "silent";
    // ألغى وإحنا نجهّز الصوت
    if (!this.send || this.cancelled) return "failed";
    const id = crypto.randomUUID();
    const answer = new Promise<{ text?: string; error?: string }>((done) => (this.pending = { id, done }));
    this.send({ type: "voice-transcribe", id, wav: base64(wavOf(samples)) });
    const r = await answer;
    this.pending = null;
    if (r.error !== undefined) return r.error ? { message: r.error } : "failed";
    return r.text ? r.text : "silent";
  }

  /** خلص الكلام: يحوّله لنص */
  stop() {
    if (this.media && this.media.state !== "inactive") this.media.stop();
  }

  /** يرمي التسجيل (انقفل الصندوق) */
  cancel(owner: string) {
    if (this.owner !== owner || this.phase === "writing") return;
    this.cancelled = true;
    this.stop();
  }
}

export const voiceRecorder = new VoiceRecorder();
