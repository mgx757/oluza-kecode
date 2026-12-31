import { rearmHandoff } from "./sessionEngineSwitch.js";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_MODEL,
  MAX_QUEUED_CHARS,
  PLAN_READ_ONLY,
  isReasoningEffort,
  type AgentSender,
  type Attachment,
  type ReasoningEffort,
  type QueuedPrompt,
  engineCaps,
} from "@seework/shared";
import { agentMessage } from "./agentChats.js";
import type { SavedAttachment } from "./engines/types.js";
import { markEngineFailure, withTimeout, normalizeModel, saveAttachments } from "./sessionSupport.js";
import { engineProvider } from "./engines/providers.js";
import { noteCheckFiles } from "./checkGuard.js";
import { cancelDelegation } from "./delegation.js";
import { trackTaskKind } from "./engineStats.js";
import { endFix } from "./sessionFix.js";
import { clearProblem } from "./problems.js";
import { startWork } from "./sessionLimit.js";
import { clearNetworkWait } from "./sessionNetwork.js";
import type { Session } from "./session.js";

export async function send(s: Session, text: string, attachments: Attachment[] = []) {
  // تفويض من الواجهة شغّال: الرسالة تنتظر دورها وتنرسل للمحرّك الأصلي بعد نتيجة التفويض
  if (s.delegationRun && s.turnStartedAt === null) {
    if (attachments.length) throw new Error("يوجد تفويض قيد التشغيل الآن. أرسل المرفقات بعد أن ينتهي.");
    return s.queueAdd(text);
  }
  if (s.planning && (s.busy || s.inFlight)) throw new Error("انتظر انتهاء دور التخطيط.");
  if (s.planning && /^\s*[!/]/.test(text)) throw new Error(PLAN_READ_ONLY);
  return s.track(() => s.submit(text, attachments));
}

/** المحرّك في التخطيط ما يقرأ المرفقات بنفسه، فنحفظ نصها معها */
const needsPlanText = (s: Session) => s.planning && engineProvider(s.engine)?.planTextFiles === true;

/** أول رسالة في جلسة حزمها تتثبّت الحين: تنتظر في القائمة وتنرسل بعد التثبيت (installPackages) */
export async function sendAfterPackages(s: Session, text: string, attachments: Attachment[] = []) {
  if (!s.installProc) return s.send(text, attachments);
  const saved = await saveAttachments(s.uploadsDir, attachments, () => needsPlanText(s));
  s.requeue(text, saved, false);
  // التثبيت ممكن خلص وإحنا نحفظ المرفقات
  s.drainQueue();
}

/**
 * «وجّه الحين»: الرسالة تدخل الدور الشغّال (caps.steer). تنكتب في السجل لحظة ما يأكّد المحرّك استلامها، بعلامة steered.
 * المحرّك رفضها أو الدور خلص أو ضغط المستخدم إيقاف قبل ما توصل: ترجع أول قائمة الانتظار بمرفقاتها (ما تضيع ولا تتكرر).
 * الجلسة مو شغّالة: إرسال عادي. ما تلغي موافقة معلّقة، ومسموحة في وضع التخطيط (بنفس قيود رسائله)
 */
