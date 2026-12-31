import type {
  EngineCommand,
  HistoryEvent,
  InstallInfo,
  PlanLimit,
  SessionInfo,
  WorkspaceInfo,
} from "@seework/shared";
import { detectInstall } from "./install.js";
import { packagesState } from "./packages.js";
import type { SessionMeta, SessionWriter } from "./store.js";
import type { CloseOptions } from "./engines/types.js";
import { settleReaps } from "./procs.js";
import { withTimeout, markMissingFiles } from "./sessionSupport.js";
import { clearNetworkWait } from "./sessionNetwork.js";
import { MAX_FIX_ROUNDS } from "./sessionFix.js";
import { stopWork, workedMs } from "./sessionLimit.js";
import { stopQuiet } from "./sessionQuiet.js";
import type { Session } from "./session.js";

export function info(s: Session): SessionInfo {
  const install = s.installInfo();
  return {
    id: s.id,
    cwd: s.cwd,
    workspace: { ...s.workspace, ...(s.sharers().length ? { sharedBy: s.sharers().length } : {}) },
    ...(install ? { install } : {}),
    ...(s.problem ? { problem: s.problem } : {}),
    ...(s.checksRun ? { checks: { current: s.checksRun.current, index: s.checksRun.index, total: s.checksRun.total } } : {}),
    ...(s.lastChecks ? { lastChecks: s.lastChecks } : {}),
    ...(s.schedule ? { schedule: { id: s.schedule.id, ...(s.schedule.kept ? { kept: true as const } : {}) } } : {}),
    ...(s.delegationRun ? { delegation: { id: s.delegationRun.id, engine: s.delegationRun.engine, mode: s.delegationRun.mode, source: s.delegationRun.source, startedAt: s.delegationRun.startedAt } } : {}),
    engine: s.engine,
    ...(s.model ? { model: s.model } : {}),
    ...(s.context ? { context: s.context } : {}),
    ...(s.compacting ? { compacting: true as const } : {}),
    effort: s.effort,
    effortOptions: s.adapter.effortOptions?.(),
    status: s.status,
    usage: s.usage,
    createdAt: s.createdAt,
    lastActivity: s.lastActivity,
    ...(s.unsaved ? { unsaved: true } : {}),
    ...(s.workspaceOp ? { workspaceOp: s.workspaceOp } : {}),
    ...(s.restored ? { restored: true } : {}),
    ...(s.switchingEngine ? { switchingEngine: true } : {}),
    approvalMode: s.approvalMode,
    planMode: s.planning,
    pendingPlan: s.pendingPlan,
    ...(s.queue.length ? { queue: s.queue, ...(s.queuePaused ? { queuePaused: true } : {}) } : {}),
    ...(s.turnStartedAt !== null ? { turnStartedAt: s.turnStartedAt } : {}),
    ...(s.networkWait ? { networkWait: true } : {}),
    ...(s.work?.hit ? { limitHit: s.work.hit } : {}),
    ...workTime(s),
    ...(s.fix ? { fix: { round: s.fix.round, max: MAX_FIX_ROUNDS } } : {}),
    ...(s.networkRetryAt !== null ? { networkRetryAt: s.networkRetryAt } : {}),
    ...(s.quietSince !== null ? { quietSince: s.quietSince } : {}),
    ...(s.unmerged && s.hasActiveWorktree ? { unmerged: s.unmerged } : {}),
  };
}

function workTime(s: Session): Pick<SessionInfo, "workMs" | "turnFailed"> {
  const workMs = workedMs(s);
  return { ...(workMs > 0 ? { workMs } : {}), ...(s.turnFailed ? { turnFailed: true } : {}) };
}

