import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, rename, rm, statfs, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MAX_VOICE_SECONDS, VOICE_MODELS, type VoiceModel, type VoiceState } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

/**
 * تحويل الصوت لنص على الجهاز نفسه (whisper.cpp). الصوت ما يطلع لأي خدمة، والملف المؤقت ينحذف بعد التحويل.
 * البرنامج والنموذج ينزلون مرة وحدة بعد موافقة المستخدم، من عناوين ثابتة، وما يتشغّل شي إلا بعد مطابقة بصمته.
 * نموذجين: السريع (small) والأدق (large-v3-turbo، أكبر وأبطأ). المختار ينحفظ في مجلد الصوت، والأول يبقى شغّال وقت تنزيل الثاني.
 */
const log = scope("server");

interface Download {
  url: string;
  sha256: string;
  bytes: number;
}
const PROGRAM: Download = { url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip", sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b", bytes: 9_200_000 };
const FAST: Download = { url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin", sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb", bytes: 190_085_487 };
const ACCURATE: Download = { url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin", sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2", bytes: 574_041_195 };

const RATE = 16_000;
const HEADER = 44;
/** الأدق أبطأ بكثير على جهاز بدون كرت شاشة */
const RUN_MS: Record<VoiceModel, number> = { fast: 3 * 60_000, accurate: 10 * 60_000 };
const TAR_MS = 3 * 60_000;
const STALL_MS = 60_000;
/** يبقى للجهاز بعد التنزيل: قرص ممتلئ يعطّل ويندوز وبرامجه، مو تنزيلنا بس */
const SPARE_BYTES = 500_000_000;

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
  if (!ok) throw new Error("التسجيل غير صالح. سجّل مرة أخرى.");
  if (wav.length > HEADER + (MAX_VOICE_SECONDS + 5) * RATE * 2) throw new Error("التسجيل طويل. سجّل أقل من 3 دقائق.");
}

export interface VoiceDeps {
  changed: (state: VoiceState) => void;
  platform?: NodeJS.Platform;
  fetch?: typeof fetch;
  program?: Download;
  models?: Record<VoiceModel, Download>;
  /** المساحة الفاضية في قرص المجلد */
  free?: (dir: string) => Promise<number>;
  /** يشغّل برنامج ويرجع مخرجاته */
  run?: (file: string, args: string[], signal: AbortSignal, ms: number) => Promise<string>;
}

const freeBytes = async (dir: string) => {
  const s = await statfs(dir);
  return s.bavail * s.bsize;
};

const execute = (file: string, args: string[], signal: AbortSignal, ms: number) =>
  new Promise<string>((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: ms, maxBuffer: 4 * 1024 * 1024, encoding: "utf8", signal }, (err, out) => (err ? reject(err) : resolve(out)));
  });

export class Voice {
  private readonly dir = path.join(userDataDir(), "voice");
  private installing: AbortController | null = null;
  private percent = 0;
  private error: string | undefined;
  private busy = false;
  private using: VoiceModel | null = null;
  private readonly stopped = new AbortController();
  private readonly program: Download;
  private readonly models: Record<VoiceModel, Download>;
  private target: VoiceModel = "fast";
  private writing: AbortController | null = null;
  private writingId = "";

  constructor(private readonly deps: VoiceDeps) {
    this.program = deps.program ?? PROGRAM;
    this.models = deps.models ?? { fast: FAST, accurate: ACCURATE };
  }

  // اسم الملف فيه بصمته: نسخة جديدة في إصدار جاي تنزل لحالها وما تختلط بالقديمة
  private modelFile = (m: VoiceModel) => path.join(this.dir, `model-${this.models[m].sha256.slice(0, 12)}.bin`);
  private choiceFile = () => path.join(this.dir, "model.txt");
  private programDir = () => path.join(this.dir, `whisper-${this.program.sha256.slice(0, 12)}`);
  private exe = () => path.join(this.programDir(), "Release", "whisper-cli.exe");

  /** اللي اختاره المستخدم لو موجود، وإلا أي واحد نازل */
  private current(): VoiceModel {
    let chosen = "";
    try {
      chosen = readFileSync(this.choiceFile(), "utf8").trim();
    } catch {
      /* ما اختار بعد */
    }
    const have = VOICE_MODELS.filter((m) => existsSync(this.modelFile(m)));
    return have.find((m) => m === chosen) ?? have[0] ?? "fast";
  }

  state(): VoiceState {
    // ما فيه برنامج جاهز من whisper.cpp إلا لويندوز
    if ((this.deps.platform ?? process.platform) !== "win32") return { state: "unsupported" };
    const program = existsSync(this.exe());
    const info = (m: VoiceModel) => {
      const installed = existsSync(this.modelFile(m));
      return { installed, bytes: (installed ? 0 : this.models[m].bytes) + (program ? 0 : this.program.bytes) };
    };
    const models = { fast: info("fast"), accurate: info("accurate") };
    const ready = program && VOICE_MODELS.some((m) => models[m].installed);
    return {
      state: ready ? "ready" : this.installing ? "installing" : "missing", model: this.current(), models,
      ...(this.installing ? { download: { model: this.target, percent: this.percent } } : {}), ...(this.error ? { error: this.error } : {}),
    };
  }

  stop(): void {
    this.installing?.abort();
    this.stopped.abort();
  }

  cancel(): void {
    this.installing?.abort();
  }