export async function steer(s: Session, text: string, attachments: Attachment[] = []): Promise<"steered" | "queued" | "sent"> {
  if (!s.busy && !s.inFlight) {
    // الدور خلص قبل ما يوصل الطلب: تنرسل على طول، ولو فيه انتظار تروح أوله (تحت) وتنرسل قبله
    if (!s.queue.length) return s.send(text, attachments).then(() => "sent" as const);
  }
  if (s.planning && /^\s*[!/]/.test(text)) throw new Error(PLAN_READ_ONLY);
  if (!text.trim() && !attachments.length) throw new Error("الرسالة فارغة.");
  if (text.length > MAX_QUEUED_CHARS) throw new Error("الرسالة أطول من الحد.");
  const blocked = s.unusable ?? s.workspaceOpBlock ?? s.adapter.rejectInput?.(text, attachments.length) ?? null;
  if (blocked) throw new Error(blocked);
  const revision = s.interruptRevision;
  const result = await s.track(async (): Promise<"steered" | "queued"> => {
    const saved = await saveAttachments(s.uploadsDir, attachments, () => needsPlanText(s));
    if (s.closed) throw new Error("انتهت الجلسة.");
    const steer = s.adapter.steer;
    let delivered = false;
    if (steer && engineCaps(s.engine).steer && s.busy && !s.compacting && !s.restarting && revision === s.interruptRevision) {
      try {
        delivered = await steer.call(s.adapter, text, saved);
      } catch (err) {
        s.log.warn("تعذّر توجيه الدور؛ تعود الرسالة إلى الانتظار", { err });
      }
    }
    if (s.closed) throw new Error("انتهت الجلسة.");
    if (delivered) {
      s.log.info("وُجّهت رسالة إلى الدور الجاري", { data: { chars: text.length, attachments: saved.length } });
      s.log.content("نص رسالة التوجيه", text);
      const files = saved.map(({ name, path }) => ({ name, path }));
      s.publish({ type: "user-text", sessionId: s.id, text, ...(files.length ? { files } : {}), steered: true });
      return "steered";
    }
    s.requeue(text, saved, revision !== s.interruptRevision);
    return "queued";
  });
  s.drainQueue();
  return result;
}

export async function queueWithFiles(s: Session, text: string, attachments: Attachment[] = []): Promise<void> {
  if (!text.trim() && !attachments.length) throw new Error("الرسالة فارغة.");
  const blocked = s.unusable ?? s.adapter.rejectInput?.(text, attachments.length) ?? null;
  if (blocked) throw new Error(blocked);
  await s.track(async () => {
    const saved = await saveAttachments(s.uploadsDir, attachments, () => needsPlanText(s));
    if (s.closed) throw new Error("انتهت الجلسة.");
    s.queueAdd(text.trim() || "انظر في الملفات المرفقة.", s.model, undefined, saved);
  });
  s.drainQueue();
}

/** رسالة توجيه ما وصلت: أول القائمة (كانت تبي تنرسل قبل اللي ينتظرون). بعد إيقاف القائمة توقف مثل الإيقاف العادي */
export function requeue(s: Session, text: string, saved: SavedAttachment[], stopped: boolean) {
  const item: QueuedPrompt = { id: randomUUID(), text: text.trim() || "انظر في الملفات المرفقة.", createdAt: Date.now() };
  if (saved.length) item.files = saved.map(({ name, mime, path }) => ({ name, mime, path }));
  s.queue.unshift(item);
  if (stopped) s.queuePaused = true;
  s.log.info("عادت رسالة التوجيه إلى قائمة الانتظار", { data: { chars: item.text.length, queued: s.queue.length, stopped } });
  s.queueChanged();
}

