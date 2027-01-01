import type { ClaudeAuthInfo, Engine, EngineErrorKind, EngineStatus, GitStatus, ServerEvent } from "@seework/shared";
import { engineCaps, ENGINES } from "@seework/shared";
import { NO_KEY_MESSAGE, type ClaudeAuth } from "./claudeAuth.js";
import { codexAuthMode } from "./codexAuth.js";
import type { CustomAcpAgents } from "./engines/acp-custom.js";
import { gitProblem } from "./engines/check.js";
import { isSignInError, type Verdict } from "./engineWatch.js";
import { scope } from "./log.js";
import { markEngineFailure } from "./session.js";

const checkLog = scope("check");

export type EnginesEvent = Extract<ServerEvent, { type: "engines-status" }>;

/** رسالة «يحتاج مفتاح API» في فحص المحرّكات */
const NEEDS_KEY_MESSAGE = "SeeWork يتصل بـ Claude بمفتاح API. أدخل المفتاح من الإعدادات.";

/**
 * حالة Claude حسب طريقة الاتصال. بالمفتاح: SDK يشغّل نسخة Claude المرفقة معه، فتثبيت أداة Claude Code وتسجيل
 * دخولها ما يهمّون، والجاهزية = المفتاح محفوظ. بتسجيل الدخول: نفس الفحص الحالي للأداة.
 */
export function applyClaudeAuth(statuses: EngineStatus[], auth: Pick<ClaudeAuth, "info">): EngineStatus[] {
  const { mode, keySaved } = auth.info();
  return statuses.map((s) => {
    if (s.engine !== "claude-code") return s;
    if (mode === "claudeLogin") return { ...s, auth: mode };
    return keySaved ? { engine: s.engine, state: "ready", auth: mode } : { engine: s.engine, state: "needs-api-key", auth: mode, message: NEEDS_KEY_MESSAGE };
  });
}

/** Claude بطريقة المفتاح: المفتاح ما يروح إلا لـ api.anthropic.com. إعدادات مُدارة بعنوان ثاني (أو ما قدرنا نقرأها) = ما يبدأ */
export async function requireSafeEndpoint(auth: Pick<ClaudeAuth, "endpointProblem">, engine: Engine, dir: string): Promise<void> {
  if (engine !== "claude-code") return;
  const problem = await auth.endpointProblem(dir);
  if (problem) throw markEngineFailure(new Error(problem));
}

/** يطلع في بطاقة المحرّك والتنبيه لما ينلغى دخوله وهو يقول «متصل» */
export const SIGNED_OUT_MESSAGE = "سُجّل خروج هذا المحرّك أو انتهى دخوله. سجّل الدخول من جديد.";

export interface EngineChecksDeps {
  /** يسأل المحرّك فعلياً هل دخوله يشتغل. بدونه إعادة الفحص تصدّق الأداة */
  verify?: (engine: Engine) => Promise<Verdict>;
  checkEngines: () => Promise<EngineStatus[]>;
  checkGit: () => Promise<GitStatus>;
  checkCustomEngine: (engine: Engine) => Promise<EngineStatus | null>;
  /** يعيد فحص محرّك ما رد في وقته، بمهلة أطول؛ بدونه يبقى التأخير خطأ لين إعادة الفحص */
  recheckEngine?: (engine: Engine) => Promise<EngineStatus | null>;
  auth: ClaudeAuth;
  /** إعداد Claude مع الحساب المسجّل (للبث)؛ بدون الحساب لو ما انمرر */
  authInfo?: () => ClaudeAuthInfo;
  agents: CustomAcpAgents;
  /** حالة محرّك HUOM الحين */
  ownEngine?: () => EngineStatus;
  broadcast: (event: ServerEvent) => void;
}

