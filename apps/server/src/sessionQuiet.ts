import type { HistoryEvent } from "@seework/shared";
import type { Session } from "./session.js";

/**
 * دور شغّال وما وصل منه شي لفترة: ننبّه المستخدم بدل ما ينتظر بدون نهاية. ما نوقف شي من عندنا، لأن
 * الأمر الطويل والتفكير العميق شكلهم من برّا مثل المعلّق.
 */
export const quietLimits = {
  /** آخر شي وصل رد أو تفكير أو رسالة: المفروض النموذج يرد */
  modelMs: 3 * 60_000,
  /** آخر شي أداة أو موافقة: ممكن يكون أمر طويل (بناء، اختبارات) */
  toolMs: 10 * 60_000,
};

const MODEL_EVENTS: ReadonlySet<HistoryEvent["type"]> = new Set(["user-text", "assistant-text", "assistant-thinking", "command-exit", "notice"]);

/** يبدأ العدّ من جديد (وصل نشاط أو تغيّرت الحالة). يرجع true لو كان التنبيه ظاهر وانلغى */
export function watchQuiet(s: Session, event?: HistoryEvent["type"]): boolean {
  if (event) s.quietAfterTool = !MODEL_EVENTS.has(event);
  if (s.quietTimer) clearTimeout(s.quietTimer);
  s.quietTimer = null;
  const shown = s.quietSince !== null;
  s.quietSince = null;
  // انتظار الشبكة له عرضه الخاص، والموافقات والأسئلة تنتظر المستخدم مو المحرّك
  if (s.closed || s.status !== "running" || s.networkWait) return shown;
  const since = Date.now();
  s.quietTimer = setTimeout(() => {
    s.quietTimer = null;
    if (s.closed || s.status !== "running") return;
    s.quietSince = since;
    s.log.warn("الدور قيد التشغيل ولم يصل منه شيء", { data: { quietMs: Date.now() - since, afterTool: s.quietAfterTool } });
    s.emitLive({ type: "session", session: s.info() });
  }, s.quietAfterTool ? quietLimits.toolMs : quietLimits.modelMs);
  s.quietTimer.unref?.();
  return shown;
}

export function stopQuiet(s: Session) {
  if (s.quietTimer) clearTimeout(s.quietTimer);
  s.quietTimer = null;
  s.quietSince = null;
}
