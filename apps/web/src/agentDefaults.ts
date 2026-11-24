import { APPROVAL_MODES, MODEL_ID, type ApprovalMode, type Engine } from "@seework/shared";
import { lsGet, lsSet } from "./sessionUi";
import { getSetting } from "./appSettings";

/**
 * افتراضيات كل محرّك (صفحة الوكلاء): النموذج والوضع للجلسات والمهام الجديدة، محفوظة في إعدادات الواجهة.
 * بدون قيمة = السلوك السابق (آخر نموذج اخترته، والجلسة «يدوي» والمهمة «محمي»).
 */
export interface AgentDefaults {
  model?: string;
  mode?: ApprovalMode;
}

const key = (e: Engine) => `seework.agent.defaults.${e}`;

export function agentDefaults(e: Engine): AgentDefaults {
  try {
    const v = JSON.parse(lsGet(key(e)) ?? "{}") as AgentDefaults;
    return {
      ...(typeof v.model === "string" && MODEL_ID.test(v.model) ? { model: v.model } : {}),
      ...(v.mode && APPROVAL_MODES.includes(v.mode) ? { mode: v.mode } : {}),
    };
  } catch {
    return {};
  }
}

export function setAgentDefaults(e: Engine, d: AgentDefaults) {
  lsSet(key(e), JSON.stringify(d));
}

/** وضع الموافقة للجلسة الجديدة: الافتراضي المحفوظ للمحرّك، وإلا بدون قيمة (= يدوي) */
export const sessionModeFor = (e: Engine | undefined): { approvalMode?: ApprovalMode } => {
  const m = (e ? agentDefaults(e).mode : undefined) ?? (getSetting<string>("security.sessionMode") === "protected" ? "protected" : undefined);
  return m ? { approvalMode: m } : {};
};
/** وضع المهمة الجديدة: الافتراضي المحفوظ للمحرّك، وإلا «محمي» (السلوك الحالي) */
export const taskModeFor = (e: Engine): ApprovalMode => agentDefaults(e).mode ?? (getSetting<string>("security.taskMode") === "manual" ? "manual" : "protected");