/** حالة فحص المحرّكات (النتيجة، الفحص الجاري، ومن رفض التشغيل بسبب الدخول) بدل متغيرات مشتركة في الخادم */
export class EngineChecks {
  // نفحص المحرّكات مرة عند التشغيل ونحفظ النتيجة؛ أي طلب فحص أثناء فحص جارٍ يشارك نفس الوعد
  enginesEvent: Extract<ServerEvent, { type: "engines-status" }> | null = null;
  inflight: Promise<Extract<ServerEvent, { type: "engines-status" }>> | null = null;
  /** نتيجة الفحص الخام؛ حالة Claude تنحسب منها حسب طريقة الاتصال، وتتحدّث لما يتغيّر المفتاح أو الطريقة بدون فحص جديد */
  rawStatuses: EngineStatus[] = [];
  /** محرّكات رفضت التشغيل لأنها تحتاج دخول؛ تنمسح بدخول جديد، أو دور ناجح، أو إعادة فحص تتحقق فعلياً */
  readonly loginFailures = new Map<Engine, string>();
  /** آخر مشكلة لكل محرّك من محادثة حقيقية */
  private readonly issues = new Map<Engine, { kind: EngineErrorKind; at: number }>();
  /** آخر مرة رد المحرّك فعلياً */
  private readonly proven = new Map<Engine, number>();
  readonly provenRecently = (engine: Engine, ms = 30 * 60_000) => Date.now() - (this.proven.get(engine) ?? 0) < ms;
  readonly withLoginFailures = (statuses: EngineStatus[]): EngineStatus[] =>
    statuses.map((s) => {
      const failed = this.loginFailures.has(s.engine);
      const issue = this.issues.get(s.engine);
      if (s.state === "ready" && failed) return { ...s, state: "needs-login" as const, message: this.loginFailures.get(s.engine), signedOut: true as const };
      // الأداة نفسها قالت «مو مسجّل» بعد ما كانت تشتغل في هذا التشغيل
      if (s.state === "needs-login" && (failed || this.wasReady.has(s.engine))) return { ...s, signedOut: true as const };
      return s.state === "ready" && issue ? { ...s, issue } : s;
    });
  /** حالات الفحص ومعها محرّك HUOM: ما له أداة تنفحص، فحالته من نماذجه */
  private shown(statuses: EngineStatus[]): EngineStatus[] {
    const own = this.deps.ownEngine?.();
    return own ? this.withLoginFailures([...statuses.filter((s) => s.engine !== own.engine), own]) : this.withLoginFailures(statuses);
  }
  /** تغيّرت نماذج محرّك HUOM */
  readonly ownChanged = () => this.publish();
  private readonly wasReady = new Set<Engine>();
  private publish(): void {
    for (const s of this.rawStatuses) if (s.state === "ready") this.wasReady.add(s.engine);
    if (!this.enginesEvent) return;
    this.enginesEvent = { ...this.enginesEvent, statuses: this.shown(applyClaudeAuth(this.rawStatuses, this.deps.auth)) };
    this.deps.broadcast(this.enginesEvent);
  }

  /** فشل محرّك في محادثة: نشخّصه ونحدّث حالته بدون ما ينتظر أحد يفتح الإعدادات */
  readonly noteFailure = (engine: Engine, kind: EngineErrorKind | undefined) => {
    if (!kind) return;
    // OpenCode: الخطأ غالباً عن مفتاح نموذج واحد، والنماذج المجانية تبقى تشتغل. Claude بمفتاح API: المفتاح من الإعدادات
    if (kind === "invalid_credentials" && engineCaps(engine).subscriptionKey) return;
    // محرّك HUOM: المفتاح حق مزوّد واحد، وما له دخول ولا أداة ينعاد فحصها
    if (ENGINES.find((e) => e.id === engine)?.builtIn && (isSignInError(kind) || kind === "startup_failed" || kind === "engine_stopped")) return;
    if (engine === "codex" && isSignInError(kind) && codexAuthMode() === "apiKey") return;
    if (isSignInError(kind)) return engine === "claude-code" && this.deps.auth.info().mode !== "claudeLogin" ? undefined : this.markNeedsLogin(engine, SIGNED_OUT_MESSAGE);
    if (kind === "missing_dependency" || kind === "unsupported_version" || kind === "startup_failed" || kind === "engine_stopped") return void this.recheckOne(engine);
    if (kind !== "quota_limit" && kind !== "rate_limit" && kind !== "connection_failed" && kind !== "provider_unavailable") return;
    this.issues.set(engine, { kind, at: Date.now() });
    this.publish();
  };

  /** المحرّك رد: أي حالة قديمة انتهت */
  readonly noteSuccess = (engine: Engine) => {
    this.proven.set(engine, Date.now());
    const changed = this.loginFailures.delete(engine);
    if (this.issues.delete(engine) || changed) this.publish();
  };

  /** دخول جديد: ننسى الفشل القديم */
  readonly signedIn = (engine: Engine) => void this.loginFailures.delete(engine);

  /** المستخدم سجّل خروجه بنفسه من SeeWork: ما نطلّع له تنبيه */
  readonly signedOutByUser = (engine: Engine) => {
    this.loginFailures.delete(engine);
    this.wasReady.delete(engine);
  };

  /** يعيد فحص محرّك واحد ويبث نتيجته */
  readonly recheckOne = async (engine: Engine): Promise<void> => {
    const recheck = this.deps.recheckEngine;
    if (!recheck) return;
    await (this.inflight ?? this.initialCheck).catch(() => null);
    const status = await recheck(engine).catch((err: unknown) => {
      checkLog.warn("تعذّرت إعادة فحص المحرّك", { engine, err });
      return null;
    });
    if (!status || !this.rawStatuses.some((s) => s.engine === engine)) return;
    this.rawStatuses = this.rawStatuses.map((s) => (s.engine === engine ? status : s));
    this.publish();
  };

