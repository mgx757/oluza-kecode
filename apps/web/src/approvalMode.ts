import { APPROVAL_MODES, DEFAULT_APPROVAL_MODE, isApprovalMode, type ApprovalMode, type Engine, type SessionInfo } from "@seework/shared";
import { agentDefaults } from "./agentDefaults";
import { lsGet, lsSet } from "./sessionUi";

const ACK_KEY = "seework.fullAccessAck";

/** المحادثات الجديدة بس. المحفوظة بدون وضع كانت «يسأل دائماً»، وتبقى عليه (DEFAULT_APPROVAL_MODE) */
export const NEW_CHAT_MODE: ApprovalMode = "partial";

/** الوضع الافتراضي للجلسات الجديدة (من إعدادات الوكيل) */
export function defaultApprovalMode(engine?: Engine): ApprovalMode {
  return (engine && agentDefaults(engine).mode) ?? NEW_CHAT_MODE;
}

export const sessionMode = (s: Pick<SessionInfo, "approvalMode">): ApprovalMode =>
  isApprovalMode(s.approvalMode) ? s.approvalMode : DEFAULT_APPROVAL_MODE;

export const modeInfo = (mode: ApprovalMode) => APPROVAL_MODES.find((m) => m.id === mode) ?? APPROVAL_MODES[0];

function acked(): string[] {
  try {
    const v = JSON.parse(lsGet(ACK_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** «وصول كامل» يحتاج تأكيداً مرة وحدة لكل جلسة */
export function needsFullAccessConfirm(sessionId: string, mode: ApprovalMode): boolean {
  return mode === "full" && !acked().includes(sessionId);
}

export function ackFullAccess(sessionId: string) {
  // آخر 200 جلسة تكفي (الجلسات المحذوفة تطلع مع الوقت)
  lsSet(ACK_KEY, JSON.stringify([...acked().filter((id) => id !== sessionId), sessionId].slice(-200)));
}
