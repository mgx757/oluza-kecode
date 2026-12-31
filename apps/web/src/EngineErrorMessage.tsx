import { classifyEngineError, ENGINES, type Engine, type EngineErrorKind } from "@seework/shared";
import { OnceButton } from "./TurnStatus";
import { composerText as tx } from "./composerLocale";
import { openAgents } from "./settingsNav";
import { askInAppLogin, canLoginInApp } from "./engineSetupStore";

const messages = {
  model_unavailable: [
    "النموذج المحدد غير متاح حاليًا. اختر نموذجًا آخر وحاول مجددًا.",
    "The selected model is currently unavailable. Choose another model and try again.",
  ],
  model_not_found: [
    "تعذّر العثور على النموذج المحدد. اختر نموذجًا من القائمة وحاول مجددًا.",
    "The selected model could not be found. Choose a model from the list and try again.",
  ],
  authentication_required: [
    "يلزم تسجيل الدخول أو إعداد مفتاح API لهذا المحرّك. تحقّق من طريقة الاتصال في الإعدادات ثم حاول مجددًا.",
    "This engine requires sign-in or an API key. Check its connection settings and try again.",
  ],
  invalid_credentials: [
    "تعذّرت المصادقة. سجّل الدخول مجددًا أو تحقّق من مفتاح API، حسب طريقة الاتصال.",
    "Authentication failed. Sign in again or check your API key, depending on your connection method.",
  ],
  gemini_retired: [
    "أوقفت Google واجهة Gemini CLI للحسابات الشخصية. استخدم Antigravity بالحساب نفسه، أو شغّل Gemini بمفتاح API.",
    "Google no longer supports Gemini CLI for personal accounts. Use Antigravity with the same account, or run Gemini with an API key.",
  ],
  subscription_access_disabled: [
    "حساب Claude المسجّل تابع لمنظمة عطّلت استخدام الاشتراك في Claude. افتح الإعدادات واضغط «تسجيل الدخول بحساب آخر»، أو استخدم مفتاح API.",
    "The signed-in Claude account belongs to an organization that disabled subscription access for Claude. Open Settings and choose “Sign in with another account”, or use an API key.",
  ],
  insufficient_permissions: [
    "الصلاحيات الحالية غير كافية لهذا الطلب. تحقّق من الصلاحيات اللازمة لتنفيذه.",
    "This request requires additional permissions. Check the permissions for this action.",
  ],
  rate_limit: [
    "أُرسلت طلبات كثيرة في وقت قصير. انتظر قليلًا ثم حاول مجددًا.",
    "Too many requests were sent in a short time. Wait a moment and try again.",
  ],
  quota_limit: [
    "بلغت حد الاستخدام المتاح. راجع صفحة الاستهلاك أو حدود خطتك لدى المزوّد.",
    "You’ve reached a usage limit. Check Usage or review your plan limits with the provider.",
  ],
  connection_failed: [
    "تعذّر الاتصال. تحقّق من الاتصال بالشبكة ثم حاول مجددًا.",
    "Couldn’t establish a connection. Check your network connection and try again.",
  ],
  timeout: [
    "انتهت مهلة انتظار الرد. حاول مجددًا.",
    "The request timed out while waiting for a response. Try again.",
  ],
  provider_unavailable: [
    "خدمة المزوّد غير متاحة حاليًا. حاول بعد قليل.",
    "The provider is currently unavailable. Try again in a moment.",
  ],
  startup_failed: [
    "تعذّر تشغيل المحرّك. افتح الإعدادات وأعد فحص المحرّكات قبل المحاولة مجددًا.",
    "The engine couldn’t start. Open Settings and recheck the engines before trying again.",
  ],
  engine_not_ready: [
    "المحرّك غير جاهز حاليًا. تحقّق من حالته في الإعدادات ثم حاول مجددًا.",
    "The engine isn’t ready. Check its status in Settings and try again.",
  ],
  missing_dependency: [
    "المحرّك أو أحد متطلبات تشغيله غير مثبّت. راجع تعليمات التثبيت في الإعدادات ثم أعد الفحص.",
    "The engine or one of its dependencies is missing. Follow the installation instructions in Settings, then recheck.",
  ],
  unsupported_version: [
    "إصدار المحرّك المثبّت غير مدعوم. راجع تعليمات التحديث في الإعدادات ثم أعد الفحص.",
    "The installed engine version is unsupported. Follow the update instructions in Settings, then recheck.",
  ],
  engine_stopped: [
    "توقّف المحرّك بشكل غير متوقع. أرسل رسالة جديدة لتشغيله مجددًا.",
    "The engine stopped unexpectedly. Send a new message to restart it.",
  ],
  policy_blocked: [
    "أوقف SeeWork العملية لأن المحرّك لم يستوفِ ضوابط الأمان المطلوبة.",
    "SeeWork stopped the operation because the engine did not meet the required security constraints.",
  ],
  subagent_blocked: [
    "أوقف SeeWork طلب الوكيل الفرعي لأن حدود صلاحياته غير متحققة.",
    "SeeWork blocked the subagent request because its permission boundaries could not be verified.",
  ],
  plan_policy_blocked: [
    "تعذّر تشغيل المحرّك بالقيود المطلوبة لوضع التخطيط.",
    "The engine couldn’t run with the restrictions required for Plan mode.",
  ],
  managed_auth_blocked: [
    "تعذّر استخدام مفتاح API مع إعدادات Claude الحالية. استخدم تسجيل دخول Claude أو راجع الإعدادات المُدارة.",
    "The current Claude settings prevent API key use. Sign in with Claude or review the managed settings.",
  ],
  unexpected_engine_error: [
    "حدث خطأ غير متوقع في المحرّك. إذا تكرر، راجع سجل التشخيص.",
    "An unexpected engine error occurred. If it happens again, check the diagnostic log.",
  ],
} satisfies Record<EngineErrorKind, [string, string]>;

