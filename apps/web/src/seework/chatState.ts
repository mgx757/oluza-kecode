/** حالة المحادثة في قوائم ARTK2 وARTK3: لون النقطة والعلامة */
import type { SessionInfo } from "@seework/shared";
import { hasUnmerged } from "../UnmergedBar";

export type ChatState = "waiting" | "running" | "error" | "unmerged" | "idle";

/** الأهم أول: اللي تنتظرك تسبق اللي تشتغل، والخطأ يسبق التعديلات اللي ما انضمت */
export function chatState(s: SessionInfo): ChatState {
  if (s.status === "awaiting-approval" || s.status === "awaiting-answer") return "waiting";
  if (s.status === "running") return "running";
  if (s.status === "error" || s.turnFailed) return "error";
  return hasUnmerged(s) ? "unmerged" : "idle";
}