export function meta(s: Session): SessionMeta {
  return {
    v: 1,
    id: s.id,
    engine: s.engine,
    cwd: s.cwd,
    createdAt: s.createdAt,
    lastActivity: s.lastActivity,
    usage: s.usage,
    lastSeq: s.lastSeq,
    engineSessionId: s.engineSessionId,
    ...(s.importedFrom ? { importedFrom: s.importedFrom } : {}),
    ...(Object.keys(s.otherEngines).length ? { otherEngines: s.otherEngines } : {}),
    // انرسل السياق والوكيل ما بدأ جلسته بعد: لو طاح الخادم الحين يرجع ينتظر
    ...((s.handoffPending ?? (s.engineSessionId ? null : s.handoffSent)) ? { handoffPending: (s.handoffPending ?? s.handoffSent)! } : {}),
    ...(s.model ? { model: s.model } : {}),
    ...(s.effort !== undefined ? { effort: s.effort } : {}),
    status: s.status,
    workspace: (({ missing: _m, ...ws }) => ws)(s.workspace),
    ...(s.restored ? { restored: true } : {}),
    approvalMode: s.approvalMode,
    approvalModeSelected: true as const,
    ...(s.planning ? { planMode: true, pendingPlan: s.pendingPlan } : {}),
    ...(s.queue.length ? { queue: s.queue, ...(s.queuePaused ? { queuePaused: true } : {}) } : {}),
    ...(s.lastChecks ? { lastChecks: s.lastChecks } : {}),
    ...(s.schedule ? { schedule: s.schedule } : {}),
    ...(s.workKind ? { workKind: s.workKind } : {}),
    ...(s.context ? { context: s.context } : {}),
    ...(s.checksSeen?.digest ? { checksSeen: s.checksSeen.digest } : {}),
    ...(s.unmerged !== undefined ? { unmerged: s.unmerged } : {}),
    ...(s.movedAt !== undefined ? { movedAt: s.movedAt } : {}),
    ...workTime(s),
  };
}

/**
 * سجل الجلسة من القرص للواجهة. أي طلب موافقة ما انحل في السجل وما ينتظر الحين
 * كان معلّقاً لما توقف الخادم، فنرجعه "أُلغي بسبب إعادة التشغيل" بدل ما يبان كأنه لسا ينتظر.
 */
export function history(s: Session): HistoryEvent[] {
  if (!s.store) return [];
  const events = s.store.readEvents(s.id).map(markMissingFiles);
  const open = new Set<string>();
  for (const e of events) {
    if (e.type === "edit-request") open.add(e.edit.id);
    else if (e.type === "tool-request") open.add(e.request.id);
    else if (e.type === "question-request") open.add(e.id);
    else if (e.type === "delegation-request") open.add(e.id);
    else if (e.type === "approval-resolved") open.delete(e.id);
  }
  for (const id of open) {
    if (!s.waiters.has(id)) events.push({ type: "approval-resolved", sessionId: s.id, id, approved: false, cancelled: true, restart: true });
  }
  // تفويض بدأ وما له نتيجة وما هو شغّال الحين: توقف الخادم وهو شغّال («انقطع»)
  const delegations = new Map<string, Extract<HistoryEvent, { type: "delegation-start" }>>();
  for (const e of events) {
    if (e.type === "delegation-start") delegations.set(e.id, e);
    else if (e.type === "delegation-result") delegations.delete(e.id);
  }
  for (const d of delegations.values()) {
    if (s.delegationRun?.id === d.id) continue;
    events.push({ type: "delegation-result", sessionId: s.id, id: d.id, engine: d.engine, mode: d.mode, ok: false, text: "", files: [], commands: [], durationMs: 0, interrupted: true });
  }
  s.log.info("حُمّل سجل الجلسة", { data: { events: events.length } });
  return events;
}

/** نسخة من معلومات مكان الجلسة (بدون الحقول اللي نحسبها)، لجلسة /clear الجديدة اللي تشاركها */
export function workspaceForClear(s: Session): WorkspaceInfo {
  if (s.switchingEngine) throw new Error("جارٍ تبديل المحرّك.");
  if (s.changingMode) throw new Error("جارٍ تبديل وضع التخطيط.");
  // الدمج والحذف يحسبون اللي يشاركون النسخة مرة وحدة في البداية: جلسة جديدة بعدها تنحذف نسختها من تحتها
  if (s.workspaceOp === "merging") throw new Error("جارٍ حفظ النسخة ودمجها؛ لا يمكنك بدء جلسة جديدة عليها (/clear) حتى ينتهي.");
  if (s.workspaceOp === "moving") throw new Error("جارٍ نقل المحادثة؛ انتظر حتى ينتهي.");
  if (s.workspaceOp === "deleting" || s.deleteFailed) throw new Error("جارٍ حذف الجلسة؛ لا يمكنك بدء جلسة جديدة عليها (/clear).");
  if (s.workspace.mode === "worktree" && !s.hasActiveWorktree) throw new Error(s.unusable ?? "نسخة الجلسة لم تعد تعمل.");
  const { missing: _m, sharedBy: _s, mergedAt: _d, ...ws } = s.workspace;
  return ws;
}

