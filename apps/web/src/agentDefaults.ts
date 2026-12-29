import { isReasoningEffort, MODEL_ID, toApprovalMode, type ApprovalMode, type Engine, type ReasoningEffort } from "@seework/shared";
import { lsGet, lsSet } from "./sessionUi";

const KEY = "seework.agentDefaults";

/** اللي حدده المستخدم للوكيل من بطاقته: كل محادثة جديدة به تبدأ بهذي. الناقص = آخر نموذج استخدمه، وافتراضي النموذج، وسؤال قبل التنفيذ */
export interface AgentDefaults {
  model?: string;
  effort?: ReasoningEffort;
  mode?: ApprovalMode;
}

function all(): Record<string, unknown> {
  try {
    const v = JSON.parse(lsGet(KEY) ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function agentDefaults(engine: Engine): AgentDefaults {
  const v = (all()[engine] ?? {}) as Record<string, unknown>;
  const mode = toApprovalMode(v.mode);
  return {
    ...(typeof v.model === "string" && MODEL_ID.test(v.model) ? { model: v.model } : {}),
    ...(isReasoningEffort(v.effort) ? { effort: v.effort } : {}),
    ...(mode ? { mode } : {}),
  };
}

export const saveAgentDefaults = (engine: Engine, d: AgentDefaults) => lsSet(KEY, JSON.stringify({ ...all(), [engine]: d }));

/** مستوى التفكير لأوامر بدء المحادثة وتبديل المحرّك */
export const startEffort = (engine: Engine): { effort?: ReasoningEffort } => {
  const { effort } = agentDefaults(engine);
  return effort ? { effort } : {};
};