  /** يسأل المحرّك نفسه: «متصل» من الأداة ما تكفي */
  readonly verifyOne = async (engine: Engine, trustUnknown = false): Promise<void> => {
    const verdict = await this.deps.verify?.(engine).catch(() => "unknown" as const);
    if (verdict === "ok") return this.noteSuccess(engine);
    if (verdict === "signed-out") return this.noteFailure(engine, "invalid_credentials");
    if (trustUnknown && this.loginFailures.delete(engine)) this.publish();
  };

  readonly markNeedsLogin = (engine: Engine, message: string) => {
    if (this.loginFailures.get(engine) === message) return;
    this.loginFailures.set(engine, message);
    this.proven.delete(engine);
    checkLog.warn("يحتاج المحرّك إلى تسجيل دخول؛ حالته «يحتاج تسجيل دخول» حتى دخول جديد", { engine });
    this.publish();
  };
  // git يُفحص مع المحرّكات: بدونه نسخ الجلسات تتعطل وتشتغل الجلسات مباشرة في المجلد
  readonly runEngineCheck = () =>
    (this.inflight ??= Promise.all([this.deps.checkEngines(), this.deps.checkGit()])
      .then(([checked, git]) => {
        const statuses = checked.map((s) => this.keepLastReady(s));
        this.rawStatuses = statuses;
        // اللي انلغى دخوله تقول أداته «متصل»: نبقيه لين نتحقق منه فعلياً بعد الرد. بدون تحقق نصدّق الأداة
        if (this.deps.verify) for (const engine of this.loginFailures.keys()) void this.verifyOne(engine, true);
        else this.loginFailures.clear();
        for (const s of statuses) if (s.state === "ready") this.wasReady.add(s.engine);
        for (const s of statuses) if (s.slow) void this.recheckSlow(s.engine);
        return (this.enginesEvent = { type: "engines-status", statuses: this.shown(applyClaudeAuth(statuses, this.deps.auth)), checkedAt: Date.now(), git });
      })
      .finally(() => (this.inflight = null)));
  /** محرّك كان جاهز وفحصه الجديد ما رد في وقته: يبقى جاهز لين تطلع نتيجة إعادة الفحص. اللي رفض التشغيل بسبب الدخول ما نعتمد جاهزيته القديمة */
  private keepLastReady(s: EngineStatus): EngineStatus {
    if (!s.slow || !this.deps.recheckEngine || this.loginFailures.has(s.engine)) return s;
    const last = this.rawStatuses.find((x) => x.engine === s.engine);
    return last?.state === "ready" ? { ...last, slow: true } : s;
  }
  private readonly rechecks = new Map<Engine, Promise<void>>();
  /** يعيد فحص محرّك ما رد في وقته، بمهلة أطول وبدون ما يأخر بقية المحرّكات، ويبث النتيجة. الطلبات المتزامنة تشارك نفس الإعادة */
  readonly recheckSlow = (engine: Engine): Promise<void> => {
    const running = this.rechecks.get(engine);
    if (running) return running;
    const recheck = this.deps.recheckEngine;
    if (!recheck) return Promise.resolve();
    const run = (async () => {
      const status = await recheck(engine).catch((err: unknown) => {
        checkLog.warn("تعذّرت إعادة فحص المحرّك", { engine, err });
        return null;
      });
      // فحص كامل أحدث جاب نتيجة، أو المحرّك انحذف: نتيجتنا قديمة
      if (!status || !this.rawStatuses.some((s) => s.engine === engine && s.slow)) return;
      // ما رد حتى بالمهلة الطويلة: هذي مو زحمة عابرة، فما نعتمد جاهزيته القديمة
      this.rawStatuses = this.rawStatuses.map((s) => (s.engine === engine ? status : s));
      if (!this.enginesEvent) return;
      this.enginesEvent = { ...this.enginesEvent, statuses: this.shown(applyClaudeAuth(this.rawStatuses, this.deps.auth)) };
      this.deps.broadcast(this.enginesEvent);
    })().finally(() => this.rechecks.delete(engine));
    this.rechecks.set(engine, run);
    return run;
  };
  /** المفتاح أو الطريقة تغيّروا: نعيد حساب حالة Claude ونبثها */
  readonly refreshClaudeStatus = () => {
    this.deps.broadcast({ type: "claude-auth", info: this.deps.authInfo?.() ?? this.deps.auth.info() });
    this.publish();
  };
  /** يشيل حالة محرّك من نتيجة الفحص (وكيل مضاف انحذف أو ينفحص من جديد) ويبثها */
  readonly dropStatus = (engine: Engine) => {
    this.rawStatuses = this.rawStatuses.filter((s) => s.engine !== engine);
    this.loginFailures.delete(engine);
    this.publish();
  };
  /** وكيل مضاف انضاف أو تعدّل: «جاري الفحص» له، ثم فحصه وحده (بدون إعادة فحص كل المحرّكات) */
  readonly recheckCustom = async (engine: Engine) => {
    this.dropStatus(engine);
    // فحص كامل شغّال بدأ قبل التعديل: ننتظره حتى ما تغطي نتيجته القديمة على هذا الفحص
    await (this.inflight ?? this.initialCheck).catch(() => null);
    const status = await this.deps.checkCustomEngine(engine).catch((err: unknown) => ({ engine, state: "error" as const, message: (err as Error).message }));
    if (!status || !this.deps.agents.list().some((a) => a.id === engine)) return;
    this.rawStatuses = [...this.rawStatuses.filter((s) => s.engine !== engine), status];
    this.publish();
  };
  readonly currentGitProblem = async () => {
    await this.initialCheck;
    return gitProblem(this.enginesEvent?.git) ?? (this.enginesEvent ? undefined : "تعذّر فحص git.");
  };
  readonly initialCheck: Promise<EnginesEvent | null>;