export function engineErrorText(kind: EngineErrorKind): string {
  return tx(...messages[kind]);
}

/**
 * أخطاء يصلحها المستخدم من إدارة المحرّكات: الرسالة تسمّي المحرّك، ومعها زر «إعداد» يفتح القسم.
 * الأوامر نفسها (التثبيت والدخول) مكانها إدارة المحرّكات، مو المحادثة.
 */
const SETUP_KINDS: Partial<Record<EngineErrorKind, (name: string) => [string, string]>> = {
  authentication_required: (n) => [`${n} يحتاج إلى تسجيل دخول. افتح الإعداد لعرض أمر الدخول، ثم أعد الفحص.`, `${n} needs you to sign in. Open setup for the sign-in command, then check again.`],
  invalid_credentials: (n) => [`تعذّرت مصادقة ${n}. سجّل الدخول من جديد من الإعداد.`, `${n} couldn’t authenticate. Sign in again from setup.`],
  missing_dependency: (n) => [`${n} غير مثبّت على هذا الجهاز. افتح الإعداد لعرض أمر التثبيت.`, `${n} isn’t installed on this computer. Open setup for the install command.`],
  unsupported_version: (n) => [`إصدار ${n} المثبّت غير مدعوم. افتح الإعداد لعرض أمر التحديث.`, `The installed ${n} version isn’t supported. Open setup for the update command.`],
  engine_not_ready: (n) => [`${n} غير جاهز حاليًا. افتح الإعداد لعرض حالته.`, `${n} isn’t ready. Open setup to see its status.`],
  startup_failed: (n) => [`تعذّر تشغيل ${n}. افتح الإعداد وأعد الفحص.`, `${n} couldn’t start. Open setup and check again.`],
};

/** Claude وCodex يسجّلون الدخول من داخل SeeWork: الزر يفتح نفس تأكيد تسجيل الدخول، بدل الإعداد وأمر الطرفية */
const SIGN_IN_KINDS: Partial<Record<EngineErrorKind, (name: string) => [string, string]>> = {
  authentication_required: (n) => [`${n} يحتاج إلى تسجيل دخول. سجّل الدخول من داخل SeeWork، ثم أرسل رسالتك من جديد.`, `${n} needs you to sign in. Sign in from SeeWork, then send your message again.`],
  invalid_credentials: (n) => [`تعذّرت مصادقة ${n}. سجّل الدخول من جديد من داخل SeeWork.`, `${n} couldn’t authenticate. Sign in again from SeeWork.`],
};

export function EngineErrorMessage({ message = "", kind, code, engine, context, inSettings, onRetry }: {
  message?: string;
  /** داخل إدارة المحرّكات نفسها: بدون زر «إعداد» */
  inSettings?: boolean;
  /** زر «إعادة المحاولة»: يكمّل الدور اللي فشل */
  onRetry?: () => void;
  kind?: EngineErrorKind;
  code?: string;
  engine?: Engine;
  context?: string;
}) {
  const category = kind ?? classifyEngineError(message, code) ?? "unexpected_engine_error";
  const info = ENGINES.find((entry) => entry.id === engine);
  const label = info?.toolLabel ?? info?.label;
  const loginEngine = info && !inSettings && canLoginInApp(info.id) ? info.id : undefined;
  const signIn = loginEngine ? SIGN_IN_KINDS[category] : undefined;
  const setup = info && !inSettings && !signIn ? SETUP_KINDS[category] : undefined;
  const text = signIn ?? setup;
  return (
    <div className="engine-error-message">
      <span>{context && `${context} `}{text ? tx(...text(info!.label)) : engineErrorText(category)}</span>
      {signIn && loginEngine && (
        <button type="button" className="engine-setup" onClick={() => askInAppLogin(loginEngine)}>
          {tx("تسجيل الدخول", "Sign in")}
        </button>
      )}
      {setup && (
        <button type="button" className="engine-setup" onClick={() => openAgents()}>
          {tx("إعداد", "Set up")}
        </button>
      )}
      {onRetry && <OnceButton onClick={onRetry}>{tx("إعادة المحاولة", "Try again")}</OnceButton>}
      <details className="engine-error-details">
        <summary>{tx("التفاصيل", "Technical details")}</summary>
        {/* Details use fixed labels only. Engine output can contain secret values in arbitrary formats. */}
        <code dir="ltr">{label && `${label} · `}{category.toUpperCase()}</code>
      </details>
    </div>
  );
}