export async function submit(s: Session, text: string, attachments: Attachment[], execute = false, preSaved?: SavedAttachment[], from?: AgentSender) {
  // المحرّك نفسه ما يقدر يشتغل (مثل Claude بدون مفتاح API): نرفض قبل ما تنكتب الرسالة في السجل
  const localBlock =
    s.unusable ?? (execute ? null : s.workspaceOpBlock) ?? (s.restarting ? "جارٍ إعادة تشغيل Claude؛ ثوانٍ وتُرسل." : null);
  // جلسة ثانية فوّضت في نفس المجلد: وكيلها الفرعي يكتب فيه الحين
  const holder = localBlock == null ? s.delegationDeps?.lock.holder(s.cwd) : undefined;
  if (holder && holder.id !== s.id) throw new Error(`جلسة «${holder.label()}» فوّضت مهمة في المجلد نفسه ووكيلها الفرعي قيد التشغيل. انتظر حتى ينتهي.`);
  const engineBlock = localBlock == null ? s.adapter.blocked?.() : null;
  const blocked = localBlock ?? engineBlock ?? s.adapter.rejectInput?.(text, preSaved?.length ?? attachments.length) ?? null;
  if (engineBlock) throw markEngineFailure(new Error(engineBlock));
  if (blocked) throw new Error(blocked);
  // فحوص المحرّك غير المتزامنة (Claude بطريقة المفتاح: عنوان API من الإعدادات المُدارة)
  try {
    const problem = await s.adapter.preflight?.();
    if (problem) throw new Error(problem);
  } catch (err) {
    throw markEngineFailure(err);
  }
  // الطول وعدد المرفقات فقط؛ النص نفسه يُكتب في debug (مقطوعاً) ولا يُكتب في info
  s.log.info("رسالة من المستخدم", { data: { chars: text.length, attachments: preSaved?.length ?? attachments.length } });
  s.log.content("نص رسالة المستخدم", text);
  const saved = preSaved ?? await saveAttachments(s.uploadsDir, attachments, () => needsPlanText(s));
  // نقطة رجوع لملفات المجلد قبل ما يبدأ دور هذي الرسالة (زر «رجّع الملفات» في الواجهة)
  const [checkpoint] = await Promise.all([s.files.takeCheckpoint(), noteCheckFiles(s)]);
  // الدمج أو الحذف ممكن بدأ وإحنا نحفظ المرفقات
  const late = s.unusable ?? (execute ? null : s.workspaceOpBlock);
  if (s.closed) throw new Error("انتهت الجلسة.");
  if (late) throw new Error(late);
  if (execute) {
    s.planning = false;
    s.changingMode = false;
  }
  s.pendingPlan = undefined;
  clearProblem(s);
  s.planInterrupted = false;
  // رسالة جديدة ونحن ننتظر الشبكة: هي اللي تكمّل، بدل الإكمال المجدول
  if (clearNetworkWait(s)) s.turnStartedAt = null;
  s.networkTotal = 0;
  s.stopRequested = false;
  s.agentHops = from?.hops ?? 0;
  s.agentSent = 0;
  // رسالة غير رسالة الإصلاح: المستخدم تدخّل، فالإصلاح التلقائي يوقف
  if (s.fix && s.fix.prompt !== text) s.fix = null;
  // نفس الشي لإصلاح طلب الدمج: ما نرفع شي بعد رسالة منه. محاولات الفحوص المحلية جزء من نفس الإصلاح
  if (s.prFix && s.prFix.prompt !== text && !s.fix) s.prFix = null;
  if (s.prFix) s.prFix.done = false;
  const reminder = s.taskReminder !== undefined && s.taskReminder === text;
  s.taskReminder = undefined;
  startWork(s, !s.fix && !s.prFix && !s.draining && !reminder);
  // تنفيذ الخطة والإصلاح التلقائي وتذكير الشروط يكمّلون نفس الشغل
  if (execute || s.fix || reminder) s.turnKind = s.workKind;
  else trackTaskKind(s, text);
  // المرفقات تبقى في مجلدها؛ السجل يحفظ الاسم والمسار فقط
  const files = saved.map(({ name, path }) => ({ name, path }));
  s.publish({ type: "user-text", sessionId: s.id, text, ...(files.length ? { files } : {}), ...(checkpoint ? { checkpoint } : {}), ...(from ? { from } : {}) });
  // رسالة وسط دور شغّال تكمّله، فما تبدأ المؤقّت من جديد
  s.turnStartedAt ??= Date.now();
  s.turnFailed = false;
  s.setStatus("running");
  try {
    s.adapter.send(from ? agentMessage(text, from) : text, saved);
  } catch (err) {
    s.turnStartedAt = null;
    rearmHandoff(s);
    s.setStatus("error");
    throw markEngineFailure(err);
  }
}

