import { engineCaps } from "@seework/shared";
import type { Session } from "./session.js";

/**
 * حجم سياق المحادثة عند المحرّك، والضغط التلقائي: لما يوصل الحد بعد دور خلص، نطلب /compact من المحرّك قبل الرسالة الجاية.
 * المحرّكات تضغط لحالها بعد لو امتلى السياق وسط الدور؛ الحالتين يطلع لهم سطر في المحادثة (onCompacted).
 */

export function noteContext(s: Session, used: number, window?: number) {
  if (!Number.isFinite(used) || used <= 0) return;
  const limit = s.contextLimitFn();
  const model = window && window > 0 ? window : s.context?.window;
  const max = model && limit ? Math.min(model, limit) : model;
  const before = s.context;
  s.context = { used: Math.round(used), ...(max ? { window: max } : {}) };
  // تحديث وسط الدور: بس لو تغيّر شي يبان في الشريط
  const step = max ? max / 100 : 1000;
  if (!before || before.window !== max || Math.abs(before.used - used) >= step) s.emitLive({ type: "session", session: s.info() });
}

/** بعد الضغط: الحجم الجديد لو عطاه المحرّك، وإلا ما نعرض رقماً قديماً لين يجي الدور الجاي */
export function contextCompacted(s: Session, after?: number) {
  s.context = after && s.context ? { ...s.context, used: after } : undefined;
  s.emitLive({ type: "session", session: s.info() });
}

const canCompact = (s: Session) => !!engineCaps(s.engine).compact || s.commandsCache.some((c) => c.name === "compact");

/** يبدأ الضغط لو السياق وصل الحد والجلسة فاضية. true = بدأ، فالرسائل المنتظرة تنرسل بعده */
export function autoCompact(s: Session): boolean {
  const c = s.context;
  const at = s.autoCompactFn();
  if (!at || !s.compactReady || !c?.window || (c.used / c.window) * 100 < at) return false;
  if (s.status !== "idle" || s.queueBlocked || s.planning || s.unusable || s.stopRequested || !canCompact(s)) return false;
  // مرة لكل دور: لو ما نفع الضغط ما نعيده لين يخلص دور جديد
  s.compactReady = false;
  const pct = Math.min(100, Math.round((c.used / c.window) * 100));
  s.log.info("وصل السياق إلى الحد؛ جارٍ ضغطه", { data: { used: c.used, window: c.window } });
  s.publish({ type: "notice", sessionId: s.id, compact: true, text: `وصل السياق إلى ${pct}%، فيلخّص الوكيل المحادثة الآن ويكمل من الملخّص.` });
  s.compacting = true;
  s.turnStartedAt = Date.now();
  s.setStatus("running");
  try {
    s.adapter.send("/compact", []);
  } catch (err) {
    s.log.warn("تعذّر بدء ضغط السياق", { err });
    s.compacting = false;
    s.turnStartedAt = null;
    s.setStatus("idle");
    return false;
  }
  return true;
}

/** خلص دور الضغط التلقائي: ما هو دور من المستخدم، فما له ملخص ولا فحوص ولا إحصاءات */
export function compactDone(s: Session, error?: string) {
  s.compacting = false;
  s.turnStartedAt = null;
  if (error && !s.stopRequested) s.publish({ type: "notice", sessionId: s.id, compact: true, text: `لم يُضغط السياق: ${error}` });
  s.setStatus("idle");
  s.drainQueue();
}