/**
 * يقفل الجلسة (إيقاف الخادم أو الحذف). بعدها ما نكتب على القرص ولا نبث: الحالة والموافقات المعلّقة
 * تبقى في الملف كما هي، فعند التحميل التالي تنعرض "انقطع" و"أُلغي بسبب إعادة التشغيل".
 */
export function close(s: Session, opts?: CloseOptions): Promise<void> {
  if (!s.closed) {
    s.closed = true;
    s.writer = null;
    s.replay.drop(s.id);
    s.log.info("انتهت الجلسة");
  }
  clearNetworkWait(s);
  stopQuiet(s);
  stopWork(s);
  s.installProc?.stop();
  s.stopChecks();
  // التفويض الشغّال ينلغي ومحرّكه الفرعي ينقفل (ننتظره مع المحرّك الأصلي)
  const sub = s.delegationRun;
  if (sub) {
    sub.stop ??= "cancelled";
    sub.abort.abort();
  }
  const closing = s.adapter.close(opts);
  s.cancelAll("انتهت الجلسة.");
  // الوعد ينتهي لما تخرج عملية المحرّك أو تنقتل (والطرفيات)؛ فشله ما يفشل الإغلاق
  // بعده ننتظر تنظيف أي أبناء يتامى للمحرّك (ويندوز): لو بقوا يمسكون مجلد النسخة يفشل حذفها بـ EBUSY
  const engine = Promise.resolve(closing).catch((err) => s.log.warn("تعذّر إغلاق المحرّك بشكل نظيف", { err })).then(() => settleReaps());
  return Promise.all([engine, s.releaseWorkspace(), sub?.done]).then(() => {});
}

/** حدود خطة الاشتراك لو المحرّك يعطيها (null = ما تنطبق) */
export async function planUsage(s: Session): Promise<{ subscription: string | null; limits: PlanLimit[] } | null> {
  if (s.changingMode || s.planning || s.switchingEngine) return null;
  if (!s.adapter.planUsage || s.closed || s.unusable) return null;
  return withTimeout(s.track(() => s.adapter.planUsage!()), 15_000, "لم يردّ المحرّك بحدود الخطة");
}

/** أوامر المحرّك وسكلزه لهذي الجلسة (قد يشغّل عملية المحرّك الخاملة)؛ الجلسة المنتهية ترجع آخر قائمة */
export async function loadCommands(s: Session): Promise<EngineCommand[]> {
  if (s.planning || s.changingMode || s.switchingEngine) return [];
  if (!s.adapter.commands || s.closed || s.unusable) return s.commandsCache;
  s.commandsCache = await withTimeout(s.track(() => s.adapter.commands!()), 30_000, "لم يردّ المحرّك بقائمة الأوامر");
  return s.commandsCache;
}

/** زر «تثبيت الحزم»: لنسخة شغّالة فيها ملف lock فقط (نفحص القرص كل مرة: الوكيل ممكن يضيف الملف أو يحذفه) */
export function installInfo(s: Session): InstallInfo | undefined {
  if (!s.hasActiveWorktree || !s.workspace.worktreePath) return undefined;
  const plan = detectInstall(s.workspace.worktreePath, s.cwd);
  if (!plan) return undefined;
  return { manager: plan.manager, command: plan.command, dir: plan.dir, ...(s.installProc ? { running: true } : packagesState(s.workspace, s.cwd, plan)) };
}

/** أحداث السجل كلها بالترتيب (من القرص، أو من الذاكرة لجلسة بدون مخزن) */
export function allEvents(s: Session): HistoryEvent[] {
  return s.store ? s.store.readEvents(s.id) : [...s.memEvents];
}

/** كل كتابة على القرص تمر هنا: الفشل ما يطيّح الجلسة، يُسجَّل error مرة لكل سلسلة فشل وتنبَّه الواجهة */
export function write(s: Session, op: (w: SessionWriter) => void) {
  if (!s.writer) return;
  try {
    op(s.writer);
    if (s.unsaved) {
      s.unsaved = false;
      s.log.info("عاد حفظ الجلسة على القرص إلى العمل");
      s.emitLive({ type: "session", session: s.info() });
    }
  } catch (err) {
    if (s.unsaved) return;
    s.unsaved = true;
    s.log.error("تعذّر حفظ الجلسة على القرص؛ تكمل الجلسة بدون حفظ", { err });
    s.emitLive({ type: "session", session: s.info() });
  }
}
