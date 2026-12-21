import type { ClaudeAuthInfo, Engine, EngineStatus, GitStatus, ServerEvent } from "@kecode/shared";
import { ENGINES } from "@kecode/shared";
import { NO_KEY_MESSAGE, type ClaudeAuth } from "./claudeAuth.js";
import type { CustomAcpAgents } from "./engines/acp-custom.js";
import { gitProblem } from "./engines/check.js";
import { scope } from "./log.js";
import { markEngineFailure } from "./session.js";

const checkLog = scope("check");

export type EnginesEvent = Extract<ServerEvent, { type: "engines-status" }>;

/** رسالة «يحتاج مفتاح API» في فحص المحرّكات */
const NEEDS_KEY_MESSAGE = "Kecode يتصل بـ Claude بمفتاح API. أدخل المفتاح من الإعدادات.";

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

export interface EngineChecksDeps {
  checkEngines: () => Promise<EngineStatus[]>;
  checkGit: () => Promise<GitStatus>;
  checkCustomEngine: (engine: Engine) => Promise<EngineStatus | null>;
  auth: ClaudeAuth;
  /** إعداد Claude مع الحساب المسجّل (للبث)؛ بدون الحساب لو ما انمرر */
  authInfo?: () => ClaudeAuthInfo;
  agents: CustomAcpAgents;
  broadcast: (event: ServerEvent) => void;
}

