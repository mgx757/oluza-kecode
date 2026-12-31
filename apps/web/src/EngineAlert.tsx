import { ENGINES, type EngineErrorKind, type EngineStatus } from "@seework/shared";
import { composerText as tx } from "./composerLocale";
import { askInAppLogin, canLoginInApp } from "./engineSetupStore";
import { openAgents } from "./settingsNav";

/** مشكلة المحرّك بجملة قصيرة، للشريط والجرس وبطاقة المحرّك. null = ما فيه شي يستاهل تنبيه */
export function engineTrouble(s: EngineStatus | undefined): string | null {
  if (!s) return null;
  const name = ENGINES.find((e) => e.id === s.engine)?.label ?? s.engine;
  if (s.signedOut) return tx(`سُجّل خروج ${name}. سجّل الدخول لكي يرد.`, `${name} was signed out. Sign in so it can reply.`);
  return s.issue ? issueText(name, s.issue.kind) : null;
}

function issueText(name: string, kind: EngineErrorKind): string | null {
  switch (kind) {
    case "quota_limit":
      return tx(`وصل ${name} إلى حد الاستهلاك في خطتك. استخدم محرّكاً آخر حتى يتجدد.`, `${name} reached your plan's usage limit. Use another engine until it resets.`);
    case "rate_limit":
      return tx(`${name} يستقبل طلبات كثيرة الآن. انتظر دقيقة وحاول.`, `${name} is getting too many requests. Wait a minute and try again.`);
    case "connection_failed":
      return tx(`تعذّر على ${name} الاتصال بخدمته. تأكد من الاتصال بالإنترنت.`, `${name} couldn't reach its service. Check your internet connection.`);
    case "provider_unavailable":
      return tx(`خدمة ${name} معطّلة الآن، والمشكلة ليست من جهازك.`, `The ${name} service is down right now. It isn't your computer.`);
    default:
      return null;
  }
}

/** يفتح حل المشكلة: تسجيل الدخول من داخل SeeWork، أو إدارة المحرّكات */
export function fixEngine(engine: EngineStatus["engine"]): void {
  if (canLoginInApp(engine)) askInAppLogin(engine);
  else openAgents();
}

/** فوق صندوق الرسالة: يطلع أول ما تعرف المراقبة إن دخول محرّك المحادثة انلغى، قبل ما ترسل */
export function EngineAlert({ status }: { status: EngineStatus | undefined }) {
  if (!status?.signedOut) return null;
  return (
    <section className="queue packages-card engine-alert" role="status">
      <p>{engineTrouble(status)}</p>
      <button type="button" className="btn small primary" onClick={() => fixEngine(status.engine)}>
        {canLoginInApp(status.engine) ? tx("تسجيل الدخول", "Sign in") : tx("إعداد", "Set up")}
      </button>
    </section>
  );
}