  async install(wanted: unknown = "fast"): Promise<void> {
    const model = VOICE_MODELS.find((m) => m === wanted);
    if (!model || this.installing || this.state().state === "unsupported") return;
    this.target = model;
    const job = (this.installing = new AbortController());
    this.error = undefined;
    this.percent = 0;
    this.deps.changed(this.state());
    let got = 0;
    const total = Math.max(1, (existsSync(this.exe()) ? 0 : this.program.bytes) + (existsSync(this.modelFile(model)) ? 0 : this.models[model].bytes));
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
      const need = this.state();
      const bytes = need.state === "unsupported" ? 0 : need.models[model].bytes;
      const free = bytes ? await (this.deps.free ?? freeBytes)(this.dir) : 0;
      if (bytes && free < bytes + SPARE_BYTES) throw new NoSpace(bytes, free);
      if (!existsSync(this.exe())) {
        const zip = path.join(this.dir, "program.zip.part");
        await this.download(this.program, zip, job.signal, progress);
        const fresh = `${this.programDir()}.part`;
        await mkdir(fresh, { recursive: true });
        // bsdtar موجود مع ويندوز 10 وبعده ويفك zip. ناخذ اللي نحتاجه بس
        await (this.deps.run ?? execute)(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", zip, "-C", fresh, "Release/whisper-cli.exe", "Release/whisper.dll", "Release/ggml*.dll"], job.signal, TAR_MS);
        await rm(this.programDir(), { recursive: true, force: true });
        await rename(fresh, this.programDir());
        await rm(zip, { force: true });
      }
      if (!existsSync(this.modelFile(model))) {
        const tmp = `${this.modelFile(model)}.part`;
        await this.download(this.models[model], tmp, job.signal, progress);
        await rename(tmp, this.modelFile(model));
      }
      // بعد ما نزل كامل: لو فشل أو انلغى يبقى الأول مستخدم
      job.signal.throwIfAborted();
      await writeFile(this.choiceFile(), model);
      log.info("جُهّز تحويل الصوت إلى نص", { data: { model } });
    } catch (err) {
      if (!job.signal.aborted) {
        log.warn("تعذّر تجهيز تحويل الصوت إلى نص", { err });
        this.error = err instanceof Mismatch || err instanceof NoSpace ? err.message : "لم يكتمل التنزيل. تأكد من الاتصال بالإنترنت والمساحة وأعد المحاولة.";
      }
    } finally {
      this.installing = null;
      this.deps.changed(this.state());
    }
  }

  /** يحذف نموذج ما نستخدمه الحين، ويرجّع مساحته */
  async remove(wanted: unknown): Promise<void> {
    const model = VOICE_MODELS.find((m) => m === wanted);
    if (!model || this.installing || model === this.current() || model === this.using) return;
    await rm(this.modelFile(model), { force: true });
    log.info("حُذف نموذج صوت", { data: { model } });
    this.deps.changed(this.state());
  }

  /** id = التسجيل نفسه: نافذة ثانية ما توقف تسجيل غيرها */
  cancelTranscribe(id: unknown): void {
    if (this.writingId === id) this.writing?.abort();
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

  async transcribe(wav: Buffer, id = ""): Promise<string> {
    if (this.state().state !== "ready") throw new Error("تحويل الصوت إلى نص غير جاهز.");
    checkWav(wav);
    if (this.busy) throw new Error("يوجد تسجيل آخر قيد التحويل الآن. انتظر لحظات.");
    this.busy = true;
    // المستخدم ممكن يبدّل النموذج والتسجيل يتحوّل: ما ينحذف اللي نستخدمه
    const model = (this.using = this.current());
    const job = (this.writing = new AbortController());
    this.writingId = id;
    const file = path.join(this.dir, `${randomUUID()}.wav`);
    try {
      await writeFile(file, wav, { mode: 0o600 });
      // اللغة تلقائية: لغة ثابتة تخلي النموذج يخترع كلاماً لو تكلم المستخدم بالثانية
      const threads = Math.min(8, Math.max(2, os.availableParallelism()));
      const beam = model === "accurate" ? "5" : "1";
      const out = await (this.deps.run ?? execute)(this.exe(), ["-m", this.modelFile(model), "-f", file, "-l", "auto", "-t", String(threads), "-np", "-nt", "-sns", "-bo", beam, "-bs", beam], AbortSignal.any([this.stopped.signal, job.signal]), RUN_MS[model]);
      return cleanTranscript(out);
    } catch (err) {
      // المستخدم ألغى: نص فاضي مو خطأ
      if (job.signal.aborted) return "";
      // محتوى الكلام ما ينكتب في السجل
      log.warn("تعذّر تحويل الصوت إلى نص", { data: { code: String((err as { code?: unknown }).code ?? "failed") } });
      throw new Error("تعذّر تحويل الصوت إلى نص. سجّل مرة أخرى.");
    } finally {
      this.busy = false;
      this.using = null;
      this.writing = null;
      await rm(file, { force: true }).catch(() => {});
    }
  }
}

class Mismatch extends Error {
  constructor() {
    super("الملف الذي نُزّل لا يطابق الأصلي، فحُذف ولم يُشغَّل.");
  }
}

class NoSpace extends Error {
  constructor(need: number, free: number) {
    super(`المساحة لا تكفي: التنزيل ${Math.round(need / 1e6)} ميجابايت والمتاح في القرص ${Math.round(free / 1e6)} ميجابايت. أفرغ مساحة وأعد المحاولة.`);
  }
}