  constructor(private readonly deps: EngineChecksDeps) {
    this.initialCheck = this.runEngineCheck().catch((err) => {
      checkLog.error("فشل فحص المحرّكات عند التشغيل", { err });
      return null;
    });
  }

  readonly checkEngineReady = async (engine: Engine) => {
    // نمنع البدء برسالة واضحة إذا ثبت أن المحرّك غير جاهز؛ غير معروف/خطأ في الفحص لا يمنع
    await this.initialCheck;
    const info = ENGINES.find((e) => e.id === engine);
    const current = () => this.enginesEvent?.statuses.find((x) => x.engine === engine);
    let status = current();
    // الفحص تأخر وما عندنا نتيجة سابقة: ننتظر إعادته بدل ما نرفض جلسة على محرّك سليم
    if (info?.requiresReady && status?.slow && status.state !== "ready") {
      await this.recheckSlow(engine);
      status = current();
    }
    // وكيل ACP مضاف ما له أمر تثبيت ولا دخول معروف: رسالة الفحص نفسها تشرح
    if (status?.state === "not-installed") throw markEngineFailure(new Error(status.installCommand ? `المحرّك غير مثبّت على هذا الجهاز. ثبّته من الطرفية بالأمر: ${status.installCommand} ثم اضغط «إعادة الفحص».` : `${status.message ?? "أمر المحرّك غير موجود."} ثم اضغط «إعادة الفحص».`));
    // «claude auth login» في طرفية عادية يسجّل في ~/.claude مو في مجلد SeeWork، فما نعرض الأمر
    if (status?.state === "needs-login" && ENGINES.find((e) => e.id === engine)?.caps.ownLogin) throw markEngineFailure(new Error("يحتاج المحرّك إلى تسجيل دخول. سجّل الدخول من إعدادات SeeWork ثم أرسل رسالتك من جديد؛ دخوله هنا مستقل عن الطرفية وClaude Desktop."));
    if (status?.state === "needs-login") throw markEngineFailure(new Error(status.loginCommand ? `يحتاج المحرّك إلى تسجيل دخول. شغّل في الطرفية: ${status.loginCommand} ثم اضغط «إعادة الفحص».` : "يحتاج المحرّك إلى تسجيل دخول. سجّل الدخول بطريقة الوكيل نفسه من الطرفية ثم اضغط «إعادة الفحص»."));
    // Claude بطريقة المفتاح: الحالة محسوبة من المفتاح نفسه (ما تنتظر الفحص)
    if (engine === "claude-code" && this.deps.auth.info().mode === "apiKey" && !this.deps.auth.info().keySaved) throw markEngineFailure(new Error(NO_KEY_MESSAGE));
    if (status?.state === "unsupported") throw markEngineFailure(new Error(`${status.message ?? "إصدار المحرّك غير مدعوم."} حدّثه من الطرفية بالأمر: ${status.installCommand} ثم اضغط «إعادة الفحص».`));
    // محرّك بروتوكوله تجريبي (Codex): ما يبدأ إلا لما الفحص يقول جاهز
    if (info?.requiresReady && status?.state !== "ready") throw markEngineFailure(new Error(`${info.label} غير جاهز بعد (${status?.message ?? "لم يكتمل فحصه"}). افتح قائمة المحرّك واضغط «إعادة الفحص».`));
    return info;
  };
}