export async function interrupt(s: Session) {
  if (s.planning) s.planInterrupted = true;
  // الإيقاف ما يمسح القائمة، بس يوقفها: المستخدم يقرر يكمّل أو يمسح
  if (s.queue.length && !s.queuePaused) {
    s.queuePaused = true;
    s.queueChanged();
  }
  s.interruptRevision++;
  // الإيقاف يلغي التفويض الشغّال أولاً (الوكيل الفرعي ثم الأصلي)
  if (s.delegationRun) cancelDelegation(s);
  s.cancelAll("أوقف المستخدم التنفيذ.");
  s.stopRequested = true;
  void s.stopToolProcs();
  endFix(s);
  // ننتظر الشبكة وما فيه دور شغّال في المحرّك: نلغي الإكمال المجدول وبس
  if (clearNetworkWait(s)) {
    s.turnStartedAt = null;
    s.setStatus("idle");
    return;
  }
  await s.adapter.interrupt();
}

/** يغيّر النموذج للرسائل الجاية بدون إعادة تشغيل الجلسة، وينحفظ معها */
export function setModel(s: Session, model: unknown) {
  if (s.switchingEngine) throw new Error("جارٍ تبديل المحرّك.");
  if (!s.adapter.setModel) throw new Error("تغيير النموذج غير مدعوم لهذا المحرّك بعد.");
  const next = normalizeModel(model);
  if (next === s.model) return;
  try {
    s.adapter.setModel(next);
  } catch (err) {
    throw markEngineFailure(err);
  }
  s.model = next;
  const levels = s.adapter.effortOptions?.();
  if (levels) s.resetUnsupportedEffort(levels);
  s.log.info("اختار المستخدم نموذجاً للرسائل التالية", { data: { model: next ?? DEFAULT_MODEL } });
  s.saveMeta();
  s.emitLive({ type: "session", session: s.info() });
}

export function resetUnsupportedEffort(s: Session, levels: readonly ReasoningEffort[]) {
  if (!s.effort || levels.includes(s.effort)) return false;
  s.effort = null;
  s.adapter.setEffort?.(null);
  return true;
}

export async function loadEffortOptions(s: Session) {
  if (!s.adapter.loadEffortOptions || s.closed || s.unusable || s.workspaceOpBlock || s.restarting) return;
  if (s.adapter.effortOptions?.() !== undefined) return;
  try {
    await withTimeout(s.track(() => s.adapter.loadEffortOptions!()), 30_000, "لم يردّ المحرّك بمستويات الاستدلال.");
  } catch (err) {
    throw markEngineFailure(err);
  }
}

export async function loadModels(s: Session) {
  if (!s.adapter.loadModels || s.closed || s.unusable || s.workspaceOpBlock || s.restarting) return;
  const { adapter } = s;
  try {
    await withTimeout(s.track(() => adapter.loadModels!()), 30_000, "لم يردّ المحرّك بقائمة النماذج.");
  } catch (err) {
    throw markEngineFailure(err);
  }
}

export function setEffort(s: Session, value: unknown) {
  if (!s.adapter.setEffort) throw new Error("تغيير مستوى الاستدلال غير مدعوم.");
  if (value !== null && !isReasoningEffort(value)) throw new Error("مستوى الاستدلال غير معروف.");
  if (s.closed || s.unusable || s.workspaceOpBlock || s.restarting || s.busy || s.inFlight)
    throw new Error("انتظر انتهاء العملية الحالية قبل تغيير مستوى الاستدلال.");
  if (value !== null && !s.adapter.effortOptions?.()?.includes(value)) throw new Error("مستوى الاستدلال غير متاح للنموذج الحالي.");
  if (value === s.effort) return;
  s.adapter.setEffort(value);
  s.effort = value;
  s.saveMeta();
  s.emitLive({ type: "session", session: s.info() });
}
