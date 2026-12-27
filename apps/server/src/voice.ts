import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MAX_VOICE_SECONDS, type VoiceState } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

/**
 * تحويل الصوت لنص على الجهاز نفسه (whisper.cpp). الصوت ما يطلع لأي خدمة، والملف المؤقت ينحذف بعد التحويل.
 * البرنامج والنموذج ينزلون مرة وحدة بعد موافقة المستخدم، من عناوين ثابتة، وما يتشغّل شي إلا بعد مطابقة بصمته.
 */
const log = scope("server");

interface Download {
  url: string;
  sha256: string;
  bytes: number;
}
const PROGRAM: Download = { url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip", sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b", bytes: 9_200_000 };
const MODEL: Download = { url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin", sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb", bytes: 190_000_000 };

const RATE = 16_000;
const HEADER = 44;
const RUN_MS = 3 * 60_000;
const STALL_MS = 60_000;

/** جمل يخترعها النموذج من الصمت والضجيج: حقوق ترجمة وطلب اشتراك من بيانات تدريبه */
const INVENTED = /^(?:ترجمة نانسي قنقر|اشتركوا? في القناة|شكرا(?:ً)? (?:على|للـ?) ?المشاهدة|thanks? (?:you )?for watching|subtitles by .*)[.!،\s]*$/i;

/** نص النموذج ← اللي ينحط في صندوق الرسالة */
export function cleanTranscript(raw: string): string {
  const text = raw.replace(/\[[^\]\n]{0,40}\]|\([^)\n]{0,40}\)|\*[^*\n]{0,40}\*|♪/g, " ").replace(/\s+/g, " ").trim();
  return INVENTED.test(text) ? "" : text;
}

/** WAV اللي تسجّله الواجهة بالضبط: PCM ‏16 بت، قناة وحدة، 16kHz */
export function checkWav(wav: Buffer): void {
  const ok = wav.length > HEADER && wav.toString("latin1", 0, 4) === "RIFF" && wav.toString("latin1", 8, 16) === "WAVEfmt " && wav.readUInt16LE(20) === 1 && wav.readUInt16LE(22) === 1 && wav.readUInt32LE(24) === RATE && wav.readUInt16LE(34) === 16;
  if (!ok) throw new Error("التسجيل غير صالح. سجّل مرة ثانية.");
  if (wav.length > HEADER + (MAX_VOICE_SECONDS + 5) * RATE * 2) throw new Error("التسجيل طويل. سجّل أقل من 3 دقايق.");
}

export interface VoiceDeps {
  changed: (state: VoiceState) => void;
  platform?: NodeJS.Platform;
  fetch?: typeof fetch;
  program?: Download;
  model?: Download;
  /** يشغّل برنامج ويرجع مخرجاته */
  run?: (file: string, args: string[], signal: AbortSignal) => Promise<string>;
}

const execute = (file: string, args: string[], signal: AbortSignal) =>
  new Promise<string>((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: RUN_MS, maxBuffer: 4 * 1024 * 1024, encoding: "utf8", signal }, (err, out) => (err ? reject(err) : resolve(out)));
  });

export class Voice {
  private readonly dir = path.join(userDataDir(), "voice");
  private installing: AbortController | null = null;
  private percent = 0;
  private error: string | undefined;
  private busy = false;
  private readonly stopped = new AbortController();
  private readonly program: Download;
  private readonly model: Download;

  constructor(private readonly deps: VoiceDeps) {
    this.program = deps.program ?? PROGRAM;
    this.model = deps.model ?? MODEL;
  }

  // اسم الملف فيه بصمته: نسخة جديدة في إصدار جاي تنزل لحالها وما تختلط بالقديمة
  private modelFile = () => path.join(this.dir, `model-${this.model.sha256.slice(0, 12)}.bin`);
  private programDir = () => path.join(this.dir, `whisper-${this.program.sha256.slice(0, 12)}`);
  private exe = () => path.join(this.programDir(), "Release", "whisper-cli.exe");

  state(): VoiceState {
    // ما فيه برنامج جاهز من whisper.cpp إلا لويندوز
    if ((this.deps.platform ?? process.platform) !== "win32") return { state: "unsupported" };
    if (this.installing) return { state: "installing", percent: this.percent };
    return { state: existsSync(this.exe()) && existsSync(this.modelFile()) ? "ready" : "missing", bytes: this.program.bytes + this.model.bytes, ...(this.error ? { error: this.error } : {}) };
  }

  stop(): void {
    this.installing?.abort();
    this.stopped.abort();
  }

  cancel(): void {
    this.installing?.abort();
  }

