import { randomUUID } from "node:crypto";
import { MAX_PLAN_CHARS, toApprovalMode } from "@seework/shared";
import { EXECUTE_PLAN_PREFIX } from "./handoff.js";
import { canAutoApprove, insideProject } from "./approvalScope.js";
import { projectVerdict } from "./projectPolicy.js";
import { engineProvider } from "./engines/providers.js";
import { isShell } from "./sessionSupport.js";
import type { Waiter } from "./sessionTypes.js";
import type { Session } from "./session.js";

export function checkModeChange(s: Session) {
  if (s.closed || s.unusable || s.workspaceOpBlock || s.restarting || s.busy || s.waiters.size || s.inFlight || s.installProc)
    throw new Error("انتظر انتهاء العملية الحالية قبل تغيير الخطة.");
}

export function publishMode(s: Session) {
  s.saveMeta();
  s.emitLive({ type: "session", session: s.info() });
}

export async function setPlanMode(s: Session, enabled: unknown) {
  if (typeof enabled !== "boolean" || !s.adapter.setPlanMode) throw new Error("وضع التخطيط غير مدعوم.");
  s.checkModeChange();
  if (enabled === s.planning) return;
  if (s.pendingPlan) throw new Error("نفّذ الخطة أو ألغها أولاً.");
  s.changingMode = true;
  try {
    if (enabled) await Promise.all(s.releasers.map((release) => release()));
    await s.adapter.setPlanMode(enabled);
    s.planning = enabled;
    s.commandsCache = [];
    if (enabled && s.planModel) {
      const { plan, run } = s.planModel;
      s.planModel = undefined;
      if (s.model === run) s.setModel(plan);
    }
    s.publishMode();
  } finally {
    s.changingMode = false;
  }
}

export function requirePlan(s: Session, id: unknown) {
  s.checkModeChange();
  if (!s.planning || !s.pendingPlan || s.pendingPlan.id !== id) throw new Error("تغيّرت الخطة أو انتهت.");
  return s.pendingPlan;
}

export function editPlan(s: Session, id: unknown, text: unknown) {
  s.requirePlan(id);
  if (typeof text !== "string" || !text.trim() || text.length > MAX_PLAN_CHARS) throw new Error("نص الخطة فارغ أو طويل جداً.");
  s.pendingPlan = { id: randomUUID(), text: text.trim() };
  s.publishMode();
}

export function cancelPlan(s: Session, id: unknown) {
  s.requirePlan(id);
  s.pendingPlan = undefined;
  s.publishMode();
  s.drainQueue();
}

/** model: نموذج التنفيذ لو غير نموذج التخطيط؛ لو ما بدأ التنفيذ يرجع النموذج مع الخطة */
export async function executePlan(s: Session, id: unknown, model?: unknown) {
  const plan = s.requirePlan(id);
  if (!s.adapter.setPlanMode) throw new Error("المحرّك لا يدعم تنفيذ الخطة.");
  const planned = s.model;
  s.changingMode = true;
  try {
    if (model !== undefined) s.setModel(model);
    await s.adapter.setPlanMode(false);
    await s.submit(`${EXECUTE_PLAN_PREFIX}\n\n${plan.text}`, [], true);
    if (s.model !== planned) s.planModel = { plan: planned, run: s.model };
  } catch (err) {
    s.changingMode = true;
    s.planning = true;
    s.pendingPlan = plan;
    if (s.model !== planned) s.setModel(planned);
    await s.adapter.setPlanMode(true);
    s.publishMode();
    throw err;
  } finally {
    s.changingMode = false;
  }
}

export async function setApprovalMode(s: Session, wanted: unknown) {
  const mode = toApprovalMode(wanted);
  if (!mode) throw new Error("وضع الموافقات غير معروف.");
  if (s.closed || mode === s.approvalMode) return;
  s.approvalMode = mode;
  s.log.info("تغيّر وضع الموافقات", { data: { mode } });
  s.saveMeta();
  s.emitLive({ type: "session", session: s.info() });
  for (const [id, waiter] of [...s.waiters]) {
    if (s.canAutoApprove(waiter)) await s.approve(id, true);
  }
}

export function canAutoApproveWaiter(s: Session, w: Waiter): boolean {
  if (!w.auto || w.questions || w.signal.aborted ||
      s.closed || w.planning() || s.restarting || s.unusable || s.workspaceOpBlock) return false;
  // OpenCode handles ordinary reads in its native workspace policy. An explicit
  // approval request for a non-shell tool may cover multiple native resources.
  if (s.approvalMode !== "full" && engineProvider(w.engine)?.nativeReadPolicy && w.auto.kind === "tool" && !isShell(w.auto.tool) && w.auto.tool !== "WebFetch") return false;
  const verdict = projectVerdict(s, w.auto);
  if (verdict && verdict.action !== "allow") return false;
  // مدخلات لطرفية شغّالة مو أمر جديد، فالقاعدة ما تسمح لها
  if (verdict && !w.stdin && insideProject(w.auto, s.cwd)) return true;
  return canAutoApprove(s.approvalMode, w.auto, s.cwd, s.ownFolder);
}
