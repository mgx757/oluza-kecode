import { useEffect, useState, type ReactNode } from "react";
import { classifyEngineError, type EngineErrorKind } from "@seework/shared";
import { composerText as tx } from "./composerLocale";
import { useNow } from "./ticker";
import { elapsedSince, formatElapsed } from "./turnTimer";
import type { FeedItem } from "./useServer";

/** رسالة عادية للوكيل: تمر بنفس الموافقات والفحوص، وتبقى ظاهرة في المحادثة */
export const continuePrompt = () => tx("أكمل من حيث توقفت.", "Continue from where you left off.");

/** أخطاء ممكن تنحل بإعادة المحاولة. الدخول والاشتراك والتثبيت لها أزرارها، وإعادتها ما تفيد */
const RETRYABLE: ReadonlySet<EngineErrorKind> = new Set<EngineErrorKind>([
  "connection_failed", "timeout", "provider_unavailable", "rate_limit", "engine_stopped", "unexpected_engine_error",
]);

/** مفتاح الخطأ اللي يطلع تحته زر «إعادة المحاولة»: آخر خطأ محرّك بعد آخر رسالة للمستخدم، وما جاء بعده رد */
export function retryableError(feed: FeedItem[]): string | null {
  for (let i = feed.length - 1; i >= 0; i--) {
    const it = feed[i]!;
    if (it.kind === "user" || it.kind === "assistant") return null;
    if (it.kind !== "error" || !it.engineFailure) continue;
    if (!RETRYABLE.has(classifyEngineError(it.text, it.errorCode) ?? "unexpected_engine_error")) return null;
    return feed.slice(0, i).some((x) => x.kind === "user") ? it.key : null;
  }
  return null;
}

/** زر يرسل مرة وحدة، ويرجع يشتغل بعد ثواني لو الخادم رفض الطلب */
export function OnceButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (!sent) return;
    const t = setTimeout(() => setSent(false), 3000);
    return () => clearTimeout(t);
  }, [sent]);
  return (
    <button type="button" className="engine-setup" disabled={sent} onClick={() => { setSent(true); onClick(); }}>
      {children}
    </button>
  );
}

/** الشبكة منقطعة والإكمال مجدول: عدّ تنازلي وزر يجرّب الحين */
export function NetworkRetry({ at, onRetry }: { at: number; onRetry?: () => void }) {
  const now = useNow(1000);
  return (
    <>
      {/* العدّاد يتغيّر كل ثانية: ما نخلي قارئ الشاشة يقراه كل مرة */}
      <span aria-live="off">
        {tx("المحاولة التالية بعد", "Next try in")} <bdi className="mono" dir="ltr">{formatElapsed(elapsedSince(now, at))}</bdi>
      </span>
      {onRetry && <OnceButton onClick={onRetry}>{tx("حاول الآن", "Try now")}</OnceButton>}
    </>
  );
}

/** ما وصل شي من الدور لفترة: ممكن يكون معلّق، والقرار للمستخدم */
export function QuietNote({ since, onStop }: { since: number; onStop: () => void }) {
  const now = useNow(1000);
  return (
    <>
      <span aria-live="off">
        {tx("لم يصل شيء من", "No activity for")} <bdi className="mono" dir="ltr">{formatElapsed(elapsedSince(since, now))}</bdi>
      </span>
      <OnceButton onClick={onStop}>{tx("إيقاف", "Stop")}</OnceButton>
    </>
  );
}