  async install(): Promise<void> {
    if (this.installing || this.state().state !== "missing") return;
    const job = (this.installing = new AbortController());
    this.error = undefined;
    this.percent = 0;
    this.deps.changed(this.state());
    let got = 0;
    const total = this.program.bytes + this.model.bytes;
    const progress = (n: number) => {
      got += n;
      const p = Math.min(99, Math.floor((got / total) * 100));
      if (p === this.percent) return;
      this.percent = p;
      this.deps.changed(this.state());
    };
    try {
      await mkdir(this.dir, { recursive: true });
      // بقايا تنزيل انقطع
      for (const f of await readdir(this.dir)) if (f.endsWith(".part")) await rm(path.join(this.dir, f), { recursive: true, force: true });
      if (!existsSync(this.exe())) {
        const zip = path.join(this.dir, "program.zip.part");
        await this.download(this.program, zip, job.signal, progress);
        const fresh = `${this.programDir()}.part`;
        await mkdir(fresh, { recursive: true });
        // bsdtar موجود مع ويندوز 10 وبعده ويفك zip. ناخذ اللي نحتاجه بس
        await (this.deps.run ?? execute)(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", zip, "-C", fresh, "Release/whisper-cli.exe", "Release/whisper.dll", "Release/ggml*.dll"], job.signal);
        await rm(this.programDir(), { recursive: true, force: true });
        await rename(fresh, this.programDir());
        await rm(zip, { force: true });
      } else progress(this.program.bytes);
      if (!existsSync(this.modelFile())) {
        const tmp = `${this.modelFile()}.part`;
        await this.download(this.model, tmp, job.signal, progress);
        await rename(tmp, this.modelFile());
      }
      log.info("جهز تحويل الصوت لنص");
    } catch (err) {
      if (!job.signal.aborted) {
        log.warn("تعذّر تجهيز تحويل الصوت لنص", { err });
        this.error = err instanceof Mismatch ? err.message : "ما كمل التنزيل. تأكد من النت والمساحة وأعد المحاولة.";
      }
    } finally {
      this.installing = null;
      this.deps.changed(this.state());
    }
  }

  private async download(d: Download, to: string, signal: AbortSignal, progress: (n: number) => void): Promise<void> {
    signal.throwIfAborted();
    const stall = new AbortController();
    let timer = setTimeout(() => stall.abort(), STALL_MS);
    const both = AbortSignal.any([signal, stall.signal]);
    try {
      const res = await (this.deps.fetch ?? fetch)(d.url, { signal: both });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const hash = createHash("sha256");
      let size = 0;
      const tap = new Transform({
        transform(chunk: Buffer, _enc, done) {
          clearTimeout(timer);
          timer = setTimeout(() => stall.abort(), STALL_MS);
          size += chunk.length;
          // أكبر من المتوقع بكثير: مو الملف اللي نعرفه، فما نملا القرص
          if (size > d.bytes * 1.2 + 1_000_000) return done(new Mismatch());
          hash.update(chunk);
          progress(chunk.length);
          done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body as never), tap, createWriteStream(to), { signal: both });
      if (hash.digest("hex") !== d.sha256) throw new Mismatch();
    } catch (err) {
      await rm(to, { force: true }).catch(() => {});
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async transcribe(wav: Buffer): Promise<string> {
    if (this.state().state !== "ready") throw new Error("تحويل الصوت لنص مو جاهز.");
    checkWav(wav);
    if (this.busy) throw new Error("فيه تسجيل ثاني يتحوّل الحين. انتظر لحظات.");
    this.busy = true;
    const file = path.join(this.dir, `${randomUUID()}.wav`);
    try {
      await writeFile(file, wav, { mode: 0o600 });
      // اللغة تلقائية: لغة ثابتة تخلي النموذج يخترع كلاماً لو تكلم المستخدم بالثانية
      const threads = Math.min(8, Math.max(2, os.availableParallelism()));
      const out = await (this.deps.run ?? execute)(this.exe(), ["-m", this.modelFile(), "-f", file, "-l", "auto", "-t", String(threads), "-np", "-nt", "-sns", "-bo", "1", "-bs", "1"], this.stopped.signal);
      return cleanTranscript(out);
    } catch (err) {
      // محتوى الكلام ما ينكتب في السجل
      log.warn("تعذّر تحويل الصوت لنص", { data: { code: String((err as { code?: unknown }).code ?? "failed") } });
      throw new Error("ما قدرنا نحوّل الصوت لنص. سجّل مرة ثانية.");
    } finally {
      this.busy = false;
      await rm(file, { force: true }).catch(() => {});
    }
  }
}

class Mismatch extends Error {
  constructor() {
    super("الملف اللي نزل ما يطابق الأصلي، فحذفناه وما شغّلناه.");
  }
}
