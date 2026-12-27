import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { classifyEngineError, type Engine, type EngineErrorKind } from "@seework/shared";
import { claudeConfigDir } from "./claudeConfig.js";
import { scope } from "./log.js";
import { codexDir } from "./toolkit.js";

/**
 * مراقبة المحرّكات: تعرف إن المحرّك تعطّل قبل ما المستخدم يكتشفها من رسالة ما انردّ عليها.
 * فحص الجاهزية العادي يسأل الأداة «فيه تسجيل دخول محفوظ؟»، وهذا يبقى «نعم» حتى لو انلغى الدخول من حساب المستخدم
 * على الموقع. فالمراقبة تعتمد على ثلاث علامات:
 * - خطأ حقيقي من محادثة (EngineChecks.noteFailure).
 * - ملف الدخول تغيّر أو اختفى. نقرأ وقت التعديل والحجم بس، ما نفتح الملف أبداً.
 * - سؤال المحرّك عن حدود الخطة (بدون رسالة ولا استهلاك): يفشل بخطأ دخول لو الحساب ما عاد يشتغل.
 */
const log = scope("check");

const home = (...p: string[]) => path.join(os.homedir(), ...p);
const SIGN_IN_FILES: Partial<Record<Engine, () => string>> = {
  "claude-code": () => path.join(claudeConfigDir(), ".credentials.json"),
  codex: () => path.join(codexDir(), "auth.json"),
  gemini: () => home(".gemini", "oauth_creds.json"),
};

/** بصمة ملف الدخول (وقته وحجمه)؛ "none" = ما فيه ملف، وundefined = ما نعرف مكانه لهذا المحرّك */
export async function signInStamp(engine: Engine): Promise<string | undefined> {
  const file = SIGN_IN_FILES[engine]?.();
  if (!file) return undefined;
  try {
    const s = await stat(file);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return "none";
  }
}

export type Verdict = "ok" | "signed-out" | "unknown";

/** أخطاء تعني إن الدخول نفسه ما عاد يشتغل */
export const isSignInError = (kind: EngineErrorKind | undefined) => kind === "authentication_required" || kind === "invalid_credentials";
export const verdictOf = (err: unknown): Verdict => (isSignInError(classifyEngineError(err instanceof Error ? err.message : String(err))) ? "signed-out" : "unknown");

export interface EngineWatchDeps {
  engines: () => Engine[];
  /** المحرّكات اللي تقول جاهزة الحين */
  ready: (engine: Engine) => boolean;
  /** يشتغل أو رد قريب، فما يحتاج سؤال */
  provenRecently: (engine: Engine) => boolean;
  stamp: (engine: Engine) => Promise<string | undefined>;
  /** ملف الدخول تغيّر: يعيد فحص المحرّك وحده */
  changed: (engine: Engine) => Promise<void>;
  verify: (engine: Engine) => Promise<void>;
}

const POLL_MS = 10_000;
const FIRST_VERIFY_MS = 20_000;
const VERIFY_MS = 30 * 60_000;

export class EngineWatch {
  private readonly stamps = new Map<Engine, string | undefined>();
  private readonly timers: NodeJS.Timeout[] = [];
  private polling = false;
  private verifying = false;

  constructor(private readonly deps: EngineWatchDeps) {}

  start(): void {
    void this.poll();
    this.timers.push(setInterval(() => void this.poll(), POLL_MS), setTimeout(() => void this.verifyAll(), FIRST_VERIFY_MS), setInterval(() => void this.verifyAll(), VERIFY_MS));
    for (const t of this.timers) t.unref();
  }

  stop(): void {
    for (const t of this.timers.splice(0)) clearTimeout(t);
  }

  async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      for (const engine of this.deps.engines()) {
        const now = await this.deps.stamp(engine);
        const known = this.stamps.has(engine);
        const before = this.stamps.get(engine);
        this.stamps.set(engine, now);
        if (!known || before === now) continue;
        // المحرّك يجدّد ملفه بنفسه وهو يشتغل: هذا مو تغيير من المستخدم
        if (now !== "none" && before !== "none" && this.deps.provenRecently(engine)) continue;
        log.info("ملف دخول المحرّك تغيّر؛ نعيد فحصه", { data: { engine, signedOut: now === "none" } });
        await this.deps.changed(engine);
        if (now !== "none") await this.deps.verify(engine);
      }
    } catch (err) {
      log.warn("تعذّرت متابعة المحرّكات", { err });
    } finally {
      this.polling = false;
    }
  }

  /** واحد بعد الثاني: كل سؤال يشغّل عملية المحرّك لحظات */
  async verifyAll(): Promise<void> {
    if (this.verifying) return;
    this.verifying = true;
    try {
      for (const engine of this.deps.engines()) if (this.deps.ready(engine) && !this.deps.provenRecently(engine)) await this.deps.verify(engine);
    } catch (err) {
      log.warn("تعذّر التحقق من دخول المحرّكات", { err });
    } finally {
      this.verifying = false;
    }
  }
}
