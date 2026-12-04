import { APPROVAL_MODES, DEFAULT_APPROVAL_MODE, isApprovalMode, type ApprovalMode, type SessionInfo } from "@kecode/shared";
import { lsGet, lsSet } from "./sessionUi";

const DEFAULT_KEY = "kecode.approvalMode";
const ACK_KEY = "kecode.fullAccessAck";

/** الوضع الافتراضي للجلسات الجديدة (من الإعدادات) */
export function defaultApprovalMode(): ApprovalMode {
  const v = lsGet(DEFAULT_KEY);
  return isApprovalMode(v) ? v : DEFAULT_APPROVAL_MODE;
}

export function setDefaultApprovalMode(mode: ApprovalMode) {
  lsSet(DEFAULT_KEY, mode);
}

export const sessionMode = (s: Pick<SessionInfo, "approvalMode">): ApprovalMode => s.approvalMode ?? DEFAULT_APPROVAL_MODE;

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