/** حالة فحص المحرّكات (النتيجة، الفحص الجاري، ومن رفض التشغيل بسبب الدخول) بدل متغيرات مشتركة في الخادم */
export class EngineChecks {
  // نفحص المحرّكات مرة عند التشغيل ونحفظ النتيجة؛ أي طلب فحص أثناء فحص جارٍ يشارك نفس الوعد
  enginesEvent: Extract<ServerEvent, { type: "engines-status" }> | null = null;
  inflight: Promise<Extract<ServerEvent, { type: "engines-status" }>> | null = null;
  /** نتيجة الفحص الخام؛ حالة Claude تنحسب منها حسب طريقة الاتصال، وتتحدّث لما يتغيّر المفتاح أو الطريقة بدون فحص جديد */
  rawStatuses: EngineStatus[] = [];
  /** محرّكات رفضت التشغيل لأنها تحتاج دخول بعد آخر فحص؛ إعادة الفحص تمسحها (المستخدم سجّل دخول وضغط إعادة الفحص) */
  readonly loginFailures = new Map<Engine, string>();
  readonly withLoginFailures = (statuses: EngineStatus[]) =>
    statuses.map((s) => (s.state === "ready" && this.loginFailures.has(s.engine) ? { ...s, state: "needs-login" as const, message: this.loginFailures.get(s.engine) } : s));
  readonly markNeedsLogin = (engine: Engine, message: string) => {
    if (this.loginFailures.get(engine) === message) return;
    this.loginFailures.set(engine, message);
    checkLog.warn("المحرّك يحتاج تسجيل دخول؛ حالته «يحتاج تسجيل دخول» لين إعادة الفحص", { engine });
    if (!this.enginesEvent) return;
    this.enginesEvent = { ...this.enginesEvent, statuses: this.withLoginFailures(applyClaudeAuth(this.rawStatuses, this.deps.auth)) };
    this.deps.broadcast(this.enginesEvent);
  };
  // git يُفحص مع المحرّكات: بدونه نسخ الجلسات تتعطل وتشتغل الجلسات مباشرة في المجلد
  readonly runEngineCheck = () =>
    (this.inflight ??= Promise.all([this.deps.checkEngines(), this.deps.checkGit()])
      .then(([statuses, git]) => {
        this.rawStatuses = statuses;
        this.loginFailures.clear();
        return (this.enginesEvent = { type: "engines-status", statuses: applyClaudeAuth(statuses, this.deps.auth), checkedAt: Date.now(), git });
      })
      .finally(() => (this.inflight = null)));
  /** المفتاح أو الطريقة تغيّروا: نعيد حساب حالة Claude ونبثها */
  readonly refreshClaudeStatus = () => {
    this.deps.broadcast({ type: "claude-auth", info: this.deps.authInfo?.() ?? this.deps.auth.info() });
    if (!this.enginesEvent) return;
    this.enginesEvent = { ...this.enginesEvent, statuses: this.withLoginFailures(applyClaudeAuth(this.rawStatuses, this.deps.auth)) };
    this.deps.broadcast(this.enginesEvent);
  };
  /** يشيل حالة محرّك من نتيجة الفحص (وكيل مضاف انحذف أو ينفحص من جديد) ويبثها */
  readonly dropStatus = (engine: Engine) => {
    this.rawStatuses = this.rawStatuses.filter((s) => s.engine !== engine);
    this.loginFailures.delete(engine);
    if (!this.enginesEvent) return;
    this.enginesEvent = { ...this.enginesEvent, statuses: this.withLoginFailures(applyClaudeAuth(this.rawStatuses, this.deps.auth)) };
    this.deps.broadcast(this.enginesEvent);
  };
  /** وكيل مضاف انضاف أو تعدّل: «جاري الفحص» له، ثم فحصه وحده (بدون إعادة فحص كل المحرّكات) */
  readonly recheckCustom = async (engine: Engine) => {
    this.dropStatus(engine);
    // فحص كامل شغّال بدأ قبل التعديل: ننتظره حتى ما تغطي نتيجته القديمة على هذا الفحص
    await (this.inflight ?? this.initialCheck).catch(() => null);
    const status = await this.deps.checkCustomEngine(engine).catch((err: unknown) => ({ engine, state: "error" as const, message: (err as Error).message }));
    if (!status || !this.deps.agents.list().some((a) => a.id === engine)) return;
    this.rawStatuses = [...this.rawStatuses.filter((s) => s.engine !== engine), status];
    if (!this.enginesEvent) return;
    this.enginesEvent = { ...this.enginesEvent, statuses: this.withLoginFailures(applyClaudeAuth(this.rawStatuses, this.deps.auth)) };
    this.deps.broadcast(this.enginesEvent);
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
    const status = this.enginesEvent?.statuses.find((x) => x.engine === engine);
    // وكيل ACP مضاف ما له أمر تثبيت ولا دخول معروف: رسالة الفحص نفسها تشرح
    if (status?.state === "not-installed") throw markEngineFailure(new Error(status.installCommand ? `المحرّك غير مثبّت على هذا الجهاز. ثبّته من الطرفية بالأمر: ${status.installCommand} ثم اضغط «إعادة الفحص».` : `${status.message ?? "أمر المحرّك غير موجود."} ثم اضغط «إعادة الفحص».`));
    // «claude auth login» في طرفية عادية يسجّل في ~/.claude مو في مجلد Kecode، فما نعرض الأمر
    if (status?.state === "needs-login" && ENGINES.find((e) => e.id === engine)?.caps.ownLogin) throw markEngineFailure(new Error("المحرّك يحتاج تسجيل دخول. سجّل الدخول من إعدادات Kecode ثم أرسل رسالتك من جديد؛ دخوله هنا مستقل عن الطرفية وClaude Desktop."));
    if (status?.state === "needs-login") throw markEngineFailure(new Error(status.loginCommand ? `المحرّك يحتاج تسجيل دخول. شغّل في الطرفية: ${status.loginCommand} ثم اضغط «إعادة الفحص».` : "المحرّك يحتاج تسجيل دخول. سجّل الدخول بطريقة الوكيل نفسه من الطرفية ثم اضغط «إعادة الفحص»."));
    // Claude بطريقة المفتاح: الحالة محسوبة من المفتاح نفسه (ما تنتظر الفحص)
    if (engine === "claude-code" && this.deps.auth.info().mode === "apiKey" && !this.deps.auth.info().keySaved) throw markEngineFailure(new Error(NO_KEY_MESSAGE));
    if (status?.state === "unsupported") throw markEngineFailure(new Error(`${status.message ?? "إصدار المحرّك غير مدعوم."} حدّثه من الطرفية بالأمر: ${status.installCommand} ثم اضغط «إعادة الفحص».`));
    // محرّك بروتوكوله تجريبي (Codex): ما يبدأ إلا لما الفحص يقول جاهز
    const info = ENGINES.find((e) => e.id === engine);
    if (info?.requiresReady && status?.state !== "ready") throw markEngineFailure(new Error(`${info.label} غير جاهز بعد (${status?.message ?? "ما اكتمل فحصه"}). افتح قائمة المحرّك واضغط «إعادة الفحص».`));
    return info;
  };
}
